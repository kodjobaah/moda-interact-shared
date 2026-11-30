import { isSensitiveLogKey } from "./redaction.js";
import type { LogFields, StructuredLogger } from "./types.js";

const MAX_CHARS = 64_000;
const CHUNK_CHARS = 2_000;

function scrub(value: string): string {
  return value
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;]+/gi, "[REDACTED]")
    .replace(
      /\b(?:shpat|shpss|shppa|shpca|ck|cs|sk)_[A-Za-z0-9_-]+\b/g,
      "[REDACTED]",
    )
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, "[REDACTED_URL]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED_EMAIL]")
    .replace(/\+\d[\d ().-]{7,}\d/g, "[REDACTED_PHONE]")
    .replace(
      /gid:\/\/shopify\/Customer\/[^\s"',;]+/gi,
      "[REDACTED_CUSTOMER_ID]",
    )
    .replace(
      /\b(?:access[_ -]?token|api[_ -]?key|password|secret|authorization|credential)["']?\s*[:=]\s*[^\s,;]+/gi,
      "[REDACTED]",
    );
}

/** Opt-in diagnostic payloads only. Keep the ordinary logger's redaction unchanged. */
export function logVerbosePayload(
  logger: Pick<StructuredLogger, "info">,
  event: string,
  correlation: LogFields,
  payload: unknown,
): void {
  try {
    const ancestors: object[] = [];
    const encoded =
      JSON.stringify(payload, function (this: unknown, key, value: unknown) {
        if (
          isSensitiveLogKey(key) ||
          /^(?:customer|customerId|customerName|customerDetails|customerData|recipient|recipientId|recipientName|billingAddress|shippingAddress|checkoutUrl|credentials?|session|cookie|headers?|key|token|checkoutToken|cartToken)$/i.test(
            key,
          )
        )
          return "[REDACTED]";
        if (typeof value === "string") return scrub(value);
        if (typeof value === "bigint") return value.toString();
        if (value && typeof value === "object") {
          while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop();
          if (ancestors.includes(value)) return "[Circular]";
          ancestors.push(value);
        }
        return value;
      }) ?? "null";
    const bounded = encoded.slice(0, MAX_CHARS);
    const chunkCount = Math.max(1, Math.ceil(bounded.length / CHUNK_CHARS));
    for (let index = 0; index < chunkCount; index++) {
      logger.info(event, {
        ...correlation,
        chunkIndex: index + 1,
        chunkCount,
        payloadTruncated: encoded.length > bounded.length,
        payloadJson: bounded.slice(
          index * CHUNK_CHARS,
          (index + 1) * CHUNK_CHARS,
        ),
      });
    }
  } catch {
    // Diagnostic serialization or sink failure must not change execution.
  }
}
