import type { ModaSupportedLanguageTag } from "../../internationalization.js";

export const catalogueLimitations: Record<
  ModaSupportedLanguageTag,
  readonly [link: string, stock: string]
> = {
  "zh-Hans": ["无法核实商品页面链接。", "列出的选项不代表有库存。"],
  "zh-Hant": ["無法核實商品頁面連結。", "列出的選項不代表有庫存。"],
  cs: [
    "Odkaz na stránku produktu se nepodařilo ověřit.",
    "Uvedené možnosti nepotvrzují dostupnost zboží.",
  ],
  da: [
    "Linket til produktsiden kunne ikke bekræftes.",
    "De viste valgmuligheder bekræfter ikke lagerstatus.",
  ],
  de: [
    "Der Link zur Produktseite konnte nicht bestätigt werden.",
    "Die aufgeführten Optionen bestätigen keinen Lagerbestand.",
  ],
  en: [
    "I couldn’t verify a link to the product page.",
    "The listed options do not confirm which variants are in stock.",
  ],
  es: [
    "No pude verificar el enlace a la página del producto.",
    "Las opciones indicadas no confirman qué variantes están en stock.",
  ],
  fi: [
    "Tuotesivun linkkiä ei voitu vahvistaa.",
    "Luetellut vaihtoehdot eivät vahvista varastosaldoa.",
  ],
  fr: [
    "Je n’ai pas pu vérifier le lien vers la fiche produit.",
    "Les options indiquées ne confirment pas quelles variantes sont en stock.",
  ],
  it: [
    "Non ho potuto verificare il link alla pagina del prodotto.",
    "Le opzioni elencate non confermano quali varianti sono disponibili.",
  ],
  ja: [
    "商品ページのリンクを確認できませんでした。",
    "表示されているオプションだけでは在庫の有無は確認できません。",
  ],
  ko: [
    "상품 페이지 링크를 확인할 수 없었습니다.",
    "표시된 옵션만으로는 재고 여부를 확인할 수 없습니다.",
  ],
  nb: [
    "Lenken til produktsiden kunne ikke bekreftes.",
    "Alternativene som vises, bekrefter ikke lagerstatus.",
  ],
  nl: [
    "Ik kon de link naar de productpagina niet verifiëren.",
    "De getoonde opties bevestigen niet welke varianten op voorraad zijn.",
  ],
  pl: [
    "Nie udało się zweryfikować linku do strony produktu.",
    "Wymienione opcje nie potwierdzają dostępności wariantów.",
  ],
  "pt-BR": [
    "Não consegui verificar o link da página do produto.",
    "As opções listadas não confirmam quais variantes estão em estoque.",
  ],
  "pt-PT": [
    "Não consegui confirmar a ligação para a página do produto.",
    "As opções apresentadas não confirmam quais as variantes em stock.",
  ],
  sv: [
    "Länken till produktsidan kunde inte verifieras.",
    "De angivna alternativen bekräftar inte vilka varianter som finns i lager.",
  ],
  th: [
    "ไม่สามารถยืนยันลิงก์ไปยังหน้าสินค้าได้",
    "ตัวเลือกที่แสดงไม่ได้ยืนยันว่ารุ่นใดมีสินค้าในสต็อก",
  ],
  tr: [
    "Ürün sayfasının bağlantısını doğrulayamadım.",
    "Listelenen seçenekler hangi varyantların stokta olduğunu doğrulamaz.",
  ],
};
