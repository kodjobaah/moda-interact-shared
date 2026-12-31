import type { CommerceDiscountDetails } from "../schemas.js";
import { recoveryReplyOfferFromFacts } from "../presentation/recovery-reply-fallback.js";
import { selectInitialOutreachOffers } from "./combinations.js";
import type {
  InitialOutreachEvaluationInput,
  InitialOutreachPorts,
  OfferDecision,
} from "./contracts.js";
import {
  evaluatePurchaseDiscount,
  requiresCheckoutValidation,
  type DiscountEvaluationPurchase,
  type ObservedDiscount,
} from "./eligibility.js";
import type { OutreachExecution } from "./evaluation-execution.js";
import { discoverModelOffers, type CandidateDetailsResult } from "./model-offer-discovery.js";
import { decimalToMinorUnits } from "./money.js";
import { InvalidInitialOutreachOfferRequest } from "./offer-request-diagnostic.js";
import { OutreachRefusal, type reconcileLines } from "./reconcile.js";

type ReconciledBasket = ReturnType<typeof reconcileLines>;
type Offer = CommerceDiscountDetails["offer"];

export const noOffer = (
  reasonCode: string,
  discoveryIncomplete = false,
): OfferDecision => ({
  kind: "NO_VERIFIED_OFFER",
  reasonCode,
  discoveryIncomplete,
});

function offerFacts(details: CommerceDiscountDetails): string {
  const { observedAt, ...facts } = details.facts;
  return JSON.stringify({ ...details, facts });
}

export function createOutreachOfferEvaluation(
  input: InitialOutreachEvaluationInput,
  ports: Pick<InitialOutreachPorts, "now">,
  execution: OutreachExecution,
) {
  const observed = new Map<string, ObservedDiscount>();
  const unavailableCandidates = new Set<string>();

  async function readDetails(
    purchase: DiscountEvaluationPurchase,
    id: string,
    option: Offer | null,
  ): Promise<CommerceDiscountDetails | null> {
    const output = await execution.tool("commerce_get_discount_details", {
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
  async function readCandidateDetails(
    purchase: DiscountEvaluationPurchase,
    id: string,
    option: Offer | null,
  ): Promise<CandidateDetailsResult> {
    try {
      const details = await readDetails(purchase, id, option);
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
      execution.check();
      unavailableCandidates.add(id);
      return {
        status: "ERROR" as const,
        code: error.code === "DEADLINE" ? "DEADLINE" : "UNAVAILABLE",
        retryable: false,
      };
    }
  }

  function choose(
    purchase: DiscountEvaluationPurchase,
    reconciled: ReconciledBasket,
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

  async function select(
    purchase: DiscountEvaluationPurchase,
    reconciled: ReconciledBasket,
  ): Promise<OfferDecision> {
    if (input.policy.mode === "FIXED") {
      for (const id of input.policy.authorisedDiscountIds)
        await readCandidateDetails(purchase, id, null);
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
      return choose(
        purchase,
        reconciled,
        ranked.map((candidate) => candidate.id),
        unavailableCandidates.size > 0,
      );
    }

    try {
      const { proposedOfferIds, discoveryIncomplete } = await discoverModelOffers(
        input,
        reconciled.lines,
        execution,
        {
          observed,
          unavailableCandidates,
          readCandidateDetails: (id, option) => readCandidateDetails(purchase, id, option),
        },
      );
      return choose(purchase, reconciled, proposedOfferIds, discoveryIncomplete);
    } catch (error) {
      if (!(error instanceof InvalidInitialOutreachOfferRequest)) throw error;
      execution.check();
      const omittedVerifiedOfferIds = [...observed]
        .filter(([id, { eligibility }]) =>
          eligibility.verdict === "SUPPORTED" && !unavailableCandidates.has(id),
        )
        .map(([id]) => id)
        .sort();
      execution.log({
        reasonCode: "INVALID_RESULT",
        toolName: error.toolName,
        offerRequest: { ...error.diagnostic, omittedVerifiedOfferIds },
      });
      // Discard all model-selected offers. The normal product revalidation
      // still runs within the original deadline and remote-call budget.
      return noOffer("INVALID_OFFER_REQUEST", true);
    }
  }

  function reselectForPartialBasket(
    purchase: DiscountEvaluationPurchase,
    reconciled: ReconciledBasket,
    decision: OfferDecision,
  ): OfferDecision {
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
      return choose(
        purchase,
        reconciled,
        [...new Set([...decision.group.offerIds, ...observed.keys()])],
        decision.discoveryIncomplete,
      );
    return decision;
  }

  async function verifySelected(
    purchase: DiscountEvaluationPurchase,
    decision: Extract<OfferDecision, { kind: "CHECKOUT_DISCOUNT" }>,
  ) {
    for (const m of decision.members) {
      const old = observed.get(m.offerId)!;
      const details = await readDetails(purchase, m.offerId, old.offer);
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
  }

  return { select, reselectForPartialBasket, verifySelected };
}
