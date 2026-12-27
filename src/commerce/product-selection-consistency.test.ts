import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeCommerceProductSelections,
  commerceProductSelectionConflict,
} from "./selection";
const pair = { productId: "28", variantId: null };
const variant = { productId: "28", variantId: "47" };
const other = { productId: "58", variantId: null };
const recommend = (identity: { productId: string; variantId: string | null }) => ({
  ...identity,
  scope: "PRODUCT_ONLY",
  basketLineId: null,
  quantity: 1,
  promotionKind: "NONE",
  offerIds: [],
});
test("unused empty selection slots normalize without changing text or actual selected products", () => {
  const details = {
    productDetailSelections: [pair],
    productRecommendations: [],
    productRecommendationVersion: "1",
    productOptionSelections: [],
  };
  assert.deepEqual(normalizeCommerceProductSelections(details), {
    productDetailSelections: [pair],
  });
  assert.equal(details.productRecommendationVersion, "1");
  assert.equal(
    commerceProductSelectionConflict(
      normalizeCommerceProductSelections(details),
    ),
    null,
  );
});
test("non-empty selection conflicts retain a deterministic exact reason", () => {
  assert.equal(
    commerceProductSelectionConflict({
      productDetailSelections: [pair],
      productRecommendations: [pair],
    }),
    "RECOMMENDATION_FACT_SELECTION_CONFLICT",
  );
  assert.equal(
    commerceProductSelectionConflict({
      productDetailSelections: [pair],
      productOptionSelections: [{ productId: pair.productId }],
    }),
    "DETAIL_OPTION_SELECTION_CONFLICT",
  );
  assert.equal(
    commerceProductSelectionConflict({
      productDetailSelections: [pair],
      shippingInformationSelection: pair,
    }),
    null,
  );
});

for (const [store, pairs] of [
  ["WooCommerce", [pair, variant, other]],
  ["Shopify", [
    { productId: "gid://shopify/Product/28", variantId: "gid://shopify/ProductVariant/47" },
    { productId: "gid://shopify/Product/28", variantId: "gid://shopify/ProductVariant/48" },
  ]],
] as const) {
  test(`matching ${store} identities keep details in their original order`, () => {
    const shipping = { ...pairs[0] };
    const recommendations = pairs.map(recommend).reverse();
    const details = {
      productDetailSelections: pairs,
      productRecommendations: recommendations,
      productRecommendationVersion: "1",
      productOptionSelections: [],
      responseDisposition: "STANDARD",
      shippingInformationSelection: shipping,
    };
    const normalized = normalizeCommerceProductSelections(details);
    assert.deepEqual(normalized, {
      productDetailSelections: pairs,
      productRecommendations: recommendations,
      productRecommendationVersion: "1",
      responseDisposition: "STANDARD",
      shippingInformationSelection: shipping,
    });
    assert.equal(commerceProductSelectionConflict(normalized), null);
    assert.equal(details.productRecommendations, recommendations);
    assert.deepEqual(normalizeCommerceProductSelections(normalized), normalized);
  });
}

test("recommendation offer metadata survives overlap with product facts", () => {
  const recommendation = {
    ...recommend(pair),
    promotionKind: "DISCOUNT",
    offerIds: ["offer-1"],
  };
  const recommendationOnly = {
    productRecommendationVersion: "1",
    productRecommendations: [recommendation],
  };
  const factsOnly = { productDetailSelections: [pair] };
  assert.deepEqual(normalizeCommerceProductSelections(factsOnly), factsOnly);
  assert.deepEqual(normalizeCommerceProductSelections(recommendationOnly), recommendationOnly);
  assert.deepEqual(
    normalizeCommerceProductSelections({ ...factsOnly, ...recommendationOnly }),
    { ...factsOnly, ...recommendationOnly },
  );
});

for (const [caseName, selections, recommendations, extra] of [
  ["same product with a different variant", [pair], [recommend(variant)]],
  ["different product", [pair], [recommend(other)]],
  ["partial overlap", [pair, variant], [recommend(pair), recommend(other)]],
  ["recommendations are a subset", [pair, other], [recommend(pair)]],
  ["recommendations are a superset", [pair], [recommend(pair), recommend(other)]],
  ["repeated recommendation", [pair, other], [recommend(pair), recommend(pair)]],
  ["matching options", [pair], [recommend(pair)], { productOptionSelections: [pair] }],
] as const) {
  test(`${caseName} can contribute to the same reply`, () => {
    const details = {
      productDetailSelections: selections,
      productRecommendations: recommendations,
      productRecommendationVersion: "1",
      ...extra,
    };
    assert.deepEqual(normalizeCommerceProductSelections(details), details);
    assert.equal(commerceProductSelectionConflict(details), null);
  });
}

for (const [caseName, selections, recommendations, extra] of [
  ["repeated detail", [pair, pair], [recommend(pair), recommend(pair)]],
  ["missing variant", [pair], [{ ...recommend(pair), variantId: undefined }]],
  ["malformed recommendation", [pair], [{ ...recommend(pair), quantity: 0 }]],
  ["unknown recommendation version", [pair], [recommend(pair)], { productRecommendationVersion: "2" }],
  ["noncanonical identifiers", ["28"], ["28"]],
] as const) {
  test(`${caseName} still reaches the conflict check`, () => {
    const details = {
      productDetailSelections: selections,
      productRecommendations: recommendations,
      productRecommendationVersion: "1",
      ...extra,
    };
    const normalized = normalizeCommerceProductSelections(details);
    assert.deepEqual(normalized, details);
    assert.equal(
      commerceProductSelectionConflict(normalized),
      "RECOMMENDATION_FACT_SELECTION_CONFLICT",
    );
  });
}

import { planCommerceVerificationBudget } from "./selection";
test("verification reservation is bounded and uses the same allocation in all hosts", () => {
  assert.deepEqual(planCommerceVerificationBudget(8), {
    totalCalls: 8,
    discoveryCalls: 4,
    verificationCalls: 4,
  });
  assert.deepEqual(planCommerceVerificationBudget(10), {
    totalCalls: 10,
    discoveryCalls: 6,
    verificationCalls: 4,
  });
  assert.deepEqual(planCommerceVerificationBudget(3), {
    totalCalls: 3,
    discoveryCalls: 1,
    verificationCalls: 2,
  });
  assert.deepEqual(planCommerceVerificationBudget(8, false), {
    totalCalls: 8,
    discoveryCalls: 8,
    verificationCalls: 0,
  });
  assert.throws(() => planCommerceVerificationBudget(0));
});
