import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import {
  CommerceAnswerPresentationSelectionSchema,
  CommerceResponseDispositionSchema,
  EMPTY_RESPONSE_CONTRACT,
  finalResponseSchema,
  verifyCommerceAnswerPresentationSelection,
} from "./index.js";
import {
  composeCommerceWhatsAppPreview,
  verifyCommerceProductFacts,
} from "./presentation/index.js";
const pair = { productId: "p1", variantId: null };
test("public detail selection is bounded, exact and strict", () => {
  assert.equal(
    CommerceResponseDispositionSchema.parse("PRODUCT_DETAILS"),
    "PRODUCT_DETAILS",
  );
  assert.deepEqual(
    CommerceAnswerPresentationSelectionSchema.parse({
      productDetailSelections: [pair],
      responseDisposition: "PRODUCT_DETAILS",
    }),
    { productDetailSelections: [pair], responseDisposition: "PRODUCT_DETAILS" },
  );
  for (const value of [
    [pair, pair],
    Array.from({ length: 5 }, (_, i) => ({ ...pair, productId: String(i) })),
    [{ ...pair, productId: "" }],
    [{ ...pair, variantId: 4 }],
    [{ ...pair, description: "invented" }],
  ])
    assert.equal(
      CommerceAnswerPresentationSelectionSchema.safeParse({
        productDetailSelections: value,
      }).success,
      false,
    );
  assert.equal(
    CommerceAnswerPresentationSelectionSchema.safeParse({ arbitraryFacts: [] })
      .success,
    false,
  );
});
test("canonical verifier keeps both fact and option selections", () => {
  const selection = {
    productOptionSelections: [pair],
    productDetailSelections: [pair],
  };
  assert.deepEqual(verifyCommerceAnswerPresentationSelection(selection), {
    kind: "verified",
    selection,
  });
  assert.deepEqual(
    verifyCommerceAnswerPresentationSelection({
      productDetailSelections: [pair, pair],
    }),
    { kind: "limitation", reason: "INVALID_SELECTION" },
  );
  assert.equal(
    verifyCommerceAnswerPresentationSelection({
      productOptionSelections: [],
      productDetailSelections: [pair],
    }).kind,
    "verified",
  );
  assert.deepEqual(verifyCommerceProductFacts([pair, pair], []), {
    kind: "limitation",
    reason: "INVALID_SELECTION",
  });
});
test("legacy options and strict shape composition remain compatible", () => {
  const legacy = {
    productOptionSelections: [pair],
    responseDisposition: "PRODUCT_OPTIONS",
  };
  assert.deepEqual(
    CommerceAnswerPresentationSelectionSchema.parse(legacy),
    legacy,
  );
  assert.deepEqual(CommerceAnswerPresentationSelectionSchema.parse({}), {});
  const projected = z
    .strictObject({ other: z.string() })
    .extend(CommerceAnswerPresentationSelectionSchema.shape);
  assert.equal(
    projected.safeParse({
      other: "x",
      productDetailSelections: [pair],
      responseDisposition: "PRODUCT_DETAILS",
    }).success,
    true,
  );
  assert.equal(projected.safeParse({ other: "x", unknown: 1 }).success, false);
});

test("JSON authoring projection retains bounded strict detail identities", () => {
  const schema = z.toJSONSchema(CommerceAnswerPresentationSelectionSchema, {
    io: "output",
    unrepresentable: "any",
  });
  const detail = schema.properties!.productDetailSelections!;
  assert.equal(typeof detail, "object");
  if (typeof detail !== "object") throw new Error("Missing detail projection");
  assert.equal(detail.type, "array");
  assert.equal(detail.maxItems, 4);
  assert.equal(
    (detail.items as Record<string, unknown>).additionalProperties,
    false,
  );
  const disposition = schema.properties!.responseDisposition!;
  if (typeof disposition !== "object")
    throw new Error("Missing disposition projection");
  assert.equal(disposition.enum!.includes("PRODUCT_DETAILS"), true);
  assert.equal(schema.additionalProperties, false);
});

test("four exact Shopify variants pass the pinned contract and render verified prices in order", () => {
  const selections = Array.from({ length: 4 }, (_, i) => ({
    productId: `gid://shopify/Product/${i + 1}`,
    variantId: `gid://shopify/ProductVariant/${i + 10}`,
  }));
  const schema = z.toJSONSchema(CommerceAnswerPresentationSelectionSchema, {
    io: "output",
    unrepresentable: "any",
  });
  const envelope = finalResponseSchema({
    ...EMPTY_RESPONSE_CONTRACT,
    detailsSchema: {
      type: "object",
      properties: {
        productDetailSelections: {
          type: "array",
          maxItems: (schema.properties!.productDetailSelections as { maxItems: number }).maxItems,
          items: {
            type: "object",
            properties: {
              productId: { type: "string", minLength: 1, maxLength: 128 },
              variantId: { type: ["string", "null"], minLength: 1, maxLength: 128 },
            },
            required: ["productId", "variantId"],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  }).parse({
    answerKind: "ANSWER",
    replyText: "I checked the four basket items.",
    referralReason: null,
    detectedLanguageTag: null,
    detectedLanguageConfidence: null,
    evidenceIds: [],
    details: { productDetailSelections: selections },
  });
  const facts = verifyCommerceProductFacts(
    selections,
    selections.map((id, i) => ({
      ...id,
      title: `Snowboard ${i + 1}`,
      url: null,
      available: true,
      unitPrice: `${100 + i}.00`,
      currency: "GBP",
      productType: null,
      vendor: null,
      observedAt: "2026-12-27T00:00:00Z",
    })),
  );
  assert.equal(facts.kind, "verified");
  if (facts.kind !== "verified") return;
  const reply = composeCommerceWhatsAppPreview({
    envelope,
    responseStyle: "AGENT",
    locale: "en",
    recoveryLayouts: { singleItemHeading: "BOLD", multipleItemMarkers: "BULLETS" },
    presentation: {
      schemaVersion: 1,
      brandName: null,
      locale: "en",
      disposition: "PRODUCT_DETAILS",
      storeUrl: "https://shop.example.test",
      products: [],
      optionFacts: [],
      productFacts: facts.productFacts,
      requiresShipping: null,
      policyUrl: null,
      includeNoVerifiedOffer: false,
    },
  });
  assert.equal(reply.kind, "ready", JSON.stringify(reply));
  if (reply.kind !== "ready") return;
  assert.deepEqual([...reply.body.matchAll(/Snowboard \d/g)].map((match) => match[0]), [
    "Snowboard 1", "Snowboard 2", "Snowboard 3", "Snowboard 4",
  ]);
  assert.match(reply.body, /£103\.00/);
});
