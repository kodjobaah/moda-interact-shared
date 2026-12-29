import { z } from "zod";
import type { ModaSupportedLanguageTag } from "../../internationalization.js";
import type { CommerceDiscountConditionFacts } from "../schemas.js";
import type { CommerceFinalResponse } from "../response.js";
import {
  formatCheckoutItemsSummary,
  formatWholeCheckoutItemsSummary,
} from "./recovery-basket-summary.js";

// Application-owned copy. The locale is the selected saved common locale, never
// a failed model's language guess. Entries describe a historical saved snapshot.
export const RECOVERY_REPLY_FAILURE_COPY: Readonly<Record<ModaSupportedLanguageTag, string>> =
  {
    en: "Unfortunately, I’m unable to answer your question right now.",
    fr: "Malheureusement, je ne peux pas répondre à votre question pour le moment.",
    de: "Leider kann ich Ihre Frage gerade nicht beantworten.",
    es: "Lamentablemente, no puedo responder a tu pregunta en este momento.",
    it: "Purtroppo non riesco a rispondere alla tua domanda in questo momento.",
    nl: "Helaas kan ik je vraag momenteel niet beantwoorden.",
    da: "Desværre kan jeg ikke besvare dit spørgsmål lige nu.",
    fi: "Valitettavasti en voi vastata kysymykseesi juuri nyt.",
    nb: "Dessverre kan jeg ikke svare på spørsmålet ditt akkurat nå.",
    sv: "Tyvärr kan jag inte besvara din fråga just nu.",
    cs: "Bohužel teď nemohu odpovědět na vaši otázku.",
    pl: "Niestety nie mogę teraz odpowiedzieć na Twoje pytanie.",
    "pt-BR": "Infelizmente, não consigo responder à sua pergunta agora.",
    "pt-PT":
      "Infelizmente, não consigo responder à sua pergunta neste momento.",
    tr: "Ne yazık ki şu anda sorunuzu yanıtlayamıyorum.",
    ja: "申し訳ありませんが、現在ご質問にお答えできません。",
    ko: "죄송하지만 지금은 질문에 답변할 수 없습니다.",
    "zh-Hans": "很抱歉，我现在无法回答您的问题。",
    "zh-Hant": "很抱歉，我現在無法回答您的問題。",
    th: "ขออภัย ขณะนี้ฉันไม่สามารถตอบคำถามของคุณได้",
  };
const SAVED_BASKET_LABEL: Readonly<Record<ModaSupportedLanguageTag, string>> = {
  en: "Saved basket snapshot",
  fr: "Panier enregistré",
  de: "Gespeicherter Warenkorb",
  es: "Carrito guardado",
  it: "Carrello salvato",
  nl: "Opgeslagen winkelmandje",
  da: "Gemt kurv",
  fi: "Tallennettu ostoskori",
  nb: "Lagret handlekurv",
  sv: "Sparad varukorg",
  cs: "Uložený košík",
  pl: "Zapisany koszyk",
  "pt-BR": "Carrinho salvo",
  "pt-PT": "Carrinho guardado",
  tr: "Kaydedilmiş sepet",
  ja: "保存されたカート",
  ko: "저장된 장바구니",
  "zh-Hans": "已保存的购物车快照",
  "zh-Hant": "已儲存的購物車快照",
  th: "ข้อมูลตะกร้าที่บันทึกไว้",
};

const offerText = z.string().trim().min(1).max(200).refine(
  (value) => !/[\p{Cc}\p{Cf}{}]/u.test(value),
);
export const RecoveryReplyOfferSchema = z.strictObject({
  code: offerText,
  description: offerText.optional(),
  endsAt: z.iso.datetime({ offset: true }).nullable().optional(),
  discount: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("PERCENTAGE"), value: z.number().positive().max(100) }),
    z.strictObject({
      kind: z.literal("FIXED_AMOUNT"),
      value: z.number().positive().finite(),
      currency: z.string().regex(/^[A-Z]{3}$/u),
    }),
  ]).optional(),
  items: z.array(offerText).max(3).optional(),
});
export type RecoveryReplyOffer = z.infer<typeof RecoveryReplyOfferSchema>;

export function shouldUseRecoveryReplyFallback(
  reply: Pick<CommerceFinalResponse, "answerKind" | "referralReason">,
): boolean {
  return reply.answerKind === "REFER_TO_STORE" && reply.referralReason !== "TOOL_REVOKED";
}

/** Project already evaluated offer facts. The fallback describes the reminder
 * and leaves current eligibility to checkout. */
export function recoveryReplyOfferFromFacts(input: {
  code: string | null;
  description: string;
  endsAt: string | null;
  facts: CommerceDiscountConditionFacts;
  hasVerifiedEligibility: boolean;
  items: readonly string[];
}): RecoveryReplyOffer | undefined {
  if (!input.code) return;
  const { facts } = input;
  const value = Number(facts.discountValue);
  const discount = value > 0 && Number.isFinite(value)
    ? facts.discountKind === "PERCENTAGE" && value <= 100
      ? { kind: "PERCENTAGE" as const, value }
      : facts.discountKind === "FIXED_AMOUNT" && facts.discountCurrency
        ? { kind: "FIXED_AMOUNT" as const, value, currency: facts.discountCurrency }
        : undefined
    : undefined;
  const items = discount && input.hasVerifiedEligibility && facts.completeness === "COMPLETE" &&
    facts.combination.discountClasses?.includes("PRODUCT")
    ? [...new Set(input.items.filter((item) => offerText.safeParse(item).success))].slice(0, 3)
    : [];
  const offer = RecoveryReplyOfferSchema.safeParse({
    code: input.code,
    ...(offerText.safeParse(input.description).success ? { description: input.description } : {}),
    endsAt: input.endsAt,
    ...(discount ? { discount } : {}),
    ...(items.length ? { items } : {}),
  });
  return offer.success ? offer.data : undefined;
}

const SAVED_OFFER_LABEL: Readonly<Record<ModaSupportedLanguageTag, string>> = {
  en: "Offer from your reminder (subject to checkout eligibility)",
  fr: "Offre de votre rappel (sous réserve d’éligibilité au paiement)",
  de: "Angebot aus Ihrer Erinnerung (vorbehaltlich der Prüfung beim Bezahlen)",
  es: "Oferta de tu recordatorio (sujeta a las condiciones al pagar)",
  it: "Offerta del promemoria (soggetta alle condizioni al pagamento)",
  nl: "Aanbieding uit je herinnering (onder voorbehoud bij het afrekenen)",
  da: "Tilbud fra din påmindelse (afhænger af betingelserne ved betaling)",
  fi: "Muistutuksesi tarjous (ehdot tarkistetaan kassalla)",
  nb: "Tilbud fra påminnelsen (vilkårene sjekkes i kassen)",
  sv: "Erbjudande från påminnelsen (villkoren kontrolleras i kassan)",
  cs: "Nabídka z připomenutí (podmínky se ověří při placení)",
  pl: "Oferta z przypomnienia (warunki są sprawdzane przy płatności)",
  "pt-BR": "Oferta do lembrete (sujeita às condições na finalização da compra)",
  "pt-PT": "Oferta do lembrete (sujeita às condições no checkout)",
  tr: "Hatırlatmanızdaki teklif (koşullar ödeme sırasında doğrulanır)",
  ja: "リマインダーの特典（購入手続き時に適用条件を確認）",
  ko: "알림의 혜택(결제 시 적용 조건 확인)",
  "zh-Hans": "提醒中的优惠（以结账时的适用条件为准）",
  "zh-Hant": "提醒中的優惠（以結帳時的適用條件為準）",
  th: "ข้อเสนอจากข้อความเตือน (ขึ้นอยู่กับเงื่อนไขเมื่อชำระเงิน)",
};

function describeOffer(offer: RecoveryReplyOffer, locale: string) {
  const { discount } = offer;
  const amount = discount?.kind === "PERCENTAGE"
    ? Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(discount.value / 100)
    : discount?.kind === "FIXED_AMOUNT"
      ? Intl.NumberFormat(locale, { style: "currency", currency: discount.currency }).format(discount.value)
      : undefined;
  const items = offer.items?.length ? new Intl.ListFormat(locale).format(offer.items) : undefined;
  return [items, amount ?? offer.description, offer.code]
    .filter((value, index, entries) => value && entries.indexOf(value) === index)
    .join(" · ");
}

export function prepareRecoveryReplyFallback(input: {
  languageTag: string;
  lineItems: unknown;
  acknowledgementOnly?: boolean;
  offers?: readonly RecoveryReplyOffer[];
  now?: number;
}): { replyText: string; includesSavedBasket: boolean } | null {
  const language = input.languageTag as ModaSupportedLanguageTag;
  const copy = RECOVERY_REPLY_FAILURE_COPY[language];
  if (typeof copy !== "string") return null;
  const basket = input.acknowledgementOnly
    ? null
    : formatWholeCheckoutItemsSummary(input.lineItems, language, true);
  const offers = basket
    ? (input.offers ?? []).slice(0, 3).flatMap((candidate) => {
        const offer = RecoveryReplyOfferSchema.safeParse(candidate);
        if (!offer.success || (offer.data.endsAt &&
            Date.parse(offer.data.endsAt) <= (input.now ?? Date.now()))) return [];
        return [describeOffer(offer.data, language)];
      })
    : [];
  const visibleBasket = basket && offers.length && basket.length > 2000
    ? formatCheckoutItemsSummary(input.lineItems, language)
    : basket;
  return {
    replyText: [
      copy,
      ...(visibleBasket ? [`${SAVED_BASKET_LABEL[language]}\n${visibleBasket}`] : []),
      ...(offers.length ? [`${SAVED_OFFER_LABEL[language]}\n${offers.join("\n")}`] : []),
    ].join("\n\n"),
    includesSavedBasket: Boolean(basket),
  };
}

/** Transient provider failures and an unavailable selected product carry no usable facts. */
export function isRecoveryReplyVerificationUnavailable(code: string): boolean {
  return [
    "DEADLINE",
    "BUDGET_EXHAUSTED",
    "UNAVAILABLE",
    "THROTTLED",
    "NOT_FOUND",
    "PRODUCT_NOT_FOUND",
    "VERIFICATION_UNAVAILABLE",
  ].includes(code);
}

/** Keep the generated response detached from publication of unverified facts. */
export function recoveryReplyTextOnlyEnvelope(reply: CommerceFinalResponse): CommerceFinalResponse {
  return { ...reply, details: {}, evidenceIds: [] };
}

export function isRecoverableRecoveryFactVerificationFailure(code: string): boolean {
  return isRecoveryReplyVerificationUnavailable(code) || [
    "UNOBSERVED_SELECTION",
    "MISSING_VERIFIED_PRODUCT_SELECTION",
    "PRODUCT_INVALID",
    "CURRENT_POLICY_UNAVAILABLE",
    "BASKET_ADMISSION_NOT_EVALUATED",
  ].includes(code);
}

export function isRecoverableRecoveryRunnerFailure(
  code: string,
  reasonCode?: string,
): boolean {
  return (
    ["INVALID_FINAL", "BUDGET_EXHAUSTED", "DEADLINE", "UNAVAILABLE"].includes(code) &&
    !/DENIED|CANCEL|STALE|AUTHORIZ|LEASE/u.test(reasonCode ?? "")
  );
}
