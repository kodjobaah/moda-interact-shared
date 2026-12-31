import { z } from "zod";
import { CommerceModelInvocationFailure } from "../runner/failure.js";
import { CommerceToolInputs, CommerceToolOutputs } from "../schemas.js";
import type {
  InitialOutreachEvaluationInput,
  InitialOutreachEvaluationResult,
  InitialOutreachOfferRequestDiagnostic,
  InitialOutreachPorts,
  InitialOutreachToolCall,
  RefusalReason,
  ToolActivity,
} from "./contracts.js";
import { OutreachRefusal } from "./reconcile.js";

export type OutreachEvaluationPosition = {
  stage: Extract<InitialOutreachEvaluationResult, { kind: "refused" }>["stage"];
  lineKey: string | null;
};

type EvaluationDiagnostic = {
  reasonCode?: string | null;
  toolName?: string | null;
  durationMs?: number;
  sourceError?: unknown;
  lineKey?: string | null;
  offerRequest?: InitialOutreachOfferRequestDiagnostic;
};

export const jsonBytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value), "utf8");

export function outreachRefusalReason(e: unknown): RefusalReason {
  if (
    e instanceof CommerceModelInvocationFailure &&
    e.diagnostic.stage === "model.invoke"
  )
    return "PROVIDER_UNAVAILABLE";
  if (e instanceof OutreachRefusal) return e.code;
  const code = e && typeof e === "object" && "code" in e ? e.code : null;
  if (
    code === "DENIED" ||
    code === "CANCELLED" ||
    code === "DEADLINE" ||
    code === "BUDGET_EXHAUSTED"
  )
    return code;
  if (
    code === "UNAVAILABLE" ||
    code === "PROVIDER_UNAVAILABLE" ||
    code === "THROTTLED"
  )
    return "PROVIDER_UNAVAILABLE";
  if (e instanceof Error && e.name === "AbortError") return "CANCELLED";
  if (e instanceof Error && e.name === "TimeoutError") return "DEADLINE";
  return "INVALID_RESULT";
}

export function createOutreachExecution(
  input: InitialOutreachEvaluationInput,
  ports: InitialOutreachPorts,
  position: OutreachEvaluationPosition,
  activity: ToolActivity[],
) {
  let calls = 0;
  let modelStep = 0;
  const start = ports.now().getTime(),
    expires = start + input.limits.deadlineMs;
  const deadline = new AbortController();
  const signal = AbortSignal.any([ports.signal, deadline.signal]);
  function check() {
    if (ports.signal.aborted) throw new OutreachRefusal("CANCELLED");
    const now = ports.now().getTime();
    // The clock is a host callback too: cancellation can arrive during it.
    if (ports.signal.aborted) throw new OutreachRefusal("CANCELLED");
    if (!Number.isFinite(start) || !Number.isFinite(now))
      throw new OutreachRefusal("INVALID_RESULT");
    if (now >= expires) deadline.abort();
    if (deadline.signal.aborted) throw new OutreachRefusal("DEADLINE");
  }
  function log({
    reasonCode = null,
    toolName = null,
    durationMs = 0,
    sourceError,
    lineKey = position.lineKey,
    offerRequest,
  }: EvaluationDiagnostic = {}) {
    try {
      ports.log(
        {
          stage: position.stage,
          runId: input.runId,
          shopId: input.shopId,
          reasonCode,
          lineKey,
          toolName,
          durationMs,
          ...(offerRequest ? { offerRequest } : {}),
        },
        sourceError,
      );
    } catch {
      /* Diagnostic sinks cannot grant or deny commerce facts. */
    }
  }
  async function bounded<T>(run: () => Promise<T>): Promise<T> {
    check();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      return await Promise.race([
        Promise.resolve().then(run),
        new Promise<never>((_, reject) => {
          abort = () =>
            reject(
              new OutreachRefusal(ports.signal.aborted ? "CANCELLED" : "DEADLINE"),
            );
          signal.addEventListener("abort", abort, { once: true });
          timer = setTimeout(
            () => deadline.abort(),
            Math.min(2147483647, Math.max(0, expires - ports.now().getTime())),
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (abort) signal.removeEventListener("abort", abort);
    }
  }
  async function attempt<T>(
    toolName: string,
    run: () => Promise<T>,
    observedLine = position.lineKey,
  ): Promise<T> {
    check();
    if (jsonBytes(activity) > 400000) throw new OutreachRefusal("RESULT_TOO_LARGE");
    if (calls >= input.limits.remoteCalls)
      throw new OutreachRefusal("BUDGET_EXHAUSTED");
    const callIndex = calls++;
    const began = ports.now().getTime();
    let errorCode: RefusalReason | null = null;
    let sourceError: unknown;
    try {
      const result = await bounded(run);
      check();
      return result;
    } catch (e) {
      sourceError = e;
      errorCode = failureReason(e);
      throw new OutreachRefusal(errorCode, undefined, { cause: e });
    } finally {
      const durationMs = Math.max(0, ports.now().getTime() - began);
      activity[callIndex] = {
        toolName,
        modelStep,
        attempt: 1,
        status: errorCode ? "ERROR" : "OK",
        durationMs,
        errorCode,
      };
      log({
        reasonCode: errorCode,
        toolName,
        durationMs,
        sourceError,
        lineKey: observedLine,
      });
    }
  }
  async function tool<N extends InitialOutreachToolCall["name"]>(
    name: N,
    args: z.infer<(typeof CommerceToolInputs)[N]>,
    observedLine = position.lineKey,
  ): Promise<z.infer<(typeof CommerceToolOutputs)[N]>> {
    const arguments_ = CommerceToolInputs[name].parse(args);
    return attempt(
      name,
      async () => {
        const value = await ports.callTool({
          name,
          arguments: arguments_,
          runId: input.runId,
          shopId: input.shopId,
          platform: input.platform,
          signal,
        } as InitialOutreachToolCall);
        if (jsonBytes(value) > 32768) throw new OutreachRefusal("RESULT_TOO_LARGE");
        const parsed = CommerceToolOutputs[name].parse(value);
        if ("outcome" in parsed)
          throw new OutreachRefusal("PROVIDER_UNAVAILABLE", parsed.reasonCode);
        return parsed as z.infer<(typeof CommerceToolOutputs)[N]>;
      },
      observedLine,
    );
  }

  function failureReason(error: unknown): RefusalReason {
    return ports.signal.aborted
      ? "CANCELLED"
      : ports.now().getTime() >= expires
        ? "DEADLINE"
        : outreachRefusalReason(error);
  }

  function beginModelStep(): number {
    if (modelStep >= input.limits.modelSteps)
      throw new OutreachRefusal("BUDGET_EXHAUSTED");
    return ++modelStep;
  }

  function invokeModel(
    request: () => Parameters<InitialOutreachPorts["modelInvoker"]["invoke"]>[0],
  ) {
    return attempt("model.invoke", () => ports.modelInvoker.invoke(request(), signal));
  }

  return { start, check, log, tool, failureReason, beginModelStep, invokeModel };
}

export type OutreachExecution = ReturnType<typeof createOutreachExecution>;
