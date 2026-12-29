import { ConversationPreparedProductImageSchema } from "./product-image.js";
import {
  resolveModaConfigurationLocale,
  type ModaSupportedLanguageTag,
} from "../../internationalization.js";
import {
  RecoveryCheckoutButtonPlanSchema,
  RecoveryReplyHttpsUrlSchema,
  type RecoveryCheckoutButtonPlan,
} from "./recovery-checkout-button.js";
import {
  buildRecoveryMultipartDeliveryPlan,
  type RecoveryMultipartDeliveryPart,
} from "./recovery-multipart.js";

const checkoutLabels: Record<ModaSupportedLanguageTag, string> = {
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

type CompactReplyInput = {
  answer: string;
  shopName: string;
  shopUrl: string;
  checkoutUrl: string;
  locale: string;
  image?: RecoveryCheckoutButtonPlan["image"] | undefined;
  maxDeliveryParts: number;
};

function compactRecoveryReplyParts(
  input: CompactReplyInput,
): RecoveryMultipartDeliveryPart[] {
  const { answer, shopName, maxDeliveryParts } = input;
  const image = ConversationPreparedProductImageSchema.safeParse(
    input.image,
  ).data;
  const shopUrl = RecoveryReplyHttpsUrlSchema.parse(input.shopUrl);
  const checkoutUrl = RecoveryReplyHttpsUrlSchema.parse(input.checkoutUrl);
  if (image) {
    const footer = Array.from(shopUrl).length <= 60 ? shopUrl : undefined;
    const button = RecoveryCheckoutButtonPlanSchema.safeParse({
      schemaVersion: 1,
      kind: "CTA_URL",
      image,
      body: footer ? answer : `${answer}\n\n${shopUrl}`,
      ...(footer ? { footer } : {}),
      checkoutUrl,
      buttonLabel: checkoutLabels[resolveModaConfigurationLocale(input.locale)],
    });
    if (button.success) return [{ role: "ANSWER", plan: button.data }];
  }
  const showImage = !!image && maxDeliveryParts >= 2;
  const links = `${shopUrl}\n${checkoutUrl}`;
  return [
    ...(showImage
      ? [
          {
            role: "PRODUCT" as const,
            plan: {
              schemaVersion: 1 as const,
              kind: "IMAGE" as const,
              body: "",
              image,
            },
          },
        ]
      : []),
    {
      role: "ANSWER",
      plan: {
        schemaVersion: 1,
        kind: "TEXT",
        body: showImage
          ? `${answer}\n\n${links}`
          : `${shopName}\n\n${answer}\n\n${links}`,
      },
    },
  ];
}

/** Build and validate the exact physical messages used by Background and Studio. */
export function buildCompactRecoveryReplyDeliveryPlan(
  input: CompactReplyInput,
) {
  return buildRecoveryMultipartDeliveryPlan({
    parts: compactRecoveryReplyParts(input),
    checkoutUrl: input.checkoutUrl,
    checkoutFooter: "FINAL_PART",
  });
}
