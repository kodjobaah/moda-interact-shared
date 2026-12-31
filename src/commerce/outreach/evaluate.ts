import type { CommerceProduct } from "../schemas.js";
import {
  InitialOutreachEvaluationInputSchema,
  InitialOutreachEvaluationResultSchema,
  type InitialOutreachEvaluationInput,
  type InitialOutreachEvaluationResult,
  type InitialOutreachPorts,
  type RefusalReason,
  type ToolActivity,
} from "./contracts.js";
import type { DiscountEvaluationPurchase } from "./eligibility.js";
import { createOutreachOfferEvaluation, noOffer } from "./evaluate-offers.js";
import {
  createOutreachExecution,
  jsonBytes,
  outreachRefusalReason,
  type OutreachEvaluationPosition,
} from "./evaluation-execution.js";
import { decimalToMinorUnits } from "./money.js";
import { readInitialOutreachProductBatches } from "./product-batches.js";
import {
  currentFacts,
  fingerprintInitialOutreachBasket,
  OutreachRefusal,
  productKey,
  reconcileLines,
} from "./reconcile.js";

const ITEM_READ_FAILURES = new Set<RefusalReason>([
  "PRODUCT_NOT_FOUND",
  "PRODUCT_UNAVAILABLE",
  "PRICE_UNAVAILABLE",
  "CURRENT_FACTS_CHANGED",
  "IDENTITY_MISMATCH",
  "INVALID_RESULT",
  "PROVIDER_UNAVAILABLE",
]);

/** One implementation for production and preview. Ports must authenticate every call. No retries. */
export async function evaluateInitialOutreach(
  raw: InitialOutreachEvaluationInput,
  ports: InitialOutreachPorts,
): Promise<InitialOutreachEvaluationResult> {
  let input: InitialOutreachEvaluationInput;
  const identity = (key: "runId" | "shopId") => {
    const v = raw && typeof raw === "object" ? raw[key] : null;
    return typeof v === "string" && v.trim() && v.length <= 191
      ? v.trim()
      : "invalid";
  };
  const activity: ToolActivity[] = [];
  let basketVerification: Extract<
    InitialOutreachEvaluationResult,
    { kind: "refused" }
  >["basketVerification"];
  let firstBasketFailure: { lineKey: string; error: unknown } | undefined;
  const position: OutreachEvaluationPosition = { stage: "INPUT", lineKey: null };
  const refuse = (
    reasonCode: RefusalReason,
  ): InitialOutreachEvaluationResult => ({
    kind: "refused",
    schemaVersion: 1,
    runId: identity("runId"),
    shopId: identity("shopId"),
    stage: position.stage,
    reasonCode,
    lineKey: position.lineKey,
    ...(basketVerification && ITEM_READ_FAILURES.has(reasonCode)
      ? { basketVerification }
      : {}),
    toolActivity: activity,
  });
  try {
    input = InitialOutreachEvaluationInputSchema.parse(raw);
  } catch (error) {
    try {
      ports.log(
        {
          stage: position.stage,
          runId: identity("runId"),
          shopId: identity("shopId"),
          reasonCode: "INPUT_INVALID",
          lineKey: position.lineKey,
          toolName: null,
          durationMs: 0,
        },
        error,
      );
    } catch {
      /* Diagnostic sinks cannot change evaluation outcomes. */
    }
    return refuse("INPUT_INVALID");
  }
  const execution = createOutreachExecution(input, ports, position, activity);
  const offers = createOutreachOfferEvaluation(input, ports, execution);
  const distinct = input.checkout.lines.filter(
    (l, index, all) =>
      all.findIndex((other) => productKey(l) === productKey(other)) === index,
  );
  async function readProducts(
    revalidation = false,
    previous?: ReadonlyMap<string, CommerceProduct>,
  ): Promise<Map<string, CommerceProduct>> {
    const products = await readInitialOutreachProductBatches(
      previous ? distinct.filter((line) => previous.has(productKey(line))) : distinct,
      async (line) => {
        try {
          const { product } = await execution.tool(
            "commerce_get_product",
            { productId: line.productId, variantId: line.variantId },
            line.lineKey,
          );
          if (!product)
            throw new OutreachRefusal(
              revalidation ? "CURRENT_FACTS_CHANGED" : "PRODUCT_NOT_FOUND",
            );
          if (
            product.productId !== line.productId ||
            product.variantId !== line.variantId
          )
            throw new OutreachRefusal("IDENTITY_MISMATCH");
          const at = Date.parse(product.observedAt);
          if (at < execution.start || at > ports.now().getTime())
            throw new OutreachRefusal("INVALID_RESULT");
          if (product.available !== true && !revalidation)
            throw new OutreachRefusal("PRODUCT_UNAVAILABLE");
          if (product.unitPrice === null && !revalidation)
            throw new OutreachRefusal("PRICE_UNAVAILABLE");
          const original = previous?.get(productKey(line));
          if (original && currentFacts(original) !== currentFacts(product))
            throw new OutreachRefusal("CURRENT_FACTS_CHANGED");
          return { kind: "read" as const, key: productKey(line), product };
        } catch (error) {
          const reasonCode = outreachRefusalReason(error);
          if (!ITEM_READ_FAILURES.has(reasonCode)) throw error;
          return { kind: "failed" as const, lineKey: line.lineKey, reasonCode, error };
        }
      },
      (line) => {
        position.lineKey = line.lineKey;
      },
    );
    const available = products.filter((outcome) => outcome.kind === "read");
    const failures = products.filter((outcome) => outcome.kind === "failed");
    firstBasketFailure ??= failures[0];
    if (firstBasketFailure) {
      basketVerification = {
        verifiedProductCount: available.length,
        failedLines: [
          ...(basketVerification?.failedLines ?? []),
          ...failures.map(({ lineKey, reasonCode }) => ({ lineKey, reasonCode })),
        ],
        verifiedImages: available.flatMap(({ product: { productId, variantId, imageUrl } }) =>
          imageUrl ? [{ productId, variantId, imageUrl }] : [],
        ),
      };
    }
    if (!available.length) refusePartialBasket();
    return new Map(available.map(({ key, product }) => [key, product]));
  }
  function refusePartialBasket(): never {
    if (!firstBasketFailure) throw new OutreachRefusal("INVALID_RESULT");
    position.lineKey = firstBasketFailure.lineKey;
    throw firstBasketFailure.error;
  }
  const reconcileVerified = (products: Map<string, CommerceProduct>) =>
    reconcileLines(
      {
        ...input,
        checkout: {
          ...input.checkout,
          lines: input.checkout.lines.filter((line) => products.has(productKey(line))),
        },
      },
      products,
    );
  function isVerifiedSaleItem(product: CommerceProduct): boolean | null {
    const evidence = product.saleEvidence;
    if (evidence?.regularPrice == null || evidence.salePrice == null) return null;
    const observedAt = Date.parse(evidence.observedAt);
    if (!(observedAt >= execution.start && observedAt <= ports.now().getTime()))
      return null;
    const sale = decimalToMinorUnits(evidence.salePrice, input.checkout.currency);
    const regular = decimalToMinorUnits(evidence.regularPrice, input.checkout.currency);
    return sale !== null && regular !== null ? sale < regular : null;
  }
  try {
    execution.check();
    execution.log();
    position.stage = "PRODUCT_READ";
    const products = await readProducts();
    if (basketVerification && input.policy.mode === "NONE") refusePartialBasket();
    position.stage = "RECONCILE";
    execution.log();
    let reconciled = reconcileVerified(products);
    position.stage = "OFFER_SELECT";
    execution.log();
    let purchase: DiscountEvaluationPurchase = {
      provider: input.platform,
      partialBasket: Boolean(basketVerification),
      mode: input.policy.mode,
      authorisedDiscountIds: input.policy.authorisedDiscountIds,
      currency: input.checkout.currency,
      currentMerchandiseSubtotal: reconciled.currentMerchandiseSubtotal,
      lines: reconciled.lines.map((l) => ({
        lineKey: l.lineKey,
        productId: l.productId,
        variantId: l.variantId,
        categoryIds: l.currentProduct.categoryIds ?? null,
        collectionIds: l.currentProduct.collectionIds ?? null,
        isSaleItem: isVerifiedSaleItem(l.currentProduct),
        quantity: l.quantity,
        unitPrice: l.currentProduct.unitPrice,
      })),
    };

    let decision =
      input.policy.mode === "NONE"
        ? noOffer("POLICY_NONE")
        : await offers.select(purchase, reconciled);
    position.stage = "REVALIDATE";
    execution.log();
    const rechecked = await readProducts(true, products);
    if (rechecked.size !== products.size) {
      reconciled = reconcileVerified(rechecked);
      const liveKeys = new Set(reconciled.lines.map((line) => line.lineKey));
      purchase = {
        ...purchase,
        partialBasket: true,
        currentMerchandiseSubtotal: reconciled.currentMerchandiseSubtotal,
        lines: purchase.lines.filter((line) => liveKeys.has(line.lineKey)),
      };
      decision = offers.reselectForPartialBasket(purchase, reconciled, decision);
    }
    if (basketVerification && decision.kind !== "CHECKOUT_DISCOUNT")
      refusePartialBasket();
    if (decision.kind === "CHECKOUT_DISCOUNT")
      await offers.verifySelected(purchase, decision);
    execution.check();
    position.stage = "COMPLETE";
    const result = {
      kind: "ready" as const,
      schemaVersion: 1 as const,
      runId: input.runId,
      shopId: input.shopId,
      basketFingerprint: fingerprintInitialOutreachBasket(input),
      evaluatedAt: ports.now().toISOString(),
      ...reconciled,
      offerDecision: decision,
      ...(basketVerification ? { basketVerification } : {}),
      toolActivity: activity,
    };
    if (jsonBytes(result) > 524288) throw new OutreachRefusal("RESULT_TOO_LARGE");
    const parsed = InitialOutreachEvaluationResultSchema.parse(result);
    execution.log();
    // Fence after construction, validation and the last host callback. No callbacks follow.
    execution.check();
    return parsed;
  } catch (e) {
    const code = execution.failureReason(e);
    execution.log({ reasonCode: code, sourceError: e });
    return refuse(code);
  }
}
export const evaluateInitialOutreachPreview = evaluateInitialOutreach;
