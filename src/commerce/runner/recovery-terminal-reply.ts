import type { finalResponseSchema } from "../response.js";
import { RunnerFailure } from "./failure.js";
import { validateFinalResponse } from "./final-response.js";
import type {
  TerminalDecisionInput,
  TerminalDecisionResult,
} from "./terminal-decision.js";

function replyArguments(
  value: unknown,
): Readonly<Record<string, unknown>> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
}

/** Recover an unambiguous authored answer when its optional metadata cannot be used. */
export function retainRecoveryTerminalReply(
  { binding, call, calls, requiredReferral }: TerminalDecisionInput,
  schema: ReturnType<typeof finalResponseSchema>,
): TerminalDecisionResult | undefined {
  const args = replyArguments(call.arguments);
  const replyText = args?.replyText;
  if (
    requiredReferral ||
    typeof replyText !== "string" ||
    !replyText.trim() ||
    !calls.length ||
    calls.some(
      (member) =>
        member.name !== call.name ||
        replyArguments(member.arguments)?.replyText !== replyText,
    )
  )
    return;

  const textOnly = textOnlyRecoveryReply(replyText);

  const withLanguage =
    typeof args?.detectedLanguageTag === "string" &&
    typeof args.detectedLanguageConfidence === "number"
      ? schema.safeParse({
          ...textOnly,
          detectedLanguageTag: args.detectedLanguageTag,
          detectedLanguageConfidence: args.detectedLanguageConfidence,
        })
      : undefined;
  const retained = withLanguage?.success
    ? withLanguage
    : schema.safeParse(textOnly);
  if (retained.success)
    return {
      kind: "decision",
      binding,
      value: retained.data,
      retainedSelectionDraft: true,
    };
}

function textOnlyRecoveryReply(replyText: string) {
  return {
    answerKind: "ANSWER",
    replyText,
    referralReason: null,
    detectedLanguageTag: null,
    detectedLanguageConfidence: null,
    evidenceIds: [],
    details: {},
  };
}

const optionalMetadataFailures = new Set([
  "FINAL_SCHEMA_INVALID",
  "FINAL_LANGUAGE_MISMATCH",
  "FINAL_EVIDENCE_INVALID",
  "FINAL_EVIDENCE_EXPIRED",
  "EVIDENCE_RESERVATION_EXCEEDED",
]);

export function retainReplyAfterFinalValidation(
  error: unknown,
  validation: Parameters<typeof validateFinalResponse>[0],
) {
  if (
    validation.requiredReferral ||
    !(error instanceof RunnerFailure) ||
    !optionalMetadataFailures.has(error.diagnostic.reasonCode)
  )
    return;
  const raw = replyArguments(validation.raw);
  if (
    raw?.answerKind !== "ANSWER" ||
    typeof raw.replyText !== "string" ||
    !raw.replyText.trim()
  )
    return;
  return validateFinalResponse({
    ...validation,
    raw: textOnlyRecoveryReply(raw.replyText),
  });
}
