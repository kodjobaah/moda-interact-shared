import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { consumerProfileA as profile, fixtureV2, hash } from "./composite-v2.test-fixtures.js";
import { buildOutreachProductObjectKey } from "./outreach-product-object-key.js";
import { normalizeOutreachMerchantSite } from "./outreach-merchant-site.js";
import { SHOP_BRAND_CACHE_CONTROL, type BrandR2Transport } from "./r2-writer.js";
import type { RecoveryCompositePreparationDependencies } from "./composite-preparation-types.js";
import {
  prepareRecoveryOutreachCompositeImageV1,
  type RecoveryOutreachCompositePreparationInputV1,
} from "./outreach-composite-image.js";
import {
  assertRecoveryOutreachCompositeBindingV1,
  digestRecoveryOutreachCompositeIdentityV1,
  readRecoveryPreparedOutreachCompositeImageV1,
} from "./outreach-composite-provenance.js";
import { createRecoveryOutreachCompositeRendererV1 } from "./outreach-composite-renderer.js";
import { digestRecoveryCompositeProfile } from "../composite-profile.js";

async function harness(platform: "SHOPIFY" | "WOOCOMMERCE" = "SHOPIFY", hasLogo = false) {
  const fixture = await fixtureV2(profile, true);
  const productBytes = fixture.productBytes!;
  const publicOrigin = "https://media.example.com";
  const shopSite = platform === "SHOPIFY" ? "store.myshopify.com" : "https://myshop.com/shop";
  const context: RecoveryOutreachCompositePreparationInputV1["context"] = {
    shopId: "shop-1",
    shopName: "Demo Store",
    shopSite,
    platform,
    checkoutRecoveryId: "recovery-1",
    outreachAttemptId: "attempt-1",
    generation: 1,
    stage: "INITIAL",
    offer: "NO_OFFER",
    registrationId: "registration-1",
    submittedContentHash: "a".repeat(64),
    commonReferenceHash: "b".repeat(64),
  };
  const preparedAt = new Date("2026-12-04T05:00:00.000Z");
  const objectKey = buildOutreachProductObjectKey({
    platform,
    merchantSite: normalizeOutreachMerchantSite(shopSite)!,
    preparedAt,
    outreachAttemptId: context.outreachAttemptId,
    providerProductId: "30",
    providerVariantId: "31",
    contentSha256: hash(productBytes),
  });
  const domain = new URL(shopSite.includes("://") ? shopSite : `https://${shopSite}`).hostname;
  const logoKey = `shop-brands/${domain}/logo/sha256-${hash(fixture.logoBytes)}.jpg`;
  const input: RecoveryOutreachCompositePreparationInputV1 = {
    context,
    profile,
    profileSha256: fixture.profileSha256,
    product: {
      shopId: context.shopId,
      platform,
      checkoutRecoveryId: context.checkoutRecoveryId,
      outreachAttemptId: context.outreachAttemptId,
      generation: context.generation,
      productId: "30",
      variantId: "31",
      preparedAt: preparedAt.toISOString(),
      objectKey,
      contentSha256: hash(productBytes),
      byteLength: productBytes.length,
      contentType: "image/jpeg",
      width: 1125,
      height: 600,
    },
    logo: hasLogo ? {
      schemaVersion: 1,
      origin: { ...fixture.provenance.logo.origin, kind: "SHOP_BRAND", role: "LOGO", shopDomain: domain },
      status: "READY",
      kind: "R2_DERIVATIVE",
      publicOrigin,
      publicUrl: `${publicOrigin}/${logoKey}`,
      objectKey: logoKey,
      contentSha256: hash(fixture.logoBytes),
      contentType: "image/jpeg",
      sizeBytes: fixture.logoBytes.length,
      width: 1125,
      height: 600,
      verifiedAt: preparedAt.toISOString(),
    } : null,
    publicOrigin,
    bucketName: "public-media",
    r2: {
      endpoint: "https://account.r2.cloudflarestorage.com",
      accessKeyId: "test-access-key",
      secretAccessKey: "test-secret-key",
    },
    deadlineAt: 16_000,
  };
  const fetches: string[] = [];
  const errors: unknown[] = [];
  let stored: Awaited<ReturnType<BrandR2Transport["head"]>> | null = null;
  let output: Buffer | null = null;
  let puts = 0;
  let closes = 0;
  let probes = 0;
  const deps: RecoveryCompositePreparationDependencies = {
    now: () => 10_000,
    fetcher: {
      fetch: async (url) => {
        fetches.push(url);
        assert.ok(url === input.logo?.publicUrl || url === `${publicOrigin}/${objectKey}`);
        return { bytes: url === input.logo?.publicUrl ? fixture.logoBytes : productBytes, declaredContentType: "image/jpeg" };
      },
    },
    transportFactory: () => ({
      head: async () => {
        if (!stored) throw { $metadata: { httpStatusCode: 404 } };
        return stored;
      },
      put: async (put) => {
        puts++;
        assert.equal(put.IfNoneMatch, "*");
        assert.equal(put.CacheControl, SHOP_BRAND_CACHE_CONTROL);
        assert.ok(Buffer.isBuffer(put.Body));
        output = put.Body as Buffer;
        stored = { $metadata: {}, ContentType: put.ContentType, ContentLength: put.ContentLength, Metadata: put.Metadata, CacheControl: put.CacheControl };
      },
      close: () => { closes++; },
    }),
    probe: {
      verify: async ({ url, image }) => {
        probes++;
        assert.ok(url.startsWith(`${publicOrigin}/outreach-composites/v1/`));
        assert.deepEqual(image.bytes, output);
      },
    },
    onError: ({ error }) => { errors.push(error); },
  };
  return { input, deps, fixture, productBytes, fetches, errors, counts: () => ({ puts, closes, probes }), output: () => output };
}

for (const platform of ["SHOPIFY", "WOOCOMMERCE"] as const) {
  for (const hasLogo of [false, true]) {
    test(`${platform}: product stays below merchant identity; logo=${hasLogo}`, async () => {
      const h = await harness(platform, hasLogo);
      const result = await prepareRecoveryOutreachCompositeImageV1(h.input, h.deps);
      assert.equal(result.kind, "READY");
      if (result.kind !== "READY") return;
      assert.equal(result.image.provenance.logo === null, !hasLogo);
      assert.equal(result.image.provenance.product.productId, "30");
      assert.equal(result.image.height, profile.withProductHeight);
      assert.equal(h.fetches.length, hasLogo ? 2 : 1);
      assert.deepEqual(h.counts(), { puts: 1, closes: 1, probes: 1 });
      const output = h.output()!;
      const photo = await sharp(output).extract({ left: 560, top: 600, width: 1, height: 1 }).raw().toBuffer();
      assert.ok(photo[1] > 130 && photo[0] < 50);
      const header = await sharp(output).extract({ left: 0, top: 0, width: 1125, height: profile.headerOnlyHeight }).raw().toBuffer();
      assert.ok(header.some(n => n < 100));
      for (let i = 0; i < header.length; i += 3)
        assert.ok(!(header[i] < 50 && header[i+1] > 130 && header[i+2] < 100), "product must never occupy header pixels");
      assert.deepEqual(assertRecoveryOutreachCompositeBindingV1(result.image, result.image.provenance, h.input.publicOrigin), result.image);
      assert.throws(() => assertRecoveryOutreachCompositeBindingV1(result.image, { ...result.image.provenance, registrationId: "other-registration" }, h.input.publicOrigin));
      assert.throws(() => readRecoveryPreparedOutreachCompositeImageV1({ ...result.image, publicUrl: "https://foreign.example.com/image.jpg" }));
    });
  }
}

test("centres the rendered shop name vertically beside the logo", async () => {
  const h = await harness("SHOPIFY", true);
  const result = await prepareRecoveryOutreachCompositeImageV1(h.input, h.deps);
  assert.equal(result.kind, "READY");
  const output = h.output();
  assert.ok(output);
  const pixels = await sharp(output)
    .extract({
      left: profile.textLeft,
      top: profile.textTop,
      width: profile.textWidth,
      height: profile.textHeight,
    })
    .raw()
    .toBuffer();

  const textRows = [];
  const rowBytes = profile.textWidth * 3;
  for (let row = 0; row < profile.textHeight; row++) {
    if (
      pixels
        .subarray(row * rowBytes, (row + 1) * rowBytes)
        .some((channel) => channel < 64)
    ) {
      textRows.push(profile.textTop + row);
    }
  }
  assert.ok(textRows.length > 0);
  const textCentre = (textRows[0]! + textRows.at(-1)!) / 2;
  const logoCentre = profile.logoTop + profile.logoHeight / 2;
  assert.ok(
    Math.abs(textCentre - logoCentre) <= 3,
    `Text centre: ${textCentre}; logo centre: ${logoCentre}`,
  );
});

test("the storefront URL does not affect the rendered header", async () => {
  const rendered: Buffer[] = [];
  for (const platform of ["SHOPIFY", "WOOCOMMERCE"] as const) {
    const h = await harness(platform);
    const result = await prepareRecoveryOutreachCompositeImageV1(h.input, h.deps);
    assert.equal(result.kind, "READY");
    const output = h.output();
    assert.ok(output);
    rendered.push(
      await sharp(output)
        .extract({
          left: 0,
          top: 0,
          width: profile.canvasWidth,
          height: profile.headerOnlyHeight,
        })
        .raw()
        .toBuffer(),
    );
  }
  assert.deepEqual(rendered[0], rendered[1]);
});

test("all six outreach purposes are supported and frozen into distinct identities", async () => {
  const h = await harness();
  const r = await prepareRecoveryOutreachCompositeImageV1(h.input, h.deps);
  assert.equal(r.kind, "READY");
  if (r.kind !== "READY") return;
  const digests = new Set<string>();
  for (const stage of ["INITIAL", "FOLLOW_UP"] as const)
    for (const offer of ["NO_OFFER", "CODE_OFFER", "AUTOMATIC_OFFER"] as const)
      digests.add(digestRecoveryOutreachCompositeIdentityV1({ ...r.image.provenance, stage, offer }));
  assert.equal(digests.size, 6);
});

test("rejects foreign checkout, attempt, generation, merchant, source key and overlapping profile before I/O", async () => {
  const h = await harness();
  const p = h.input.product;
  const overlapping = { ...profile, productTop: profile.headerOnlyHeight - 1 };
  const invalid = [
    { ...h.input, product: { ...p, shopId: "other-shop" } },
    { ...h.input, product: { ...p, checkoutRecoveryId: "other-recovery" } },
    { ...h.input, product: { ...p, outreachAttemptId: "other-attempt" } },
    { ...h.input, product: { ...p, generation: 2 } },
    { ...h.input, product: { ...p, variantId: "other-variant" } },
    { ...h.input, product: { ...p, objectKey: p.objectKey.replace("store.myshopify.com", "other.myshopify.com") } },
    { ...h.input, profile: overlapping, profileSha256: digestRecoveryCompositeProfile(overlapping, hash) },
    { ...h.input, context: { ...h.input.context, shopSite: "https://store.myshopify.com/?token=secret" } },
  ];
  for (const input of invalid)
    assert.equal((await prepareRecoveryOutreachCompositeImageV1(input, h.deps)).kind, "OMITTED");
  assert.equal(h.fetches.length, 0);
  assert.equal(h.counts().puts, 0);
});

test("invalid source bytes are withheld and original diagnostic is forwarded", async () => {
  const h = await harness();
  const providerError = new Error("test provider failure");
  h.deps.fetcher = { fetch: async () => { throw providerError; } };
  const unavailable = await prepareRecoveryOutreachCompositeImageV1(h.input, h.deps);
  assert.equal(unavailable.kind, "OMITTED");
  if (unavailable.kind === "OMITTED") assert.equal(unavailable.stage, "SOURCE");
  assert.ok(h.errors.includes(providerError));
  h.deps.fetcher = { fetch: async () => ({ bytes: Buffer.from("changed"), declaredContentType: "image/jpeg" }) };
  const forged = await prepareRecoveryOutreachCompositeImageV1(h.input, h.deps);
  assert.equal(forged.kind, "OMITTED");
  if (forged.kind === "OMITTED") assert.equal(forged.reason, "SOURCE_IDENTITY_INVALID");
  assert.equal(h.counts().puts, 0);
});

test("no READY result on expired deadline or failed public byte verification", async () => {
  const h = await harness();
  const expired = await prepareRecoveryOutreachCompositeImageV1({ ...h.input, deadlineAt: 10_999 }, h.deps);
  assert.equal(expired.kind, "OMITTED");
  assert.equal(h.fetches.length, 0);
  h.deps.probe = { verify: async () => { throw new Error("public GET mismatch"); } };
  const failed = await prepareRecoveryOutreachCompositeImageV1(h.input, h.deps);
  assert.equal(failed.kind, "OMITTED");
  if (failed.kind === "OMITTED") assert.equal(failed.reason, "PUBLIC_IMAGE_UNAVAILABLE");
  assert.equal(h.counts().closes, 1);
});

test("outreach reports each failed deadline preflight check before media I/O", async () => {
  const h = await harness();
  const base = {
    invalidStart: false,
    invalidDeadline: false,
    invalidBudgetCeiling: false,
    insufficientTime: false,
    signalAborted: false,
    remainingMs: 6_000,
  };
  const aborted = AbortSignal.abort();
  const cases = [
    { start: NaN, expected: { ...base, invalidStart: true, remainingMs: null } },
    {
      deadlineAt: Infinity,
      expected: { ...base, invalidDeadline: true, remainingMs: null },
    },
    {
      deadlineAt: 11_000,
      expected: { ...base, insufficientTime: true, remainingMs: 1_000 },
    },
    { signal: aborted, expected: { ...base, signalAborted: true } },
    { maxBudgetMs: 0, expected: { ...base, invalidBudgetCeiling: true } },
    {
      start: NaN,
      deadlineAt: NaN,
      signal: aborted,
      expected: {
        ...base,
        invalidStart: true,
        invalidDeadline: true,
        signalAborted: true,
        remainingMs: null,
      },
    },
  ];
  for (const { start, expected, ...input } of cases) {
    const result = await prepareRecoveryOutreachCompositeImageV1(
      { ...h.input, ...input },
      { ...h.deps, now: () => start ?? 10_000 },
    );
    assert.deepEqual(result, {
      kind: "OMITTED",
      reason: "MEDIA_DEADLINE",
      stage: "CONFIGURATION",
      durationMs: 0,
      deadlinePreflight: expected,
    });
  }
  assert.equal(h.fetches.length, 0);
});

test("outreach honours the caller deadline and reports media stages", async () => {
  const h = await harness();
  const stages: string[] = [];
  let now = 10_000;
  let renderDurationMs = 6_000;
  const deps: RecoveryCompositePreparationDependencies = {
    ...h.deps,
    now: () => now,
    onStage: (stage) => {
      stages.push(stage);
      if (stage === "TRANSFORM") now += renderDurationMs;
    },
  };
  const expired = await prepareRecoveryOutreachCompositeImageV1(h.input, deps);
  assert.deepEqual(expired, {
    kind: "OMITTED",
    reason: "MEDIA_DEADLINE",
    stage: "TRANSFORM",
    durationMs: 6_000,
  });

  now = 10_000;
  stages.length = 0;
  const result = await prepareRecoveryOutreachCompositeImageV1(
    { ...h.input, deadlineAt: 23_000 },
    deps,
  );
  assert.equal(result.kind, "READY");
  assert.equal(result.durationMs, 6_000);
  assert.deepEqual(stages, [
    "CONFIGURATION",
    "SOURCE",
    "TRANSFORM",
    "R2",
    "PUBLIC_PROBE",
    "READY",
  ]);

  now = 10_000;
  const capped = await prepareRecoveryOutreachCompositeImageV1(
    { ...h.input, deadlineAt: 23_000, maxBudgetMs: 4_000 },
    deps,
  );
  assert.deepEqual(capped, {
    kind: "OMITTED",
    reason: "MEDIA_DEADLINE",
    stage: "TRANSFORM",
    durationMs: 4_000,
  });

  now = 10_000;
  renderDurationMs = 35_000;
  const raisedCeiling = await prepareRecoveryOutreachCompositeImageV1(
    { ...h.input, deadlineAt: 51_000, maxBudgetMs: 45_000 },
    deps,
  );
  assert.equal(raisedCeiling.kind, "READY");
  assert.equal(raisedCeiling.durationMs, 35_000);
});

test("renderer rejects absent product bytes or mismatched logo presence", async () => {
  const h = await harness();
  const r = await prepareRecoveryOutreachCompositeImageV1(h.input, h.deps);
  assert.equal(r.kind, "READY");
  if (r.kind !== "READY") return;
  const renderer = createRecoveryOutreachCompositeRendererV1(h.input);
  const input = { provenance: r.image.provenance, logoBytes: null, productBytes: h.productBytes };
  await assert.rejects(renderer.render({ ...input, productBytes: null }), { code: "SOURCE_IDENTITY_INVALID" });
  await assert.rejects(renderer.render({ ...input, logoBytes: h.fixture.logoBytes }), { code: "SOURCE_IDENTITY_INVALID" });
});
