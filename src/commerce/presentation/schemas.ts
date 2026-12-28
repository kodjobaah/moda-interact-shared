import { CommerceProductFactSchema } from "./facts.js";
import { z } from "zod";
import { ModaSupportedLanguageTagSchema } from "../../internationalization.js";
import { CommerceOptionFactSchema } from "./options.js";
import { MAX_COMMERCE_PRODUCT_DETAIL_SELECTIONS } from "../schemas.js";
const safeUrl = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const u = new URL(value);
      return (
        !/[\x00-\x1f\x7f]/.test(value) &&
        !u.hostname.startsWith("[") &&
        !/^[0-9.]+$/.test(u.hostname) &&
        u.hostname !== "localhost" &&
        !u.hostname.endsWith(".localhost") &&
        u.protocol === "https:" &&
        !u.username &&
        !u.password &&
        !u.port &&
        !u.hash
      );
    } catch {
      return false;
    }
  });
const productFields = {
  title: z.string().min(1).max(512),
  quantity: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  currentPrice: z.string().max(128).nullable(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  regularPrice: z.string().max(128).nullable().optional(),
  offerTerms: z
    .array(
      z.strictObject({
        kind: z.enum(["percent", "amount", "free-shipping"]),
        value: z.string().max(128).optional(),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/)
          .optional(),
        code: z.string().max(128).nullable().optional(),
        automatic: z.boolean().optional(),
      }),
    )
    .max(32)
    .optional(),
};
// Catalogue-only recommendations may lack a storefront link; mutation scopes cannot.
const product = z.discriminatedUnion("scope", [
  z.strictObject({
    ...productFields,
    scope: z.literal("PRODUCT_ONLY"),
    url: safeUrl.nullable(),
  }),
  z.strictObject({
    ...productFields,
    scope: z.literal("ADD_TO_BASKET"),
    url: safeUrl,
  }),
  z.strictObject({
    ...productFields,
    scope: z.literal("REPLACE_BASKET_LINE"),
    url: safeUrl,
  }),
]);
export const CommerceVerifiedPresentationSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    brandName: z.string().min(1).max(512).nullable(),
    locale: ModaSupportedLanguageTagSchema,
    disposition: z.enum([
      "STANDARD",
      "OUT_OF_SCOPE_REDIRECT",
      "SHIPPING_INFORMATION_UNVERIFIED",
      "PRODUCT_OPTIONS",
      "PRODUCT_DETAILS",
    ]),
    storeUrl: safeUrl.refine((value) => !new URL(value).search),
    products: z.array(product).max(3),
    recommendationPairs: z.array(z.strictObject({
      productId: z.string().min(1).max(128),
      variantId: z.string().min(1).max(128).nullable(),
    })).max(3).optional(),
    productFacts: z
      .array(CommerceProductFactSchema)
      .max(MAX_COMMERCE_PRODUCT_DETAIL_SELECTIONS)
      .default([]),
    optionFacts: z.array(CommerceOptionFactSchema).max(3),
    requiresShipping: z.boolean().nullable(),
    policyUrl: safeUrl.refine((value) => !new URL(value).search).nullable(),
    includeNoVerifiedOffer: z.boolean(),
  })
  .superRefine((v, c) => {
    if (v.disposition === "PRODUCT_DETAILS" && !v.productFacts.length)
      c.addIssue({
        code: "custom",
        message: "Invalid product details combination",
      });
    if (v.recommendationPairs && v.recommendationPairs.length !== v.products.length)
      c.addIssue({ code: "custom", message: "Missing verified recommendation identities" });
    try {
      const origin = new URL(v.storeUrl).origin;
      if (
        v.products.some(
          (p) => p.url !== null && new URL(p.url).origin !== origin,
        ) ||
        (v.policyUrl && new URL(v.policyUrl).origin !== origin)
      )
        c.addIssue({
          code: "custom",
          message: "Presentation URL is outside current shop",
        });
    } catch {
      c.addIssue({ code: "custom", message: "Invalid presentation URL" });
    }
  });
export type CommerceVerifiedPresentation = z.input<
  typeof CommerceVerifiedPresentationSchema
>;
