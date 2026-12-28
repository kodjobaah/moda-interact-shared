import type { ModaSupportedLanguageTag } from "../../internationalization.js";

const copy: Record<ModaSupportedLanguageTag, string> = {
  en: "I couldn’t verify that the shop sells the product you asked for.",
  cs: "Nepodařilo se mi ověřit, že obchod prodává požadovaný produkt.",
  da: "Jeg kunne ikke bekræfte, at butikken sælger den vare, du spurgte om.",
  de: "Ich konnte nicht bestätigen, dass der Shop den gewünschten Artikel verkauft.",
  es: "No he podido confirmar que la tienda venda el producto por el que preguntas.",
  fi: "En pystynyt varmistamaan, myykö kauppa kysymääsi tuotetta.",
  fr: "Je n’ai pas pu confirmer que la boutique vend le produit que vous recherchez.",
  it: "Non sono riuscito a verificare che il negozio venda il prodotto che cerchi.",
  ja: "お問い合わせの商品をショップが取り扱っているか確認できませんでした。",
  ko: "문의하신 상품을 매장에서 판매하는지 확인할 수 없었습니다.",
  nb: "Jeg kunne ikke bekrefte at butikken selger varen du spurte om.",
  nl: "Ik kon niet bevestigen dat de winkel het gevraagde artikel verkoopt.",
  pl: "Nie udało mi się potwierdzić, że sklep sprzedaje produkt, o który pytasz.",
  "pt-BR": "Não consegui confirmar se a loja vende o produto que você procura.",
  "pt-PT": "Não consegui confirmar que a loja vende o produto que procura.",
  sv: "Jag kunde inte bekräfta att butiken säljer varan du frågade efter.",
  th: "ฉันไม่สามารถยืนยันได้ว่าร้านค้าจำหน่ายสินค้าที่คุณสอบถามหรือไม่",
  tr: "Sorduğunuz ürünün mağazada satıldığını doğrulayamadım.",
  "zh-Hans": "我无法确认这家店铺是否销售您询问的商品。",
  "zh-Hant": "我無法確認這家商店是否販售您詢問的商品。",
};

export function recoveryAuthorityMessage(locale: ModaSupportedLanguageTag) {
  return copy[locale];
}
