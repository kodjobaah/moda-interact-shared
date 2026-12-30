import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  MAX_RECOVERY_DELIVERY_PARTS,
  buildCompactRecoveryReplyDeliveryPlan,
  buildRecoveryCheckoutButtonPayload,
  RecoveryMultipartDeliveryPartSchema,
  RecoveryMultipartDeliveryPlanSchema,
  buildRecoveryMultipartDeliveryPlan,
  parseRecoveryMultipartDeliveryPlan,
  digestRecoveryMultipartDeliveryPlan,
  recoveryReplyBodyParts,
  ConversationDeliveryPlanSchema,
  ConversationMediaDeliveryPlanSchema,
  digestConversationMediaDeliveryPlan,
  digestConversationDeliveryPlan,
  stableJson,
  type RecoveryMultipartDeliveryPart,
} from "./index.js";
const checkoutUrl =
  "https://shop.example/checkouts/recover?key=synthetic&locale=en";
const footer = `\n\n──────────\n${checkoutUrl}`;
const hash = (body: string) => createHash("sha256").update(body).digest("hex");
const productImage = {
  schemaVersion: 1 as const,
  shopId: "shop-1",
  productId: "30",
  variantId: null,
  publicUrl: "https://media.example/product.jpg",
  objectKey: `conversation-products/v1/${"a".repeat(64)}/${"b".repeat(64)}/${"c".repeat(64)}.jpg`,
  contentSha256: "c".repeat(64),
  contentType: "image/jpeg" as const,
  byteLength: 500,
  width: 1125 as const,
  height: 600 as const,
};
const brandImage = {
  schemaVersion: 1 as const,
  origin: {
    kind: "SHOP_BRAND" as const,
    shopId: "shop-1",
    shopDomain: "shop.example",
    role: "LOGO" as const,
    sourceGeneration: 1,
    sourceFingerprint: `sha256:${"a".repeat(64)}`,
  },
  status: "READY" as const,
  kind: "R2_DERIVATIVE" as const,
  publicOrigin: "https://media.example",
  publicUrl: `https://media.example/shop-brands/shop.example/logo/sha256-${"b".repeat(64)}.jpg`,
  objectKey: `shop-brands/shop.example/logo/sha256-${"b".repeat(64)}.jpg`,
  contentSha256: "b".repeat(64),
  contentType: "image/jpeg" as const,
  sizeBytes: 500,
  width: 1125 as const,
  height: 600 as const,
  verifiedAt: "2026-11-13T00:00:00Z",
};
const header: RecoveryMultipartDeliveryPart = {
  role: "HEADER",
  plan: {
    schemaVersion: 1,
    kind: "BRAND_IMAGE",
    body: `Example shop\nhttps://shop.example${footer}`,
    image: brandImage,
  },
};
const product = (
  body = `Verified product answer${footer}`,
): Extract<RecoveryMultipartDeliveryPart, { role: "PRODUCT" }> => ({
  role: "PRODUCT",
  plan: { schemaVersion: 1, kind: "IMAGE", body, image: productImage },
});
const answer = (
  body = `Complete answer${footer}`,
): Extract<RecoveryMultipartDeliveryPart, { role: "ANSWER" }> => ({
  role: "ANSWER",
  plan: { schemaVersion: 1, kind: "TEXT", body },
});
const raw = (parts: unknown[]) => ({
  schemaVersion: 1,
  kind: "RECOVERY_MULTIPART",
  parts,
});
const build = (parts: RecoveryMultipartDeliveryPart[]) =>
  buildRecoveryMultipartDeliveryPlan({ parts, checkoutUrl });

test("ordered short-answer layout separates logo and product with exact footer on both physical parts", () => {
  assert.equal(MAX_RECOVERY_DELIVERY_PARTS, 3);
  const plan = build([header, product()]);
  assert.deepEqual(plan, raw([header, product()]));
  assert.equal(plan.parts[0]!.plan.kind, "BRAND_IMAGE");
  assert.equal(plan.parts[1]!.plan.kind, "IMAGE");
  assert.ok(plan.parts.every((part) => part.plan.body.endsWith(footer)));
});
test("places the checkout footer only after the answer for every ordered part limit", () => {
  const boundaries = {
    header: "Example shop\n",
    body: "Verified answer",
    footer,
  };
  const row = product().plan;
  const orderedHeader = {
    ...header,
    plan: { ...header.plan, body: boundaries.header },
  };
  const buildOrdered = (parts: RecoveryMultipartDeliveryPart[]) =>
    buildRecoveryMultipartDeliveryPlan({
      parts,
      checkoutUrl,
      checkoutFooter: "FINAL_PART",
    });
  const parts = recoveryReplyBodyParts(boundaries, row, 3);
  assert.deepEqual(
    buildOrdered([orderedHeader, ...parts]).parts.map(({ role, plan }) => [
      role,
      plan.body,
    ]),
    [
      ["HEADER", boundaries.header],
      ["PRODUCT", ""],
      ["ANSWER", `Verified answer${footer}`],
    ],
  );
  assert.deepEqual(
    buildOrdered(recoveryReplyBodyParts(boundaries, row, 2))
      .parts.map(({ role, plan }) => [role, plan.body]),
    [
      ["PRODUCT", ""],
      ["ANSWER", boundaries.header + boundaries.body + footer],
    ],
  );
  assert.deepEqual(buildOrdered(recoveryReplyBodyParts(boundaries, row, 1)).parts, [
    answer(boundaries.header + boundaries.body + footer),
  ]);
  assert.throws(() => buildOrdered([orderedHeader, parts[0]!, answer(boundaries.body)]));
});
test("long authored answer is preserved byte for byte in a third TEXT part rather than truncated", () => {
  const authored = `Human text with its own divider ────────── and URL https://other.example/leave-this\n${"Long answer. ".repeat(100)}`;
  const body = authored + footer;
  const plan = build([header, product(`Product photo${footer}`), answer(body)]);
  assert.deepEqual(
    plan.parts.map((part) => part.role),
    ["HEADER", "PRODUCT", "ANSWER"],
  );
  assert.equal(plan.parts[2]!.plan.body, body);
  assert.throws(() => build([header, product(body)]));
});
test("missing logo uses text header, no-product replies and whole TEXT fallback retain full text", () => {
  const textHeader: RecoveryMultipartDeliveryPart = {
    role: "HEADER",
    plan: { schemaVersion: 1, kind: "TEXT", body: header.plan.body },
  };
  for (const parts of [
    [textHeader, product()],
    [textHeader, answer()],
    [header, answer()],
    [answer()],
  ])
    assert.deepEqual(build(parts).parts, parts);
});
test("order is bounded and contiguous by manifest array; duplicate or incomplete roles are refused", () => {
  for (const parts of [
    [],
    [product()],
    [product(), header],
    [answer(), header],
    [header, header],
    [header, product(), product()],
    [header, answer(), product()],
    [header, product(), answer(), answer()],
  ])
    assert.equal(
      RecoveryMultipartDeliveryPlanSchema.safeParse(raw(parts)).success,
      false,
      JSON.stringify(parts.map((part) => part.role)),
    );
  assert.equal(
    RecoveryMultipartDeliveryPlanSchema.safeParse({
      ...raw([answer()]),
      ordinal: 0,
    }).success,
    false,
  );
  assert.equal(
    RecoveryMultipartDeliveryPlanSchema.safeParse({
      ...raw([answer()]),
      schemaVersion: 2,
    }).success,
    false,
  );
});
test("roles cannot disguise product media as shop branding or add cover media/fake product provenance", () => {
  for (const part of [
    { role: "HEADER", plan: product().plan },
    { role: "PRODUCT", plan: header.plan },
    { role: "ANSWER", plan: product().plan },
    { ...header, extra: true },
    { role: "FOOTER", plan: answer().plan },
  ])
    assert.equal(
      RecoveryMultipartDeliveryPartSchema.safeParse(part).success,
      false,
    );
  const coverKey = brandImage.objectKey.replace("/logo/", "/cover_image/");
  const cover = {
    ...brandImage,
    origin: { ...brandImage.origin, role: "COVER_IMAGE" },
    objectKey: coverKey,
    publicUrl: `${brandImage.publicOrigin}/${coverKey}`,
  };
  assert.equal(
    RecoveryMultipartDeliveryPartSchema.safeParse({
      ...header,
      plan: { ...header.plan, image: cover },
    }).success,
    false,
  );
  assert.equal(
    RecoveryMultipartDeliveryPlanSchema.safeParse(
      raw([
        header,
        {
          role: "PRODUCT",
          plan: {
            ...product().plan,
            image: { ...productImage, shopId: "foreign" },
          },
        },
      ]),
    ).success,
    false,
  );
  assert.equal(
    RecoveryMultipartDeliveryPartSchema.safeParse({
      ...header,
      plan: { ...header.plan, image: { ...brandImage, productId: "fake" } },
    }).success,
    false,
  );
});
test("every physical footer must be the host trusted URL on its own exact final line", () => {
  for (const body of [
    "No footer",
    `Answer ${checkoutUrl}`,
    `https://evil.example/${checkoutUrl}`,
    `Answer\n${checkoutUrl}/other`,
    `Answer\n${checkoutUrl} `,
    `Answer\n${checkoutUrl}\n`,
    `Answer\nhttps://other.example/checkouts/recover`,
  ])
    assert.throws(() => build([header, answer(body)]), {
      code: "RECOVERY_CHECKOUT_FOOTER_INVALID",
    });
  assert.throws(() =>
    build([
      answer(),
      { ...product(), plan: { ...product().plan, body: "No footer" } },
    ]),
  );
  assert.equal(
    parseRecoveryMultipartDeliveryPlan(raw([answer(checkoutUrl)]), checkoutUrl)
      .parts[0]!.plan.body,
    checkoutUrl,
  );
  assert.throws(() =>
    parseRecoveryMultipartDeliveryPlan(
      { ...raw([answer()]), checkoutUrl },
      checkoutUrl,
    ),
  );
});
test("the trusted URL is explicit and safe; authority is never extracted from a part body", () => {
  for (const unsafe of [
    "javascript:alert(1)",
    "http://shop.example/checkout",
    "https://u:p@shop.example/checkout",
    checkoutUrl + "#fragment",
    checkoutUrl + "\n",
    "",
    " " + checkoutUrl,
  ])
    assert.throws(() =>
      buildRecoveryMultipartDeliveryPlan({
        parts: [answer()],
        checkoutUrl: unsafe,
      }),
    );
  assert.throws(
    () =>
      parseRecoveryMultipartDeliveryPlan(
        raw([answer()]),
        "https://other.example/recover",
      ),
    { code: "RECOVERY_CHECKOUT_FOOTER_INVALID" },
  );
});
test("caption limits count Unicode codepoints; existing text length contract and authored control protections remain", () => {
  const points = Array.from(footer).length;
  const exact = "😀".repeat(1024 - points) + footer;
  assert.equal(Array.from(exact).length, 1024);
  assert.equal(build([header, product(exact)]).parts[1]!.plan.body, exact);
  assert.throws(() => build([header, product("😀" + exact)]));
  const full = "x".repeat(4096 - footer.length) + footer;
  assert.equal(build([header, answer(full)]).parts[1]!.plan.body.length, 4096);
  assert.throws(() => build([header, answer("x" + full)]));
  for (const body of ["", "   ", `bad\u0000${footer}`, `bad\u007f${footer}`])
    assert.throws(() => build([answer(body)]));
});
test("multipart is additive and digests bind exact roles, order, bodies and verified media metadata", () => {
  const plan = build([header, product()]);
  assert.equal(
    ConversationMediaDeliveryPlanSchema.safeParse(plan).success,
    false,
  );
  assert.equal(ConversationDeliveryPlanSchema.safeParse(plan).success, false);
  const digest = digestRecoveryMultipartDeliveryPlan(plan, hash);
  assert.equal(digest, hash(stableJson(plan)));
  for (const changed of [
    build([header, answer()]),
    build([header, product(`Other answer${footer}`)]),
    build([
      {
        ...header,
        plan: { ...header.plan, body: `Another shop name${footer}` },
      },
      product(),
    ]),
  ])
    assert.notEqual(digest, digestRecoveryMultipartDeliveryPlan(changed, hash));
  const changedImage = { ...productImage, byteLength: 501 };
  assert.notEqual(
    digest,
    digestRecoveryMultipartDeliveryPlan(
      build([
        header,
        {
          role: "PRODUCT",
          plan: {
            schemaVersion: 1,
            kind: "IMAGE",
            body: product().plan.body,
            image: changedImage,
          },
        },
      ]),
      hash,
    ),
  );
  const legacy = answer().plan;
  assert.ok(legacy.kind === "TEXT");
  assert.equal(
    digestConversationMediaDeliveryPlan(legacy, hash),
    digestConversationDeliveryPlan(
      ConversationDeliveryPlanSchema.parse(legacy),
      hash,
    ),
  );
});

test("one complete branded or text HEADER preserves the answer and trusted footer", () => {
  const body = `Example shop\nhttps://shop.example\nComplete answer${footer}`;
  for (const plan of [
    { ...header.plan, body },
    { schemaVersion: 1 as const, kind: "TEXT" as const, body },
    {
      ...header.plan,
      body,
      image: {
        ...brandImage,
        origin: { ...brandImage.origin, role: "SQUARE_LOGO" as const },
        objectKey: brandImage.objectKey.replace("/logo/", "/square_logo/"),
        publicUrl: brandImage.publicUrl.replace("/logo/", "/square_logo/"),
      },
    },
  ]) {
    const parts: RecoveryMultipartDeliveryPart[] = [{ role: "HEADER", plan }];
    assert.deepEqual(build(parts), raw(parts));
    assert.deepEqual(
      parseRecoveryMultipartDeliveryPlan(raw(parts), checkoutUrl),
      raw(parts),
    );
  }
});
test("single HEADER retains Unicode caption, footer and verified-media boundaries", () => {
  const exact = "😀".repeat(1024 - Array.from(footer).length) + footer;
  const single = (body: string) => [
    { ...header, plan: { ...header.plan, body } },
  ];
  assert.equal(build(single(exact)).parts[0]!.plan.body, exact);
  assert.throws(() => build(single("😀" + exact)));
  for (const body of [
    "No footer",
    `Answer\n${checkoutUrl} `,
    `Answer\n${checkoutUrl}\n`,
    `Answer\nhttps://other.example/recover`,
    `bad\u0000${footer}`,
  ])
    assert.throws(() => build(single(body)));
  for (const image of [
    { ...brandImage, status: "PENDING" },
    { ...brandImage, publicUrl: "https://evil.example/logo.jpg" },
    { ...brandImage, origin: { ...brandImage.origin, role: "COVER_IMAGE" } },
    { ...brandImage, contentSha256: "invalid" },
  ])
    assert.equal(
      RecoveryMultipartDeliveryPlanSchema.safeParse(
        raw([{ ...header, plan: { ...header.plan, image } }]),
      ).success,
      false,
    );
  assert.throws(() =>
    parseRecoveryMultipartDeliveryPlan(
      raw(single(exact)),
      "https://other.example/recover",
    ),
  );
});

test("all previously valid orders preserve exact serialized bytes and digest inputs", () => {
  for (const parts of [
    [answer()],
    [header, answer()],
    [header, product()],
    [header, product(), answer()],
  ]) {
    const original = raw(parts);
    assert.equal(stableJson(build(parts)), stableJson(original));
    assert.equal(
      digestRecoveryMultipartDeliveryPlan(build(parts), hash),
      hash(stableJson(original)),
    );
  }
});

const compactInput = {
  shopName: "Example shop",
  shopUrl: "https://shop.example",
  checkoutUrl,
  answer: "Orders ship in 3–5 working days.",
  locale: "en",
  image: productImage,
  maxDeliveryParts: 2,
};

test("a single WhatsApp bubble contains the photo, full answer, shop link and original checkout destination", () => {
  const parts = buildCompactRecoveryReplyDeliveryPlan(compactInput).parts;
  assert.equal(parts.length, 1);
  const plan = parts[0]!.plan;
  assert.equal(plan.kind, "CTA_URL");
  assert.deepEqual(
    buildRecoveryCheckoutButtonPayload(plan),
    {
      messaging_product: "whatsapp",
      type: "interactive",
      interactive: {
        type: "cta_url",
        header: { type: "image", image: { link: productImage.publicUrl } },
        body: { text: compactInput.answer },
        footer: { text: compactInput.shopUrl },
        action: { name: "cta_url", parameters: { display_text: "Return to checkout", url: checkoutUrl } },
      },
    },
  );
  assert.deepEqual(build(parts).parts, parts);
  assert.throws(() => buildRecoveryMultipartDeliveryPlan({
    parts,
    checkoutUrl: "https://other.example/checkout",
  }));
});

test("an address that exceeds the footer allowance follows the answer inside the body", () => {
  const shopUrl = `https://shop.example/${"a".repeat(60)}`;
  const [part] = buildCompactRecoveryReplyDeliveryPlan({ ...compactInput, shopUrl }).parts;
  assert.equal(part!.plan.kind, "CTA_URL");
  assert.equal(part!.plan.footer, undefined);
  assert.equal(part!.plan.body, `${compactInput.answer}\n\n${shopUrl}`);
});

test("the body limit switches to a photo and a second bubble with the full answer and both links", () => {
  const answerAtLimit = "a".repeat(1024);
  assert.equal(buildCompactRecoveryReplyDeliveryPlan({ ...compactInput, answer: answerAtLimit }).parts.length, 1);
  const fullAnswer = answerAtLimit + "b";
  const parts = buildCompactRecoveryReplyDeliveryPlan({ ...compactInput, answer: fullAnswer }).parts;
  assert.deepEqual(
    parts,
    [product(""), answer(`${fullAnswer}\n\nShop: ${compactInput.shopUrl}\nReturn to your checkout:\n${checkoutUrl}`)],
  );
  assert.deepEqual(buildRecoveryMultipartDeliveryPlan({ parts, checkoutUrl, checkoutFooter: "FINAL_PART" }).parts, parts);
});

test("the two-bubble fallback keeps both URLs and the full answer at the text limit", () => {
  const links = `\n\n${compactInput.shopUrl}\n${checkoutUrl}`;
  const fullAnswer = "a".repeat(4096 - links.length);
  assert.deepEqual(
    buildCompactRecoveryReplyDeliveryPlan({ ...compactInput, answer: fullAnswer }).parts,
    [product(""), answer(fullAnswer + links)],
  );
});

test("an unavailable photo keeps the shop name, full answer and links in one message", () => {
  const parts = buildCompactRecoveryReplyDeliveryPlan({ ...compactInput, image: undefined }).parts;
  assert.deepEqual(parts, [
    answer(`Example shop\n\n${compactInput.answer}\n\n${compactInput.shopUrl}\n${checkoutUrl}`),
  ]);
});

test("invalid optional media keeps the original model reply and links", () => {
  const plan = buildCompactRecoveryReplyDeliveryPlan({
    ...compactInput,
    image: { ...productImage, objectKey: "unprepared-photo" },
  });
  assert.deepEqual(plan.parts, [
    answer(`Example shop\n\n${compactInput.answer}\n\n${compactInput.shopUrl}\n${checkoutUrl}`),
  ]);
});
