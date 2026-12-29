import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  runCommerceTurn,
  type RunCommerceTurnInput,
  type ModelStep,
  type ModelRequest,
  type TerminalDecisionPort,
  type TerminalDecisionInput,
} from "./index.js";
import {
  exampleManifest,
  exampleGrant,
  exampleTurn,
  exampleFinal,
  exampleTool,
} from "../fixtures.js";
import {
  readTerminalTurnTransportJournal,
  readCurrentTurnTransportTranscript,
  appendCurrentTurnAssistant,
} from "./tool-transcript.js";
import { canonicalJson } from "../canonical-json.js";
import { prepareCommerceTurn } from "./preflight.js";
import { initialCommerceTurnGraphState } from "./graph/state.js";
import { invokeModelNode } from "./graph/nodes/invoke-model.js";
import { validateFinalResponseNode } from "./graph/nodes/validate-final-response.js";
import { createRootTurnLogger } from "./observability.js";
import { createCommerceTurnRuntime } from "./runtime.js";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const now = Date.parse("2026-09-20T00:00:10.000Z");
const flat: ModelStep = {
  calls: [
    {
      id: "actual-flat-id",
      name: "finish_one",
      arguments: { wireOnly: { selected: ["opaque-model-choice"] } },
    },
  ],
  text: "Actual provider text",
  outputTokens: 7,
};
const bad: ModelStep = {
  calls: [
    {
      id: "actual-first-id",
      name: "finalResponse",
      arguments: { ...exampleFinal, replyText: null },
    },
  ],
  outputTokens: 5,
};
function fixture() {
  const manifest = exampleManifest(digest, true);
  const requests: ModelRequest[] = [];
  let model = 0,
    tools = 0,
    projects = 0;
  const decisions: TerminalDecisionInput[] = [];
  const input: RunCommerceTurnInput = {
    toolProtocol: "native",
    turn: { ...exampleTurn },
    grant: exampleGrant(manifest),
    manifest,
    hostInstructions: [],
    context: {},
    history: [],
    language: { tag: "en", source: "merchant-default" },
    signal: new AbortController().signal,
    dependencies: {
      digest,
      now: () => now,
      model: {
        invoke: async (request) => {
          requests.push(request);
          model++;
          return structuredClone(model === 1 ? bad : flat);
        },
      },
      tools: [
        {
          descriptor: structuredClone(exampleTool),
          isAuthorized: async () => true,
          execute: async () => {
            tools++;
            return {
              contractVersion: "commerce.v1",
              status: "OK",
              data: {},
              renderedText: "",
            };
          },
        },
      ],
    },
  };
  const port: TerminalDecisionPort = {
    responseContractHash: manifest.responseContractHash,
    terminalTools: [
      {
        name: "finish_one",
        description: "Owned terminal format",
        inputSchema: {
          type: "object",
          properties: { wireOnly: { type: "object" } },
          additionalProperties: false,
        },
      },
      {
        name: "finish_two",
        description: "Another owned terminal format",
        inputSchema: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
      },
    ],
    project: (request) => {
      projects++;
      decisions.push(request);
      return {
        kind: "decision",
        binding: request.binding,
        value: { ...exampleFinal, replyText: "Canonical decision only" },
      };
    },
  };
  input.dependencies.finalizeTerminal = port;
  return {
    input,
    port,
    requests,
    decisions,
    counts: () => ({ model, tools, projects }),
  };
}
test("only existing forced finalization advertises finite app tools and projects a separate pinned canonical decision", async () => {
  const f = fixture(),
    raw = JSON.stringify(flat);
  const result = await runCommerceTurn(f.input);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(f.counts(), { model: 2, tools: 0, projects: 1 });
  if (result.ok)
    assert.equal(result.result.replyText, "Canonical decision only");
  assert.ok(f.requests[0]!.tools.some((t) => t.name === "finalResponse"));
  assert.ok(!f.requests[0]!.tools.some((t) => t.name === "finish_one"));
  assert.equal(f.requests[1]!.requiredToolName, undefined);
  assert.equal(f.requests[1]!.requireToolCall, true);
  assert.deepEqual(
    f.requests[1]!.tools.map((t) => t.name),
    ["finish_one", "finish_two"],
  );
  const i = f.decisions[0]!;
  assert.deepEqual(i.transportStep, flat);
  assert.deepEqual(i.call, flat.calls[0]);
  assert.deepEqual(i.binding.turn, exampleTurn);
  assert.equal(i.binding.modelStep, 2);
  assert.equal(i.binding.callId, "actual-flat-id");
  assert.equal(i.binding.rawCallSha256, digest(canonicalJson(flat.calls[0])));
  assert.equal(
    i.binding.responseContractHash,
    f.input.manifest.responseContractHash,
  );
  assert.ok(Object.isFrozen(i.transportStep.calls[0]!.arguments));
  assert.ok(Object.isFrozen(i.observations));
  assert.ok(Object.isFrozen(i.binding.turn));
  assert.equal(JSON.stringify(flat), raw);
});
test("repairable terminal failures get one completion-only correction within the model budget", async () => {
  for (const acceptCorrection of [true, false]) {
    const f = fixture();
    let attempts = 0;
    f.input.dependencies.finalizeTerminal = {
      ...f.port,
      project: (request) => {
        attempts++;
        if (attempts === 1 || !acceptCorrection)
          return {
            kind: "invalid",
            binding: request.binding,
            repairReason: "UNVERIFIED_PRODUCT_SELECTION",
          };
        return f.port.project(request);
      },
    };

    const result = await runCommerceTurn(f.input);
    assert.equal(result.ok, acceptCorrection, JSON.stringify(result));
    assert.equal(attempts, 2);
    assert.deepEqual(
      f.requests.map((request) => request.terminalResponseOnly),
      [undefined, true, true],
    );
    assert.equal(f.counts().tools, 0);
    const correction = f.requests[2]!;
    assert.match(
      correction.instructions.join("\n"),
      /exact product and variant pairs/,
    );
    assert.doesNotMatch(
      JSON.stringify(correction),
      /actual-flat-id|opaque-model-choice/,
    );
    assert.deepEqual(
      correction.tools.map((tool) => tool.name),
      ["finish_one", "finish_two"],
    );
  }
});

test("recovery keeps the model reply when the runner cannot confirm its evidence", async () => {
  const f = fixture();
  const replyText = "The delivery estimate depends on your area.";
  f.input.recoveryReply = { objective: null };
  f.input.dependencies.finalizeTerminal = {
    ...f.port,
    project: (request) => ({
      kind: "decision",
      binding: request.binding,
      value: {
        ...exampleFinal,
        answerKind: "ANSWER",
        referralReason: null,
        replyText,
        evidenceIds: ["a".repeat(64)],
      },
    }),
  };

  const result = await runCommerceTurn(f.input);
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.retainedSelectionDraft, true);
  assert.equal(result.result.replyText, replyText);
  assert.deepEqual(result.result.evidenceIds, []);
  assert.equal(f.requests.length, 2);
});

test("raw native journal never contains canonical projection arguments", async () => {
  const f = fixture();
  f.input.dependencies.model.invoke = async (request) => {
    f.requests.push(request);
    return structuredClone(flat);
  };
  const prepared = prepareCommerceTurn(f.input),
    runtime = createCommerceTurnRuntime({
      callerSignal: f.input.signal,
      now: () => now,
      deadlineMs: 90000,
    });
  const execution = {
    input: f.input,
    prepared,
    runtime,
    logger: createRootTurnLogger(f.input),
    stats: { modelSteps: 1, remoteCalls: 0 },
  };
  try {
    const state = {
      ...initialCommerceTurnGraphState(),
      selectionRepairUsed: true,
      modelSteps: 1,
    };
    const invoked = await invokeModelNode(execution)(state);
    const before = JSON.stringify(invoked.pendingStep);
    const update = await validateFinalResponseNode(execution)({
      ...state,
      ...invoked,
    });
    assert.equal(update.finalResult?.replyText, "Canonical decision only");
    assert.equal(JSON.stringify(invoked.pendingStep), before);
    const trace = update.toolTranscript!;
    assert.deepEqual(
      (trace[0] as any).calls[0].arguments,
      flat.calls[0]!.arguments,
    );
    assert.ok(!JSON.stringify(trace).includes("Canonical decision only"));
    assert.equal((trace[1] as any).callId, "actual-flat-id");
  } finally {
    runtime.dispose();
  }
});
test("selector is pure, immutable, bounded and tied to the actual advertised subset", async () => {
  const f = fixture();
  let selects = 0;
  (f.port as any).selectTools = (i: any) => {
    selects++;
    assert.equal(i.modelStep, 2);
    assert.ok(Object.isFrozen(i.observations));
    assert.ok(Object.isFrozen(i.turn));
    return ["finish_two"];
  };
  f.input.dependencies.model.invoke = async (r) => {
    f.requests.push(r);
    return f.requests.length === 1
      ? structuredClone(bad)
      : {
          ...structuredClone(flat),
          calls: [{ ...structuredClone(flat.calls[0]!), name: "finish_two" }],
        };
  };
  assert.equal((await runCommerceTurn(f.input)).ok, true);
  assert.equal(selects, 1);
  assert.deepEqual(
    f.requests[1]!.tools.map((t) => t.name),
    ["finish_two"],
  );
  for (const choice of [
    [],
    ["unknown"],
    ["finish_one", "finish_one"],
    null,
    Promise.resolve(["finish_one"]),
  ]) {
    const g = fixture();
    (g.port as any).selectTools = () => choice;
    const result = await runCommerceTurn(g.input);
    assert.equal(result.ok, false);
    if (!result.ok)
      assert.equal(
        result.error.diagnostic?.reasonCode,
        "TERMINAL_TOOL_SELECTION_INVALID",
      );
    assert.equal(g.requests.length, 1);
    assert.equal(g.counts().projects, 0);
  }
  const g = fixture();
  (g.port as any).selectTools = () => ["finish_two"];
  const result = await runCommerceTurn(g.input);
  assert.equal(result.ok, false);
  assert.equal(g.requests.length, 2);
  assert.equal(g.counts().projects, 0);
  assert.equal(g.counts().tools, 0);
});
test("unknown, multiple and plaintext terminal responses refuse before projection or ordinary execution", async () => {
  for (const step of [
    { ...flat, calls: [{ ...flat.calls[0]!, name: exampleTool.name }] },
    {
      ...flat,
      calls: [
        flat.calls[0]!,
        { ...flat.calls[0]!, id: "another-id", arguments: { different: true } },
      ],
    },
    { calls: [], text: "not a required tool", outputTokens: 2 },
  ]) {
    const f = fixture();
    f.input.dependencies.model.invoke = async (r) => {
      f.requests.push(r);
      return f.requests.length === 1
        ? structuredClone(bad)
        : structuredClone(step);
    };
    const result = await runCommerceTurn(f.input);
    assert.equal(result.ok, false);
    assert.equal(f.requests.length, 2);
    assert.equal(f.counts().projects, 0);
    assert.equal(f.counts().tools, 0);
  }
});
test("every projector and canonical-validation failure is terminal without another SDK call", async () => {
  for (const mode of [
    "throw",
    "invalid",
    "promise",
    "foreign",
    "schema",
    "evidence",
    "language",
    "oversize",
  ] as const) {
    const f = fixture();
    (f.port as any).project = (i: TerminalDecisionInput) => {
      if (mode === "throw") throw Error("PRIVATE_PORT_ERROR");
      if (mode === "invalid") return { kind: "invalid", binding: i.binding };
      if (mode === "promise")
        return Promise.resolve({
          kind: "decision",
          binding: i.binding,
          value: exampleFinal,
        });
      if (mode === "foreign")
        return {
          kind: "decision",
          binding: { ...i.binding },
          value: exampleFinal,
        };
      return {
        kind: "decision",
        binding: i.binding,
        value: {
          ...exampleFinal,
          ...(mode === "schema" ? { replyText: null } : {}),
          ...(mode === "evidence" ? { evidenceIds: ["a".repeat(64)] } : {}),
          ...(mode === "language"
            ? { detectedLanguageTag: "fr", detectedLanguageConfidence: 0.9 }
            : {}),
          ...(mode === "oversize" ? { replyText: "x".repeat(262145) } : {}),
        },
      };
    };
    if (mode === "language") f.input.language.source = "customer-explicit";
    const result = await runCommerceTurn(f.input);
    assert.equal(result.ok, false, mode);
    assert.equal(f.requests.length, 2, mode);
    assert.equal(f.counts().tools, 0);
    assert.ok(!JSON.stringify(result).includes("PRIVATE_PORT_ERROR"));
  }
});
test("foreign pin and async project declarations reject before model work; stale bindings cannot be reused", async () => {
  for (const change of [
    { responseContractHash: "0".repeat(64) },
    { terminalTools: [] },
    { batchMode: "unsupported" },
    {
      terminalTools: [
        { ...fixture().port.terminalTools[0], name: "finalResponse" },
      ],
    },
    {
      terminalTools: [
        fixture().port.terminalTools[0],
        fixture().port.terminalTools[0],
      ],
    },
    {
      terminalTools: [
        { ...fixture().port.terminalTools[0], name: exampleTool.name },
      ],
    },
    { project: async () => ({ kind: "invalid" }) },
  ]) {
    const f = fixture();
    Object.assign(f.port, change);
    assert.equal((await runCommerceTurn(f.input)).ok, false);
    assert.equal(f.requests.length, 0);
  }
  const f = fixture();
  assert.equal((await runCommerceTurn(f.input)).ok, true);
  const stale = f.decisions[0]!.binding;
  const g = fixture();
  g.input.turn.inboundVersion++;
  (g.port as any).project = () => ({
    kind: "decision",
    binding: stale,
    value: exampleFinal,
  });
  assert.equal((await runCommerceTurn(g.input)).ok, false);
  assert.equal(g.requests.length, 2);
});
test("projector cannot mutate raw arguments, observations or binding and cannot extend deadline/cancellation budgets", async () => {
  for (const mode of [
    "mutate",
    "observations",
    "binding",
    "cancel",
    "deadline",
  ] as const) {
    const f = fixture();
    let clock = now;
    f.input.dependencies.now = () => clock;
    f.input.budgets = { deadlineMs: 100 };
    const abort = new AbortController();
    f.input.signal = abort.signal;
    (f.port as any).project = (i: TerminalDecisionInput) => {
      if (mode === "mutate")
        (i.call.arguments as any).wireOnly.selected.push("fabricated");
      if (mode === "observations")
        (i.observations as any).push({ tool: "fabricated", result: {} });
      if (mode === "binding") (i.binding.turn as any).inboundVersion++;
      if (mode === "cancel") abort.abort();
      if (mode === "deadline") clock += 101;
      return { kind: "decision", binding: i.binding, value: exampleFinal };
    };
    const result = await runCommerceTurn(f.input);
    assert.equal(result.ok, false);
    if (!result.ok)
      assert.equal(
        result.error.code,
        mode === "cancel"
          ? "CANCELLED"
          : mode === "deadline"
            ? "DEADLINE"
            : "INVALID_FINAL",
      );
    assert.equal(f.requests.length, 2);
    assert.equal(f.counts().tools, 0);
  }
});
test("ordinary canonical completion never invokes the optional app terminal projector", async () => {
  const f = fixture();
  f.input.dependencies.model.invoke = async (r) => {
    f.requests.push(r);
    return {
      ...structuredClone(bad),
      calls: [
        {
          id: "actual-initial-final",
          name: "finalResponse",
          arguments: exampleFinal,
        },
      ],
    };
  };
  assert.equal((await runCommerceTurn(f.input)).ok, true);
  assert.equal(f.counts().projects, 0);
  assert.equal(f.requests.length, 1);
});

test("required referral remains authoritative after application projection", async () => {
  const f = fixture();
  (f.port as any).project = (i: TerminalDecisionInput) => ({
    kind: "decision",
    binding: i.binding,
    value: { ...exampleFinal, answerKind: "ANSWER", referralReason: null },
  });
  f.input.dependencies.model.invoke = async () => structuredClone(flat);
  const prepared = prepareCommerceTurn(f.input),
    runtime = createCommerceTurnRuntime({
      callerSignal: f.input.signal,
      now: () => now,
      deadlineMs: 90000,
    });
  const execution = {
    input: f.input,
    prepared,
    runtime,
    logger: createRootTurnLogger(f.input),
    stats: { modelSteps: 1, remoteCalls: 0 },
  };
  const state = {
    ...initialCommerceTurnGraphState(),
    selectionRepairUsed: true,
    requiredReferral: "HUMAN_REQUESTED" as any,
  };
  try {
    const invoked = await invokeModelNode(execution)(state);
    assert.ok(invoked.pendingStep);
    await assert.rejects(async () =>
      validateFinalResponseNode(execution)({ ...state, ...invoked }),
    );
  } finally {
    runtime.dispose();
  }
});

const equivalentBatch: ModelStep = {
  text: "Actual accompanying provider text",
  calls: ["opaque-batch-a", "opaque-batch-b", "opaque-batch-c"].map((id) => ({
    id,
    name: "finish_one",
    arguments: {
      selectedPairs: [
        { productId: "fixture-product-a", variantId: "fixture-variant-a" },
        { productId: "fixture-product-b", variantId: "fixture-variant-b" },
      ],
      note: "fixture",
    },
  })),
  outputTokens: 17,
};
test("equivalent actual terminal batch projects once with immutable whole-step binding and every native ID paired", async () => {
  const f = fixture();
  f.input.dependencies.model.invoke = async (r) => {
    f.requests.push(r);
    return structuredClone(equivalentBatch);
  };
  const prepared = prepareCommerceTurn(f.input),
    runtime = createCommerceTurnRuntime({
      callerSignal: f.input.signal,
      now: () => now,
      deadlineMs: 90000,
    });
  const execution = {
    input: f.input,
    prepared,
    runtime,
    logger: createRootTurnLogger(f.input),
    stats: { modelSteps: 1, remoteCalls: 0 },
  };
  try {
    const state = {
      ...initialCommerceTurnGraphState(),
      selectionRepairUsed: true,
      modelSteps: 1,
    };
    const invoked = await invokeModelNode(execution)(state);
    const before = JSON.stringify(invoked.pendingStep);
    const update = await validateFinalResponseNode(execution)({
      ...state,
      ...invoked,
    });
    assert.equal(f.counts().projects, 1);
    assert.equal(f.counts().tools, 0);
    assert.equal(f.requests.length, 1);
    assert.equal(invoked.modelSteps, 2);
    assert.equal(update.finalResult?.replyText, "Canonical decision only");
    assert.equal(JSON.stringify(invoked.pendingStep), before);
    const i = f.decisions[0]!;
    assert.deepEqual(i.calls, equivalentBatch.calls);
    assert.deepEqual(
      i.binding.callIds,
      equivalentBatch.calls.map((c) => c.id),
    );
    assert.equal(i.binding.callId, equivalentBatch.calls[0]!.id);
    assert.equal(
      i.binding.rawStepSha256,
      digest(canonicalJson(equivalentBatch)),
    );
    assert.equal(
      i.binding.rawCallsSha256,
      digest(canonicalJson(equivalentBatch.calls)),
    );
    assert.ok(Object.isFrozen(i.binding.callIds));
    assert.ok(Object.isFrozen(i.calls[2]!.arguments));
    const trace = update.toolTranscript!;
    assert.deepEqual((trace[0] as any).calls, equivalentBatch.calls);
    assert.equal((trace[0] as any).text, equivalentBatch.text);
    assert.deepEqual(
      trace.slice(1).map((t) => (t as any).callId),
      i.binding.callIds,
    );
    assert.ok(!JSON.stringify(trace).includes("Canonical decision only"));
  } finally {
    runtime.dispose();
  }
});
test("one non-equivalent or invalid member rejects the whole terminal batch before projector or tool work", async () => {
  for (const mode of [
    "different-args",
    "different-name",
    "ordinary",
    "foreign",
    "duplicate-id",
    "missing-id",
  ] as const) {
    const f = fixture();
    const step = structuredClone(equivalentBatch);
    const last = step.calls[2]!;
    if (mode === "different-args") last.arguments = { different: true };
    if (mode === "different-name") last.name = "finish_two";
    if (mode === "ordinary") last.name = exampleTool.name;
    if (mode === "foreign") last.name = "not-advertised";
    if (mode === "duplicate-id") last.id = step.calls[0]!.id;
    if (mode === "missing-id") delete last.id;
    f.input.dependencies.model.invoke = async (r) => {
      f.requests.push(r);
      return f.requests.length === 1 ? structuredClone(bad) : step;
    };
    const result = await runCommerceTurn(f.input);
    assert.equal(result.ok, false, mode);
    assert.equal(f.requests.length, 2);
    assert.equal(f.counts().projects, 0);
    assert.equal(f.counts().tools, 0);
  }
});
test("equivalent batch canonical failures, foreign bindings and batch mutations remain terminal without another invocation", async () => {
  for (const mode of [
    "invalid-value",
    "foreign-binding",
    "mutate-call",
    "mutate-ids",
  ] as const) {
    const f = fixture();
    f.input.dependencies.model.invoke = async (r) => {
      f.requests.push(r);
      return f.requests.length === 1
        ? structuredClone(bad)
        : structuredClone(equivalentBatch);
    };
    (f.port as any).project = (i: TerminalDecisionInput) => {
      if (mode === "mutate-call")
        (i.calls[2]!.arguments as any).note = "rewritten";
      if (mode === "mutate-ids") (i.binding.callIds as any).reverse();
      return {
        kind: "decision",
        binding: mode === "foreign-binding" ? { ...i.binding } : i.binding,
        value: {
          ...exampleFinal,
          ...(mode === "invalid-value" ? { replyText: null } : {}),
        },
      };
    };
    assert.equal((await runCommerceTurn(f.input)).ok, false, mode);
    assert.equal(f.requests.length, 2);
    assert.equal(f.counts().tools, 0);
  }
});
test("atomic opt-in passes every differing terminal call once and retains long unused companion text in a nonreenterable journal", async () => {
  const f = fixture();
  (f.port as any).batchMode = "atomic";
  const step = structuredClone(equivalentBatch);
  step.text = "x".repeat(6952);
  step.calls[1]!.arguments = { different: "actual-model-value" };
  step.calls[2]!.name = "finish_two";
  f.input.dependencies.model.invoke = async (r) => {
    f.requests.push(r);
    return step;
  };
  const prepared = prepareCommerceTurn(f.input),
    runtime = createCommerceTurnRuntime({
      callerSignal: f.input.signal,
      now: () => now,
      deadlineMs: 90000,
    });
  const execution = {
    input: f.input,
    prepared,
    runtime,
    logger: createRootTurnLogger(f.input),
    stats: { modelSteps: 1, remoteCalls: 0 },
  };
  try {
    const state = {
      ...initialCommerceTurnGraphState(),
      selectionRepairUsed: true,
      modelSteps: 1,
    };
    const invoked = await invokeModelNode(execution)(state);
    const update = await validateFinalResponseNode(execution)({
      ...state,
      ...invoked,
    });
    assert.equal(f.counts().projects, 1);
    assert.equal(f.requests.length, 1);
    assert.equal(f.counts().tools, 0);
    assert.equal(invoked.modelSteps, 2);
    const i = f.decisions[0]!;
    assert.deepEqual(i.transportStep, step);
    assert.deepEqual(i.calls, step.calls);
    assert.equal(i.binding.rawStepSha256, digest(canonicalJson(step)));
    assert.equal(update.finalResult?.replyText, "Canonical decision only");
    const trace = update.toolTranscript!;
    assert.equal((trace[0] as any).terminalOnly, true);
    assert.equal((trace[0] as any).text, step.text);
    assert.deepEqual(readTerminalTurnTransportJournal(trace), trace);
    assert.throws(() => readCurrentTurnTransportTranscript(trace));
    assert.throws(() => appendCurrentTurnAssistant(trace, flat));
  } finally {
    runtime.dispose();
  }
});
test("atomic admission never admits foreign ordinary missing duplicate or oversized raw members and default equivalence is unchanged", async () => {
  for (const mode of [
    "foreign",
    "ordinary",
    "duplicate",
    "missing",
    "oversize",
    "tokens",
    "no-opt-in",
  ] as const) {
    const f = fixture();
    if (mode !== "no-opt-in") (f.port as any).batchMode = "atomic";
    const step = structuredClone(equivalentBatch);
    step.text = "x".repeat(mode === "oversize" ? 262144 : 6952);
    step.calls[1]!.arguments = { different: true };
    if (mode === "foreign") step.calls[1]!.name = "not-advertised";
    if (mode === "ordinary") step.calls[1]!.name = exampleTool.name;
    if (mode === "duplicate") step.calls[1]!.id = step.calls[0]!.id;
    if (mode === "missing") delete step.calls[1]!.id;
    if (mode === "tokens") step.outputTokens = 999999;
    f.input.dependencies.model.invoke = async (r) => {
      f.requests.push(r);
      return f.requests.length === 1 ? structuredClone(bad) : step;
    };
    assert.equal((await runCommerceTurn(f.input)).ok, false, mode);
    assert.equal(f.requests.length, 2);
    assert.equal(f.counts().projects, 0);
    assert.equal(f.counts().tools, 0);
  }
});
test("atomic projection invalid or overlong canonical decisions terminate without another model callback", async () => {
  for (const mode of [
    "canonical-length",
    "invalid",
    "foreign",
    "mutate",
  ] as const) {
    const f = fixture();
    (f.port as any).batchMode = "atomic";
    const step = structuredClone(equivalentBatch);
    step.text = "x".repeat(6952);
    step.calls[1]!.arguments = { different: true };
    f.input.dependencies.model.invoke = async (r) => {
      f.requests.push(r);
      return f.requests.length === 1 ? structuredClone(bad) : step;
    };
    (f.port as any).project = (i: TerminalDecisionInput) => {
      if (mode === "mutate") (i.calls[1]!.arguments as any).different = false;
      return {
        kind: mode === "invalid" ? "invalid" : "decision",
        binding: mode === "foreign" ? { ...i.binding } : i.binding,
        value: {
          ...exampleFinal,
          replyText:
            mode === "canonical-length"
              ? "x".repeat(4097)
              : exampleFinal.replyText,
        },
      };
    };
    assert.equal((await runCommerceTurn(f.input)).ok, false, mode);
    assert.equal(f.requests.length, 2);
    assert.equal(f.counts().tools, 0);
  }
});
