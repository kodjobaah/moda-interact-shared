import {
  ShopifyWhatsAppConsentSyncJobV1Schema,
  type ShopifyWhatsAppConsentSyncJobV1,
} from "./whatsapp-consent-sync.schema.js";
import { createHash } from "node:crypto";

export {
  ShopifyOfflineTokenError,
  createShopifyOfflineTokenProvider,
  type ShopifyOfflineTokenErrorCode,
  type ShopifyOfflineRefreshEvent,
  type ShopifyOfflineDatabase,
  type ShopifyOfflineTransaction,
  type ShopifyOfflineSessionDelegate,
  type ShopifyOfflineSessionRecord,
  type ShopifyOfflineSessionWhere,
  type ShopifyOfflineSessionScalarWhere,
  type ShopifyOfflineSessionUniqueWhere,
  type ShopifyOfflineSessionSelect,
  type ShopifyOfflineSessionData,
  type ShopifyOfflineSessionCreateData,
  type ShopifyOfflineStringFilter,
  type ShopifyOfflineBooleanFilter,
  type ShopifyOfflineNullableStringFilter,
  type ShopifyOfflineNullableBooleanFilter,
  type ShopifyOfflineDateFilter,
  type ShopifyOfflineBigIntFilter,
  type ShopifyOfflineShopRecord,
  type OfflineCredentialSnapshot,
  type LockedSessionContext,
  type SdkInstallationSessionContext,
  type ShopifyOfflineTokenProvider,
} from "./offline-token-provider.js";
export {
  ShopifyOAuthConfigurationError,
  readShopifyOAuthConfiguration,
  type ShopifyOAuthConfigurationErrorCode,
  type ShopifyOAuthConfigurationPrisma,
  type ShopifyOAuthConfigurationRow,
  type ShopifyOAuthCredentials,
} from "./oauth-configuration.js";

function createShopifyWebhookJobDigest(
  prefix: string,
  first: string,
  second: string,
): string {
  if (typeof first !== "string" || first.length === 0) {
    throw new Error(`${prefix}: first input must be a non-empty string`);
  }

  if (typeof second !== "string" || second.length === 0) {
    throw new Error(`${prefix}: second input must be a non-empty string`);
  }

  const digest = createHash("sha256")
    .update(`${first}:${second}`)
    .digest("hex");
  return `${prefix}-${digest}`;
}

/**
 * Legacy webhook delivery job id used by earlier receipt/outbox flows.
 * Prefer the resource-scoped helpers below for current queue publication.
 */
export function createShopifyWebhookJobId(
  appKey: string,
  deliveryId: string,
): string {
  return createShopifyWebhookJobDigest("shopify", appKey, deliveryId);
}

export function createShopifyCheckoutJobId(
  shopId: string,
  checkoutToken: string,
): string {
  return createShopifyWebhookJobDigest("checkout", shopId, checkoutToken);
}

export function createShopifyOrderJobId(
  shopId: string,
  orderGid: string,
): string {
  return createShopifyWebhookJobDigest("order-created", shopId, orderGid);
}

export function createPendingRecoveryCandidateJobId(
  shopId: string,
  checkoutToken: string,
): string {
  return createShopifyWebhookJobDigest(
    "pending-recovery",
    shopId,
    checkoutToken,
  );
}

export function createShopifyDiscountSyncJobId(event: {
  shopId: string;
  reason:
    | "SUBSCRIPTION_ACTIVATED"
    | "REINSTALL_RECONCILED"
    | "SCOPES_UPDATED"
    | "ADMIN_REQUESTED"
    | "DISCOUNT_WEBHOOK";
  requestedAt: string;
  deliveryId?: string | null;
}): string {
  if (typeof event.shopId !== "string" || event.shopId.trim().length === 0) {
    throw new Error(
      "createShopifyDiscountSyncJobId: shopId must be a non-empty string",
    );
  }

  if (event.reason === "DISCOUNT_WEBHOOK") {
    if (
      typeof event.deliveryId !== "string" ||
      event.deliveryId.trim().length === 0
    ) {
      throw new Error(
        "createShopifyDiscountSyncJobId: deliveryId is required for DISCOUNT_WEBHOOK",
      );
    }
    return createShopifyWebhookJobDigest(
      "discount-sync",
      event.shopId,
      event.deliveryId,
    );
  }

  if (
    typeof event.requestedAt !== "string" ||
    event.requestedAt.trim().length === 0
  ) {
    throw new Error(
      "createShopifyDiscountSyncJobId: requestedAt must be a non-empty ISO datetime string",
    );
  }

  return createShopifyWebhookJobDigest(
    "discount-sync",
    `${event.shopId}:${event.reason}`,
    event.requestedAt,
  );
}

/**
 * One deduplication identity per authenticated shop + webhook delivery.
 * Length-safe JSON tuple serialization avoids `a:b` vs `a`/`b:c` collisions;
 * the job ID never reveals the customer ID, delivery ID or phone.
 */
export function createShopifyWhatsAppConsentSyncJobId(
  input: ShopifyWhatsAppConsentSyncJobV1,
): string {
  const job = ShopifyWhatsAppConsentSyncJobV1Schema.parse(input);
  const digest = createHash("sha256")
    .update(JSON.stringify([job.shopId, job.deliveryId]))
    .digest("hex");
  return `shopify-whatsapp-consent-sync-${digest}`;
}
