import { createHash } from "node:crypto";
import type { ConversationPreparedBrandImage } from "../brand-image.js";
import { renderCompositeRaster } from "./composite-raster.js";
import { loadCompositeFontAssets } from "./composite-font-assets.js";
import { readCompositeBrandSourceV2 } from "./composite-source-v2.js";
import type { SafeFetcher, VerifiedBrandImage } from "./contracts.js";

export type ConversationProductImageBranding = {
  shopName: string;
  logo?: ConversationPreparedBrandImage | null;
};

export async function loadProductRowLogo(
  logo: ConversationPreparedBrandImage,
  shopId: string,
  fetch: (url: string) => ReturnType<SafeFetcher["fetch"]>,
) {
  if (logo.origin.shopId !== shopId) return null;
  try {
    const source = readCompositeBrandSourceV2(logo);
    const { bytes, declaredContentType } = await fetch(source.publicUrl);
    if (
      declaredContentType !== source.contentType ||
      bytes.length !== source.sizeBytes ||
      createHash("sha256").update(bytes).digest("hex") !== source.contentSha256
    )
      return null;
    return { bytes, contentSha256: source.contentSha256 };
  } catch {
    return null;
  }
}

export async function renderBrandedProductRow(
  image: VerifiedBrandImage,
  shopName: string,
  logo: Awaited<ReturnType<typeof loadProductRowLogo>>,
  signal: AbortSignal,
) {
  const headerText = shopName.trim().replace(/\s+/gu, " ");
  const render = async (brand: typeof logo, fontSize: number) => {
    const textLeft = brand ? 144 : 26;
    return (
      await renderCompositeRaster(
        { logoBytes: brand?.bytes ?? null, productBytes: image.bytes, signal },
        { headerText, logo: brand, product: image },
        {
          canvasWidth: 1125,
          headerOnlyHeight: 112,
          withProductHeight: 600,
          logoLeft: 24,
          logoTop: 14,
          logoWidth: 94,
          logoHeight: 84,
          textLeft,
          textTop: 26,
          textWidth: 1125 - textLeft - 26,
          textHeight: 72,
          productLeft: 0,
          productTop: 112,
          productWidth: 1125,
          productHeight: 488,
        },
        { fontSize, spacing: 0, alignTextToLogo: true },
        { quality: 86, mozjpeg: true, chromaSubsampling: "4:2:0" },
        loadCompositeFontAssets,
      )
    ).image;
  };
  try {
    return await render(logo, 42);
  } catch {
    signal.throwIfAborted();
    return render(null, 28);
  }
}
