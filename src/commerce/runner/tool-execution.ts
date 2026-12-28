import {
  appendCurrentTurnTool,
  type CurrentTurnTransportMessage,
} from "./tool-transcript.js";
import {
  hasObservedProducts,
  productSelectionFields,
} from "./product-selection.js";
import { CommerceProductSchema } from "../schemas.js";
import { isBuiltInTool } from "../definitions.js";
import { canonicalJson, jsonBytes } from "../canonical-json.js";
import {
  CommerceToolResultSchema,
  CommerceToolOutputs,
  type CommerceEvidence,
} from "../schemas.js";
import type { CommerceFinalResponse } from "../response.js";
import { compileCommercePurposeOutputSchema } from "../purpose-output.js";
import { compileSubset } from "../subset.js";
import { RunnerFailure } from "./failure.js";
import { schemaIssueMetadata } from "./diagnostics.js";
import { collectVerifiedEvidence } from "./evidence.js";
import {
  elapsedDuration,
  safeLog,
  type CommerceTurnLogger,
} from "./observability.js";
import type { PreparedCommerceTurn } from "./preflight.js";
import type { CommerceTurnRuntime } from "./runtime.js";
import {
  isDiscountLookupOutsideTurnScope,
  resolveToolCall,
} from "./tool-policy.js";
import type { RunCommerceTurnInput, ModelStep } from "./types.js";

export type ToolExecutionResult = {
  toolTranscript?: readonly CurrentTurnTransportMessage[];
  finalizationRequired: boolean;
  remoteCalls: number;
  runtimeMessages: ReadonlyArray<{ tool: string; result: unknown }>;
  evidenceById: Readonly<Record<string, CommerceEvidence>>;
  requiredReferral: CommerceFinalResponse["referralReason"];
};

export async function executeToolCalls(input: {
  source: RunCommerceTurnInput;
  prepared: PreparedCommerceTurn;
  runtime: CommerceTurnRuntime;
  toolTranscript?: readonly CurrentTurnTransportMessage[];
  modelStep: number;
  step: ModelStep;
  availableTools: Parameters<typeof resolveToolCall>[2];
  remoteCalls: number;
  runtimeMessages: ReadonlyArray<{ tool: string; result: unknown }>;
  evidenceById: Readonly<Record<string, CommerceEvidence>>;
  requiredReferral: CommerceFinalResponse["referralReason"];
  logger: CommerceTurnLogger;
  onRemoteCall?: (remoteCalls: number) => void;
  productReadCache?: Map<
    string,
    ReturnType<typeof CommerceToolResultSchema.parse>
  >;
}): Promise<ToolExecutionResult> {
  let finalizationRequired = false;
  let remoteCalls = input.remoteCalls;
  const runtimeMessages = [...input.runtimeMessages];
  const evidenceById = { ...input.evidenceById };
  let requiredReferral = input.requiredReferral;
  let toolTranscript = input.toolTranscript;
  const recordResult = (
    call: ModelStep["calls"][number],
    result: ReturnType<typeof CommerceToolResultSchema.parse>,
  ) => {
    runtimeMessages.push({ tool: call.name, result });
    if (toolTranscript !== undefined)
      toolTranscript = appendCurrentTurnTool(toolTranscript, call, {
        kind: "commerce-result",
        result,
      });
  };
  const canContinueAfter = (code: string) =>
    input.source.allowPartialToolResults &&
    ["UNAVAILABLE", "THROTTLED", "DEADLINE"].includes(code);
  const requiresToolReferral = (code: string) =>
    !["INVALID_INPUT", "NOT_FOUND"].includes(code) && !canContinueAfter(code);

  toolCalls: for (const [callIndex, call] of input.step.calls.entries()) {
    input.runtime.checkCancellationAndDeadline();
    if (
      toolTranscript !== undefined &&
      input.prepared.registered.has(call.name) &&
      isDiscountLookupOutsideTurnScope(input.prepared, call.name)
    ) {
      toolTranscript = appendCurrentTurnTool(toolTranscript, call, {
        kind: "runner-feedback",
        reasonCode: "DISCOUNT_LOOKUP_NOT_NEEDED",
      });
      safeLog(input.logger, "debug", "commerce.turn.tool.skipped", {
        modelStep: input.modelStep,
        toolName: call.name,
        reasonCode: "DISCOUNT_LOOKUP_NOT_NEEDED",
      });
      continue;
    }
    if (
      remoteCalls >= input.prepared.budgets.remoteCalls &&
      hasObservedProducts(runtimeMessages) &&
      productSelectionFields(input.prepared.response).length > 0
    ) {
      finalizationRequired = true;
      if (toolTranscript !== undefined)
        for (const skipped of input.step.calls.slice(callIndex))
          toolTranscript = appendCurrentTurnTool(toolTranscript, skipped, {
            kind: "runner-feedback",
            reasonCode: "VERIFICATION_CAPACITY_RESERVED",
          });
      safeLog(input.logger, "debug", "commerce.turn.discovery.completed", {
        modelStep: input.modelStep,
        reasonCode: "VERIFICATION_CAPACITY_RESERVED",
        remoteCalls,
      });
      break;
    }
    const policy = resolveToolCall(
      call.name,
      input.prepared,
      input.availableTools,
    );
    if ("denial" in policy) {
      requiredReferral =
        requiredReferral === "TOOL_REVOKED" ? requiredReferral : policy.denial;
      safeLog(input.logger, "warn", "commerce.turn.tool.denied", {
        modelStep: input.modelStep,
        toolName: call.name,
        reasonCode: policy.denial,
      });
      recordResult(call, {
        contractVersion: "commerce.v1",
        status: "ERROR",
        code: "DENIED",
        retryable: false,
      });
      continue;
    }
    const { grant, tool } = policy;
    if (
      !(await input.runtime.bounded(
        (signal) => tool.isAuthorized(grant, signal),
        10000,
        {
          stage: "tool.authorize",
          reasonCode: "TOOL_AUTHORIZATION_FAILED",
          toolName: call.name,
          modelStep: input.modelStep,
        },
      ))
    ) {
      requiredReferral = "TOOL_REVOKED";
      safeLog(input.logger, "warn", "commerce.turn.tool.denied", {
        modelStep: input.modelStep,
        toolName: call.name,
        reasonCode: "TOOL_REVOKED",
      });
      recordResult(call, {
        contractVersion: "commerce.v1",
        status: "ERROR",
        code: "DENIED",
        retryable: false,
      });
      continue;
    }
    resolveToolCall(call.name, input.prepared, input.availableTools);
    // Models can emit the string "null" for a product with no variant.
    const rawArguments = call.arguments;
    const toolArguments =
      call.name === "commerce_get_product" &&
      typeof rawArguments === "object" &&
      rawArguments !== null &&
      "variantId" in rawArguments &&
      rawArguments.variantId === "null"
        ? { ...rawArguments, variantId: null }
        : rawArguments;
    const args = compileSubset(tool.descriptor.inputSchema, "input").safeParse(
      toolArguments,
    );
    if (!args.success) {
      recordResult(call, {
        contractVersion: "commerce.v1",
        status: "ERROR",
        code: "INVALID_INPUT",
        retryable: false,
      });
      safeLog(input.logger, "warn", "commerce.turn.tool.invalid_input", {
        toolName: call.name,
        reasonCode: "TOOL_INPUT_INVALID",
        ...schemaIssueMetadata(args.error),
      });
      continue;
    }

    // Exact validated arguments only; never reuse searches, errors, or prior-turn facts.
    // Authorization above is deliberately checked even when no provider call is needed.
    const cacheKey =
      call.name === "commerce_get_product"
        ? canonicalJson(args.data)
        : undefined;
    const cached =
      cacheKey === undefined
        ? undefined
        : input.productReadCache?.get(cacheKey);
    if (cached) {
      finalizationRequired = true;
      recordResult(call, structuredClone(cached));
      safeLog(input.logger, "debug", "commerce.turn.tool.reused", {
        modelStep: input.modelStep,
        toolName: call.name,
        reasonCode: "SAME_TURN_PRODUCT_READ",
      });
      continue;
    }

    let result: ReturnType<typeof CommerceToolResultSchema.parse> | undefined;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (remoteCalls >= input.prepared.budgets.remoteCalls)
        throw new RunnerFailure("BUDGET_EXHAUSTED", {
          stage: "tool.execute",
          reasonCode: "TOOL_CALL_BUDGET_EXHAUSTED",
          toolName: call.name,
          modelStep: input.modelStep,
        });
      const remoteCallNumber = remoteCalls + 1;
      const startedAt = input.source.dependencies.now();
      safeLog(input.logger, "debug", "commerce.turn.tool.started", {
        modelStep: input.modelStep,
        toolName: call.name,
        attempt,
        remoteCallNumber,
      });
      remoteCalls += 1;
      input.onRemoteCall?.(remoteCalls);
      const raw = await input.runtime
        .bounded((signal) => tool.execute(args.data, signal), 10000, {
          stage: "tool.execute",
          reasonCode: "TOOL_EXECUTION_FAILED",
          toolName: call.name,
          modelStep: input.modelStep,
          attempt,
          remoteCallNumber,
        })
        .catch((error: unknown) => {
          if (
            !input.source.allowPartialToolResults ||
            !(error instanceof RunnerFailure) ||
            error.diagnostic?.reasonCode !== "OPERATION_TIMEOUT"
          )
            throw error;
          input.runtime.checkCancellationAndDeadline();
          return {
            contractVersion: "commerce.v1",
            status: "ERROR",
            code: "DEADLINE",
            retryable: false,
          };
        });
      let rawSize: number;
      try {
        rawSize = jsonBytes(raw);
      } catch (error) {
        throw new RunnerFailure(
          "INVALID_INPUT",
          {
            stage: "tool.result",
            reasonCode: "TOOL_RESULT_INVALID",
            toolName: call.name,
            modelStep: input.modelStep,
            attempt,
            remoteCallNumber,
          },
          error,
        );
      }
      if (rawSize > 262144)
        throw new RunnerFailure("UNAVAILABLE", {
          stage: "tool.result",
          reasonCode: "TOOL_RESULT_TOO_LARGE",
          toolName: call.name,
          modelStep: input.modelStep,
          attempt,
          remoteCallNumber,
        });
      const parsedResult = CommerceToolResultSchema.safeParse(raw);
      if (!parsedResult.success)
        throw new RunnerFailure(
          "INVALID_INPUT",
          {
            stage: "tool.result",
            reasonCode: "TOOL_RESULT_INVALID",
            toolName: call.name,
            modelStep: input.modelStep,
            attempt,
            remoteCallNumber,
            ...schemaIssueMetadata(parsedResult.error),
          },
          parsedResult.error,
        );
      result = parsedResult.data;
      if (result.status === "OK" && isBuiltInTool(grant)) {
        const output = CommerceToolOutputs[grant.toolName].safeParse(
          result.data,
        );
        if (!output.success)
          throw new RunnerFailure(
            "INVALID_INPUT",
            {
              stage: "tool.result",
              reasonCode: "TOOL_RESULT_INVALID",
              toolName: call.name,
              modelStep: input.modelStep,
              ...schemaIssueMetadata(output.error),
            },
            output.error,
          );
        // Keep schema transformations: downstream policy, evidence and model
        // messages must consume the same validated bounded value.
        result = { ...result, data: output.data };
      }
      if (
        result.status === "OK" &&
        ["commerce_search_products", "commerce_get_product"].includes(call.name)
      ) {
        const data = result.data;
        if (!data || typeof data !== "object" || Array.isArray(data))
          throw new RunnerFailure("INVALID_INPUT", {
            stage: "tool.result",
            reasonCode: "TOOL_RESULT_INVALID",
            toolName: call.name,
          });
        const payload = data as Record<string, unknown>;
        const parsed =
          call.name === "commerce_search_products"
            ? CommerceProductSchema.array().max(20).safeParse(payload.products)
            : CommerceProductSchema.nullable().safeParse(payload.product);
        if (!parsed.success)
          throw new RunnerFailure(
            "INVALID_INPUT",
            {
              stage: "tool.result",
              reasonCode: "TOOL_RESULT_INVALID",
              toolName: call.name,
              modelStep: input.modelStep,
              ...schemaIssueMetadata(parsed.error),
            },
            parsed.error,
          );
        result = {
          ...result,
          data: {
            ...payload,
            [call.name === "commerce_search_products" ? "products" : "product"]:
              parsed.data,
          },
        };
      }
      const purposeMember =
        input.prepared.executionPurpose &&
        input.prepared.manifest.purposeProfile?.capabilities.find(
          (member) => member.name === call.name,
        );
      if (
        purposeMember &&
        result.status === "OK" &&
        !compileCommercePurposeOutputSchema(
          purposeMember.outputSchema,
        ).safeParse(result.data).success
      )
        throw new RunnerFailure("INVALID_INPUT", {
          stage: "tool.result",
          reasonCode: "TOOL_RESULT_INVALID",
          toolName: call.name,
          modelStep: input.modelStep,
        });
      if (result.status === "ERROR" && result.code === "STALE_TURN")
        throw new RunnerFailure("STALE_TURN", {
          stage: "tool.result",
          reasonCode: "TOOL_STALE_TURN",
          toolName: call.name,
          modelStep: input.modelStep,
        });
      if (
        !(result.status === "ERROR" && canContinueAfter(result.code)) &&
        !(await input.runtime.bounded(
          (signal) => tool.isAuthorized(grant, signal),
          10000,
          {
            stage: "tool.authorize",
            reasonCode: "TOOL_AUTHORIZATION_FAILED",
            toolName: call.name,
            modelStep: input.modelStep,
          },
        ))
      ) {
        requiredReferral = "TOOL_REVOKED";
        recordResult(call, {
          contractVersion: "commerce.v1",
          status: "ERROR",
          code: "DENIED",
          retryable: false,
        });
        safeLog(input.logger, "warn", "commerce.turn.tool.denied", {
          toolName: call.name,
          reasonCode: "TOOL_REVOKED",
        });
        continue toolCalls;
      }
      resolveToolCall(call.name, input.prepared, input.availableTools);
      const durationMs = elapsedDuration(input.source, startedAt);
      safeLog(input.logger, "debug", "commerce.turn.tool.completed", {
        modelStep: input.modelStep,
        toolName: call.name,
        attempt,
        status: result.status,
        ...(result.status === "ERROR"
          ? { errorCode: result.code, retryable: result.retryable }
          : {}),
        durationMs,
        remoteCallNumber,
      });
      if (result.status === "ERROR" && requiresToolReferral(result.code))
        requiredReferral =
          result.code === "DENIED" || requiredReferral === "TOOL_REVOKED"
            ? "TOOL_REVOKED"
            : "TOOL_UNAVAILABLE";
      if (
        attempt === 1 &&
        result.status === "ERROR" &&
        result.retryable &&
        (!input.source.allowPartialToolResults ||
          remoteCalls < input.prepared.budgets.remoteCalls) &&
        (result.code === "UNAVAILABLE" || result.code === "THROTTLED")
      ) {
        safeLog(input.logger, "warn", "commerce.turn.tool.retry", {
          modelStep: input.modelStep,
          toolName: call.name,
          attempt,
          errorCode: result.code,
        });
        continue;
      }
      break;
    }
    if (!result)
      throw new RunnerFailure("UNAVAILABLE", {
        stage: "tool.result",
        reasonCode: "TOOL_RESULT_MISSING",
        toolName: call.name,
        modelStep: input.modelStep,
      });
    if (result.status === "ERROR") {
      if (result.code === "STALE_TURN")
        throw new RunnerFailure("STALE_TURN", {
          stage: "tool.result",
          reasonCode: "TOOL_STALE_TURN",
          toolName: call.name,
          modelStep: input.modelStep,
        });
      if (requiresToolReferral(result.code))
        requiredReferral =
          result.code === "DENIED" || requiredReferral === "TOOL_REVOKED"
            ? "TOOL_REVOKED"
            : "TOOL_UNAVAILABLE";
    }
    for (const evidence of collectVerifiedEvidence({
      source: input.source,
      prepared: input.prepared,
      runtime: input.runtime,
      tool,
      toolName: call.name,
      result,
      modelStep: input.modelStep,
      logger: input.logger,
    }))
      evidenceById[evidence.evidenceId] = evidence;
    if (
      cacheKey !== undefined &&
      result.status === "OK" &&
      (result.data as { product?: unknown } | null)?.product
    )
      input.productReadCache?.set(cacheKey, structuredClone(result));
    recordResult(call, result);
  }

  return {
    finalizationRequired,
    remoteCalls,
    runtimeMessages,
    evidenceById,
    requiredReferral,
    ...(toolTranscript === undefined ? {} : { toolTranscript }),
  };
}
