import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ensureShopifyLifetimeRecoveryCredits,
  ShopifyLifetimeRecoveryCreditGrantError,
  type ShopifyLifetimeRecoveryCreditGrantInput,
  type ShopifyLifetimeRecoveryCreditGrantTransaction,
} from "./node.js";

const fresh = {
  shopId: "shop",
  shopifyShopId: "9007199254740993",
  installationGeneration: 1,
  configuredAllowance: 2,
} satisfies ShopifyLifetimeRecoveryCreditGrantInput;

type Transaction = ShopifyLifetimeRecoveryCreditGrantTransaction;
type Removal = NonNullable<
  Awaited<ReturnType<Transaction["shopRemoval"]["findUnique"]>>
>;
type Counter = NonNullable<
  Awaited<ReturnType<Transaction["shopEntitlementCounter"]["findUnique"]>>
>;
type Subscription = NonNullable<
  Awaited<ReturnType<Transaction["subscription"]["findUnique"]>>
>;
type GrantEvent = Parameters<
  Transaction["shopRemovalEvent"]["create"]
>[0]["data"];

function fixture(initialBalance: number | null = null) {
  const removal: Removal = {
    id: "removal",
    activeShopId: fresh.shopId,
    installationGeneration: 1,
    status: "INSTALLED",
    remainingLifetimeCredits: initialBalance,
    lastRemovalCompletedAt: null,
  };
  const state = {
    shop: {
      platform: "SHOPIFY",
      shopifyShopId: `gid://shopify/Shop/${fresh.shopifyShopId}`,
    },
    removal,
    completedRemovalGeneration: null as number | null,
    previousGrantGeneration: null as number | null,
    subscription: null as Subscription | null,
    historicalUsage: 0,
    counter: null as (Counter & { reservedQuantity: number }) | null,
    events: [] as GrantEvent[],
    operations: [] as string[],
  };
  const transaction: Transaction = {
    async $queryRawUnsafe(query, ...parameters) {
      assert.equal(
        query,
        "SELECT pg_advisory_xact_lock(hashtextextended('shopify-shop-removal:' || $1, 0)) IS NULL",
      );
      assert.deepEqual(parameters, [fresh.shopifyShopId]);
      state.operations.push("lock");
    },
    shopRemoval: {
      async findUnique() {
        state.operations.push("binding");
        return state.removal;
      },
    },
    shop: {
      async findUnique() {
        return state.shop;
      },
    },
    shopEntitlementCounter: {
      async findUnique() {
        return state.counter;
      },
      async create({ data }) {
        assert.equal(state.counter, null);
        assert.equal(data.shopId, fresh.shopId);
        assert.equal(data.counter, "LIFETIME_FREE_RECOVERY_CREDITS");
        assert.equal(data.committedQuantity, 0);
        assert.equal(data.reservedQuantity, 0);
        assert.equal(data.refundingQuantity, 0);
        state.counter = {
          id: "lifetime",
          grantedQuantity: data.grantedQuantity,
          reservedQuantity: 0,
        };
        return state.counter;
      },
    },
    shopRemovalEvent: {
      async findFirst({ where }) {
        const generation =
          where.type === "REMOVAL_COMPLETED"
            ? state.completedRemovalGeneration
            : state.previousGrantGeneration;
        if (generation === null) return null;
        const limit = where.installationGeneration;
        const withinRange =
          "lt" in limit ? generation < limit.lt : generation > limit.gt;
        return withinRange ? { installationGeneration: generation } : null;
      },
      async create({ data }) {
        state.events.push(data);
        state.previousGrantGeneration = data.installationGeneration;
        return { id: "event" };
      },
    },
    subscription: {
      async findUnique() {
        return state.subscription;
      },
    },
    usageEvent: {
      async count() {
        return state.historicalUsage;
      },
    },
  };
  return { transaction, state };
}

function afterPurge(savedBalance: number | null) {
  const fixtureState = fixture(savedBalance);
  fixtureState.state.removal.installationGeneration = 2;
  fixtureState.state.removal.lastRemovalCompletedAt = new Date(
    "2026-12-12T00:00:00Z",
  );
  fixtureState.state.completedRemovalGeneration = 1;
  fixtureState.state.previousGrantGeneration = 1;
  return fixtureState;
}

describe("Shopify lifetime recovery credit assignment", () => {
  it("creates the first grant and audit event with the lifecycle lock first", async () => {
    const { transaction, state } = fixture();
    assert.deepEqual(
      await ensureShopifyLifetimeRecoveryCredits(transaction, fresh),
      {
        counterId: "lifetime",
        grantedQuantity: 2,
        created: true,
      },
    );
    assert.deepEqual(state.operations, ["lock", "binding"]);
    assert.deepEqual(state.events, [
      {
        shopRemovalId: "removal",
        type: "LIFETIME_CREDITS_ASSIGNED",
        installationGeneration: 1,
        deduplicationKey: "lifetime-credits-assigned:1",
        occurredAt: state.events[0]?.occurredAt,
        previousLifetimeCredits: null,
        configuredAllowance: 2,
        assignedLifetimeCredits: 2,
      },
    ]);
    assert.ok(state.events[0]?.occurredAt instanceof Date);
  });

  for (const [balance, allowance, expected] of [
    [null, 2, 2],
    [0, 2, 0],
    [4, 2, 2],
    [1, 5, 1],
  ] as const) {
    it(`grants ${expected} after purge with saved ${balance} and configured ${allowance}`, async () => {
      const { transaction, state } = afterPurge(balance);
      const input = {
        ...fresh,
        installationGeneration: 2,
        configuredAllowance: allowance,
      };
      assert.equal(
        (await ensureShopifyLifetimeRecoveryCredits(transaction, input))
          .grantedQuantity,
        expected,
      );
      assert.equal(state.events[0]?.previousLifetimeCredits, balance);
      assert.equal(state.events[0]?.assignedLifetimeCredits, expected);
    });
  }

  it("preserves an existing counter with active reservations across a reinstall", async () => {
    const { transaction, state } = fixture(1);
    state.removal.installationGeneration = 2;
    const live = { id: "existing", grantedQuantity: 3, reservedQuantity: 2 };
    state.counter = live;
    assert.deepEqual(
      await ensureShopifyLifetimeRecoveryCredits(transaction, {
        ...fresh,
        installationGeneration: 2,
        configuredAllowance: 7,
      }),
      { counterId: "existing", grantedQuantity: 3, created: false },
    );
    assert.deepEqual(state.counter, live);
    assert.equal(state.events.length, 0);
  });

  it("rejects mismatched shop identity, platform, generation, and removals in flight", async () => {
    const { transaction, state } = fixture();
    const invalid = {
      name: ShopifyLifetimeRecoveryCreditGrantError.name,
      code: "INVALID_INSTALLATION",
    };
    await assert.rejects(
      ensureShopifyLifetimeRecoveryCredits(transaction, {
        ...fresh,
        shopId: "other",
      }),
      invalid,
    );
    await assert.rejects(
      ensureShopifyLifetimeRecoveryCredits(transaction, {
        ...fresh,
        installationGeneration: 2,
      }),
      invalid,
    );
    state.removal.status = "REMOVING";
    await assert.rejects(
      ensureShopifyLifetimeRecoveryCredits(transaction, fresh),
      invalid,
    );
    state.removal.status = "INSTALLED";
    state.shop.platform = "WOOCOMMERCE";
    await assert.rejects(
      ensureShopifyLifetimeRecoveryCredits(transaction, fresh),
      invalid,
    );
    state.shop.platform = "SHOPIFY";
    state.shop.shopifyShopId = "gid://shopify/Shop/1";
    await assert.rejects(
      ensureShopifyLifetimeRecoveryCredits(transaction, fresh),
      invalid,
    );
    assert.equal(state.counter, null);
    assert.equal(state.events.length, 0);
  });

  it("rejects invalid inputs without acquiring the lock", async () => {
    const { transaction, state } = fixture();
    await assert.rejects(
      ensureShopifyLifetimeRecoveryCredits(transaction, {
        ...fresh,
        configuredAllowance: -1,
      }),
      { code: "INVALID_INPUT" },
    );
    await assert.rejects(
      ensureShopifyLifetimeRecoveryCredits(transaction, {
        ...fresh,
        shopifyShopId: "gid://shopify/Shop/1",
      }),
      { code: "INVALID_INPUT" },
    );
    assert.deepEqual(state.operations, []);
  });

  it("requires repair for a missing counter when there was an earlier grant or billing evidence", async () => {
    const { transaction, state } = fixture();
    const repair = { code: "REPAIR_REQUIRED" };
    state.previousGrantGeneration = 1;
    await assert.rejects(
      ensureShopifyLifetimeRecoveryCredits(transaction, fresh),
      repair,
    );
    state.removal.installationGeneration = 2;
    await assert.rejects(
      ensureShopifyLifetimeRecoveryCredits(transaction, {
        ...fresh,
        installationGeneration: 2,
      }),
      repair,
    );
    state.removal.installationGeneration = 1;
    state.previousGrantGeneration = null;
    state.subscription = { status: "ACTIVE", billingPeriodId: null };
    await assert.rejects(
      ensureShopifyLifetimeRecoveryCredits(transaction, fresh),
      repair,
    );
    state.subscription = null;
    state.historicalUsage = 1;
    await assert.rejects(
      ensureShopifyLifetimeRecoveryCredits(transaction, fresh),
      repair,
    );
    assert.equal(state.counter, null);
    assert.equal(state.events.length, 0);
  });

  it("requires repair when a saved balance lacks evidence of a completed purge", async () => {
    const { transaction, state } = fixture(0);
    await assert.rejects(
      ensureShopifyLifetimeRecoveryCredits(transaction, fresh),
      { code: "REPAIR_REQUIRED" },
    );
    state.removal.lastRemovalCompletedAt = new Date();
    state.removal.installationGeneration = 2;
    await assert.rejects(
      ensureShopifyLifetimeRecoveryCredits(transaction, {
        ...fresh,
        installationGeneration: 2,
      }),
      { code: "REPAIR_REQUIRED" },
    );
    assert.equal(state.events.length, 0);
  });

  it("serializes Shopify activation and Background catch-up through the same lock", async () => {
    const { transaction, state } = fixture();
    let tail = Promise.resolve();
    const activate = async () => {
      let release: () => void = () => undefined;
      const scoped: Transaction = {
        ...transaction,
        async $queryRawUnsafe(query, ...parameters) {
          const previous = tail;
          tail = new Promise<void>((resolve) => {
            release = resolve;
          });
          await previous;
          return transaction.$queryRawUnsafe(query, ...parameters);
        },
      };
      try {
        return await ensureShopifyLifetimeRecoveryCredits(scoped, fresh);
      } finally {
        release();
      }
    };
    const results = await Promise.all([activate(), activate()]);
    assert.deepEqual(results, [
      { counterId: "lifetime", grantedQuantity: 2, created: true },
      { counterId: "lifetime", grantedQuantity: 2, created: false },
    ]);
    assert.equal(state.events.length, 1);
  });
});
