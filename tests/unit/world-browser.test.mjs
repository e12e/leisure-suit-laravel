import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as entry from "../../dist/js-entry.js";
import {
  WORLD_FILTER_CATEGORIES,
  classifyWorldCategories,
  filterWorlds,
  formatDesignLabel,
  renderWorldBrowser,
} from "../../adapters/browser/web/world-browser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function makeFakeElement(tag, ownerDoc) {
  const listeners = new Map();
  const attrs = new Map();
  const el = {
    tagName: String(tag).toUpperCase(),
    ownerDocument: ownerDoc,
    className: "",
    id: "",
    textContent: "",
    value: "",
    type: "",
    src: "",
    alt: "",
    placeholder: "",
    loading: "",
    decoding: "",
    hidden: false,
    disabled: false,
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        const child = typeof n === "string" ? ownerDoc.createTextNode(n) : n;
        child.parentNode = el;
        el.children.push(child);
      }
    },
    replaceChildren(...nodes) {
      el.children = [];
      el.append(...nodes);
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "id") el.id = String(v);
      if (k === "class") el.className = String(v);
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    async dispatchEvent(ev) {
      const list = listeners.get(ev.type) || [];
      for (const fn of list) {
        await fn(ev);
      }
    },
    focus() {},
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const hits = [];
      const match = (node) => {
        if (!node || typeof node !== "object" || node.nodeType === 3) return false;
        if (sel.startsWith("#")) return node.id === sel.slice(1);
        if (sel.startsWith(".")) {
          const classes = String(node.className || "").split(/\s+/);
          return classes.includes(sel.slice(1));
        }
        return String(node.tagName || "").toLowerCase() === sel.toLowerCase();
      };
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (match(ch)) hits.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return hits;
    },
    click() {
      return el.dispatchEvent({ type: "click", target: el });
    },
  };
  return el;
}

function makeFakeDocument() {
  const doc = {
    createElement(tag) {
      return makeFakeElement(tag, doc);
    },
    createTextNode(text) {
      return { nodeType: 3, textContent: String(text), children: [] };
    },
  };
  return doc;
}

test("listWorlds exposes splash metadata and screenshots across all 11 worlds", () => {
  const worlds = entry.listWorlds();
  assert.equal(worlds.length, 11);

  for (const w of worlds) {
    assert.ok(w.id && w.title, `Missing id/title on world ${JSON.stringify(w)}`);
    assert.equal(typeof w.splashTitle, "string");
    assert.equal(typeof w.splashSummary, "string");
    assert.equal(typeof w.splashBody, "string");
    assert.ok(w.splashSummary.length > 0 || w.subtitle.length > 0, `Expected splashSummary or subtitle for ${w.id}`);
    assert.ok(Array.isArray(w.screenshots), `Expected screenshots array for ${w.id}`);
  }

  const bar = worlds.find((w) => w.id === "leftys-bar");
  assert.ok(bar.screenshots.length >= 4, "Expected explicit screenshots on leftys-bar");
  assert.ok(bar.screenshots.some((s) => s.src === "./assets/alley-plate.webp"));

  const nsfw = worlds.find((w) => w.id === "nsfw-catalog");
  assert.ok(nsfw.screenshots.length >= 3, "Expected explicit screenshots on nsfw-catalog");
});

test("classifyWorldCategories and filterWorlds work purely from metadata", () => {
  const worlds = entry.listWorlds();
  assert.ok(WORLD_FILTER_CATEGORIES.some((c) => c.id === "games"));
  assert.ok(WORLD_FILTER_CATEGORIES.some((c) => c.id === "wikis"));
  assert.ok(WORLD_FILTER_CATEGORIES.some((c) => c.id === "storefronts"));

  const games = filterWorlds(worlds, { category: "games" });
  assert.ok(games.some((w) => w.id === "leftys-bar"));

  const storefronts = filterWorlds(worlds, { category: "storefronts" });
  assert.ok(storefronts.some((w) => w.id === "nsfw-catalog"));

  const wikis = filterWorlds(worlds, { category: "wikis" });
  assert.ok(wikis.some((w) => w.id === "corporate-wiki"));
  assert.ok(wikis.some((w) => w.id === "webapp-tutorial"));

  const bySplash = filterWorlds(worlds, { query: "1,024-sku" });
  assert.ok(bySplash.some((w) => w.id === "nsfw-catalog"));

  const customCats = classifyWorldCategories({
    id: "custom-shop",
    title: "Widget Shop",
    defaultMode: "browse",
    design: "catalog-store",
    kinds: ["product"],
  });
  assert.ok(customCats.includes("storefronts"));
  assert.ok(customCats.includes("web-apps"));
});

test("renderWorldBrowser filters live, handles Open and About, and omits innerHTML", async () => {
  const worlds = entry.listWorlds();
  const doc = makeFakeDocument();
  const host = doc.createElement("div");
  let openedId = null;
  let previewed = null;

  const handle = renderWorldBrowser(host, {
    doc,
    worlds,
    activeWorldId: "leftys-bar",
    onSelectWorld: (id) => {
      openedId = id;
    },
    onPreviewWorld: (meta) => {
      previewed = meta;
    },
  });

  assert.ok(handle);
  assert.equal(host.querySelectorAll(".world-card").length, worlds.length);

  // Search-as-you-type narrows results immediately (matching both title and splash mentions).
  handle.searchInput.value = "workgroups";
  await handle.searchInput.dispatchEvent({ type: "input" });
  const cardsAfterSearch = host.querySelectorAll(".world-card");
  assert.ok(cardsAfterSearch.length >= 1 && cardsAfterSearch.length < worlds.length);
  const nsfwCard = cardsAfterSearch.find((c) => c.dataset.worldId === "nsfw-catalog");
  assert.ok(nsfwCard, "Expected nsfw-catalog in search results for 'workgroups'");

  // Click About -> triggers preview callback with world metadata.
  await nsfwCard.querySelector(".world-card-about-btn").click();
  assert.equal(previewed?.id, "nsfw-catalog");

  // Click Open -> triggers select callback.
  await nsfwCard.querySelector(".world-card-open-btn").click();
  assert.equal(openedId, "nsfw-catalog");

  // Category chip filter resets search when cleared.
  await host.querySelector(".world-browser-clear-btn").click();
  assert.equal(host.querySelectorAll(".world-card").length, worlds.length);
  const storeChip = host
    .querySelectorAll(".world-browser-chip")
    .find((b) => b.dataset.category === "storefronts");
  await storeChip.click();
  assert.ok(host.querySelectorAll(".world-card").length >= 1);

  const src = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/world-browser.js"),
    "utf8",
  );
  assert.equal(src.includes("inner" + "HTML"), false);
  assert.equal(src.includes("outer" + "HTML"), false);

  assert.equal(formatDesignLabel("corporate-wiki"), "Corporate Wiki");
  assert.equal(formatDesignLabel("catalog-store"), "Storefront");
  assert.equal(formatDesignLabel("custom-layout"), "Custom Layout");

  // Verify dedicated Worlds modal and standardized × dialog close buttons in index.html.
  const indexHtml = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/index.html"),
    "utf8",
  );
  assert.match(indexHtml, /id="header-worlds-btn"/);
  assert.match(
    indexHtml,
    /id="header-worlds-btn"[\s\S]*?<svg[\s\S]*?<\/svg>[\s\S]*?<\/button>/,
  );
  assert.doesNotMatch(indexHtml, /id="open-tutorial-btn"/);
  assert.match(indexHtml, /id="worlds-dialog"/);
  assert.doesNotMatch(indexHtml, /class="action-btn dialog-close-btn"[^>]*>Close</);
});
