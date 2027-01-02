import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ZENGARDEN_CATALOG,
  sanitizeZenGardenCss,
  filterZenGardenCatalog,
  buildThemeAttribution,
  renderZenGardenBrowser,
} from "../../adapters/browser/web/zengarden-browser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const modulePath = path.join(repoRoot, "adapters/browser/web/zengarden-browser.js");
const cssPath = path.join(repoRoot, "adapters/browser/web/styles/zengarden-browser.css");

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
    href: "",
    target: "",
    rel: "",
    accept: "",
    htmlFor: "",
    placeholder: "",
    hidden: false,
    disabled: false,
    files: [],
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
      if (k === "for") el.htmlFor = String(v);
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

test("zengarden-browser.js avoids innerHTML, outerHTML, insertAdjacentHTML, eval, and new Function", () => {
  const src = fs.readFileSync(modulePath, "utf8");
  assert.equal(src.includes("inner" + "HTML"), false);
  assert.equal(src.includes("outer" + "HTML"), false);
  assert.equal(src.includes("insertAdjacent" + "HTML"), false);
  assert.equal(/\beval\s*\(/.test(src), false);
  assert.equal(/\bnew\s+Function\b/.test(src), false);
});

test("zengarden-browser.js bundles zero third-party CSS strings", () => {
  const src = fs.readFileSync(modulePath, "utf8");
  assert.equal(src.includes("#zen-intro"), false);
  assert.equal(src.includes(".page-wrapper"), false);
  assert.equal(src.includes(".extra1"), false);

  const localEntries = ZENGARDEN_CATALOG.filter((item) => item.bundled);
  const remoteEntries = ZENGARDEN_CATALOG.filter((item) => !item.bundled);

  assert.equal(localEntries.length, 2);
  assert.deepEqual(
    localEntries.map((item) => item.cssUrl),
    [
      "./assets/zengarden/examples/paper-ink.css",
      "./assets/zengarden/examples/terminal-amber.css",
    ],
  );
  for (const entry of localEntries) {
    assert.equal(entry.license, "Apache-2.0");
  }

  assert.ok(remoteEntries.length >= 8);
  for (const entry of remoteEntries) {
    assert.equal(entry.license, "CC BY-NC-SA");
    assert.match(entry.sourceUrl, /^https:\/\/www\.csszengarden\.com\//);
    assert.match(entry.cssUrl, /^https:\/\/www\.csszengarden\.com\/.*\.css$/);
    assert.ok(!("cssText" in entry));
    assert.ok(!("css" in entry));
  }
});

test("sanitizeZenGardenCss preserves valid CSS and relative url() while neutralizing unsafe patterns", () => {
  const input = [
    "@import url(\"./partials/typography.css\");",
    "@import url(\"javascript:alert(1)\");",
    "@import \"data:text/html;base64,PHNjcmlwdD4=\";",
    "@import \"http://insecure.example/bad.css\";",
    ":root { --accent: #1d4ed8; }",
    ".page-wrapper { display: grid; grid-template-columns: 2fr 1fr; gap: 1rem; }",
    ".sidebar { display: flex; flex-direction: column; color: var(--accent); }",
    ".hero { background-image: url(\"../images/banner.webp\"); }",
    ".bad-js { background-image: url(\"javascript:alert(1)\"); }",
    ".bad-esc { background-image: url(\"j\\61vascript:alert(2)\"); }",
    ".bad-data { background-image: url(\"data:text/html;base64,PHNjcmlwdD4=\"); }",
    ".bad-expr { width: expression(alert(document.cookie)); }",
    ".safe-data { list-style-image: url(\"data:image/png;base64,iVBORw0KGgo=\"); }",
    "</style><script>alert(1)</script>",
  ].join("\n");

  const { css, warnings } = sanitizeZenGardenCss(input);

  assert.match(css, /@import url\("\.\/partials\/typography\.css"\);/);
  assert.match(css, /--accent:\s*#1d4ed8;/);
  assert.match(css, /display:\s*grid;/);
  assert.match(css, /display:\s*flex;/);
  assert.match(css, /url\("\.\.\/images\/banner\.webp"\)/);
  assert.match(css, /url\("data:image\/png;base64,iVBORw0KGgo="\)/);

  assert.equal(/javascript:/i.test(css), false);
  assert.equal(/data:text\/html/i.test(css), false);
  assert.equal(/expression\s*\(/i.test(css), false);
  assert.equal(/http:\/\/insecure\.example/i.test(css), false);
  assert.equal(/<\/\s*style/i.test(css), false);
  assert.ok(warnings.length >= 4);
});

test("filterZenGardenCatalog filters by query and license", () => {
  const all = filterZenGardenCatalog(ZENGARDEN_CATALOG, "", "all");
  assert.equal(all.length, ZENGARDEN_CATALOG.length);

  const apache = filterZenGardenCatalog(ZENGARDEN_CATALOG, "", "apache-2.0");
  assert.equal(apache.length, 2);
  assert.ok(apache.every((item) => item.license === "Apache-2.0"));

  const cc = filterZenGardenCatalog(ZENGARDEN_CATALOG, "", "cc-by-nc-sa");
  assert.equal(cc.length, ZENGARDEN_CATALOG.length - 2);
  assert.ok(cc.every((item) => item.license === "CC BY-NC-SA"));

  const byAuthor = filterZenGardenCatalog(ZENGARDEN_CATALOG, "Dave Shea", "all");
  assert.equal(byAuthor.length, 1);
  assert.equal(byAuthor[0].id, "214");

  const byDesc = filterZenGardenCatalog(ZENGARDEN_CATALOG, "geometric", "cc-by-nc-sa");
  assert.ok(byDesc.length >= 2);

  const none = filterZenGardenCatalog(ZENGARDEN_CATALOG, "terminal amber", "cc-by-nc-sa");
  assert.equal(none.length, 0);
});

test("buildThemeAttribution always credits csszengarden.com, designer, source URL, and license", () => {
  const ccAttr = buildThemeAttribution({
    design: "Verde Moderna",
    author: "Dave Shea",
    sourceUrl: "https://www.csszengarden.com/214/",
    license: "CC BY-NC-SA",
  });
  assert.equal(ccAttr.creditSite, "csszengarden.com");
  assert.equal(ccAttr.requiresGraphicsCopyrightNotice, true);
  assert.match(ccAttr.notice, /Verde Moderna/);
  assert.match(ccAttr.notice, /Dave Shea/);
  assert.match(ccAttr.notice, /csszengarden\.com/);
  assert.match(ccAttr.notice, /https:\/\/www\.csszengarden\.com\/214\//);
  assert.match(ccAttr.notice, /CC BY-NC-SA/);
  assert.match(ccAttr.notice, /non-commercial/i);
  assert.match(ccAttr.notice, /copyright/i);
  assert.equal(ccAttr.text, ccAttr.notice);

  const apacheAttr = buildThemeAttribution({
    design: "Paper & Ink",
    author: "Leisure Suit Laravel",
    sourceUrl: "https://www.csszengarden.com/",
    license: "Apache-2.0",
  });
  assert.equal(apacheAttr.requiresGraphicsCopyrightNotice, false);
  assert.match(apacheAttr.notice, /Paper & Ink/);
  assert.match(apacheAttr.notice, /Leisure Suit Laravel/);
  assert.match(apacheAttr.notice, /csszengarden\.com/);
  assert.match(apacheAttr.notice, /Apache-2\.0/);

  const safeFallback = buildThemeAttribution({
    design: "Unsafe",
    author: "Test",
    sourceUrl: "javascript:alert(1)",
    license: "CC BY-NC-SA",
  });
  assert.equal(safeFallback.sourceUrl, "https://www.csszengarden.com/");
});

test("renderZenGardenBrowser renders UI, filters, imports via fetchImpl, reports CORS errors, and reads local files", async () => {
  const doc = makeFakeDocument();
  const host = doc.createElement("div");
  const applied = [];
  let closed = false;

  const handle = renderZenGardenBrowser(host, {
    doc,
    onApplyTheme: (payload) => applied.push(payload),
    onClose: () => {
      closed = true;
    },
    fetchImpl: async (url) => {
      if (url.includes("221.css")) {
        throw new TypeError("Failed to fetch");
      }
      return {
        ok: true,
        status: 200,
        text: async () => "body { color: #222; background: url(\"javascript:alert(1)\"); }",
      };
    },
  });

  assert.ok(handle);
  assert.equal(handle.statusEl.getAttribute("role"), "status");
  assert.equal(handle.statusEl.getAttribute("aria-live"), "polite");
  assert.equal(handle.fileInput.accept, ".css,text/css");
  assert.equal(host.querySelector(".zengarden-close-btn").textContent, "×");
  await host.querySelector(".zengarden-close-btn").click();
  assert.equal(closed, true);

  assert.equal(host.querySelectorAll(".zengarden-card").length, ZENGARDEN_CATALOG.length);
  for (const link of host.querySelectorAll(".zengarden-source-link")) {
    assert.equal(link.rel, "noopener noreferrer");
  }

  // License filter narrows to Apache-2.0
  const apacheBtn = host
    .querySelectorAll(".zengarden-filter-chip")
    .find((btn) => btn.dataset.license === "apache-2.0");
  await apacheBtn.click();
  assert.equal(host.querySelectorAll(".zengarden-card").length, 2);

  // Import & Apply local example sanitizes CSS and invokes callback
  const paperApply = host.querySelector(".zengarden-card").querySelector(".zengarden-apply-btn");
  await paperApply.click();
  assert.equal(applied.length, 1);
  assert.equal(applied[0].id, "paper-ink");
  assert.equal(/javascript:/i.test(applied[0].cssText), false);
  assert.ok(applied[0].warnings.length >= 1);
  assert.match(handle.statusEl.textContent, /csszengarden\.com/);

  // Switch back to All and trigger CORS failure on #221
  const allBtn = host
    .querySelectorAll(".zengarden-filter-chip")
    .find((btn) => btn.dataset.license === "all");
  await allBtn.click();
  const card221 = host.querySelectorAll(".zengarden-card").find((c) => c.dataset.themeId === "221");
  await card221.querySelector(".zengarden-apply-btn").click();
  assert.equal(applied.length, 1);
  assert.match(handle.statusEl.textContent, /CORS/i);
  assert.match(handle.statusEl.textContent, /lsl theme import-zengarden/);
  assert.match(handle.statusEl.textContent, /local \.css file picker/i);

  // Local .css file picker import
  handle.fileInput.files = [
    {
      name: "my-custom-garden.css",
      text: async () => "header h1 { letter-spacing: 0.04em; }",
    },
  ];
  await handle.fileInput.dispatchEvent({ type: "change" });
  assert.equal(applied.length, 2);
  assert.equal(applied[1].design, "my custom garden");
  assert.match(applied[1].attribution.notice, /csszengarden\.com/);

  // Reject unsafe custom URL before fetch
  handle.urlInput.value = "javascript:alert(1)";
  await host.querySelector(".zengarden-url-import-btn").click();
  assert.equal(applied.length, 2);
  assert.match(handle.statusEl.textContent, /Only https:\/\/|relative/i);

  // Verify stylesheet exists and uses custom properties + light-dark()
  const css = fs.readFileSync(cssPath, "utf8");
  assert.match(css, /light-dark\(/);
  assert.match(css, /var\(--bg-panel\)/);
  assert.match(css, /var\(--text-primary\)/);
});
