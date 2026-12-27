import {
  hasCanonicalCommerceRecommendationContract,
  readCommerceObservedShippingSelections,
} from "../recommendation-selection.js";
import type { CommerceResponseContract } from "../response.js";
import { CommerceToolOutputs } from "../schemas.js";
import type { CommerceRuntimeMessage } from "./graph/state.js";

export const PRODUCT_SELECTION_FIELDS = [
  "productRecommendations",
  "productDetailSelections",
  "productOptionSelections",
] as const;
/** Same current-turn product observation boundary for both production and preview hosts. */
export function hasObservedProducts(
  messages: readonly CommerceRuntimeMessage[],
): boolean {
  return messages.some((message) => {
    if (
      message.tool !== "commerce_search_products" &&
      message.tool !== "commerce_get_product"
    )
      return false;
    const result = message.result as {
      status?: string;
      data?: { products?: unknown[]; product?: unknown };
    } | null;
    return (
      result?.status === "OK" &&
      (Boolean(result.data?.product) || Boolean(result.data?.products?.length))
    );
  });
}
export function productSelectionFields(contract: CommerceResponseContract) {
  const properties = contract.detailsSchema.properties ?? {};
  return PRODUCT_SELECTION_FIELDS.filter((key) =>
    Object.hasOwn(properties, key),
  );
}

/** Recover an omitted reference only when current-turn product reads identify one exact pair. */
export function singleObservedProductDetail(
  messages: readonly CommerceRuntimeMessage[],
) {
  const pairs = new Map<
    string,
    { productId: string; variantId: string | null }
  >();
  let detailReadSucceeded = false;
  for (const message of messages) {
    const result = message.result as { status?: string; data?: unknown } | null;
    if (result?.status !== "OK") continue;
    if (
      message.tool === "commerce_find_similar_products" ||
      message.tool === "commerce_find_qualifying_products" ||
      message.tool === "commerce_get_shipping_information"
    )
      return null;
    if (message.tool === "commerce_get_product") {
      const parsed = CommerceToolOutputs.commerce_get_product.safeParse(
        result.data,
      );
      if (!parsed.success) return null;
      const product = parsed.data.product;
      if (!product) continue;
      const { productId, variantId } = product;
      pairs.set(JSON.stringify([productId, variantId]), { productId, variantId });
      detailReadSucceeded = true;
    } else if (message.tool === "commerce_search_products") {
      const parsed = CommerceToolOutputs.commerce_search_products.safeParse(
        result.data,
      );
      if (!parsed.success || parsed.data.truncated || parsed.data.cursor !== null)
        return null;
      for (const { productId, variantId } of parsed.data.products)
        pairs.set(JSON.stringify([productId, variantId]), {
          productId,
          variantId,
        });
    }
    if (pairs.size > 1) return null;
  }
  return detailReadSucceeded ? pairs.values().next().value ?? null : null;
}

/** Preserve the pinned contract; add a current-turn ANSWER constraint, never fabricated selections. */
export function productSelectionConstraint(
  contract: CommerceResponseContract,
  messages: readonly CommerceRuntimeMessage[] = [],
  provider?: "SHOPIFY" | "WOOCOMMERCE",
) {
  const fields = productSelectionFields(contract);
  const properties = contract.detailsSchema.properties ?? {};
  const canonical = hasCanonicalCommerceRecommendationContract(contract);
  const shipping = canonical
    ? readCommerceObservedShippingSelections(messages, provider)
    : [];
  const shippingAvailable = !canonical || shipping.length > 0;
  const genericPolicyAvailable =
    !canonical ||
    shipping.some((pair) => pair.productId === null && pair.variantId === null);
  return {
    anyOf: [
      { properties: { answerKind: { const: "REFER_TO_STORE" } } },
      {
        properties: {
          details: {
            anyOf: [
              ...fields.map((key) => ({
                required:
                  key === "productRecommendations" && canonical
                    ? [key, "productRecommendationVersion"]
                    : [key],
                properties: {
                  [key]: { type: "array", minItems: 1 },
                  ...(key === "productRecommendations" && canonical
                    ? { productRecommendationVersion: { const: "1" } }
                    : {}),
                },
              })),
              ...(shippingAvailable &&
              Object.hasOwn(properties, "shippingInformationSelection") &&
              (!canonical || Object.hasOwn(properties, "responseDisposition"))
                ? [
                    {
                      required: canonical
                        ? [
                            "shippingInformationSelection",
                            "responseDisposition",
                          ]
                        : ["shippingInformationSelection"],
                      ...(canonical
                        ? {
                            properties: {
                              responseDisposition: {
                                enum: [
                                  "STANDARD",
                                  "OUT_OF_SCOPE_REDIRECT",
                                  "SHIPPING_INFORMATION_UNVERIFIED",
                                ],
                              },
                              shippingInformationSelection: {
                                anyOf: shipping.map((pair) => ({
                                  properties: {
                                    productId: { const: pair.productId },
                                    variantId: { const: pair.variantId },
                                  },
                                })),
                              },
                            },
                          }
                        : {}),
                    },
                  ]
                : []),
              ...(genericPolicyAvailable &&
              Object.hasOwn(properties, "responseDisposition")
                ? [
                    {
                      required: ["responseDisposition"],
                      properties: {
                        responseDisposition: {
                          const: "SHIPPING_INFORMATION_UNVERIFIED",
                        },
                        ...(canonical &&
                        Object.hasOwn(
                          properties,
                          "shippingInformationSelection",
                        )
                          ? {
                              shippingInformationSelection: {
                                properties: {
                                  productId: { const: null },
                                  variantId: { const: null },
                                },
                              },
                            }
                          : {}),
                      },
                    },
                  ]
                : []),
            ],
          },
        },
      },
    ],
  };
}
