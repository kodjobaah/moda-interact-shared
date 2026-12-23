export type PromotionEligibilityType = "STANDARD" | "FIRST_PAID_BILLING_CYCLE";

export type FirstPaidPromotionPeriod = {
  id: string;
  planId: string;
  periodStart: Date;
  periodEnd: Date;
};

type PromotionModeFilter = {
  eligibilityType: PromotionEligibilityType;
  targetPlanId?: string;
  startsAt?: { lte: Date };
};

export function claimablePromotionModes(
  period: FirstPaidPromotionPeriod | null,
): PromotionModeFilter | { OR: PromotionModeFilter[] } {
  return period
    ? {
        OR: [
          { eligibilityType: "STANDARD" },
          {
            eligibilityType: "FIRST_PAID_BILLING_CYCLE",
            targetPlanId: period.planId,
            startsAt: { lte: period.periodStart },
          },
        ],
      }
    : { eligibilityType: "STANDARD" };
}

export function isPromotionTypeEligible(
  campaign: {
    eligibilityType: PromotionEligibilityType;
    targetPlanId: string | null;
    startsAt: Date;
  },
  period: FirstPaidPromotionPeriod | null,
): boolean {
  switch (campaign.eligibilityType) {
    case "STANDARD":
      return true;
    case "FIRST_PAID_BILLING_CYCLE":
      return (
        period !== null &&
        period.planId === campaign.targetPlanId &&
        period.periodStart >= campaign.startsAt
      );
  }
}

const subscriptionSelect = {
  id: true,
  planId: true,
  status: true,
  providerSubscriptionId: true,
  observedShopifyPlanHandle: true,
  lastSyncedAt: true,
  lastSyncErrorCode: true,
  currentPeriodStart: true,
  currentPeriodEnd: true,
  trialEndsAt: true,
  shop: { select: { status: true, platform: true } },
  plan: { select: { active: true } },
  billingPeriod: {
    select: {
      id: true,
      shopId: true,
      subscriptionId: true,
      planId: true,
      openingPlanId: true,
      planKindSnapshot: true,
      shopifyPlanHandleSnapshot: true,
      status: true,
      periodStart: true,
      periodEnd: true,
    },
  },
} as const;

type SubscriptionEvidence = {
  id: string;
  planId: string | null;
  status: string;
  providerSubscriptionId: string | null;
  observedShopifyPlanHandle: string | null;
  lastSyncedAt: Date | null;
  lastSyncErrorCode: string | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  trialEndsAt: Date | null;
  shop: { status: string; platform: string };
  plan: { active: boolean } | null;
  billingPeriod: {
    id: string;
    shopId: string;
    subscriptionId: string;
    planId: string | null;
    openingPlanId: string | null;
    planKindSnapshot: string | null;
    shopifyPlanHandleSnapshot: string | null;
    status: string;
    periodStart: Date;
    periodEnd: Date;
  } | null;
};

function hasProviderConfirmation(
  subscription: SubscriptionEvidence,
  period: NonNullable<SubscriptionEvidence["billingPeriod"]>,
): boolean {
  if (subscription.providerSubscriptionId?.trim()) return true;

  // Shopify App Pricing can confirm a paid cycle without a legacy subscription ID.
  return (
    subscription.shop.platform === "SHOPIFY" &&
    subscription.lastSyncedAt !== null &&
    subscription.lastSyncErrorCode === null &&
    Boolean(subscription.observedShopifyPlanHandle?.trim()) &&
    subscription.observedShopifyPlanHandle === period.shopifyPlanHandleSnapshot
  );
}

type FirstPaidPromotionDatabase = {
  subscription: {
    findUnique(args: {
      where: { shopId: string };
      select: typeof subscriptionSelect;
    }): Promise<SubscriptionEvidence | null>;
  };
  billingPeriod: {
    findFirst(args: {
      where: {
        shopId: string;
        id: { not: string };
        periodStart: { lte: Date };
        OR: [{ planKindSnapshot: null }, { planKindSnapshot: { not: "FREE" } }];
      };
      select: { id: true };
    }): Promise<{ id: string } | null>;
  };
  shopRemoval: {
    findUnique(args: {
      where: { activeShopId: string };
      select: { lastRemovalCompletedAt: true };
    }): Promise<{ lastRemovalCompletedAt: Date | null } | null>;
  };
};

/** Use the caller's transaction when awarding credits. */
export async function readFirstPaidPromotionPeriod(
  database: FirstPaidPromotionDatabase,
  shopId: string,
  now: Date,
): Promise<FirstPaidPromotionPeriod | null> {
  const subscription = await database.subscription.findUnique({
    where: { shopId },
    select: subscriptionSelect,
  });
  const period = subscription?.billingPeriod;
  if (
    !subscription ||
    !period ||
    subscription.status !== "ACTIVE" ||
    subscription.shop.status !== "ACTIVE" ||
    !subscription.plan?.active ||
    !hasProviderConfirmation(subscription, period) ||
    period.shopId !== shopId ||
    period.subscriptionId !== subscription.id ||
    !period.planId ||
    period.planId !== subscription.planId ||
    period.planId !== period.openingPlanId ||
    period.planKindSnapshot !== "PAID_METERED" ||
    period.status !== "OPEN" ||
    subscription.currentPeriodStart?.getTime() !==
      period.periodStart.getTime() ||
    subscription.currentPeriodEnd?.getTime() !== period.periodEnd.getTime() ||
    (subscription.trialEndsAt &&
      subscription.trialEndsAt > period.periodStart) ||
    now < period.periodStart ||
    now >= period.periodEnd
  ) {
    return null;
  }

  // Older periods with an unknown plan kind cannot establish a first payment.
  const [previousPeriod, removal] = await Promise.all([
    database.billingPeriod.findFirst({
      where: {
        shopId,
        id: { not: period.id },
        periodStart: { lte: period.periodStart },
        OR: [{ planKindSnapshot: null }, { planKindSnapshot: { not: "FREE" } }],
      },
      select: { id: true },
    }),
    database.shopRemoval.findUnique({
      where: { activeShopId: shopId },
      select: { lastRemovalCompletedAt: true },
    }),
  ]);
  // Shopify erasure can remove the periods that would rule out another claim.
  if (previousPeriod || removal?.lastRemovalCompletedAt) return null;

  const { id, planId, periodStart, periodEnd } = period;
  return { id, planId, periodStart, periodEnd };
}
