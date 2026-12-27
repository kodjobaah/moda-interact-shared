import { z } from "zod";
import { IdSchema } from "./primitives";
import {
  CommerceAnswerPresentationSelectionSchema,
  CommerceProductRecommendationSelectionSchema,
  type CommerceAnswerPresentationSelection,
  type CommerceManifest,
  CommerceManifestSchema,
  type CommerceConversationGrant,
  CommerceConversationGrantSchema,
} from "./schemas";
import {
  GrantedToolsSchema,
  PublishedToolDescriptorSchema,
  type GrantedTool,
  type PublishedGrantedTool,
  type PublishedToolDescriptor,
  type CommerceBuiltInToolDescriptor,
  isBuiltInTool,
} from "./definitions";
import {
  isTrustedCommerceBuiltInDescriptor,
  isTrustedCommerceBuiltInGrant,
} from "./built-in-tools";
import { canonicalJson } from "./canonical-json";
export type FeatureFacts = {
  id: string;
  active: boolean;
  planMappingEnabled: boolean;
  mode: "ALWAYS_ENABLED" | "MERCHANT_OPT_IN";
  preferenceEnabled: boolean | null;
};
export function selectCapabilities(
  candidates: Array<{
    key: string;
    featureId: string;
    enabled: boolean;
    position: number;
  }>,
  facts: {
    features: FeatureFacts[];
  },
) {
  for (const candidate of candidates) {
    IdSchema.parse(candidate.key);
    IdSchema.parse(candidate.featureId);
    if (!Number.isSafeInteger(candidate.position) || candidate.position < 0)
      throw new TypeError("Invalid capability position");
  }
  const selected = candidates
    .filter((c) => {
      if (!c.enabled) return false;
      const f = facts.features.find((f) => f.id === c.featureId);
      return (
        !!f &&
        f.active &&
        f.planMappingEnabled &&
        (f.mode === "ALWAYS_ENABLED" || f.preferenceEnabled === true)
      );
    })
    .sort((a, b) => a.position - b.position);
  if (
    new Set(selected.map((c) => c.key)).size !== selected.length ||
    new Set(selected.map((c) => c.position)).size !== selected.length
  )
    throw new TypeError("Duplicate release membership");
  return selected.map((c) => c.key);
}
export function deduplicateTools(
  capabilities: Array<{ key: string; toolDescriptor: PublishedToolDescriptor }>,
  builtInTools: readonly CommerceBuiltInToolDescriptor[] = [],
): GrantedTool[] {
  const byId = new Map<
    string,
    { tool: PublishedGrantedTool; descriptor: string }
  >();
  const names = new Map<string, string>();
  for (const cap of capabilities) {
    const d = PublishedToolDescriptorSchema.parse(cap.toolDescriptor);
    const previous = byId.get(d.toolId);
    const descriptor = canonicalJson(d);
    if (
      (previous && previous.descriptor !== descriptor) ||
      (names.has(d.name) && names.get(d.name) !== d.toolId)
    )
      throw new TypeError("Conflicting tool association");
    names.set(d.name, d.toolId);
    if (previous)
      previous.tool.capabilityKeys = [
        ...new Set([...previous.tool.capabilityKeys, cap.key]),
      ].sort();
    else
      byId.set(d.toolId, {
        descriptor,
        tool: {
          toolId: d.toolId,
          toolRevisionId: d.toolRevisionId,
          toolName: d.name,
          definitionVersion: d.definitionVersion,
          capabilityKeys: [cap.key],
        },
      });
  }
  if (builtInTools.some((tool) => !isTrustedCommerceBuiltInDescriptor(tool)))
    throw new TypeError("Untrusted built-in descriptor");
  return GrantedToolsSchema.parse([
    ...[...byId.values()].map((value) => value.tool),
    ...builtInTools.map((tool) => ({
      kind: "BUILT_IN" as const,
      toolName: tool.name,
      definitionVersion: tool.definitionVersion,
    })),
  ]).sort((a, b) => a.toolName.localeCompare(b.toolName, "en"));
}
export function manifestMatchesGrant(
  manifest: CommerceManifest,
  grant: CommerceConversationGrant,
) {
  if (
    !CommerceManifestSchema.safeParse(manifest).success ||
    !CommerceConversationGrantSchema.safeParse(grant).success
  )
    return false;
  return (
    manifest.releaseId === grant.releaseId &&
    canonicalJson(manifest.purposeProfile ?? null) ===
      canonicalJson(grant.purposeProfile ?? null) &&
    canonicalJson(manifest.selectedCapabilityKeys) ===
      canonicalJson(grant.selectedCapabilityKeys) &&
    canonicalJson(
      [...manifest.grantedTools].sort((a, b) =>
        a.toolName.localeCompare(b.toolName),
      ),
    ) ===
      canonicalJson(
        [...grant.grantedTools].sort((a, b) =>
          a.toolName.localeCompare(b.toolName),
        ),
      )
  );
}
export const parseCommerceManifest = (raw: unknown) =>
  CommerceManifestSchema.parse(raw);
export function currentlyGrantedTools(
  grant: CommerceConversationGrant,
  eligibleCapabilityKeys: ReadonlySet<string>,
  enabledToolIds: ReadonlySet<string>,
  allowedBuiltInTools: readonly CommerceBuiltInToolDescriptor[] = [],
) {
  return grant.grantedTools.filter((t) =>
    isBuiltInTool(t)
      ? isTrustedCommerceBuiltInGrant(t) &&
        allowedBuiltInTools.some(
          (descriptor) =>
            isTrustedCommerceBuiltInDescriptor(descriptor) &&
            descriptor.name === t.toolName &&
            descriptor.definitionVersion === t.definitionVersion,
        )
      : enabledToolIds.has(t.toolId) &&
        t.capabilityKeys.some((k) => eligibleCapabilityKeys.has(k)),
  );
}

/** Validate model-selected identities; hosts must still authorize and freshly verify facts. */
export function verifyCommerceAnswerPresentationSelection(
  raw: unknown,
):
  | { kind: "verified"; selection: CommerceAnswerPresentationSelection }
  | { kind: "limitation"; reason: "INVALID_SELECTION" } {
  const parsed = CommerceAnswerPresentationSelectionSchema.safeParse(raw);
  if (!parsed.success)
    return { kind: "limitation", reason: "INVALID_SELECTION" };
  return { kind: "verified", selection: parsed.data };
}

/** Empty optional selection lists mean unused slots, never product choices. */
export function normalizeCommerceProductSelections(
  details: Record<string, unknown>,
): Record<string, unknown> {
  const normalized = { ...details };
  for (const key of [
    "productRecommendations",
    "productDetailSelections",
    "productOptionSelections",
  ]) {
    if (Array.isArray(normalized[key]) && normalized[key].length === 0) {
      delete normalized[key];
      if (key === "productRecommendations")
        delete normalized.productRecommendationVersion;
    }
  }
  return normalized;
}

/** Mixed sections require independently valid canonical product selections. */
export function commerceProductSelectionConflict(
  details: Record<string, unknown>,
): string | null {
  const active = [
    "productRecommendations",
    "productDetailSelections",
    "productOptionSelections",
  ].filter((key) => Array.isArray(details[key]) && details[key].length > 0);
  if (active.length < 2) return null;
  const factsValid = CommerceAnswerPresentationSelectionSchema.safeParse({
    productDetailSelections: details.productDetailSelections,
    productOptionSelections: details.productOptionSelections,
  }).success;
  if (factsValid) {
    if (!active.includes("productRecommendations")) return null;
    if (
      details.productRecommendationVersion === "1" &&
      CommerceProductRecommendationSelectionSchema.safeParse({
        productRecommendationVersion: details.productRecommendationVersion,
        productRecommendations: details.productRecommendations,
      }).success
    ) return null;
  }
  return active.includes("productRecommendations")
    ? "RECOMMENDATION_FACT_SELECTION_CONFLICT"
    : "DETAIL_OPTION_SELECTION_CONFLICT";
}

export type CommerceReplyProductPair = Readonly<{
  productId: string;
  variantId: string | null;
}>;

/** Stable presentation order keyed by the exact provider product and variant. */
export function uniqueCommerceReplyProducts<T extends CommerceReplyProductPair>(products: readonly T[]): T[] {
  const unique = new Map<string, T>();
  for (const product of products) {
    const key = JSON.stringify([product.productId, product.variantId]);
    if (!unique.has(key)) unique.set(key, product);
  }
  return [...unique.values()];
}

export const RECOVERY_REPLY_LAYOUTS_KEY = "commerce.recoveryReplyLayouts";
export const RecoveryReplyLayoutsSchema = z.strictObject({
  singleItemHeading: z.enum(["BOLD", "PLAIN"]),
  multipleItemMarkers: z.enum(["NUMBERED", "BULLETS"]),
});
export type RecoveryReplyLayouts = z.infer<typeof RecoveryReplyLayoutsSchema>;
export const DEFAULT_RECOVERY_REPLY_LAYOUTS: Readonly<RecoveryReplyLayouts> = Object.freeze({
  singleItemHeading: "BOLD",
  multipleItemMarkers: "NUMBERED",
});

export const DEFAULT_COMMERCE_RUNNER_LIMITS = Object.freeze({
  modelSteps: 12,
  remoteCalls: 10,
});

export const RECOVERY_REPLY_EXECUTION_KEY = "commerce.recoveryReply";
export const MIN_RECOVERY_REPLY_DELIVERY_PARTS = 1;
export const MAX_RECOVERY_REPLY_DELIVERY_PARTS = 3;
export const DEFAULT_RECOVERY_REPLY_DELIVERY_PARTS =
  MAX_RECOVERY_REPLY_DELIVERY_PARTS;

export const RecoveryReplyExecutionLimitsSchema = z.strictObject({
  modelSteps: z.number().int().min(1).max(64),
  remoteCalls: z.number().int().positive().safe(),
  maxDeliveryParts: z
    .number()
    .int()
    .min(MIN_RECOVERY_REPLY_DELIVERY_PARTS)
    .max(MAX_RECOVERY_REPLY_DELIVERY_PARTS)
    .optional(),
});
export type RecoveryReplyExecutionLimits = z.infer<
  typeof RecoveryReplyExecutionLimitsSchema
>;

/** Reserve up to three product refreshes plus one shipping/offer verification call. */
export function planCommerceVerificationBudget(
  totalCalls: number,
  productVerification = true,
) {
  if (!Number.isSafeInteger(totalCalls) || totalCalls < 1)
    throw new RangeError("Invalid commerce call budget");
  const verificationCalls = productVerification
    ? Math.min(4, totalCalls - 1)
    : 0;
  return {
    totalCalls,
    discoveryCalls: totalCalls - verificationCalls,
    verificationCalls,
  };
}
