import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { evaluateInitialOutreach } from "./evaluate.js";
import {
  renderInitialOutreachPreview,
  renderStudioInitialOutreachPreview,
} from "./render.js";
import {
  StudioInitialOutreachRenderInputSchema,
  type InitialOutreachRenderInput,
  type StudioInitialOutreachRenderInput,
} from "./template-contracts.js";
import {
  fixture,
  ports,
  renderFixture,
  preparedBrandFixture,
  preparedBrandMediaFixture,
} from "./test-fixtures.js";
async function inputs() {
  const e = await evaluateInitialOutreach(fixture(), ports().value);
  assert.equal(e.kind, "ready");
  if (e.kind !== "ready") throw Error();
  const production = renderFixture(e);
  return { production, studio: studioOf(production) };
}
function studioOf(
  p: InitialOutreachRenderInput,
): StudioInitialOutreachRenderInput {
  const { preparedProjection, ...facts } = p;
  const r = preparedProjection!.variant.metaRegistration!;
  return {
    ...facts,
    template: {
      templateId: "existing-template",
      localeId: r.locale.id,
      languageTag: r.locale.languageTag,
      components: r.componentsSnapshot,
      bindings: r.parameterBindingsSnapshot,
    },
  };
}
test("Studio exact production text/parameters parity without any send metadata", async () => {
  const { production, studio } = await inputs();
  const a = renderInitialOutreachPreview(production),
    b = renderStudioInitialOutreachPreview(studio);
  assert.equal(a.kind, "ready");
  assert.equal(b.kind, "ready");
  if (a.kind === "ready" && b.kind === "ready") {
    assert.deepEqual(b.parameters, a.parameters);
    assert.equal(b.renderedText, a.renderedText);
    assert.equal(b.templateValidation, "NOT_EVALUATED");
    assert.equal(b.templateId, "existing-template");
  }
});
for (const [field, value] of [
  ["wabaId", "waba"],
  ["providerStatus", "APPROVED"],
  ["sender", "sender"],
  ["submittedContentHash", "a".repeat(64)],
  ["category", "MARKETING"],
  ["registration", {}],
] as const)
  test(`Studio strict metadata rejection ${field}`, async () => {
    const { studio } = await inputs();
    for (const raw of [
      { ...studio, [field]: value },
      { ...studio, template: { ...studio.template, [field]: value } },
    ]) {
      assert.equal(
        StudioInitialOutreachRenderInputSchema.safeParse(raw).success,
        false,
      );
      assert.deepEqual(renderStudioInitialOutreachPreview(raw as any), {
        kind: "refused",
        reasonCode: "INVALID_REQUEST",
      });
    }
  });
for (const field of [
  "providerStatus",
  "category",
  "submittedContentHash",
] as const)
  test(`production ${field} still fails closed; Studio absent metadata`, async () => {
    const { production, studio } = await inputs();
    production.preparedProjection!.variant.metaRegistration![field] =
      field === "submittedContentHash" ? "a".repeat(64) : "INVALID";
    assert.equal(renderInitialOutreachPreview(production).kind, "refused");
    assert.equal(renderStudioInitialOutreachPreview(studio).kind, "ready");
  });
test("Studio missing/unmatched binding and missing value reasons", async () => {
  const { studio } = await inputs();
  studio.template.bindings.body.pop();
  assert.deepEqual(renderStudioInitialOutreachPreview(studio), {
    kind: "refused",
    reasonCode: "BINDINGS_INVALID",
  });
  const { studio: s } = await inputs();
  s.variables.customerFirstName = null;
  assert.deepEqual(renderStudioInitialOutreachPreview(s), {
    kind: "refused",
    reasonCode: "BINDING_VALUE_UNAVAILABLE",
  });
});
test("Studio ready IMAGE independent of body brand media, missing image has no fallback", async () => {
  const { studio } = await inputs();
  studio.template.components.unshift({ type: "HEADER", format: "IMAGE" });
  studio.template.bindings.schemaVersion = 1;
  studio.template.bindings.headerMediaRole = "CHECKOUT_PRODUCT";
  assert.deepEqual(renderStudioInitialOutreachPreview(studio), {
    kind: "refused",
    reasonCode: "MEDIA_NOT_READY",
  });
  studio.headerMedia = {
    shopId: "shop-1",
    role: "CHECKOUT_PRODUCT",
    status: "READY",
    kind: "R2_DERIVATIVE",
    httpsUrl: "https://assets.example/product.webp",
  };
  studio.preparedBrand = preparedBrandFixture();
  studio.preparedBrandMedia = preparedBrandMediaFixture();
  studio.template.components[1] = { type: "BODY", text: "{{1}} {{2}}" };
  studio.template.bindings.body = [
    { position: 1, variable: "shopBrand.brandName" },
    { position: 2, variable: "shopBrand.logoUrl" },
  ];
  const r = renderStudioInitialOutreachPreview(studio);
  assert.equal(r.kind, "ready");
  if (r.kind === "ready") {
    assert.equal(
      r.renderedText,
      "Saved brand https://assets.example/logo.webp",
    );
    assert.deepEqual(r.headerPreview, studio.headerMedia);
  }
  studio.preparedBrand.shopId = "foreign";
  assert.deepEqual(renderStudioInitialOutreachPreview(studio), {
    kind: "refused",
    reasonCode: "IDENTITY_MISMATCH",
  });
  studio.preparedBrand = preparedBrandFixture();
  studio.preparedBrandMedia.squareLogo!.role = "LOGO";
  assert.deepEqual(renderStudioInitialOutreachPreview(studio), {
    kind: "refused",
    reasonCode: "MEDIA_NOT_READY",
  });
});
test("Studio exact BODY4096/4097 with header/footer", async () => {
  const { studio } = await inputs();
  studio.variables.checkoutUrl = "https://shop.example/" + "x".repeat(2000);
  studio.template.bindings.body.push(
    { position: 4, variable: "checkout.url" },
    { position: 5, variable: "checkout.url" },
  );
  const size =
    "Test customer".length +
    "Merchant".length +
    "2 × Custom label".length +
    2 * studio.variables.checkoutUrl.length;
  studio.template.components[0] = {
    type: "BODY",
    text: "a".repeat(4096 - size) + "{{1}}{{2}}{{3}}{{4}}{{5}}",
  };
  studio.template.components.unshift({
    type: "HEADER",
    format: "TEXT",
    text: "Welcome",
  });
  studio.template.components.splice(2, 0, { type: "FOOTER", text: "Footer" });
  const r = renderStudioInitialOutreachPreview(studio);
  assert.equal(r.kind, "ready");
  if (r.kind === "ready") {
    assert.equal(
      r.renderedText,
      "Welcome\n" +
        "a".repeat(4096 - size) +
        "Test customerMerchant2 × Custom label" +
        studio.variables.checkoutUrl.repeat(2) +
        "\nFooter",
    );
  }
  const body = studio.template.components[1]!;
  if (body.type !== "BODY") throw Error();
  body.text += "x";
  assert.deepEqual(renderStudioInitialOutreachPreview(studio), {
    kind: "refused",
    reasonCode: "MESSAGE_TOO_LARGE",
  });
});
test("Studio malformed URLs return INVALID_REQUEST", async () => {
  const { studio } = await inputs();
  studio.preparedBrandMedia = preparedBrandMediaFixture();
  studio.preparedBrandMedia.logo!.httpsUrl = "malformed";
  assert.deepEqual(renderStudioInitialOutreachPreview(studio), {
    kind: "refused",
    reasonCode: "INVALID_REQUEST",
  });
});
test("Studio never calls assignment selection: real module spy", () => {
  const result = execFileSync(
    process.execPath,
    [
      "--experimental-test-module-mocks",
      "--import",
      "tsx",
      "--input-type=module",
      "--eval",
      `
 import {mock} from 'node:test';
 import assert from 'node:assert/strict';
 let calls=0;
 mock.module('./src/commerce/outreach/selection.ts',{namedExports:{purposeFor(){calls++;throw Error('selection forbidden');},selectRecoveryAssignment(){calls++;throw Error('selection forbidden');}}});
 const {renderStudioInitialOutreachPreview,renderInitialOutreachPreview}=await import('./src/commerce/outreach/render.ts');
 const {evaluateInitialOutreach}=await import('./src/commerce/outreach/evaluate.ts');
 const {fixture,ports,renderFixture}=await import('./src/commerce/outreach/test-fixtures.ts');
 const e=await evaluateInitialOutreach(fixture(),ports().value);
 const production=renderFixture(e);const {preparedProjection,...facts}=production;const r=preparedProjection.variant.metaRegistration;
 const output=renderStudioInitialOutreachPreview({...facts,template:{templateId:'t',localeId:'l',languageTag:'en',components:r.componentsSnapshot,bindings:r.parameterBindingsSnapshot}});
 assert.equal(output.kind,'ready');assert.equal(calls,0);assert.throws(()=>renderInitialOutreachPreview(production),/selection forbidden/);assert.ok(calls>0);console.log('selection spy zero calls');
 `,
    ],
    { encoding: "utf8" },
  );
  assert.match(result, /selection spy zero calls/);
});
