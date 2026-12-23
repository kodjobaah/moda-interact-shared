export {
  claimablePromotionModes,
  isPromotionTypeEligible,
  readFirstPaidPromotionPeriod,
  type FirstPaidPromotionPeriod,
  type PromotionEligibilityType,
} from "./first-paid-promotion.js";

const LIFETIME_COUNTER = "LIFETIME_FREE_RECOVERY_CREDITS";
const POSTGRES_INT_MAX = 2_147_483_647;

export type ShopifyLifetimeRecoveryCreditGrantInput = Readonly<{
  shopId: string;
  shopifyShopId: string;
  installationGeneration: number;
  configuredAllowance: number;
}>;

export type ShopifyLifetimeRecoveryCreditGrantResult = Readonly<{
  counterId: string;
  grantedQuantity: number;
  created: boolean;
}>;

type LifetimeCreditCounter = { id: string; grantedQuantity: number };

type LifecycleEventQuery = {
  where: {
    shopRemovalId: string;
    type: "REMOVAL_COMPLETED" | "LIFETIME_CREDITS_ASSIGNED";
    installationGeneration: { lt: number } | { gt: number };
  };
  orderBy: { installationGeneration: "desc" };
  select: { installationGeneration: true };
};

/** Structural Prisma transaction port. Shared does not own a Prisma client. */
export interface ShopifyLifetimeRecoveryCreditGrantTransaction {
  $queryRawUnsafe(query: string, ...values: unknown[]): Promise<unknown>;
  shopRemoval: {
    findUnique(args: {
      where: { shopifyShopId: string };
      select: {
        id: true;
        activeShopId: true;
        installationGeneration: true;
        status: true;
        remainingLifetimeCredits: true;
        lastRemovalCompletedAt: true;
      };
    }): Promise<{
      id: string;
      activeShopId: string | null;
      installationGeneration: number;
      status: string;
      remainingLifetimeCredits: number | null;
      lastRemovalCompletedAt: Date | null;
    } | null>;
  };
  shop: {
    findUnique(args: {
      where: { id: string };
      select: { platform: true; shopifyShopId: true };
    }): Promise<{ platform: string; shopifyShopId: string | null } | null>;
  };
  shopEntitlementCounter: {
    findUnique(args: {
      where: {
        shopId_counter: { shopId: string; counter: typeof LIFETIME_COUNTER };
      };
      select: { id: true; grantedQuantity: true };
    }): Promise<LifetimeCreditCounter | null>;
    create(args: {
      data: {
        shopId: string;
        counter: typeof LIFETIME_COUNTER;
        grantedQuantity: number;
        committedQuantity: 0;
        reservedQuantity: 0;
        refundingQuantity: 0;
      };
      select: { id: true; grantedQuantity: true };
    }): Promise<LifetimeCreditCounter>;
  };
  shopRemovalEvent: {
    findFirst(
      args: LifecycleEventQuery,
    ): Promise<{ installationGeneration: number } | null>;
    create(args: {
      data: {
        shopRemovalId: string;
        type: "LIFETIME_CREDITS_ASSIGNED";
        installationGeneration: number;
        deduplicationKey: string;
        occurredAt: Date;
        previousLifetimeCredits: number | null;
        configuredAllowance: number;
        assignedLifetimeCredits: number;
      };
      select: { id: true };
    }): Promise<{ id: string }>;
  };
  subscription: {
    findUnique(args: {
      where: { shopId: string };
      select: { billingPeriodId: true; status: true };
    }): Promise<{ billingPeriodId: string | null; status: string } | null>;
  };
  usageEvent: {
    count(args: {
      where: { shopId: string; metric: "RECOVERY_CONVERSATION" };
    }): Promise<number>;
  };
}

export class ShopifyLifetimeRecoveryCreditGrantError extends Error {
  constructor(
    public readonly code:
      "INVALID_INPUT" | "INVALID_INSTALLATION" | "REPAIR_REQUIRED",
  ) {
    super(`SHOPIFY_LIFETIME_RECOVERY_CREDIT_GRANT:${code}`);
    this.name = "ShopifyLifetimeRecoveryCreditGrantError";
  }
}

function isPostgresInteger(value: number, minimum: number): boolean {
  return (
    Number.isInteger(value) && value >= minimum && value <= POSTGRES_INT_MAX
  );
}

/** Acquire this before any shop, subscription or billing-period row locks. */
export async function lockShopifyShopRemovalIdentity(
  transaction: Pick<
    ShopifyLifetimeRecoveryCreditGrantTransaction,
    "$queryRawUnsafe"
  >,
  shopifyShopId: string,
): Promise<void> {
  if (!/^[1-9][0-9]{0,19}$/.test(shopifyShopId)) {
    throw new ShopifyLifetimeRecoveryCreditGrantError("INVALID_INPUT");
  }
  await transaction.$queryRawUnsafe(
    "SELECT pg_advisory_xact_lock(hashtextextended('shopify-shop-removal:' || $1, 0)) IS NULL",
    shopifyShopId,
  );
}

/**
 * Use a caller-owned transaction and call before recording activation.
 * Re-throw REPAIR_REQUIRED or roll back before entering existing repair
 * reconciliation. Never substitute the platform allowance on that outcome.
 */
export async function ensureShopifyLifetimeRecoveryCredits(
  transaction: ShopifyLifetimeRecoveryCreditGrantTransaction,
  input: ShopifyLifetimeRecoveryCreditGrantInput,
): Promise<ShopifyLifetimeRecoveryCreditGrantResult> {
  const { shopId, shopifyShopId, installationGeneration, configuredAllowance } =
    input;
  if (
    !shopId.trim() ||
    !isPostgresInteger(installationGeneration, 1) ||
    !isPostgresInteger(configuredAllowance, 0)
  ) {
    throw new ShopifyLifetimeRecoveryCreditGrantError("INVALID_INPUT");
  }
  await lockShopifyShopRemovalIdentity(transaction, shopifyShopId);

  const removal = await transaction.shopRemoval.findUnique({
    where: { shopifyShopId },
    select: {
      id: true,
      activeShopId: true,
      installationGeneration: true,
      status: true,
      remainingLifetimeCredits: true,
      lastRemovalCompletedAt: true,
    },
  });
  if (
    !removal ||
    removal.status !== "INSTALLED" ||
    removal.activeShopId !== shopId ||
    removal.installationGeneration !== installationGeneration
  ) {
    throw new ShopifyLifetimeRecoveryCreditGrantError("INVALID_INSTALLATION");
  }
  const shop = await transaction.shop.findUnique({
    where: { id: shopId },
    select: { platform: true, shopifyShopId: true },
  });
  if (
    shop?.platform !== "SHOPIFY" ||
    shop.shopifyShopId !== `gid://shopify/Shop/${shopifyShopId}`
  ) {
    throw new ShopifyLifetimeRecoveryCreditGrantError("INVALID_INSTALLATION");
  }

  const existing = await transaction.shopEntitlementCounter.findUnique({
    where: { shopId_counter: { shopId, counter: LIFETIME_COUNTER } },
    select: { id: true, grantedQuantity: true },
  });
  if (existing) {
    return {
      counterId: existing.id,
      grantedQuantity: existing.grantedQuantity,
      created: false,
    };
  }

  const previousRemoval = removal.lastRemovalCompletedAt
    ? await transaction.shopRemovalEvent.findFirst({
        where: {
          shopRemovalId: removal.id,
          type: "REMOVAL_COMPLETED",
          installationGeneration: { lt: installationGeneration },
        },
        orderBy: { installationGeneration: "desc" },
        select: { installationGeneration: true },
      })
    : null;
  const savedBalance = removal.remainingLifetimeCredits;
  if (
    (removal.lastRemovalCompletedAt && !previousRemoval) ||
    (savedBalance !== null &&
      (!previousRemoval || !isPostgresInteger(savedBalance, 0)))
  ) {
    throw new ShopifyLifetimeRecoveryCreditGrantError("REPAIR_REQUIRED");
  }
  const grantSinceRemoval = await transaction.shopRemovalEvent.findFirst({
    where: {
      shopRemovalId: removal.id,
      type: "LIFETIME_CREDITS_ASSIGNED",
      installationGeneration: {
        gt: previousRemoval?.installationGeneration ?? 0,
      },
    },
    orderBy: { installationGeneration: "desc" },
    select: { installationGeneration: true },
  });
  if (grantSinceRemoval) {
    throw new ShopifyLifetimeRecoveryCreditGrantError("REPAIR_REQUIRED");
  }

  // Installations billed before the audit table existed still leave billing
  // or usage evidence. Delegate missing counters in those cases to repair.
  const subscription = await transaction.subscription.findUnique({
    where: { shopId },
    select: { billingPeriodId: true, status: true },
  });
  if (
    subscription?.billingPeriodId ||
    subscription?.status === "ACTIVE" ||
    subscription?.status === "TRIALING" ||
    subscription?.status === "FROZEN" ||
    (await transaction.usageEvent.count({
      where: { shopId, metric: "RECOVERY_CONVERSATION" },
    })) > 0
  ) {
    throw new ShopifyLifetimeRecoveryCreditGrantError("REPAIR_REQUIRED");
  }

  const grantedQuantity = Math.min(
    savedBalance ?? configuredAllowance,
    configuredAllowance,
  );
  const counter = await transaction.shopEntitlementCounter.create({
    data: {
      shopId,
      counter: LIFETIME_COUNTER,
      grantedQuantity,
      committedQuantity: 0,
      reservedQuantity: 0,
      refundingQuantity: 0,
    },
    select: { id: true, grantedQuantity: true },
  });
  await transaction.shopRemovalEvent.create({
    data: {
      shopRemovalId: removal.id,
      type: "LIFETIME_CREDITS_ASSIGNED",
      installationGeneration,
      deduplicationKey: `lifetime-credits-assigned:${installationGeneration}`,
      occurredAt: new Date(),
      previousLifetimeCredits: savedBalance,
      configuredAllowance,
      assignedLifetimeCredits: grantedQuantity,
    },
    select: { id: true },
  });
  return {
    counterId: counter.id,
    grantedQuantity: counter.grantedQuantity,
    created: true,
  };
}
