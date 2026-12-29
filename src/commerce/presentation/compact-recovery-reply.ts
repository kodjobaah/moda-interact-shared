import { ConversationPreparedProductImageSchema } from "./product-image.js";
import {
  RecoveryCheckoutButtonPlanSchema,
  RecoveryReplyHttpsUrlSchema,
  type RecoveryCheckoutButtonPlan,
} from "./recovery-checkout-button.js";
import {
  buildRecoveryMultipartDeliveryPlan,
  type RecoveryMultipartDeliveryPart,
} from "./recovery-multipart.js";

import { recoveryReplyLinkLabels } from "./recovery-reply-links.js";
import { MAX_WHATSAPP_TEXT_LENGTH } from "./wrapper-render.js";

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
  const labels = recoveryReplyLinkLabels(input.locale);
  if (image) {
    const footer = Array.from(shopUrl).length <= 60 ? shopUrl : undefined;
    const button = RecoveryCheckoutButtonPlanSchema.safeParse({
      schemaVersion: 1,
      kind: "CTA_URL",
      image,
      body: footer ? answer : `${answer}\n\n${shopUrl}`,
      ...(footer ? { footer } : {}),
      checkoutUrl,
      buttonLabel: labels.checkoutButton,
    });
    if (button.success) return [{ role: "ANSWER", plan: button.data }];
  }
  const showImage = !!image && maxDeliveryParts >= 2;
  const links = `${shopUrl}\n${checkoutUrl}`;
  const labelledAnswer = `${answer}\n\n${labels.shop}: ${shopUrl}\n${labels.checkout}:\n${checkoutUrl}`;
  // At the text limit, preserve the answer and both destinations.
  const imageAnswer =
    labelledAnswer.length <= MAX_WHATSAPP_TEXT_LENGTH
      ? labelledAnswer
      : `${answer}\n\n${links}`;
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
        body: showImage ? imageAnswer : `${shopName}\n\n${answer}\n\n${links}`,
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
