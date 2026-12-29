import { canonicalJson } from "../canonical-json.js";
import {
  composeCommerceWhatsAppPreview,
  type CommerceWhatsAppPreviewInput,
} from "./compose.js";
import {
  readCommonRecoveryLayoutReference,
  type CommonRecoveryLayoutReference,
} from "./common-recovery-layout.js";
import type { ConversationMediaDeliveryPlan } from "./brand-image.js";
import {
  DEFAULT_RECOVERY_REPLY_DELIVERY_PARTS,
  DEFAULT_RECOVERY_REPLY_LAYOUTS,
  type RecoveryReplyLayouts,
} from "../selection.js";
import type { RecoveryMultipartDeliveryPart } from "./recovery-multipart.js";
import { recoveryReplyLinkLabels } from "./recovery-reply-links.js";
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

function stripRepeatedReplyFrame(
  body: string,
  header: string,
  footer: string,
  variables: RecoveryReplyVariables,
  locale: string,
): string {
  // Keep the final line break so adjacent copies can share the same boundary.
  const original = body.trim();
  let answer = `\n${original}\n`;
  for (const section of [header.trim(), footer.trim()]) {
    if (!section) continue;
    const framed = `\n${section}\n`;
    let offset = answer.indexOf(framed);
    while (offset !== -1) {
      answer = answer.slice(0, offset) + answer.slice(offset + framed.length - 1);
      offset = answer.indexOf(framed);
    }
  }
  const urlPattern = /https?:\/\/[^\s<>"`]+/gu;
  const isFrameLink = (url: string) =>
    url === variables["checkout.url"] || url === variables["shop.websiteUrl"];

  const linkLabels = recoveryReplyLinkLabels(locale);
  const normalizeLabel = (label: string) =>
    label.replace(/[*_]/gu, "").replace(/[:：]\s*$/u, "").trim().toLowerCase();
  const linkLabelsByUrl = new Map([
    [variables["shop.websiteUrl"], [linkLabels.shop, "Shop", "Visit our shop"]],
    [
      variables["checkout.url"],
      [linkLabels.checkout, linkLabels.checkoutButton, "Return to your checkout", "Return to checkout", "Checkout"],
    ],
  ]);
  const isLinkLabel = (label: string, url: string) =>
    linkLabelsByUrl.get(url)?.some((candidate) => normalizeLabel(candidate) === normalizeLabel(label)) ?? false;

  // Read the labels from the rendered locale. Remove matching lines only when
  // the model also copied the corresponding verified footer link.
  const labelsByLinkLine = new Map<string, string[]>();
  let labels: string[] = [];
  for (const rawLine of footer.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.match(urlPattern)?.some(isFrameLink)) {
      labelsByLinkLine.set(line, labels.reverse());
      labels = [];
    } else {
      labels.push(line);
    }
  }
  const bodyLines: string[] = [];
  const replyLines = answer.split("\n");
  for (let index = 0; index < replyLines.length; index++) {
    const line = replyLines[index]!;
    const inlineLinks = [...line.matchAll(urlPattern)];
    let linkEnd = 0;
    // Some model replies include their own labels alongside the exact frame URLs.
    const copiedInlineLinks = inlineLinks.length && inlineLinks.every((match) => {
      const linkStart = match.index!;
      const matched = isLinkLabel(line.slice(linkEnd, linkStart), match[0]);
      linkEnd = linkStart + match[0].length;
      return matched;
    });
    if (copiedInlineLinks && !line.slice(linkEnd).trim()) continue;

    const trimmed = line.trim();
    const footerLabels = labelsByLinkLine.get(trimmed);
    if (!footerLabels && !isFrameLink(trimmed)) {
      bodyLines.push(line);
      continue;
    }
    let end = bodyLines.length;
    for (const label of footerLabels ?? []) {
      let preceding = end - 1;
      while (preceding >= 0 && !bodyLines[preceding]?.trim()) preceding--;
      if (bodyLines[preceding]?.trim() !== label) break;
      end = preceding;
    }
    if (end === bodyLines.length && isFrameLink(trimmed)) {
      let preceding = end - 1;
      while (preceding >= 0 && !bodyLines[preceding]?.trim()) preceding--;
      if (preceding >= 0 && isLinkLabel(bodyLines[preceding]!, trimmed))
        end = preceding;
    }
    bodyLines.length = end;
    if (bodyLines.at(-1)?.trim() === "") {
      while (index + 1 < replyLines.length && !replyLines[index + 1]?.trim()) index++;
    }
  }
  const cleaned = bodyLines.join("\n")
    .replace(urlPattern, (url) => isFrameLink(url) ? "" : url)
    .trim();
  return cleaned && cleaned === original ? body : cleaned;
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
  if (
    actual.kind === "rejected" &&
    (!input.acceptExactAiEnvelope || actual.reason !== "ALREADY_WRAPPED")
  ) {
    input.onRefusal?.("WRAPPER_BODY", actual.reason);
    return null;
  }
  const answer = input.acceptExactAiEnvelope
    ? stripRepeatedReplyFrame(body, header, footer, variables, reference.languageTag)
    : body;
  if (!answer && footer.endsWith(variables["checkout.url"]))
    return { header, body: answer, footer };
  const verified = answer === body ? actual : render(answer);
  if (verified.kind === "rejected") {
    input.onRefusal?.("WRAPPER_BODY", verified.reason);
    return null;
  }
  return verified.body === header + answer + footer
    ? { header, body: answer, footer }
    : null;
}

/** The verified answer that production places between the common layout boundaries. */
export function composePublishedRecoveryReplyAnswer(input: {
  envelope: CommerceWhatsAppPreviewInput["envelope"];
  verified: CommerceWhatsAppPreviewInput["presentation"];
  context: VerifiedWrapperContext;
  digest: PresentationDigest;
  layouts?: RecoveryReplyLayouts;
}) {
  const { context } = input;
  return composeCommerceWhatsAppPreview({
    responseStyle: "AGENT",
    envelope: input.envelope,
    presentation: input.verified,
    recoveryLayouts: input.layouts ?? DEFAULT_RECOVERY_REPLY_LAYOUTS,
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

/** The shopper sees the brand, then the available photos, then the complete answer. */
export function recoveryReplyBodyParts(
  boundaries: RecoveryReplyBoundaries,
  productRow?: ConversationMediaDeliveryPlan,
  maxDeliveryParts = DEFAULT_RECOVERY_REPLY_DELIVERY_PARTS,
): RecoveryMultipartDeliveryPart[] {
  const answer = boundaries.body + boundaries.footer;
  const includeProductRow = maxDeliveryParts >= 2 && productRow?.kind === "IMAGE";
  const foldHeader = maxDeliveryParts === 1 || (maxDeliveryParts === 2 && includeProductRow);
  return [
    ...(includeProductRow
      ? [
          {
            role: "PRODUCT" as const,
            plan: { ...productRow, body: "" },
          },
        ]
      : []),
    {
      role: "ANSWER",
      plan: {
        schemaVersion: 1,
        kind: "TEXT",
        body: foldHeader ? boundaries.header + answer : answer,
      },
    },
  ];
}
