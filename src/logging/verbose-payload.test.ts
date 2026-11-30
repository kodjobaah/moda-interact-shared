import assert from "node:assert/strict";
import test from "node:test";
import { createLogger } from "./logger.js";
import { logVerbosePayload } from "./verbose-payload.js";
import type { LogRecord } from "./types.js";

test("verbose payload retains business values and masks known sensitive fields", () => {
  const records: LogRecord[] = [];
  const logger = createLogger({
    serviceName: "test",
    environment: "test",
    sink: (record) => records.push(record),
  });
  logVerbosePayload(
    logger,
    "test.payload",
    { requestId: "req-1" },
    {
      discounts: [{ discountId: "discount-1", percentage: 15 }],
      accessToken: "private-access-value",
      customer: { name: "private-customer" },
      text: "Bearer private-bearer customer@example.com",
      checkoutUrl: "https://shop.example/checkout?key=private-key",
      nested: { a: { b: { c: { d: { e: { value: 42 } } } } } },
    },
  );
  const json = records.map((record) => record.data?.payloadJson).join("");
  const payload = JSON.parse(json);
  assert.equal(payload.discounts[0].percentage, 15);
  assert.equal(payload.nested.a.b.c.d.e.value, 42);
  assert.doesNotMatch(
    json,
    /private-access-value|private-customer|private-bearer|customer@example.com|private-key/,
  );
});

test("large payloads are chunked and diagnostic failure is isolated", () => {
  const records: LogRecord[] = [];
  const logger = createLogger({
    serviceName: "test",
    environment: "test",
    sink: (record) => records.push(record),
  });
  logVerbosePayload(logger, "test.payload", {}, { value: "x".repeat(70_000) });
  assert.equal(records.length, 32);
  assert.ok(records.every((record) => record.data?.payloadTruncated === true));
  assert.doesNotThrow(() =>
    logVerbosePayload(
      {
        info: () => {
          throw new Error("sink");
        },
      },
      "test",
      {},
      {},
    ),
  );
});
