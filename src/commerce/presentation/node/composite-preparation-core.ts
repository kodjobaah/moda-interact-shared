import { createHash } from "node:crypto";
import type { ConversationPreparedBrandImage } from "../brand-image.js";
import type { ConversationPreparedProductImage } from "../product-image.js";
import { stableJson } from "../wrapper-projection.js";
import type { VerifiedBrandImage } from "./contracts.js";
import { ShopBrandMediaError } from "./contracts.js";
import { RecoveryCompositeRenderError } from "./composite-render-errors.js";
import { createSafeImageFetcher } from "./safe-fetch.js";
import {
  createBrandR2S3Transport,
  putGuardedImmutableR2Object,
  isValidMediaBucket,
  type BrandR2Transport,
} from "./r2-writer.js";
import { createShopBrandPublicMediaProbe } from "./public-probe.js";
import { configuredCompositeOrigin } from "./composite-public-origin.js";
import { verifyEncodedBrandImage } from "./metadata-verifier.js";
import type {
  RecoveryCompositePreparationInput,
  RecoveryCompositePreparationDependencies,
  RecoveryCompositePreparationStage,
  RecoveryCompositeOmission,
} from "./composite-preparation-types.js";
export type CompositeCoreProvenance = {
  shopId: string;
  logo: {
    origin: {
      kind: string;
      shopId: string;
      shopDomain: string;
      role: string;
      sourceGeneration: number;
      sourceFingerprint: string;
    };
    contentSha256: string;
  } | null;
  product: {
    shopId: string;
    platform: string;
    productId: string;
    variantId: string | null;
    contentSha256: string;
  } | null;
};
export type CompositeCoreRendered = {
  image: VerifiedBrandImage;
  textBounds: Readonly<{ width: number; height: number }>;
};
export type CompositeCoreResult<I> =
  | {
      kind: "READY";
      image: I;
      stage: "READY";
      durationMs: number;
      textBounds: Readonly<{ width: number; height: number }>;
    }
  | {
      kind: "OMITTED";
      reason: RecoveryCompositeOmission;
      stage: RecoveryCompositePreparationStage;
      durationMs: number;
    };
export type CompositeCoreStrategy<P, R, I> = {
  objectKey(p: P, tenant: string, identity: string, content: string): string;
  parseProvenance(raw: unknown): P;
  render(input: {
    provenance: P;
    logoBytes: Buffer | null;
    productBytes: Buffer | null;
    signal?: AbortSignal;
  }): Promise<R>;
  dimensions(p: P): { width: number; height: number };
  textLimits(p: P): { width: number; height: number };
  matches(p: P, rendered: R): boolean;
  renderIdentity(p: P): string;
  prepareOutput(raw: unknown): I;
  parseLogo(
    raw: unknown,
  ): import("../brand-image.js").ConversationPreparedBrandImage;
  parseProduct(raw: unknown): ConversationPreparedProductImage;
  productKey(
    p: NonNullable<CompositeCoreProvenance["product"]>,
    image: ConversationPreparedProductImage,
    provenance: P,
  ): string;
};
const hash = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
class Deadline extends Error {}
function bounded<T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) return Promise.reject(new Deadline());
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Deadline());
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve()
      .then(() => {
        if (signal.aborted) throw new Deadline();
        return operation();
      })
      .then(
        (value) => {
          signal.removeEventListener("abort", abort);
          if (signal.aborted) reject(new Deadline());
          else resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", abort);
          reject(error);
        },
      );
  });
}
export async function prepareCompositeImageCore<
  P extends CompositeCoreProvenance,
  R extends CompositeCoreRendered,
  I extends { publicUrl: string },
>(
  input: Omit<RecoveryCompositePreparationInput, "logo"> & {
    logo: ConversationPreparedBrandImage | null;
    provenance: P;
  },
  deps: Pick<
    RecoveryCompositePreparationDependencies,
    "fetcher" | "transportFactory" | "probe" | "now" | "onError" | "onStage"
  >,
  strategy: CompositeCoreStrategy<P, R, I>,
  startedAt?: number,
  maxBudgetMs = 5_000,
): Promise<CompositeCoreResult<I>> {
  const now = deps.now ?? Date.now,
    start = startedAt ?? now();
  let stage: RecoveryCompositePreparationStage = "CONFIGURATION";
  const enter = <T extends RecoveryCompositePreparationStage>(next: T): T => {
    deps.onStage?.(next);
    return next;
  };
  enter(stage);
  const duration = () => {
    const elapsed = now() - start;
    return Number.isFinite(elapsed)
      ? Math.max(0, Math.min(maxBudgetMs, elapsed))
      : 0;
  };
  const omitted = (
    reason: RecoveryCompositeOmission,
  ): CompositeCoreResult<I> => ({
    kind: "OMITTED",
    reason,
    stage,
    durationMs: duration(),
  });
  const budget =
    input.deadlineAt === undefined
      ? maxBudgetMs
      : Math.min(maxBudgetMs, input.deadlineAt - start - 1_000);
  if (
    !Number.isFinite(start) ||
    !Number.isSafeInteger(maxBudgetMs) ||
    maxBudgetMs > 2_147_483_647 ||
    !Number.isFinite(budget) ||
    budget <= 0 ||
    input.signal?.aborted
  )
    return omitted("MEDIA_DEADLINE");
  const origin = configuredCompositeOrigin(input.publicOrigin);
  try {
    const endpoint = new URL(input.r2.endpoint);
    if (
      !origin ||
      !isValidMediaBucket(input.bucketName) ||
      !input.r2.accessKeyId ||
      !input.r2.secretAccessKey ||
      endpoint.protocol !== "https:" ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash
    )
      return omitted("CONFIGURATION_UNAVAILABLE");
  } catch (error) {
    deps.onError?.({ stage, error });
    return omitted("CONFIGURATION_UNAVAILABLE");
  }
  let parsed: P;
  try {
    parsed = strategy.parseProvenance(input.provenance);
  } catch (error) {
    deps.onError?.({ stage, error });
    return omitted("UNSAFE_IMAGE_SOURCE");
  }
  const provenance = { data: parsed };
  let logo: ConversationPreparedBrandImage | null = null;
  let product: ConversationPreparedProductImage | null = null;
  try {
    const expectedLogo = provenance.data.logo;
    if (expectedLogo === null) {
      if (input.logo !== null) return omitted("SOURCE_IDENTITY_INVALID");
    } else {
      if (!input.logo) return omitted("SOURCE_IDENTITY_INVALID");
      logo = strategy.parseLogo(input.logo);
      if (
        stableJson(logo.origin) !== stableJson(expectedLogo.origin) ||
        logo.contentSha256 !== expectedLogo.contentSha256 ||
        logo.publicOrigin !== origin
      )
        return omitted("SOURCE_IDENTITY_INVALID");
    }
  } catch (error) {
    deps.onError?.({ stage, error });
    return omitted("UNSAFE_IMAGE_SOURCE");
  }
  try {
    const expected = provenance.data.product;
    if (expected === null) {
      if (input.product !== null) return omitted("SOURCE_IDENTITY_INVALID");
    } else {
      if (!input.product) return omitted("SOURCE_IDENTITY_INVALID");
      const p = strategy.parseProduct(input.product.image);
      const expectedKey = strategy.productKey(expected, p, provenance.data);
      if (
        input.product.platform !== expected.platform ||
        p.shopId !== expected.shopId ||
        p.productId !== expected.productId ||
        p.variantId !== expected.variantId ||
        p.contentSha256 !== expected.contentSha256 ||
        p.objectKey !== expectedKey ||
        p.publicUrl !== `${origin}/${expectedKey}`
      )
        return omitted("SOURCE_IDENTITY_INVALID");
      product = p;
    }
  } catch (error) {
    deps.onError?.({ stage, error });
    return omitted("SOURCE_IDENTITY_INVALID");
  }
  const controller = new AbortController(),
    abort = () => controller.abort();
  input.signal?.addEventListener("abort", abort, { once: true });
  if (input.signal?.aborted) abort();
  const timer = setTimeout(abort, budget),
    check = () => {
      if (now() >= start + budget) abort();
      if (controller.signal.aborted) throw new Deadline();
    };
  let transport: BrandR2Transport | undefined;
  try {
    check();
    stage = enter("SOURCE");
    const fetcher =
      deps.fetcher ??
      createSafeImageFetcher({
        timeoutMs: maxBudgetMs,
        maxRedirects: 0,
        maxBytes: 5 * 1024 * 1024 - 1,
      });
    const fetchSource = async (
      image: ConversationPreparedBrandImage | ConversationPreparedProductImage,
    ) => {
      const fetched = await bounded(
        () => fetcher.fetch(image.publicUrl, controller.signal),
        controller.signal,
      );
      check();
      const length = "sizeBytes" in image ? image.sizeBytes : image.byteLength;
      if (
        fetched.declaredContentType !== image.contentType ||
        fetched.bytes.length !== length ||
        hash(fetched.bytes) !== image.contentSha256
      )
        throw new RecoveryCompositeRenderError("SOURCE_IDENTITY_INVALID");
      return fetched.bytes;
    };
    const logoBytes = logo ? await fetchSource(logo) : null;
    check();
    const productBytes = product ? await fetchSource(product) : null;
    check();
    stage = enter("TRANSFORM");
    const rendered = await bounded(
      () =>
        strategy.render({
          provenance: provenance.data,
          logoBytes,
          productBytes,
          signal: controller.signal,
        }),
      controller.signal,
    );
    check();
    // Re-decode final encoded output even when a host injects a renderer; preserve the old verifier default.
    const dimensions = strategy.dimensions(provenance.data),
      limits = strategy.textLimits(provenance.data);
    const verified = await bounded(
      () =>
        verifyEncodedBrandImage(rendered.image.bytes, "image/jpeg", dimensions),
      controller.signal,
    );
    check();
    if (
      !Number.isSafeInteger(rendered.textBounds.width) ||
      !Number.isSafeInteger(rendered.textBounds.height) ||
      rendered.textBounds.width <= 0 ||
      rendered.textBounds.height <= 0 ||
      rendered.textBounds.width > limits.width ||
      rendered.textBounds.height > limits.height ||
      rendered.image.contentSha256 !== verified.contentSha256 ||
      rendered.image.sizeBytes !== verified.sizeBytes ||
      rendered.image.contentType !== verified.contentType ||
      !strategy.matches(provenance.data, rendered)
    )
      throw new RecoveryCompositeRenderError("IMAGE_TRANSFORM_FAILED");
    const tenantSha256 = hash(provenance.data.shopId),
      renderIdentitySha256 = strategy.renderIdentity(provenance.data);
    const objectKey = strategy.objectKey(
      provenance.data,
      tenantSha256,
      renderIdentitySha256,
      verified.contentSha256,
    );
    const prepared = strategy.prepareOutput({
      schemaVersion: 1,
      provenance: provenance.data,
      tenantSha256,
      renderIdentitySha256,
      publicOrigin: origin,
      publicUrl: `${origin}/${objectKey}`,
      objectKey,
      contentSha256: verified.contentSha256,
      contentType: verified.contentType,
      byteLength: verified.sizeBytes,
      width: verified.width,
      height: verified.height,
    });
    stage = enter("R2");
    transport = (deps.transportFactory ?? createBrandR2S3Transport)(input.r2);
    check();
    await bounded(
      () =>
        putGuardedImmutableR2Object({
          transportOrFactory: transport!,
          bucket: input.bucketName,
          objectKey,
          image: verified,
          expectedDimensions: dimensions,
          acceptsKey: (key) => key === objectKey,
          signal: controller.signal,
        }),
      controller.signal,
    );
    check();
    stage = enter("PUBLIC_PROBE");
    const probe =
      deps.probe ??
      createShopBrandPublicMediaProbe(
        createSafeImageFetcher({
          timeoutMs: maxBudgetMs,
          maxRedirects: 0,
          maxBytes: 5 * 1024 * 1024 - 1,
        }),
      );
    await bounded(
      () =>
        probe.verify(
          { url: prepared.publicUrl, image: verified },
          controller.signal,
        ),
      controller.signal,
    );
    check();
    stage = enter("READY");
    return {
      kind: "READY",
      image: prepared,
      stage,
      durationMs: duration(),
      textBounds: rendered.textBounds,
    };
  } catch (error) {
    deps.onError?.({ stage, error });
    if (
      controller.signal.aborted ||
      error instanceof Deadline ||
      now() >= start + budget
    )
      return omitted("MEDIA_DEADLINE");
    if (error instanceof RecoveryCompositeRenderError)
      return omitted(error.code);
    if (stage === "SOURCE")
      return omitted(
        error instanceof ShopBrandMediaError && error.code === "UNSAFE_SOURCE"
          ? "UNSAFE_IMAGE_SOURCE"
          : "SOURCE_UNAVAILABLE",
      );
    return omitted(
      stage === "TRANSFORM"
        ? "IMAGE_TRANSFORM_FAILED"
        : stage === "PUBLIC_PROBE"
          ? "PUBLIC_IMAGE_UNAVAILABLE"
          : "R2_UNAVAILABLE",
    );
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", abort);
    try {
      transport?.close?.();
    } catch (error) {
      deps.onError?.({ stage, error });
    }
  }
}
