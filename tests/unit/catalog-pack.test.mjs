import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { findCatalogPackUrl } from "../../adapters/browser/web/modes/catalog-pack.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

test("nsfw catalog-pack.json ships >= 1024 real SKUs with verified local WebP thumbnails", () => {
  const packPath = path.join(repoRoot, "adapters/browser/web/assets/nsfw/catalog-pack.json");
  const imgDir = path.join(repoRoot, "adapters/browser/web/assets/nsfw/img");
  assert.ok(fs.existsSync(packPath), "Missing catalog-pack.json");
  const pack = JSON.parse(fs.readFileSync(packPath, "utf8"));
  assert.equal(pack.version, 1);
  assert.ok(Array.isArray(pack.items));
  assert.ok(pack.items.length >= 1024, `Expected >= 1024 SKUs, got ${pack.items.length}`);
  assert.ok(pack.categories.length >= 100, `Expected broad category coverage, got ${pack.categories.length}`);
  assert.ok(
    pack.items.some((it) => it.slug === "canvas-zipper-tool-bag"),
    "Expected canonical canvas-zipper-tool-bag SKU in catalog pack",
  );

  let totalBytes = 0;
  const seen = new Set();
  for (const item of pack.items) {
    assert.ok(item.slug && item.title && item.price && item.imageKey);
    if (!seen.has(item.imageKey)) {
      seen.add(item.imageKey);
      const fp = path.join(imgDir, item.imageKey);
      assert.ok(fs.existsSync(fp), `Missing WebP image ${item.imageKey}`);
      const buf = fs.readFileSync(fp);
      assert.ok(buf.length > 100, `Image ${item.imageKey} unexpectedly tiny`);
      assert.equal(buf.subarray(0, 4).toString("ascii"), "RIFF");
      assert.equal(buf.subarray(8, 12).toString("ascii"), "WEBP");
      totalBytes += buf.length;
    }
  }
  assert.ok(
    totalBytes < 8 * 1024 * 1024,
    `Catalog pack WebP bundle should stay under 8 MB, got ${totalBytes} bytes`,
  );
});

test("catalog-pack discovery is data-driven and rejects traversal/external URLs", () => {
  assert.equal(
    findCatalogPackUrl([
      { properties: { "catalog-pack": "./assets/nsfw/catalog-pack.json" } },
    ]),
    "./assets/nsfw/catalog-pack.json",
  );
  assert.equal(
    findCatalogPackUrl([
      { properties: { "catalog-pack": "https://evil.example/pack.json" } },
    ]),
    "",
  );
  assert.equal(
    findCatalogPackUrl([
      { properties: { "catalog-pack": "./assets/../secrets.json" } },
    ]),
    "",
  );

  const src = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/modes/catalog-pack.js"),
    "utf8",
  );
  assert.equal(/nsfw-catalog|leftys-bar/.test(src), false, "catalog-pack.js must not hardcode world IDs");
});
