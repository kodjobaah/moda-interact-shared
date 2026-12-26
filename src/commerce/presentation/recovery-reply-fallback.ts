import type { ModaSupportedLanguageTag } from "../../internationalization.js";
import { formatWholeCheckoutItemsSummary } from "./recovery-basket-summary.js";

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
export function prepareRecoveryReplyFallback(input: {
  languageTag: string;
  lineItems: unknown;
  acknowledgementOnly?: boolean;
}): { replyText: string; includesSavedBasket: boolean } | null {
  const language = input.languageTag as ModaSupportedLanguageTag;
  const copy = RECOVERY_REPLY_FAILURE_COPY[language];
  if (typeof copy !== "string") return null;
  const basket = input.acknowledgementOnly
    ? null
    : formatWholeCheckoutItemsSummary(input.lineItems, language);
  return {
    replyText: basket
      ? `${copy}\n\n${SAVED_BASKET_LABEL[language]}\n${basket}`
      : copy,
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

export function isRecoverableRecoveryRunnerFailure(
  code: string,
  reasonCode?: string,
): boolean {
  return (
    ["INVALID_FINAL", "BUDGET_EXHAUSTED", "DEADLINE", "UNAVAILABLE"].includes(code) &&
    !/DENIED|CANCEL|STALE|AUTHORIZ|LEASE/u.test(reasonCode ?? "")
  );
}
