import { z } from "zod";
import { RecoveryCompositeBrandOriginV2Schema } from "../composite-image-v2.js";
import { RecoveryCompositeProfileSchema } from "../composite-profile.js";

/** A separate marketing asset, not a conversation plan or a send authorization. */
export const RecoveryOutreachCompositeContextV1Schema = z.strictObject({
  shopId: z.string(),
  shopName: z.string(),
  shopSite: z.string(),
  platform: z.enum(["SHOPIFY", "WOOCOMMERCE"]),
  checkoutRecoveryId: z.string(),
  outreachAttemptId: z.string(),
  generation: z.number(),
  stage: z.enum(["INITIAL", "FOLLOW_UP"]),
  offer: z.enum(["NO_OFFER", "CODE_OFFER", "AUTOMATIC_OFFER"]),
  registrationId: z.string(),
  submittedContentHash: z.string(),
  commonReferenceHash: z.string(),
});
export type RecoveryOutreachCompositeContextV1 = z.infer<
  typeof RecoveryOutreachCompositeContextV1Schema
>;
/** Host-attested current basket product derivative; never supplied by the model. */
export const OutreachCompositeProductSourceV1Schema = z.strictObject({
  shopId: z.string(),
  platform: z.enum(["SHOPIFY", "WOOCOMMERCE"]),
  checkoutRecoveryId: z.string(),
  outreachAttemptId: z.string(),
  generation: z.number(),
  productId: z.string(),
  variantId: z.string().nullable(),
  preparedAt: z.string(),
  objectKey: z.string(),
  contentSha256: z.string(),
  byteLength: z.number(),
  contentType: z.literal("image/jpeg"),
  width: z.literal(1125),
  height: z.literal(600),
});
export type OutreachCompositeProductSourceV1 = z.infer<
  typeof OutreachCompositeProductSourceV1Schema
>;
export const RecoveryOutreachCompositeProvenanceV1Schema =
  RecoveryOutreachCompositeContextV1Schema.extend({
    schemaVersion: z.literal(1),
    rendererVersion: z.literal("RECOVERY_OUTREACH_COMPOSITE_V1"),
    logo: z
      .strictObject({
        origin: RecoveryCompositeBrandOriginV2Schema,
        contentSha256: z.string(),
      })
      .nullable(),
    product: OutreachCompositeProductSourceV1Schema,
    profile: RecoveryCompositeProfileSchema,
    profileSha256: z.string(),
    fontResourceSha256: z.string(),
    runtimeSha256: z.string(),
  });
export type RecoveryOutreachCompositeProvenanceV1 = z.infer<
  typeof RecoveryOutreachCompositeProvenanceV1Schema
>;
export const RecoveryPreparedOutreachCompositeImageV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal("RECOVERY_OUTREACH_COMPOSITE_IMAGE"),
  provenance: RecoveryOutreachCompositeProvenanceV1Schema,
  tenantSha256: z.string(),
  renderIdentitySha256: z.string(),
  publicOrigin: z.string(),
  publicUrl: z.string(),
  objectKey: z.string(),
  contentSha256: z.string(),
  contentType: z.literal("image/jpeg"),
  byteLength: z.number(),
  width: z.number(),
  height: z.number(),
});
export type RecoveryPreparedOutreachCompositeImageV1 = z.infer<
  typeof RecoveryPreparedOutreachCompositeImageV1Schema
>;
