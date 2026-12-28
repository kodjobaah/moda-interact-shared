import type { CommerceCurrentCustomerMessages } from "../current-customer-messages.js";
import type { RunnerDiagnostic } from "./diagnostics.js";
import type { Digest } from "../canonical-json.js";
import type { CommerceFinalResponse } from "../response.js";
import type {
  CommerceConversationGrant,
  CommerceManifest,
  CommerceToolResult,
  CommerceTurnIdentity,
} from "../schemas.js";
import type { GrantedTool, ToolDescriptor } from "../definitions.js";
import type { StructuredLogger } from "../../logging/index.js";
import type { RecoveryReplyAuthority, RecoveryReplyObjective } from "./recovery-reply-authority.js";

export type ModelCall = { id?: string; name: string; arguments: unknown };
/** `text` is optional so existing structured-tool invokers remain compatible. */
/** Only bounded provider metadata is carried into the runner. Never include response bodies or reasoning. */
export type ModelResponseSummary = {
  finishReason?: "stop" | "length" | "tool_calls" | "content_filter" | "other";
  reasoningTokens?: number;
  hasVisibleText: boolean;
  hasReasoningBlocks: boolean;
  contentKind: "missing" | "plain_text" | "typed_blocks" | "non_text_blocks";
};
export type ModelStep = {
  calls: ModelCall[];
  outputTokens: number;
  text?: string;
  providerSummary?: ModelResponseSummary;
};
export type ModelRequest = {
  /** Present (even empty) only for strict native current-turn tool transport. */
  toolTranscript?: readonly import("./tool-transcript.js").CurrentTurnTransportMessage[];
  /** Runner-controlled finalization; never supplied by merchant configuration. */
  requiredToolName?: "finalResponse";
  /** Generic required choice among explicitly advertised terminal tools. */
  requireToolCall?: boolean;
  /** Runner-only pure terminal response; its journal is never eligible for SDK reentry. */
  terminalResponseOnly?: boolean;
  instructions: readonly string[];
  context: unknown;
  history: readonly unknown[];
  /** Explicit host-attested current customer objective; custom invokers must preserve its role/order. */
  currentCustomerMessages?: CommerceCurrentCustomerMessages;
  messages: readonly unknown[];
  tools: Array<{ name: string; description: string; inputSchema: unknown }>;
  maxOutputTokens: number;
};
export type CommerceModelInvoker = {
  invoke(request: ModelRequest, signal: AbortSignal): Promise<ModelStep>;
};
export type RunnerTool = {
  descriptor: ToolDescriptor;
  isAuthorized: (tool: GrantedTool, signal: AbortSignal) => Promise<boolean>;
  execute: (
    arguments_: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<CommerceToolResult>;
  extractEvidence?: (result: CommerceToolResult) => unknown[];
};
export type RunCommerceTurnInput = {
  /** Host opt-in; production SDK consumers use strict native IDs and paired messages. */
  toolProtocol?: "native";
  /** Keep independent read results when a tool has a temporary availability failure. */
  allowPartialToolResults?: boolean;
  /** Trusted service context only; never copied from model or tool arguments. */
  executionPurpose?: import("../definitions.js").CommerceExecutionPurpose;
  /** Model-provided scope for checking catalogue selection provenance. */
  recoveryReply?: Readonly<{
    objective: RecoveryReplyObjective | null;
  }>;
  platform?: "SHOPIFY" | "WOOCOMMERCE";
  productContext?:
    import("../product-context.js").CommerceConversationProductContext | null;
  turn: CommerceTurnIdentity;
  grant: CommerceConversationGrant;
  manifest: CommerceManifest;
  hostInstructions: readonly string[];
  context: unknown;
  history: readonly unknown[];
  /** Explicit host-attested current customer objective; custom invokers must preserve its role/order. */
  currentCustomerMessages?: CommerceCurrentCustomerMessages;
  language: { tag: string | null; source: string | null };
  signal: AbortSignal;
  dependencies: {
    model: CommerceModelInvoker;
    finalizeTerminal?: import("./terminal-decision.js").TerminalDecisionPort;
    tools: RunnerTool[];
    now: () => number;
    digest: Digest;
    logger?: StructuredLogger;
  };
  budgets?: {
    modelSteps?: number;
    remoteCalls?: number;
    deadlineMs?: number;
    outputTokens?: number;
    /** Maximum duration of one tool execution attempt, within the turn deadline. */
    toolExecutionTimeoutMs?: number;
  };
};
export type RunnerErrorCode =
  | "INVALID_INPUT"
  | "INVALID_FINAL"
  | "BUDGET_EXHAUSTED"
  | "CANCELLED"
  | "DEADLINE"
  | "UNAVAILABLE"
  | "DENIED"
  | "STALE_TURN"
  | "INCOMPATIBLE_VERSION";
export type RunCommerceTurnResult =
  | {
      ok: true;
      productContextUpdate?: import("../product-context.js").CommerceConversationProductContext;
      result: CommerceFinalResponse;
      /** A validated recovery answer kept without the failed product selection. */
      retainedSelectionDraft?: true;
      recoveryAuthority?: RecoveryReplyAuthority & { controlledReply: boolean };
      /** Application diagnostics only. This draft never reaches delivery. */
      modelResult?: CommerceFinalResponse;
      usage: { modelSteps: number; remoteCalls: number };
    }
  | {
      ok: false;
      error: {
        code: RunnerErrorCode;
        retryable: boolean;
        diagnostic?: RunnerDiagnostic;
      };
    };
