import test from "node:test";
import assert from "node:assert/strict";
import { evaluateInitialOutreach } from "./evaluate.js";
import { details, fixture, product, ports, at } from "./test-fixtures.js";
import {
  CommerceDiscountDetailsSchema,
  type CommerceDiscountDetails,
} from "../schemas.js";
import {
  EligibilitySchema,
  GroupSchema,
  OfferDecisionSchema,
  type InitialOutreachOfferRequestDiagnostic,
} from "./contracts.js";
test("FIXED reads only authorized details, uses live subtotal, rechecks selected details", async () => {
  const i = fixture();
  i.policy = { mode: "FIXED", authorisedDiscountIds: ["offer-1"] };
  const d = details();
  const p = ports(i, (c) =>
    c.name === "commerce_get_product"
      ? { product: product(i) }
      : { details: d },
  );
  const r = await evaluateInitialOutreach(i, p.value);
  assert.equal(r.kind, "ready");
  if (r.kind !== "ready") return;
  assert.deepEqual(
    p.calls.map((c) => c.name),
    [
      "commerce_get_product",
      "commerce_get_discount_details",
      "commerce_get_product",
      "commerce_get_discount_details",
    ],
  );
  assert.equal(p.modelCalls, 0);
  assert.equal(r.offerDecision.kind, "CHECKOUT_DISCOUNT");
  if (r.offerDecision.kind === "CHECKOUT_DISCOUNT") {
    assert.deepEqual(r.offerDecision.group.offerIds, ["offer-1"]);
    assert.deepEqual(r.offerDecision.members[0]!.eligibility.eligibleLineKeys, [
      "line-1",
    ]);
    assert.equal(r.offerDecision.offerSet.offers[0]!.code, "SAVE10");
  }
  assert.ok(OfferDecisionSchema.safeParse(r.offerDecision).success);
});
for (const platform of ["SHOPIFY", "WOOCOMMERCE"] as const) {
  for (const whenMissing of ["PRODUCT_READ", "REVALIDATE"] as const) {
    test(`${platform} keeps an independent product coupon when a different product fails ${whenMissing}`, async () => {
      const i = fixture(platform);
      i.policy = { mode: "FIXED", authorisedDiscountIds: ["offer-1", "basket-offer"] };
      const first = i.checkout.lines[0]!;
      const otherId = platform === "SHOPIFY" ? "gid://shopify/Product/2" : "2";
      i.checkout.lines.push({ ...first, lineKey: "other", productId: otherId });
      const coupon = details();
      coupon.facts.provider = platform;
      coupon.facts.minimumSubtotal = null;
      coupon.facts.targeting.includedProductIds = [first.productId];
      if (platform === "WOOCOMMERCE") coupon.facts.combination.discountClasses = null;
      const basketCoupon = details("basket-offer");
      basketCoupon.facts = {
        ...coupon.facts,
        minimumSubtotal: "1.00",
        discountValue: "30",
        targeting: { ...coupon.facts.targeting, kind: "ALL" },
        combination: { ...coupon.facts.combination, discountClasses: ["ORDER"] },
      };
      let otherReads = 0;
      const p = ports(i, (call) => {
        if (call.name === "commerce_get_product") {
          if (call.arguments.productId === otherId &&
              (++otherReads > 1 || whenMissing === "PRODUCT_READ")) return { product: null };
          return { product: product(i, call.arguments) };
        }
        assert.equal(call.name, "commerce_get_discount_details");
        return { details: call.arguments.offerId === "offer-1" ? coupon : basketCoupon };
      });
      const r = await evaluateInitialOutreach(i, p.value);
      assert.equal(r.kind, "ready");
      if (r.kind !== "ready") return;
      assert.equal(r.basketVerification?.verifiedProductCount, 1);
      assert.equal(r.basketVerification?.failedLines[0]?.lineKey, "other");
      assert.equal(r.offerDecision.kind, "CHECKOUT_DISCOUNT");
      if (r.offerDecision.kind !== "CHECKOUT_DISCOUNT") return;
      assert.deepEqual(r.offerDecision.group.offerIds, ["offer-1"]);
      assert.deepEqual(r.offerDecision.members[0]?.eligibility.eligibleLineKeys, [first.lineKey]);
      assert.ok(p.calls.some((call) => call.name === "commerce_get_discount_details" && call.arguments.offerId === "basket-offer"));
    });
  }
}

for (const platform of ["SHOPIFY", "WOOCOMMERCE"] as const) {
  test(`${platform} stacks eligible coupons for verified products, using their subtotal to prove a minimum`, async () => {
    const i = fixture(platform);
    const first = i.checkout.lines[0]!;
    const id = (n: number) => platform === "SHOPIFY" ? `gid://shopify/Product/${n}` : String(n);
    i.checkout.lines.push(
      { ...first, lineKey: "second", productId: id(2), quantity: 1 },
      { ...first, lineKey: "unverified", productId: id(3) },
    );
    const offers = [
      { id: "first", productId: id(1), minimum: null, value: "10" },
      { id: "second", productId: id(2), minimum: "12.00", value: "9" },
      { id: "minimum-unverified", productId: id(2), minimum: "13.00", value: "40" },
    ];
    i.policy = { mode: "FIXED", authorisedDiscountIds: offers.map((offer) => offer.id) };
    const coupons = new Map(offers.map((entry) => {
      const coupon = details(entry.id);
      coupon.offer.code = entry.id.toUpperCase();
      coupon.facts.provider = platform;
      coupon.facts.targeting.includedProductIds = [entry.productId];
      coupon.facts.minimumSubtotal = entry.minimum;
      coupon.facts.discountValue = entry.value;
      if (platform === "WOOCOMMERCE") {
        coupon.facts.individualUse = false;
        coupon.facts.combination.discountClasses = null;
      }
      return [entry.id, coupon] as const;
    }));
    const p = ports(i, (call) => {
      if (call.name === "commerce_get_product")
        return { product: call.arguments.productId === id(3) ? null : product(i, call.arguments) };
      assert.equal(call.name, "commerce_get_discount_details");
      return { details: coupons.get(call.arguments.offerId) };
    });
    const r = await evaluateInitialOutreach(i, p.value);
    assert.equal(r.kind, "ready");
    if (r.kind !== "ready") return;
    assert.equal(r.offerDecision.kind, "CHECKOUT_DISCOUNT");
    if (r.offerDecision.kind !== "CHECKOUT_DISCOUNT") return;
    assert.deepEqual(r.offerDecision.group.offerIds, ["first", "second"]);
    assert.deepEqual(r.offerDecision.members.map((member) => member.eligibility.eligibleLineKeys), [
      [first.lineKey], ["second"],
    ]);
  });
}

test("FIXED no eligible offer succeeds, changed selected offer refuses", async () => {
  const i = fixture();
  i.policy = { mode: "FIXED", authorisedDiscountIds: ["offer-1"] };
  let d = details();
  d.facts.minimumSubtotal = "25";
  let p = ports(i, (c) =>
    c.name === "commerce_get_product"
      ? { product: product(i) }
      : { details: d },
  );
  let r = await evaluateInitialOutreach(i, p.value);
  assert.equal(r.kind === "ready" && r.offerDecision.kind, "NO_VERIFIED_OFFER");
  assert.equal(p.calls.length, 3);
  d = details();
  let reads = 0;
  p = ports(i, (c) => {
    if (c.name === "commerce_get_product") return { product: product(i) };
    reads++;
    return {
      details:
        reads === 1 ? d : { ...d, offer: { ...d.offer, code: "CHANGED" } },
    };
  });
  r = await evaluateInitialOutreach(i, p.value);
  assert.equal(r.kind === "refused" && r.reasonCode, "CURRENT_FACTS_CHANGED");
});

for (const platform of ["SHOPIFY", "WOOCOMMERCE"] as const) {
  for (const ids of [
    ["missing", "offer-1"],
    ["offer-1", "missing"],
  ]) {
    test(`${platform} retains a verified coupon despite an unavailable candidate in order ${ids.join(", ")}`, async () => {
      const i = fixture(platform);
      i.policy = { mode: "FIXED", authorisedDiscountIds: ids };
      const d = details();
      d.facts.provider = platform;
      if (d.facts.targeting.kind === "PRODUCTS") {
        d.facts.targeting.includedProductIds = [i.checkout.lines[0]!.productId];
      }
      if (platform === "WOOCOMMERCE") d.facts.individualUse = false;
      const p = ports(i, (call) => {
        if (call.name === "commerce_get_product")
          return { product: product(i) };
        assert.equal(call.name, "commerce_get_discount_details");
        return call.arguments.offerId === "missing"
          ? { outcome: "UNAVAILABLE", reasonCode: "TEMPORARY_UNAVAILABLE" }
          : { details: d };
      });
      const result = await evaluateInitialOutreach(i, p.value);
      assert.equal(result.kind, "ready");
      if (result.kind !== "ready") return;
      assert.equal(result.offerDecision.kind, "CHECKOUT_DISCOUNT");
      assert.equal(result.offerDecision.discoveryIncomplete, true);
      if (result.offerDecision.kind !== "CHECKOUT_DISCOUNT") return;
      assert.deepEqual(result.offerDecision.group.offerIds, ["offer-1"]);
      assert.ok(
        result.toolActivity.some(
          (call) =>
            call.toolName === "commerce_get_discount_details" &&
            call.status === "ERROR",
        ),
      );
    });
  }
}
for (const withCallIds of [false, true])
  test(`AI bounded identifier graph lists then details then submit (call IDs: ${withCallIds})`, async () => {
    const i = fixture();
    i.policy.mode = "AI_BEST_APPLICABLE";
    const d = details(),
      p = ports(i, (c) =>
        c.name === "commerce_get_product"
          ? { product: product(i) }
          : c.name === "commerce_get_discount_options"
            ? { mode: i.policy.mode, offers: [d.offer], truncated: false }
            : { details: d },
      );
    d.facts.observedAt = "2026-11-08T01:32:04.424Z";
    let n = 0;
    p.value.modelInvoker = {
      async invoke(request, signal) {
        assert.equal(signal, p.calls[0]?.signal);
        assert.ok(
          !JSON.stringify(request.tools).includes(
            "ALTERNATIVE_PRODUCT_PROMOTION",
          ),
        );
        assert.ok(!request.tools.some((t) => t.name.includes("search")));
        n++;
        assert.deepEqual(
          request.messages.map((message) => (message as { tool: string }).tool),
          [
            "commerce_get_discount_options",
            "commerce_get_discount_details",
          ].slice(0, n - 1),
        );
        const calls =
          n === 1
            ? [{ name: "commerce_get_discount_options", arguments: {} }]
            : n === 2
              ? [
                  {
                    name: "commerce_get_discount_details",
                    arguments: { offerId: "offer-1" },
                  },
                ]
              : [
                  {
                    name: "submitInitialOutreachOffer",
                    arguments: {
                      kind: "CHECKOUT_DISCOUNT",
                      offerIds: ["offer-1"],
                    },
                  },
                ];
        return {
          outputTokens: 10,
          calls: calls.map((call) =>
            withCallIds ? { ...call, id: `call_${n}` } : call,
          ),
        };
      },
    };
    const r = await evaluateInitialOutreach(i, p.value);
    assert.equal(r.kind, "ready");
    if (r.kind !== "ready") return;
    assert.equal(r.offerDecision.kind, "CHECKOUT_DISCOUNT");
    assert.equal(n, 3);
    assert.deepEqual(
      r.toolActivity.map((a) => a.toolName),
      [
        "commerce_get_product",
        "model.invoke",
        "commerce_get_discount_options",
        "model.invoke",
        "commerce_get_discount_details",
        "model.invoke",
        "commerce_get_product",
        "commerce_get_discount_details",
      ],
    );
  });
for (const remoteCalls of [16, 7]) {
  test(`WooCommerce offer discovery handles five detail calls with a budget of ${remoteCalls}`, async () => {
    const input = fixture("WOOCOMMERCE");
    input.policy.mode = "AI_BEST_APPLICABLE";
    input.limits.remoteCalls = remoteCalls;
    const offerIds = ["offer-1", "offer-2", "offer-3", "offer-4", "offer-5"];
    const selectedId = "offer-5";
    const discounts = new Map(offerIds.map((id) => {
      const discount = details(id);
      discount.offer.code = id.toUpperCase();
      discount.facts.provider = input.platform;
      discount.facts.targeting.includedProductIds = [input.checkout.lines[0]!.productId];
      discount.facts.individualUse = false;
      discount.facts.combination.discountClasses = null;
      return [id, discount] as const;
    }));
    const p = ports(input, (call) => {
      if (call.name === "commerce_get_product")
        return { product: product(input) };
      if (call.name === "commerce_get_discount_options")
        return {
          mode: input.policy.mode,
          offers: [...discounts.values()].map(({ offer }) => offer),
          cursor: null,
          truncated: false,
        };
      return { details: discounts.get(call.arguments.offerId) };
    });
    let step = 0;
    p.value.modelInvoker = {
      async invoke(request) {
        step++;
        if (step === 1)
          return {
            outputTokens: 10,
            calls: [{ name: "commerce_get_discount_options", arguments: {} }],
          };
        if (step === 2)
          return {
            outputTokens: 10,
            calls: offerIds.map((offerId) => ({
              name: "commerce_get_discount_details",
              arguments: { offerId },
            })),
          };
        assert.equal(request.messages.length, 1 + offerIds.length);
        return {
          outputTokens: 10,
          calls: [{
            name: "submitInitialOutreachOffer",
            arguments: { kind: "CHECKOUT_DISCOUNT", offerIds: [selectedId] },
          }],
        };
      },
    };
    const result = await evaluateInitialOutreach(input, p.value);
    const detailReads = p.calls.flatMap((call) =>
      call.name === "commerce_get_discount_details" ? [call.arguments.offerId] : [],
    );
    if (remoteCalls === 7) {
      assert.equal(result.kind, "refused");
      assert.equal(result.reasonCode, "BUDGET_EXHAUSTED");
      assert.equal(result.toolActivity.length, remoteCalls);
      assert.deepEqual(detailReads, offerIds.slice(0, 3));
      return;
    }
    assert.equal(result.kind, "ready");
    assert.equal(result.offerDecision.kind, "CHECKOUT_DISCOUNT");
    assert.deepEqual(result.offerDecision.group.offerIds, [selectedId]);
    assert.deepEqual(detailReads, [...offerIds, selectedId]);
  });
}

test("AI can choose a verified coupon after receiving both candidate outcomes", async () => {
  const i = fixture();
  i.policy.mode = "AI_BEST_APPLICABLE";
  const valid = details();
  const unavailable = details("missing");
  const p = ports(i, (call) => {
    if (call.name === "commerce_get_product") return { product: product(i) };
    if (call.name === "commerce_get_discount_options") {
      return {
        mode: i.policy.mode,
        offers: [unavailable.offer, valid.offer],
        truncated: false,
      };
    }
    return call.arguments.offerId === unavailable.offer.offerId
      ? { outcome: "UNAVAILABLE", reasonCode: "TEMPORARY_UNAVAILABLE" }
      : { details: valid };
  });
  let steps = 0;
  p.value.modelInvoker = {
    async invoke(request) {
      if (++steps === 1) {
        return {
          outputTokens: 10,
          calls: [{ name: "commerce_get_discount_options", arguments: {} }],
        };
      }
      if (steps === 2) {
        return {
          outputTokens: 10,
          calls: [unavailable, valid].map(({ offer }) => ({
            name: "commerce_get_discount_details",
            arguments: { offerId: offer.offerId },
          })),
        };
      }
      assert.deepEqual(
        request.messages
          .slice(-2)
          .map(
            (message) =>
              (message as { result: { status: string } }).result.status,
          ),
        ["ERROR", "OK"],
      );
      return {
        outputTokens: 10,
        calls: [
          {
            name: "submitInitialOutreachOffer",
            arguments: {
              kind: "CHECKOUT_DISCOUNT",
              offerIds: [valid.offer.offerId],
            },
          },
        ],
      };
    },
  };
  const result = await evaluateInitialOutreach(i, p.value);
  assert.equal(result.kind, "ready");
  if (result.kind !== "ready") return;
  assert.equal(result.offerDecision.kind, "CHECKOUT_DISCOUNT");
  assert.equal(result.offerDecision.discoveryIncomplete, true);
});
test("Shared applies first-page defaults and logs the invalid requested arguments", async () => {
  const i = fixture("WOOCOMMERCE");
  i.policy.mode = "AI_BEST_APPLICABLE";
  const p = ports(i, (call) =>
    call.name === "commerce_get_product"
      ? { product: product(i) }
      : { mode: i.policy.mode, offers: [], cursor: null, truncated: false },
  );
  const diagnostics: unknown[] = [];
  p.value.log = (event) => {
    if (event.offerRequest) diagnostics.push(event);
  };
  p.value.modelInvoker = {
    async invoke() {
      return {
        outputTokens: 10,
        calls: [{
          name: "commerce_get_discount_options",
          arguments: { limit: 100, cursor: "unexpected-cursor" },
        }],
      };
    },
  };

  const result = await evaluateInitialOutreach(i, p.value);
  assert.equal(result.kind, "ready");
  assert.deepEqual(p.calls[1]?.arguments, { limit: 20, cursor: null });
  assert.deepEqual(diagnostics, [{
    stage: "OFFER_SELECT",
    runId: i.runId,
    shopId: i.shopId,
    reasonCode: "INVALID_RESULT",
    lineKey: null,
    toolName: "commerce_get_discount_options",
    durationMs: 0,
    offerRequest: {
      action: "USE_FIRST_PAGE_DEFAULTS",
      modelStep: 1,
      reason: "INVALID_ARGUMENTS",
      requestedArguments: { fields: ["limit", "cursor"], limit: 100, cursor: "NON_EMPTY_STRING" },
      effectiveArguments: { limit: 20, cursor: null },
      issues: [{ field: "limit", code: "too_big" }],
    },
  }]);
});
test("AI normalizes the first page and falls back if a later cursor is invalid", async () => {
  for (const secondCursor of ["next-page", ""]) {
    const i = fixture();
    i.policy.mode = "AI_BEST_APPLICABLE";
    const observedCursors: (string | null)[] = [];
    const p = ports(i, (call) => {
      if (call.name === "commerce_get_product") return { product: product(i) };
      assert.equal(call.name, "commerce_get_discount_options");
      observedCursors.push(call.arguments.cursor);
      return {
        mode: i.policy.mode,
        offers: [],
        cursor: call.arguments.cursor === null ? "next-page" : null,
        truncated: false,
      };
    });
    const offerRequests: InitialOutreachOfferRequestDiagnostic[] = [];
    p.value.log = ({ offerRequest }) => {
      if (offerRequest) offerRequests.push(offerRequest);
    };
    let step = 0;
    p.value.modelInvoker = {
      async invoke() {
        step++;
        return {
          outputTokens: 10,
          calls: [
            step <= 2
              ? {
                  name: "commerce_get_discount_options",
                  arguments: {
                    limit: step === 1 ? 20 : 10,
                    cursor: step === 1 ? "" : secondCursor,
                  },
                }
              : {
                  name: "submitInitialOutreachOffer",
                  arguments: { kind: "NO_VERIFIED_OFFER" },
                },
          ],
        };
      },
    };
    const result = await evaluateInitialOutreach(i, p.value);
    if (secondCursor) {
      assert.equal(
        result.kind === "ready" && result.offerDecision.kind,
        "NO_VERIFIED_OFFER",
      );
      assert.deepEqual(observedCursors, [null, secondCursor]);
    } else {
      assert.equal(result.kind, "ready");
      assert.deepEqual(result.offerDecision, {
        kind: "NO_VERIFIED_OFFER",
        reasonCode: "INVALID_OFFER_REQUEST",
        discoveryIncomplete: true,
      });
      assert.deepEqual(observedCursors, [null]);
      assert.deepEqual(offerRequests.at(-1)?.omittedVerifiedOfferIds, []);
    }
  }
});
test("AI sends no offer when the active catalogue is empty without asking the model again", async () => {
  const i = fixture();
  i.policy.mode = "AI_BEST_APPLICABLE";
  i.limits.modelSteps = 1;
  const p = ports(i, (call) =>
    call.name === "commerce_get_product"
      ? { product: product(i) }
      : { mode: i.policy.mode, offers: [], cursor: null, truncated: false },
  );
  p.value.modelInvoker = {
    async invoke() {
      return {
        outputTokens: 10,
        calls: [{ name: "commerce_get_discount_options", arguments: {} }],
      };
    },
  };

  const result = await evaluateInitialOutreach(i, p.value);
  assert.equal(result.kind, "ready");
  assert.deepEqual(result.offerDecision, {
    kind: "NO_VERIFIED_OFFER",
    reasonCode: "NO_APPLICABLE_OFFER",
    discoveryIncomplete: false,
  });
  assert.deepEqual(
    p.calls.map((call) => call.name),
    [
      "commerce_get_product",
      "commerce_get_discount_options",
      "commerce_get_product",
    ],
  );
});
test("an invalid offer request cannot prepare a reminder for a changed basket", async () => {
  const i = fixture();
  i.policy.mode = "AI_BEST_APPLICABLE";
  const p = ports(i, (_call, index) => ({
    product: { ...product(i), ...(index > 1 ? { unitPrice: "99.00" } : {}) },
  }));
  p.value.modelInvoker = {
    async invoke() {
      return {
        outputTokens: 10,
        calls: [{
          name: "submitInitialOutreachOffer",
          arguments: { kind: "CHECKOUT_DISCOUNT", offerIds: ["unverified"] },
        }],
      };
    },
  };

  const result = await evaluateInitialOutreach(i, p.value);
  assert.equal(result.kind, "refused");
  assert.equal(result.stage, "REVALIDATE");
  assert.equal(result.reasonCode, "CURRENT_FACTS_CHANGED");
});
for (const invalidFields of [
  { id: "" },
  { id: "call\ninvalid" },
  { id: 123 },
  { id: "x".repeat(257) },
  { id: "call_valid", extra: true },
])
  test(`AI rejects invalid tool-call metadata: ${JSON.stringify(invalidFields)}`, async () => {
    const i = fixture();
    i.policy.mode = "AI_BEST_APPLICABLE";
    const p = ports(i);
    p.value.modelInvoker = {
      async invoke() {
        return {
          outputTokens: 1,
          calls: [
            {
              name: "commerce_get_discount_options",
              arguments: {},
              ...invalidFields,
            },
          ],
        } as unknown as import("../runner/types.js").ModelStep;
      },
    };
    const r = await evaluateInitialOutreach(i, p.value);
    assert.equal(r.kind === "refused" && r.reasonCode, "INVALID_RESULT");
    assert.deepEqual(
      p.calls.map((call) => call.name),
      ["commerce_get_product"],
    );
  });
for (const name of [
  "alternative",
  "search",
  "malformed choice",
  "unobserved choice",
  "model steps",
  "output tokens",
])
  test(`AI handles ${name} within the checkout policy`, async () => {
    const i = fixture();
    i.policy.mode = "AI_BEST_APPLICABLE";
    const p = ports(i, (c) =>
      c.name === "commerce_get_product"
        ? { product: product(i) }
        : { mode: i.policy.mode, offers: [details().offer], truncated: false },
    );
    let n = 0;
    p.value.modelInvoker = {
      async invoke() {
        n++;
        if (name === "alternative")
          return {
            outputTokens: 1,
            calls: [
              {
                name: "submitInitialOutreachOffer",
                arguments: { kind: "ALTERNATIVE_PRODUCT_PROMOTION" },
              },
            ],
          };
        if (name === "search")
          return {
            outputTokens: 1,
            calls: [{ name: "commerce_search_products", arguments: {} }],
          };
        if (name === "output tokens")
          return {
            outputTokens: 1000,
            calls: [{ name: "commerce_get_discount_options", arguments: {} }],
          };
        if (n === 1)
          return {
            outputTokens: 1,
            calls: [{ name: "commerce_get_discount_options", arguments: {} }],
          };
        return {
          outputTokens: 1,
          calls: [
            {
              name: "submitInitialOutreachOffer",
              arguments:
                name === "malformed choice"
                  ? { kind: "CHECKOUT_DISCOUNT", offerIds: "bad" }
                  : { kind: "CHECKOUT_DISCOUNT", offerIds: ["unobserved"] },
            },
          ],
        };
      },
    };
    if (name === "model steps") i.limits.modelSteps = 1;
    const r = await evaluateInitialOutreach(i, p.value);
    if (name === "malformed choice" || name === "unobserved choice") {
      assert.equal(r.kind, "ready");
      assert.deepEqual(r.offerDecision, {
        kind: "NO_VERIFIED_OFFER",
        reasonCode: "INVALID_OFFER_REQUEST",
        discoveryIncomplete: true,
      });
      assert.deepEqual(p.calls.map(({ name }) => name), [
        "commerce_get_product",
        "commerce_get_discount_options",
        "commerce_get_product",
      ]);
      return;
    }
    assert.equal(
      r.kind === "refused" && r.reasonCode,
      ["alternative", "search"].includes(name)
        ? "OUTSIDE_CHECKOUT"
        : "BUDGET_EXHAUSTED",
    );
  });
for (const scenario of [
  "empty detail arguments",
  "no verified offer",
  "quantity too low",
]) {
  test(`AI handles an active offer with unknown support and ${scenario}`, async () => {
    const i = fixture();
    i.policy.mode = "AI_BEST_APPLICABLE";
    const d = details();
    d.offer.support = "UNKNOWN";
    d.facts.completeness = "PARTIAL";
    d.facts.minimumQuantity = scenario === "quantity too low" ? 3 : null;
    const p = ports(i, (call) =>
      call.name === "commerce_get_product"
        ? { product: product(i) }
        : call.name === "commerce_get_discount_options"
          ? {
              mode: i.policy.mode,
              offers: [d.offer],
              cursor: null,
              truncated: false,
            }
          : { details: d },
    );
    let listed = false;
    p.value.modelInvoker = {
      async invoke() {
        const call = !listed
          ? { name: "commerce_get_discount_options", arguments: {} }
          : scenario === "no verified offer"
            ? {
                name: "submitInitialOutreachOffer",
                arguments: { kind: "NO_VERIFIED_OFFER" },
              }
            : { name: "commerce_get_discount_details", arguments: {} };
        listed = true;
        return { outputTokens: 10, calls: [call] };
      },
    };
    const result = await evaluateInitialOutreach(i, p.value);
    assert.equal(result.kind, "ready");
    if (scenario === "quantity too low") {
      assert.equal(result.offerDecision.kind, "NO_VERIFIED_OFFER");
    } else {
      assert.equal(result.offerDecision.kind, "CHECKOUT_DISCOUNT");
      assert.deepEqual(result.offerDecision.group.offerIds, [d.offer.offerId]);
      assert.equal(result.offerDecision.group.verdict, "UNVERIFIABLE");
      assert.equal(
        result.offerDecision.members[0]?.eligibility.verdict,
        "UNVERIFIABLE",
      );
      assert.ok(
        result.offerDecision.members[0]?.eligibility.reasonCodes.includes(
          "CHECKOUT_VALIDATION_REQUIRED",
        ),
      );
    }
  });
}
test("nested price/eligibility/combination payloads strictly rejected", () => {
  const d = details();
  assert.ok(CommerceDiscountDetailsSchema.safeParse(d).success);
  assert.equal(
    CommerceDiscountDetailsSchema.safeParse({
      ...d,
      facts: {
        ...d.facts,
        combination: { ...d.facts.combination, combinesWith: "anything" },
      },
    }).success,
    false,
  );
  assert.equal(
    EligibilitySchema.safeParse({
      offerId: "1",
      verdict: "SUPPORTED",
      eligibleLineKeys: ["1"],
      reasonCodes: [],
      extra: true,
    }).success,
    false,
  );
  assert.equal(
    GroupSchema.safeParse({
      verdict: "SUPPORTED",
      offerIds: ["1"],
      reasonCodes: [{}],
    }).success,
    false,
  );
});
test("mixed selected offers all retain eligibility and final detail revalidation", async () => {
  const i = fixture();
  i.policy = {
    mode: "FIXED",
    authorisedDiscountIds: ["code-1", "automatic-1", "code-2"],
  };
  const byId = new Map(
    i.policy.authorisedDiscountIds.map((id) => {
      const d = details(id);
      d.offer.method = id.startsWith("automatic") ? "AUTOMATIC" : "CODE";
      d.offer.code = d.offer.method === "CODE" ? "SAVE-" + id : null;
      d.facts.combination.discountClasses = ["ORDER"];
      return [id, d] as const;
    }),
  );
  const p = ports(i, (call) => {
    if (call.name === "commerce_get_product") return { product: product(i) };
    if (call.name === "commerce_get_discount_details")
      return { details: byId.get(call.arguments.offerId) };
    throw new Error("FIXED must not list options");
  });
  const r = await evaluateInitialOutreach(i, p.value);
  assert.equal(r.kind, "ready");
  if (r.kind === "ready" && r.offerDecision.kind === "CHECKOUT_DISCOUNT") {
    assert.equal(r.offerDecision.members.length, 3);
    assert.ok(
      r.offerDecision.members.every(
        (member) => member.eligibility.verdict === "SUPPORTED",
      ),
    );
  } else assert.fail("expected all compatible selected offers");
  for (const id of i.policy.authorisedDiscountIds) {
    assert.equal(
      p.calls.filter(
        (call) =>
          call.name === "commerce_get_discount_details" &&
          call.arguments.offerId === id,
      ).length,
      2,
    );
  }
  assert.equal(p.calls.length, 8);
  assert.equal(p.modelCalls, 0);
});
