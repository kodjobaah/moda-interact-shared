import type { ModaSupportedLanguageTag } from "../../internationalization.js";

type Message = "status" | "completed" | "product";
const copy: Record<ModaSupportedLanguageTag, readonly [string, string, string]> = {
  en: [
    "I can’t verify whether the order was placed or paid for. Please check your order confirmation or contact the shop.",
    "This checkout was completed. Please check your confirmation or contact the shop to verify the payment.",
    "I couldn’t verify that the shop sells the product you asked for.",
  ],
  cs: [
    "Nemohu ověřit, zda byla objednávka vytvořena nebo zaplacena. Zkontrolujte prosím potvrzení objednávky nebo kontaktujte obchod.",
    "Tento nákup byl dokončen. Stav platby ověřte v potvrzení objednávky nebo u obchodu.",
    "Nepodařilo se mi ověřit, že obchod prodává požadovaný produkt.",
  ],
  da: [
    "Jeg kan ikke bekræfte, om ordren er afgivet eller betalt. Tjek din ordrebekræftelse, eller kontakt butikken.",
    "Dette køb er gennemført. Tjek din ordrebekræftelse, eller kontakt butikken for at få betalingen bekræftet.",
    "Jeg kunne ikke bekræfte, at butikken sælger den vare, du spurgte om.",
  ],
  de: [
    "Ich kann nicht bestätigen, ob die Bestellung aufgegeben oder bezahlt wurde. Bitte prüfen Sie Ihre Bestellbestätigung oder wenden Sie sich an den Shop.",
    "Dieser Einkauf wurde abgeschlossen. Bitte prüfen Sie Ihre Bestellbestätigung oder fragen Sie beim Shop nach dem Zahlungsstatus.",
    "Ich konnte nicht bestätigen, dass der Shop den gewünschten Artikel verkauft.",
  ],
  es: [
    "No puedo confirmar si el pedido se hizo o se pagó. Revisa la confirmación del pedido o contacta con la tienda.",
    "Esta compra se completó. Revisa la confirmación del pedido o contacta con la tienda para verificar el pago.",
    "No he podido confirmar que la tienda venda el producto por el que preguntas.",
  ],
  fi: [
    "En voi vahvistaa, onko tilaus tehty tai maksettu. Tarkista tilausvahvistus tai ota yhteyttä kauppaan.",
    "Tämä ostos on tehty. Tarkista maksun tila tilausvahvistuksesta tai ottamalla yhteyttä kauppaan.",
    "En pystynyt varmistamaan, myykö kauppa kysymääsi tuotetta.",
  ],
  fr: [
    "Je ne peux pas confirmer si la commande a été passée ou payée. Vérifiez votre confirmation de commande ou contactez la boutique.",
    "Cet achat a été finalisé. Vérifiez votre confirmation ou contactez la boutique pour confirmer le paiement.",
    "Je n’ai pas pu confirmer que la boutique vend le produit que vous recherchez.",
  ],
  it: [
    "Non posso verificare se l’ordine è stato effettuato o pagato. Controlla la conferma dell’ordine o contatta il negozio.",
    "Questo acquisto è stato completato. Controlla la conferma o contatta il negozio per verificare il pagamento.",
    "Non sono riuscito a verificare che il negozio venda il prodotto che cerchi.",
  ],
  ja: [
    "注文やお支払いが完了しているか確認できません。注文確認の案内をご確認いただくか、ショップにお問い合わせください。",
    "購入手続きは完了しています。お支払いについては注文確認の案内をご確認いただくか、ショップにお問い合わせください。",
    "お問い合わせの商品をショップが取り扱っているか確認できませんでした。",
  ],
  ko: [
    "주문이 접수되었거나 결제되었는지 확인할 수 없습니다. 주문 확인 내역을 확인하거나 매장에 문의해 주세요.",
    "구매 절차가 완료되었습니다. 결제 상태는 주문 확인 내역을 확인하거나 매장에 문의해 주세요.",
    "문의하신 상품을 매장에서 판매하는지 확인할 수 없었습니다.",
  ],
  nb: [
    "Jeg kan ikke bekrefte om bestillingen er lagt inn eller betalt. Sjekk ordrebekreftelsen eller kontakt butikken.",
    "Dette kjøpet er fullført. Sjekk ordrebekreftelsen eller kontakt butikken for å bekrefte betalingen.",
    "Jeg kunne ikke bekrefte at butikken selger varen du spurte om.",
  ],
  nl: [
    "Ik kan niet bevestigen of de bestelling is geplaatst of betaald. Controleer je bestelbevestiging of neem contact op met de winkel.",
    "Deze aankoop is afgerond. Controleer je bestelbevestiging of neem contact op met de winkel om de betaling te verifiëren.",
    "Ik kon niet bevestigen dat de winkel het gevraagde artikel verkoopt.",
  ],
  pl: [
    "Nie mogę potwierdzić, czy zamówienie zostało złożone lub opłacone. Sprawdź potwierdzenie zamówienia albo skontaktuj się ze sklepem.",
    "Ten zakup został zakończony. Sprawdź potwierdzenie zamówienia lub skontaktuj się ze sklepem, aby potwierdzić płatność.",
    "Nie udało mi się potwierdzić, że sklep sprzedaje produkt, o który pytasz.",
  ],
  "pt-BR": [
    "Não consigo confirmar se o pedido foi feito ou pago. Confira a confirmação do pedido ou fale com a loja.",
    "Esta compra foi concluída. Confira a confirmação do pedido ou fale com a loja para verificar o pagamento.",
    "Não consegui confirmar se a loja vende o produto que você procura.",
  ],
  "pt-PT": [
    "Não consigo confirmar se a encomenda foi efetuada ou paga. Consulte a confirmação da encomenda ou contacte a loja.",
    "Esta compra foi concluída. Consulte a confirmação ou contacte a loja para verificar o pagamento.",
    "Não consegui confirmar que a loja vende o produto que procura.",
  ],
  sv: [
    "Jag kan inte bekräfta om beställningen är lagd eller betald. Kontrollera orderbekräftelsen eller kontakta butiken.",
    "Det här köpet är slutfört. Kontrollera orderbekräftelsen eller kontakta butiken för att bekräfta betalningen.",
    "Jag kunde inte bekräfta att butiken säljer varan du frågade efter.",
  ],
  th: [
    "ฉันไม่สามารถยืนยันได้ว่ามีการสั่งซื้อหรือชำระเงินแล้วหรือไม่ โปรดตรวจสอบการยืนยันคำสั่งซื้อหรือติดต่อร้านค้า",
    "การซื้อครั้งนี้เสร็จสมบูรณ์แล้ว โปรดตรวจสอบการยืนยันคำสั่งซื้อหรือติดต่อร้านค้าเพื่อยืนยันการชำระเงิน",
    "ฉันไม่สามารถยืนยันได้ว่าร้านค้าจำหน่ายสินค้าที่คุณสอบถามหรือไม่",
  ],
  tr: [
    "Siparişin verilip verilmediğini veya ödemenin yapılıp yapılmadığını doğrulayamıyorum. Lütfen sipariş onayınızı kontrol edin ya da mağazayla iletişime geçin.",
    "Bu alışveriş tamamlandı. Ödemeyi doğrulamak için sipariş onayınızı kontrol edin ya da mağazayla iletişime geçin.",
    "Sorduğunuz ürünün mağazada satıldığını doğrulayamadım.",
  ],
  "zh-Hans": [
    "我无法确认订单是否已提交或付款。请查看订单确认信息，或联系店铺。",
    "此购物流程已完成。请查看订单确认信息，或联系店铺确认付款状态。",
    "我无法确认这家店铺是否销售您询问的商品。",
  ],
  "zh-Hant": [
    "我無法確認訂單是否已送出或付款。請查看訂單確認資訊，或聯絡商店。",
    "此購物流程已完成。請查看訂單確認資訊，或聯絡商店確認付款狀態。",
    "我無法確認這家商店是否販售您詢問的商品。",
  ],
};

const position = { status: 0, completed: 1, product: 2 } as const;
export function recoveryAuthorityMessage(locale: ModaSupportedLanguageTag, message: Message) {
  return copy[locale][position[message]];
}
