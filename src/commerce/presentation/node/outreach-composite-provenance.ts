import { createHash } from "node:crypto";
import {
  assertRecoveryCompositeTextAllocationV2,
  readRecoveryCompositeProfile,
  type RecoveryCompositeProfile,
} from "../composite-profile.js";
import { stableJson } from "../wrapper-projection.js";
import { normalizeOutreachMerchantSite } from "./outreach-merchant-site.js";
import {
  buildOutreachProductObjectKey,
  isOutreachProductObjectKey,
} from "./outreach-product-object-key.js";
import { configuredCompositeOrigin } from "./composite-public-origin.js";

import {
  RecoveryOutreachCompositeProvenanceV1Schema,
  RecoveryPreparedOutreachCompositeImageV1Schema,
  type RecoveryOutreachCompositeContextV1,
  type RecoveryOutreachCompositeProvenanceV1,
  type RecoveryPreparedOutreachCompositeImageV1,
} from "./outreach-composite-contracts.js";

export const outreachCompositeHash = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");
const SHA256 = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const invalid = (): never => {
  throw new Error("OUTREACH_COMPOSITE_IDENTITY_INVALID");
};

/** The profile is the frozen Admin profile, never a renderer-selected default.
 * Product placement must be wholly below the merchant header. */
export function readOutreachCompositeProfile(
  raw: unknown,
  profileSha256: string,
): RecoveryCompositeProfile {
  const p = readRecoveryCompositeProfile(
    raw,
    profileSha256,
    outreachCompositeHash,
  );
  if (
    p.withProductHeight <= p.headerOnlyHeight ||
    p.productTop < p.headerOnlyHeight ||
    (p.logoLeft < p.textLeft + p.textWidth &&
      p.logoLeft + p.logoWidth > p.textLeft &&
      p.logoTop < p.textTop + p.textHeight &&
      p.logoTop + p.logoHeight > p.textTop)
  )
    invalid();
  return p;
}

/** In the absence of branding, the text occupies the union of the two header
 * slots. It cannot overlap the product region, or invent a substitute logo. */
export function outreachCompositeGeometry(
  p: RecoveryCompositeProfile,
  hasLogo: boolean,
): RecoveryCompositeProfile {
  if (hasLogo) return p;
  const textLeft = Math.min(p.logoLeft, p.textLeft);
  const textTop = Math.min(p.logoTop, p.textTop);
  return {
    ...p,
    textLeft,
    textTop,
    textWidth:
      Math.max(p.logoLeft + p.logoWidth, p.textLeft + p.textWidth) - textLeft,
    textHeight:
      Math.max(p.logoTop + p.logoHeight, p.textTop + p.textHeight) - textTop,
  };
}

function merchantSite(site: string) {
  const segment = normalizeOutreachMerchantSite(site);
  if (!segment || /[?#]/.test(site)) return invalid();
  const url = new URL(site.includes("://") ? site : `https://${site}`);
  if (url.search || url.hash || url.username || url.password || url.port)
    return invalid();
  return { segment, domain: url.hostname, display: url.href.replace(/\/$/, "") };
}
export function outreachCompositeHeaderText(
  p: RecoveryOutreachCompositeContextV1,
): string {
  const site = merchantSite(p.shopSite);
  if (
    !p.shopName.trim() ||
    p.shopName !== p.shopName.trim() ||
    p.shopName.length > 200 ||
    /[\x00-\x1f\x7f]/.test(p.shopName)
  )
    return invalid();
  return p.shopName === site.display
    ? site.display
    : `${p.shopName}\n${site.display}`;
}

export function readRecoveryOutreachCompositeProvenanceV1(
  raw: unknown,
): RecoveryOutreachCompositeProvenanceV1 {
  const p = RecoveryOutreachCompositeProvenanceV1Schema.parse(raw);
  const site = merchantSite(p.shopSite);
  const profile = readOutreachCompositeProfile(p.profile, p.profileSha256);
  const q = p.product;
  if (
    ![p.shopId, p.checkoutRecoveryId, p.outreachAttemptId, p.registrationId].every(
      (v) => ID.test(v),
    ) ||
    !Number.isSafeInteger(p.generation) ||
    p.generation < 0 ||
    ![
      p.submittedContentHash,
      p.commonReferenceHash,
      p.fontResourceSha256,
      p.runtimeSha256,
      q.contentSha256,
    ].every((v) => SHA256.test(v)) ||
    q.shopId !== p.shopId ||
    q.platform !== p.platform ||
    q.checkoutRecoveryId !== p.checkoutRecoveryId ||
    q.outreachAttemptId !== p.outreachAttemptId ||
    q.generation !== p.generation ||
    !Number.isSafeInteger(q.byteLength) ||
    q.byteLength <= 0 ||
    q.byteLength >= 5 * 1024 * 1024
  )
    invalid();
  const preparedAt = new Date(q.preparedAt);
  if (
    !Number.isFinite(preparedAt.getTime()) ||
    preparedAt.toISOString() !== q.preparedAt
  )
    invalid();
  if (
    !isOutreachProductObjectKey(q.objectKey) ||
    q.objectKey !== buildOutreachProductObjectKey({
      platform: p.platform,
      merchantSite: site.segment,
      preparedAt,
      outreachAttemptId: p.outreachAttemptId,
      providerProductId: q.productId,
      providerVariantId: q.variantId,
      contentSha256: q.contentSha256,
    })
  )
    invalid();
  if (p.logo !== null) {
    const o = p.logo.origin;
    if (
      o.kind !== "SHOP_BRAND" ||
      o.shopId !== p.shopId ||
      o.shopDomain !== site.domain ||
      !["LOGO", "SQUARE_LOGO"].includes(o.role) ||
      !Number.isSafeInteger(o.sourceGeneration) ||
      o.sourceGeneration <= 0 ||
      !/^sha256:[a-f0-9]{64}$/.test(o.sourceFingerprint) ||
      !SHA256.test(p.logo.contentSha256)
    )
      invalid();
  }
  assertRecoveryCompositeTextAllocationV2(
    outreachCompositeGeometry(profile, p.logo !== null),
    outreachCompositeHeaderText(p),
  );
  return p;
}

export function digestRecoveryOutreachCompositeIdentityV1(
  p: RecoveryOutreachCompositeProvenanceV1,
): string {
  return outreachCompositeHash(
    stableJson(readRecoveryOutreachCompositeProvenanceV1(p)),
  );
}

/** Merchant-readable namespace plus immutable tenant, attempt and byte identity. */
export function outreachCompositeObjectKey(
  p: RecoveryOutreachCompositeProvenanceV1,
  contentSha256: string,
): string {
  if (!SHA256.test(contentSha256)) return invalid();
  const identity = digestRecoveryOutreachCompositeIdentityV1(p);
  const date = p.product.preparedAt.slice(0, 10).replace(/-/g, "/");
  const key = `outreach-composites/v1/${p.platform.toLowerCase()}/${merchantSite(p.shopSite).segment}/${date}/${p.outreachAttemptId}/${outreachCompositeHash(p.shopId)}/${identity}/${contentSha256}.jpg`;
  if (Buffer.byteLength(key, "utf8") > 1024) return invalid();
  return key;
}

export function readRecoveryPreparedOutreachCompositeImageV1(
  raw: unknown,
): RecoveryPreparedOutreachCompositeImageV1 {
  const image = RecoveryPreparedOutreachCompositeImageV1Schema.parse(raw);
  const p = readRecoveryOutreachCompositeProvenanceV1(image.provenance);
  if (
    !configuredCompositeOrigin(image.publicOrigin) ||
    image.tenantSha256 !== outreachCompositeHash(p.shopId) ||
    image.renderIdentitySha256 !== digestRecoveryOutreachCompositeIdentityV1(p) ||
    image.objectKey !== outreachCompositeObjectKey(p, image.contentSha256) ||
    image.publicUrl !== `${image.publicOrigin}/${image.objectKey}` ||
    image.width !== p.profile.canvasWidth ||
    image.height !== p.profile.withProductHeight ||
    !Number.isSafeInteger(image.byteLength) ||
    image.byteLength <= 0 ||
    image.byteLength >= 5 * 1024 * 1024
  )
    invalid();
  return image;
}

/** Call with independently trusted frozen provenance and the current configured
 * public origin. The host must still revalidate checkout/attempt/registration. */
export function assertRecoveryOutreachCompositeBindingV1(
  raw: unknown,
  expected: RecoveryOutreachCompositeProvenanceV1,
  publicOrigin: string,
): RecoveryPreparedOutreachCompositeImageV1 {
  const image = readRecoveryPreparedOutreachCompositeImageV1(raw);
  if (
    image.publicOrigin !== publicOrigin ||
    stableJson(image.provenance) !==
      stableJson(readRecoveryOutreachCompositeProvenanceV1(expected))
  )
    invalid();
  return image;
}
