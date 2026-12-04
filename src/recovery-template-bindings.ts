import { z } from "zod";

export const RecoveryTemplateSemanticKeySchema = z.enum([
  "customer.firstName",
  "shop.name",
  "shop.websiteUrl",
  "shop.categoryName",
  "checkout.url",
  "checkout.itemsSummary",
  "offer.code",
  "offer.codes",
  "offer.description",
  "promotion.productName",
  "promotion.productUrl",
  "promotion.offerDescription",
  "promotion.code",
  "shopBrand.brandName",
  "shopBrand.logoUrl",
  "shopBrand.logoAltText",
  "shopBrand.logoWidth",
  "shopBrand.logoHeight",
  "shopBrand.squareLogoUrl",
  "shopBrand.squareLogoAltText",
  "shopBrand.coverImageUrl",
]);
export type RecoveryTemplateSemanticKey = z.infer<
  typeof RecoveryTemplateSemanticKeySchema
>;

export const RecoveryPromotionTargetSchema = z.enum([
  "CHECKOUT",
  "ALTERNATIVE_PRODUCT",
]);
export type RecoveryPromotionTarget = z.infer<
  typeof RecoveryPromotionTargetSchema
>;

export const RecoveryTemplateHeaderMediaRoleSchema = z.enum([
  "LOGO",
  "SQUARE_LOGO",
  "COVER_IMAGE",
  "CHECKOUT_PRODUCT",
  "OUTREACH_COMPOSITE",
]);
export type RecoveryTemplateHeaderMediaRole = z.infer<
  typeof RecoveryTemplateHeaderMediaRoleSchema
>;

export const RecoveryTemplateTextBindingSchema = z.strictObject({
  position: z.number().int(),
  variable: RecoveryTemplateSemanticKeySchema,
});
export type RecoveryTemplateTextBinding = z.infer<
  typeof RecoveryTemplateTextBindingSchema
>;

export const RecoveryTemplateUrlButtonBindingSchema = z.strictObject({
  index: z.number().int(),
  subType: z.literal("url"),
  variable: z.enum(["checkout.url", "promotion.productUrl"]),
});
export type RecoveryTemplateUrlButtonBinding = z.infer<
  typeof RecoveryTemplateUrlButtonBindingSchema
>;

export const RecoveryTemplateFrozenBindingsSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  promotionTarget: RecoveryPromotionTargetSchema.optional(),
  headerMediaRole: RecoveryTemplateHeaderMediaRoleSchema.optional(),
  header: z.array(RecoveryTemplateTextBindingSchema).optional(),
  body: z.array(RecoveryTemplateTextBindingSchema),
  buttons: z.array(RecoveryTemplateUrlButtonBindingSchema),
});
export type RecoveryTemplateFrozenBindings = z.infer<
  typeof RecoveryTemplateFrozenBindingsSchema
>;

/** Semantic policy for the new proactive composite role. Its raster is never
 * the sole carrier of checkout details or clickable links. No business rules
 * are added to the structural Zod wire schema. */
export function hasOutreachCompositeBindings(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const b = value as Record<string, unknown>;
  if (
    b.schemaVersion !== 1 ||
    b.headerMediaRole !== "OUTREACH_COMPOSITE" ||
    (b.promotionTarget !== undefined && b.promotionTarget !== "CHECKOUT") ||
    !Array.isArray(b.header) ||
    b.header.length !== 0 ||
    !Array.isArray(b.body) ||
    b.body.length > 10
  )
    return false;
  const names: string[] = [];
  for (const [index, entry] of b.body.entries()) {
    if (
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      entry.position !== index + 1 ||
      typeof entry.variable !== "string" ||
      !RecoveryTemplateSemanticKeySchema.options.some(
        (key) => key === entry.variable,
      ) ||
      entry.variable.startsWith("shopBrand.") ||
      entry.variable.startsWith("promotion.")
    )
      return false;
    names.push(entry.variable);
  }
  return (
    names.includes("shop.name") &&
    ["checkout.itemsSummary", "shop.websiteUrl", "checkout.url"].every(
      (name) => names.filter((variable) => variable === name).length === 1,
    )
  );
}
