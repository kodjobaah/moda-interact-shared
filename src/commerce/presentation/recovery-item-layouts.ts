import { createInternationalizationRuntime } from "../../internationalization.js";
import type { ModaSupportedLanguageTag } from "../../internationalization.js";
import type { CommerceReplyProductPair, RecoveryReplyLayouts } from "../selection.js";
import { buildReplyCandidates } from "./candidates.js";
import { productFactMessages } from "./fact-messages.js";
import { renderCommerceProductFacts, type CommerceProductFact } from "./facts.js";
import { recommendationMessage, recommendationMessages } from "./messages.js";
import { formatObservedMoney } from "./money.js";
import { renderProductOptionFacts, type CommerceOptionFact } from "./options.js";
import { renderRecommendationReply, type RenderRecommendationProduct } from "./render.js";
import type { output } from "zod";
import type { CommerceVerifiedPresentationSchema } from "./schemas.js";

const purchaseAvailability: Record<ModaSupportedLanguageTag, readonly [string, string]> = {
  "zh-Hans": ["可购买", "无法购买"],
  "zh-Hant": ["可購買", "無法購買"],
  cs: ["Lze zakoupit", "Nelze zakoupit"],
  da: ["Kan købes", "Kan ikke købes"],
  de: ["Kaufbar", "Derzeit nicht kaufbar"],
  en: ["Available to buy", "Unavailable to buy"],
  es: ["Disponible para comprar", "No disponible para comprar"],
  fi: ["Ostettavissa", "Ei ostettavissa"],
  fr: ["Disponible à l’achat", "Indisponible à l’achat"],
  it: ["Disponibile per l’acquisto", "Non disponibile per l’acquisto"],
  ja: ["購入可能", "購入できません"],
  ko: ["구매 가능", "구매 불가"],
  nb: ["Kan kjøpes", "Kan ikke kjøpes"],
  nl: ["Verkrijgbaar", "Niet verkrijgbaar"],
  pl: ["Można kupić", "Nie można kupić"],
  "pt-BR": ["Disponível para compra", "Indisponível para compra"],
  "pt-PT": ["Disponível para compra", "Indisponível para compra"],
  sv: ["Kan köpas", "Kan inte köpas"],
  th: ["ซื้อได้", "ไม่สามารถซื้อได้"],
  tr: ["Satın alınabilir", "Satın alınamaz"],
};

type ReplyItem = {
  title: string;
  facts?: CommerceProductFact;
  options?: CommerceOptionFact;
  recommendations: RenderRecommendationProduct[];
};

/** Join only host-verified sections by exact identity before choosing the layout. */
export function renderRecoveryReplyItems(
  presentation: output<typeof CommerceVerifiedPresentationSchema>,
  layouts: RecoveryReplyLayouts,
): readonly string[] | null {
  if (presentation.products.length && !presentation.recommendationPairs) return null;
  const items = new Map<string, ReplyItem>();
  const itemFor = ({ productId, variantId }: CommerceReplyProductPair, title: string) => {
    const key = JSON.stringify([productId, variantId]);
    const existing = items.get(key);
    if (existing) return existing;
    const item: ReplyItem = { title, recommendations: [] };
    items.set(key, item);
    return item;
  };
  for (const facts of presentation.productFacts ?? []) itemFor(facts, facts.title).facts = facts;
  for (const options of presentation.optionFacts) itemFor(options, options.title).options = options;
  for (const [index, pair] of (presentation.recommendationPairs ?? []).entries()) {
    const recommendation = presentation.products[index];
    if (recommendation) itemFor(pair, recommendation.title).recommendations.push(recommendation);
  }
  if (!items.size) return null;

  const { locale, storeUrl, requiresShipping, policyUrl, includeNoVerifiedOffer } = presentation;
  const runtime = createInternationalizationRuntime({ locale, catalogue: recommendationMessages[locale] });
  const introductions = renderRecommendationReply({
    locale,
    storeUrl,
    requiresShipping,
    policyUrl,
    disposition: presentation.disposition === "OUT_OF_SCOPE_REDIRECT" ||
      presentation.disposition === "SHIPPING_INFORMATION_UNVERIFIED"
      ? presentation.disposition
      : "STANDARD",
    includeStoreFallback: false,
  });

  const body = (compact: boolean) => {
    const cards = [...items.values()].map((item, index) => {
      const lines: string[] = [];
      if (item.facts) {
        const { available, currentPrice, currency } = item.facts;
        if (available !== undefined) lines.push(purchaseAvailability[locale][available ? 0 : 1]);
        if (currentPrice && currency) {
          const price = formatObservedMoney(currentPrice, currency, runtime);
          if (price) lines.push(recommendationMessage(locale, "currentPrice", { price }));
        }
        lines.push(renderCommerceProductFacts([item.facts], locale, {
          heading: false,
          includeOptions: !item.options,
          compact,
          showMissingDetails: !lines.length && item.facts.stock.status !== "KNOWN",
        }));
      }
      if (item.options) lines.push(renderProductOptionFacts([item.options], locale, false));
      const offers = item.recommendations.map((recommendation) =>
        renderRecommendationReply({
          locale,
          storeUrl,
          disposition: "STANDARD",
          products: [recommendation],
          includeProductHeadings: false,
          includeProductLinks: !compact,
        }),
      );
      const title = item.title.replace(/[\r\n]+/g, " ");
      const heading = items.size === 1
        ? layouts.singleItemHeading === "BOLD" ? `*${title}*` : title
        : `${layouts.multipleItemMarkers === "NUMBERED" ? `${runtime.formatNumber(index + 1)}.` : "•"} ${title}`;
      const verifiedFacts = [...new Set(lines.flatMap((line) => line.split("\n")).filter(Boolean))];
      const recommendationBlocks = [...new Set(offers.filter(Boolean))]
        .map((offer) => offer.split("\n").filter((line) => !verifiedFacts.includes(line)).join("\n"))
        .filter(Boolean);
      return [[heading, ...verifiedFacts].join("\n"), ...recommendationBlocks].join("\n\n");
    });
    return [
      introductions,
      ...cards,
      ...(includeNoVerifiedOffer ? [recommendationMessage(locale, "noVerifiedOffer")] : []),
    ].filter(Boolean).join("\n\n");
  };
  const fullBody = body(false);
  const compactBody = body(true);
  return buildReplyCandidates({
    fullBody,
    minimalBody: compactBody === fullBody
      ? compactBody
      : `${compactBody}\n\n${productFactMessages[locale][1]}`,
  });
}
