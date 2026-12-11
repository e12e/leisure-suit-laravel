import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

test("web-archetypes.css is imported by style.css and defines website-native mobile/desktop archetypes", () => {
  const entryCss = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/style.css"),
    "utf8",
  );
  assert.match(entryCss, /web-archetypes\.css/);

  const archCss = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/styles/web-archetypes.css"),
    "utf8",
  );
  for (const selector of [
    'body[data-mode="browse"] .top-header',
    ".site-nav-header",
    ".site-tools-menu",
    ".site-nav-strip",
    '[data-archetype="catalog-store"]',
    '[data-archetype="standard-web"]',
    '[data-archetype="feed"]',
    ".product-card-media",
    ".site-category-strip",
  ]) {
    assert.ok(archCss.includes(selector), `Expected selector ${selector} in web-archetypes.css`);
  }
});

test("browse.js sets data-archetype cleanly with zero showcase world ID special-cases", () => {
  const browseJs = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/modes/browse.js"),
    "utf8",
  );
  assert.ok(browseJs.includes("resolveBrowseArchetype"));
  assert.ok(browseJs.includes("browseView.dataset.archetype = archetype"));
  assert.ok(browseJs.includes("site-tools-menu"));
  assert.ok(browseJs.includes("is-product-card"));
  assert.ok(browseJs.includes("site-category-strip"));
  assert.equal(
    /["'`](?:nsfw-catalog|leftys-bar|blog-wiki|tiny-linkedin|oregon-trail|where-is-larry|rss-reader|chirper)["'`]/.test(
      browseJs,
    ),
    false,
    "browse.js must never hardcode showcase world IDs (ADR 0017)",
  );
});
