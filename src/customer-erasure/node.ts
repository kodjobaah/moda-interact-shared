import { lockShopifyShopRemovalIdentity } from "../billing/node.js";

export type CustomerErasureShopScope = Readonly<
  { shopId: string } & (
    | { source: "SHOPIFY"; shopifyShopId: string; installationId: null }
    | { source: "WOOCOMMERCE"; installationId: string }
  )
>;

/** Prisma-compatible transaction port. A root PrismaClient is not a transaction. */
export interface CustomerErasureTransaction {
  $queryRawUnsafe(query: string, ...values: unknown[]): Promise<unknown>;
  $transaction?: never;
}

export type CustomerErasureDecision = "ALLOW" | "ERASURE_PENDING" | "GENERATION_MISSING";

export type CustomerErasureGuardResult<T> =
  | Readonly<{ outcome: "ALLOW"; value: T }>
  | Readonly<{ outcome: Exclude<CustomerErasureDecision, "ALLOW"> }>;

/** Resolve the matched subject inside the lock using the existing platform/customer ownership rules. */
type ReadErasureFence<Tx extends CustomerErasureTransaction> = (
  tx: Tx,
  scope: CustomerErasureShopScope,
) => Promise<boolean>;

const LOCK = "SELECT pg_advisory_xact_lock(hashtextextended('customer-erasure:' || $1, 0)) IS NULL";
const CONSUME = `SELECT commerce.consume_checkout_recovery_admission(
  $1::uuid, $2::text, $3::commerce."CustomerErasureSource", $4::text, $5::text, $6::text
) AS consumed`;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const REFERENCE = /^[^\s\0]{1,128}$/;

function validScope(scope: CustomerErasureShopScope): boolean {
  return typeof scope.shopId === "string" && REFERENCE.test(scope.shopId) && (
    (scope.source === "SHOPIFY" && scope.installationId === null &&
      typeof scope.shopifyShopId === "string" && /^[1-9][0-9]{0,19}$/.test(scope.shopifyShopId)) ||
    (scope.source === "WOOCOMMERCE" && typeof scope.installationId === "string" &&
      REFERENCE.test(scope.installationId))
  );
}

/** Use before persisting receipt/subject scope. Keep the caller's transaction short. */
export async function lockCustomerErasure(
  tx: CustomerErasureTransaction,
  scope: CustomerErasureShopScope,
): Promise<void> {
  if (!validScope(scope)) throw new Error("INVALID_CUSTOMER_ERASURE_SCOPE");
  // ARCH-079 claims take this lock before any customer-erasure row locks.
  if (scope.source === "SHOPIFY") {
    await lockShopifyShopRemovalIdentity(tx, scope.shopifyShopId);
  }
  await tx.$queryRawUnsafe(LOCK, scope.shopId);
}

type Guard<Tx extends CustomerErasureTransaction, Value> = Readonly<{
  scope: CustomerErasureShopScope;
  isErasurePending: ReadErasureFence<Tx>;
  apply(tx: Tx): Promise<Value>;
}>;

/**
 * Gate a short local write or dispatch claim. Use an admission UUID or legacy
 * record ID plus generation, never a checkout token or counter alone.
 * Keep the caller's transaction open through apply, without provider I/O.
 */
export async function withLiveRecoveryGeneration<
  Tx extends CustomerErasureTransaction,
  Value,
>(
  tx: Tx,
  input: Guard<Tx, Value> & Readonly<{
    expectedGeneration: string;
    readLiveGeneration(tx: Tx, scope: CustomerErasureShopScope): Promise<string | null>;
  }>,
): Promise<CustomerErasureGuardResult<Value>> {
  await lockCustomerErasure(tx, input.scope);
  if (await input.isErasurePending(tx, input.scope)) return { outcome: "ERASURE_PENDING" };
  if (
    !input.expectedGeneration ||
    await input.readLiveGeneration(tx, input.scope) !== input.expectedGeneration
  ) {
    return { outcome: "GENERATION_MISSING" };
  }
  return { outcome: "ALLOW", value: await input.apply(tx) };
}

type CheckoutAdmission = Readonly<{
  id: string;
  checkoutToken: string | null;
  cartToken: string | null;
}>;

function validAdmission(grant: CheckoutAdmission): boolean {
  return UUID.test(grant.id) &&
    (grant.checkoutToken !== null || grant.cartToken !== null) &&
    (grant.checkoutToken === null || grant.checkoutToken.trim().length > 0) &&
    (grant.cartToken === null || grant.cartToken.trim().length > 0);
}

/** Call only after validating fresh consent; roll back the transaction if materialization fails. */
export async function withCheckoutRecoveryAdmission<
  Tx extends CustomerErasureTransaction,
  Value,
>(
  tx: Tx,
  input: Guard<Tx, Value> & Readonly<{ grant: CheckoutAdmission }>,
): Promise<CustomerErasureGuardResult<Value>> {
  await lockCustomerErasure(tx, input.scope);
  if (await input.isErasurePending(tx, input.scope)) return { outcome: "ERASURE_PENDING" };
  const { grant, scope } = input;
  if (!validAdmission(grant)) return { outcome: "GENERATION_MISSING" };

  const result = await tx.$queryRawUnsafe(
    CONSUME, grant.id, scope.shopId, scope.source, scope.installationId,
    grant.checkoutToken, grant.cartToken,
  );
  if (!Array.isArray(result) || result.length !== 1 || typeof result[0]?.consumed !== "boolean") {
    throw new Error("INVALID_CHECKOUT_ADMISSION_RESULT");
  }
  if (!result[0].consumed) return { outcome: "GENERATION_MISSING" };
  return { outcome: "ALLOW", value: await input.apply(tx) };
}
