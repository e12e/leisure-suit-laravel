import test from "node:test";
import assert from "node:assert/strict";
import { initWorld, initCustomWorld, getScene, getBlueprint, getSitemap, isThingReadable, runAction, searchWorld, markdownExcerpt, markdownToc } from "../../dist/js-entry.js";
import { createModesController } from "../../adapters/browser/web/modes.js";
import { readWikiSlugFromLocation } from "../../adapters/browser/web/modes/helpers.js";

const CUSTOM_WORLD_LSL = `#lang lsl

Title is "Field Notebook".
Default mode is "browse".
Default scope is "all".

A Memo is a kind of content.
A Memo has a text called title and a unique slug called slug and a markdown called body and a boolean called published and a url called website and an email called email.

Study is a room at "/study".
The description of Study is "Oak desk.".
The backdrop of Study is "site.svg".

Vault is a room at "/vault".
Vault is north of Study.
The description of Vault is "Vault room.".
The backdrop of Vault is "drafts.svg".

Brass Key is a thing in Study.
The description of Brass Key is "Desk key.".

Note One is a Memo in Study with title "Field Note One" and slug "note-one" and body "## 1. Overview\\n\\n## Alpha\\n\\n**Bold** prose with [[missing-glossary|Missing Glossary]] and [[note-two|Note Two]].\\n\\n## Beta\\n\\nMore text." and published true and website "https://example.org/note-one" and email "ada@example.org".
The description of Note One is "Study memo.".

Note Two is a Memo in Vault with title "Note Two" and slug "note-two" and body "## Vault\\n\\nSee [[note-one|Field Note One]]." and published true and website "" and email "".
The description of Note Two is "Vault memo.".

The player starts in Study.
The player starts not authenticated.

Before creating a Memo when the player is not authenticated: refuse 401 with "Brass Key required.".
Before updating a Memo when the player is not authenticated: refuse 401 with "Brass Key required.".
Check entering Vault when the player is not authenticated: refuse 401 with "Brass Key required.".
Instead of using Brass Key: set authenticated to true and say "Unlocked with Brass Key.".
Carry out creating a Memo: create a Memo and say "Created Memo.".
Carry out updating a Memo: record revision and say "Updated Memo.".
`;

function makeTestDom() {
  class El {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = {};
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
    replaceChildren(...nodes) {
      this.children = [];
      this._text = "";
      this.append(...nodes);
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === "id") this.id = String(v);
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
      if (/^#\d/.test(sel)) {
        throw new SyntaxError(`Failed to execute 'querySelector': '${sel}' is not a valid selector.`);
      }
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
      const out = [];
      const matchesSimple = (el, s) => {
        if (s.startsWith("#")) return el.id === s.slice(1);
        if (s.startsWith(".")) return el.className.split(/\s+/).includes(s.slice(1));
        const attrMatch = s.match(/^([a-z0-9*]+)?\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]$/i);
        if (attrMatch) {
          const [, tag, attr, val] = attrMatch;
          if (tag && tag !== "*" && el.tagName !== tag.toUpperCase()) return false;
          if (attr.startsWith("data-")) {
            const key = attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            return val !== undefined ? el.dataset[key] === val : el.dataset[key] !== undefined;
          }
          const got =
            attr === "name" && el.name ? el.name :
            attr === "type" && el.type ? el.type :
            el.getAttribute(attr);
          return val !== undefined ? got === val : got !== null;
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
    getElementById: (id) => {
      const findById = (n) => {
        for (const c of n.children || []) {
          if (c.id === id) return c;
          const found = findById(c);
          if (found) return found;
        }
        return null;
      };
      return null;
    },
    createElement: (tag) => new El(tag, doc),
    createTextNode: (txt) => {
      const el = new El("#text", doc);
      el._text = String(txt ?? "");
      return el;
    },
  };
  return doc;
}

function makeHarness(options = {}) {
  const doc = makeTestDom();
  let state = initCustomWorld(CUSTOM_WORLD_LSL, "custom-notebook");
  const historyPushCalls = [];
  const historyReplaceCalls = [];
  const windowListeners = new Map();
  const initialHash = options.initialHash || "#world=custom-notebook&mode=browse";
  const mockLocation = { pathname: "/", search: "", hash: initialHash };
  const historyEntries = [{ st: null, url: `/${initialHash}` }];
  let historyIndex = 0;
  let pendingHistoryTasks = [];
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  const schedulePopstate = (entry) => {
    const p = new Promise((resolve) => {
      queueMicrotask(async () => {
        const idx = String(entry.url).indexOf("#");
        mockLocation.hash = idx >= 0 ? String(entry.url).slice(idx) : "";
        globalThis.window.history.state = entry.st;
        for (const fn of windowListeners.get("popstate") || []) {
          await fn({ type: "popstate", state: entry.st });
        }
        resolve();
      });
    });
    pendingHistoryTasks.push(p);
  };

  globalThis.document = doc;
  globalThis.window = {
    location: mockLocation,
    history: {
      state: null,
      get entries() {
        return historyEntries;
      },
      get index() {
        return historyIndex;
      },
      pushState(st, title, url) {
        this.state = st;
        historyEntries.splice(historyIndex + 1);
        historyEntries.push({ st, url });
        historyIndex = historyEntries.length - 1;
        historyPushCalls.push({ st, title, url });
        const idx = String(url).indexOf("#");
        if (idx >= 0) mockLocation.hash = String(url).slice(idx);
      },
      replaceState(st, title, url) {
        this.state = st;
        historyEntries[historyIndex] = { st, url };
        historyReplaceCalls.push({ st, title, url });
        const idx = String(url).indexOf("#");
        if (idx >= 0) mockLocation.hash = String(url).slice(idx);
      },
      back() {
        this.go(-1);
      },
      go(delta) {
        const step = Number(delta) || 0;
        if (step === 0) return;
        const nextIdx = historyIndex + step;
        if (nextIdx < 0 || nextIdx >= historyEntries.length) {
          return;
        }
        historyIndex = nextIdx;
        schedulePopstate(historyEntries[historyIndex]);
      },
    },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = windowListeners.get(type) || [];
      windowListeners.set(type, list.filter((f) => f !== fn));
    },
    async dispatchPopstate(st, hash) {
      if (hash !== undefined) mockLocation.hash = hash;
      this.history.state = st;
      for (const fn of windowListeners.get("popstate") || []) {
        await fn({ type: "popstate", state: st });
      }
    },
  };

  const adventureView = doc.createElement("div");
  const browseView = doc.createElement("div");
  const browseContentEl = doc.createElement("div");
  browseContentEl.id = "browse-content";
  const browseSidebarEl = doc.createElement("aside");
  const wizardView = doc.createElement("div");
  browseView.append(browseContentEl, browseSidebarEl);

  const composeCalls = [];
  const announcements = [];
  let lastRes = null;

  const app = {
    getWorldId: () => "custom-notebook",
    getWorlds: () => [{ id: "custom-notebook", title: "Field Notebook" }],
    getScene: () => getScene(state),
    getBlueprint: () => getBlueprint(state),
    getSitemap: () => getSitemap(state),
    getLastResponse: () => lastRes,
    markdownExcerpt,
    markdownToc,
    getTransport: () => ({
      mode: "local",
      search: async (q, kind) => searchWorld(state, q, kind || null),
    }),
    runAction: async (verb, direct, indirect, payload) => {
      const res = runAction(state, verb, direct ?? false, indirect ?? false, payload || {});
      if (res.state) state = res.state;
      lastRes = res;
      ctrl.renderActiveMode();
      return res;
    },
    travelTo: async (roomId) => {
      const res = runAction(state, "travel", roomId, false, {});
      if (res.state) state = res.state;
      lastRes = res;
      ctrl.renderActiveMode();
      return res;
    },
  };

  const ctrl = createModesController({
    adventureView,
    browseView,
    browseContentEl,
    browseSidebarEl,
    wizardView,
    app,
    initialMode: "browse",
    onAnnounce: (msg) => announcements.push(msg),
    onOpenCompose: (opts) => composeCalls.push(opts),
  });

  return {
    doc,
    browseContentEl,
    ctrl,
    composeCalls,
    historyPushCalls,
    historyReplaceCalls,
    historyEntries,
    getHistoryIndex: () => historyIndex,
    async flushHistory() {
      while (pendingHistoryTasks.length > 0) {
        const batch = pendingHistoryTasks;
        pendingHistoryTasks = [];
        await Promise.all(batch);
      }
    },
    mockLocation,
    cleanup() {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
    },
  };
}

test("Browse renders clean markdownExcerpt cards, strips DB chrome, preserves external links, and seeds scope from defaultScope", async () => {
  const h = makeHarness();
  try {
    await h.ctrl.setMode("browse", { silent: true });
    const cards = h.browseContentEl.querySelectorAll(".record-card");
    assert.equal(cards.length, 2, "Expected defaultScope 'all' to show both Note One (Study) and Note Two (Vault)");

    const noteOneCard = cards.find((c) => c.textContent.includes("Field Note One"));
    assert.ok(noteOneCard);
    const bodyEl = noteOneCard.querySelector(".record-body");
    assert.ok(bodyEl.textContent.includes("Alpha"));
    assert.equal(bodyEl.textContent.includes("##"), false);
    assert.equal(bodyEl.textContent.includes("**"), false);
    assert.equal(bodyEl.textContent.includes("[["), false);

    assert.equal(/\bid:[a-z0-9-]+/i.test(noteOneCard.textContent), false, "Card must omit id: chrome");
    assert.equal(/\bSlug:\s*/i.test(noteOneCard.textContent), false, "Card must omit Slug: label");
    const btnTexts = noteOneCard.querySelectorAll("button").map((b) => b.textContent);
    assert.equal(btnTexts.includes("Inspect in Adventure"), false);
    assert.equal(btnTexts.includes("Edit in Wizard"), false);

    const extLinks = noteOneCard.querySelectorAll("a");
    assert.ok(extLinks.some((a) => a.href === "https://example.org/note-one"));
    assert.ok(extLinks.some((a) => a.href === "mailto:ada@example.org"));

    // Room/category filter pills
    const pills = h.browseContentEl.querySelectorAll(".browse-scope-bar button");
    assert.ok(pills.some((p) => /^all\b/i.test(p.textContent)));
    const studyPill = pills.find((p) => /study/i.test(p.textContent));
    assert.ok(studyPill);
    await studyPill.dispatch("click");
    const filteredCards = h.browseContentEl.querySelectorAll(".record-card");
    assert.equal(filteredCards.length, 1);
    assert.ok(filteredCards[0].textContent.includes("Field Note One"));
  } finally {
    h.cleanup();
  }
});

test("Browse live search preserves input identity, offers zero-match + Create, and + New <Kind> does not eject to Wizard", async () => {
  const h = makeHarness();
  try {
    await h.ctrl.setMode("browse", { silent: true });
    const newBtn = h.browseContentEl
      .querySelectorAll("button")
      .find((b) => /^\+\s*new\s+memo/i.test(b.textContent));
    assert.ok(newBtn, "Expected persistent + New Memo button");
    await newBtn.dispatch("click");
    assert.equal(h.ctrl.getMode(), "browse");
    assert.equal(h.composeCalls.length, 1);

    const searchInput = h.browseContentEl.querySelector("#browse-search-input");
    assert.ok(searchInput);
    searchInput.value = "Vault";
    await searchInput.dispatch("input");
    assert.equal(
      h.browseContentEl.querySelector("#browse-search-input"),
      searchInput,
      "Live search input must keep the exact DOM element identity",
    );
    const liveCards = h.browseContentEl.querySelectorAll(".record-card");
    assert.equal(liveCards.length, 1);
    assert.ok(liveCards[0].textContent.includes("Note Two"));

    searchInput.value = "Unmatched Topic";
    await searchInput.dispatch("input");
    const createMissingBtn = h.browseContentEl
      .querySelectorAll("button")
      .find((b) => /create.*unmatched topic/i.test(b.textContent));
    assert.ok(createMissingBtn, "Expected zero-match + Create button");
    await createMissingBtn.dispatch("click");
    assert.equal(h.ctrl.getMode(), "browse");
    assert.equal(h.composeCalls[1]?.title, "Unmatched Topic");
  } finally {
    h.cleanup();
  }
});

test("Browse Article Reader hides controls, renders On This Page TOC & drawers, pushes history, handles popstate, and delegates redlinks to Compose", async () => {
  const h = makeHarness();
  try {
    await h.ctrl.setMode("browse", { silent: true });
    const readTrigger = h.browseContentEl
      .querySelectorAll("[data-read-thing-id]")
      .find((el) => el.dataset.readThingId === "note-one");
    assert.ok(readTrigger, "Expected clickable article trigger");
    await readTrigger.dispatch("click");

    assert.equal(h.browseContentEl.querySelector(".browse-controls"), null, "Article view hides directory controls");
    const reader = h.browseContentEl.querySelector("#browse-article-reader");
    assert.ok(reader);
    assert.ok(reader.textContent.includes("On This Page"));
    assert.ok(reader.textContent.includes("Alpha"));
    assert.ok(reader.textContent.includes("Beta"));
    assert.ok(reader.textContent.includes("Backlinks (1)"));
    assert.ok(reader.textContent.includes("Revision History (0)"));
    assert.ok(reader.querySelectorAll("details").length >= 2);
    assert.ok(h.historyPushCalls.length >= 1);
    assert.ok(h.doc.title.includes("Field Note One"));
    assert.ok(reader.querySelector("#article-back-btn").focused);

    // Follow wikilink to Note Two
    const resolvedLink = reader.querySelectorAll(".wikilink").find((a) => !a.className.includes("wikilink-missing"));
    assert.ok(resolvedLink);
    await resolvedLink.dispatch("click");
    assert.ok(h.browseContentEl.querySelector("#article-reader-title").textContent.includes("Note Two"));
    const pushCountAfterLink = h.historyPushCalls.length;

    // popstate back to Note One must NOT pushState again
    await globalThis.window.dispatchPopstate({ mode: "browse", wikiSlug: "note-one", thingId: "note-one", depth: 1 }, "#world=custom-notebook&mode=browse&wiki=note-one");
    assert.equal(h.historyPushCalls.length, pushCountAfterLink, "popstate must not call pushState");
    assert.ok(h.browseContentEl.querySelector("#article-reader-title").textContent.includes("Field Note One"));

    // Click redlink -> opens Compose without switching mode
    const redlink = h.browseContentEl.querySelector(".wikilink-missing");
    await redlink.dispatch("click");
    assert.equal(h.ctrl.getMode(), "browse");
    assert.equal(h.composeCalls.at(-1)?.title, "missing-glossary");

    // Inline edit preserves draft on 401 and surfaces 1-tap Brass Key unlock
    await h.browseContentEl.querySelector("#article-inline-edit-btn").dispatch("click");
    const inlineForm = h.browseContentEl.querySelector("#article-inline-edit-form");
    h.browseContentEl.querySelector("#article-edit-title").value = "Preserved Inline Title";
    await inlineForm.dispatch("submit");
    assert.equal(h.browseContentEl.querySelector("#article-edit-title").value, "Preserved Inline Title");
    const unlockBtn = h.browseContentEl
      .querySelectorAll("#browse-article-reader button")
      .find((b) => /brass key|unlock/i.test(b.textContent));
    assert.ok(unlockBtn, "Expected 1-tap unlock button on inline 401");
    await unlockBtn.dispatch("click");
    assert.equal(h.browseContentEl.querySelector("#article-edit-title").value, "Preserved Inline Title");
  } finally {
    h.cleanup();
  }
});

test("Browse TOC handles digit-prefixed headings, invalidates stale search hits on input/kind change, labels #article-back-btn by depth, and preserves history across mode switch", async () => {
  const h = makeHarness();
  try {
    // Allow doc.getElementById to search mounted browseContentEl
    h.doc.getElementById = (id) => {
      const walk = (node) => {
        for (const c of node.children || []) {
          if (c.id === id) return c;
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(h.browseContentEl);
    };

    await h.ctrl.setMode("browse", { silent: true });

    // 1. Submit search for "Note", then type "NoteZeta" -> must invalidate stale hits
    const searchInput = h.browseContentEl.querySelector("#browse-search-input");
    const searchForm = h.browseContentEl.querySelector("#browse-search-form");
    const kindSelect = h.browseContentEl.querySelector("#browse-search-kind");
    searchInput.value = "Note";
    await searchInput.dispatch("input");
    await searchForm.dispatch("submit");
    assert.ok(h.browseContentEl.querySelector(".browse-search-results"), "Submitted search renders results panel");

    searchInput.value = "NoteZeta";
    await searchInput.dispatch("input");
    assert.equal(
      h.browseContentEl.querySelector(".browse-search-results"),
      null,
      "Typing after submitted search must invalidate stale .browse-search-results",
    );

    // Re-submit for "Note", then change kind filter -> must invalidate stale results synchronously
    searchInput.value = "Note";
    await searchInput.dispatch("input");
    await searchForm.dispatch("submit");
    assert.ok(h.browseContentEl.querySelector(".browse-search-results"));
    kindSelect.value = "thing";
    await kindSelect.dispatch("change");
    assert.equal(
      h.browseContentEl.querySelector(".browse-search-results"),
      null,
      "Changing kind after submitted search must invalidate stale .browse-search-results",
    );

    // Clear search and open Note One (depth 1 -> "Back to Directory")
    await h.browseContentEl.querySelector("#browse-search-clear-btn").dispatch("click");
    const readTrigger = h.browseContentEl
      .querySelectorAll("[data-read-thing-id]")
      .find((el) => el.dataset.readThingId === "note-one");
    await readTrigger.dispatch("click");
    assert.equal(h.browseContentEl.querySelector("#article-back-btn").textContent, "Back to Directory");

    // 2. Click digit-prefixed TOC link ("1. Overview") -> must not throw SyntaxError and must focus heading
    const tocLink = h.browseContentEl
      .querySelectorAll(".toc-list a")
      .find((a) => a.textContent.includes("1. Overview"));
    assert.ok(tocLink, "Expected 1. Overview TOC link");
    await tocLink.dispatch("click");
    const overviewHeading = h.doc.getElementById("1-overview");
    assert.ok(overviewHeading?.focused, "Clicking #1-overview TOC link must focus heading without SyntaxError");

    // 3. Follow wikilink to Note Two (depth 2 -> "Back")
    const resolvedLink = h.browseContentEl.querySelectorAll(".wikilink").find((a) => !a.className.includes("wikilink-missing"));
    await resolvedLink.dispatch("click");
    assert.equal(h.browseContentEl.querySelector("#article-back-btn").textContent, "Back");

    // 4. Switch to Adventure while Note Two is open -> must NOT clobber Note Two's history entry;
    //    popstate back to Note Two (even if popState?.mode is missing, reading mode from hash) restores browse + Note Two,
    //    and popstate to depth 0 with ev.state = null + #world=custom-notebook&mode=browse restores browse directory!
    const pushesBeforeModeSwitch = h.historyPushCalls.length;
    await h.ctrl.setMode("adventure");
    assert.ok(
      h.historyPushCalls.length > pushesBeforeModeSwitch,
      "Switching away from an open Wiki article must pushState rather than clobbering the article's history entry",
    );
    await globalThis.window.dispatchPopstate(null, "#world=custom-notebook&mode=browse&wiki=note-two");
    assert.equal(h.ctrl.getMode(), "browse", "popstate with null state must still restore mode from URL hash");
    assert.ok(h.browseContentEl.querySelector("#article-reader-title")?.textContent?.includes("Note Two"));

    await globalThis.window.dispatchPopstate(null, "#world=custom-notebook&mode=browse");
    assert.equal(h.ctrl.getMode(), "browse");
    assert.equal(h.browseContentEl.querySelector("#browse-article-reader"), null, "popstate to directory hash must restore directory view");
  } finally {
    h.cleanup();
  }
});

test("Browse mode-switch round-trip (Dir -> Note One -> Adventure -> Build -> Wiki -> #article-back-btn) restores Directory in 1 click without duplicate history", async () => {
  const h = makeHarness();
  try {
    await h.ctrl.setMode("browse", { silent: true });
    const readTrigger = h.browseContentEl
      .querySelectorAll("[data-read-thing-id]")
      .find((el) => el.dataset.readThingId === "note-one");
    await readTrigger.dispatch("click");
    assert.equal(h.getHistoryIndex(), 1);
    assert.equal(h.browseContentEl.querySelector("#article-back-btn").textContent, "Back to Directory");

    const pushesBeforeSwitch = h.historyPushCalls.length;
    await h.ctrl.setMode("adventure");
    assert.ok(h.historyPushCalls.length > pushesBeforeSwitch, "Leaving open article must pushState");
    await h.ctrl.setMode("wizard");
    const pushesBeforeReturn = h.historyPushCalls.length;
    await h.ctrl.setMode("browse");
    assert.ok(h.historyPushCalls.length > pushesBeforeReturn, "Returning to open article must pushState (no duplicate replaceState)");

    const backBtn = h.browseContentEl.querySelector("#article-back-btn");
    assert.equal(backBtn.textContent, "Back to Directory");
    await backBtn.dispatch("click");
    await h.flushHistory();

    assert.equal(h.getHistoryIndex(), 0, "Single #article-back-btn click must jump back to Directory at index 0");
    assert.equal(h.browseContentEl.querySelector("#browse-article-reader"), null);
    assert.equal(h.mockLocation.hash.includes("wiki="), false);
  } finally {
    h.cleanup();
  }
});

test("Browse multi-hop round-trip (Dir -> Note One -> Note Two -> Adventure -> Wiki -> #article-back-btn x2) steps Note Two -> Note One -> Dir", async () => {
  const h = makeHarness();
  try {
    await h.ctrl.setMode("browse", { silent: true });
    await h.browseContentEl
      .querySelectorAll("[data-read-thing-id]")
      .find((el) => el.dataset.readThingId === "note-one")
      .dispatch("click");
    await h.browseContentEl
      .querySelectorAll(".wikilink")
      .find((a) => !a.className.includes("wikilink-missing"))
      .dispatch("click");
    assert.ok(h.browseContentEl.querySelector("#article-reader-title").textContent.includes("Note Two"));
    assert.equal(h.browseContentEl.querySelector("#article-back-btn").textContent, "Back");

    await h.ctrl.setMode("adventure");
    await h.ctrl.setMode("browse");
    assert.equal(h.browseContentEl.querySelector("#article-back-btn").textContent, "Back");

    await h.browseContentEl.querySelector("#article-back-btn").dispatch("click");
    await h.flushHistory();
    assert.ok(h.browseContentEl.querySelector("#article-reader-title")?.textContent?.includes("Field Note One"));
    assert.equal(h.browseContentEl.querySelector("#article-back-btn").textContent, "Back to Directory");

    await h.browseContentEl.querySelector("#article-back-btn").dispatch("click");
    await h.flushHistory();
    assert.equal(h.getHistoryIndex(), 0);
    assert.equal(h.browseContentEl.querySelector("#browse-article-reader"), null);
  } finally {
    h.cleanup();
  }
});

test("Browse deep-link round-trip (#mode=browse&wiki=note-one -> Adventure -> Wiki -> #article-back-btn) opens Directory safely", async () => {
  const h = makeHarness({ initialHash: "#world=custom-notebook&mode=browse&wiki=note-one" });
  try {
    await h.ctrl.setMode("browse", { silent: true });
    assert.ok(h.browseContentEl.querySelector("#article-reader-title")?.textContent?.includes("Field Note One"));
    await h.ctrl.setMode("adventure");
    await h.ctrl.setMode("browse");

    const backBtn = h.browseContentEl.querySelector("#article-back-btn");
    assert.equal(backBtn.textContent, "Back to Directory");
    await backBtn.dispatch("click");
    await h.flushHistory();

    assert.equal(h.browseContentEl.querySelector("#browse-article-reader"), null);
    assert.ok(h.getHistoryIndex() >= 0);
    assert.equal(h.mockLocation.hash.includes("wiki="), false);
  } finally {
    h.cleanup();
  }
});

test("GAP-07: readWikiSlugFromLocation ignores malformed URI sequences, browse guards out-of-order search & quoted IDs", async () => {
  const h = makeHarness({ initialHash: "#wiki/%E0%A4%A" });
  try {
    assert.doesNotThrow(() => readWikiSlugFromLocation());
    assert.equal(typeof readWikiSlugFromLocation(), "string");

    // Quoted thing ID in lastTriggerThingId must not throw SyntaxError on querySelector when returning to index
    let slowResolve;
    let fastResolve;
    let searchCount = 0;
    const prevCss = globalThis.CSS;
    globalThis.CSS = { escape: (v) => String(v).replace(/(["\\])/g, "\\$1") };

    const doc = h.doc;
    let state = initCustomWorld(CUSTOM_WORLD_LSL, "custom-quoted");
    const quotedId = 'quote"id';
    const baseScene = getScene(state);
    const noteIdx = baseScene.allThings.findIndex((t) => t.isContent);
    const baseNote = baseScene.allThings[noteIdx];
    const quotedThing = {
      ...baseNote,
      id: quotedId,
      properties: { ...baseNote.properties, title: "Quoted Article", slug: "quoted-article" },
    };
    const customScene = () => ({
      ...getScene(state),
      allThings: [quotedThing, ...getScene(state).allThings.filter((t) => t.id !== baseNote.id)],
      things: [quotedThing, ...getScene(state).things.filter((t) => t.id !== baseNote.id)],
    });

    const advView = doc.createElement("div");
    const brView = doc.createElement("div");
    const brContent = doc.createElement("div");
    brContent.id = "browse-content";
    const brSidebar = doc.createElement("aside");
    const wizView = doc.createElement("div");
    brView.append(brContent, brSidebar);

    // Simulate browser querySelector throwing SyntaxError on unescaped quotes inside attribute selector
    const origQs = brContent.querySelector.bind(brContent);
    brContent.querySelector = (sel) => {
      if (sel.includes('data-read-thing-id="quote"id"')) {
        throw new SyntaxError("Invalid attribute selector");
      }
      return origQs(sel);
    };

    const ctrl = createModesController({
      adventureView: advView,
      browseView: brView,
      browseContentEl: brContent,
      browseSidebarEl: brSidebar,
      wizardView: wizView,
      app: {
        getWorldId: () => "custom-quoted",
        getWorlds: () => [{ id: "custom-quoted", title: "Quoted" }],
        getScene: customScene,
        getBlueprint: () => getBlueprint(state),
        getSitemap: () => getSitemap(state),
        markdownExcerpt,
        markdownToc,
        getTransport: () => ({
          mode: "local",
          search: async (q) => {
            searchCount += 1;
            if (q === "slow") {
              return new Promise((resolve) => {
                slowResolve = resolve;
              });
            }
            return new Promise((resolve) => {
              fastResolve = resolve;
            });
          },
        }),
        runAction: async (verb, direct, indirect, payload) => runAction(state, verb, direct ?? false, indirect ?? false, payload || {}),
      },
      initialMode: "browse",
    });

    await ctrl.setMode("browse", { silent: true });

    // Out-of-order runServerSearch
    const searchInput = brContent.querySelector("#browse-search-input");
    const searchForm = brContent.querySelector("#browse-search-form");
    searchInput.value = "slow";
    const pSlow = searchForm.dispatch("submit");
    searchInput.value = "fast";
    const pFast = searchForm.dispatch("submit");
    assert.equal(searchCount, 2);

    fastResolve([{ id: quotedId, kind: "memo", title: "Fast Hit", slug: "quoted-article", roomId: "study", snippet: "Fast", isContent: true }]);
    await pFast;
    assert.ok(brContent.querySelector(".browse-search-results")?.textContent?.includes("Fast Hit"));

    slowResolve([{ id: "note-two", kind: "memo", title: "Slow Stale Hit", slug: "note-two", roomId: "vault", snippet: "Slow", isContent: true }]);
    await pSlow;
    const resultsText = brContent.querySelector(".browse-search-results")?.textContent || "";
    assert.equal(resultsText.includes("Slow Stale Hit"), false, "Stale search must not overwrite newer results");
    assert.ok(resultsText.includes("Fast Hit"));

    // Clear search, then open quoted article and navigate back without SyntaxError
    await brContent.querySelector("#browse-search-clear-btn").dispatch("click");
    const trigger = brContent.querySelectorAll("[data-read-thing-id]").find((el) => el.dataset.readThingId === quotedId);
    assert.ok(trigger);
    await trigger.dispatch("click");
    await brContent.querySelector("#article-back-btn").dispatch("click");
    await h.flushHistory();

    globalThis.CSS = prevCss;
  } finally {
    h.cleanup();
  }
});

test("GAP-10: editing input or changing kind while search is in flight discards stale results", async () => {
  const h = makeHarness();
  try {
    let alphaResolve;
    let alphaKindResolve;
    let callCount = 0;

    const doc = h.doc;
    const state = initCustomWorld(CUSTOM_WORLD_LSL, "custom-race");
    const advView = doc.createElement("div");
    const brView = doc.createElement("div");
    const brContent = doc.createElement("div");
    brContent.id = "browse-content";
    const brSidebar = doc.createElement("aside");
    const wizView = doc.createElement("div");
    brView.append(brContent, brSidebar);

    const ctrl = createModesController({
      adventureView: advView,
      browseView: brView,
      browseContentEl: brContent,
      browseSidebarEl: brSidebar,
      wizardView: wizView,
      app: {
        getWorldId: () => "custom-race",
        getWorlds: () => [{ id: "custom-race", title: "Race" }],
        getScene: () => getScene(state),
        getBlueprint: () => getBlueprint(state),
        getSitemap: () => getSitemap(state),
        markdownExcerpt,
        markdownToc,
        getTransport: () => ({
          mode: "local",
          search: async () => {
            callCount += 1;
            if (callCount === 1) {
              return new Promise((resolve) => {
                alphaResolve = resolve;
              });
            }
            return new Promise((resolve) => {
              alphaKindResolve = resolve;
            });
          },
        }),
        runAction: async (verb, direct, indirect, payload) =>
          runAction(state, verb, direct ?? false, indirect ?? false, payload || {}),
      },
      initialMode: "browse",
    });

    await ctrl.setMode("browse", { silent: true });

    const searchInput = brContent.querySelector("#browse-search-input");
    const searchKind = brContent.querySelector("#browse-search-kind");
    const searchForm = brContent.querySelector("#browse-search-form");

    // 1. Submit "alpha", then type "beta" while "alpha" is still in flight
    searchInput.value = "alpha";
    const pAlpha = searchForm.dispatch("submit");
    searchInput.value = "beta";
    await searchInput.dispatch("input");

    alphaResolve([
      {
        id: "note-one",
        kind: "memo",
        title: "Hit for alpha",
        slug: "field-note-one",
        roomId: "study",
        snippet: "Alpha",
        isContent: true,
      },
    ]);
    await pAlpha;

    assert.equal(brContent.querySelector("#browse-search-heading"), null);
    assert.equal(brContent.querySelector(".browse-search-results"), null);
    assert.equal(brContent.textContent.includes("Hit for alpha"), false);

    // 2. Submit "alpha" again, then change kind while "alpha" is still in flight
    searchInput.value = "alpha";
    await searchInput.dispatch("input");
    const pAlphaKind = searchForm.dispatch("submit");
    searchKind.value = "memo";
    await searchKind.dispatch("change");

    alphaKindResolve([
      {
        id: "note-one",
        kind: "memo",
        title: "Hit for alpha kind",
        slug: "field-note-one",
        roomId: "study",
        snippet: "Alpha kind",
        isContent: true,
      },
    ]);
    await pAlphaKind;

    assert.equal(brContent.querySelector("#browse-search-heading"), null);
    assert.equal(brContent.querySelector(".browse-search-results"), null);
    assert.equal(brContent.textContent.includes("Hit for alpha kind"), false);
  } finally {
    h.cleanup();
  }
});

test("GAP-12: resetSearchState invalidates in-flight search hits and errors across world switches", async () => {
  const h = makeHarness();
  try {
    const WORLD_B_LSL = `#lang lsl

Title is "Archive Atlas".
Default mode is "adventure".
Default scope is "room".

An Entry is a kind of content.
An Entry has a text called title and a unique slug called slug and a markdown called body.

Lobby is a room at "/lobby".
The description of Lobby is "Main lobby.".
The backdrop of Lobby is "site.svg".

Catalog Entry is an Entry in Lobby with title "Lobby Guide" and slug "lobby-guide" and body "Welcome.".
The description of Catalog Entry is "Lobby guide.".

The player starts in Lobby.
`;

    let activeWorldId = "world-a";
    let stateA = initCustomWorld(CUSTOM_WORLD_LSL, "world-a");
    let stateB = initCustomWorld(WORLD_B_LSL, "world-b");
    let activeState = stateA;
    let resolveAlpha;
    let rejectAlpha;
    let callCount = 0;
    const announcements = [];

    const doc = h.doc;
    const advView = doc.createElement("div");
    const brView = doc.createElement("div");
    const brContent = doc.createElement("div");
    brContent.id = "browse-content";
    const brSidebar = doc.createElement("aside");
    const wizView = doc.createElement("div");
    brView.append(brContent, brSidebar);

    const ctrl = createModesController({
      adventureView: advView,
      browseView: brView,
      browseContentEl: brContent,
      browseSidebarEl: brSidebar,
      wizardView: wizView,
      app: {
        getWorldId: () => activeWorldId,
        getWorlds: () => [
          { id: "world-a", title: "Field Notebook" },
          { id: "world-b", title: "Archive Atlas" },
        ],
        getScene: () => getScene(activeState),
        getBlueprint: () => getBlueprint(activeState),
        getSitemap: () => getSitemap(activeState),
        markdownExcerpt,
        markdownToc,
        getTransport: () => ({
          mode: "local",
          search: async () => {
            callCount += 1;
            if (callCount === 1) {
              return new Promise((resolve) => {
                resolveAlpha = resolve;
              });
            }
            return new Promise((_resolve, reject) => {
              rejectAlpha = reject;
            });
          },
        }),
        runAction: async (verb, direct, indirect, payload) =>
          runAction(activeState, verb, direct ?? false, indirect ?? false, payload || {}),
      },
      initialMode: "browse",
      onAnnounce: (msg) => announcements.push(msg),
    });

    // 1. Submit "alpha" in world-a, switch to world-b, then resolve prior-world hit
    await ctrl.setMode("browse", { silent: true });
    let searchInput = brContent.querySelector("#browse-search-input");
    let searchForm = brContent.querySelector("#browse-search-form");
    searchInput.value = "alpha";
    const pResolve = searchForm.dispatch("submit");

    activeWorldId = "world-b";
    activeState = stateB;
    ctrl.resetSearchState(getScene(activeState), getBlueprint(activeState));
    await ctrl.setMode("adventure", { silent: true, instant: true });

    const announcementsBeforeResolve = announcements.length;
    resolveAlpha([
      {
        id: "note-one",
        kind: "memo",
        title: "LEAKED FROM WORLD ALPHA",
        slug: "note-one",
        roomId: "study",
        snippet: "Old world leak",
        isContent: true,
      },
    ]);
    await pResolve;

    await ctrl.setMode("browse", { silent: true, instant: true });
    assert.equal(brContent.querySelector("#browse-search-heading"), null);
    assert.equal(brContent.querySelector(".browse-search-results"), null);
    assert.equal(brContent.textContent.includes("LEAKED FROM WORLD ALPHA"), false);
    assert.equal(announcements.length, announcementsBeforeResolve);

    // 2. Submit "alpha" in world-b, switch back to world-a, then reject prior-world search
    searchInput = brContent.querySelector("#browse-search-input");
    searchForm = brContent.querySelector("#browse-search-form");
    searchInput.value = "alpha";
    const pReject = searchForm.dispatch("submit");

    activeWorldId = "world-a";
    activeState = stateA;
    ctrl.resetSearchState(getScene(activeState), getBlueprint(activeState));
    await ctrl.setMode("adventure", { silent: true, instant: true });

    const announcementsBeforeReject = announcements.length;
    rejectAlpha(new Error("LEAKED WORLD B ERROR"));
    await pReject;

    await ctrl.setMode("browse", { silent: true, instant: true });
    assert.equal(brContent.querySelector("#browse-search-heading"), null);
    assert.equal(brContent.querySelector(".browse-search-results"), null);
    assert.equal(brContent.textContent.includes("LEAKED WORLD B ERROR"), false);
    assert.equal(announcements.length, announcementsBeforeReject);
  } finally {
    h.cleanup();
  }
});

test("GAP-12: browse inline edit form calls form.checkValidity() before invoking runAction", async () => {
  const h = makeHarness();
  try {
    let state = initCustomWorld(CUSTOM_WORLD_LSL, "custom");
    state = runAction(state, "use", "brass-key", false, {}).state;
    const actionCalls = [];
    const doc = h.doc;
    const advView = doc.createElement("div");
    const brView = doc.createElement("div");
    const brContent = doc.createElement("div");
    brContent.id = "browse-content";
    const brSidebar = doc.createElement("aside");
    const wizView = doc.createElement("div");
    brView.append(brContent, brSidebar);

    const ctrl = createModesController({
      adventureView: advView,
      browseView: brView,
      browseContentEl: brContent,
      browseSidebarEl: brSidebar,
      wizardView: wizView,
      app: {
        getWorldId: () => "custom",
        getScene: () => getScene(state),
        getBlueprint: () => getBlueprint(state),
        getSitemap: () => getSitemap(state),
        markdownExcerpt,
        markdownToc,
        runAction: async (...args) => {
          actionCalls.push(args);
          return { ok: true, status: 200, messages: ["Saved."], scene: getScene(state) };
        },
      },
      initialMode: "browse",
    });

    await ctrl.setMode("browse", { silent: true });
    const readTrigger = brContent
      .querySelectorAll("[data-read-thing-id]")
      .find((el) => el.dataset.readThingId === "note-one");
    assert.ok(readTrigger, "Expected clickable article trigger");
    await readTrigger.dispatch("click");

    const editBtn = brContent.querySelector("#article-inline-edit-btn");
    assert.ok(editBtn, "Expected #article-inline-edit-btn in article reader");
    await editBtn.dispatch("click");

    const inlineForm = brContent.querySelector("#article-inline-edit-form");
    assert.ok(inlineForm, "Expected #article-inline-edit-form in browse view");
    let reported = false;
    inlineForm.checkValidity = () => false;
    inlineForm.reportValidity = () => {
      reported = true;
    };
    await inlineForm.dispatch("submit");
    assert.equal(reported, true);
    assert.equal(actionCalls.length, 0);
  } finally {
    h.cleanup();
  }
});

test("GAP-15: browse view and browse search hide locked-room records without published:true while guest (rss-reader Saved Vault)", async () => {
  const h = makeHarness();
  try {
    let state = initWorld("rss-reader");
    const doc = h.doc;
    const advView = doc.createElement("div");
    const brView = doc.createElement("div");
    const brContent = doc.createElement("div");
    brContent.id = "browse-content";
    const brSidebar = doc.createElement("aside");
    const wizView = doc.createElement("div");
    brView.append(brContent, brSidebar);

    const ctrl = createModesController({
      adventureView: advView,
      browseView: brView,
      browseContentEl: brContent,
      browseSidebarEl: brSidebar,
      wizardView: wizView,
      app: {
        getWorldId: () => "rss-reader",
        getScene: () => getScene(state),
        getBlueprint: () => getBlueprint(state),
        getSitemap: () => getSitemap(state),
        isThingReadable: (id) => isThingReadable(state, id),
        markdownExcerpt,
        markdownToc,
        getTransport: () => ({
          mode: "local",
          search: async (q, k) => searchWorld(state, q, k || null),
        }),
        runAction: async (verb, direct, indirect, payload) => {
          const res = runAction(state, verb, direct ?? false, indirect ?? false, payload || {});
          if (res?.state) state = res.state;
          return res;
        },
      },
      initialMode: "browse",
    });

    await ctrl.setMode("browse", { silent: true });
    const guestCardTitles = brContent.querySelectorAll(".record-card-title").map((el) => el.textContent);
    assert.equal(
      guestCardTitles.includes("Feed Architecture Notes"),
      false,
      "Guest browse directory must hide locked Saved Vault item Feed Architecture Notes",
    );

    const searchInput = brContent.querySelector("#browse-search-input");
    const searchForm = brContent.querySelector("#browse-search-form");
    searchInput.value = "Saved Clipping";
    await searchForm.dispatch("submit");
    const guestSearchTitles = brContent.querySelectorAll(".record-card-title").map((el) => el.textContent);
    assert.equal(
      guestSearchTitles.includes("Feed Architecture Notes"),
      false,
      "Guest browse search must hide locked Saved Vault item Feed Architecture Notes",
    );

    // Authenticate with Reader Pass -> Feed Architecture Notes becomes visible
    state = runAction(state, "use", "reader-pass", false, {}).state;
    await brContent.querySelector("#browse-search-clear-btn").dispatch("click");
    ctrl.renderActiveMode();
    const authedCardTitles = brContent.querySelectorAll(".record-card-title").map((el) => el.textContent);
    assert.equal(
      authedCardTitles.includes("Feed Architecture Notes"),
      true,
      "Authenticated browse directory must show Feed Architecture Notes",
    );
  } finally {
    h.cleanup();
  }
});
