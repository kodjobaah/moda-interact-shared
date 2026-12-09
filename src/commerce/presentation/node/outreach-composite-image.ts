import type { RecoveryCompositeProfile } from "../composite-profile.js";
import type { ConversationPreparedBrandImage } from "../brand-image.js";
import {
  readCompositeBrandSourceV2,
  readCompositeProductSourceV2,
} from "./composite-source-v2.js";
import {
  prepareCompositeImageCore,
  type CompositeCoreResult,
} from "./composite-preparation-core.js";
import type {
  RecoveryCompositePreparationInput,
  RecoveryCompositePreparationDependencies,
} from "./composite-preparation-types.js";
import { createRecoveryOutreachCompositeRendererV1 } from "./outreach-composite-renderer.js";
import {
  readRecoveryOutreachCompositeProvenanceV1,
  readRecoveryPreparedOutreachCompositeImageV1,
  outreachCompositeObjectKey,
  digestRecoveryOutreachCompositeIdentityV1,
  outreachCompositeGeometry,
} from "./outreach-composite-provenance.js";
import {
  RecoveryOutreachCompositeContextV1Schema,
  OutreachCompositeProductSourceV1Schema,
  type RecoveryOutreachCompositeContextV1,
  type OutreachCompositeProductSourceV1,
  type RecoveryOutreachCompositeProvenanceV1,
  type RecoveryPreparedOutreachCompositeImageV1,
} from "./outreach-composite-contracts.js";

const DEFAULT_OUTREACH_COMPOSITE_MAX_BUDGET_MS = 30_000;
const MAX_TIMER_MS = 2_147_483_647;

export type RecoveryOutreachCompositePreparationInputV1 = Omit<
  RecoveryCompositePreparationInput,
  "logo" | "product" | "deadlineAt"
> & {
  context: RecoveryOutreachCompositeContextV1;
  profile: RecoveryCompositeProfile;
  profileSha256: string;
  logo: ConversationPreparedBrandImage | null;
  product: OutreachCompositeProductSourceV1;
  deadlineAt: number;
  maxBudgetMs?: number;
};
export type RecoveryOutreachCompositePreparationV1 =
  CompositeCoreResult<RecoveryPreparedOutreachCompositeImageV1> & {
    deadlinePreflight?: Readonly<{
      invalidStart: boolean;
      invalidDeadline: boolean;
      invalidBudgetCeiling: boolean;
      insufficientTime: boolean;
      signalAborted: boolean;
      remainingMs: number | null;
    }>;
  };

/** Only produces a verified immutable media asset. It does not authorize a
 * send, determine eligibility, alter the basket, or select a Meta template. */
export async function prepareRecoveryOutreachCompositeImageV1(
  input: RecoveryOutreachCompositePreparationInputV1,
  deps: RecoveryCompositePreparationDependencies = {},
): Promise<RecoveryOutreachCompositePreparationV1> {
  const now = deps.now ?? Date.now;
  const start = now();
  const remainingMs = input.deadlineAt - start;
  const maxBudgetMs =
    input.maxBudgetMs ?? DEFAULT_OUTREACH_COMPOSITE_MAX_BUDGET_MS;
  const checks = {
    invalidStart: !Number.isFinite(start),
    invalidDeadline: !Number.isFinite(input.deadlineAt),
    invalidBudgetCeiling:
      !Number.isSafeInteger(maxBudgetMs) ||
      maxBudgetMs <= 0 ||
      maxBudgetMs > MAX_TIMER_MS,
    insufficientTime: Number.isFinite(remainingMs) && remainingMs <= 1_000,
    signalAborted: input.signal?.aborted === true,
  };
  if (Object.values(checks).some(Boolean))
    return {
      kind: "OMITTED",
      reason: "MEDIA_DEADLINE",
      stage: "CONFIGURATION",
      durationMs: 0,
      deadlinePreflight: {
        ...checks,
        remainingMs: Number.isFinite(remainingMs) ? remainingMs : null,
      },
    };
  let renderer: ReturnType<typeof createRecoveryOutreachCompositeRendererV1>;
  let p: RecoveryOutreachCompositeProvenanceV1;
  let logo: ConversationPreparedBrandImage | null;
  try {
    renderer = createRecoveryOutreachCompositeRendererV1({
      profile: input.profile,
      profileSha256: input.profileSha256,
    });
    logo = input.logo === null ? null : readCompositeBrandSourceV2(input.logo);
    p = readRecoveryOutreachCompositeProvenanceV1({
      ...RecoveryOutreachCompositeContextV1Schema.parse(input.context),
      schemaVersion: 1,
      rendererVersion: "RECOVERY_OUTREACH_COMPOSITE_V1",
      product: OutreachCompositeProductSourceV1Schema.parse(input.product),
      logo: logo && { origin: logo.origin, contentSha256: logo.contentSha256 },
      profile: input.profile,
      profileSha256: input.profileSha256,
      fontResourceSha256: renderer.identity.fontResourceSha256,
      runtimeSha256: renderer.identity.runtimeSha256,
    });
  } catch (error) {
    deps.onError?.({ stage: "CONFIGURATION", error });
    return {
      kind: "OMITTED",
      reason: "SOURCE_IDENTITY_INVALID",
      stage: "CONFIGURATION",
      durationMs: 0,
    };
  }
  const q = p.product;
  // Reconstruct the URL from verified source identity; never accept a raw URL
  // from the model, storefront, or caller's product metadata.
  return prepareCompositeImageCore(
    {
      ...input,
      provenance: p,
      logo,
      product: {
        platform: q.platform,
        image: {
          schemaVersion: 1,
          shopId: q.shopId,
          productId: q.productId,
          variantId: q.variantId,
          objectKey: q.objectKey,
          publicUrl: `${input.publicOrigin}/${q.objectKey}`,
          contentSha256: q.contentSha256,
          byteLength: q.byteLength,
          contentType: q.contentType,
          width: q.width,
          height: q.height,
        },
      },
    },
    deps,
    {
      objectKey: (provenance, _tenant, _identity, content) =>
        outreachCompositeObjectKey(provenance, content),
      parseLogo: readCompositeBrandSourceV2,
      parseProduct: readCompositeProductSourceV2,
      productKey: (_product, image, provenance) => {
        if (image.byteLength !== provenance.product.byteLength)
          throw new Error("OUTREACH_COMPOSITE_SOURCE_LENGTH_INVALID");
        return provenance.product.objectKey;
      },
      parseProvenance: readRecoveryOutreachCompositeProvenanceV1,
      render: renderer.render,
      dimensions: (provenance) => ({
        width: provenance.profile.canvasWidth,
        height: provenance.profile.withProductHeight,
      }),
      textLimits: (provenance) => {
        const geometry = outreachCompositeGeometry(
          provenance.profile,
          provenance.logo !== null,
        );
        return { width: geometry.textWidth, height: geometry.textHeight };
      },
      matches: (provenance, result) =>
        result.profileSha256 === provenance.profileSha256 &&
        result.fontResourceSha256 === provenance.fontResourceSha256 &&
        result.runtimeSha256 === provenance.runtimeSha256,
      renderIdentity: digestRecoveryOutreachCompositeIdentityV1,
      prepareOutput: (raw) =>
        readRecoveryPreparedOutreachCompositeImageV1({
          ...(raw as object),
          kind: "RECOVERY_OUTREACH_COMPOSITE_IMAGE",
        }),
    },
    start,
    maxBudgetMs,
  );
}
