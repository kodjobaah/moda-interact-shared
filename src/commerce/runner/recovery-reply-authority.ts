import { z } from "zod";
import { resolveModaConfigurationLocale } from "../../internationalization.js";
import { recommendationMessage } from "../presentation/messages.js";
import { recoveryAuthorityMessage } from "../presentation/recovery-authority-messages.js";
import type { CommerceFinalResponse } from "../response.js";
import { CommerceToolOutputs } from "../schemas.js";
import type { CurrentTurnTransportMessage } from "./tool-transcript.js";

export const RECOVERY_REPLY_OBJECTIVES = [
  "OTHER",
  "ORDER_OR_PAYMENT_STATUS",
  "FINAL_CHECKOUT_PRICE",
  "NAMED_CATALOGUE_PRODUCT",
] as const;

export const RecoveryReplyObjectiveSchema = z.strictObject({
  kind: z.enum(RECOVERY_REPLY_OBJECTIVES),
  productSubject: z.string().trim().min(1).max(160).nullable(),
  productQuery: z.string().trim().min(1).max(160).nullable(),
});
export type RecoveryReplyObjective = z.infer<typeof RecoveryReplyObjectiveSchema>;

export type RecoveryReplyAuthority = Readonly<{
  objective: RecoveryReplyObjective["kind"] | "UNCLASSIFIED";
  source: "MODEL" | "VERIFIED_CONTEXT" | "SHARED_VALIDATION";
  reason:
    | "MODEL_REPLY"
    | "MANDATORY_REFERRAL"
    | "OBJECTIVE_UNCLASSIFIED"
    | "CHECKOUT_STATUS_PARTIALLY_VERIFIED"
    | "ORDER_AND_PAYMENT_UNVERIFIED"
    | "FINAL_PRICE_UNVERIFIED"
    | "NAMED_SEARCH_NO_MATCH"
    | "NAMED_SEARCH_MISSING"
    | "MODEL_SELECTION_OUTSIDE_NAMED_SEARCH"
    | "MODEL_SELECTION_MISSING"
    | "NAMED_SELECTION_VERIFIED";
}>;

const normalized = (value: string) =>
  value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

export function readRecoveryReplyObjective(raw: unknown, message: string) {
  const parsed = RecoveryReplyObjectiveSchema.safeParse(raw);
  if (!parsed.success) return null;
  const objective = parsed.data;
  if (objective.kind !== "NAMED_CATALOGUE_PRODUCT")
    return objective.productSubject === null && objective.productQuery === null ? objective : null;
  return objective.productSubject && objective.productQuery &&
    /[\p{L}\p{N}]/u.test(objective.productQuery) &&
    !/[\p{Cc}]/u.test(objective.productQuery) &&
    normalized(message).includes(normalized(objective.productSubject))
    ? objective
    : null;
}

export function checkoutAuthorityReply(input: {
  objective: RecoveryReplyObjective | null;
  languageTag: string | null;
  completedCheckout: boolean;
}): { replyText: string; authority: RecoveryReplyAuthority } | null {
  const objective = input.objective?.kind;
  const locale = resolveModaConfigurationLocale(input.languageTag);
  if (objective === "FINAL_CHECKOUT_PRICE") {
    return {
      replyText: recommendationMessage(locale, "checkoutQualification"),
      authority: { objective, source: "SHARED_VALIDATION", reason: "FINAL_PRICE_UNVERIFIED" },
    };
  }
  if (objective !== "ORDER_OR_PAYMENT_STATUS") return null;
  const completed = input.completedCheckout;
  return {
    replyText: recoveryAuthorityMessage(locale, completed ? "completed" : "status"),
    authority: {
      objective,
      source: completed ? "VERIFIED_CONTEXT" : "SHARED_VALIDATION",
      reason: completed ? "CHECKOUT_STATUS_PARTIALLY_VERIFIED" : "ORDER_AND_PAYMENT_UNVERIFIED",
    },
  };
}

const pair = (item: { productId?: unknown; variantId?: unknown }) =>
  JSON.stringify([item.productId, item.variantId]);

/** A named request can use only an authorised result of the same scoped search. */
export function verifyRecoveryCatalogueAuthority(input: {
  objective: RecoveryReplyObjective;
  languageTag: string | null;
  envelope: CommerceFinalResponse;
  transcript: readonly CurrentTurnTransportMessage[];
}): { replyText?: string; authority: RecoveryReplyAuthority } {
  const objective = input.objective.kind;
  if (objective !== "NAMED_CATALOGUE_PRODUCT" ||
      !input.objective.productQuery || input.envelope.answerKind !== "ANSWER") {
    return { authority: { objective, source: "MODEL", reason: "MODEL_REPLY" } };
  }
  const requested = normalized(input.objective.productQuery);
  const callIds = new Set(input.transcript.flatMap((entry) =>
    entry.role === "assistant" && !entry.terminalOnly
      ? entry.calls.filter(({ name, arguments: args }) =>
          name === "commerce_search_products" &&
          typeof args.query === "string" && normalized(args.query) === requested,
        ).map(({ id }) => id)
      : [],
  ));
  const searches = input.transcript.flatMap((entry) => {
    if (entry.role !== "tool" || entry.name !== "commerce_search_products" ||
        !callIds.has(entry.callId) || entry.payload.kind !== "commerce-result" ||
        entry.payload.result.status !== "OK") return [];
    const parsed = CommerceToolOutputs.commerce_search_products.safeParse(entry.payload.result.data);
    return parsed.success ? [parsed.data] : [];
  });
  const matches = new Set(searches.flatMap(({ products }) => products.map(pair)));
  const selections = [
    input.envelope.details.productRecommendations,
    input.envelope.details.productDetailSelections,
    input.envelope.details.productOptionSelections,
  ].flatMap((items) => Array.isArray(items) ? items : []);
  if (selections.length > 0 && selections.every((item) => item && matches.has(pair(item)))) {
    return { authority: { objective, source: "VERIFIED_CONTEXT", reason: "NAMED_SELECTION_VERIFIED" } };
  }
  const reason = selections.some((item) => !item || !matches.has(pair(item)))
    ? "MODEL_SELECTION_OUTSIDE_NAMED_SEARCH"
    : !searches.length
      ? "NAMED_SEARCH_MISSING"
      : !matches.size ? "NAMED_SEARCH_NO_MATCH" : "MODEL_SELECTION_MISSING";
  return {
    replyText: recoveryAuthorityMessage(resolveModaConfigurationLocale(input.languageTag), "product"),
    authority: { objective, source: "SHARED_VALIDATION", reason },
  };
}
