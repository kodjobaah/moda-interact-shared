import { z } from "zod";
import { ConversationMediaDeliveryPlanSchema } from "./brand-image.js";
import { stableJson, type PresentationDigest } from "./wrapper-projection.js";
import { MAX_RECOVERY_REPLY_DELIVERY_PARTS } from "../selection.js";
import { RecoveryCheckoutButtonPlanSchema, RecoveryReplyHttpsUrlSchema } from "./recovery-checkout-button.js";

/** Bounded transport fanout for one logical recovery reply, not extra billing units. */
export const MAX_RECOVERY_PRODUCT_PHOTOS = 3 as const;
export const MAX_RECOVERY_DELIVERY_PARTS = MAX_RECOVERY_REPLY_DELIVERY_PARTS;
const HeaderPlanSchema = ConversationMediaDeliveryPlanSchema.transform(
  (plan, context) => {
    if (
      plan.kind === "TEXT" ||
      (plan.kind === "BRAND_IMAGE" &&
        ["LOGO", "SQUARE_LOGO"].includes(plan.image.origin.role))
    )
      return plan;
    context.addIssue({ code: "custom", message: "RECOVERY_PART_ROLE_INVALID" });
    return z.NEVER;
  },
);
const ProductPlanSchema = ConversationMediaDeliveryPlanSchema.transform(
  (plan, context) => {
    if (plan.kind === "IMAGE") return plan;
    context.addIssue({ code: "custom", message: "RECOVERY_PART_ROLE_INVALID" });
    return z.NEVER;
  },
);
const AnswerPlanSchema = ConversationMediaDeliveryPlanSchema.transform(
  (plan, context) => {
    if (plan.kind === "TEXT") return plan;
    context.addIssue({ code: "custom", message: "RECOVERY_PART_ROLE_INVALID" });
    return z.NEVER;
  },
);
export const RecoveryMultipartDeliveryPartSchema = z
  .discriminatedUnion("role", [
    z.strictObject({ role: z.literal("HEADER"), plan: HeaderPlanSchema }),
    z.strictObject({ role: z.literal("PRODUCT"), plan: ProductPlanSchema }),
    z.strictObject({ role: z.literal("ANSWER"), plan: z.union([AnswerPlanSchema, RecoveryCheckoutButtonPlanSchema]) }),
  ])
  .superRefine(({ plan }, context) => {
    const captionlessProduct = plan.kind === "IMAGE" && plan.body === "";
    if (
      (!captionlessProduct && !plan.body.trim()) ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(plan.body)
    )
      context.addIssue({
        code: "custom",
        path: ["plan", "body"],
        message: "RECOVERY_PART_BODY_INVALID",
      });
  });
export type RecoveryMultipartDeliveryPart = z.infer<
  typeof RecoveryMultipartDeliveryPartSchema
>;
const allowedOrders = new Set([
  "HEADER",
  "ANSWER",
  "HEADER,ANSWER",
  "PRODUCT,ANSWER",
  "HEADER,PRODUCT",
  "HEADER,PRODUCT,ANSWER",
]);
/** Additive manifest only. The host retains logical text and original authorization receipts. */
export const RecoveryMultipartDeliveryPlanSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    kind: z.literal("RECOVERY_MULTIPART"),
    parts: z
      .array(RecoveryMultipartDeliveryPartSchema)
      .min(1)
      .max(MAX_RECOVERY_DELIVERY_PARTS),
  })
  .superRefine((value, context) => {
    if (!allowedOrders.has(value.parts.map((part) => part.role).join(",")))
      context.addIssue({
        code: "custom",
        path: ["parts"],
        message: "RECOVERY_PART_ORDER_INVALID",
      });
    const brand = value.parts.find(
      (part) => part.plan.kind === "BRAND_IMAGE",
    )?.plan;
    const product = value.parts.find(({ plan }) => plan.kind === "IMAGE")?.plan;
    if (value.parts.length !== 1 && value.parts.some(({ plan }) => plan.kind === "CTA_URL"))
      context.addIssue({ code: "custom", path: ["parts"], message: "RECOVERY_CTA_MUST_BE_SINGLE_PART" });
    if (
      brand?.kind === "BRAND_IMAGE" &&
      product?.kind === "IMAGE" &&
      product.image.shopId !== brand.image.origin.shopId
    )
      context.addIssue({
        code: "custom",
        path: ["parts"],
        message: "RECOVERY_PART_SHOP_MISMATCH",
      });
  });
export type RecoveryMultipartDeliveryPlan = z.infer<
  typeof RecoveryMultipartDeliveryPlanSchema
>;

function invalidFooter(): never {
  throw Object.assign(new Error("RECOVERY_CHECKOUT_FOOTER_INVALID"), {
    code: "RECOVERY_CHECKOUT_FOOTER_INVALID",
  });
}
/** The checkout URL is supplied by the trusted recovery host, never inferred from body/model JSON. */
export function parseRecoveryMultipartDeliveryPlan(
  raw: unknown,
  checkoutUrl: string,
  checkoutFooter: "EACH_PART" | "FINAL_PART" = "EACH_PART",
): RecoveryMultipartDeliveryPlan {
  const url = RecoveryReplyHttpsUrlSchema.parse(checkoutUrl);
  const plan = RecoveryMultipartDeliveryPlanSchema.parse(raw);
  const partsWithRequiredFooter =
    checkoutFooter === "FINAL_PART" ? plan.parts.slice(-1) : plan.parts;
  if (
    partsWithRequiredFooter.some(
      ({ plan }) => plan.kind === "CTA_URL"
        ? plan.checkoutUrl !== url
        : plan.body !== url && !plan.body.endsWith(`\n${url}`),
    )
  )
    invalidFooter();
  return plan;
}
export function buildRecoveryMultipartDeliveryPlan(input: {
  parts: readonly RecoveryMultipartDeliveryPart[];
  checkoutUrl: string;
  checkoutFooter?: "EACH_PART" | "FINAL_PART";
}): RecoveryMultipartDeliveryPlan {
  return parseRecoveryMultipartDeliveryPlan(
    { schemaVersion: 1, kind: "RECOVERY_MULTIPART", parts: input.parts },
    input.checkoutUrl,
    input.checkoutFooter,
  );
}
export function digestRecoveryMultipartDeliveryPlan(
  plan: RecoveryMultipartDeliveryPlan,
  sha256: PresentationDigest,
): string {
  return sha256(stableJson(RecoveryMultipartDeliveryPlanSchema.parse(plan)));
}
