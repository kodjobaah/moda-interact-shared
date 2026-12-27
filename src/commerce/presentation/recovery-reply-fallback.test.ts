import assert from "node:assert/strict";
import test from "node:test";
import {
  prepareRecoveryReplyFallback,
  shouldUseRecoveryReplyFallback,
} from "./recovery-reply-fallback.js";

test("refers to the saved basket and a verified reminder code without renewing it", () => {
  const input = {
    languageTag: "en",
    lineItems: [{ title: "Hat", quantity: 1 }, { title: "Shirt", quantity: 2 }],
    now: Date.parse("2026-12-27T00:00:00Z"),
    offers: [{
      code: "SAVE20",
      endsAt: "2027-01-01T00:00:00Z",
      discount: { kind: "PERCENTAGE" as const, value: 20 },
      items: ["Hat"],
    }, {
      code: "EXPIRED",
      endsAt: "2026-12-26T00:00:00Z",
    }],
  };
  const result = prepareRecoveryReplyFallback(input);
  assert.match(result!.replyText, /unable to answer.*\n\nSaved basket snapshot\n1 × Hat\n2 × Shirt/u);
  assert.match(result!.replyText, /subject to checkout eligibility\)\nHat · 20% · SAVE20/u);
  assert.doesNotMatch(result!.replyText, /EXPIRED/u);
  assert.doesNotMatch(
    prepareRecoveryReplyFallback({ ...input, acknowledgementOnly: true })!.replyText,
    /Hat|SAVE20/u,
  );
  assert.equal(shouldUseRecoveryReplyFallback({
    answerKind: "REFER_TO_STORE", referralReason: "UNVERIFIABLE_FACTS",
  }), true);
  assert.equal(shouldUseRecoveryReplyFallback({
    answerKind: "REFER_TO_STORE", referralReason: "TOOL_REVOKED",
  }), false);
});
