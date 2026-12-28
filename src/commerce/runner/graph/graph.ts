import { END, START, StateGraph } from "@langchain/langgraph";
import { RunnerFailure } from "../failure.js";
import { routeModelStep } from "../model-step.js";
import type { CommerceTurnLogger } from "../observability.js";
import type { PreparedCommerceTurn } from "../preflight.js";
import type { CommerceTurnRuntime } from "../runtime.js";
import type { RunCommerceTurnInput } from "../types.js";
import {
  CommerceTurnGraphState,
  type CommerceTurnGraphStateValue,
} from "./state.js";
import { executeToolCallsNode } from "./nodes/execute-tool-calls.js";
import { invokeModelNode } from "./nodes/invoke-model.js";
import { resolveAvailableToolsNode } from "./nodes/resolve-available-tools.js";
import { validateFinalResponseNode } from "./nodes/validate-final-response.js";

export const COMMERCE_TURN_GRAPH_RECURSION_LIMIT = 64;

// Each model step can traverse resolveAvailableTools, invokeModel and
// executeToolCalls; a final step validates the response instead. Keep the
// original minimum for existing callers, but derive the ceiling from the
// caller's requested model-step budget.
export function commerceTurnGraphRecursionLimit(modelSteps: number): number {
  return Math.max(COMMERCE_TURN_GRAPH_RECURSION_LIMIT, modelSteps * 3 + 4);
}

export type CommerceTurnGraphExecution = {
  input: RunCommerceTurnInput;
  prepared: PreparedCommerceTurn;
  runtime: CommerceTurnRuntime;
  logger: CommerceTurnLogger;
  stats: { modelSteps: number; remoteCalls: number };
};

export function createCommerceTurnGraph(execution: CommerceTurnGraphExecution) {
  return new StateGraph(CommerceTurnGraphState)
    .addNode("resolveAvailableTools", resolveAvailableToolsNode(execution))
    .addNode("invokeModel", invokeModelNode(execution))
    .addNode("executeToolCalls", executeToolCallsNode(execution))
    .addNode("validateFinalResponse", validateFinalResponseNode(execution))
    .addEdge(START, "resolveAvailableTools")
    .addEdge("resolveAvailableTools", "invokeModel")
    .addConditionalEdges(
      "invokeModel",
      (state: CommerceTurnGraphStateValue) => {
        if (state.finalResult) return "complete";
        if (!state.pendingStep) {
          if (
            state.selectionRepairUsed &&
            state.terminalRepairReason === "CONFLICTING_COMPLETION_CALLS"
          )
            return "repair";
          throw new RunnerFailure("INVALID_FINAL", {
            stage: "graph.execute",
            reasonCode: "MODEL_RESULT_MISSING",
          });
        }
        return routeModelStep(
          state.pendingStep,
          state.terminalToolNames,
          state.terminalProjection
            ? (execution.prepared.finalizeTerminal?.batchMode ?? "equivalent")
            : undefined,
        );
      },
      {
        toolCalls: "executeToolCalls",
        finalResponse: "validateFinalResponse",
        textResponse: "validateFinalResponse",
        repair: "resolveAvailableTools",
        complete: END,
      },
    )
    .addEdge("executeToolCalls", "resolveAvailableTools")
    .addConditionalEdges(
      "validateFinalResponse",
      (state: CommerceTurnGraphStateValue) =>
        state.finalResult ? "complete" : "repair",
      { complete: END, repair: "resolveAvailableTools" },
    )
    .compile();
}
