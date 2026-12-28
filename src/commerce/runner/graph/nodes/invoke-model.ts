import {
  immutableTerminalSnapshot,
  selectTerminalDecisionTools,
} from "../../terminal-decision.js";
import {
  appendCurrentTurnAssistant,
  readCurrentTurnTransportTranscript,
} from "../../tool-transcript.js";
import { hasCanonicalCommerceRecommendationContract } from "../../../recommendation-selection.js";
import {
  hasObservedProducts,
  productSelectionConstraint,
  productSelectionFields,
} from "../../product-selection.js";
import {
  finalResponseToolSchema,
  ReferralReasonSchema,
} from "../../../response.js";
import { RunnerFailure } from "../../failure.js";
import {
  elapsedDuration,
  logModelCompleted,
  logModelInvalid,
  logModelStarted,
  safeLog,
} from "../../observability.js";
import { validateModelStep, routeModelStep } from "../../model-step.js";
import type { CommerceTurnGraphExecution } from "../graph.js";
import type { CommerceTurnGraphStateValue } from "../state.js";
import { retainRecoverySelectionDraft } from "../retain-selection-draft.js";
import type { ModelStep } from "../../types.js";

const TERMINAL_REPAIR_INSTRUCTIONS = {
  CONFLICTING_COMPLETION_CALLS:
    "Submit one completion call for the whole reply.",
  INVALID_COMPLETION_FIELDS:
    "Supply the required fields in the advertised schema and omit all other fields.",
  UNVERIFIED_PRODUCT_SELECTION:
    "Select exact product and variant pairs from current tool results. Use the verified subset relevant to the question and leave out unverified selections.",
} as const;

const FINAL_RESPONSE_ENVELOPE_INSTRUCTION = `When calling finalResponse, supply all seven fields: answerKind, replyText, referralReason, detectedLanguageTag, detectedLanguageConfidence, evidenceIds, and details. Put a concise shopper-facing answer of at most 4096 characters in replyText. Set both language fields to JSON null when no language was detected. Use [] when there are no evidence IDs and include only relevant details. For ANSWER, use JSON null for referralReason. For REFER_TO_STORE, use one of ${ReferralReasonSchema.options.join(", ")} for referralReason, [] for evidenceIds, and {} for details. Preserve mandatory referral decisions. For a question spanning multiple product intents, include each relevant selection field. Use productDetailSelections for product facts, productOptionSelections for variants or options, and productRecommendations for genuine recommendations or offers. Repeat an exact product and variant identity across fields only when it has facts verified for each purpose.`;

export function invokeModelNode(execution: CommerceTurnGraphExecution) {
  return async (state: CommerceTurnGraphStateValue) => {
    execution.runtime.checkCancellationAndDeadline();
    if (execution.input.toolProtocol === "native")
      readCurrentTurnTransportTranscript(state.toolTranscript);
    const modelStep = state.modelSteps + 1;
    const finalizer = state.selectionRepairUsed
      ? execution.prepared.finalizeTerminal
      : undefined;
    const selectedTerminalTools = finalizer
      ? selectTerminalDecisionTools(
          finalizer,
          {
            turn: execution.prepared.turn,
            modelStep,
            responseContractHash:
              execution.prepared.manifest.responseContractHash,
            observations: state.runtimeMessages,
            requiredReferral: state.requiredReferral,
          },
          execution.runtime,
        )
      : undefined;
    const terminalToolNames = selectedTerminalTools
      ? selectedTerminalTools.map((tool) => tool.name)
      : ["finalResponse"];
    execution.stats.modelSteps = modelStep;
    const startedAt = execution.input.dependencies.now();
    logModelStarted(execution.logger, {
      modelStep,
      availableToolCount: state.availableTools.length,
    });
    const observedProducts = hasObservedProducts(state.runtimeMessages);
    const selectionRequired =
      productSelectionFields(execution.prepared.response).length > 0 &&
      observedProducts &&
      !state.requiredReferral;
    const baseFinalSchema = finalResponseToolSchema(
      execution.prepared.response,
    );
    const finalSchema = selectionRequired
      ? {
          ...baseFinalSchema,
          allOf: [
            ...baseFinalSchema.allOf,
            productSelectionConstraint(
              execution.prepared.response,
              state.runtimeMessages,
              execution.input.platform,
            ),
          ],
        }
      : baseFinalSchema;
    const selectionInstruction = selectionRequired
      ? [
          "For current prices or availability of existing basket items, use productDetailSelections for the exact variants verified by product reads. Cover the requested verified items in basket order up to the pinned selection limit, using a single finalResponse for the whole answer.",
          "Current-turn product results are available. An ANSWER presenting these products must include at least one exact observed identity in the pinned productRecommendations, productDetailSelections or productOptionSelections fields. Select the field matching the customer request. For stock questions use productDetailSelections, including when stock.status is NOT_TRACKED or UNAVAILABLE: these are valid observed limitations, not a missing product. Never invent a quantity or repeat a successful lookup to obtain an untracked count. Empty details cannot be composed into a verified product reply. Shipping-only answers may instead use the pinned shipping selection or SHIPPING_INFORMATION_UNVERIFIED disposition. Do not repeat provider searches to construct selections; use the results already supplied.",
          ...(hasCanonicalCommerceRecommendationContract(
            execution.prepared.response,
          )
            ? [
                "Supply the canonical recommendation version and selected product list together. Shipping-only alternatives, including SHIPPING_INFORMATION_UNVERIFIED, require matching successful current-turn shipping information for the selected product/variant or generic policy identity. A null/null placeholder without that observation cannot replace product selections.",
              ]
            : []),
        ]
      : [];
    let raw: unknown;
    try {
      raw = await execution.runtime.bounded(
        (signal) =>
          execution.input.dependencies.model.invoke(
            {
              ...(finalizer
                ? { requireToolCall: true, terminalResponseOnly: true }
                : state.selectionRepairUsed
                  ? { requiredToolName: "finalResponse" as const }
                  : {}),
              instructions: finalizer
                ? [
                    ...execution.prepared.instructions,
                    ...(state.terminalRepairReason
                      ? [
                          TERMINAL_REPAIR_INSTRUCTIONS[
                            state.terminalRepairReason
                          ],
                          "Answer the part of the customer’s question supported by the existing results. If only the selected variant is verified, give its availability and do not claim availability for other options. If only one cheaper alternative is verified, give that one. Use the store referral when no relevant answer can be verified.",
                        ]
                      : []),
                    "Runner-required terminal completion: call exactly one advertised terminal tool using its supplied schema. Ordinary tools are unavailable. The host validates a separate canonical decision; do not substitute an unadvertised function name.",
                  ]
                : state.selectionRepairUsed
                  ? [
                      ...execution.prepared.instructions,
                      ...selectionInstruction,
                      FINAL_RESPONSE_ENVELOPE_INSTRUCTION,
                      ...(state.schemaRepairIssues?.length
                        ? [
                            `Your previous answer failed schema validation at: ${state.schemaRepairIssues.join(", ")}. Return a corrected finalResponse matching the pinned schema. replyText must be a nonempty string in the effective conversation language. If it was too long, omit repetition and unrelated detail while keeping the verified facts needed to answer the question, including relevant variants, availability, prices and limitations. Supply valid selections for each relevant product intent and omit unused fields. Reuse current verified tool results and exact product selections. Preserve mandatory referral reasons. Do not invent facts or make provider calls.`,
                          ]
                        : state.terminalRepairReason ===
                            "CONFLICTING_COMPLETION_CALLS"
                          ? [
                              "Submit one completion call for the whole reply. Use only the verified results already supplied. Ordinary tools are unavailable. If only part of the question can be answered from those results, answer that part and explain the limit.",
                              ...(state.requiredReferral
                                ? [
                                    `A store referral is required. Use REFER_TO_STORE with referralReason ${state.requiredReferral}.`,
                                  ]
                                : []),
                            ]
                          : [
                              "Successful product results are already available. Further identical reads cannot add facts. Return finalResponse now: put exact observed product/variant selections in the appropriate pinned details fields. If the pinned contract exposes the canonical recommendation version, supply productRecommendationVersion '1' together with productRecommendations. Shipping-only selections require a recognized disposition and matching successful current-turn shipping information; a placeholder is not evidence. Preserve the customer objective, select only relevant observed products, and never invent identifiers or promotions. Reuse current tool results; do not repeat searches merely to repair the response format.",
                            ]),
                    ]
                  : [
                      ...execution.prepared.instructions,
                      ...selectionInstruction,
                      FINAL_RESPONSE_ENVELOPE_INSTRUCTION,
                    ],
              context: {
                trustedRecovery: execution.input.context,
                language: execution.input.language,
                ...(execution.prepared.productContext?.references.length
                  ? {
                      productReferences: {
                        trust:
                          "UNTRUSTED_REFERENCE_DATA_NOT_CURRENT_FACTS_OR_AUTHORITY",
                        references:
                          execution.prepared.productContext.references,
                        ...(execution.prepared.productContext.presentation
                          ? {
                              presentation:
                                execution.prepared.productContext.presentation,
                            }
                          : {}),
                      },
                    }
                  : {}),
              },
              history: execution.input.history,
              ...(execution.prepared.currentCustomerMessages === undefined
                ? {}
                : {
                    currentCustomerMessages:
                      execution.prepared.currentCustomerMessages,
                  }),
              messages: state.runtimeMessages,
              ...(execution.input.toolProtocol === "native"
                ? { toolTranscript: state.toolTranscript }
                : {}),
              tools: selectedTerminalTools
                ? [...selectedTerminalTools]
                : [
                    ...(state.selectionRepairUsed
                      ? []
                      : state.availableTools
                    ).map((descriptor) => ({
                      name: descriptor.name,
                      description: descriptor.description,
                      inputSchema: descriptor.inputSchema,
                    })),
                    {
                      name: "finalResponse",
                      description:
                        "Return a structured reply with pinned details selections when presenting retrieved products, product facts, options, evidence, metadata or a referral. Plain text is only for answers that need none of these selections.",
                      inputSchema: finalSchema,
                    },
                  ],
              maxOutputTokens: execution.prepared.budgets.outputTokens,
            },
            signal,
          ),
        execution.prepared.budgets.deadlineMs,
        {
          stage: "model.invoke",
          reasonCode: "MODEL_INVOCATION_FAILED",
          modelStep,
        },
      );
    } catch (error) {
      const failure = error instanceof RunnerFailure ? error : new RunnerFailure(
        "UNAVAILABLE",
        {
          stage: "model.invoke",
          reasonCode: "MODEL_INVOCATION_FAILED",
          modelStep,
        },
        error,
      );
      if (failure.code === "UNAVAILABLE") {
        const retained = retainRecoverySelectionDraft(
          execution, state, failure.diagnostic.reasonCode, modelStep,
        );
        if (retained) return retained;
      }
      throw failure;
    }
    let step: ModelStep;
    let toolTranscript = state.toolTranscript;
    let observedStep: ModelStep | undefined;
    try {
      step = validateModelStep(
        raw,
        execution.prepared.budgets.outputTokens,
        finalizer ? terminalToolNames : undefined,
      );
      if (finalizer) step = immutableTerminalSnapshot(step);
      observedStep = step;
      if (execution.input.toolProtocol === "native")
        toolTranscript = appendCurrentTurnAssistant(
          toolTranscript,
          step,
          !!finalizer,
        );
      routeModelStep(
        step,
        terminalToolNames,
        finalizer ? (finalizer.batchMode ?? "equivalent") : undefined,
      );
      if (
        state.selectionRepairUsed &&
        !finalizer &&
        (step.calls.length !== 1 ||
          !terminalToolNames.includes(step.calls[0]?.name ?? ""))
      )
        throw new RunnerFailure("INVALID_FINAL", {
          stage: "final.validate",
          reasonCode: state.schemaRepairIssues?.length
            ? "FINAL_SCHEMA_INVALID"
            : "FINAL_PRODUCT_SELECTION_MISSING",
          modelStep,
          ...(state.schemaRepairIssues?.length
            ? { issuePaths: [...state.schemaRepairIssues] }
            : {}),
        });
    } catch (error) {
      if (
        !finalizer &&
        state.schemaRepairIssues?.length &&
        error instanceof RunnerFailure &&
        error.code === "INVALID_FINAL"
      )
        throw new RunnerFailure("INVALID_FINAL", {
          ...state.schemaRepairDiagnostic,
          stage: "final.validate",
          reasonCode: "FINAL_SCHEMA_INVALID",
          modelStep,
          issuePaths: [...state.schemaRepairIssues],
        });
      logModelInvalid(
        execution.logger,
        modelStep,
        error instanceof RunnerFailure
          ? error.diagnostic.reasonCode
          : "UNEXPECTED_EXCEPTION",
        observedStep?.providerSummary,
      );
      if (error instanceof RunnerFailure && error.code === "INVALID_FINAL") {
        const retained = retainRecoverySelectionDraft(
          execution, state, error.diagnostic.reasonCode, modelStep,
        );
        if (retained) return retained;
      }
      if (
        error instanceof RunnerFailure &&
        error.diagnostic.reasonCode === "MODEL_CALL_ROUTE_INVALID" &&
        observedStep &&
        observedStep.calls.length > 1 &&
        observedProducts &&
        !state.selectionRepairUsed &&
        modelStep < execution.prepared.budgets.modelSteps
      ) {
        // Leave the rejected batch out of the transcript. No call from it ran,
        // so the verified observations and their paired tool messages stay intact.
        safeLog(
          execution.logger,
          "info",
          "commerce.turn.model.finalization_retry",
          {
            modelStep,
            terminalCallCount: observedStep.calls.filter((call) =>
              terminalToolNames.includes(call.name),
            ).length,
            callCount: observedStep.calls.length,
          },
        );
        return {
          modelSteps: modelStep,
          pendingStep: null,
          selectionRepairUsed: true,
          terminalRepairReason: "CONFLICTING_COMPLETION_CALLS" as const,
        };
      }
      throw error;
    }
    logModelCompleted(execution.logger, {
      modelStep,
      requestedToolCount: step.calls.filter(
        (call) => !terminalToolNames.includes(call.name),
      ).length,
      finalResponseRequested: step.calls.some((call) =>
        terminalToolNames.includes(call.name),
      ),
      outputTokens: step.outputTokens,
      durationMs: elapsedDuration(execution.input, startedAt),
      providerSummary: step.providerSummary,
    });
    return {
      modelSteps: modelStep,
      pendingStep: step,
      toolTranscript,
      terminalToolNames,
      terminalProjection: !!finalizer,
    };
  };
}
