import type { z } from "zod";
import type { InitialOutreachOfferRequestDiagnostic } from "./contracts.js";

const publicFields = [
  "limit",
  "kind",
  "offerId",
  "code",
  "providerDiscountId",
] as const;

function publicValue(value: unknown): string | number | boolean | null {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number")
    return Number.isFinite(value) ? value : String(value);
  if (
    typeof value === "string" &&
    (/^[A-Za-z0-9._:+-]{0,128}$/.test(value) ||
      /^gid:\/\/shopify\/[A-Za-z]+\/\d{1,20}$/.test(value))
  )
    return value;
  return typeof value;
}

function fieldName(value: string): string {
  return /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : "[other]";
}

export function describeOfferRequest(
  args: unknown,
  modelStep: number,
  reason: string,
  effectiveArguments?: InitialOutreachOfferRequestDiagnostic["effectiveArguments"],
  error?: z.ZodError,
): InitialOutreachOfferRequestDiagnostic {
  const fields: Record<string, unknown> = {};
  if (args && typeof args === "object" && !Array.isArray(args)) {
    const input = args as Record<string, unknown>;
    fields.fields = Object.keys(input).slice(0, 16).map(fieldName);
    for (const field of publicFields) {
      if (Object.hasOwn(input, field)) fields[field] = publicValue(input[field]);
    }
    if (Object.hasOwn(input, "cursor")) {
      const { cursor } = input;
      // Pagination cursors are opaque provider state. Its type and presence
      // distinguish a bad first-page cursor without copying the token.
      fields.cursor = typeof cursor === "string" && cursor
        ? "NON_EMPTY_STRING"
        : publicValue(cursor);
    }
    if (Object.hasOwn(input, "offerIds"))
      fields.offerIds = Array.isArray(input.offerIds)
        ? input.offerIds.slice(0, 8).map(publicValue)
        : publicValue(input.offerIds);
  } else {
    fields.argumentType =
      args === null ? "null" : Array.isArray(args) ? "array" : typeof args;
  }
  return {
    action: effectiveArguments ? "USE_FIRST_PAGE_DEFAULTS" : "PREPARE_NO_OFFER",
    modelStep,
    reason,
    requestedArguments: fields,
    ...(effectiveArguments ? { effectiveArguments } : {}),
    ...(error
      ? {
          issues: error.issues.slice(0, 8).map((issue) => ({
            field:
              issue.path.map((part) => fieldName(String(part))).join(".") ||
              "arguments",
            code: issue.code,
          })),
        }
      : {}),
  };
}

export class InvalidInitialOutreachOfferRequest extends Error {
  constructor(
    readonly toolName: string,
    readonly diagnostic: InitialOutreachOfferRequestDiagnostic,
  ) {
    super(diagnostic.reason);
  }
}
