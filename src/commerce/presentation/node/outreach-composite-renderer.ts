import type { RecoveryCompositeProfile } from "../composite-profile.js";
import { stableJson } from "../wrapper-projection.js";
import { loadCompositeFontAssets } from "./composite-font-assets.js";
import { getRecoveryCompositeRuntimeIdentityV2 } from "./composite-renderer-v2.js";
import { renderCompositeRaster } from "./composite-raster.js";
import { RecoveryCompositeRenderError } from "./composite-render-errors.js";
import {
  outreachCompositeGeometry,
  outreachCompositeHash,
  outreachCompositeHeaderText,
  readOutreachCompositeProfile,
  readRecoveryOutreachCompositeProvenanceV1,
} from "./outreach-composite-provenance.js";
import type { RecoveryOutreachCompositeProvenanceV1 } from "./outreach-composite-contracts.js";

/** Distinct renderer identity; existing conversation V2 identities stay unchanged. */
export function getRecoveryOutreachCompositeRuntimeIdentityV1(input: {
  profile: RecoveryCompositeProfile;
  profileSha256: string;
}) {
  readOutreachCompositeProfile(input.profile, input.profileSha256);
  const base = getRecoveryCompositeRuntimeIdentityV2(input);
  const runtime = Object.freeze({
    ...base.runtime,
    schemaVersion: 1,
    rendererVersion: "RECOVERY_OUTREACH_COMPOSITE_V1",
    absentLogoLayout: "UNION_OF_HEADER_SLOTS",
    headerTextPolicy: "SHOP_NAME_ONLY",
    headerTextAlignment: "LOGO_CENTER_WITHIN_TEXT_SLOT",
    productRequired: true,
  });
  return Object.freeze({
    fontResourceSha256: base.fontResourceSha256,
    runtimeSha256: outreachCompositeHash(stableJson(runtime)),
    runtime,
  });
}

export function createRecoveryOutreachCompositeRendererV1(options: {
  profile: RecoveryCompositeProfile;
  profileSha256: string;
}) {
  const profile = readOutreachCompositeProfile(
    options.profile,
    options.profileSha256,
  );
  const identity = getRecoveryOutreachCompositeRuntimeIdentityV1({
    profile,
    profileSha256: options.profileSha256,
  });
  let font: ReturnType<typeof loadCompositeFontAssets> | undefined;
  return {
    identity,
    async render(input: {
      provenance: RecoveryOutreachCompositeProvenanceV1;
      logoBytes: Buffer | null;
      productBytes: Buffer | null;
      signal?: AbortSignal;
    }) {
      if (input.signal?.aborted)
        throw new RecoveryCompositeRenderError("MEDIA_DEADLINE");
      const p = readRecoveryOutreachCompositeProvenanceV1(input.provenance);
      if (
        p.profileSha256 !== options.profileSha256 ||
        stableJson(p.profile) !== stableJson(profile) ||
        p.fontResourceSha256 !== identity.fontResourceSha256 ||
        p.runtimeSha256 !== identity.runtimeSha256 ||
        !input.productBytes
      )
        throw new RecoveryCompositeRenderError("SOURCE_IDENTITY_INVALID");
      const rendered = await renderCompositeRaster(
        input,
        {
          headerText: outreachCompositeHeaderText(p),
          logo: p.logo,
          product: p.product,
        },
        outreachCompositeGeometry(profile, p.logo !== null),
        {
          fontSize: profile.fontSize,
          spacing: profile.textLineSpacingPt,
          alignTextToLogo: true,
        },
        identity.runtime.jpeg,
        () => (font ??= loadCompositeFontAssets()),
      );
      return {
        ...rendered,
        profileSha256: p.profileSha256,
        fontResourceSha256: identity.fontResourceSha256,
        runtimeSha256: identity.runtimeSha256,
      };
    },
  };
}
