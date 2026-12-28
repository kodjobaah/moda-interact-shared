import assert from "node:assert/strict";
import test from "node:test";
import { exampleFinal } from "../fixtures.js";
import { CommerceProductSchema } from "../schemas.js";
import {
  readRecoveryReplyObjective,
  verifyRecoveryCatalogueAuthority,
} from "./recovery-reply-authority.js";
import type { CurrentTurnTransportMessage } from "./tool-transcript.js";

const product = CommerceProductSchema.parse({
  productId: "91", variantId: null, title: "Jarra de cerámica azul",
  url: "https://store.example/91", available: true, unitPrice: "9.50",
  currency: "EUR", productType: null, vendor: null,
  observedAt: "2026-12-01T00:00:00Z",
});

function search(query: string, products: readonly typeof product[]): CurrentTurnTransportMessage[] {
  const name = "commerce_search_products";
  return [
    { role: "assistant", calls: [{ id: query, name, arguments: { query } }] },
    { role: "tool", callId: query, name, payload: { kind: "commerce-result", result: {
      status: "OK", contractVersion: "commerce.v1", renderedText: "",
      data: { products, cursor: null, truncated: false },
    } } },
  ];
}

test("only the scoped named search can authorize a model-selected catalogue product", () => {
  const objective = readRecoveryReplyObjective({
    kind: "NAMED_CATALOGUE_PRODUCT", productSubject: "jarra de cerámica", productQuery: "ceramic jug",
  }, "¿Tienen una jarra de cerámica?");
  assert.ok(objective);
  const input = {
    objective,
    languageTag: "es",
    envelope: {
      ...exampleFinal, answerKind: "ANSWER" as const, referralReason: null,
      details: { productDetailSelections: [{ productId: product.productId, variantId: null }] },
    },
  };
  const unrelated = verifyRecoveryCatalogueAuthority({ ...input, transcript: [
    ...search("ceramic jug", []), ...search("Offers", [product]),
  ] });
  assert.equal(unrelated.authority.reason, "NAMED_SEARCH_NO_MATCH");
  assert.ok(unrelated.replyText);
  const verified = verifyRecoveryCatalogueAuthority({ ...input, transcript:
    search("ceramic jug", [product]),
  });
  assert.equal(verified.authority.reason, "NAMED_SELECTION_VERIFIED");
  assert.equal(verified.replyText, undefined);
  const limitation = verifyRecoveryCatalogueAuthority({
    ...input,
    envelope: { ...input.envelope, details: {} },
    transcript: search("ceramic jug", []),
  });
  assert.equal(limitation.authority.source, "MODEL");
  assert.equal(limitation.replyText, undefined);
});

test("a search subject must come from the current shopper message", () => {
  assert.equal(readRecoveryReplyObjective({
    kind: "NAMED_CATALOGUE_PRODUCT", productSubject: "ancienne chemise", productQuery: "shirt",
  }, "Avez-vous une cuillère en bois ?"), null);
});
