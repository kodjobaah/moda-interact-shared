import assert from "node:assert/strict";
import test from "node:test";
import {
  claimablePromotionModes,
  isPromotionTypeEligible,
  readFirstPaidPromotionPeriod,
} from "./first-paid-promotion.js";

const shopId = "shop";
const periodStart = new Date("2026-12-01T12:00:00Z");
const periodEnd = new Date("2026-12-31T12:00:00Z");
const period = {
  id: "period-1",
  shopId,
  subscriptionId: "subscription",
  planId: "starter",
  openingPlanId: "starter",
  planKindSnapshot: "PAID_METERED",
  shopifyPlanHandleSnapshot: "starter",
  status: "OPEN",
  periodStart,
  periodEnd,
};
const subscription = {
  id: period.subscriptionId,
  planId: period.planId,
  status: "ACTIVE",
  providerSubscriptionId: "provider-subscription",
  observedShopifyPlanHandle: null,
  lastSyncedAt: null,
  lastSyncErrorCode: null,
  trialEndsAt: null,
  shop: { status: "ACTIVE", platform: "WOOCOMMERCE" },
  plan: { active: true },
  currentPeriodStart: new Date(periodStart),
  currentPeriodEnd: new Date(periodEnd),
  billingPeriod: period,
};
type Store = Parameters<typeof readFirstPaidPromotionPeriod>[0];
type Evidence = Awaited<ReturnType<Store["subscription"]["findUnique"]>>;

function store({
  evidence = subscription,
  history = [],
  erased = false,
}: {
  evidence?: Evidence;
  history?: Array<{
    id: string;
    planKindSnapshot: string | null;
    periodStart: Date;
  }>;
  erased?: boolean;
} = {}): Store {
  return {
    subscription: {
      async findUnique({ where }) {
        assert.equal(where.shopId, shopId);
        return evidence;
      },
    },
    billingPeriod: {
      async findFirst({ where }) {
        assert.equal(where.shopId, shopId);
        assert.equal(where.id.not, period.id);
        assert.deepEqual(where.OR, [
          { planKindSnapshot: null },
          { planKindSnapshot: { not: "FREE" } },
        ]);
        return (
          history.find(
            (earlier) =>
              earlier.id !== where.id.not &&
              earlier.periodStart <= where.periodStart.lte &&
              earlier.planKindSnapshot !== "FREE",
          ) ?? null
        );
      },
    },
    shopRemoval: {
      async findUnique({ where }) {
        assert.equal(where.activeShopId, shopId);
        return { lastRemovalCompletedAt: erased ? periodStart : null };
      },
    },
  };
}

test("the verified first paid cycle is eligible from its start until renewal", async () => {
  const database = store({
    history: [
      { id: "free", planKindSnapshot: "FREE", periodStart: new Date(0) },
    ],
    evidence: { ...subscription, trialEndsAt: periodStart },
  });
  const first = await readFirstPaidPromotionPeriod(
    database,
    shopId,
    periodStart,
  );
  assert.deepEqual(first, {
    id: period.id,
    planId: "starter",
    periodStart,
    periodEnd,
  });
  assert.deepEqual(
    await readFirstPaidPromotionPeriod(
      database,
      shopId,
      new Date(+periodEnd - 1),
    ),
    first,
  );
  assert.equal(
    await readFirstPaidPromotionPeriod(database, shopId, periodEnd),
    null,
  );
  assert.equal(
    await readFirstPaidPromotionPeriod(
      database,
      shopId,
      new Date(+periodStart - 1),
    ),
    null,
  );
});

const ineligibleEvidence: Record<string, Evidence> = {
  "missing subscription": null,
  "missing billing period": { ...subscription, billingPeriod: null },
  "missing provider confirmation": {
    ...subscription,
    providerSubscriptionId: null,
  },
  "blank provider reference": { ...subscription, providerSubscriptionId: "  " },
  "trial subscription": { ...subscription, status: "TRIALING" },
  "trial covers the period start": {
    ...subscription,
    trialEndsAt: new Date(+periodStart + 1),
  },
  "suspended shop": {
    ...subscription,
    shop: { status: "SUSPENDED", platform: "WOOCOMMERCE" },
  },
  "inactive plan": { ...subscription, plan: { active: false } },
  "suspended subscription": { ...subscription, status: "FROZEN" },
  "closed cycle": {
    ...subscription,
    billingPeriod: { ...period, status: "CLOSED" },
  },
  "free cycle": {
    ...subscription,
    billingPeriod: { ...period, planKindSnapshot: "FREE" },
  },
  "plan changed to Starter mid-cycle": {
    ...subscription,
    billingPeriod: { ...period, openingPlanId: "growth" },
  },
  "pre-migration cycle without an opening plan": {
    ...subscription,
    billingPeriod: { ...period, openingPlanId: null },
  },
  "period belongs to another shop": {
    ...subscription,
    billingPeriod: { ...period, shopId: "another" },
  },
  "period belongs to another subscription": {
    ...subscription,
    billingPeriod: { ...period, subscriptionId: "another" },
  },
  "mismatched billing dates": {
    ...subscription,
    currentPeriodEnd: new Date(+periodEnd + 1),
  },
  "mismatched current plan": { ...subscription, planId: "growth" },
};

for (const [scenario, evidence] of Object.entries(ineligibleEvidence)) {
  test(`the first-cycle offer is unavailable with ${scenario}`, async () => {
    assert.equal(
      await readFirstPaidPromotionPeriod(
        store({ evidence }),
        shopId,
        periodStart,
      ),
      null,
    );
  });
}

for (const planKindSnapshot of ["PAID_METERED", null]) {
  test(`earlier billing history with plan kind ${planKindSnapshot} blocks a claim`, async () => {
    const database = store({
      history: [{ id: "earlier", periodStart: new Date(0), planKindSnapshot }],
    });
    assert.equal(
      await readFirstPaidPromotionPeriod(database, shopId, periodStart),
      null,
    );
  });
}

test("a reinstalled store with erased billing history cannot claim again", async () => {
  assert.equal(
    await readFirstPaidPromotionPeriod(
      store({ erased: true }),
      shopId,
      periodStart,
    ),
    null,
  );
});

test("offer listing and opt-in require the same opening plan and campaign start", async () => {
  const first = await readFirstPaidPromotionPeriod(
    store(),
    shopId,
    periodStart,
  );
  assert.ok(first);
  assert.deepEqual(claimablePromotionModes(null), {
    eligibilityType: "STANDARD",
  });
  assert.deepEqual(claimablePromotionModes(first), {
    OR: [
      { eligibilityType: "STANDARD" },
      {
        eligibilityType: "FIRST_PAID_BILLING_CYCLE",
        targetPlanId: "starter",
        startsAt: { lte: periodStart },
      },
    ],
  });
  const offer = {
    eligibilityType: "FIRST_PAID_BILLING_CYCLE",
    targetPlanId: "starter",
    startsAt: periodStart,
  } as const;
  assert.equal(isPromotionTypeEligible(offer, first), true);
  assert.equal(
    isPromotionTypeEligible(
      {
        ...offer,
        targetPlanId: "growth",
      },
      first,
    ),
    false,
  );
  assert.equal(
    isPromotionTypeEligible(
      {
        ...offer,
        startsAt: new Date(+periodStart + 1),
      },
      first,
    ),
    false,
  );
  assert.equal(isPromotionTypeEligible(offer, null), false);
});

test("an admin can associate the promotion with a different paid plan", async () => {
  const growth = {
    ...subscription,
    planId: "growth",
    billingPeriod: { ...period, planId: "growth", openingPlanId: "growth" },
  };
  const verified = await readFirstPaidPromotionPeriod(
    store({ evidence: growth }),
    shopId,
    periodStart,
  );
  assert.ok(verified);
  assert.deepEqual(claimablePromotionModes(verified), {
    OR: [
      { eligibilityType: "STANDARD" },
      {
        eligibilityType: "FIRST_PAID_BILLING_CYCLE",
        targetPlanId: "growth",
        startsAt: { lte: periodStart },
      },
    ],
  });
  assert.equal(
    isPromotionTypeEligible(
      {
        eligibilityType: "FIRST_PAID_BILLING_CYCLE",
        targetPlanId: "growth",
        startsAt: periodStart,
      },
      verified,
    ),
    true,
  );
  assert.equal(
    isPromotionTypeEligible(
      {
        eligibilityType: "FIRST_PAID_BILLING_CYCLE",
        targetPlanId: "starter",
        startsAt: periodStart,
      },
      verified,
    ),
    false,
  );
});

test("standard promotions have no first-cycle requirement", () => {
  assert.equal(
    isPromotionTypeEligible(
      {
        eligibilityType: "STANDARD",
        targetPlanId: "starter",
        startsAt: periodStart,
      },
      null,
    ),
    true,
  );
});

test("a matching Shopify App Pricing projection can confirm the first cycle without a legacy ID", async () => {
  const managed = {
    ...subscription,
    shop: { status: "ACTIVE", platform: "SHOPIFY" },
    providerSubscriptionId: null,
    observedShopifyPlanHandle: "starter",
    lastSyncedAt: periodStart,
  };
  const accepted = await readFirstPaidPromotionPeriod(
    store({ evidence: managed }),
    shopId,
    periodStart,
  );
  assert.ok(accepted);
  for (const evidence of [
    { ...managed, observedShopifyPlanHandle: "growth" },
    { ...managed, lastSyncedAt: null },
    { ...managed, lastSyncErrorCode: "BILLING_PERIOD_PLAN_CONFLICT" },
    { ...managed, shop: { status: "ACTIVE", platform: "WOOCOMMERCE" } },
  ]) {
    assert.equal(
      await readFirstPaidPromotionPeriod(
        store({ evidence }),
        shopId,
        periodStart,
      ),
      null,
    );
  }
});
