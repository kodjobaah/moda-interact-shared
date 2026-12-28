import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveShopperReplyLanguage,
  SHOPPER_LANGUAGE_TOOL,
} from "./reply-language.js";
import type { ModelRequest } from "./types.js";

const portuguese = { tag: "pt-BR", source: "merchant-default" } as const;
const openingHours = "What are your opening hours?";
function fixture(languageTag: string | null, confidence: number) {
  const requests: ModelRequest[] = [];
  return {
    requests,
    input: {
      fallback: portuguese,
      message: openingHours,
      maxModelSteps: 3,
      maxOutputTokens: 2000,
      remainingMs: 10000,
      signal: new AbortController().signal,
      model: {
        async invoke(request: ModelRequest) {
          requests.push(request);
          return {
            calls: [{ name: SHOPPER_LANGUAGE_TOOL, arguments: { languageTag, confidence } }],
            outputTokens: 16,
          };
        },
      },
    },
  };
}

test("resolves the latest English message before replying to a Portuguese reminder", async () => {
  const { requests, input } = fixture("en", 0.99);
  assert.deepEqual(await resolveShopperReplyLanguage(input), {
    language: { tag: "en", source: "detected" },
    persist: true,
    locked: true,
    modelStepsUsed: 1,
    detection: { languageTag: "en", confidence: 0.99 },
  });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0]!.currentCustomerMessages, [
    { role: "user", content: openingHours },
  ]);
  assert.deepEqual(requests[0]!.history, []);
  assert.deepEqual(requests[0]!.context, {});
  assert.deepEqual(requests[0]!.tools.map(({ name }) => name), [SHOPPER_LANGUAGE_TOOL]);
});

test("honors explicit preferences and skips short or budget-limited messages", async () => {
  const { requests, input } = fixture("en", 0.99);
  for (const options of [
    { message: "OK" },
    { message: "https://example.com/checkout" },
    { maxModelSteps: 1 },
  ]) {
    const result = await resolveShopperReplyLanguage({ ...input, ...options });
    assert.deepEqual(result.language, portuguese);
    assert.equal(result.modelStepsUsed, 0);
  }
  const requested = await resolveShopperReplyLanguage({
    ...input,
    message: "Please reply in English. What are your opening hours?",
  });
  assert.deepEqual(requested.language, { tag: "en", source: "customer-explicit" });
  assert.equal(requested.persist, false);
  const locked = await resolveShopperReplyLanguage({
    ...input,
    fallback: { tag: "fr", source: "customer-explicit" },
  });
  assert.deepEqual(locked.language, { tag: "fr", source: "customer-explicit" });
  assert.equal(requests.length, 0);
});

test("reuses the recovery language call to classify a shopper's objective independently", async () => {
  const { input } = fixture("fr", 0.99);
  const message = "Ma commande a-t-elle été payée ?";
  let calls = 0;
  const result = await resolveShopperReplyLanguage({
    ...input,
    message,
    classifyRecoveryObjective: true,
    fallback: { tag: "fr", source: "customer-explicit" },
    model: { async invoke(request) {
      calls++;
      assert.deepEqual(request.currentCustomerMessages, [{ role: "user", content: message }]);
      return { calls: [{ name: SHOPPER_LANGUAGE_TOOL, arguments: {
        languageTag: "fr", confidence: 0.99,
        objective: { kind: "ORDER_OR_PAYMENT_STATUS", productSubject: null, productQuery: null },
      } }], outputTokens: 30 };
    } },
  });
  assert.equal(calls, 1);
  assert.equal(result.language.source, "customer-explicit");
  assert.equal(result.objective?.kind, "ORDER_OR_PAYMENT_STATUS");
});

test("keeps the established language after a weak, invalid, or unavailable classification", async () => {
  for (const [tag, confidence] of [["en", 0.8], ["xx", 0.99]] as const) {
    const { input } = fixture(tag, confidence);
    const result = await resolveShopperReplyLanguage(input);
    assert.deepEqual(result.language, portuguese);
    assert.equal(result.modelStepsUsed, 1);
    assert.equal(result.locked, false);
  }
  const { input } = fixture(null, 0);
  const result = await resolveShopperReplyLanguage({
    ...input,
    model: { invoke: async () => { throw new Error("UNAVAILABLE"); } },
  });
  assert.deepEqual(result.language, portuguese);
});
