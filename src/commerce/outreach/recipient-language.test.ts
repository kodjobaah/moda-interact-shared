import assert from "node:assert/strict";
import test from "node:test";
import {
  customerOutreachLocale,
  proactiveOutreachLanguageOrder,
} from "./index.js";

test("maps a trusted international recipient by numbering region", () => {
  const examples = [
    ["33612345678", "fr"],
    ["+442079460958", "en"],
    ["+5511987654321", "pt-BR"],
    ["+5491123456789", "es"],
    ["+351912345678", "pt-PT"],
    ["+358412345678", "fi"],
    ["+8613812345678", "zh-Hans"],
    ["+886912345678", "zh-Hant"],
  ] as const;
  for (const [recipient, language] of examples) {
    assert.equal(customerOutreachLocale(null, recipient), language, recipient);
  }
});

test("uses merchant language for ambiguous, unsupported and non-customer number regions", () => {
  for (const recipient of [
    "+32470123456",
    "+14165550123",
    "+18005550123",
    "+41791234567",
    "+33123",
    null,
  ]) {
    assert.deepEqual(
      proactiveOutreachLanguageOrder({
        recipient,
        merchantLanguageTag: "de-DE",
      }),
      ["de-DE", "de"],
      String(recipient),
    );
  }
});

test("prioritises verified shopper preference over phone region and merchant language", () => {
  assert.deepEqual(
    proactiveOutreachLanguageOrder({
      conversation: { languageTag: "fr-BE", languageSource: "SHOPIFY" },
      recipient: "+442079460958",
      merchantLanguageTag: "en-GB",
    }),
    ["fr-BE", "fr", "en-GB", "en"],
  );
  assert.deepEqual(
    proactiveOutreachLanguageOrder({
      conversation: {
        languageTag: "pt-PT",
        languageSource: "CUSTOMER_EXPLICIT",
      },
      recipient: "+5511987654321",
      merchantLanguageTag: "en",
    }),
    ["pt-PT", "pt", "en"],
  );
});

test("uses phone evidence for unsupported preferences and deduplicates locale candidates", () => {
  assert.deepEqual(
    proactiveOutreachLanguageOrder({
      conversation: {
        languageTag: "zu-ZA",
        languageSource: "CUSTOMER_EXPLICIT",
      },
      recipient: "33612345678",
      merchantLanguageTag: "fr-FR",
    }),
    ["fr", "fr-FR"],
  );
  assert.deepEqual(
    proactiveOutreachLanguageOrder({ merchantLanguageTag: "ar" }),
    ["en"],
  );
});
