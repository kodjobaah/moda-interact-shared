import {
  isTrustedCommerceBuiltInDescriptor,
  isTrustedCommerceBuiltInGrant,
} from "./built-in-tools";
import { canonicalJson } from "./canonical-json";
import { isBuiltInTool, type ToolDescriptor } from "./definitions";
import type { CommerceConversationGrant, CommerceManifest } from "./schemas";

export type McpToolAdvertisement = Readonly<{
  name: string;
  description?: string;
  inputSchema: unknown;
}>;

export type McpToolCandidate<T extends ToolDescriptor = ToolDescriptor> =
  Readonly<{ key: string; descriptor: T; granted: boolean }>;

export function mcpToolCandidatesFromGrant(
  manifest: Pick<CommerceManifest, "capabilities" | "builtInTools">,
  grant: Pick<CommerceConversationGrant, "grantedTools">,
): McpToolCandidate[] {
  return [
    ...manifest.capabilities.map(({ key, toolDescriptor }) => ({
      key,
      descriptor: toolDescriptor,
      granted: grant.grantedTools.some(
        (tool) =>
          !isBuiltInTool(tool) &&
          tool.toolId === toolDescriptor.toolId &&
          tool.toolRevisionId === toolDescriptor.toolRevisionId &&
          tool.toolName === toolDescriptor.name &&
          tool.definitionVersion === toolDescriptor.definitionVersion &&
          tool.capabilityKeys.includes(key),
      ),
    })),
    ...manifest.builtInTools.map((descriptor) => ({
      key: descriptor.name,
      descriptor,
      granted:
        isTrustedCommerceBuiltInDescriptor(descriptor) &&
        grant.grantedTools.some(
          (tool) =>
            isBuiltInTool(tool) &&
            tool.toolName === descriptor.name &&
            tool.definitionVersion === descriptor.definitionVersion &&
            isTrustedCommerceBuiltInGrant(tool),
        ),
    })),
  ];
}

/** Keep the pinned descriptor for the model and the advertised name for MCP calls. */
export function resolveMcpToolBindings<T extends ToolDescriptor>(
  candidates: readonly McpToolCandidate<T>[],
  advertised: readonly McpToolAdvertisement[],
  { allowToolName = false } = {},
) {
  type Rejection = {
    name: string;
    reason:
      | "UNKNOWN_NAME"
      | "GRANT_MISMATCH"
      | "DESCRIPTOR_MISMATCH"
      | "DUPLICATE_NAME";
  };
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of advertised) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  const rejected: Rejection[] = [...duplicates].map((name) => ({
    name,
    reason: "DUPLICATE_NAME",
  }));
  const matched = new Map<McpToolCandidate<T>, string>();
  for (const entry of advertised) {
    if (duplicates.has(entry.name)) continue;
    const exact = candidates.filter((candidate) => candidate.key === entry.name);
    const named =
      exact.length === 0 && allowToolName
        ? candidates.filter(
            (candidate) => candidate.descriptor.name === entry.name,
          )
        : exact;
    if (!named.length) {
      rejected.push({ name: entry.name, reason: "UNKNOWN_NAME" });
      continue;
    }
    const granted = named.filter((candidate) => candidate.granted);
    if (!granted.length) {
      rejected.push({ name: entry.name, reason: "GRANT_MISMATCH" });
      continue;
    }
    let inputSchema: string;
    try {
      inputSchema = canonicalJson(entry.inputSchema);
    } catch {
      rejected.push({ name: entry.name, reason: "DESCRIPTOR_MISMATCH" });
      continue;
    }
    const compatible = granted.filter(
      ({ descriptor }) =>
        canonicalJson(descriptor.inputSchema) === inputSchema &&
        (!isBuiltInTool(descriptor) ||
          descriptor.description === entry.description),
    );
    const candidate = compatible[0];
    if (
      !candidate ||
      compatible.some(
        ({ descriptor }) =>
          canonicalJson(descriptor) !== canonicalJson(candidate.descriptor),
      )
    ) {
      rejected.push({ name: entry.name, reason: "DESCRIPTOR_MISMATCH" });
      continue;
    }
    if (entry.name === candidate.key || !matched.has(candidate))
      matched.set(candidate, entry.name);
  }
  const bindings = new Map<string, { descriptor: T; invocationName: string }>();
  for (const candidate of candidates) {
    const invocationName = matched.get(candidate);
    const identity = canonicalJson(candidate.descriptor);
    if (invocationName && !bindings.has(identity))
      bindings.set(identity, { descriptor: candidate.descriptor, invocationName });
  }
  return { bindings, rejected };
}
