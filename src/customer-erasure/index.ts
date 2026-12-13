import { normalizeRecipientPhone } from "../identity/recipient-phone.js";
import { toShopifyCustomerNumericId } from "../identity/shopify-customer.js";

export type CustomerErasureSource = "SHOPIFY" | "WOOCOMMERCE";

export type CustomerErasureSelectors = Readonly<{
  source: CustomerErasureSource;
  platformCustomerId: string | null;
  email: string | null;
  phone: string | null;
  orderIds: readonly string[];
}>;

type RawSelectors = Readonly<{
  platformCustomerId?: unknown;
  email?: unknown;
  phone?: unknown;
  orderIds?: unknown;
}>;

type SelectorField = keyof RawSelectors;
export type CustomerErasureSelectorResult =
  | Readonly<{ outcome: "NORMALIZED"; selectors: CustomerErasureSelectors }>
  | Readonly<{
      outcome: "NEEDS_REVIEW";
      reason: "INVALID_SELECTOR" | "NO_SELECTOR";
      field?: SelectorField;
    }>;

function decimalId(input: unknown): string | undefined {
  const value = typeof input === "number" && Number.isSafeInteger(input)
    ? String(input)
    : input;
  return typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value) &&
    BigInt(value) <= 18_446_744_073_709_551_615n
    ? value
    : undefined;
}

function customerId(source: CustomerErasureSource, input: unknown): string | undefined {
  if (source === "WOOCOMMERCE") return decimalId(input);
  try {
    return toShopifyCustomerNumericId(input);
  } catch {
    return undefined;
  }
}

function emailAddress(input: unknown): string | undefined {
  if (typeof input !== "string" || input.length > 320) return undefined;
  const email = input.trim().toLowerCase();
  return /^[^\s\x00-\x1f\x7f@]+@[^\s\x00-\x1f\x7f@]+$/.test(email) ? email : undefined;
}

function canonicalPhone(input: unknown, verifiedCountryCode?: string): string | undefined {
  const result = normalizeRecipientPhone(input, { verifiedCountryCode });
  return result.ok ? result.e164.slice(1) : undefined;
}

function orderIds(input: unknown): string[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const ids: string[] = [];
  for (const item of input) {
    const id = decimalId(item);
    if (!id) return undefined;
    ids.push(id);
  }
  return [...new Set(ids)].sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
}

function invalid(field: SelectorField): CustomerErasureSelectorResult {
  return { outcome: "NEEDS_REVIEW", reason: "INVALID_SELECTOR", field };
}

function absent(value: unknown): boolean {
  return value == null || (typeof value === "string" && value.trim() === "");
}

/** Normalize an authenticated adapter's mapped fields. This does not resolve a customer or authorize deletion. */
export function normalizeCustomerErasureSelectors(
  source: CustomerErasureSource,
  raw: RawSelectors | null | undefined,
  context: Readonly<{ verifiedCountryCode?: string }> = {},
): CustomerErasureSelectorResult {
  const id = absent(raw?.platformCustomerId) ? null : customerId(source, raw?.platformCustomerId);
  if (id === undefined) return invalid("platformCustomerId");
  const email = absent(raw?.email) ? null : emailAddress(raw?.email);
  if (email === undefined) return invalid("email");
  const phone = absent(raw?.phone) ? null : canonicalPhone(raw?.phone, context.verifiedCountryCode);
  if (phone === undefined) return invalid("phone");
  const orders = raw?.orderIds == null ? [] : orderIds(raw.orderIds);
  if (orders === undefined) return invalid("orderIds");
  if (!id && !email && !phone && orders.length === 0) {
    return { outcome: "NEEDS_REVIEW", reason: "NO_SELECTOR" };
  }
  return {
    outcome: "NORMALIZED",
    selectors: { source, platformCustomerId: id, email, phone, orderIds: orders },
  };
}

export type CustomerErasureGenerationScope = "MATCH" | "NEWER_GENERATION" | "NEEDS_REVIEW";

/**
 * Compare against the authoritative cutoff for the original accepted erasure.
 * A retry must not substitute its current time for that cutoff.
 */
export function customerErasureGenerationScope(
  erasureCutoff: Date | null,
  generationCreatedAt: Date | null,
): CustomerErasureGenerationScope {
  const cutoff = erasureCutoff?.getTime();
  const created = generationCreatedAt?.getTime();
  if (
    cutoff === undefined || created === undefined ||
    !Number.isFinite(cutoff) || !Number.isFinite(created) || cutoff === created
  ) {
    return "NEEDS_REVIEW";
  }
  return created < cutoff ? "MATCH" : "NEWER_GENERATION";
}
