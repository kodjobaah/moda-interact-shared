import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { RecoveryCompositeRenderError } from "./composite-render-errors.js";

const fontSha =
  "7da195a74c55bef988d0d48f9508bd5d849425c1770dba5d7bfc6ce9ed848954";
const licenseSha =
  "7a083b136e64d064794c3419751e5c7dd10d2f64c108fe5ba161eae5e5958a93";
const hash = (v: string | Buffer) =>
  createHash("sha256").update(v).digest("hex");

/** Pinned semantic resource identity, independent of JSON formatting. */
export const COMPOSITE_FONT_RESOURCE_V2 = Object.freeze({
  schemaVersion: 1,
  fontId: "DEJAVU_SANS_2_37",
  fontSha256: fontSha,
  licenseSha256: licenseSha,
  coverageSha256:
    "4f7b61ab9a530ba988efa8b6e87cfed72b7e06a08d0f3422eed89094c7a3e8ed",
});

/** Bounded resolution works from source and split bundled chunks; no host-font search. */
async function assetsDirectory(): Promise<URL> {
  let directory = new URL(".", import.meta.url);
  for (let depth = 0; depth < 6; depth++) {
    try {
      const metadata = JSON.parse(
        await readFile(new URL("package.json", directory), "utf8"),
      );
      if (metadata.name === "@modainteract/moda-interact-shared")
        return new URL("assets/recovery-composite/", directory);
    } catch {
      /* Only the bounded package ancestor chain is inspected. */
    }
    directory = new URL("../", directory);
  }
  throw new Error("Composite font package directory not found");
}

async function readResources(root: URL) {
  const fontUrl = new URL("DejaVuSans.ttf", root);
  const [font, coverageText] = await Promise.all([
    readFile(fontUrl),
    readFile(new URL("coverage.json", root), "utf8"),
  ]);
  if (!font.length) throw new Error("Composite font file is empty");
  const points: unknown = JSON.parse(coverageText);
  if (
    !Array.isArray(points) ||
    points.length !== 5918 ||
    !points.every(
      (cp) =>
        Number.isInteger(cp) &&
        cp >= 0 &&
        cp <= 0x10ffff &&
        (cp < 0xd800 || cp > 0xdfff),
    )
  )
    throw new Error("Invalid composite font Unicode coverage");
  const coverage = new Set<number>(points);
  if (coverage.size !== points.length)
    throw new Error("Duplicate composite font Unicode coverage entries");
  return {
    font,
    assets: {
      fontfile: fileURLToPath(fontUrl),
      coverage,
      manifest: COMPOSITE_FONT_RESOURCE_V2,
    },
  };
}

/**
 * Build/release gate (also used for caller-supplied resource overrides).
 * The sorted scalar set with a final LF reproduces the original pinned digest,
 * irrespective of whitespace, line endings or ordering in the JSON file.
 */
export async function verifyCompositeFontAssets(directory?: URL) {
  const root = directory ?? (await assetsDirectory());
  const { font, assets } = await readResources(root);
  const [license, manifestText] = await Promise.all([
    readFile(new URL("LICENSE.txt", root)),
    readFile(new URL("manifest.json", root), "utf8"),
  ]);
  const manifest: unknown = JSON.parse(manifestText);
  if (
    !manifest ||
    typeof manifest !== "object" ||
    Array.isArray(manifest) ||
    Object.keys(manifest).length !==
      Object.keys(COMPOSITE_FONT_RESOURCE_V2).length ||
    !Object.entries(COMPOSITE_FONT_RESOURCE_V2).every(
      ([key, value]) => (manifest as Record<string, unknown>)[key] === value,
    )
  )
    throw new Error("Composite font manifest identity mismatch");
  if (hash(font) !== fontSha)
    throw new Error("Composite font file identity mismatch");
  if (hash(license) !== licenseSha)
    throw new Error("Composite font license identity mismatch");
  const canonicalCoverage = JSON.stringify(
    [...assets.coverage].sort((a, b) => a - b),
  );
  if (
    hash(`${canonicalCoverage}\n`) !== COMPOSITE_FONT_RESOURCE_V2.coverageSha256
  )
    throw new Error("Composite font coverage identity mismatch");
  return assets;
}

/** Runtime availability and Unicode coverage for release-verified package assets. */
export async function loadCompositeFontAssets(directory?: URL) {
  try {
    const root = directory ?? (await assetsDirectory());
    return (await readResources(root)).assets;
  } catch {
    throw new RecoveryCompositeRenderError("FONT_UNAVAILABLE");
  }
}
