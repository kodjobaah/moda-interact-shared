import assert from "node:assert/strict";
import { test } from "node:test";
import { customerErasureGenerationScope, normalizeCustomerErasureSelectors } from "./index.js";
import {
  type CustomerErasureShopScope,
  withCheckoutRecoveryAdmission,
  withLiveRecoveryGeneration,
} from "./node.js";

const shopify = { shopId: "shop-a", source: "SHOPIFY", shopifyShopId: "101", installationId: null } as const;
const woo = { shopId: "shop-b", source: "WOOCOMMERCE", installationId: "installation-b" } as const;
const grant = {
  id: "08000000-0000-4000-8000-000000000011",
  checkoutToken: "checkout-1",
  cartToken: "cart-1",
} as const;

test("normalizes selectors without losing decimal-string precision", () => {
  assert.deepEqual(normalizeCustomerErasureSelectors("SHOPIFY", {
    platformCustomerId: "gid://shopify/Customer/9007199254740993",
    email: " Test@Example.COM ",
    phone: "+1 613-555-0127",
    orderIds: ["10", 2, "9007199254740993", "2"],
  }), {
    outcome: "NORMALIZED",
    selectors: {
      source: "SHOPIFY", platformCustomerId: "9007199254740993", email: "test@example.com",
      phone: "16135550127", orderIds: ["2", "10", "9007199254740993"],
    },
  });
  assert.deepEqual(normalizeCustomerErasureSelectors("WOOCOMMERCE", {
    email: "guest@example.com", phone: "  ", orderIds: null,
  }), {
    outcome: "NORMALIZED",
    selectors: {
      source: "WOOCOMMERCE", platformCustomerId: null, email: "guest@example.com",
      phone: null, orderIds: [],
    },
  });
  assert.deepEqual(normalizeCustomerErasureSelectors("SHOPIFY", null), {
    outcome: "NEEDS_REVIEW", reason: "NO_SELECTOR",
  });
});

test("requires review for unsafe or inconsistent selectors even when another field is present", () => {
  assert.deepEqual(normalizeCustomerErasureSelectors("SHOPIFY", {
    platformCustomerId: Number.MAX_SAFE_INTEGER + 1, email: "guest@example.com",
  }), { outcome: "NEEDS_REVIEW", reason: "INVALID_SELECTOR", field: "platformCustomerId" });
  assert.deepEqual(normalizeCustomerErasureSelectors("WOOCOMMERCE", {
    platformCustomerId: "gid://shopify/Customer/42",
  }), { outcome: "NEEDS_REVIEW", reason: "INVALID_SELECTOR", field: "platformCustomerId" });
  assert.deepEqual(normalizeCustomerErasureSelectors("WOOCOMMERCE", {
    orderIds: ["18446744073709551616"],
  }), { outcome: "NEEDS_REVIEW", reason: "INVALID_SELECTOR", field: "orderIds" });
  assert.deepEqual(normalizeCustomerErasureSelectors("SHOPIFY", {
    phone: "613-555-0127",
  }), { outcome: "NEEDS_REVIEW", reason: "INVALID_SELECTOR", field: "phone" });
});

test("distinguishes a new generation from one that predates erasure", () => {
  assert.equal(customerErasureGenerationScope(new Date(200), new Date(100)), "MATCH");
  assert.equal(customerErasureGenerationScope(new Date(200), new Date(300)), "NEWER_GENERATION");
  assert.equal(customerErasureGenerationScope(new Date(200), new Date(200)), "NEEDS_REVIEW");
  assert.equal(customerErasureGenerationScope(null, new Date(200)), "NEEDS_REVIEW");
});

function mockTransaction(consume: unknown = [{ consumed: true }]) {
  const calls: Array<{ query: string; values: unknown[] }> = [];
  const tx = {
    async $queryRawUnsafe(query: string, ...values: unknown[]) {
      calls.push({ query, values });
      return query.includes("consume_checkout_recovery_admission") ? consume : [];
    },
  };
  return { tx, calls };
}

test("locks Shopify lifecycle before customer erasure and performs no write while fenced", async () => {
  const { tx, calls } = mockTransaction();
  const result = await withLiveRecoveryGeneration(tx, {
    scope: shopify, expectedGeneration: "legacy-recovery",
    isErasurePending: async (receivedTx, scope) => {
      assert.equal(receivedTx, tx);
      assert.equal(scope, shopify);
      assert.equal(calls.length, 2);
      return true;
    },
    readLiveGeneration: async () => assert.fail("should not read during erasure"),
    apply: async () => assert.fail("should not write during erasure"),
  });
  assert.deepEqual(calls.map(({ values }) => values), [["101"], ["shop-a"]]);
  assert.match(calls[0].query, /shopify-shop-removal:/);
  assert.match(calls[1].query, /'customer-erasure:' \|\| \$1/);
  assert.deepEqual(result, { outcome: "ERASURE_PENDING" });
});

test("rejects an erased generation when the task is gone even if the same checkout has a new generation", async () => {
  const { tx, calls } = mockTransaction();
  const guard = {
    scope: woo,
    isErasurePending: async () => false,
    apply: async () => "current result",
  };
  assert.deepEqual(await withLiveRecoveryGeneration(tx, {
    ...guard, expectedGeneration: "erased", readLiveGeneration: async () => null,
    apply: async () => assert.fail("must not write absent generation"),
  }), { outcome: "GENERATION_MISSING" });
  assert.deepEqual(await withLiveRecoveryGeneration(tx, {
    ...guard, expectedGeneration: "erased", readLiveGeneration: async () => "fresh",
    apply: async () => assert.fail("must not write into fresh generation"),
  }), { outcome: "GENERATION_MISSING" });
  assert.deepEqual(await withLiveRecoveryGeneration(tx, {
    ...guard, expectedGeneration: "fresh", readLiveGeneration: async () => "fresh",
  }), { outcome: "ALLOW", value: "current result" });
  assert.equal(calls.length, 3);
  assert.ok(calls.every(({ values, query }) => values[0] === woo.shopId && !query.includes("shopify-shop-removal")));
});

test("binds the database admission to exact tenant and checkout ownership", async () => {
  for (const [scope, response, outcome] of [
    [woo, [{ consumed: true }], "ALLOW"],
    [{ ...woo, installationId: "other-installation" }, [{ consumed: false }], "GENERATION_MISSING"],
    [shopify, [{ consumed: false }], "GENERATION_MISSING"],
  ] as const) {
    const { tx, calls } = mockTransaction(response);
    const result = await withCheckoutRecoveryAdmission(tx, {
      scope, grant, isErasurePending: async () => false,
      apply: async () => {
        assert.equal(outcome, "ALLOW");
        return "materialized";
      },
    });
    assert.deepEqual(result, outcome === "ALLOW" ? { outcome, value: "materialized" } : { outcome });
    const claim = calls.at(-1);
    assert.match(claim?.query ?? "", /consume_checkout_recovery_admission/);
    assert.deepEqual(claim?.values, [
      grant.id, scope.shopId, scope.source, scope.installationId, grant.checkoutToken, grant.cartToken,
    ]);
  }
});

test("does not consume a grant while fenced and propagates failed materialization", async () => {
  const { tx, calls } = mockTransaction();
  assert.deepEqual(await withCheckoutRecoveryAdmission(tx, {
    scope: woo, grant, isErasurePending: async () => true,
    apply: async () => assert.fail("should not materialize a fenced customer"),
  }), { outcome: "ERASURE_PENDING" });
  assert.equal(calls.length, 1);
  await assert.rejects(withCheckoutRecoveryAdmission(tx, {
    scope: woo, grant, isErasurePending: async () => false,
    apply: async () => { throw new Error("transaction must roll back"); },
  }), /transaction must roll back/);
});

test("rejects malformed installation scope and fails closed on unexpected database response", async () => {
  const { tx, calls } = mockTransaction([]);
  const guard = {
    grant, isErasurePending: async () => false, apply: async () => assert.fail("unexpected write"),
  };
  await assert.rejects(withCheckoutRecoveryAdmission(tx, {
    ...guard, scope: { ...woo, installationId: undefined } as unknown as CustomerErasureShopScope,
  }), /INVALID_CUSTOMER_ERASURE_SCOPE/);
  assert.equal(calls.length, 0);
  await assert.rejects(withCheckoutRecoveryAdmission(tx, { ...guard, scope: woo }),
    /INVALID_CHECKOUT_ADMISSION_RESULT/);
});
