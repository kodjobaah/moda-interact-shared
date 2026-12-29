import { createHash } from "node:crypto";
import { isIP } from "node:net";
import sharp from "sharp";
import {
  ConversationPreparedProductImageSchema,
  ConversationProductImageSourceSchema,
  type ConversationPreparedProductImage,
  type ConversationProductImageSource,
} from "../product-image.js";
import { stableJson } from "../wrapper-projection.js";
import {
  type SafeFetcher,
  type PublicMediaProbe,
  type VerifiedBrandImage,
  type ShopBrandR2Credentials,
  ShopBrandMediaError,
} from "./contracts.js";
import { createSafeImageFetcher } from "./safe-fetch.js";
import { createOutreachProductImageTransformer } from "./product-image-transformer.js";
import {
  createBrandR2S3Transport,
  putGuardedImmutableR2Object,
  type BrandR2Transport,
  isValidMediaBucket,
} from "./r2-writer.js";
import { createShopBrandPublicMediaProbe } from "./public-probe.js";
import { isPublicIpAddress } from "./network-policy.js";
import { verifyEncodedBrandImage } from "./metadata-verifier.js";
import { MAX_RECOVERY_PRODUCT_PHOTOS } from "../recovery-multipart.js";
import {
  loadProductRowLogo,
  renderBrandedProductRow,
  type ConversationProductImageBranding,
} from "./product-row-branding.js";

export type { ConversationProductImageBranding } from "./product-row-branding.js";

export type ConversationProductImageOmission =
  | "CONFIGURATION_UNAVAILABLE"
  | "UNSAFE_IMAGE_SOURCE"
  | "SOURCE_UNAVAILABLE"
  | "IMAGE_TRANSFORM_FAILED"
  | "R2_UNAVAILABLE"
  | "PUBLIC_IMAGE_UNAVAILABLE"
  | "MEDIA_DEADLINE";
export type ConversationProductImageStage =
  "CONFIGURATION" | "SOURCE" | "TRANSFORM" | "R2" | "PUBLIC_PROBE" | "READY";
export type ConversationProductImagePreparation =
  | {
      kind: "READY";
      image: ConversationPreparedProductImage;
      stage: "READY";
      durationMs: number;
    }
  | {
      kind: "OMITTED";
      reason: ConversationProductImageOmission;
      stage: ConversationProductImageStage;
      durationMs: number;
    };
export type ConversationProductImagePreparationInput = {
  source: ConversationProductImageSource;
  additionalSources?: readonly ConversationProductImageSource[];
  branding?: ConversationProductImageBranding;
  publicOrigin: string;
  signal?: AbortSignal;
  /** Original turn deadline in epoch milliseconds. A caller may instead supply an already bounded child signal. */
  deadlineAt?: number;
  maxBudgetMs?: number;
} & (
  | { bucketName: string; r2: ShopBrandR2Credentials; previewStorage?: never }
  | {
      previewStorage: (bytes: Buffer, signal: AbortSignal) => Promise<string>;
      bucketName?: never;
      r2?: never;
    }
);
export type ConversationProductImagePreparationDependencies = {
  fetcher?: SafeFetcher;
  transformer?: {
    transform(bytes: Buffer, signal?: AbortSignal): Promise<VerifiedBrandImage>;
  };
  transportFactory?: (credentials: ShopBrandR2Credentials) => BrandR2Transport;
  probe?: PublicMediaProbe;
  now?: () => number;
};
const KEY =
  /^conversation-products\/v1\/[a-f0-9]{64}\/[a-f0-9]{64}\/[a-f0-9]{64}\.jpg$/;
export const isConversationProductObjectKey = (key: string): boolean =>
  KEY.test(key);
const sha256 = (bytes: string | Buffer): string =>
  createHash("sha256").update(bytes).digest("hex");
export function conversationProductObjectKey(
  source: ConversationProductImageSource,
  contentSha256: string,
): string {
  const parsed = ConversationProductImageSourceSchema.parse(source);
  if (!/^[a-f0-9]{64}$/.test(contentSha256))
    throw new ShopBrandMediaError("OUTPUT_VERIFICATION_FAILED");
  return `conversation-products/v1/${sha256(parsed.shopId)}/${sha256(stableJson({ productId: parsed.productId, variantId: parsed.variantId }))}/${contentSha256}.jpg`;
}
function publicOrigin(value: string): string | null {
  try {
    const url = new URL(value),
      host = url.hostname.replace(/^\[|\]$/g, "");
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      (value !== url.origin && value !== url.origin + "/") ||
      host === "localhost" ||
      host.endsWith(".localhost") ||
      (isIP(host) && !isPublicIpAddress(host))
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}
class MediaDeadline extends Error {}

async function renderProductPhotoRow(
  photos: readonly VerifiedBrandImage[],
  signal: AbortSignal,
) {
  const width = 1125;
  const height = 600;
  const gap = 12;
  const columnWidth = Math.floor(
    (width - gap * (photos.length + 1)) / photos.length,
  );
  const overlays = await Promise.all(
    photos.map(async (photo, index) => ({
      input: await sharp(photo.bytes)
        .resize(columnWidth, height, {
          fit: "contain",
          background: "#ffffff",
        })
        .toBuffer(),
      top: 0,
      left: gap + index * (columnWidth + gap),
    })),
  );
  if (signal.aborted) throw new MediaDeadline();
  const canvas = sharp({
    create: { width, height, channels: 3, background: "#ffffff" },
  });
  const abort = () => {
    canvas.destroy();
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const bytes = await canvas
      .composite(overlays)
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer();
    return verifyEncodedBrandImage(bytes, "image/jpeg");
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

function bounded<T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) return Promise.reject(new MediaDeadline());
  return new Promise((resolve, reject) => {
    const abort = () => reject(new MediaDeadline());
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve()
      .then(() => {
        if (signal.aborted) throw new MediaDeadline();
        return operation();
      })
      .then(
        (value) => {
          signal.removeEventListener("abort", abort);
          if (signal.aborted) reject(new MediaDeadline());
          else resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", abort);
          reject(error);
        },
      );
  });
}
/** One optional preparation, no host authorization/config reads, provider sends or logs. */
export async function prepareConversationProductImage(
  input: ConversationProductImagePreparationInput,
  deps: ConversationProductImagePreparationDependencies = {},
): Promise<ConversationProductImagePreparation> {
  const now = deps.now ?? Date.now,
    start = now();
  const maxBudgetMs = input.maxBudgetMs ?? 5_000;
  const duration = () => {
    const elapsed = now() - start;
    return Number.isFinite(elapsed) && Number.isFinite(maxBudgetMs)
      ? Math.max(0, Math.min(maxBudgetMs, elapsed))
      : 0;
  };
  let stage: ConversationProductImageStage = "CONFIGURATION";
  const omitted = (
    reason: ConversationProductImageOmission,
  ): ConversationProductImagePreparation => ({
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
  const source = ConversationProductImageSourceSchema.safeParse(input.source);
  if (!source.success) return omitted("UNSAFE_IMAGE_SOURCE");
  const sources = [source.data];
  for (const candidate of input.additionalSources ?? []) {
    const parsed = ConversationProductImageSourceSchema.safeParse(candidate);
    if (
      !parsed.success ||
      parsed.data.shopId !== source.data.shopId ||
      parsed.data.platform !== source.data.platform ||
      sources.length >= MAX_RECOVERY_PRODUCT_PHOTOS ||
      sources.some(
        ({ productId, variantId }) =>
          productId === parsed.data.productId &&
          variantId === parsed.data.variantId,
      )
    )
      return omitted("UNSAFE_IMAGE_SOURCE");
    sources.push(parsed.data);
  }
  const origin = publicOrigin(input.publicOrigin);
  const previewStorage = input.previewStorage;
  if (
    !origin ||
    (!previewStorage &&
      (!isValidMediaBucket(input.bucketName) ||
        typeof input.r2.accessKeyId !== "string" ||
        !input.r2.accessKeyId ||
        typeof input.r2.secretAccessKey !== "string" ||
        !input.r2.secretAccessKey))
  )
    return omitted("CONFIGURATION_UNAVAILABLE");
  try {
    if (!previewStorage) {
      const endpoint = new URL(input.r2.endpoint);
      if (
        endpoint.protocol !== "https:" ||
        endpoint.username ||
        endpoint.password ||
        endpoint.search ||
        endpoint.hash
      )
        return omitted("CONFIGURATION_UNAVAILABLE");
    }
  } catch {
    return omitted("CONFIGURATION_UNAVAILABLE");
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  input.signal?.addEventListener("abort", abort, { once: true });
  if (input.signal?.aborted) abort();
  const timer = setTimeout(abort, budget);
  const checkDeadline = () => {
    if (now() >= start + budget) abort();
    if (controller.signal.aborted) throw new MediaDeadline();
  };
  let transport: BrandR2Transport | undefined;
  try {
    checkDeadline();
    stage = "SOURCE";
    const fetcher =
      deps.fetcher ?? createSafeImageFetcher({ timeoutMs: maxBudgetMs });
    let logo: ReturnType<typeof loadProductRowLogo> | null = null;
    if (input.branding?.logo) {
      const logoSignal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(Math.max(1, Math.min(1200, Math.floor(budget * 0.35)))),
      ]);
      logo = loadProductRowLogo(input.branding.logo, source.data.shopId, (url) =>
        bounded(() => fetcher.fetch(url, logoSignal), logoSignal),
      );
    }
    const transformer =
      deps.transformer ?? createOutreachProductImageTransformer();
    let readySources = sources;
    let image: VerifiedBrandImage;
    if (sources.length === 1) {
      const fetched = await bounded(
        () => fetcher.fetch(source.data.sourceUrl, controller.signal),
        controller.signal,
      );
      checkDeadline();
      stage = "TRANSFORM";
      image = await bounded(
        () => transformer.transform(fetched.bytes, controller.signal),
        controller.signal,
      );
    } else {
      // Leave time to compose, write and verify the row after independent image reads.
      const imageSignal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(Math.max(1, Math.floor(budget * 0.65))),
      ]);
      const results = await Promise.allSettled(
        sources.map(async (source) => {
          const result = await bounded(
            () => fetcher.fetch(source.sourceUrl, imageSignal),
            imageSignal,
          );
          const image = await bounded(
            () => transformer.transform(result.bytes, imageSignal),
            imageSignal,
          );
          return { source, image };
        }),
      );
      checkDeadline();
      const ready = results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      if (!ready.length) return omitted("SOURCE_UNAVAILABLE");
      readySources = ready.map(({ source }) => source);
      stage = "TRANSFORM";
      image =
        ready.length === 1
          ? ready[0]!.image
          : await bounded(
              () =>
                renderProductPhotoRow(
                  ready.map(({ image }) => image),
                  controller.signal,
                ),
              controller.signal,
            );
    }
    checkDeadline();
    if (input.branding) {
      stage = "TRANSFORM";
      const { shopName } = input.branding;
      const verifiedLogo = await logo;
      image = await bounded(
        () => renderBrandedProductRow(image, shopName, verifiedLogo, controller.signal),
        controller.signal,
      );
    }
    checkDeadline();
    const primary = readySources[0]!;
    const objectKey = conversationProductObjectKey(
      primary,
      image.contentSha256,
    );
    stage = "R2";
    const url = previewStorage
      ? await bounded(
          () => previewStorage(image.bytes, controller.signal),
          controller.signal,
        )
      : `${origin}/${objectKey}`;
    checkDeadline();
    if (new URL(url).origin !== origin) return omitted("UNSAFE_IMAGE_SOURCE");
    const prepared = ConversationPreparedProductImageSchema.parse({
      schemaVersion: 1,
      shopId: primary.shopId,
      productId: primary.productId,
      variantId: primary.variantId,
      ...(readySources.length > 1
        ? {
            productPairs: readySources.map(({ productId, variantId }) => ({
              productId,
              variantId,
            })),
          }
        : {}),
      publicUrl: url,
      objectKey,
      contentSha256: image.contentSha256,
      contentType: image.contentType,
      byteLength: image.sizeBytes,
      width: image.width,
      height: image.height,
    });
    if (previewStorage) {
      stage = "READY";
      return { kind: "READY", image: prepared, stage, durationMs: duration() };
    }
    if (controller.signal.aborted) throw new MediaDeadline();
    transport = (deps.transportFactory ?? createBrandR2S3Transport)(input.r2);
    checkDeadline();
    await bounded(
      () =>
        putGuardedImmutableR2Object({
          transportOrFactory: transport!,
          bucket: input.bucketName,
          objectKey,
          image,
          acceptsKey: (key) =>
            isConversationProductObjectKey(key) && key === objectKey,
          signal: controller.signal,
        }),
      controller.signal,
    );
    checkDeadline();
    stage = "PUBLIC_PROBE";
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
      () => probe.verify({ url: prepared.publicUrl, image }, controller.signal),
      controller.signal,
    );
    checkDeadline();
    stage = "READY";
    return { kind: "READY", image: prepared, stage, durationMs: duration() };
  } catch (error) {
    if (
      controller.signal.aborted ||
      error instanceof MediaDeadline ||
      now() >= start + budget
    )
      return omitted("MEDIA_DEADLINE");
    if (stage === "SOURCE")
      return omitted(
        error instanceof ShopBrandMediaError && error.code === "UNSAFE_SOURCE"
          ? "UNSAFE_IMAGE_SOURCE"
          : "SOURCE_UNAVAILABLE",
      );
    if (stage === "TRANSFORM") return omitted("IMAGE_TRANSFORM_FAILED");
    return omitted(
      stage === "PUBLIC_PROBE" ? "PUBLIC_IMAGE_UNAVAILABLE" : "R2_UNAVAILABLE",
    );
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", abort);
    try {
      transport?.close?.();
    } catch {
      /* Closing an owned transport cannot change the bounded outcome. */
    }
  }
}
