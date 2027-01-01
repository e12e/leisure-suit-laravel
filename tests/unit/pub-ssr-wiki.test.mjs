import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { compileStaticBundle } from "../../adapters/browser/web/static-bundle.js";
import { filterPublicSiteData, resolveDefaultSiteMode } from "../../adapters/edge/cloudflare/src/edge/sites.js";
import { buildTalMetalContext, renderSiteWithTalMetal } from "../../dist/js-entry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const pubWikiPath = path.join(repoRoot, "adapters/browser/web/pub-wiki.js");

function makeSampleSiteData() {
  const things = [
    {
      id: "page-alpha",
      kind: "wikipage",
      name: "Page Alpha",
      roomId: "editorial-desk",
      description: "Alpha desk note.",
      properties: {
        title: "Page Alpha",
        slug: "page-alpha",
        body: "## Alpha Heading\n\nCovers [[page-beta|Page Beta]] and runtime routing.",
        published: true,
      },
    },
    {
      id: "page-beta",
      kind: "wikipage",
      name: "Page Beta",
      roomId: "wiki-archive",
      description: "Beta archive entry.",
      properties: {
        title: "Page Beta",
        slug: "page-beta",
        body: "## Overview\n\nFive-Phase Pipeline details.\n\n### Details\n\nMore prose.",
        published: true,
      },
    },
    {
      id: "draft-gamma",
      kind: "post",
      name: "Draft Gamma",
      roomId: "drafts-archive",
      description: "Unpublished note.",
      properties: {
        title: "Draft Gamma",
        slug: "draft-gamma",
        body: "## Staging\n\nNeeds [[WASM Target Notes]].",
        published: false,
      },
    },
  ];

  const sitemap = {
    rooms: [
      { id: "editorial-desk", name: "Editorial Desk", route: "/site", description: "Main desk" },
      { id: "wiki-archive", name: "Wiki Archive", route: "/wiki", description: "Reference shelf" },
      { id: "drafts-archive", name: "Drafts Archive", route: "/drafts", description: "Staging vault" },
    ],
  };

  const blueprint = {
    worldId: "custom",
    title: "Ada Knowledge Base",
    subtitle: "Multi-Page Routes",
    intro: "Browse clean wiki pages.",
    defaultMode: "browse",
    defaultScope: "all",
    createKinds: [
      { kind: "wikipage", label: "WikiPage", primaryVerb: "create", isContent: true, properties: [] },
    ],
  };

  return {
    handle: "ada_lovelace",
    displayName: "Ada Lovelace",
    slug: "ada-kb",
    title: "Ada Knowledge Base",
    worldTemplate: "custom",
    state: {
      currentRoom: "editorial-desk",
      things,
      log: ["Opened editorial desk."],
    },
    updatedAt: "2026-12-05T19:00:00Z",
    sitemap,
    blueprint,
  };
}

function makeFakePubDom() {
  const listenersById = new Map();

  function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
      add: (...cls) => cls.forEach((c) => set.add(c)),
      remove: (...cls) => cls.forEach((c) => set.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (set.has(c)) {
            set.delete(c);
            return false;
          }
          set.add(c);
          return true;
        }
        if (force) set.add(c);
        else set.delete(c);
        return Boolean(force);
      },
      contains: (c) => set.has(c),
    };
  }

  function makeElement(tagName, { id = "", dataset = {}, textContent = "", attrs = {}, classes = [] } = {}) {
    const attrMap = new Map(Object.entries(attrs));
    const events = new Map();
    const el = {
      tagName: tagName.toUpperCase(),
      id,
      dataset: { ...dataset },
      textContent,
      value: "",
      hidden: false,
      classList: makeClassList(classes),
      focusedWith: null,
      setAttribute(k, v) {
        attrMap.set(k, String(v));
      },
      getAttribute(k) {
        return attrMap.has(k) ? attrMap.get(k) : null;
      },
      addEventListener(type, fn) {
        if (!events.has(type)) events.set(type, []);
        events.get(type).push(fn);
      },
      dispatch(type, ev = {}) {
        const list = events.get(type) || [];
        for (const fn of list) {
          fn({ preventDefault() {}, target: el, ...ev });
        }
      },
      click() {
        this.dispatch("click");
      },
      focus(opts) {
        this.focusedWith = opts || {};
      },
    };
    if (id) listenersById.set(id, el);
    return el;
  }

  const searchInput = makeElement("input", { id: "pub-search-input", attrs: { type: "search" } });
  const countEl = makeElement("span", { id: "pub-records-count", textContent: "3" });
  const emptyEl = makeElement("p", { id: "pub-search-empty" });
  emptyEl.hidden = true;
  const statusEl = makeElement("p", { id: "pub-search-status" });

  const cards = [
    makeElement("article", {
      classes: ["card"],
      dataset: { room: "editorial-desk", kind: "wikipage", search: "page alpha runtime routing" },
      textContent: "Page Alpha Runtime routing",
    }),
    makeElement("article", {
      classes: ["card"],
      dataset: { room: "wiki-archive", kind: "wikipage", search: "page beta five-phase pipeline overview" },
      textContent: "Page Beta Five-Phase Pipeline overview",
    }),
    makeElement("article", {
      classes: ["card"],
      dataset: { room: "wiki-archive", kind: "wikipage", search: "routing guide filesystem routes" },
      textContent: "Routing Guide Filesystem routes",
    }),
  ];

  const tabs = [
    makeElement("button", {
      classes: ["pub-tab", "is-active"],
      dataset: { filter: "all", room: "all" },
      attrs: { "aria-pressed": "true" },
      textContent: "All (3)",
    }),
    makeElement("button", {
      classes: ["pub-tab"],
      dataset: { filter: "editorial-desk", room: "editorial-desk" },
      attrs: { "aria-pressed": "false" },
      textContent: "Editorial Desk",
    }),
    makeElement("button", {
      classes: ["pub-tab"],
      dataset: { filter: "wiki-archive", room: "wiki-archive" },
      attrs: { "aria-pressed": "false" },
      textContent: "Wiki Archive",
    }),
  ];

  const grid = {
    id: "pub-records-grid",
    querySelectorAll(sel) {
      if (sel.includes("article.card")) return cards;
      return [];
    },
  };
  listenersById.set("pub-records-grid", grid);

  const headingOverview = makeElement("h2", { id: "overview", textContent: "Overview" });
  const tocLink = makeElement("a", { attrs: { href: "#overview" }, textContent: "Overview" });

  const document = {
    getElementById(id) {
      return listenersById.get(id) || null;
    },
    querySelector(sel) {
      if (sel.includes("pub-search-input") || sel.includes('type="search"')) return searchInput;
      if (sel.includes("pub-records-grid")) return grid;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes(".pub-tabs")) return tabs;
      if (sel.includes(".article-toc")) return [tocLink];
      if (sel.includes("article.card")) return cards;
      return [];
    },
  };

  return { document, searchInput, countEl, emptyEl, statusEl, cards, tabs, tocLink, headingOverview };
}

test("AOT TAL/METAL omits drafts, emits prose summaries cleanly, and escapes XSS", () => {
  assert.equal(
    fs.existsSync(path.join(repoRoot, "adapters/edge/cloudflare/src/edge/render.js")),
    false,
    "render.js must be deleted in Phase 3A",
  );
  const data = makeSampleSiteData();
  const filtered = filterPublicSiteData(data);
  const talData = buildTalMetalContext({
    title: data.title,
    subtitle: data.blueprint.subtitle,
    intro: data.blueprint.intro,
    staticMode: true,
    isHome: true,
    things: filtered.state.things,
    allThings: filtered.state.things,
    routes: data.sitemap.rooms,
  });
  const html = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: talData.layoutName,
    context: talData.context,
  });
  assert.ok(html.includes("./p/page-alpha.html"));
  assert.equal(html.includes("## Alpha Heading"), false, "Card must strip raw ## sigils");
  assert.equal(html.includes("[[page-beta"), false, "Card must strip raw [[wikilinks]]");
  assert.equal(html.includes("Draft Gamma"), false, "Public static output must omit published: false drafts");
  assert.equal(html.includes("draft-gamma"), false, "Public static output must omit draft-gamma href");
});

test("AOT TAL/METAL article pages sanitize XSS payloads and emit Backlinks", () => {
  const data = makeSampleSiteData();
  const xssRecord = {
    id: "page-beta",
    kind: "wikipage",
    name: "Page Beta",
    roomId: "wiki-archive",
    properties: {
      title: 'Page Beta <script>alert(1)</script>',
      slug: "page-beta",
      body: "## Overview\n\nFive-Phase Pipeline details [bad](javascript:alert(1)) and <img src=x onerror=alert(1)>.\n\n### Details\n\nMore prose.",
      published: true,
    },
  };
  const things = [data.state.things[0], xssRecord];
  const talData = buildTalMetalContext({
    title: data.title,
    staticMode: true,
    isHome: false,
    things,
    allThings: things,
    routes: data.sitemap.rooms,
    record: xssRecord,
    revisions: [{ version: 1, timestamp: "2026-12-05T18:00:00Z" }],
  });
  const html = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: talData.layoutName,
    context: talData.context,
  });

  assert.ok(html.includes("On this page"));
  assert.ok(html.includes('href="#overview"'));
  assert.ok(html.includes('href="#details"'));
  assert.ok(html.includes('id="overview"'));
  assert.ok(html.includes('id="details"'));
  assert.ok(html.includes("Incoming Links") || html.includes("Page Alpha"));
  assert.ok(html.includes('href="../index.html"'));

  assert.equal(html.includes("<script>alert(1)</script>"), false);
  assert.equal(/<img\b/i.test(html), false);
  assert.equal(/href="javascript:/i.test(html), false);
});

test("resolveDefaultSiteMode resolves browse vs adventure generically from blueprint and state", () => {
  assert.equal(typeof resolveDefaultSiteMode, "function");
  assert.equal(resolveDefaultSiteMode({ defaultMode: "browse", createKinds: [] }, null), "browse");
  assert.equal(
    resolveDefaultSiteMode({ defaultMode: "adventure", createKinds: [{ kind: "wikipage", isContent: true }] }, null),
    "browse",
  );
  assert.equal(
    resolveDefaultSiteMode({ defaultMode: "adventure", createKinds: [{ kind: "drink", isContent: false }] }, null),
    "adventure",
  );
  assert.equal(
    resolveDefaultSiteMode(null, { things: [{ id: "p1", isContent: true }] }),
    "browse",
  );
});

test("pub-wiki.js filters cards live by search input and room tabs without root-absolute assets", () => {
  assert.equal(fs.existsSync(pubWikiPath), true, "Expected adapters/browser/web/pub-wiki.js to exist");
  const code = fs.readFileSync(pubWikiPath, "utf8");
  assert.equal(/["']\/(?:assets|js|css|app\.js|pub-)/i.test(code), false, "pub-wiki.js must not contain root-absolute asset URLs");

  const dom = makeFakePubDom();
  vm.runInNewContext(code, { document: dom.document, window: {}, console });

  // Search filter
  dom.searchInput.value = "Five-Phase";
  dom.searchInput.dispatch("input");
  assert.equal(dom.cards[0].hidden, true);
  assert.equal(dom.cards[1].hidden, false);
  assert.equal(dom.cards[2].hidden, true);
  assert.equal(dom.countEl.textContent, "1");
  assert.equal(dom.emptyEl.hidden, true);

  // Non-matching search shows empty message
  dom.searchInput.value = "NoSuchTopicXYZ";
  dom.searchInput.dispatch("input");
  assert.equal(dom.cards.every((c) => c.hidden), true);
  assert.equal(dom.countEl.textContent, "0");
  assert.equal(dom.emptyEl.hidden, false);

  // Clear search restores all
  dom.searchInput.value = "";
  dom.searchInput.dispatch("input");
  assert.equal(dom.cards.every((c) => !c.hidden), true);
  assert.equal(dom.countEl.textContent, "3");

  // Room tab filter + search composition
  dom.tabs[2].click(); // wiki-archive
  assert.equal(dom.tabs[2].getAttribute("aria-pressed"), "true");
  assert.equal(dom.tabs[0].getAttribute("aria-pressed"), "false");
  assert.equal(dom.cards[0].hidden, true);
  assert.equal(dom.cards[1].hidden, false);
  assert.equal(dom.cards[2].hidden, false);

  dom.searchInput.value = "Routing";
  dom.searchInput.dispatch("input");
  assert.equal(dom.cards[1].hidden, true);
  assert.equal(dom.cards[2].hidden, false);

  // Reset via All tab + clear search
  dom.searchInput.value = "";
  dom.searchInput.dispatch("input");
  dom.tabs[0].click();
  assert.equal(dom.cards.every((c) => !c.hidden), true);
  assert.equal(dom.countEl.textContent, "3");

  // TOC click focuses target heading without scroll
  dom.tocLink.click();
  assert.equal(dom.headingOverview.focusedWith?.preventScroll, true);
});

test("GAP-02: TAL/METAL sanitizes traversal/query/fragment slugs in wikilink and card hrefs", () => {
  const traversalTarget = {
    id: "evil-target",
    kind: "wikipage",
    name: "Target",
    roomId: "wiki-archive",
    description: "Target note.",
    properties: {
      title: "Target",
      slug: "../../evil?x=1#y",
      body: "Target body.",
      published: true,
    },
  };
  const linker = {
    id: "linker-page",
    kind: "wikipage",
    name: "Linker Page",
    roomId: "editorial-desk",
    description: "Linker note.",
    properties: {
      title: "Linker Page",
      slug: "linker-page",
      body: "See [[Target]] and [[foo?x=1#y|Query Target]].",
      published: true,
    },
  };
  const queryTarget = {
    id: "query-target",
    kind: "wikipage",
    name: "Query Target",
    roomId: "wiki-archive",
    description: "Query target.",
    properties: {
      title: "Query Target",
      slug: "foo?x=1#y",
      body: "Query body.",
      published: true,
    },
  };

  const allThings = [linker, traversalTarget, queryTarget];
  const rooms = [{ id: "editorial-desk", name: "Editorial Desk", route: "/site" }];
  const pageCtx = buildTalMetalContext({
    title: "My Site",
    staticMode: true,
    isHome: false,
    things: allThings,
    allThings,
    routes: rooms,
    record: linker,
  });
  const articleHtml = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: pageCtx.layoutName,
    context: pageCtx.context,
  });

  assert.equal(articleHtml.includes("/p/../../"), false, "Static article must never emit /p/../../");
  assert.equal(articleHtml.includes("?x=1#y"), false, "Static article must never emit unencoded ?x=1#y");
  assert.ok(
    articleHtml.includes('href="./evil-target.html"'),
    "Traversal slug must fall back safely without directory traversal",
  );
  assert.ok(
    articleHtml.includes('href="./foo%3Fx%3D1%23y.html"'),
    "Query/fragment characters in slug must percent-encode safely without raw ? or #",
  );

  const homeCtx = buildTalMetalContext({
    title: "My Site",
    staticMode: true,
    isHome: true,
    things: allThings,
    allThings,
    routes: rooms,
  });
  const siteHtml = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: homeCtx.layoutName,
    context: homeCtx.context,
  });
  assert.equal(siteHtml.includes("/p/../../"), false, "Static index must never emit /p/../../");
  assert.equal(siteHtml.includes("?x=1#y"), false, "Static index must never emit unencoded ?x=1#y");
});

test("GAP-13: filterPublicSiteData and static-bundle Source-Pack omit unpublished/deleted draft titles from snapshot & activity log", () => {
  const data = makeSampleSiteData();
  data.state.log = [
    "Created Draft Gamma (draft-gamma). Published a new Post to the editorial desk.",
    "Deleted Secret Deleted Manuscript.",
  ];
  data.scene = {
    room: { id: "editorial-desk", name: "Editorial Desk", route: "/site" },
    things: data.state.things,
    inventory: [],
    allThings: data.state.things,
    log: [...data.state.log],
  };

  const filtered = filterPublicSiteData(data);
  assert.deepEqual(filtered.state.log, []);
  assert.deepEqual(filtered.scene.log, []);

  const out = compileStaticBundle({
    title: data.title,
    publicOnly: true,
    scene: filtered.scene,
    snapshot: filtered.state,
    sitemap: data.sitemap,
    blueprint: data.blueprint,
  });
  const snapText = out.files["snapshot.json"];
  assert.equal(snapText.includes("Draft Gamma"), false, "Source-Pack snapshot must not leak draft title");
  assert.equal(snapText.includes("draft-gamma"), false, "Source-Pack snapshot must not leak draft id");
  assert.equal(
    snapText.includes("Secret Deleted Manuscript"),
    false,
    "Source-Pack snapshot must not leak deleted draft title",
  );
});
