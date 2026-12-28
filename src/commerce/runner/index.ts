export {
  commerceDeadlineSignal,
  recoveryReplyGenerationDeadlineAt,
  RECOVERY_REPLY_DELIVERY_RESERVE_MS,
} from "./runtime.js";
export type {
  TerminalToolDescriptor,
  TerminalToolSelectionInput,
  TerminalDecisionBinding,
  TerminalDecisionInput,
  TerminalDecisionResult,
  TerminalDecisionPort,
} from "./terminal-decision.js";
export * from "./tool-transcript.js";
import {
  mergeConversationProductContext,
  type CommerceProductObservation,
} from "../product-context.js";
import { RunnerFailure, mapRunnerFailure } from "./failure.js";
import {
  createCommerceTurnGraph,
  commerceTurnGraphRecursionLimit,
} from "./graph/graph.js";
import { initialCommerceTurnGraphState } from "./graph/state.js";
import {
  createRootTurnLogger,
  createTurnLogger,
  elapsedDuration,
  safeLog,
  type CommerceTurnLogger,
} from "./observability.js";
import { prepareCommerceTurn } from "./preflight.js";
import { checkoutAuthorityReply, verifyRecoveryCatalogueAuthority } from "./recovery-reply-authority.js";
import {
  createCommerceTurnRuntime,
  type CommerceTurnRuntime,
} from "./runtime.js";
import type { RunnerDiagnosticStage } from "./diagnostics.js";
import type {
  RunCommerceTurnInput,
  RunCommerceTurnResult,
  RunnerErrorCode,
} from "./types.js";
export type { RecoveryReplyAuthority, RecoveryReplyObjective } from "./recovery-reply-authority.js";

export {
  PLATFORM_INSTRUCTIONS,
  RECOVERY_CHECKOUT_REPLY_INSTRUCTIONS,
  RUNTIME_DATA_AUTHORITY_INSTRUCTION,
  composeTrustedInstructions,
} from "./instructions.js";
export { CommerceModelInvocationFailure } from "./failure.js";
export type {
  RunnerDiagnostic,
  RunnerDiagnosticReason,
  RunnerDiagnosticStage,
} from "./diagnostics.js";
export { runnerVersion } from "./version.js";
export type {
  CommerceModelInvoker,
  ModelCall,
  ModelRequest,
  ModelStep,
  RunCommerceTurnInput,
  RunCommerceTurnResult,
  RunnerErrorCode,
  RunnerTool,
} from "./types.js";

export async function runCommerceTurn(
  input: RunCommerceTurnInput,
): Promise<RunCommerceTurnResult> {
  let stage: RunnerDiagnosticStage = "preflight.validate";
  let runtime: CommerceTurnRuntime | undefined;
  let logger: CommerceTurnLogger = createRootTurnLogger(input);
  let modelSteps = 0;
  let remoteCalls = 0;
  const stats = { modelSteps: 0, remoteCalls: 0 };
  let startedAt: number | undefined;
  try {
    const prepared = prepareCommerceTurn(input);
    runtime = createCommerceTurnRuntime({
      callerSignal: input.signal,
      now: input.dependencies.now,
      deadlineMs: prepared.budgets.deadlineMs,
    });
    logger = createTurnLogger(input, prepared);
    stage = "graph.execute";
    startedAt = input.dependencies.now();
    safeLog(logger, "info", "commerce.turn.started", {
      modelStepBudget: prepared.budgets.modelSteps,
      remoteCallBudget: prepared.budgets.remoteCalls,
      deadlineMs: prepared.budgets.deadlineMs,
      outputTokenBudget: prepared.budgets.outputTokens,
    });

    const graph = createCommerceTurnGraph({
      input,
      prepared,
      runtime,
      logger,
      stats,
    });
    const state = await graph.invoke(initialCommerceTurnGraphState(), {
      recursionLimit: commerceTurnGraphRecursionLimit(
        prepared.budgets.modelSteps,
      ),
    });
    modelSteps = state.modelSteps;
    remoteCalls = state.remoteCalls;
    if (!state.finalResult)
      throw new RunnerFailure("INVALID_FINAL", {
        stage: "graph.execute",
        reasonCode: "MODEL_RESULT_MISSING",
      });
    const generated = state.finalResult;
    const objective = input.recoveryReply?.objective;
    const languageTag = generated.detectedLanguageTag ?? input.language.tag;
    const checkout = input.recoveryReply && generated.answerKind === "ANSWER"
      ? checkoutAuthorityReply({ ...input.recoveryReply, languageTag })
      : null;
    const catalogue = objective?.kind === "NAMED_CATALOGUE_PRODUCT"
      ? verifyRecoveryCatalogueAuthority({
          objective,
          languageTag,
          envelope: generated,
          transcript: state.toolTranscript,
        })
      : undefined;
    const decision = checkout ?? catalogue;
    const replacement = decision?.replyText;
    const controlledReply = replacement !== undefined;
    const recoveryAuthority: Extract<RunCommerceTurnResult, { ok: true }>["recoveryAuthority"] = input.recoveryReply
      ? state.requiredReferral ? {
          objective: objective?.kind ?? "UNCLASSIFIED",
          source: "SHARED_VALIDATION",
          reason: "MANDATORY_REFERRAL",
          controlledReply: false,
        } : {
          ...(decision?.authority ?? {
            objective: objective?.kind ?? "UNCLASSIFIED",
            source: "MODEL",
            reason: objective ? "MODEL_REPLY" : "OBJECTIVE_UNCLASSIFIED",
          }),
          controlledReply,
        }
      : undefined;
    if (recoveryAuthority)
      safeLog(logger, "info", "commerce.turn.recovery.authority", recoveryAuthority);
    const delivered = controlledReply ? {
      ...generated,
      replyText: replacement,
      evidenceIds: [],
      details: {},
    } : generated;
    if (controlledReply) {
      const checked = prepared.finalSchema.safeParse(delivered);
      if (!checked.success)
        throw new RunnerFailure("INVALID_FINAL", {
          stage: "final.validate",
          reasonCode: "FINAL_SCHEMA_INVALID",
        }, checked.error);
    }
    safeLog(logger, "info", "commerce.turn.completed", {
      answerKind: delivered.answerKind,
      modelSteps,
      remoteCalls,
      evidenceCount: delivered.evidenceIds.length,
      durationMs: elapsedDuration(input, startedAt),
    });
    return {
      ok: true,
      ...(() => {
        if (!input.platform || controlledReply) return {};
        const observations: CommerceProductObservation[] = [];
        for (const message of state.runtimeMessages) {
          if (
            !["commerce_search_products", "commerce_get_product"].includes(
              message.tool,
            )
          )
            continue;
          const result = message.result as {
            status?: string;
            data?: {
              products?: CommerceProductObservation["products"];
              product?: CommerceProductObservation["products"][number];
            };
          };
          if (result.status !== "OK" || !result.data) continue;
          observations.push({
            toolName: message.tool,
            products:
              result.data.products ??
              (result.data.product ? [result.data.product] : []),
            observedAt: new Date(input.dependencies.now()).toISOString(),
          });
        }
        const context = mergeConversationProductContext(
          prepared.productContext,
          observations,
          {
            shopId: prepared.turn.shopId,
            conversationId: prepared.turn.conversationId,
            platform: input.platform,
            now: input.dependencies.now(),
          },
        );
        return context.references.length
          ? { productContextUpdate: context }
          : {};
      })(),
      result: delivered,
      ...(recoveryAuthority ? { recoveryAuthority } : {}),
      ...(controlledReply ? { modelResult: generated } : {}),
      usage: { modelSteps, remoteCalls },
    };
  } catch (error) {
    modelSteps = stats.modelSteps;
    remoteCalls = stats.remoteCalls;
    const result = mapRunnerFailure(error, input.signal, stage);
    if (!result.ok) {
      safeLog(logger, failureLevel(result.error.code), "commerce.turn.failed", {
        errorCode: result.error.code,
        retryable: result.error.retryable,
        ...result.error.diagnostic,
        modelSteps,
        remoteCalls,
        durationMs: safeFailureDuration(input, startedAt),
      });
    }
    return result;
  } finally {
    runtime?.dispose();
  }
}

function failureLevel(code: RunnerErrorCode): "warn" | "error" {
  return ["CANCELLED", "DENIED", "STALE_TURN", "BUDGET_EXHAUSTED"].includes(
    code,
  )
    ? "warn"
    : "error";
}
function safeFailureDuration(
  input: RunCommerceTurnInput,
  startedAt?: number,
): number {
  if (startedAt === undefined) return 0;
  try {
    return elapsedDuration(input, startedAt);
  } catch {
    return 0;
  }
}
export {
  isStableLanguageSignal,
  requestedReplyLanguage,
  resolveShopperReplyLanguage,
  resolvedShopperLanguageInstruction,
  SHOPPER_LANGUAGE_TOOL,
} from "./reply-language.js";
