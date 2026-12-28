import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { commerceDiscountBuiltInDescriptors } from "./built-in-tools";
import { exampleGrant, exampleManifest } from "./fixtures";
import { mcpToolCandidatesFromGrant, resolveMcpToolBindings } from "./mcp-tool-resolution";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

function fixture() {
  const manifest = exampleManifest(digest, true);
  return { manifest, grant: exampleGrant(manifest), member: manifest.capabilities[0]! };
}

test("uses a granted capability key for an arbitrary published tool", () => {
  const { manifest, grant, member } = fixture();
  const { bindings, rejected } = resolveMcpToolBindings(
    mcpToolCandidatesFromGrant(manifest, grant),
    [{ ...member.toolDescriptor, name: member.key, description: "Published capability wording" }],
  );
  assert.deepEqual(rejected, []);
  assert.deepEqual([...bindings.values()], [{
    descriptor: member.toolDescriptor,
    invocationName: member.key,
  }]);
});

test("excludes unknown names, conflicting schemas and ungranted revisions", () => {
  const { manifest, grant, member } = fixture();
  const advertised = { ...member.toolDescriptor, name: member.key };
  const candidates = mcpToolCandidatesFromGrant(manifest, grant);
  const mismatches = resolveMcpToolBindings(candidates, [
    { ...advertised, name: "ungranted_tool" },
    { ...advertised, inputSchema: { type: "object" } },
  ]);
  assert.equal(mismatches.bindings.size, 0);
  assert.deepEqual(mismatches.rejected.map(({ reason }) => reason),
    ["UNKNOWN_NAME", "DESCRIPTOR_MISMATCH"]);
  member.toolDescriptor.toolRevisionId = "changed-revision";
  const outdated = resolveMcpToolBindings(mcpToolCandidatesFromGrant(manifest, grant), [advertised]);
  assert.equal(outdated.bindings.size, 0);
  assert.deepEqual(outdated.rejected, [{ name: member.key, reason: "GRANT_MISMATCH" }]);
});

test("uses the capability key when both the key and tool name are advertised", () => {
  const { manifest, grant, member } = fixture();
  const { bindings } = resolveMcpToolBindings(
    mcpToolCandidatesFromGrant(manifest, grant),
    [member.toolDescriptor, { ...member.toolDescriptor, name: member.key }],
    { allowToolName: true },
  );
  assert.deepEqual([...bindings.values()].map(({ invocationName }) => invocationName), [member.key]);
});

test("uses the pinned description when a published tool omits it", () => {
  const { manifest, member } = fixture();
  const builtin = commerceDiscountBuiltInDescriptors[0]!;
  manifest.builtInTools.push(builtin);
  manifest.grantedTools.push({
    kind: "BUILT_IN",
    definitionVersion: builtin.definitionVersion,
    toolName: builtin.name,
  });
  const { bindings, rejected } = resolveMcpToolBindings(
    mcpToolCandidatesFromGrant(manifest, exampleGrant(manifest)),
    [
      { name: member.key, inputSchema: member.toolDescriptor.inputSchema },
      { name: builtin.name, inputSchema: builtin.inputSchema },
    ],
  );
  assert.deepEqual([...bindings.values()].map(({ descriptor }) => descriptor),
    [member.toolDescriptor]);
  assert.deepEqual(rejected, [
    { name: builtin.name, reason: "DESCRIPTOR_MISMATCH" },
  ]);
});

test("excludes duplicate names and malformed schemas without throwing", () => {
  const { manifest, grant, member } = fixture();
  const candidates = mcpToolCandidatesFromGrant(manifest, grant);
  const advertised = { ...member.toolDescriptor, name: member.key };
  const duplicate = resolveMcpToolBindings(candidates, [advertised, advertised]);
  assert.equal(duplicate.bindings.size, 0);
  assert.deepEqual(duplicate.rejected, [{ name: member.key, reason: "DUPLICATE_NAME" }]);
  const malformed = resolveMcpToolBindings(candidates, [
    { name: member.key, inputSchema: undefined },
  ]);
  assert.equal(malformed.bindings.size, 0);
  assert.deepEqual(malformed.rejected, [{ name: member.key, reason: "DESCRIPTOR_MISMATCH" }]);
});
