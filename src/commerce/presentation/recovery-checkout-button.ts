import { z } from "zod";
import { ConversationPreparedProductImageSchema } from "./product-image.js";

export const RecoveryReplyHttpsUrlSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine((value) => {
    if (/[\x00-\x20\x7f]/.test(value)) return false;
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" && !url.username && !url.password && !url.hash
      );
    } catch {
      return false;
    }
  });

export const RecoveryCheckoutButtonPlanSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal("CTA_URL"),
  image: ConversationPreparedProductImageSchema,
  body: z
    .string()
    .refine((value) => !!value.trim() && Array.from(value).length <= 1024),
  footer: RecoveryReplyHttpsUrlSchema.refine(
    (value) => Array.from(value).length <= 60,
  ).optional(),
  checkoutUrl: RecoveryReplyHttpsUrlSchema,
  buttonLabel: z
    .string()
    .trim()
    .min(1)
    .refine((value) => Array.from(value).length <= 20),
});
export type RecoveryCheckoutButtonPlan = z.infer<
  typeof RecoveryCheckoutButtonPlanSchema
>;

export function recoveryCheckoutButtonImagePlan(
  plan: RecoveryCheckoutButtonPlan,
) {
  return {
    schemaVersion: 1,
    kind: "IMAGE",
    image: plan.image,
    body: plan.body,
  } as const;
}

export function buildRecoveryCheckoutButtonPayload(
  plan: RecoveryCheckoutButtonPlan,
) {
  return {
    messaging_product: "whatsapp",
    type: "interactive",
    interactive: {
      type: "cta_url",
      header: { type: "image", image: { link: plan.image.publicUrl } },
      body: { text: plan.body },
      ...(plan.footer ? { footer: { text: plan.footer } } : {}),
      action: {
        name: "cta_url",
        parameters: { display_text: plan.buttonLabel, url: plan.checkoutUrl },
      },
    },
  } as const;
}
