import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  initWorld,
  initCustomWorld,
  getScene,
  getBlueprint,
  getSitemap,
  isThingReadable,
  runAction,
  searchWorld,
  markdownExcerpt,
  markdownToc,
} from "../../dist/js-entry.js";
import { createModesController } from "../../adapters/browser/web/modes.js";
import { createMapController } from "../../adapters/browser/web/map.js";
import { resolveBrowseArchetype, findWikiLandingPage } from "../../adapters/browser/web/modes/browse.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function makeTestDom() {
  class El {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = { setProperty: () => {} };
      this.dataset = {};
      this.classList = {
        add: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.add(c);
          this.className = Array.from(set).join(" ");
        },
        remove: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.delete(c);
          this.className = Array.from(set).join(" ");
        },
        contains: (c) => this.className.split(/\s+/).filter(Boolean).includes(c),
      };
      this._text = "";
      this.id = "";
      this.name = "";
      this.className = "";
      this.type = "";
      this.href = "";
      this.value = "";
      this.checked = false;
      this.hidden = false;
      this.inert = false;
      this.open = false;
      this.tabIndex = 0;
      this.parentElement = null;
      this.focused = false;
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? "");
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (typeof n === "string") {
          const t = this.ownerDocument.createTextNode(n);
          t.parentElement = this;
          this.children.push(t);
        } else {
          n.parentElement = this;
          this.children.push(n);
        }
      }
    }
    prepend(...nodes) {
      const normalized = [];
      for (const n of nodes) {
        if (!n) continue;
        if (typeof n === "string") {
          const t = this.ownerDocument.createTextNode(n);
          t.parentElement = this;
          normalized.push(t);
        } else {
          n.parentElement = this;
          normalized.push(n);
        }
      }
      this.children.unshift(...normalized);
    }
    replaceChildren(...nodes) {
      this.children = [];
      this._text = "";
      this.append(...nodes);
    }
    contains(other) {
      if (other === this) return true;
      for (const c of this.children) {
        if (c === other || (typeof c.contains === "function" && c.contains(other))) {
          return true;
        }
      }
      return false;
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === "id") this.id = String(v);
      if (k === "class") this.className = String(v);
      if (k === "tabindex") this.tabIndex = Number(v);
      if (k === "inert") this.inert = true;
    }
    getAttribute(k) {
      if (k === "href" && this.href) return this.href;
      return this.attributes.get(k) ?? null;
    }
    removeAttribute(k) {
      this.attributes.delete(k);
      if (k === "inert") this.inert = false;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    async dispatch(type, ev = {}) {
      for (const fn of this.listeners.get(type) || []) {
        await fn({ type, target: this, button: 0, preventDefault() {}, ...ev });
      }
    }
    focus(opts) {
      this.focused = true;
      this.ownerDocument.activeElement = this;
      this.lastFocusOpts = opts || null;
    }
    scrollIntoView() {}
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
      const out = [];
      const matchesSimple = (el, s) => {
        if (s.startsWith("#")) return el.id === s.slice(1);
        const attrMatch = s.match(/^([a-z0-9*]+)?\[([^=^*$\]]+)([^*$]?=)?(?:["']?([^"'\]]+)["']?)?\]$/i);
        if (attrMatch) {
          const [, tag, attr, op, val] = attrMatch;
          if (tag && tag !== "*" && el.tagName !== tag.toUpperCase()) return false;
          let got;
          if (attr.startsWith("data-")) {
            const key = attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            got = el.dataset[key] ?? null;
          } else {
            got =
              attr === "name" && el.name ? el.name :
              attr === "type" && el.type ? el.type :
              el.getAttribute(attr);
          }
          if (got === null || got === undefined) return false;
          if (val === undefined) return true;
          if (op === "^=") return String(got).startsWith(val);
          if (op === "$=") return String(got).endsWith(val);
          if (op === "*=") return String(got).includes(val);
          return String(got) === val;
        }
        if (s.includes(".")) {
          const [tagPart, ...classes] = s.split(".");
          if (tagPart && el.tagName !== tagPart.toUpperCase()) return false;
          const elClasses = el.className.split(/\s+/).filter(Boolean);
          return classes.every((c) => elClasses.includes(c));
        }
        return el.tagName === s.toUpperCase();
      };
      const matchesChain = (el, chain) => {
        const tokens = chain.trim().split(/\s+/);
        if (!matchesSimple(el, tokens[tokens.length - 1])) return false;
        let cur = el.parentElement;
        for (let i = tokens.length - 2; i >= 0; i -= 1) {
          while (cur && !matchesSimple(cur, tokens[i])) {
            cur = cur.parentElement;
          }
          if (!cur) return false;
          cur = cur.parentElement;
        }
        return true;
      };
      const walk = (n) => {
        for (const c of n.children || []) {
          if (parts.some((p) => matchesChain(c, p))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }
  const doc = {
    title: "Leisure Suit Laravel",
    activeElement: null,
    getElementById: () => null,
    createElement: (tag) => new El(tag, doc),
    createElementNS: (_ns, tag) => new El(tag, doc),
    createTextNode: (txt) => {
      const el = new El("#text", doc);
      el._text = String(txt ?? "");
      return el;
    },
  };
  return doc;
}

function makeWorldHarness(worldId, options = {}) {
  const doc = makeTestDom();
  let state = options.lslSource
    ? initCustomWorld(options.lslSource, worldId)
    : initWorld(worldId);

  const initialHash = options.initialHash || `#world=${worldId}&mode=browse`;
  const mockLocation = { pathname: "/", search: "", hash: initialHash };
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  globalThis.document = doc;
  globalThis.window = {
    location: mockLocation,
    history: {
      state: null,
      pushState(st, _t, url) {
        this.state = st;
        const idx = String(url).indexOf("#");
        if (idx >= 0) mockLocation.hash = String(url).slice(idx);
      },
      replaceState(st, _t, url) {
        this.state = st;
        const idx = String(url).indexOf("#");
        if (idx >= 0) mockLocation.hash = String(url).slice(idx);
      },
      back() {},
      go() {},
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const adventureView = doc.createElement("div");
  const browseView = doc.createElement("div");
  const browseContentEl = doc.createElement("div");
  browseContentEl.id = "browse-content";
  const browseSidebarEl = doc.createElement("aside");
  browseSidebarEl.id = "browse-sitemap-sidebar";
  const wizardView = doc.createElement("div");
  browseView.append(browseContentEl, browseSidebarEl);

  const composeCalls = [];
  const teleports = [];
  let ctrl = null;

  const app = {
    getWorldId: () => worldId,
    getWorlds: () => [{ id: worldId, title: getScene(state).title }],
    getScene: () => getScene(state),
    getBlueprint: () => getBlueprint(state),
    getSitemap: () => getSitemap(state),
    isThingReadable: (id) => isThingReadable(state, id),
    markdownExcerpt,
    markdownToc,
    getTransport: () => ({
      mode: "local",
      search: async (q, kind) => searchWorld(state, q, kind || null),
    }),
    teleportToWorldRoute: async (wid, route) => {
      teleports.push({ wid, route });
      return { ok: true };
    },
    runAction: async (verb, direct, indirect, payload) => {
      const res = runAction(state, verb, direct ?? false, indirect ?? false, payload || {});
      if (res.state) state = res.state;
      ctrl?.renderActiveMode();
      return res;
    },
    travelTo: async (roomId) => {
      const res = runAction(state, "travel", roomId, false, {});
      if (res.state) state = res.state;
      ctrl?.renderActiveMode();
      return res;
    },
  };

  const mapController = createMapController({
    sidebarEl: browseSidebarEl,
    onTravel: async (roomId) => app.travelTo(roomId),
  });

  ctrl = createModesController({
    adventureView,
    browseView,
    browseContentEl,
    browseSidebarEl,
    wizardView,
    mapController,
    app,
    initialMode: "browse",
    onOpenCompose: (opts) => composeCalls.push(opts),
  });

  return {
    doc,
    browseView,
    browseContentEl,
    browseSidebarEl,
    ctrl,
    app,
    composeCalls,
    teleports,
    cleanup() {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
    },
  };
}

test("corporate-wiki compiles 6 pages, auto-opens Overview, renders hierarchical Page Tree (no SVG by default) and 3-column reading layout", async () => {
  const corpLsl = fs.readFileSync(path.join(repoRoot, "examples/corporate-wiki.lsl"), "utf8");
  const h = makeWorldHarness("corporate-wiki", { lslSource: corpLsl });
  try {
    const scene = h.app.getScene();
    const wikiPages = (scene.allThings || []).filter(
      (t) => String(t.kind || "").toLowerCase() === "wikipage",
    );
    assert.equal(wikiPages.length, 6, "Expected 6 WikiPage handbook entries in corporate-wiki.lsl");

    await h.ctrl.setMode("browse", { silent: true });
    assert.equal(h.browseView.dataset.archetype, "wiki");

    // Auto-opened Overview article without needing a click
    const reader = h.browseContentEl.querySelector("#browse-article-reader");
    assert.ok(reader, "corporate-wiki must auto-open Overview landing page");
    assert.match(reader.querySelector("#article-reader-title").textContent, /Overview/i);
    assert.ok(reader.querySelector(".wiki-breadcrumbs"), "Wiki reader renders breadcrumbs");
    assert.ok(reader.querySelector("#article-inline-edit-btn"), "Wiki reader has Edit button");
    assert.ok(reader.querySelector("#article-history-btn"), "Wiki reader has History button");
    assert.ok(reader.querySelector("#article-new-page-btn"), "Wiki reader has + New Page button");
    assert.ok(reader.querySelector("table"), "Overview renders GFM Markdown table");
    assert.equal(reader.textContent.includes("|---"), false, "Must not leak raw Markdown table separators");

    // Right sticky On This Page TOC rail
    const tocRail = h.browseContentEl.querySelector(".wiki-toc-rail");
    assert.ok(tocRail, "3-column Wiki layout renders right .wiki-toc-rail");
    assert.ok(tocRail.textContent.includes("On This Page"));
    assert.ok(tocRail.textContent.includes("Handbook Directory"));

    // Left hierarchical Page Tree without SVG node graph by default
    assert.equal(h.browseSidebarEl.querySelector("svg"), null, "Default Wiki sidebar must replace SVG node graph with Page Tree");
    const treeSections = h.browseSidebarEl.querySelectorAll(".wiki-tree-section");
    assert.equal(treeSections.length, 3, "Expected 3 collapsible sections (Home, Architecture, Runbooks)");
    const activeLink = h.browseSidebarEl.querySelector(".wiki-tree-link.is-active");
    assert.ok(activeLink && activeLink.textContent.includes("Overview"));
    assert.equal(activeLink.getAttribute("aria-current"), "page");

    // Page Tree filter works in place without dropping input identity
    const treeFilter = h.browseSidebarEl.querySelector("#wiki-tree-filter-input");
    assert.ok(treeFilter);
    treeFilter.value = "Incident";
    await treeFilter.dispatch("input");
    assert.equal(h.browseSidebarEl.querySelector("#wiki-tree-filter-input"), treeFilter);
    const visibleTreeItems = h.browseSidebarEl
      .querySelectorAll(".wiki-tree-item")
      .filter((li) => !li.hidden);
    assert.equal(visibleTreeItems.length, 1);
    assert.ok(visibleTreeItems[0].textContent.includes("Incident Response"));

    // Clicking a page link in the tree navigates to Runtime Topology
    const topoLink = h.browseSidebarEl
      .querySelectorAll(".wiki-tree-link")
      .find((a) => a.textContent.includes("Runtime Topology"));
    assert.ok(topoLink);
    await topoLink.dispatch("click");
    assert.match(
      h.browseContentEl.querySelector("#article-reader-title").textContent,
      /Runtime Topology/i,
    );
    assert.ok(h.browseContentEl.querySelector("#browse-article-reader table"));

    // Single Tools menu toggles Route Map SVG on demand and switches back to Page Tree
    const routeMapToggle = h.browseContentEl.querySelector("#browse-route-map-toggle-btn");
    assert.ok(routeMapToggle, "Tools menu exposes Route Map toggle");
    await routeMapToggle.dispatch("click");
    assert.ok(h.browseSidebarEl.querySelector("svg"), "Route Map toggle reveals SVG graph on demand");
    const backToTree = h.browseSidebarEl.querySelector("#wiki-back-to-tree-btn");
    assert.ok(backToTree);
    await backToTree.dispatch("click");
    assert.equal(h.browseSidebarEl.querySelector("svg"), null);
  } finally {
    h.cleanup();
  }
});

test("webapp-tutorial keeps directory view when no Overview landing page exists", async () => {
  const h = makeWorldHarness("webapp-tutorial");
  try {
    await h.ctrl.setMode("browse", { silent: true });
    assert.equal(h.browseView.dataset.archetype, "wiki");
    assert.equal(
      h.browseContentEl.querySelector("#browse-article-reader"),
      null,
      "webapp-tutorial has no Overview page and must preserve directory view",
    );
    const cardTitles = h.browseContentEl
      .querySelectorAll(".record-card .record-card-title")
      .map((el) => el.textContent);
    assert.ok(cardTitles.some((t) => /Building a Blog, Wiki & RSS Feed/i.test(t)));
    assert.ok(cardTitles.some((t) => /11\. High-Performance Zero-JS Storefront/i.test(t)));
  } finally {
    h.cleanup();
  }
});

test("blog-wiki renders editorial masthead, Featured Lead Post, Recent Dispatches without All (N) pills, Reference Wiki sidebar, and guest /drafts isolation", async () => {
  const h = makeWorldHarness("blog-wiki");
  try {
    await h.ctrl.setMode("browse", { silent: true });
    assert.equal(h.browseView.dataset.archetype, "blog");

    const header = h.browseContentEl.querySelector(".site-nav-header");
    assert.ok(header && header.className.includes("blog-masthead"));
    assert.ok(header.textContent.includes("LSL Blog & Wiki"));

    // Zero raw "All (N)" database filter pills
    const navBtns = h.browseContentEl.querySelectorAll(".browse-scope-bar button").map((b) => b.textContent);
    assert.equal(navBtns.some((t) => /^All\s*\(\d+\)/i.test(t)), false, "Blog must not render 'All (N)' pills");
    assert.ok(navBtns.includes("Dispatches"));
    assert.ok(navBtns.includes("Reference Wiki"));

    // Featured Lead Post hero card + Recent Dispatches stream
    const leadCard = h.browseContentEl.querySelector("article.blog-lead-card");
    assert.ok(leadCard, "Expected Featured Lead Post hero card");
    assert.ok(leadCard.textContent.includes("Featured Dispatch"));
    assert.match(leadCard.textContent, /\d+\s+min\s+read/i);
    assert.ok(leadCard.querySelector(".record-card-title").textContent.trim().length > 0);
    assert.equal(leadCard.querySelector(".record-body").textContent.includes("##"), false);
    assert.ok(leadCard.querySelectorAll("button").some((b) => /Read dispatch/i.test(b.textContent)));

    const stream = h.browseContentEl.querySelector("section.blog-dispatches-stream");
    assert.ok(stream, "Expected Recent Dispatches stream");
    assert.ok(stream.textContent.includes("Recent Dispatches"));
    const allDispatchesText = `${leadCard.textContent}\n${stream.textContent}`;
    assert.ok(allDispatchesText.includes("Hello Racket World"));
    assert.ok(allDispatchesText.includes("Portable Compiler Notes"));

    // Cross-world lsl://world/... teleport links moved to subtle footer (not hero band)
    const heroBand = h.browseContentEl.querySelector(".site-hero-band");
    assert.equal(heroBand?.querySelectorAll("a[href^='lsl://world/']")?.length || 0, 0);
    const footer = h.browseContentEl.querySelector("footer.site-world-footer");
    assert.ok(footer && footer.querySelectorAll("a[href^='lsl://world/']").length >= 1);

    // Reference Wiki sidebar (no adventure SVG graph by default)
    assert.equal(h.browseSidebarEl.querySelector("svg"), null);
    const refWiki = h.browseSidebarEl.querySelector(".blog-wiki-sidebar");
    assert.ok(refWiki, "Expected Reference Wiki sidebar");
    assert.ok(refWiki.textContent.includes("Rulebook Lifecycle Reference"));
    assert.ok(refWiki.textContent.includes("Filesystem Routing Guide"));

    // Guest /drafts isolation: WASM Bundle Roadmap must not leak in stream, sidebar, or search
    assert.equal(h.browseContentEl.textContent.includes("WASM Bundle Roadmap"), false);
    assert.equal(h.browseSidebarEl.textContent.includes("WASM Bundle Roadmap"), false);

    const searchInput = h.browseContentEl.querySelector("#browse-search-input");
    const searchForm = h.browseContentEl.querySelector("#browse-search-form");
    searchInput.value = "WASM";
    await searchInput.dispatch("input");
    await searchForm.dispatch("submit");
    assert.equal(
      h.browseContentEl.querySelector("#browse-records-container").textContent.includes("WASM Bundle Roadmap"),
      false,
      "Guest search must not leak unpublished /drafts",
    );
    await h.browseContentEl.querySelector("#browse-search-clear-btn").dispatch("click");

    // Clicking Read dispatch opens article reader with Edit Inline + 1-tap unlock hint
    await leadCard.querySelector("button[data-read-thing-id]").dispatch("click");
    const reader = h.browseContentEl.querySelector("#browse-article-reader");
    assert.ok(reader);
    await reader.querySelector("#article-inline-edit-btn").dispatch("click");
    assert.ok(
      h.browseContentEl.querySelector("#article-inline-unlock-btn"),
      "Guest Edit Inline exposes 1-tap unlock",
    );
  } finally {
    h.cleanup();
  }
});

test("chirper renders clean Web feed header without leaking wiki, blog, or shop chrome", async () => {
  const h = makeWorldHarness("chirper");
  try {
    await h.ctrl.setMode("browse", { silent: true });
    assert.equal(h.browseView.dataset.archetype, "feed");
    assert.equal(h.browseContentEl.querySelector(".blog-masthead"), null);
    assert.equal(h.browseContentEl.querySelector(".wiki-reader-grid"), null);
    assert.equal(h.browseContentEl.querySelector(".site-category-strip"), null);
    const navBtns = h.browseContentEl.querySelectorAll(".browse-scope-bar button").map((b) => b.textContent);
    assert.equal(navBtns.some((t) => /\(\d+\)/.test(t)), false, "chirper nav tabs should be clean without (N) DB counts");
    assert.ok(h.browseContentEl.querySelector("#browse-tools-menu summary").textContent.includes("Tools"));
  } finally {
    h.cleanup();
  }
});

test("browse.js delegates catalog-pack storefronts cleanly to ctx.renderCatalogStorefront hook", async () => {
  const h = makeWorldHarness("nsfw-catalog");
  let hookArgs = null;
  try {
    await h.ctrl.setMode("browse", { silent: true });
    // Invoke renderBrowseView directly with a reserved renderCatalogStorefront hook
    const { renderBrowseView } = await import("../../adapters/browser/web/modes/browse.js");
    renderBrowseView({
      browseView: h.browseView,
      browseContentEl: h.browseContentEl,
      browseSidebarEl: h.browseSidebarEl,
      app: h.app,
      browseState: { scope: "all", roomFilter: "", filterQuery: "", selectedThingId: "" },
      searchState: { query: "", kind: "", active: false, hits: [] },
      renderCatalogStorefront(args) {
        hookArgs = args;
        return true;
      },
    });
    assert.ok(hookArgs, "Expected renderCatalogStorefront hook to be called for catalog-pack world");
    assert.equal(hookArgs.catalogPackUrl, "./assets/nsfw/catalog-pack.json");
    assert.equal(h.browseView.dataset.archetype, "catalog-store");
  } finally {
    h.cleanup();
  }
});

test("resolveBrowseArchetype handles editorial-blog design and avoids showcase world IDs", () => {
  assert.equal(
    resolveBrowseArchetype({ design: "editorial-blog", allThings: [] }, null, [], ""),
    "blog",
  );
  assert.equal(
    findWikiLandingPage(
      [{ id: "p1", kind: "wikipage", isContent: true, properties: { slug: "intro" } }],
      { rooms: [{ id: "docs", route: "/docs", name: "Docs" }] },
      null,
    ),
    null,
  );
});

test("corporate-wiki deep-link #wiki=incident-response opens Incident Response directly instead of Overview", async () => {
  const corpLsl = fs.readFileSync(path.join(repoRoot, "examples/corporate-wiki.lsl"), "utf8");
  const h = makeWorldHarness("corporate-wiki", {
    lslSource: corpLsl,
    initialHash: "#world=corporate-wiki&mode=browse&wiki=incident-response",
  });
  try {
    await h.ctrl.setMode("browse", { silent: true });
    assert.match(
      h.browseContentEl.querySelector("#article-reader-title")?.textContent || "",
      /Incident Response/i,
    );
    const activeLink = h.browseSidebarEl.querySelector(".wiki-tree-link.is-active");
    assert.ok(activeLink && activeLink.textContent.includes("Incident Response"));
  } finally {
    h.cleanup();
  }
});

test("blog archetype sorts dated Posts reverse-chronologically (newest as Featured Lead Post)", async () => {
  const datedBlogLsl = `#lang lsl
Title is "Dated Dispatch".
Subtitle is "Chronological test".
Default mode is "browse".
Default scope is "all".
A Post is a kind of content.
A Post has a text called title and a unique slug called slug and a markdown called body and a date called published-on and a boolean called published.
A WikiPage is a kind of content.
A WikiPage has a text called title and a unique slug called slug and a markdown called body and a boolean called published.
Desk is a room at "/site".
Older Post is a Post in Desk with title "Older January Dispatch" and slug "older-jan" and body "January." and published-on "2026-01-05" and published true.
Newer Post is a Post in Desk with title "Newer December Dispatch" and slug "newer-dec" and body "December." and published-on "2026-12-20" and published true.
Guide Page is a WikiPage in Desk with title "Evergreen Reference" and slug "evergreen" and body "Ref." and published true.
The player starts in Desk.
`;
  const h = makeWorldHarness("custom-dated-blog", { lslSource: datedBlogLsl });
  try {
    await h.ctrl.setMode("browse", { silent: true });
    assert.equal(h.browseView.dataset.archetype, "blog");
    const leadTitle = h.browseContentEl.querySelector("article.blog-lead-card .record-card-title")?.textContent || "";
    assert.ok(leadTitle.includes("Newer December Dispatch"), `Expected newest post as lead, got: ${leadTitle}`);
    const streamText = h.browseContentEl.querySelector("section.blog-dispatches-stream")?.textContent || "";
    assert.ok(streamText.includes("Older January Dispatch"));
  } finally {
    h.cleanup();
  }
});

test("web-archetypes.css defines responsive 390x844 mobile zero-overflow rules for wiki and blog layouts", () => {
  const css = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/styles/web-archetypes.css"),
    "utf8",
  );
  for (const snippet of [
    '[data-archetype="wiki"]',
    '[data-archetype="blog"]',
    ".wiki-reader-grid",
    ".wiki-nav-tree",
    ".wiki-toc-rail",
    ".blog-lead-card",
    ".blog-dispatches-stream",
    ".blog-wiki-sidebar",
    ".site-world-footer",
    "@media (max-width: 1023px)",
    "@media (max-width: 767px)",
    "min-inline-size: 0",
  ]) {
    assert.ok(css.includes(snippet), `Expected ${snippet} in web-archetypes.css`);
  }
});
