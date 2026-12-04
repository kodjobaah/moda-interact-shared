import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import {
  COMPOSITE_FONT_RESOURCE_V2,
  loadCompositeFontAssets,
  verifyCompositeFontAssets,
} from "./composite-font-assets.js";

async function withAssets(
  run: (directory: string, root: URL) => Promise<void>,
) {
  const assets = await loadCompositeFontAssets();
  const directory = await mkdtemp(join(tmpdir(), "moda-composite-font-"));
  try {
    await cp(dirname(assets.fontfile), directory, { recursive: true });
    await run(directory, pathToFileURL(`${directory}${sep}`));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("release gate verifies the checked-in pinned font resources", async () => {
  const verified = await verifyCompositeFontAssets();
  const loaded = await loadCompositeFontAssets();
  assert.deepEqual(loaded, verified);
  assert.deepEqual(loaded.manifest, COMPOSITE_FONT_RESOURCE_V2);
  assert.equal(loaded.coverage.size, 5918);
  assert.ok(loaded.coverage.has(0x2500));
  assert.ok(!loaded.coverage.has(0x20000));
});

test("coverage formatting, line endings and ordering do not change identity", async () => {
  await withAssets(async (directory, root) => {
    const before = await verifyCompositeFontAssets(root);
    const path = join(directory, "coverage.json");
    const points = JSON.parse(await readFile(path, "utf8")) as number[];
    for (const contents of [
      `${JSON.stringify(points)}\n`,
      `${JSON.stringify(points, null, 2)}\n`,
      `${JSON.stringify([...points].reverse(), null, 2)}\n`.replace(
        /\n/g,
        "\r\n",
      ),
    ]) {
      await writeFile(path, contents);
      assert.deepEqual(await verifyCompositeFontAssets(root), before);
      assert.deepEqual(await loadCompositeFontAssets(root), before);
    }
  });
});

test("runtime loads bundled resources without reading license or manifest", async () => {
  await withAssets(async (directory, root) => {
    const before = await loadCompositeFontAssets(root);
    await rm(join(directory, "LICENSE.txt"));
    await rm(join(directory, "manifest.json"));
    assert.deepEqual(await loadCompositeFontAssets(root), before);
    await assert.rejects(verifyCompositeFontAssets(root), { code: "ENOENT" });
  });
});

test("release gate rejects a changed but structurally valid coverage set", async () => {
  await withAssets(async (directory, root) => {
    const path = join(directory, "coverage.json");
    const points = JSON.parse(await readFile(path, "utf8")) as number[];
    points[0] = 0x20000;
    await writeFile(path, JSON.stringify(points));
    await assert.rejects(verifyCompositeFontAssets(root), {
      message: "Composite font coverage identity mismatch",
    });
  });
});

test("runtime and release gate reject malformed or ambiguous coverage", async () => {
  await withAssets(async (directory, root) => {
    const path = join(directory, "coverage.json");
    const points = JSON.parse(await readFile(path, "utf8")) as number[];
    for (const contents of [
      "{",
      "[]",
      JSON.stringify([points[1], ...points.slice(1)]),
      JSON.stringify([0xd800, ...points.slice(1)]),
      JSON.stringify([0x110000, ...points.slice(1)]),
      JSON.stringify([1.5, ...points.slice(1)]),
      JSON.stringify(["32", ...points.slice(1)]),
    ]) {
      await writeFile(path, contents);
      await assert.rejects(loadCompositeFontAssets(root), {
        code: "FONT_UNAVAILABLE",
      });
      await assert.rejects(verifyCompositeFontAssets(root));
    }
    await rm(path);
    await assert.rejects(loadCompositeFontAssets(root), {
      code: "FONT_UNAVAILABLE",
    });
  });
});

test("runtime rejects empty or missing font files", async () => {
  await withAssets(async (directory, root) => {
    const path = join(directory, "DejaVuSans.ttf");
    await writeFile(path, "");
    await assert.rejects(loadCompositeFontAssets(root), {
      code: "FONT_UNAVAILABLE",
    });
    await rm(path);
    await assert.rejects(loadCompositeFontAssets(root), {
      code: "FONT_UNAVAILABLE",
    });
  });
});

test("release gate rejects changed font bytes, license bytes and manifest identity", async () => {
  await withAssets(async (directory, root) => {
    for (const [filename, message] of [
      ["DejaVuSans.ttf", "Composite font file identity mismatch"],
      ["LICENSE.txt", "Composite font license identity mismatch"],
      ["manifest.json", "Composite font manifest identity mismatch"],
    ]) {
      const path = join(directory, filename);
      const original = await readFile(path);
      await writeFile(
        path,
        filename === "manifest.json"
          ? JSON.stringify({ ...COMPOSITE_FONT_RESOURCE_V2, fontId: "OTHER" })
          : Buffer.concat([original, Buffer.from("changed")]),
      );
      await assert.rejects(verifyCompositeFontAssets(root), { message });
      await writeFile(path, original);
    }
  });
});
