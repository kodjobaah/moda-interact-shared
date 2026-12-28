import type { TerminalRepairReason } from "../terminal-decision.js";
import type { CurrentTurnTransportMessage } from "../tool-transcript.js";
import type { RunnerDiagnostic } from "../diagnostics.js";
import { Annotation } from "@langchain/langgraph";
import type { CommerceFinalResponse } from "../../response.js";
import type { CommerceEvidence } from "../../schemas.js";
import type { ToolDescriptor } from "../../definitions.js";
import type { ModelStep } from "../types.js";

export type CommerceRuntimeMessage = Readonly<{
  tool: string;
  result: unknown;
}>;

export const CommerceTurnGraphState = Annotation.Root({
  selectionRepairUsed: Annotation<boolean>(),
  selectionRepairDraft: Annotation<CommerceFinalResponse | null>(),
  retainedSelectionDraft: Annotation<boolean>(),
  terminalRepairReason: Annotation<TerminalRepairReason | null>(),
  schemaRepairIssues: Annotation<readonly string[]>(),
  schemaRepairDiagnostic: Annotation<RunnerDiagnostic | null>(),
  modelSteps: Annotation<number>(),
  remoteCalls: Annotation<number>(),
  availableTools: Annotation<readonly ToolDescriptor[]>(),
  pendingStep: Annotation<ModelStep | null>(),
  terminalToolNames: Annotation<readonly string[]>(),
  terminalProjection: Annotation<boolean>(),
  runtimeMessages: Annotation<readonly CommerceRuntimeMessage[]>(),
  toolTranscript: Annotation<readonly CurrentTurnTransportMessage[]>(),
  evidenceById: Annotation<Readonly<Record<string, CommerceEvidence>>>(),
  requiredReferral: Annotation<CommerceFinalResponse["referralReason"]>(),
  finalResult: Annotation<CommerceFinalResponse | null>(),
});

export type CommerceTurnGraphStateValue = typeof CommerceTurnGraphState.State;

export function initialCommerceTurnGraphState(): CommerceTurnGraphStateValue {
  return {
    selectionRepairUsed: false,
    selectionRepairDraft: null,
    retainedSelectionDraft: false,
    terminalRepairReason: null,
    schemaRepairIssues: [],
    schemaRepairDiagnostic: null,
    modelSteps: 0,
    remoteCalls: 0,
    availableTools: [],
    pendingStep: null,
    terminalToolNames: ["finalResponse"],
    terminalProjection: false,
    runtimeMessages: [],
    toolTranscript: Object.freeze([]),
    evidenceById: {},
    requiredReferral: null,
    finalResult: null,
  };
}
