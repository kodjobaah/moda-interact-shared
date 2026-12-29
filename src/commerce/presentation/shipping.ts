import { canonicalJson } from "../canonical-json.js";
import { isCommerceShippingObservationForSelection } from "../recommendation-selection.js";
import { CommerceShippingInformationSchema, type CommerceShippingInformation } from "../schemas.js";

type ShippingSelection = Readonly<{ productId: string | null; variantId: string | null }>;
type ShippingProvider = CommerceShippingInformation["provider"];

export type RecoveryShippingEvidence = Readonly<{
  selection: ShippingSelection;
  observation: CommerceShippingInformation;
}>;

export function resolveRecoveryShippingEvidence(input: {
  selection?: ShippingSelection;
  disposition?: string;
  provider: ShippingProvider;
  observations: readonly Readonly<{ arguments: Readonly<Record<string, unknown>>; output: unknown }>[];
}): RecoveryShippingEvidence | undefined {
  const selection = input.selection ?? (input.disposition === "SHIPPING_INFORMATION_UNVERIFIED"
    ? { productId: null, variantId: null }
    : undefined);
  if (!selection) return;
  const key = canonicalJson(selection);
  const observed = [...input.observations].reverse().find(
    (entry) => canonicalJson(entry.arguments) === key,
  );
  if (!observed || !isCommerceShippingObservationForSelection({
    selection,
    observation: observed.output,
    provider: input.provider,
  })) return;
  return { selection, observation: CommerceShippingInformationSchema.parse(observed.output) };
}

export function verifyRefreshedRecoveryShipping(
  evidence: RecoveryShippingEvidence,
  refreshed: CommerceShippingInformation,
): ShippingPresentation | undefined {
  if (!isCommerceShippingObservationForSelection({
    selection: evidence.selection,
    observation: refreshed,
    provider: evidence.observation.provider,
  })) return;
  return selectShippingPresentation({ ...evidence, refreshed });
}

export type ShippingPresentation = Readonly<{
  requiresShipping: boolean | null;
  policyUrl: string | null;
  limitation: boolean;
}>;

function safeAvailablePolicyUrl(
  source: CommerceShippingInformation,
): string | null {
  if (source.policy.status !== "AVAILABLE" || !source.policy.url) return null;
  try {
    const url = new URL(source.policy.url);
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search &&
      !url.hash
      ? source.policy.url
      : null;
  } catch {
    return null;
  }
}

export function selectShippingPresentation(input: {
  selection: ShippingSelection;
  observation: CommerceShippingInformation | null;
  refreshed: CommerceShippingInformation | null;
}): ShippingPresentation {
  const source = input.refreshed;
  if (
    !source ||
    source.product.productId !== input.selection.productId ||
    source.product.variantId !== input.selection.variantId ||
    source.provider !== input.observation?.provider
  ) {
    return Object.freeze({
      requiresShipping: null,
      policyUrl: null,
      limitation: true,
    });
  }
  const policyUrl = safeAvailablePolicyUrl(source);
  return Object.freeze({
    requiresShipping:
      source.product.status === "AVAILABLE"
        ? source.product.requiresShipping
        : null,
    policyUrl,
    limitation:
      source.product.status !== "AVAILABLE" ||
      source.product.requiresShipping === null ||
      source.policy.status !== "AVAILABLE" ||
      source.policy.trust === "UNTRUSTED_REFERENCE",
  });
}
