import { safeLog } from "../observability.js";
import type { RunnerDiagnostic } from "../diagnostics.js";
import { validateFinalResponse } from "../final-response.js";
import type { CommerceTurnGraphExecution } from "./graph.js";
import type { CommerceTurnGraphStateValue } from "./state.js";

export function retainRecoverySelectionDraft(
  execution: CommerceTurnGraphExecution,
  state: CommerceTurnGraphStateValue,
  reasonCode: RunnerDiagnostic["reasonCode"],
  modelStep = state.modelSteps,
) {
  const draft = state.selectionRepairDraft;
  if (
    !execution.input.recoveryReply ||
    !draft ||
    state.requiredReferral ||
    state.terminalProjection
  ) return;

  const finalResult = validateFinalResponse({
    raw: draft,
    prepared: execution.prepared,
    evidenceById: state.evidenceById,
    requiredReferral: state.requiredReferral,
    remoteCalls: state.remoteCalls,
    now: execution.input.dependencies.now,
    languageSource: execution.input.language.source,
    checkCancellationAndDeadline: execution.runtime.checkCancellationAndDeadline,
  });
  safeLog(execution.logger, "info", "commerce.turn.final.selection_draft_retained", {
    modelStep,
    reasonCode,
  });
  return {
    finalResult,
    retainedSelectionDraft: true,
    pendingStep: null,
    modelSteps: modelStep,
  };
}
