import {
  resolveModaConfigurationLocale,
  type ModaSupportedLanguageTag,
} from "../../internationalization.js";

const shopLabels: Record<ModaSupportedLanguageTag, string> = {
  cs: "Obchod",
  da: "Butik",
  de: "Shop",
  en: "Shop",
  es: "Tienda",
  fi: "Kauppa",
  fr: "Boutique",
  it: "Negozio",
  ja: "ショップ",
  ko: "쇼핑몰",
  nb: "Butikk",
  nl: "Winkel",
  pl: "Sklep",
  "pt-BR": "Loja",
  "pt-PT": "Loja",
  sv: "Butik",
  th: "ร้านค้า",
  tr: "Mağaza",
  "zh-Hans": "店铺",
  "zh-Hant": "商店",
};

const checkoutButtonLabels: Record<ModaSupportedLanguageTag, string> = {
  cs: "Přejít k pokladně",
  da: "Gå til kassen",
  de: "Zur Kasse",
  en: "Return to checkout",
  es: "Volver al pago",
  fi: "Siirry kassalle",
  fr: "Reprendre l’achat",
  it: "Torna al checkout",
  ja: "お会計に戻る",
  ko: "결제로 돌아가기",
  nb: "Gå til kassen",
  nl: "Verder afrekenen",
  pl: "Przejdź do kasy",
  "pt-BR": "Voltar ao checkout",
  "pt-PT": "Voltar ao pagamento",
  sv: "Till kassan",
  th: "ไปที่หน้าชำระเงิน",
  tr: "Ödemeye dön",
  "zh-Hans": "返回结账",
  "zh-Hant": "返回結帳",
};

export function recoveryReplyLinkLabels(locale: string) {
  const language = resolveModaConfigurationLocale(locale);
  const checkoutButton = checkoutButtonLabels[language];
  return {
    shop: shopLabels[language],
    checkout: language === "en" ? "Return to your checkout" : checkoutButton,
    checkoutButton,
  };
}
