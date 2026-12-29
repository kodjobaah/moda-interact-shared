import assert from "node:assert/strict";
import test from "node:test";
import { findRecoveryReplyBasketPhoto } from "./recovery-basket-photo.js";

for (const platform of ["SHOPIFY", "WOOCOMMERCE"] as const) {
  const items = [1, 2, 3].map((id) => ({
    productId:
      platform === "SHOPIFY" ? `gid://shopify/Product/${id}` : String(id),
    variantId: null,
    title: `Product ${id}`,
    imageUrl: `https://shop.example/${id}.jpg`,
  }));
  const input = {
    shopId: "shop",
    shopDomain: "shop.example",
    platform,
    savedAt: "2026-12-27T00:00:00Z",
    basket: items,
  };

  test(`picks again for each ${platform} reply without using the previous result`, async () => {
    const choose = (random: () => number) =>
      findRecoveryReplyBasketPhoto(
        input,
        async ({ displayedPairs }) => displayedPairs[0].productId,
        { random },
      );
    assert.equal((await choose(() => 0.99))?.result, items[0]!.productId);
    assert.equal((await choose(() => 0))?.result, items[1]!.productId);
    assert.equal((await choose(() => 0))?.result, items[1]!.productId);
    assert.deepEqual(input.basket, items);
  });

  test(`skips missing and broken ${platform} images and does not retry duplicate items`, async () => {
    const [missing, broken, usable] = items as [
      (typeof items)[number],
      (typeof items)[number],
      (typeof items)[number],
    ];
    const attempted: string[] = [];
    const read: string[] = [];
    const found = await findRecoveryReplyBasketPhoto(
      {
        ...input,
        basket: [{ ...missing, imageUrl: null }, broken, broken, usable],
        readProduct: async (pair) => {
          read.push(pair.productId);
          return null;
        },
      },
      async ({ displayedPairs: [pair] }) => {
        attempted.push(pair.productId);
        if (pair.productId === broken.productId)
          throw Error("image unavailable");
        return "prepared";
      },
      { random: () => 0.99 },
    );
    assert.deepEqual(read, [missing.productId]);
    assert.deepEqual(attempted, [broken.productId, usable.productId]);
    assert.equal(found?.photo.displayedPairs[0].productId, usable.productId);
    assert.equal(found?.result, "prepared");
    assert.equal(
      await findRecoveryReplyBasketPhoto(input, async () => undefined),
      undefined,
    );
  });
}

test("a slow first candidate leaves time for the next one", async () => {
  const attempts: string[] = [];
  const keepAlive = setTimeout(() => {}, 1200);
  try {
    const selected = await findRecoveryReplyBasketPhoto(
      {
        basket: ["first", "second"].map((productId) => ({
          productId,
          imageUrl: `https://shop.example/${productId}.jpg`,
        })),
        savedAt: "2026-12-27T00:00:00Z",
        shopId: "shop",
        shopDomain: "shop.example",
        platform: "WOOCOMMERCE",
      },
      async ({ displayedPairs: [pair] }) => {
        attempts.push(pair.productId);
        return pair.productId === "first"
          ? new Promise<string>(() => {})
          : pair.productId;
      },
      { deadlineAt: Date.now() + 600, random: () => 0.99 },
    );
    assert.deepEqual(attempts, ["first", "second"]);
    assert.equal(selected?.result, "second");
  } finally {
    clearTimeout(keepAlive);
  }
});
