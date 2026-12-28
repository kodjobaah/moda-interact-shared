import { z } from "zod";
import { CommerceModelInvocationFailure } from "../runner/failure.js";
import { isNativeToolCallId } from "../runner/tool-transcript.js";
import { composeInitialOutreachInstructions } from "./instructions.js";
import {
  CommerceToolInputs,
  CommerceToolOutputs,
  type CommerceProduct,
} from "../schemas.js";
import {
  InitialOutreachEvaluationInputSchema,
  InitialOutreachEvaluationResultSchema,
  CheckoutChoiceSchema,
  type InitialOutreachEvaluationInput,
  type InitialOutreachEvaluationResult,
  type InitialOutreachPorts,
  type InitialOutreachToolCall,
  type ToolActivity,
  type OfferDecision,
  type RefusalReason,
} from "./contracts.js";
import {
  fingerprintInitialOutreachBasket,
  productKey,
  currentFacts,
  reconcileLines,
  OutreachRefusal,
} from "./reconcile.js";
import {
  evaluatePurchaseDiscount,
  requiresCheckoutValidation,
  type DiscountEvaluationPurchase,
  type ObservedDiscount,
} from "./eligibility.js";
import { decimalToMinorUnits } from "./money.js";
import { selectInitialOutreachOffers } from "./combinations.js";
import { readInitialOutreachProductBatches } from "./product-batches.js";
import { recoveryReplyOfferFromFacts } from "../presentation/recovery-reply-fallback.js";
import type {
  CommerceOfferSchema,
  CommerceDiscountDetailsSchema,
} from "../schemas.js";
type Offer = z.infer<typeof CommerceOfferSchema>;
type Details = z.infer<typeof CommerceDiscountDetailsSchema>;
type Stage =
  | "INPUT"
  | "PRODUCT_READ"
  | "RECONCILE"
  | "OFFER_SELECT"
  | "REVALIDATE"
  | "COMPLETE";
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8");
const ITEM_READ_FAILURES = new Set<RefusalReason>([
  "PRODUCT_NOT_FOUND",
  "PRODUCT_UNAVAILABLE",
  "PRICE_UNAVAILABLE",
  "CURRENT_FACTS_CHANGED",
  "IDENTITY_MISMATCH",
  "INVALID_RESULT",
  "PROVIDER_UNAVAILABLE",
]);
const noOffer = (
  reasonCode: string,
  discoveryIncomplete = false,
): OfferDecision => ({
  kind: "NO_VERIFIED_OFFER",
  reasonCode,
  discoveryIncomplete,
});
const ModelStepSchema = z.strictObject({
  // Each provider call is counted by attempt() against the evaluation budget.
  calls: z
    .array(
      z.strictObject({
        id: z.string().refine(isNativeToolCallId).optional(),
        name: z.string().min(1).max(128),
        arguments: z.unknown(),
      }),
    )
    .min(1),
  outputTokens: z.number().int().nonnegative().safe(),
  text: z.string().max(16000).optional(),
  providerSummary: z
    .strictObject({
      finishReason: z
        .enum(["stop", "length", "tool_calls", "content_filter", "other"])
        .optional(),
      reasoningTokens: z.number().int().nonnegative().safe().optional(),
      hasVisibleText: z.boolean(),
      hasReasoningBlocks: z.boolean(),
      contentKind: z.enum([
        "missing",
        "plain_text",
        "typed_blocks",
        "non_text_blocks",
      ]),
    })
    .optional(),
});
function offerFacts(d: Details): string {
  const { observedAt, ...facts } = d.facts;
  return JSON.stringify({ ...d, facts });
}
function errorReason(e: unknown): RefusalReason {
  if (
    e instanceof CommerceModelInvocationFailure &&
    e.diagnostic.stage === "model.invoke"
  )
    return "PROVIDER_UNAVAILABLE";
  if (e instanceof OutreachRefusal) return e.code;
  const code = e && typeof e === "object" && "code" in e ? e.code : null;
  if (
    code === "DENIED" ||
    code === "CANCELLED" ||
    code === "DEADLINE" ||
    code === "BUDGET_EXHAUSTED"
  )
    return code;
  if (
    code === "UNAVAILABLE" ||
    code === "PROVIDER_UNAVAILABLE" ||
    code === "THROTTLED"
  )
    return "PROVIDER_UNAVAILABLE";
  if (e instanceof Error && e.name === "AbortError") return "CANCELLED";
  if (e instanceof Error && e.name === "TimeoutError") return "DEADLINE";
  return "INVALID_RESULT";
}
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
  let stage: Stage = "INPUT",
    lineKey: string | null = null,
    steps = 0,
    tokens = 0,
    calls = 0;
  const refuse = (
    reasonCode: RefusalReason,
  ): InitialOutreachEvaluationResult => ({
    kind: "refused",
    schemaVersion: 1,
    runId: identity("runId"),
    shopId: identity("shopId"),
    stage,
    reasonCode,
    lineKey,
    ...(basketVerification && ITEM_READ_FAILURES.has(reasonCode) ? { basketVerification } : {}),
    toolActivity: activity,
  });
  try {
    if (bytes(raw) > 131072) return refuse("RESULT_TOO_LARGE");
    input = InitialOutreachEvaluationInputSchema.parse(raw);
  } catch (error) {
    try {
      ports.log(
        {
          stage,
          runId: identity("runId"),
          shopId: identity("shopId"),
          reasonCode: "INPUT_INVALID",
          lineKey,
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
  const start = ports.now().getTime(),
    expires = start + input.limits.deadlineMs;
  const deadline = new AbortController();
  const signal = AbortSignal.any([ports.signal, deadline.signal]);
  function check() {
    if (ports.signal.aborted) throw new OutreachRefusal("CANCELLED");
    const now = ports.now().getTime();
    // The clock is a host callback too: cancellation can arrive during it.
    if (ports.signal.aborted) throw new OutreachRefusal("CANCELLED");
    if (!Number.isFinite(start) || !Number.isFinite(now))
      throw new OutreachRefusal("INVALID_RESULT");
    if (now >= expires) deadline.abort();
    if (deadline.signal.aborted) throw new OutreachRefusal("DEADLINE");
  }
  function log(
    reasonCode: string | null = null,
    toolName: string | null = null,
    durationMs = 0,
    sourceError?: unknown,
    observedLine = lineKey,
  ) {
    try {
      ports.log(
        {
          stage,
          runId: input.runId,
          shopId: input.shopId,
          reasonCode,
          lineKey: observedLine,
          toolName,
          durationMs,
        },
        sourceError,
      );
    } catch {
      /* Diagnostic sinks cannot grant or deny commerce facts. */
    }
  }
  async function bounded<T>(run: () => Promise<T>): Promise<T> {
    check();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      return await Promise.race([
        Promise.resolve().then(run),
        new Promise<never>((_, reject) => {
          abort = () =>
            reject(
              new OutreachRefusal(ports.signal.aborted ? "CANCELLED" : "DEADLINE"),
            );
          signal.addEventListener("abort", abort, { once: true });
          timer = setTimeout(
            () => deadline.abort(),
            Math.min(2147483647, Math.max(0, expires - ports.now().getTime())),
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (abort) signal.removeEventListener("abort", abort);
    }
  }
  async function attempt<T>(
    toolName: string,
    run: () => Promise<T>,
    observedLine = lineKey,
  ): Promise<T> {
    check();
    if (bytes(activity) > 400000) throw new OutreachRefusal("RESULT_TOO_LARGE");
    if (calls >= input.limits.remoteCalls)
      throw new OutreachRefusal("BUDGET_EXHAUSTED");
    const callIndex = calls++;
    const began = ports.now().getTime();
    let errorCode: RefusalReason | null = null;
    let sourceError: unknown;
    try {
      const result = await bounded(run);
      check();
      return result;
    } catch (e) {
      sourceError = e;
      errorCode = ports.signal.aborted
        ? "CANCELLED"
        : ports.now().getTime() >= expires
          ? "DEADLINE"
          : errorReason(e);
      throw new OutreachRefusal(errorCode, undefined, { cause: e });
    } finally {
      const durationMs = Math.max(0, ports.now().getTime() - began);
      activity[callIndex] = {
        toolName,
        modelStep: steps,
        attempt: 1,
        status: errorCode ? "ERROR" : "OK",
        durationMs,
        errorCode,
      };
      log(errorCode, toolName, durationMs, sourceError, observedLine);
    }
  }
  async function tool<N extends InitialOutreachToolCall["name"]>(
    name: N,
    args: z.infer<(typeof CommerceToolInputs)[N]>,
    observedLine = lineKey,
  ): Promise<z.infer<(typeof CommerceToolOutputs)[N]>> {
    const arguments_ = CommerceToolInputs[name].parse(args);
    return attempt(
      name,
      async () => {
        const value = await ports.callTool({
          name,
          arguments: arguments_,
          runId: input.runId,
          shopId: input.shopId,
          platform: input.platform,
          signal,
        } as InitialOutreachToolCall);
        if (bytes(value) > 32768) throw new OutreachRefusal("RESULT_TOO_LARGE");
        const parsed = CommerceToolOutputs[name].parse(value);
        if ("outcome" in parsed)
          throw new OutreachRefusal("PROVIDER_UNAVAILABLE", parsed.reasonCode);
        return parsed as z.infer<(typeof CommerceToolOutputs)[N]>;
      },
      observedLine,
    );
  }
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
          const { product } = await tool(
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
          if (at < start || at > ports.now().getTime())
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
          const reasonCode = errorReason(error);
          if (!ITEM_READ_FAILURES.has(reasonCode)) throw error;
          return { kind: "failed" as const, lineKey: line.lineKey, reasonCode, error };
        }
      },
      (line) => {
        lineKey = line.lineKey;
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
    lineKey = firstBasketFailure.lineKey;
    throw firstBasketFailure.error;
  }
  const reconcileVerified = (products: Map<string, CommerceProduct>) =>
    reconcileLines({
      ...input,
      checkout: {
        ...input.checkout,
        lines: input.checkout.lines.filter((line) => products.has(productKey(line))),
      },
    }, products);
  try {
    check();
    log();
    stage = "PRODUCT_READ";
    const products = await readProducts();
    if (basketVerification && input.policy.mode === "NONE") refusePartialBasket();
    stage = "RECONCILE";
    log();
    let reconciled = reconcileVerified(products);
    stage = "OFFER_SELECT";
    log();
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
        isSaleItem:
          l.currentProduct.saleEvidence?.regularPrice != null &&
          l.currentProduct.saleEvidence.salePrice != null &&
          Date.parse(l.currentProduct.saleEvidence.observedAt) >= start &&
          Date.parse(l.currentProduct.saleEvidence.observedAt) <=
            ports.now().getTime()
            ? (() => {
                const sale = decimalToMinorUnits(
                    l.currentProduct.saleEvidence!.salePrice!,
                    input.checkout.currency,
                  ),
                  regular = decimalToMinorUnits(
                    l.currentProduct.saleEvidence!.regularPrice!,
                    input.checkout.currency,
                  );
                return sale !== null && regular !== null
                  ? sale < regular
                  : null;
              })()
            : null,
        quantity: l.quantity,
        unitPrice: l.currentProduct.unitPrice,
      })),
    };
    const observed = new Map<string, ObservedDiscount>(),
      options = new Map<string, Offer>();
    let incomplete = false;
    async function readDetails(
      id: string,
      option: Offer | null,
    ): Promise<Details | null> {
      const output = await tool("commerce_get_discount_details", {
        offerId: id,
      });
      if ("outcome" in output)
        throw new OutreachRefusal("PROVIDER_UNAVAILABLE");
      const details = output.details;
      if (
        details &&
        Date.parse(details.facts.observedAt) > ports.now().getTime()
      )
        throw new OutreachRefusal("INVALID_RESULT");
      if (details && details.offer.offerId !== id)
        throw new OutreachRefusal("IDENTITY_MISMATCH");
      if (details && details.facts.provider !== input.platform)
        throw new OutreachRefusal("IDENTITY_MISMATCH");
      if (details) {
        const offer = option ?? details.offer;
        const eligibility = evaluatePurchaseDiscount({
          purchase,
          offerFromOptions: offer,
          details,
          evaluatedAt: ports.now(),
          allowCheckoutValidation: true,
        });
        observed.set(id, { offer, details, eligibility });
      }
      return details;
    }
    const unavailableCandidates = new Set<string>();
    async function readCandidateDetails(id: string, option: Offer | null) {
      try {
        const details = await readDetails(id, option);
        unavailableCandidates.delete(id);
        return {
          status: "OK" as const,
          data: { details },
          renderedText: "Verified checkout discount details",
        };
      } catch (error) {
        if (
          !(error instanceof OutreachRefusal) ||
          !["PROVIDER_UNAVAILABLE", "DEADLINE"].includes(error.code)
        )
          throw error;
        check();
        unavailableCandidates.add(id);
        return {
          status: "ERROR" as const,
          code: error.code === "DEADLINE" ? "DEADLINE" : "UNAVAILABLE",
          retryable: false,
        };
      }
    }
    let decision: OfferDecision = noOffer("POLICY_NONE");
    if (input.policy.mode === "FIXED") {
      for (const id of input.policy.authorisedDiscountIds)
        await readCandidateDetails(id, null);
    } else if (input.policy.mode === "AI_BEST_APPLICABLE") {
      const history: unknown[] = [];
      let nextCursor: string | null = null;
      let optionsRead = false;
      const seen = new Set<string>();
      let choice: z.infer<typeof CheckoutChoiceSchema> | null = null;
      while (!choice) {
        if (
          steps >= input.limits.modelSteps ||
          tokens >= input.limits.outputTokens
        )
          throw new OutreachRefusal("BUDGET_EXHAUSTED");
        steps++;
        const step = ModelStepSchema.parse(
          await attempt("model.invoke", () =>
            ports.modelInvoker.invoke(
              {
                instructions: [
                  ...composeInitialOutreachInstructions({
                    platformInstructions: input.instructions.platformText,
                    merchantInstructions: input.instructions.merchantText,
                    publishedBehaviourPrompt: input.instructions.purposeText,
                  }),
                  "Only choose checkout discounts from current typed observations. Read discount details after listing. You may propose an active offer when basket applicability is unknown; checkout will validate it. Exclude offers known not to apply. Never search or select alternative products.",
                ],
                context: {
                  platform: input.platform,
                  mode: input.policy.mode,
                  lines: reconciled.lines,
                  merchantPreferences: input.instructions.merchantText,
                },
                history: [],
                messages: history,
                tools: [
                  ...(
                    [
                      "commerce_get_discount_options",
                      "commerce_get_discount_details",
                    ] as const
                  ).map((name) => ({
                    name,
                    description: "Read current checkout discount facts.",
                    inputSchema: z.toJSONSchema(CommerceToolInputs[name]),
                  })),
                  {
                    name: "submitInitialOutreachOffer",
                    description:
                      "Submit checkout-only identifiers for validation.",
                    inputSchema: z.toJSONSchema(CheckoutChoiceSchema),
                  },
                ],
                maxOutputTokens: input.limits.outputTokens - tokens,
              },
              signal,
            ),
          ),
        );
        tokens += step.outputTokens;
        if (tokens > input.limits.outputTokens)
          throw new OutreachRefusal("BUDGET_EXHAUSTED");
        for (const call of step.calls) {
          const rawChoice = call.arguments as {
            kind?: unknown;
          } | null;
          if (rawChoice?.kind === "ALTERNATIVE_PRODUCT_PROMOTION")
            throw new OutreachRefusal("OUTSIDE_CHECKOUT");
          if (call.name === "submitInitialOutreachOffer") {
            if (step.calls.length !== 1 || !optionsRead)
              throw new OutreachRefusal(
                "INVALID_RESULT",
                !optionsRead
                  ? "Model submitted before reading discount options"
                  : "Model submission was not the only call in its step",
              );
            choice = CheckoutChoiceSchema.parse(call.arguments);
            if (
              choice.kind === "NO_VERIFIED_OFFER" &&
              !incomplete &&
              options.size === 1 &&
              observed.size === 0
            ) {
              const option = options.values().next().value!;
              await readCandidateDetails(option.offerId, option);
            }
            break;
          }
          if (
            call.name !== "commerce_get_discount_options" &&
            call.name !== "commerce_get_discount_details"
          )
            throw new OutreachRefusal("OUTSIDE_CHECKOUT");
          const key = JSON.stringify([call.name, call.arguments]);
          if (seen.has(key))
            throw new OutreachRefusal(
              "INVALID_RESULT",
              "Repeated model tool call",
            );
          seen.add(key);
          if (call.name === "commerce_get_discount_options") {
            const args = CommerceToolInputs.commerce_get_discount_options.parse(
              call.arguments,
            );
            if (!optionsRead && args.cursor === "") args.cursor = null;
            if (
              args.cursor !== (optionsRead ? nextCursor : null) ||
              (optionsRead && nextCursor === null)
            )
              throw new OutreachRefusal("INVALID_RESULT");
            const output = await tool(call.name, args);
            if ("outcome" in output)
              throw new OutreachRefusal("PROVIDER_UNAVAILABLE");
            if (output.mode !== input.policy.mode)
              throw new OutreachRefusal("IDENTITY_MISMATCH");
            for (const offer of output.offers) {
              if (
                options.has(offer.offerId) &&
                JSON.stringify(options.get(offer.offerId)) !==
                  JSON.stringify(offer)
              )
                throw new OutreachRefusal("CURRENT_FACTS_CHANGED");
              options.set(offer.offerId, offer);
            }
            optionsRead = true;
            nextCursor = output.cursor ?? null;
            incomplete = output.truncated || nextCursor !== null;
            history.push({
              tool: call.name,
              result: {
                contractVersion: "commerce.v1",
                status: "OK",
                data: output,
                renderedText: "Verified checkout discount options",
              },
            });
          } else {
            if (
              step.calls.length === 1 &&
              !incomplete &&
              options.size === 1 &&
              call.arguments !== null &&
              typeof call.arguments === "object" &&
              !Array.isArray(call.arguments) &&
              Object.keys(call.arguments).length === 0
            ) {
              const option = options.values().next().value!;
              await readCandidateDetails(option.offerId, option);
              choice = {
                kind: "CHECKOUT_DISCOUNT",
                offerIds: [option.offerId],
              };
              break;
            }
            const args = CommerceToolInputs.commerce_get_discount_details.parse(
              call.arguments,
            );
            const option = options.get(args.offerId);
            if (!optionsRead || !option)
              throw new OutreachRefusal(
                "INVALID_RESULT",
                "Model requested discount details without a matching observed option",
              );
            const result = await readCandidateDetails(args.offerId, option);
            history.push({
              tool: call.name,
              result: {
                contractVersion: "commerce.v1",
                ...result,
              },
            });
          }
        }
        if (optionsRead && !incomplete && options.size === 0)
          choice = { kind: "NO_VERIFIED_OFFER" };
      }
      if (
        choice.kind === "CHECKOUT_DISCOUNT" &&
        choice.offerIds.some((id) => !options.has(id))
      )
        throw new OutreachRefusal("INVALID_RESULT");
      const availableChoices =
        choice.kind === "CHECKOUT_DISCOUNT"
          ? choice.offerIds.filter((id) => !unavailableCandidates.has(id))
          : [];
      decision = choose(
        availableChoices.length ||
          (choice.kind === "CHECKOUT_DISCOUNT" && !unavailableCandidates.size)
          ? availableChoices
          : [...observed.values()]
              .filter(
                (o) =>
                  o.eligibility.verdict === "SUPPORTED" ||
                  requiresCheckoutValidation(o.eligibility),
              )
              .map((o) => o.offer.offerId)
              .sort(),
        incomplete || unavailableCandidates.size > 0,
      );
    }
    function choose(
      ids: readonly string[],
      discoveryIncomplete: boolean,
    ): OfferDecision {
      if (purchase.partialBasket && ids.length) {
        const eligible = (id: string) => {
          const eligibility = observed.get(id)?.eligibility;
          return eligibility?.verdict === "SUPPORTED" && eligibility.eligibleLineKeys.length > 0;
        };
        const verified = ids.filter(eligible);
        ids = [...new Set([...verified, ...[...observed.keys()].filter(eligible)])];
      }
      if (!ids.length)
        return noOffer(
          input.policy.mode === "FIXED" &&
            input.policy.authorisedDiscountIds.length === 0
            ? "NO_AUTHORISED_DISCOUNTS"
            : "NO_APPLICABLE_OFFER",
          discoveryIncomplete,
        );
      const group = selectInitialOutreachOffers({
        candidates: [...observed.values()],
        proposedOfferIds: ids,
      });
      if (!group.offerIds.length)
        return noOffer(
          input.policy.mode === "FIXED" &&
            input.policy.authorisedDiscountIds.length === 0
            ? "NO_AUTHORISED_DISCOUNTS"
            : "NO_APPLICABLE_OFFER",
          discoveryIncomplete,
        );
      const members = group.offerIds
        .map((id) => observed.get(id)!)
        .map((o) => ({
          offerId: o.offer.offerId,
          providerDiscountId: o.details.providerDiscountId!,
          method: o.offer.method,
          code: o.offer.method === "CODE" ? o.offer.code : null,
          description: o.offer.title,
          replyOffer: recoveryReplyOfferFromFacts({
            code: o.offer.method === "CODE" ? o.offer.code : null,
            description: o.offer.title,
            endsAt: o.offer.endsAt,
            facts: o.details.facts,
            hasVerifiedEligibility: o.eligibility.verdict === "SUPPORTED",
            items: reconciled.lines
              .filter((line) => o.eligibility.eligibleLineKeys.includes(line.lineKey))
              .map((line) => line.currentProduct.title),
          }),
          eligibility: {
            ...o.eligibility,
            eligibleLineKeys: [...o.eligibility.eligibleLineKeys],
            reasonCodes: [...o.eligibility.reasonCodes],
          },
        }));
      return {
        kind: "CHECKOUT_DISCOUNT",
        offerSet: {
          schemaVersion: "moda.outreach.checkout-offers.v1",
          offers: members.map(
            ({ offerId, providerDiscountId, method, code }) => ({
              offerId,
              providerDiscountId,
              method,
              code,
            }),
          ),
        },
        members,
        group: {
          ...group,
          offerIds: [...group.offerIds],
          reasonCodes: [...group.reasonCodes],
        },
        discoveryIncomplete,
      };
    }
    if (input.policy.mode === "FIXED") {
      const subtotal = decimalToMinorUnits(
        reconciled.currentMerchandiseSubtotal.amountDecimal,
        input.checkout.currency,
      );
      const ranked = [...observed.values()]
        .filter(
          (candidate) =>
            candidate.eligibility.verdict === "SUPPORTED" ||
            requiresCheckoutValidation(candidate.eligibility),
        )
        .map((candidate) => {
          const facts = candidate.details.facts;
          // Only compare amounts proven for the entire order in this checkout currency.
          const isOrderAmount =
            facts.discountKind === "FIXED_AMOUNT" &&
            facts.discountCurrency === input.checkout.currency &&
            facts.targeting.kind === "ALL" &&
            facts.combination.discountClasses?.includes("ORDER");
          const amount =
            isOrderAmount && facts.discountValue !== null
              ? decimalToMinorUnits(
                  facts.discountValue,
                  input.checkout.currency,
                )
              : null;
          const saving =
            amount !== null && subtotal !== null
              ? amount < subtotal
                ? amount
                : subtotal
              : null;
          return { id: candidate.offer.offerId, saving };
        });
      ranked.sort((a, b) => {
        if (a.saving !== b.saving)
          return a.saving === null || (b.saving !== null && a.saving < b.saving)
            ? 1
            : -1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      decision = choose(
        ranked.map((candidate) => candidate.id),
        unavailableCandidates.size > 0,
      );
    }
    stage = "REVALIDATE";
    log();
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
      for (const [id, candidate] of observed)
        observed.set(id, {
          ...candidate,
          eligibility: evaluatePurchaseDiscount({
            purchase,
            offerFromOptions: candidate.offer,
            details: candidate.details,
            evaluatedAt: ports.now(),
          }),
        });
      if (decision.kind === "CHECKOUT_DISCOUNT")
        decision = choose(
          [...new Set([...decision.group.offerIds, ...observed.keys()])],
          decision.discoveryIncomplete,
        );
    }
    if (basketVerification && decision.kind !== "CHECKOUT_DISCOUNT")
      refusePartialBasket();
    if (decision.kind === "CHECKOUT_DISCOUNT")
      for (const m of decision.members) {
        const old = observed.get(m.offerId)!;
        const details = await readDetails(m.offerId, old.offer);
        if (
          !details ||
          offerFacts(details) !== offerFacts(old.details) ||
          observed.get(m.offerId)!.eligibility.verdict !==
            m.eligibility.verdict ||
          (m.eligibility.verdict === "UNVERIFIABLE" &&
            !requiresCheckoutValidation(observed.get(m.offerId)!.eligibility))
        )
          throw new OutreachRefusal("CURRENT_FACTS_CHANGED");
      }
    check();
    stage = "COMPLETE";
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
    if (bytes(result) > 524288) throw new OutreachRefusal("RESULT_TOO_LARGE");
    const parsed = InitialOutreachEvaluationResultSchema.parse(result);
    log();
    // Fence after construction, validation and the last host callback. No callbacks follow.
    check();
    return parsed;
  } catch (e) {
    const code = ports.signal.aborted
      ? "CANCELLED"
      : ports.now().getTime() >= expires
        ? "DEADLINE"
        : errorReason(e);
    log(code, null, 0, e);
    return refuse(code);
  }
}
export const evaluateInitialOutreachPreview = evaluateInitialOutreach;
