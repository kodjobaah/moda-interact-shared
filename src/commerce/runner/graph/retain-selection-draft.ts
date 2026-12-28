import { safeLog } from "../observability.js";
import type { RunnerDiagnostic } from "../diagnostics.js";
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

  execution.runtime.checkCancellationAndDeadline();
  safeLog(execution.logger, "info", "commerce.turn.final.selection_draft_retained", {
    modelStep,
    reasonCode,
  });
  return {
    finalResult: draft,
    retainedSelectionDraft: true,
    pendingStep: null,
    modelSteps: modelStep,
  };
}
