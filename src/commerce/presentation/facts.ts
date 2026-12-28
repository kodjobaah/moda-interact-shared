import { catalogueLimitations } from "./catalogue-limitations.js";
import { z } from "zod";
import {
  CommerceProductStockSchema,
  CommerceProductSchema,
  CommerceProductOptionsSchema,
  CommerceProductSelectedOptionsSchema,
  MAX_COMMERCE_PRODUCT_DETAIL_SELECTIONS,
} from "../schemas.js";
import {
  CommerceProductDescriptionSchema,
  CommerceProductAttributesSchema,
} from "../product-facts.js";
import type { ModaSupportedLanguageTag } from "../../internationalization.js";
import { DateSchema } from "../primitives.js";
import { stockFactMessages } from "./fact-messages.js";
import { productFactMessages } from "./fact-messages.js";
export const CommerceProductFactSchema = z.strictObject({
  stock: CommerceProductStockSchema,
  observedAt: DateSchema,
  productId: z.string().min(1).max(128),
  variantId: z.string().min(1).max(128).nullable(),
  title: z.string().min(1).max(512),
  available: z.boolean().optional(),
  currentPrice: z.string().max(128).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  description: CommerceProductDescriptionSchema,
  attributes: CommerceProductAttributesSchema,
  options: CommerceProductOptionsSchema,
  selectedOptions: CommerceProductSelectedOptionsSchema,
});
export type CommerceProductFact = z.infer<typeof CommerceProductFactSchema>;
export function verifyCommerceProductFacts(
  selection: readonly { productId: string; variantId: string | null }[],
  currentProducts: readonly unknown[],
):
  | { kind: "verified"; productFacts: CommerceProductFact[] }
  | {
      kind: "limitation";
      reason: "INVALID_SELECTION" | "PRODUCT_NOT_FOUND" | "PRODUCT_INVALID";
    } {
  const parsed = z
    .array(
      z.strictObject({
        productId: z.string().min(1).max(128),
        variantId: z.string().min(1).max(128).nullable(),
      }),
    )
    .max(MAX_COMMERCE_PRODUCT_DETAIL_SELECTIONS)
    .safeParse(selection);
  if (
    !parsed.success ||
    new Set(selection.map((s) => JSON.stringify([s.productId, s.variantId])))
      .size !== selection.length
  )
    return { kind: "limitation", reason: "INVALID_SELECTION" };
  const facts: CommerceProductFact[] = [];
  for (const selected of parsed.data) {
    const matches = currentProducts.filter(
      (p) =>
        p &&
        typeof p === "object" &&
        (p as { productId?: unknown }).productId === selected.productId &&
        (p as { variantId?: unknown }).variantId === selected.variantId,
    );
    if (matches.length !== 1)
      return { kind: "limitation", reason: "PRODUCT_NOT_FOUND" };
    const product = CommerceProductSchema.safeParse(matches[0]);
    if (!product.success)
      return { kind: "limitation", reason: "PRODUCT_INVALID" };
    facts.push({
      stock: product.data.stock ?? { status: "UNAVAILABLE" },
      observedAt: product.data.observedAt,
      productId: product.data.productId,
      variantId: product.data.variantId,
      title: product.data.title,
      ...(product.data.available !== null ? { available: product.data.available } : {}),
      ...(product.data.unitPrice && product.data.currency
        ? { currentPrice: product.data.unitPrice, currency: product.data.currency }
        : {}),
      description: product.data.description ?? { status: "PARTIAL", text: "" },
      attributes: product.data.attributes ?? { status: "PARTIAL", items: [] },
      options: product.data.options ?? { status: "PARTIAL", items: [] },
      selectedOptions: product.data.selectedOptions ?? [],
    });
  }
  return { kind: "verified", productFacts: facts };
}
export function renderCommerceProductFacts(
  facts: readonly CommerceProductFact[],
  locale: ModaSupportedLanguageTag,
  layout: {
    heading?: boolean;
    includeOptions?: boolean;
    compact?: boolean;
    showMissingDetails?: boolean;
  } = {},
): string {
  const [unavailable, incomplete, selected] = productFactMessages[locale];
  if (!facts.length) return unavailable;
  return facts
    .map((f) => {
      const labels = stockFactMessages[locale];
      const lines: string[] = [
        f.stock.status === "KNOWN"
          ? `${f.stock.scope === "VARIANT" ? labels[1] : labels[0]}: ${new Intl.NumberFormat(locale).format(f.stock.quantity)}`
          : f.stock.status === "NOT_TRACKED"
            ? labels[2]
            : labels[3],
      ];
      if (!layout.compact && f.description.text) lines.push(f.description.text);
      if (layout.compact) return lines.join("\n");
      const selectedLines = [
        ...new Set(f.selectedOptions.map((o) => `${o.name}: ${o.value}`)),
      ];
      const factLines = [
        ...f.attributes.items.map(
          (a) =>
            `${a.name}: ${a.values.length ? a.values.join(", ") : unavailable}`,
        ),
        ...(layout.includeOptions === false ? [] : f.options.items)
          .filter(
            (o) =>
              !f.attributes.items.some(
                (a) =>
                  a.name === o.name &&
                  JSON.stringify(a.values) === JSON.stringify(o.values),
              ),
          )
          .map(
            (o) =>
              `${o.name}: ${o.values.length ? o.values.join(", ") : unavailable}`,
          ),
      ];
      lines.push(
        ...new Set(factLines.filter((line) => !selectedLines.includes(line))),
      );
      if (layout.includeOptions !== false && selectedLines.length)
        lines.push(`${selected}:`, ...selectedLines);
      if (layout.includeOptions !== false && f.options.items.some((option) => option.values.length > 1))
        lines.push(catalogueLimitations[locale][1]);
      const detailGroups = [
        { status: f.description.status, visible: !!f.description.text.trim() },
        {
          status: f.attributes.status,
          visible: f.attributes.items.some(
            (attribute) => attribute.values.length > 0,
          ),
        },
        {
          status: f.options.status,
          visible:
            layout.includeOptions !== false &&
            f.options.items.some((option) => option.values.length > 0),
        },
      ];
      const showMissing = layout.showMissingDetails !== false;
      if (
        showMissing &&
        !selectedLines.length &&
        !detailGroups.some((group) => group.visible)
      )
        lines.push(unavailable);
      if (
        detailGroups.some(
          (group) =>
            group.status === "PARTIAL" && (showMissing || group.visible),
        )
      )
        lines.push(incomplete);
      return [...(layout.heading === false ? [] : [f.title]), ...lines].join("\n");
    })
    .join("\n\n");
}
