import { commerceStoreHostname } from "../schemas.js";
import { canonicalJson } from "../canonical-json.js";
import {
  composeCommerceWhatsAppPreview,
  type CommerceWhatsAppPreviewInput,
} from "./compose.js";
import {
  readCommonRecoveryLayoutReference,
  type CommonRecoveryLayoutReference,
} from "./common-recovery-layout.js";
import {
  buildConversationBrandImageDeliveryPlan,
  type ConversationMediaDeliveryPlan,
  type ConversationPreparedBrandImage,
} from "./brand-image.js";
import type { ConversationProductPair } from "./product-image.js";
import {
  buildRecoveryMultipartDeliveryPlan,
  type RecoveryMultipartDeliveryPart,
  MAX_RECOVERY_PRODUCT_PHOTOS,
} from "./recovery-multipart.js";
import type {
  PreparedWrapper,
  VerifiedWrapperContext,
  WrapperSlot,
} from "./wrapper-contracts.js";
import {
  readPreparedWrapper,
  type PresentationDigest,
} from "./wrapper-projection.js";
import { renderPreparedWrapper } from "./wrapper-render.js";
import { languageChoices, validDefinition } from "./wrapper-selection.js";

export type RecoveryReplyVariables = Readonly<{
  "shop.name": string;
  "shop.websiteUrl": string;
  "checkout.url": string;
}>;
export type RecoveryReplyBoundaries = Readonly<{
  header: string;
  body: string;
  footer: string;
}>;

export function recoveryCommonLayoutPolicy(prepared: PreparedWrapper): boolean {
  const header = prepared.header;
  if (
    !prepared.footer.every(
      (token) => token.kind === "text" && token.value === "",
    ) ||
    prepared.conditionals.length !== 1
  )
    return false;
  if (
    !header.every(
      (token) =>
        token.kind === "text" ||
        (token.kind === "variable" &&
          (token.name === "shop.name" || token.name === "shop.websiteUrl")),
    )
  )
    return false;
  if (
    header.filter(
      (token) => token.kind === "variable" && token.name === "shop.name",
    ).length !== 1
  )
    return false;
  const conditional = prepared.conditionals[0]!;
  if (
    conditional.when !== "checkout.available" ||
    !conditional.tokens.every(
      (token) =>
        token.kind === "text" ||
        (token.kind === "variable" &&
          (token.name === "shop.websiteUrl" || token.name === "checkout.url")),
    )
  )
    return false;
  const websiteCount = [...header, ...conditional.tokens].filter(
    (token) => token.kind === "variable" && token.name === "shop.websiteUrl",
  ).length;
  const checkoutCount = conditional.tokens.filter(
    (token) => token.kind === "variable" && token.name === "checkout.url",
  ).length;
  const last = conditional.tokens.at(-1);
  if (
    websiteCount !== 1 ||
    checkoutCount !== 1 ||
    last?.kind !== "variable" ||
    last.name !== "checkout.url"
  )
    return false;
  const prefix = conditional.tokens.slice(0, -1);
  let suffix = "";
  for (let index = prefix.length - 1; index >= 0; index--) {
    const token = prefix[index];
    if (token?.kind !== "text") break;
    suffix = token.value + suffix;
  }
  return (
    prefix.length === 0 ||
    suffix.endsWith("\n") ||
    (prefix.every((token) => token.kind === "text") && suffix === "")
  );
}

export function readPublishedRecoveryReplyLayout(
  raw: unknown,
  digest: PresentationDigest,
) {
  const parsed = readCommonRecoveryLayoutReference(raw, digest);
  return parsed.kind === "ok" &&
    recoveryCommonLayoutPolicy(parsed.reference.prepared)
    ? parsed
    : { kind: "invalid" as const };
}

/** Select only the published, reviewed SHARED layout for the reply locale. */
export function selectPublishedRecoveryReplyLayout(input: {
  slots: readonly WrapperSlot[];
  context: VerifiedWrapperContext;
  preferred?: string | null;
  digest: PresentationDigest;
}) {
  const { slots, context, preferred, digest } = input;
  const matches = slots.filter((slot) => slot.audience === "SHARED");
  if (matches.length !== 1) return null;
  const slot = matches[0]!;
  if (!validDefinition(slot.definition, slot)) return null;
  const choices = languageChoices({
    conversationTag: context.conversationLanguageTag,
    merchantTag: context.merchantLanguageTag,
    preferredTag: preferred,
    platformFallbackTag: null,
  });
  if (choices === "invalid") return null;
  const locale = choices
    .map((tag) =>
      slot.definition.locales.find((entry) => entry.languageTag === tag),
    )
    .find(Boolean);
  if (
    !locale ||
    locale.providerLanguageCode !== null ||
    locale.status !==
      (locale.languageTag === "en" ? "SOURCE_SAVED" : "REVIEWED") ||
    (locale.languageTag !== "en" &&
      (!locale.reviewedAt || !locale.reviewedByAdminId))
  )
    return null;
  const prepared = readPreparedWrapper(
    locale.localeAst,
    locale.contentHash,
    digest,
  );
  if (prepared.kind !== "ok") return null;
  const parsed = readPublishedRecoveryReplyLayout(
    {
      schemaVersion: 1,
      definitionId: slot.definitionId,
      sourceHash: slot.definition.sourceHash,
      localeId: locale.id,
      languageTag: locale.languageTag,
      contentHash: locale.contentHash,
      prepared: prepared.prepared,
    },
    digest,
  );
  return parsed.kind === "ok" ? { slot, reference: parsed.reference } : null;
}

/** Derive the physical parts from the same authored renderer as the logical reply. */
export function renderPublishedRecoveryReplyBoundaries(input: {
  reference: CommonRecoveryLayoutReference;
  variables: RecoveryReplyVariables;
  body: string;
  shopId: string;
  conversationId: string;
  digest: PresentationDigest;
  acceptExactAiEnvelope?: boolean;
  onRefusal?: (stage: string, reason: string) => void;
}): RecoveryReplyBoundaries | null {
  const { reference, variables, body, shopId, conversationId, digest } = input;
  if (readPublishedRecoveryReplyLayout(reference, digest).kind !== "ok")
    return null;
  const context: VerifiedWrapperContext = {
    conversationId,
    shopId,
    conversationLanguageTag: reference.languageTag,
    merchantLanguageTag: null,
    checkoutAvailable: true,
    variables,
  };
  const material = canonicalJson([reference.prepared, variables, body]);
  let marker: string | null = null;
  for (let index = 0; index < 4; index++) {
    const candidate = `__MODA_COMMON_BODY_${digest(`${material}:${index}`)}__`;
    if (!material.includes(candidate)) {
      marker = candidate;
      break;
    }
  }
  if (!marker) return null;
  const render = (responseBody: string) =>
    renderPreparedWrapper({
      prepared: reference.prepared,
      context,
      responseBody,
    });
  const probe = render(marker);
  if (probe.kind !== "rendered") {
    input.onRefusal?.("WRAPPER_PROBE", probe.reason);
    return null;
  }
  const at = probe.body.indexOf(marker);
  if (at < 0 || probe.body.lastIndexOf(marker) !== at) return null;
  const header = probe.body.slice(0, at);
  const footer = probe.body.slice(at + marker.length);
  const actual = render(body);
  if (actual.kind === "rendered")
    return actual.body === header + body + footer
      ? { header, body, footer }
      : null;
  if (input.acceptExactAiEnvelope && actual.reason === "ALREADY_WRAPPED") {
    const answer = body.slice(header.length, body.length - footer.length);
    const verified = render(answer);
    if (verified.kind === "rendered" && verified.body === body)
      return { header, body: answer, footer };
  }
  input.onRefusal?.("WRAPPER_BODY", actual.reason);
  return null;
}

/** The verified answer that production places between the common layout boundaries. */
export function composePublishedRecoveryReplyAnswer(input: {
  envelope: CommerceWhatsAppPreviewInput["envelope"];
  verified: CommerceWhatsAppPreviewInput["presentation"];
  context: VerifiedWrapperContext;
  digest: PresentationDigest;
}) {
  const { context } = input;
  return composeCommerceWhatsAppPreview({
    responseStyle: "AGENT",
    envelope: input.envelope,
    presentation: input.verified,
    ...(context.conversationLanguageTag
      ? { locale: context.conversationLanguageTag }
      : {}),
    brandName:
      context.variables["shopBrand.brandName"] ??
      context.variables["shop.name"] ??
      null,
    wrapper: {
      slots: [],
      context,
      digest: input.digest,
      platformFallbackLanguageTag: null,
    },
  });
}

/** Plain or branded header for the exact verified merchant. */
export function buildPublishedRecoveryReplyHeader(input: {
  body: string;
  shopId: string;
  websiteUrl: string;
  logo?: ConversationPreparedBrandImage | null;
  publicOrigin?: string;
}) {
  const { body, shopId, websiteUrl, logo, publicOrigin } = input;
  const plan = { schemaVersion: 1, kind: "TEXT", body } as const;
  if (
    Array.from(body).length > 1024 ||
    !logo ||
    publicOrigin !== logo.publicOrigin ||
    logo.origin.shopId !== shopId ||
    !["LOGO", "SQUARE_LOGO"].includes(logo.origin.role) ||
    logo.origin.shopDomain !== commerceStoreHostname(websiteUrl)
  )
    return plan;
  const result = buildConversationBrandImageDeliveryPlan({
    plan,
    origin: logo.origin,
    publicOrigin,
    image: logo,
  });
  return result.plan.kind === "BRAND_IMAGE" ? result.plan : plan;
}

/** The non-composite production delivery layout. All media is supplied by the host. */
export function recoveryReplyProductCaption(
  boundaries: RecoveryReplyBoundaries,
  brandedMainReply: boolean,
): string {
  const answer = boundaries.body + boundaries.footer;
  return !brandedMainReply && Array.from(answer).length <= 1024
    ? answer
    : boundaries.footer;
}

/** The shopper sees the brand, then the available photos, then the complete answer. */
export function recoveryReplyBodyParts(
  boundaries: RecoveryReplyBoundaries,
  products: readonly ConversationMediaDeliveryPlan[],
): RecoveryMultipartDeliveryPart[] {
  return [
    ...products.flatMap((plan) =>
      plan.kind === "IMAGE"
        ? [
            {
              role: "PRODUCT" as const,
              plan: { ...plan, body: boundaries.footer },
            },
          ]
        : [],
    ),
    {
      role: "ANSWER",
      plan: {
        schemaVersion: 1,
        kind: "TEXT",
        body: boundaries.body + boundaries.footer,
      },
    },
  ];
}

/** Prepare each selected product independently so a missing image never hides other photos. */
export async function prepareRecoveryReplyPhotos(input: {
  pairs: readonly ConversationProductPair[];
  shopId: string;
  prepare: (
    pair: ConversationProductPair,
    index: number,
  ) => Promise<ConversationMediaDeliveryPlan>;
}): Promise<Extract<ConversationMediaDeliveryPlan, { kind: "IMAGE" }>[]> {
  const seen = new Set<string>();
  const pairs = input.pairs
    .filter((pair) => {
      const key = JSON.stringify([pair.productId, pair.variantId]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_RECOVERY_PRODUCT_PHOTOS);
  const prepared = await Promise.allSettled(pairs.map(input.prepare));
  return prepared.flatMap((result, index) => {
    if (result.status !== "fulfilled" || result.value.kind !== "IMAGE")
      return [];
    const image = result.value.image;
    const pair = pairs[index]!;
    return image.shopId === input.shopId &&
      image.productId === pair.productId &&
      image.variantId === pair.variantId
      ? [result.value]
      : [];
  });
}

export function buildPublishedRecoveryReplyParts(input: {
  boundaries: RecoveryReplyBoundaries;
  checkoutUrl: string;
  header: Extract<
    ConversationMediaDeliveryPlan,
    { kind: "TEXT" | "BRAND_IMAGE" }
  >;
  product?: ConversationMediaDeliveryPlan | null;
  brandedMainReply: boolean;
}) {
  const { boundaries, checkoutUrl, header, product, brandedMainReply } = input;
  const body = boundaries.header + boundaries.body + boundaries.footer;
  const answerBody = boundaries.body + boundaries.footer;
  const parts: RecoveryMultipartDeliveryPart[] = [];
  if (brandedMainReply) {
    const main =
      Array.from(body).length <= 1024 && header.kind === "BRAND_IMAGE"
        ? { ...header, body }
        : ({ schemaVersion: 1, kind: "TEXT", body } as const);
    if (main.kind === "BRAND_IMAGE" || product?.kind === "IMAGE")
      parts.push({ role: "HEADER", plan: main });
    else parts.push({ role: "ANSWER", plan: main });
    if (product?.kind === "IMAGE")
      parts.push({ role: "PRODUCT", plan: product });
  } else {
    parts.push({ role: "HEADER", plan: header });
    if (product?.kind === "IMAGE") {
      parts.push({ role: "PRODUCT", plan: product });
      if (Array.from(answerBody).length > 1024)
        parts.push({
          role: "ANSWER",
          plan: { schemaVersion: 1, kind: "TEXT", body: answerBody },
        });
    } else
      parts.push({
        role: "ANSWER",
        plan: { schemaVersion: 1, kind: "TEXT", body: answerBody },
      });
  }
  try {
    return buildRecoveryMultipartDeliveryPlan({ parts, checkoutUrl });
  } catch {
    return buildRecoveryMultipartDeliveryPlan({
      parts: [
        { role: "ANSWER", plan: { schemaVersion: 1, kind: "TEXT", body } },
      ],
      checkoutUrl,
    });
  }
}
