import {
  projectTerminalDecision,
  RepairableTerminalDecision,
} from "../../terminal-decision.js";
import {
  appendCurrentTurnTool,
  appendCurrentTurnRunnerFeedback,
  type CurrentTurnToolPayload,
} from "../../tool-transcript.js";
import { hasCommerceAcceptedProductSelection } from "../../../recommendation-selection.js";
import type { CommerceFinalResponse } from "../../../response.js";
import { recoveryReplyTextOnlyEnvelope } from "../../../presentation/recovery-reply-fallback.js";
import {
  hasObservedProducts,
  productSelectionFields,
  singleObservedProductDetail,
} from "../../product-selection.js";
import { RunnerFailure } from "../../failure.js";
import { validateFinalResponse } from "../../final-response.js";
import { retainReplyAfterFinalValidation } from "../../recovery-terminal-reply.js";
import { logModelInvalid, safeLog } from "../../observability.js";
import { safeReferralText } from "../../safe-referral-text.js";
import type { CommerceTurnGraphExecution } from "../graph.js";
import type { CommerceTurnGraphStateValue } from "../state.js";
import { retainRecoverySelectionDraft } from "../retain-selection-draft.js";

export function validateFinalResponseNode(
  execution: CommerceTurnGraphExecution,
) {
  return async (
    state: CommerceTurnGraphStateValue,
  ): Promise<Partial<CommerceTurnGraphStateValue>> => {
    if (!state.pendingStep)
      throw new RunnerFailure("INVALID_FINAL", {
        stage: "final.validate",
        reasonCode: "MODEL_RESULT_MISSING",
      });
    const withOutcome = (payload: CurrentTurnToolPayload) => {
      if (execution.input.toolProtocol !== "native") return {};
      if (state.terminalProjection && state.pendingStep!.calls.length) {
        let transcript = state.toolTranscript;
        for (const call of state.pendingStep!.calls)
          transcript = appendCurrentTurnTool(transcript, call, payload);
        return { toolTranscript: transcript };
      }
      if (state.pendingStep!.calls.length === 1)
        return {
          toolTranscript: appendCurrentTurnTool(
            state.toolTranscript,
            state.pendingStep!.calls[0]!,
            payload,
          ),
        };
      if (
        payload.kind === "runner-feedback" &&
        (payload.reasonCode === "FINAL_SCHEMA_INVALID" ||
          payload.reasonCode === "FINAL_PRODUCT_SELECTION_MISSING")
      )
        return {
          toolTranscript: appendCurrentTurnRunnerFeedback(
            state.toolTranscript,
            {
              reasonCode: payload.reasonCode,
              ...(payload.issuePaths === undefined
                ? {}
                : { issuePaths: payload.issuePaths }),
            },
          ),
        };
      return {};
    };
    const accept = (finalResult: CommerceFinalResponse) => ({
      finalResult,
      ...withOutcome({
        kind: "runner-feedback",
        reasonCode: "FINAL_RESPONSE_ACCEPTED",
      }),
    });
    let validationPhase: "schema" | "selection" | "observations" = "schema";
    try {
      // Natural text may finish a turn, but cannot override mandatory referral
      // after a failed/denied tool. Use trusted, localized host copy instead of
      // repeating potentially unsupported claims from the model.
      // The same pinned final schema validates both resulting envelopes.
      const projected = state.terminalProjection;
      const terminal = projected
        ? projectTerminalDecision({
            port: execution.prepared.finalizeTerminal!,
            step: state.pendingStep,
            turn: execution.prepared.turn,
            modelStep: state.modelSteps,
            responseContractHash:
              execution.prepared.manifest.responseContractHash,
            observations: state.runtimeMessages,
            requiredReferral: state.requiredReferral,
            allowedToolNames: state.terminalToolNames,
            digest: execution.input.dependencies.digest,
            runtime: execution.runtime,
          })
        : undefined;
      const raw = terminal
        ? terminal.value
        : state.pendingStep.calls.length === 0
          ? {
              answerKind: state.requiredReferral ? "REFER_TO_STORE" : "ANSWER",
              replyText: state.requiredReferral
                ? safeReferralText(execution.input.language.tag)
                : (state.pendingStep.text?.trim() ?? ""),
              referralReason: state.requiredReferral,
              detectedLanguageTag: null,
              detectedLanguageConfidence: null,
              evidenceIds: [],
              details: {},
            }
          : state.pendingStep.calls.length === 1
            ? state.pendingStep.calls[0].arguments
            : undefined;
      const draft = state.selectionRepairDraft;
      // A selection-only correction can reuse the validated answer. Keep
      // explicit fields intact so invalid values still fail normal validation.
      const repaired =
        draft &&
        !projected &&
        raw &&
        typeof raw === "object" &&
        !Array.isArray(raw) &&
        Object.hasOwn(raw, "details") &&
        (!("answerKind" in raw) || raw.answerKind === "ANSWER") &&
        Object.keys(draft).some((field) => !Object.hasOwn(raw, field))
          ? { ...draft, ...raw }
          : null;
      const validation = {
        raw: repaired ?? raw,
        prepared: execution.prepared,
        evidenceById: state.evidenceById,
        requiredReferral: state.requiredReferral,
        remoteCalls: state.remoteCalls,
        now: execution.input.dependencies.now,
        languageSource: execution.input.language.source,
        checkCancellationAndDeadline:
          execution.runtime.checkCancellationAndDeadline,
      };
      let final: CommerceFinalResponse;
      try {
        final = validateFinalResponse(validation);
      } catch (error) {
        const retained =
          execution.input.recoveryReply && execution.prepared.finalizeTerminal
            ? retainReplyAfterFinalValidation(error, validation)
            : undefined;
        if (!retained) throw error;
        return { ...accept(retained), retainedSelectionDraft: true };
      }
      if (terminal?.retainedSelectionDraft) {
        if (
          !execution.input.recoveryReply ||
          state.requiredReferral ||
          final.answerKind !== "ANSWER" ||
          final.evidenceIds.length ||
          Object.keys(final.details).length
        ) throw new RunnerFailure("INVALID_FINAL", {
          stage: "final.validate",
          reasonCode: "TERMINAL_DECISION_INVALID",
        });
        return { ...accept(final), retainedSelectionDraft: true };
      }
      validationPhase = "selection";
      const selectionFields = productSelectionFields(
        execution.prepared.response,
      );
      const selected = hasCommerceAcceptedProductSelection(
        final.details,
        execution.prepared.response,
        state.runtimeMessages,
        execution.input.platform,
      );
      validationPhase = "observations";
      const observedProducts = hasObservedProducts(state.runtimeMessages);
      validationPhase = "selection";
      if (
        !state.requiredReferral &&
        final.answerKind === "ANSWER" &&
        selectionFields.length > 0 &&
        observedProducts &&
        !selected
      ) {
        if (execution.input.recoveryReply && execution.prepared.finalizeTerminal) {
          const retained = execution.prepared.finalSchema.safeParse(recoveryReplyTextOnlyEnvelope(final));
          if (retained.success)
            return { ...accept(retained.data), retainedSelectionDraft: true };
        }
        if (
          !state.terminalProjection &&
          !execution.prepared.finalizeTerminal &&
          Object.keys(final.details).length === 0 &&
          selectionFields.includes("productDetailSelections")
        ) {
          const product = singleObservedProductDetail(state.runtimeMessages);
          if (product) {
            const completed = execution.prepared.finalSchema.safeParse({
              ...final,
              details: { productDetailSelections: [product] },
            });
            if (completed.success) {
              safeLog(
                execution.logger,
                "info",
                "commerce.turn.final.product_reference_restored",
                { modelStep: state.modelSteps },
              );
              return accept(completed.data);
            }
          }
        }
        // One correction uses the existing model-step and deadline budget.
        if (state.selectionRepairUsed || state.terminalProjection)
          throw new RunnerFailure("INVALID_FINAL", {
            stage: "final.validate",
            reasonCode: "FINAL_PRODUCT_SELECTION_MISSING",
            modelStep: state.modelSteps,
          });
        logModelInvalid(
          execution.logger,
          state.modelSteps,
          "MISSING_PRODUCT_SELECTION_REPAIR",
        );
        return {
          selectionRepairUsed: true,
          ...(!execution.prepared.finalizeTerminal &&
          (execution.input.recoveryReply || state.pendingStep.calls.length === 0)
            ? { selectionRepairDraft: final }
            : {}),
          pendingStep: null,
          finalResult: null,
          ...withOutcome({
            kind: "runner-feedback",
            reasonCode: "FINAL_PRODUCT_SELECTION_MISSING",
          }),
        };
      }
      if (repaired)
        safeLog(
          execution.logger,
          "info",
          "commerce.turn.final.reply_fields_restored",
          { modelStep: state.modelSteps },
        );
      return accept(final);
    } catch (error) {
      logModelInvalid(
        execution.logger,
        state.modelSteps,
        error instanceof RunnerFailure
          ? error.diagnostic.reasonCode
          : "UNEXPECTED_EXCEPTION",
      );
      if (
        error instanceof RepairableTerminalDecision &&
        state.terminalProjection &&
        !state.requiredReferral &&
        !state.terminalRepairReason &&
        state.modelSteps < execution.prepared.budgets.modelSteps
      ) {
        return {
          terminalRepairReason: error.repairReason,
          pendingStep: null,
          finalResult: null,
          // Terminal calls are never replayed into the provider transcript.
          toolTranscript: Object.freeze(state.toolTranscript.slice(0, -1)),
        };
      }
      if (error instanceof RunnerFailure) {
        const { reasonCode, issuePaths } = error.diagnostic;
        if (reasonCode === "FINAL_SCHEMA_INVALID" ||
            reasonCode === "FINAL_PRODUCT_SELECTION_MISSING") {
          const retained = retainRecoverySelectionDraft(execution, state, reasonCode);
          if (retained)
            return {
              ...retained,
              ...withOutcome({
                kind: "runner-feedback",
                reasonCode,
                ...(issuePaths?.length ? { issuePaths } : {}),
              }),
            };
        }
        if (
          error.diagnostic.reasonCode === "FINAL_SCHEMA_INVALID" &&
          !state.selectionRepairUsed &&
          !state.terminalProjection
        ) {
          return {
            ...withOutcome({
              kind: "runner-feedback",
              reasonCode: "FINAL_SCHEMA_INVALID",
              ...(error.diagnostic.issuePaths?.length
                ? { issuePaths: error.diagnostic.issuePaths }
                : {}),
            }),
            selectionRepairUsed: true,
            schemaRepairDiagnostic: error.diagnostic,
            schemaRepairIssues: error.diagnostic.issuePaths?.length
              ? error.diagnostic.issuePaths
              : ["finalResponse"],
            pendingStep: null,
            finalResult: null,
          };
        }
        throw error;
      }
      throw new RunnerFailure(
        "INVALID_FINAL",
        {
          stage: "final.validate",
          reasonCode: "UNEXPECTED_EXCEPTION",
          modelStep: state.modelSteps,
          validationPhase,
        },
        error,
      );
    }
  };
}
