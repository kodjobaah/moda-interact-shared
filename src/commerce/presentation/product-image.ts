import { z } from "zod";
import {
  CommerceProductSchema,
  productBelongsToDomain,
  type CommerceProduct,
} from "../schemas.js";
import { stableJson, type PresentationDigest } from "./wrapper-projection.js";
const BoundId = z.string().min(1).max(256);
const Sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const HttpsUrl = z
  .string()
  .max(2048)
  .url()
  .refine((v) => {
    try {
      return new URL(v).protocol === "https:";
    } catch {
      return false;
    }
  });
const Platform = z.enum(["SHOPIFY", "WOOCOMMERCE"]);
export const ConversationProductImageBindingSchema = z.strictObject({
  variable: z.literal("response.productImage"),
  placement: z.literal("BEFORE_BODY"),
  optional: z.literal(true),
});
export type ConversationProductImageBinding = z.infer<
  typeof ConversationProductImageBindingSchema
>;
export const ConversationProductPairSchema = z.strictObject({
  productId: CommerceProductSchema.shape.productId,
  variantId: CommerceProductSchema.shape.variantId,
});
export type ConversationProductPair = z.infer<
  typeof ConversationProductPairSchema
>;
const key = (pair: ConversationProductPair) =>
  stableJson({ productId: pair.productId, variantId: pair.variantId });
const Pairs = z
  .array(ConversationProductPairSchema)
  .max(3)
  .refine((p) => new Set(p.map(key)).size === p.length);
export const ConversationVerifiedProductsSchema = z.strictObject({
  shopId: BoundId,
  platform: Platform,
  products: z.array(CommerceProductSchema).max(3),
});
export type ConversationVerifiedProducts = z.infer<
  typeof ConversationVerifiedProductsSchema
>;
export const ConversationProductImageSourceSchema = z.strictObject({
  kind: z.literal("SOURCE"),
  shopId: BoundId,
  platform: Platform,
  productId: CommerceProductSchema.shape.productId,
  variantId: CommerceProductSchema.shape.variantId,
  sourceUrl: HttpsUrl,
});
export type ConversationProductImageSource = z.infer<
  typeof ConversationProductImageSourceSchema
>;
export const ConversationPreparedProductImageSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    shopId: BoundId,
    productId: CommerceProductSchema.shape.productId,
    variantId: CommerceProductSchema.shape.variantId,
    /** All tiles in a product row, in display order. Older images have one identity. */
    productPairs: Pairs.refine((pairs) => pairs.length >= 2).optional(),
    publicUrl: HttpsUrl,
    objectKey: z
      .string()
      .max(300)
      .regex(
        /^conversation-products\/v1\/[a-f0-9]{64}\/[a-f0-9]{64}\/[a-f0-9]{64}\.jpg$/,
      ),
    contentSha256: Sha256,
    contentType: z.literal("image/jpeg"),
    byteLength: z
      .number()
      .int()
      .min(1)
      .max(5 * 1024 * 1024 - 1),
    width: z.literal(1125),
    height: z.literal(600),
  })
  .refine(
    (image) =>
      !image.productPairs || key(image) === key(image.productPairs[0]!),
  );
export type ConversationPreparedProductImage = z.infer<
  typeof ConversationPreparedProductImageSchema
>;
const Body = z.string().min(1).max(4096);
export const ConversationDeliveryPlanSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      schemaVersion: z.literal(1),
      kind: z.literal("TEXT"),
      body: Body,
    }),
    z.strictObject({
      schemaVersion: z.literal(1),
      kind: z.literal("IMAGE"),
      body: z.string().max(4096),
      image: ConversationPreparedProductImageSchema,
    }),
  ])
  .superRefine((v, ctx) => {
    if (v.kind === "IMAGE" && Array.from(v.body).length > 1024)
      ctx.addIssue({
        code: "custom",
        path: ["body"],
        message: "CAPTION_TOO_LONG",
      });
  });
export type ConversationDeliveryPlan = z.infer<
  typeof ConversationDeliveryPlanSchema
>;
function failure(code: string): never {
  throw Object.assign(new Error(code), { code });
}
export function chooseConversationProductImageSource(input: {
  shopId: string;
  platform: z.infer<typeof Platform>;
  displayedPairs: readonly ConversationProductPair[];
  verifiedProducts: ConversationVerifiedProducts;
}):
  | ConversationProductImageSource
  | {
      kind: "OMITTED";
      reason:
        "NO_PRESENTED_PRODUCT" | "NO_PRODUCT_IMAGE" | "PRODUCT_NOT_VERIFIED";
    } {
  // Check envelope identity before inspecting any product field, including image URLs.
  if (
    !input ||
    !input.verifiedProducts ||
    input.shopId !== input.verifiedProducts.shopId ||
    input.platform !== input.verifiedProducts.platform
  )
    return failure("PRODUCT_IMAGE_IDENTITY_INVALID");
  const parsed = z
    .strictObject({
      shopId: BoundId,
      platform: Platform,
      displayedPairs: Pairs,
      verifiedProducts: ConversationVerifiedProductsSchema,
    })
    .safeParse(input);
  if (!parsed.success) return failure("PRODUCT_IMAGE_IDENTITY_INVALID");
  const { shopId, platform, displayedPairs, verifiedProducts } = parsed.data;
  if (
    shopId !== verifiedProducts.shopId ||
    platform !== verifiedProducts.platform ||
    new Set(verifiedProducts.products.map(key)).size !==
      verifiedProducts.products.length
  )
    return failure("PRODUCT_IMAGE_IDENTITY_INVALID");
  const first = displayedPairs[0];
  if (!first) return { kind: "OMITTED", reason: "NO_PRESENTED_PRODUCT" };
  const product = verifiedProducts.products.find((p) => key(p) === key(first));
  if (!product) return { kind: "OMITTED", reason: "PRODUCT_NOT_VERIFIED" };
  const image = HttpsUrl.safeParse(product.imageUrl);
  if (!image.success) return { kind: "OMITTED", reason: "NO_PRODUCT_IMAGE" };
  return ConversationProductImageSourceSchema.parse({
    kind: "SOURCE",
    shopId,
    platform,
    ...first,
    sourceUrl: image.data,
  });
}

export function chooseConversationProductRowSources(
  input: Parameters<typeof chooseConversationProductImageSource>[0],
): ConversationProductImageSource[] {
  const pairs = Pairs.parse(input.displayedPairs);
  return pairs.flatMap((pair) => {
    const source = chooseConversationProductImageSource({
      ...input,
      displayedPairs: [pair],
    });
    return source.kind === "SOURCE" ? [source] : [];
  });
}

/** Prefer saved basket photos when the reply has no usable product image. */
export async function resolveRecoveryReplyBasketPhoto(input: {
  hasPresentedProducts: boolean;
  basket: readonly unknown[];
  savedAt?: string;
  shopId: string;
  shopDomain: string;
  platform: ConversationVerifiedProducts["platform"];
  readProduct?: (
    pair: ConversationProductPair,
  ) => Promise<CommerceProduct | null | undefined>;
}) {
  if (input.hasPresentedProducts) return;
  const lines = new Map<string, { pair: ConversationProductPair; saved?: CommerceProduct }>();
  for (const item of input.basket) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const line = item as Record<string, unknown>;
    const pair = ConversationProductPairSchema.safeParse({
      productId: line.productId,
      variantId: line.variantId ?? null,
    });
    if (!pair.success) continue;
    const identity = key(pair.data);
    if (lines.get(identity)?.saved) continue;
    const saved = HttpsUrl.safeParse(line.imageUrl);
    const product = saved.success && input.savedAt
      ? CommerceProductSchema.safeParse({
          ...pair.data,
          title: typeof line.title === "string" && line.title.trim()
            ? line.title.trim().slice(0, 512)
            : pair.data.productId,
          imageUrl: saved.data,
          observedAt: input.savedAt,
          url: null,
          available: null,
          unitPrice: null,
          currency: null,
          productType: null,
          vendor: null,
        })
      : undefined;
    lines.set(identity, {
      pair: pair.data,
      ...(product?.success ? { saved: product.data } : {}),
    });
  }
  const verified = (products: CommerceProduct[]) => ({
    displayedPairs: products.map(({ productId, variantId }) => ({ productId, variantId })),
    verifiedProducts: { shopId: input.shopId, platform: input.platform, products },
  });
  for (const { saved } of lines.values()) {
    if (saved) return verified([saved]);
  }
  if (!input.readProduct) return;
  for (const [identity, { pair }] of lines) {
    // An undefined read signals that further reads cannot be made on this turn.
    const product = await input.readProduct(pair).catch(() => null);
    if (product === undefined) return;
    if (
      !product ||
      key(product) !== identity ||
      !productBelongsToDomain(product, input.shopDomain)
    )
      continue;
    if (HttpsUrl.safeParse(product.imageUrl).success) return verified([product]);
  }
}

export type ConversationMediaOmission =
  | "BINDING_DISABLED"
  | "NO_PRESENTED_PRODUCT"
  | "CAPTION_TOO_LONG"
  | "IMAGE_UNAVAILABLE"
  | "IMAGE_IDENTITY_MISMATCH";
export function buildConversationDeliveryPlan(input: {
  body: string;
  binding?: ConversationProductImageBinding;
  image?: ConversationPreparedProductImage | null;
  shopId: string;
  displayedPairs: readonly ConversationProductPair[];
  productRow?: boolean;
}): {
  plan: ConversationDeliveryPlan;
  mediaOmission: ConversationMediaOmission | null;
} {
  const body = Body.parse(input.body);
  if (!body.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body))
    return failure("INVALID_INPUT");
  if (
    input.binding !== undefined &&
    !ConversationProductImageBindingSchema.safeParse(input.binding).success
  )
    return failure("PREPARED_INVALID");
  const text = (mediaOmission: ConversationMediaOmission) => ({
    plan: ConversationDeliveryPlanSchema.parse({
      schemaVersion: 1,
      kind: "TEXT",
      body,
    }),
    mediaOmission,
  });
  if (input.binding === undefined) return text("BINDING_DISABLED");
  const pairs = Pairs.safeParse(input.displayedPairs);
  if (!pairs.success || !BoundId.safeParse(input.shopId).success)
    return failure("PRODUCT_IMAGE_IDENTITY_INVALID");
  if (!pairs.data.length) return text("NO_PRESENTED_PRODUCT");
  if (Array.from(body).length > 1024) return text("CAPTION_TOO_LONG");
  if (input.image == null) return text("IMAGE_UNAVAILABLE");
  const image = ConversationPreparedProductImageSchema.safeParse(input.image);
  if (
    !image.success ||
    image.data.shopId !== input.shopId ||
    (input.productRow
      ? !(image.data.productPairs ?? [image.data]).every((pair) =>
          pairs.data.some((selected) => key(selected) === key(pair)),
        )
      : image.data.productPairs !== undefined ||
        key(image.data) !== key(pairs.data[0]!))
  )
    return text("IMAGE_IDENTITY_MISMATCH");
  return {
    plan: ConversationDeliveryPlanSchema.parse({
      schemaVersion: 1,
      kind: "IMAGE",
      body,
      image: image.data,
    }),
    mediaOmission: null,
  };
}
export function digestConversationDeliveryPlan(
  plan: ConversationDeliveryPlan,
  sha256: PresentationDigest,
): string {
  return sha256(stableJson(ConversationDeliveryPlanSchema.parse(plan)));
}
