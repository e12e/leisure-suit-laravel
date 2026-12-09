import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  sanitizeForSpeech,
  chunkTextBySentence,
  rankVoices,
  classifyMicError,
  isLikelyInAppBrowser,
  initSpeechControls,
} from "../../adapters/browser/web/speech.js";
import { parseWorldTeleportHref } from "../../adapters/browser/web/modes/markdown.js";
import {
  defaultTargetRoomForKind,
  filterSelectableKinds,
  formatDiff,
  humanizePropName,
} from "../../adapters/browser/web/modes/helpers.js";
import {
  resolveEntitySpriteKey,
  resolveEntitySpriteMeta,
} from "../../adapters/browser/web/stage/assets.js";
import { createLslCodeEditor } from "../../adapters/browser/web/modes/lsl-editor.js";
import {
  fallbackTokenizeLsl,
  readRoomRouteFromLocation,
} from "../../adapters/browser/web/transport.js";
import { renderMapGraph } from "../../adapters/browser/web/map.js";
import { renderBrowseView } from "../../adapters/browser/web/modes/browse.js";
import { renderWizardView } from "../../adapters/browser/web/modes/wizard.js";
import { createSearchModalController } from "../../adapters/browser/web/search-modal.js";
import { createComposeModalController } from "../../adapters/browser/web/compose-modal.js";
import { createReaderModalController } from "../../adapters/browser/web/reader-modal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function makeMiniDom() {
  class MiniEl {
    constructor(tagName, doc) {
      this.tagName = String(tagName || "div").toUpperCase();
      this.ownerDocument = doc;
      this.id = "";
      this.className = "";
      this.children = [];
      this.parentElement = null;
      this.attributes = new Map();
      this.dataset = {};
      this.style = {
        props: new Map(),
        setProperty(k, v) {
          this.props.set(String(k), String(v));
        },
        getPropertyValue(k) {
          return this.props.get(String(k)) || "";
        },
      };
      this.listeners = new Map();
      this.value = "";
      this._text = "";
      this.disabled = false;
      this.hidden = false;
      this.open = false;
      this.readOnly = false;
      this.checked = false;
      this.returnValue = "";
      this.selectionStart = 0;
      this.selectionEnd = 0;
      this.scrollTop = 0;
      this.scrollLeft = 0;
      this.options = [];
      this.selectedIndex = 0;
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? "");
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === "id") this.id = String(v);
    }
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === "object") {
          n.parentElement = this;
          this.children.push(n);
          if (this.tagName === "SELECT" && n.tagName === "OPTION") {
            this.options.push(n);
          }
        }
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this._text = "";
      if (this.tagName === "SELECT") this.options = [];
      this.append(...nodes);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    async dispatch(type, ev = {}) {
      for (const fn of this.listeners.get(type) || []) {
        await fn({ preventDefault() {}, target: this, ...ev });
      }
    }
    focus() {}
    showModal() {
      this.open = true;
    }
    close(val = "") {
      this.open = false;
      this.returnValue = val;
    }
    setSelectionRange(a, b) {
      this.selectionStart = a;
      this.selectionEnd = b;
    }
    querySelectorAll(sel) {
      const out = [];
      const visit = (node) => {
        for (const ch of node.children || []) {
          const matches =
            (sel.startsWith("#") && ch.id === sel.slice(1)) ||
            (sel.startsWith(".") && ch.className.split(/\s+/).includes(sel.slice(1))) ||
            ch.tagName === sel.toUpperCase();
          if (matches) out.push(ch);
          visit(ch);
        }
      };
      visit(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }
  const doc = {
    createElement: (tag) => new MiniEl(tag, doc),
    createElementNS: (_ns, tag) => new MiniEl(tag, doc),
  };
  return doc;
}

test("F14: theme-init.js handles invalid localStorage, SecurityError, and storage sync", () => {
  const code = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/theme-init.js"),
    "utf8",
  );
  const metaColorScheme = {
    attrs: { name: "color-scheme", content: "light dark" },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
  };
  const metaThemeColor = {
    attrs: { name: "theme-color", content: "#0d111a" },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
  };
  const root = { dataset: {} };
  const listeners = new Map();
  const win = {
    document: {
      documentElement: root,
      querySelector(sel) {
        if (sel.includes("color-scheme")) return metaColorScheme;
        if (sel.includes("theme-color")) return metaThemeColor;
        return null;
      },
    },
    localStorage: {
      getItem() {
        return "corrupted-value";
      },
      setItem() {},
    },
    matchMedia() {
      return { matches: false };
    },
    addEventListener(ev, fn) {
      listeners.set(ev, fn);
    },
  };
  win.window = win;
  vm.runInNewContext(code, win);
  assert.equal(root.dataset.theme, "auto");
  assert.equal(metaColorScheme.attrs.content, "light dark");

  // Throw SecurityError on localStorage access -> must still apply DOM theme without crashing
  const throwingWin = {
    document: win.document,
    get localStorage() {
      throw new Error("SecurityError");
    },
    matchMedia() {
      return { matches: true };
    },
    addEventListener() {},
  };
  throwingWin.window = throwingWin;
  vm.runInNewContext(code, throwingWin);
  assert.equal(root.dataset.theme, "auto");
  assert.equal(metaThemeColor.attrs.content, "#0d111a");
});

test("F15: speech sanitizer strips markdown/HTTP/JSON artifacts, chunks <= 240 chars, and ranks voices", () => {
  const dirty =
    "# Welcome\n**Bold** `code` [[post-1|First Post]] HTTP 200 GET /bar {\"ok\": true}";
  const clean = sanitizeForSpeech(dirty);
  assert.equal(clean.includes("#"), false);
  assert.equal(clean.includes("**"), false);
  assert.equal(clean.includes("`"), false);
  assert.equal(clean.includes("[["), false);
  assert.ok(clean.includes("First Post"));
  assert.equal(/\bHTTP\s+200\b/.test(clean), false);

  const longProse = Array.from({ length: 12 }, (_, idx) => `Sentence number ${idx + 1} has enough words to span boundaries cleanly.`).join(" ");
  const chunks = chunkTextBySentence(longProse, 240);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every((c) => c.length <= 240));

  const ranked = rankVoices([
    { name: "Albert", lang: "en-US", localService: true },
    { name: "Marie (French)", lang: "fr-FR", localService: true },
    { name: "Daniel", lang: "en-GB", localService: true },
    { name: "Ava (Natural)", lang: "en-US", localService: false },
  ]);
  assert.equal(ranked[0].name, "Ava (Natural)");
  assert.equal(ranked[ranked.length - 1].name, "Marie (French)");
});

test("F15: initSpeechControls wires #voice-select, voiceschanged, and degrades gracefully without synth", () => {
  const doc = makeMiniDom();
  const slot = doc.createElement("div");
  const ctrlNoSynth = initSpeechControls(
    { announce() {} },
    { doc, windowObj: { document: doc }, slotEl: slot, synth: null, RecognitionCtor: null },
  );
  assert.ok(ctrlNoSynth);
  const voiceSelect = slot.children.flatMap((c) => [c, ...(c.children || [])]).find((el) => el.id === "voice-select");
  assert.ok(voiceSelect, "Expected #voice-select in speech controls");
  assert.equal(voiceSelect.disabled, true);
});

test("F16 & F17: helpers, markdown lsl://world links, memo sprite, and lsl-editor 15 tokens + Format", () => {
  const tp = parseWorldTeleportHref("lsl://world/blog-wiki/drafts");
  assert.deepEqual(tp, { worldId: "blog-wiki", roomRoute: "/drafts" });
  assert.equal(parseWorldTeleportHref("javascript:alert(1)"), null);

  assert.equal(humanizePropName("body_markdown"), "Body Markdown");
  const filteredKinds = filterSelectableKinds(
    { kinds: { thing: {}, person: {}, scenery: {}, content: {}, map: {}, post: {}, unused: {} } },
    { createKinds: [{ kind: "post" }] },
    [{ kind: "post" }],
  );
  assert.deepEqual(filteredKinds, ["post"]);

  const targetRoom = defaultTargetRoomForKind(
    "contact",
    { room: { id: "lobby" }, allThings: [] },
    { createKinds: [], routes: [{ id: "lobby", name: "Lobby", route: "/" }, { id: "contacts", name: "Contacts", route: "/contacts" }] },
  );
  assert.equal(targetRoom, "contacts");

  const manifest = {
    sprites: {
      larry: { src: "./assets/larry-sheet.png", frameWidth: 64, frameHeight: 96 },
      memo: { src: "./assets/memo-sprite.svg", frameWidth: 64, frameHeight: 64 },
    },
  };
  assert.equal(resolveEntitySpriteKey({ id: "desk" }), null);
  assert.equal(resolveEntitySpriteMeta(manifest, { id: "desk" }), null);
  assert.equal(
    resolveEntitySpriteMeta(manifest, { id: "arrest-memo", props: { sprite: "memo" } })?.src,
    "./assets/memo-sprite.svg",
  );

  const doc = makeMiniDom();
  let formatted = 0;
  const editor = createLslCodeEditor({
    doc,
    initialValue: "Title is \"Test\".",
    tokenize: () => [
      { type: "control", text: "Before" },
      { type: "verb", text: "say" },
      { type: "subject", text: "player" },
      { type: "slot", text: "title" },
    ],
    onFormat: () => {
      formatted += 1;
    },
  });
  const htmlClasses = [];
  const collect = (node) => {
    if (node.className) htmlClasses.push(node.className);
    for (const ch of node.children || []) collect(ch);
  };
  collect(editor.el);
  assert.ok(htmlClasses.includes("lsl-tok-control"));
  assert.ok(htmlClasses.includes("lsl-tok-verb"));
  assert.ok(htmlClasses.includes("lsl-tok-subject"));
  assert.ok(htmlClasses.includes("lsl-tok-slot"));
  editor.textarea.dispatch("keydown", { key: "F", shiftKey: true, ctrlKey: true });
  assert.equal(formatted, 1);

  const swSrc = fs.readFileSync(path.join(repoRoot, "adapters/browser/web/sw.js"), "utf8");
  assert.ok(swSrc.includes("./theme-init.js"));
  assert.ok(swSrc.includes("./assets/memo-sprite.svg"));
});

test("Iter2 Fix 1 & 4 & 7: CSS light-mode contrast, fallbacks, url/date inputs, and mobile latest-response clamp", () => {
  const stageCss = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/styles/stage.css"),
    "utf8",
  );
  const modesCss = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/styles/modes.css"),
    "utf8",
  );
  const tokensCss = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/styles/tokens.css"),
    "utf8",
  );

  // .hotspot-tag and .exit-hotspot .hotspot-tag must keep light ink on dark backdrop
  assert.match(stageCss, /\.hotspot-tag\s*\{[^}]*color:\s*#f4efe4;/);
  assert.match(stageCss, /\.exit-hotspot\s+\.hotspot-tag\s*\{[^}]*color:\s*#7dd3fc;/);
  assert.equal(/\.hotspot-tag\s*\{[^}]*var\(--text-primary\)/.test(stageCss), false);
  assert.match(modesCss, /@media\s*\(max-width:\s*767px\)[\s\S]*?\.hotspot-tag\s*\{[^}]*color:\s*#f4efe4;/);

  // .latest-response capped on < 768px
  assert.match(stageCss, /@media\s*\(max-width:\s*767px\)[\s\S]*?\.latest-response\s*\{[^}]*max-block-size:/);
  assert.match(stageCss, /@media\s*\(max-width:\s*767px\)[\s\S]*?\.latest-response\s*\{[^}]*overflow-y:\s*auto;/);

  // .markdown-prose pre, .wikilink-missing, and no undefined --border / --bg-raised
  assert.match(modesCss, /\.markdown-prose\s+pre\s*\{[^}]*background:\s*var\(--bg-inset\);/);
  assert.match(modesCss, /\.wikilink-missing\s*\{[^}]*color:\s*var\(--accent-coral\);/);
  assert.equal(/var\(--border\)/.test(modesCss), false);
  assert.equal(/var\(--bg-raised\)/.test(modesCss), false);

  // @supports not (color: light-dark(red, blue)) fallback + @media (prefers-color-scheme: dark) + url/date inputs
  assert.match(tokensCss, /@supports\s+not\s*\(\s*color:\s*light-dark\(/);
  assert.match(tokensCss, /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)/);
  assert.match(tokensCss, /:root\[data-theme="dark"\]/);
  assert.match(tokensCss, /input\[type="url"\]/);
  assert.match(tokensCss, /input\[type="date"\]/);
});

test("Iter2 Fix 4: theme-init.js updates meta[name=theme-color] when OS preference changes in auto mode", () => {
  const code = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/theme-init.js"),
    "utf8",
  );
  const metaColorScheme = {
    attrs: { name: "color-scheme", content: "light dark" },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
  };
  const metaThemeColor = {
    attrs: { name: "theme-color", content: "#0d111a" },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
  };
  const root = { dataset: {} };
  let isDark = false;
  let mqlChangeFn = null;
  const win = {
    document: {
      documentElement: root,
      querySelector(sel) {
        if (sel.includes("color-scheme")) return metaColorScheme;
        if (sel.includes("theme-color")) return metaThemeColor;
        return null;
      },
    },
    localStorage: {
      getItem() {
        return "auto";
      },
      setItem() {},
    },
    matchMedia() {
      return {
        get matches() {
          return isDark;
        },
        addEventListener(ev, fn) {
          if (ev === "change") mqlChangeFn = fn;
        },
      };
    },
    addEventListener() {},
  };
  win.window = win;
  vm.runInNewContext(code, win);
  assert.equal(metaThemeColor.attrs.content, "#f4f1ea");
  assert.equal(typeof mqlChangeFn, "function");

  isDark = true;
  mqlChangeFn();
  assert.equal(metaThemeColor.attrs.content, "#0d111a");

  // Explicit light theme must not flip when OS toggles
  root.dataset.theme = "light";
  win.__lslTheme.applyTheme("light");
  assert.equal(metaThemeColor.attrs.content, "#f4f1ea");
  mqlChangeFn();
  assert.equal(metaThemeColor.attrs.content, "#f4f1ea");
});

test("Iter2 Fix 2 & 3: formatDiff flag payload and readRoomRouteFromLocation / initApp ?room= boot", () => {
  assert.equal(formatDiff({ type: "flag", key: "cash", value: 400 }), "~ cash = 400");
  assert.equal(formatDiff({ type: "flag", key: "food", value: 0 }), "~ food = 0");
  assert.equal(formatDiff({ type: "flag", key: "authenticated", value: false }), "~ authenticated = false");
  assert.equal(formatDiff({ type: "flag", flag: "legacy", value: true }), "~ legacy = true");

  const prevWindow = globalThis.window;
  try {
    globalThis.window = {
      location: { search: "?world=alpha-world&room=%2Fparis", hash: "" },
    };
    assert.equal(readRoomRouteFromLocation(), "/paris");

    globalThis.window = {
      location: { search: "?world=alpha-world&room=/paris", hash: "#world=alpha-world&room=/oslo" },
    };
    assert.equal(readRoomRouteFromLocation(), "/oslo");

    globalThis.window = {
      location: { search: "", hash: "#wiki/some-post" },
    };
    assert.equal(readRoomRouteFromLocation(), null);
  } finally {
    globalThis.window = prevWindow;
  }

  const appSrc = fs.readFileSync(path.join(repoRoot, "adapters/browser/web/app.js"), "utf8");
  assert.match(appSrc, /readRoomRouteFromLocation/);
});

test("Iter2 Fix 5: browse pill click clears active search, search-modal hides guest drafts, compose-modal renders immediate unlock", async () => {
  const doc = makeMiniDom();
  const browseContentEl = doc.createElement("div");
  const browseSidebarEl = doc.createElement("aside");
  const scene = {
    worldId: "test-world",
    title: "Test World",
    flags: { authenticated: false },
    room: { id: "lobby", name: "Lobby", route: "/" },
    things: [{ id: "key", kind: "thing", name: "Key", roomId: "lobby", isContent: false }],
    inventory: [],
    allThings: [
      { id: "key", kind: "thing", name: "Key", roomId: "lobby", isContent: false },
      {
        id: "pub-1",
        kind: "post",
        name: "Public Post",
        roomId: "lobby",
        isContent: true,
        properties: { title: "Public Post", slug: "pub-1", body: "Hello", published: true },
      },
      {
        id: "draft-1",
        kind: "post",
        name: "Secret Draft",
        roomId: "drafts",
        isContent: true,
        properties: { title: "Secret Draft", slug: "draft-1", body: "Hidden", published: false },
      },
    ],
  };
  const blueprint = {
    worldId: "test-world",
    title: "Test World",
    createKinds: [{ kind: "post", label: "Post", primaryVerb: "create", properties: [{ name: "title", type: "text" }] }],
    rules: [{ verb: "use", targetSpec: "key", effect: ["seq", ["set-flag", "authenticated", true]] }],
  };
  const sitemap = {
    rooms: [
      { id: "lobby", name: "Lobby", route: "/" },
      { id: "posts", name: "Posts", route: "/posts" },
    ],
  };
  const browseState = {
    scope: "all",
    roomFilter: "",
    filterQuery: "xyz",
    selectedThingId: "",
    inlineEdit: false,
    inlineDraftValues: {},
    articleStack: [],
  };
  const searchState = {
    query: "xyz",
    kind: "",
    submittedQuery: "xyz",
    submittedKind: "",
    pendingQuery: "",
    pendingKind: "",
    requestSeq: 1,
    active: true,
    hits: [{ id: "pub-1", kind: "post", title: "Public Post", roomId: "lobby" }],
    error: "",
    unlockHint: null,
  };
  renderBrowseView({
    browseView: doc.createElement("div"),
    browseContentEl,
    browseSidebarEl,
    app: {
      getScene: () => scene,
      getBlueprint: () => blueprint,
      getSitemap: () => sitemap,
      getWorlds: () => [{ id: "test-world", title: "Test World" }],
      getWorldId: () => "test-world",
      getTransport: () => ({ mode: "local", search: async () => [] }),
    },
    browseState,
    searchState,
    setMode: () => {},
    announce: () => {},
  });
  assert.ok(browseContentEl.querySelector(".browse-search-results"), "Expected active search results initially");
  const roomPill = browseContentEl
    .querySelectorAll("button")
    .find((b) => b.dataset.pillType === "scope" && b.dataset.scope === "room");
  await roomPill.dispatch("click");
  assert.equal(searchState.active, false);
  assert.equal(searchState.query, "");
  assert.deepEqual(searchState.hits, []);
  assert.ok(browseContentEl.querySelector(".browse-records"), "Expected directory records after clicking room pill");

  // Search modal guest draft filtering
  const sDialog = doc.createElement("dialog");
  const sTitle = doc.createElement("h2");
  const sBody = doc.createElement("div");
  const searchCtrl = createSearchModalController({
    dialogEl: sDialog,
    titleEl: sTitle,
    bodyEl: sBody,
    app: { getScene: () => scene, getBlueprint: () => blueprint, getSitemap: () => sitemap },
  });
  await searchCtrl.open();
  assert.equal(sBody.textContent.includes("Secret Draft"), false);
  assert.equal(sBody.textContent.includes("Public Post"), true);

  // Compose modal pre-submit Unlock + sitemap 4th arg
  const cDialog = doc.createElement("dialog");
  const cTitle = doc.createElement("h2");
  const cBody = doc.createElement("div");
  const composeCtrl = createComposeModalController({
    dialogEl: cDialog,
    titleEl: cTitle,
    bodyEl: cBody,
    app: { getScene: () => scene, getBlueprint: () => blueprint, getSitemap: () => sitemap },
  });
  composeCtrl.open();
  const unlockBtnsInitial = cBody.querySelectorAll("#compose-unlock-btn");
  assert.equal(unlockBtnsInitial.length, 1, "Expected 1 immediate #compose-unlock-btn for guest");
  assert.equal(cBody.querySelector("#compose-room-select")?.value, "posts");
});

test("GAP-04: browse.js blocks direct #wiki=<draft-slug> access when unauthenticated and allows it when authenticated", () => {
  const prevWindow = globalThis.window;
  try {
    globalThis.window = {
      location: { search: "", hash: "#world=test-world&mode=browse&wiki=draft-1" },
    };
    const doc = makeMiniDom();
    const browseContentEl = doc.createElement("div");
    const browseSidebarEl = doc.createElement("aside");
    const scene = {
      worldId: "test-world",
      title: "Test World",
      flags: { authenticated: false },
      room: { id: "lobby", name: "Lobby", route: "/" },
      things: [{ id: "pub-1", kind: "post", name: "Public Post", roomId: "lobby", isContent: true, properties: { title: "Public Post", slug: "pub-1", body: "Hello", published: true } }],
      inventory: [],
      allThings: [
        { id: "pub-1", kind: "post", name: "Public Post", roomId: "lobby", isContent: true, properties: { title: "Public Post", slug: "pub-1", body: "Hello", published: true } },
        { id: "draft-1", kind: "post", name: "Secret Draft", roomId: "drafts", isContent: true, properties: { title: "Secret Draft", slug: "draft-1", body: "Top Secret Body", published: false } },
      ],
    };
    const blueprint = {
      worldId: "test-world",
      title: "Test World",
      createKinds: [{ kind: "post", label: "Post", primaryVerb: "create", properties: [{ name: "title", type: "text" }] }],
    };
    const sitemap = { rooms: [{ id: "lobby", name: "Lobby", route: "/" }] };

    // Unauthenticated direct #wiki=draft-1 must NOT open Secret Draft
    const guestState = {
      scope: "all",
      roomFilter: "",
      filterQuery: "",
      selectedThingId: "",
      inlineEdit: false,
      inlineDraftValues: {},
      articleStack: [],
      initialWikiSeeded: false,
    };
    renderBrowseView({
      browseView: doc.createElement("div"),
      browseContentEl,
      browseSidebarEl,
      app: {
        getScene: () => scene,
        getBlueprint: () => blueprint,
        getSitemap: () => sitemap,
        getWorlds: () => [{ id: "test-world", title: "Test World" }],
        getWorldId: () => "test-world",
        getTransport: () => ({ mode: "local", search: async () => [] }),
      },
      browseState: guestState,
      searchState: { active: false, hits: [] },
      setMode: () => {},
      announce: () => {},
    });
    assert.equal(guestState.selectedThingId, "", "Guest #wiki=draft-1 must not select unpublished draft");
    assert.equal(browseContentEl.textContent.includes("Top Secret Body"), false);

    // Authenticated direct #wiki=draft-1 DOES open Secret Draft
    const authedScene = { ...scene, flags: { authenticated: true } };
    const authedState = {
      scope: "all",
      roomFilter: "",
      filterQuery: "",
      selectedThingId: "",
      inlineEdit: false,
      inlineDraftValues: {},
      articleStack: [],
      initialWikiSeeded: false,
    };
    renderBrowseView({
      browseView: doc.createElement("div"),
      browseContentEl,
      browseSidebarEl,
      app: {
        getScene: () => authedScene,
        getBlueprint: () => blueprint,
        getSitemap: () => sitemap,
        getWorlds: () => [{ id: "test-world", title: "Test World" }],
        getWorldId: () => "test-world",
        getTransport: () => ({ mode: "local", search: async () => [] }),
      },
      browseState: authedState,
      searchState: { active: false, hits: [] },
      setMode: () => {},
      announce: () => {},
    });
    assert.equal(authedState.selectedThingId, "draft-1");
    assert.equal(browseContentEl.textContent.includes("Top Secret Body"), true);
  } finally {
    globalThis.window = prevWindow;
  }
});

test("Iter2 Fix 6 & 7: map.js same-row spread, fallbackTokenizeLsl 15 types, wizard cleared draft, speech balanced URL parens, reader pluralization", () => {
  const doc = makeMiniDom();
  const mapContainer = doc.createElement("div");
  const { rooms } = renderMapGraph(
    mapContainer,
    {
      rooms: [
        { id: "r1", name: "One", route: "/1", x: 22, y: 50 },
        { id: "r2", name: "Two", route: "/2", x: 35, y: 50 },
        { id: "r3", name: "Three", route: "/3", x: 48, y: 50 },
        { id: "r4", name: "Four", route: "/4", x: 75, y: 50 },
      ],
      edges: [],
    },
    { doc, variant: "modal" },
  );
  const xs = rooms.map((r) => r.x);
  for (let i = 1; i < xs.length; i += 1) {
    assert.ok(xs[i] - xs[i - 1] >= 18, `Expected gap >= 18 between ${xs[i - 1]} and ${xs[i]}`);
  }

  const allowed15 = new Set([
    "directive", "comment", "control", "verb", "subject", "type", "slot",
    "direction", "string", "number", "boolean", "punctuation", "identifier",
    "error", "whitespace",
  ]);
  const sampleSrc = `#lang lsl\n# comment\nTitle is "Hello [player name] and [[wiki-link|Link]]".\nInstead of using [something]: say "ok" and set cash to 42.\n`;
  const toks = fallbackTokenizeLsl(sampleSrc);
  assert.equal(toks.map((t) => t.text).join(""), sampleSrc);
  assert.equal(toks.some((t) => t.type === "keyword"), false, "Must not emit deprecated keyword tokens");
  assert.ok(toks.every((t) => allowed15.has(t.type)));
  assert.ok(toks.some((t) => t.type === "slot" && t.text === "[player name]"));
  assert.ok(toks.some((t) => t.type === "slot" && t.text === "[something]"));

  // Wizard preserves intentionally cleared specDraft === ""
  const wizardView = doc.createElement("div");
  const wizardState = {
    createKind: "post",
    editThingId: "",
    statusText: "",
    statusOk: true,
    statusCode: 200,
    specWorldKey: 'test-world:Test World:1',
    specDraft: "",
    compileErrors: [],
    compileStatusText: "",
    compileStatusOk: true,
    studioTab: "routes",
  };
  renderWizardView({
    wizardView,
    app: {
      getScene: () => ({
        worldId: "test-world",
        title: "Test World",
        room: { id: "lobby", name: "Lobby", route: "/" },
        flags: { authenticated: true },
        allThings: [],
        kinds: {},
      }),
      getBlueprint: () => ({
        worldId: "test-world",
        title: "Test World",
        routes: [{ id: "lobby", name: "Lobby", route: "/" }],
        models: [],
        rules: [],
        lslSource: 'Title is "Test World".',
      }),
      getSitemap: () => ({ rooms: [{ id: "lobby", name: "Lobby", route: "/" }] }),
      getWorlds: () => [{ id: "test-world", title: "Test World" }],
      getWorldId: () => "test-world",
      getTransport: () => ({ mode: "local" }),
    },
    wizardState,
    setMode: () => {},
    announce: () => {},
  });
  assert.equal(wizardView.querySelector("#lsl-spec-editor")?.value, "");

  // Speech sanitizer balanced parens in URL (speech.js + pub-audio.js)
  const wikiMd = "Read [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) and ![Pic](https://ex.com/a_(1).png).";
  assert.equal(sanitizeForSpeech(wikiMd), "Read Foo and Pic.");
  const pubAudioSrc = fs.readFileSync(path.join(repoRoot, "adapters/browser/web/pub-audio.js"), "utf8");
  assert.match(pubAudioSrc, /\\\(\[\^\(\)\\n\]\*\\\)/);

  // Reader Archive Shelf pluralization
  const rDialog = doc.createElement("dialog");
  const rTitle = doc.createElement("h2");
  const rBody = doc.createElement("div");
  const readerCtrl = createReaderModalController({
    dialogEl: rDialog,
    titleEl: rTitle,
    bodyEl: rBody,
  });
  readerCtrl.openArchiveShelf([{ id: "one", name: "One" }], {});
  assert.equal(rTitle.textContent, "Archive Shelf (1 record)");
  readerCtrl.openArchiveShelf([{ id: "one", name: "One" }, { id: "two", name: "Two" }], {});
  assert.equal(rTitle.textContent, "Archive Shelf (2 records)");
});

test("Iter3 Fix 1 & 2: modes.css/stage.css/tokens.css @supports not (color: light-dark()) fallbacks and map.js 6+ same-row node spacing", () => {
  const modesCss = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/styles/modes.css"),
    "utf8",
  );
  const stageCss = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/styles/stage.css"),
    "utf8",
  );
  const tokensCss = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/styles/tokens.css"),
    "utf8",
  );

  // 1. Verify modes.css @supports not (color: light-dark(red, blue)) fallback block
  const modesSupportsHeader = "@supports not (color: light-dark(red, blue)) {";
  const modesFallbackStart = modesCss.indexOf(modesSupportsHeader);
  assert.ok(modesFallbackStart !== -1, "Expected @supports not (color: light-dark(red, blue)) in modes.css");
  const modesFallbackSlice = modesCss.slice(
    modesFallbackStart + modesSupportsHeader.length,
    modesCss.indexOf(".studio-preview-body"),
  );
  assert.equal(modesFallbackSlice.includes("light-dark("), false, "Fallback body must not contain light-dark()");
  assert.match(modesFallbackSlice, /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)/);
  assert.match(modesFallbackSlice, /:root:not\(\[data-theme="light"\]\)\s+\.lsl-code-shell/);
  assert.match(modesFallbackSlice, /:root\[data-theme="dark"\]\s+\.lsl-code-shell/);

  const requiredModesSelectors = [
    ".lsl-code-shell",
    ".lsl-code-shell:focus-within",
    ".lsl-gutter-line-error",
    ".lsl-code-input::selection",
    ".lsl-code-line-error",
    ".lsl-tok-directive",
    ".lsl-tok-comment",
    ".lsl-tok-control",
    ".lsl-tok-verb",
    ".lsl-tok-subject",
    ".lsl-tok-slot",
    ".lsl-tok-string",
    ".lsl-tok-number",
    ".lsl-tok-keyword",
    ".lsl-tok-direction",
    ".lsl-tok-type",
    ".lsl-tok-boolean",
    ".lsl-tok-punctuation",
    ".lsl-tok-identifier",
    ".lsl-tok-error",
    ".lsl-err-jump-btn",
    ".lsl-highlighted-pre",
  ];
  for (const sel of requiredModesSelectors) {
    assert.ok(modesFallbackSlice.includes(`${sel} {`), `Missing light fallback for ${sel}`);
    assert.ok(
      modesFallbackSlice.includes(`:root:not([data-theme="light"]) ${sel} {`),
      `Missing prefers-color-scheme: dark fallback for ${sel}`,
    );
    assert.ok(
      modesFallbackSlice.includes(`:root[data-theme="dark"] ${sel} {`),
      `Missing [data-theme="dark"] fallback for ${sel}`,
    );
  }
  for (const customVar of ["--code-bg", "--code-gutter-bg", "--code-border", "--code-border-inner", "--code-fg", "--code-muted", "--code-caret"]) {
    assert.ok(modesFallbackSlice.includes(`${customVar}:`), `Missing ${customVar} in modes.css fallback`);
  }

  // Verify stage.css and tokens.css shadow fallbacks
  assert.match(stageCss, /@supports\s+not\s*\(\s*color:\s*light-dark\(red,\s*blue\)\s*\)[\s\S]*?\.stage-panel[\s\S]*?\.stage-frame[\s\S]*?:root:not\(\[data-theme="light"\]\)\s+\.stage-panel[\s\S]*?:root\[data-theme="dark"\]\s+\.stage-panel/);
  assert.match(tokensCss, /@supports\s+not\s*\(\s*color:\s*light-dark\(red,\s*blue\)\s*\)[\s\S]*?body\[data-graphics-style="noir"\]\s+\.panel[\s\S]*?:root:not\(\[data-theme="light"\]\)\s+body\[data-graphics-style="noir"\]\s+\.panel[\s\S]*?:root\[data-theme="dark"\]\s+body\[data-graphics-style="noir"\]\s+\.panel/);

  // 2. Verify map.js normalizeRooms with 6+ same-row rooms keeps >= 18% same-row gap and separated vertical bands
  const doc = makeMiniDom();
  for (const [count, yVal] of [[6, 50], [7, 14], [11, 86]]) {
    const mapContainer = doc.createElement("div");
    const inputRooms = Array.from({ length: count }, (_, idx) => ({
      id: `r-${idx}`,
      name: `Room ${idx}`,
      route: `/r-${idx}`,
      x: 15 + idx * 5,
      y: yVal,
    }));
    const { rooms } = renderMapGraph(
      mapContainer,
      { rooms: inputRooms, edges: [] },
      { doc, variant: "modal" },
    );
    const byY = new Map();
    for (const r of rooms) {
      assert.ok(r.x >= 14 && r.x <= 86, `Expected x in [14, 86], got ${r.x}`);
      assert.ok(r.y >= 12 && r.y <= 88, `Expected y in [12, 88], got ${r.y}`);
      if (!byY.has(r.y)) byY.set(r.y, []);
      byY.get(r.y).push(r);
    }
    const ys = [...byY.keys()].sort((a, b) => a - b);
    assert.ok(ys.length >= 2, `Expected >= 2 vertical bands for ${count} same-row rooms`);
    for (let i = 1; i < ys.length; i += 1) {
      assert.ok(ys[i] - ys[i - 1] >= 12, `Expected vertical band gap >= 12, got ${ys[i] - ys[i - 1]}`);
    }
    for (const bandRooms of byY.values()) {
      assert.ok(bandRooms.length <= 5, `Expected <= 5 rooms per band, got ${bandRooms.length}`);
      const xs = bandRooms.map((r) => r.x).sort((a, b) => a - b);
      for (let i = 1; i < xs.length; i += 1) {
        assert.ok(xs[i] - xs[i - 1] >= 18, `Expected same-row gap >= 18, got ${xs[i] - xs[i - 1]} for ${count} rooms`);
      }
    }
  }
});

test("Iter4 Fix: map.js normalizeRooms reflows multi-row crowded sitemaps cleanly without overlap or row inversion", () => {
  const doc = makeMiniDom();
  const makeRow = (prefix, count, yVal) =>
    Array.from({ length: count }, (_, idx) => ({
      id: `${prefix}-${idx}`,
      name: `${prefix} ${idx}`,
      route: `/${prefix}-${idx}`,
      x: count === 1 ? 50 : 14 + idx * 5,
      y: yVal,
    }));

  const multiRowCases = [
    {
      label: "6@y=20 + 3@y=32",
      rows: [
        { prefix: "a", count: 6, y: 20, expectedOrder: 0 },
        { prefix: "b", count: 3, y: 32, expectedOrder: 1 },
      ],
    },
    {
      label: "6@y=25 + 3@y=35",
      rows: [
        { prefix: "a", count: 6, y: 25, expectedOrder: 0 },
        { prefix: "b", count: 3, y: 35, expectedOrder: 1 },
      ],
    },
    {
      label: "6@y=30 + 3@y=20 (unordered input)",
      rows: [
        { prefix: "b", count: 6, y: 30, expectedOrder: 1 },
        { prefix: "a", count: 3, y: 20, expectedOrder: 0 },
      ],
    },
    {
      label: "6@y=20 + 6@y=32",
      rows: [
        { prefix: "a", count: 6, y: 20, expectedOrder: 0 },
        { prefix: "b", count: 6, y: 32, expectedOrder: 1 },
      ],
    },
    {
      label: "6@y=14 + 6@y=28 + 6@y=42",
      rows: [
        { prefix: "a", count: 6, y: 14, expectedOrder: 0 },
        { prefix: "b", count: 6, y: 28, expectedOrder: 1 },
        { prefix: "c", count: 6, y: 42, expectedOrder: 2 },
      ],
    },
    {
      label: "1@y=35 + 6@y=50 + 1@y=65",
      rows: [
        { prefix: "top", count: 1, y: 35, expectedOrder: 0 },
        { prefix: "mid", count: 6, y: 50, expectedOrder: 1 },
        { prefix: "bot", count: 1, y: 65, expectedOrder: 2 },
      ],
    },
    {
      label: "1@y=35 + 11@y=50 + 1@y=65",
      rows: [
        { prefix: "top", count: 1, y: 35, expectedOrder: 0 },
        { prefix: "mid", count: 11, y: 50, expectedOrder: 1 },
        { prefix: "bot", count: 1, y: 65, expectedOrder: 2 },
      ],
    },
    {
      label: "11@y=50 + 3@y=40 + 3@y=60",
      rows: [
        { prefix: "mid", count: 11, y: 50, expectedOrder: 1 },
        { prefix: "top", count: 3, y: 40, expectedOrder: 0 },
        { prefix: "bot", count: 3, y: 60, expectedOrder: 2 },
      ],
    },
  ];

  for (const tc of multiRowCases) {
    const inputRooms = tc.rows.flatMap((r) => makeRow(r.prefix, r.count, r.y));
    const mapContainer = doc.createElement("div");
    const { rooms } = renderMapGraph(
      mapContainer,
      { rooms: inputRooms, edges: [] },
      { doc, variant: "modal" },
    );

    const byY = new Map();
    for (const r of rooms) {
      assert.ok(r.x >= 14 && r.x <= 86, `${tc.label}: x out of [14, 86]: ${r.x}`);
      assert.ok(r.y >= 12 && r.y <= 88, `${tc.label}: y out of [12, 88]: ${r.y}`);
      if (!byY.has(r.y)) byY.set(r.y, []);
      byY.get(r.y).push(r);
    }

    const ys = [...byY.keys()].sort((a, b) => a - b);
    for (let i = 1; i < ys.length; i += 1) {
      assert.ok(
        ys[i] - ys[i - 1] >= 14,
        `${tc.label}: expected vertical band gap >= 14, got ${ys[i] - ys[i - 1]} (${ys[i - 1]} -> ${ys[i]})`,
      );
    }

    for (const bandRooms of byY.values()) {
      assert.ok(
        bandRooms.length <= 5,
        `${tc.label}: expected <= 5 rooms per band, got ${bandRooms.length}`,
      );
      const xs = bandRooms.map((r) => r.x).sort((a, b) => a - b);
      for (let i = 1; i < xs.length; i += 1) {
        assert.ok(
          xs[i] - xs[i - 1] >= 18,
          `${tc.label}: expected horizontal gap >= 18, got ${xs[i] - xs[i - 1]}`,
        );
      }
    }

    // No pair of rooms may overlap (|dx| < 18 && |dy| < 12)
    for (let i = 0; i < rooms.length; i += 1) {
      for (let j = i + 1; j < rooms.length; j += 1) {
        const dx = Math.abs(rooms[i].x - rooms[j].x);
        const dy = Math.abs(rooms[i].y - rooms[j].y);
        assert.ok(
          dx >= 18 || dy >= 12,
          `${tc.label}: overlap between ${rooms[i].id} (${rooms[i].x},${rooms[i].y}) and ${rooms[j].id} (${rooms[j].x},${rooms[j].y})`,
        );
      }
    }

    // Verify monotonic vertical order of input rows (zero row-order inversion)
    const orderedRows = [...tc.rows].sort((a, b) => a.expectedOrder - b.expectedOrder);
    for (let i = 1; i < orderedRows.length; i += 1) {
      const prevMaxY = Math.max(
        ...rooms.filter((r) => r.id.startsWith(`${orderedRows[i - 1].prefix}-`)).map((r) => r.y),
      );
      const nextMinY = Math.min(
        ...rooms.filter((r) => r.id.startsWith(`${orderedRows[i].prefix}-`)).map((r) => r.y),
      );
      assert.ok(
        prevMaxY < nextMinY,
        `${tc.label}: row order inversion between ${orderedRows[i - 1].prefix} (maxY=${prevMaxY}) and ${orderedRows[i].prefix} (minY=${nextMinY})`,
      );
    }
  }

  // Uncrowded multi-row layouts (such as bundled 2-3 col serpentine worlds) keep exact coordinates intact
  const uncrowdedInput = [
    { id: "r1", name: "R1", route: "/1", x: 20, y: 20 },
    { id: "r2", name: "R2", route: "/2", x: 50, y: 20 },
    { id: "r3", name: "R3", route: "/3", x: 80, y: 20 },
    { id: "r4", name: "R4", route: "/4", x: 20, y: 50 },
    { id: "r5", name: "R5", route: "/5", x: 50, y: 50 },
    { id: "r6", name: "R6", route: "/6", x: 80, y: 50 },
    { id: "r7", name: "R7", route: "/7", x: 20, y: 80 },
    { id: "r8", name: "R8", route: "/8", x: 80, y: 80 },
  ];
  const { rooms: preserved } = renderMapGraph(
    doc.createElement("div"),
    { rooms: uncrowdedInput, edges: [] },
    { doc, variant: "modal" },
  );
  for (let i = 0; i < uncrowdedInput.length; i += 1) {
    assert.equal(preserved[i].x, uncrowdedInput[i].x);
    assert.equal(preserved[i].y, uncrowdedInput[i].y);
  }
});

test("Iter5 Fix: map.js guards clampCoord against null/empty/boolean and reflows intra-band y-skew cases without overlap", () => {
  const doc = makeMiniDom();

  const assertZeroOverlap = (label, rooms) => {
    const byY = new Map();
    for (const r of rooms) {
      assert.ok(r.x >= 14 && r.x <= 86, `${label}: x out of [14, 86]: ${r.x}`);
      assert.ok(r.y >= 12 && r.y <= 88, `${label}: y out of [12, 88]: ${r.y}`);
      if (!byY.has(r.y)) byY.set(r.y, []);
      byY.get(r.y).push(r);
    }
    const ys = [...byY.keys()].sort((a, b) => a - b);
    for (let i = 1; i < ys.length; i += 1) {
      assert.ok(
        ys[i] - ys[i - 1] >= 14,
        `${label}: expected band gap >= 14, got ${ys[i] - ys[i - 1]} (${ys[i - 1]} -> ${ys[i]})`,
      );
    }
    for (const bandRooms of byY.values()) {
      assert.ok(bandRooms.length <= 5, `${label}: expected <= 5 rooms per band, got ${bandRooms.length}`);
      const xs = bandRooms.map((r) => r.x).sort((a, b) => a - b);
      for (let i = 1; i < xs.length; i += 1) {
        assert.ok(xs[i] - xs[i - 1] >= 18, `${label}: expected dx >= 18, got ${xs[i] - xs[i - 1]}`);
      }
    }
    for (let i = 0; i < rooms.length; i += 1) {
      for (let j = i + 1; j < rooms.length; j += 1) {
        const dx = Math.abs(rooms[i].x - rooms[j].x);
        const dy = Math.abs(rooms[i].y - rooms[j].y);
        assert.ok(
          dx >= 18 || dy >= 12,
          `${label}: overlap between ${rooms[i].id} (${rooms[i].x},${rooms[i].y}) and ${rooms[j].id} (${rooms[j].x},${rooms[j].y})`,
        );
      }
    }
  };

  // 1. All 4 skewed intra-band multi-row cases from Challenger 4
  const skewedCases = [
    {
      label: "(4@18.1 + 1@29.9) + (1@30.1 + 4@41.9)",
      rooms: [
        { id: "a-0", name: "A0", route: "/a0", x: 14, y: 18.1 },
        { id: "a-1", name: "A1", route: "/a1", x: 32, y: 18.1 },
        { id: "a-2", name: "A2", route: "/a2", x: 50, y: 29.9 },
        { id: "a-3", name: "A3", route: "/a3", x: 68, y: 18.1 },
        { id: "a-4", name: "A4", route: "/a4", x: 86, y: 18.1 },
        { id: "b-0", name: "B0", route: "/b0", x: 14, y: 41.9 },
        { id: "b-1", name: "B1", route: "/b1", x: 32, y: 41.9 },
        { id: "b-2", name: "B2", route: "/b2", x: 50, y: 30.1 },
        { id: "b-3", name: "B3", route: "/b3", x: 68, y: 41.9 },
        { id: "b-4", name: "B4", route: "/b4", x: 86, y: 41.9 },
      ],
    },
    {
      label: "(4@18.1 + 1@29.9) + (1@35)",
      rooms: [
        { id: "a-0", name: "A0", route: "/a0", x: 14, y: 18.1 },
        { id: "a-1", name: "A1", route: "/a1", x: 32, y: 18.1 },
        { id: "a-2", name: "A2", route: "/a2", x: 50, y: 29.9 },
        { id: "a-3", name: "A3", route: "/a3", x: 68, y: 18.1 },
        { id: "a-4", name: "A4", route: "/a4", x: 86, y: 18.1 },
        { id: "b-0", name: "B0", route: "/b0", x: 50, y: 35 },
      ],
    },
    {
      label: "(20, 18.5), (50, 29.5) + (50, 38.5)",
      rooms: [
        { id: "r0", name: "R0", route: "/r0", x: 20, y: 18.5 },
        { id: "r1", name: "R1", route: "/r1", x: 50, y: 29.5 },
        { id: "r2", name: "R2", route: "/r2", x: 50, y: 38.5 },
      ],
    },
    {
      label: "(4@14 + 1@17.9) + (1@29)",
      rooms: [
        { id: "a-0", name: "A0", route: "/a0", x: 14, y: 14 },
        { id: "a-1", name: "A1", route: "/a1", x: 32, y: 14 },
        { id: "a-2", name: "A2", route: "/a2", x: 50, y: 17.9 },
        { id: "a-3", name: "A3", route: "/a3", x: 68, y: 14 },
        { id: "a-4", name: "A4", route: "/a4", x: 86, y: 14 },
        { id: "b-0", name: "B0", route: "/b0", x: 50, y: 29 },
      ],
    },
  ];

  for (const tc of skewedCases) {
    const { rooms } = renderMapGraph(
      doc.createElement("div"),
      { rooms: tc.rooms, edges: [] },
      { doc, variant: "modal" },
    );
    assertZeroOverlap(tc.label, rooms);
  }

  // 2. clampCoord rejects null, "", whitespace, booleans, and non-number/string objects (uses fallback grid instead of 0 -> 14)
  const { rooms: fallbackOnly } = renderMapGraph(
    doc.createElement("div"),
    {
      rooms: [
        { id: "r0", name: "R0", route: "/r0", x: null, y: null },
        { id: "r1", name: "R1", route: "/r1", x: "", y: "" },
        { id: "r2", name: "R2", route: "/r2", x: false, y: true },
        { id: "r3", name: "R3", route: "/r3", x: "   ", y: [] },
        { id: "r4", name: "R4", route: "/r4", x: "45", y: "65" },
      ],
      edges: [],
    },
    { doc, variant: "modal" },
  );
  assert.deepEqual(
    fallbackOnly.map((r) => [r.x, r.y]),
    [
      [25, 30],
      [50, 30],
      [75, 30],
      [25, 65],
      [45, 65],
    ],
  );
  assertZeroOverlap("clampCoord fallbacks", fallbackOnly);

  // 3. Mixed { x: null, y: null } with valid rooms uses fallback without collision
  const { rooms: mixedRooms } = renderMapGraph(
    doc.createElement("div"),
    {
      rooms: [
        { id: "v0", name: "V0", route: "/v0", x: 25, y: 30 },
        { id: "n1", name: "N1", route: "/n1", x: null, y: null },
        { id: "n2", name: "N2", route: "/n2", x: "", y: "" },
        { id: "v3", name: "V3", route: "/v3", x: 25, y: 65 },
        { id: "n4", name: "N4", route: "/n4", x: false, y: true },
      ],
      edges: [],
    },
    { doc, variant: "modal" },
  );
  assert.deepEqual(
    mixedRooms.map((r) => [r.x, r.y]),
    [
      [25, 30],
      [50, 30],
      [75, 30],
      [25, 65],
      [50, 65],
    ],
  );
  assertZeroOverlap("mixed null/valid rooms", mixedRooms);
});

test("F18: classifyMicError gives Android-specific guidance without iOS-only wording and keeps Unlock Mic available", () => {
  const androidUa =
    "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  assert.equal(isLikelyInAppBrowser(androidUa), false);

  const svcErr = classifyMicError("service-not-allowed", {
    userAgent: androidUa,
    hasGetUserMedia: true,
    micPermissionState: "denied",
  });
  assert.equal(svcErr.showUnlock, true);
  assert.match(svcErr.message, /Android browser/i);
  assert.equal(/iOS/i.test(svcErr.message), false);

  const deniedErr = classifyMicError("not-allowed", {
    userAgent: androidUa,
    hasGetUserMedia: true,
    micPermissionState: "denied",
  });
  assert.equal(deniedErr.showUnlock, true);
  assert.match(deniedErr.message, /Android Settings > Apps/i);
});
