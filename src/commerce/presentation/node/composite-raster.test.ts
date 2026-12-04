import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import sharp from "sharp";
import { renderCompositeRaster } from "./composite-raster.js";
import { loadCompositeFontAssets } from "./composite-font-assets.js";

const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const geometry = {
  canvasWidth: 1125,
  headerOnlyHeight: 300,
  withProductHeight: 900,
  logoLeft: 48,
  logoTop: 60,
  logoWidth: 180,
  logoHeight: 180,
  textLeft: 264,
  textTop: 24,
  textWidth: 813,
  textHeight: 252,
  productLeft: 0,
  productTop: 300,
  productWidth: 1125,
  productHeight: 600,
};
const typography = { fontSize: 44, spacing: 0 };
const jpeg = { quality: 86, mozjpeg: true, chromaSubsampling: "4:2:0" };
const jpegImage = (background: string) =>
  sharp({ create: { width: 1125, height: 600, channels: 3, background } })
    .jpeg()
    .toBuffer();

test("raster supports a product with or without a logo, preserving the header", async () => {
  const logoBytes = await jpegImage("#e00000");
  const productBytes = await jpegImage("#00b020");
  for (const logo of [null, { contentSha256: hash(logoBytes) }]) {
    const input = { logoBytes: logo ? logoBytes : null, productBytes };
    const provenance = {
      headerText: "Demo Store\nhttps://store.myshopify.com",
      logo,
      product: { contentSha256: hash(productBytes) },
    };
    const render = () =>
      renderCompositeRaster(input, provenance, geometry, typography, jpeg, loadCompositeFontAssets);
    const result = await render();
    assert.equal(result.image.width, 1125);
    assert.equal(result.image.height, 900);
    assert.deepEqual((await render()).image.bytes, result.image.bytes);
    const photo = await sharp(result.image.bytes)
      .extract({ left: 560, top: 600, width: 1, height: 1 })
      .raw()
      .toBuffer();
    assert.ok(photo[0] < 50 && photo[1] > 130);
    const header = await sharp(result.image.bytes)
      .extract({ left: 264, top: 24, width: 813, height: 252 })
      .raw()
      .toBuffer();
    assert.ok(header.some((channel) => channel < 100));
    const logoSlot = await sharp(result.image.bytes)
      .extract({ left: 138, top: 150, width: 1, height: 1 })
      .raw()
      .toBuffer();
    assert.ok(logo ? logoSlot[0] > 170 && logoSlot[1] < 50 : logoSlot.every((n) => n > 245));
  }
});

test("optional logo never bypasses immutable source-byte checks", async () => {
  const logoBytes = await jpegImage("#e00000");
  const productBytes = await jpegImage("#00b020");
  const p = {
    headerText: "Demo Store",
    logo: null,
    product: { contentSha256: hash(productBytes) },
  };
  const render = (input: Parameters<typeof renderCompositeRaster>[0], provenance = p) =>
    renderCompositeRaster(input, provenance, geometry, typography, jpeg, loadCompositeFontAssets);
  await assert.rejects(render({ logoBytes, productBytes }), { code: "SOURCE_IDENTITY_INVALID" });
  await assert.rejects(render({ logoBytes: null, productBytes: null }), { code: "SOURCE_IDENTITY_INVALID" });
  await assert.rejects(render({ logoBytes: null, productBytes: logoBytes }), { code: "SOURCE_IDENTITY_INVALID" });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(render({ logoBytes: null, productBytes, signal: controller.signal }), { code: "MEDIA_DEADLINE" });
});
