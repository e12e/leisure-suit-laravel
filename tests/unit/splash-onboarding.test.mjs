import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  SPLASH_STORAGE_PREFIX,
  createSplashController,
  extractSplashGallery,
  getRoomSplashStorageKey,
  getWorldSplashStorageKey,
  isSafeGalleryImageUrl,
  markSplashSeen,
  parseScreenshotsProperty,
  pickActiveSplash,
  readSplashSeen,
  resetSplashSeen,
  resolveSplashContent,
  shouldShowSplash,
  showSplash,
} from "../../adapters/browser/web/splash.js";
import { wireUtilitySplashControls } from "../../adapters/browser/web/utility-ui.js";
import { renderWizardView } from "../../adapters/browser/web/modes/wizard.js";
import { renderMarkdown, renderMarkdownDom } from "../../adapters/browser/web/modes/markdown.js";
import { createModesController } from "../../adapters/browser/web/modes.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

async function loadJsEntry() {
  const entryPath = path.join(repoRoot, "dist/js-entry.js");
  return import(pathToFileURL(entryPath).href);
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
  };
}

function createFakeDom() {
  class FakeTextNode {
    constructor(text, ownerDocument) {
      this.nodeType = 3;
      this._text = String(text ?? "");
      this.ownerDocument = ownerDocument;
      this.parentElement = null;
    }
    get textContent() {
      return this._text;
    }
    set textContent(v) {
      this._text = String(v ?? "");
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.nodeType = 1;
      this.tagName = String(tagName || "div").toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.attrs = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.style = {};
      this._text = "";
      this.id = "";
      this.name = "";
      this.className = "";
      this.type = "";
      this.href = "";
      this.value = "";
      this.placeholder = "";
      this.htmlFor = "";
      this.tabIndex = 0;
      this.disabled = false;
      this.hidden = false;
      this.open = false;
      this.selected = false;
      this.checked = false;
      this.parentElement = null;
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
      const val = String(v);
      this.attrs.set(k, val);
      if (k === "id") this.id = val;
      if (k === "href") this.href = val;
      if (k === "open") this.open = true;
    }
    getAttribute(k) {
      if (k === "id" && this.id) return this.id;
      if (k === "href" && this.href) return this.href;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) {
      if (k === "open") return Boolean(this.open || this.attrs.has("open"));
      return this.attrs.has(k);
    }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k === "open") this.open = false;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n === null || n === undefined) continue;
        if (typeof n === "string") {
          const tn = this.ownerDocument.createTextNode(n);
          tn.parentElement = this;
          this.children.push(tn);
        } else {
          n.parentElement = this;
          this.children.push(n);
          if (this.tagName === "SELECT" && n.tagName === "OPTION" && (n.selected || !this.value)) {
            this.value = n.value;
          }
        }
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this._text = "";
      this.append(...nodes);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      this.listeners.set(
        type,
        list.filter((item) => item !== fn),
      );
    }
    dispatchEvent(ev) {
      const eventObj = ev || {};
      if (!eventObj.target) eventObj.target = this;
      if (typeof eventObj.preventDefault !== "function") {
        eventObj.preventDefault = () => {
          eventObj.defaultPrevented = true;
        };
      }
      if (typeof eventObj.stopPropagation !== "function") {
        eventObj.stopPropagation = () => {
          eventObj.propagationStopped = true;
        };
      }
      let cur = this;
      while (cur && !eventObj.propagationStopped) {
        for (const fn of cur.listeners.get(eventObj.type) || []) {
          fn(eventObj);
        }
        if (eventObj.type === "cancel") break;
        cur = cur.parentElement;
      }
      return !eventObj.defaultPrevented;
    }
    click() {
      this.dispatchEvent({ type: "click", target: this });
    }
    showModal() {
      this.open = true;
      this.attrs.set("open", "");
    }
    close() {
      this.open = false;
      this.attrs.delete("open");
    }
    focus() {}
    scrollIntoView() {}
    remove() {
      if (this.parentElement && Array.isArray(this.parentElement.children)) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      }
      this.parentElement = null;
    }
    closest(sel) {
      if (sel === "a[href]" && this.tagName === "A" && this.href) {
        return this;
      }
      return null;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (ch.nodeType === 1) {
            if (matchesSimpleSelector(ch, sel)) out.push(ch);
            walk(ch);
          }
        }
      };
      walk(this);
      return out;
    }
  }

  function matchesSimpleSelector(el, sel) {
    if (sel.startsWith("#")) return el.id === sel.slice(1);
    if (sel.startsWith(".")) return (el.className || "").split(/\s+/).includes(sel.slice(1));
    if (sel === "a[href]") return el.tagName === "A" && Boolean(el.href || el.attrs.has("href"));
    return el.tagName === sel.toUpperCase();
  }

  const doc = {
    activeElement: null,
    createElement: (tag) => new FakeElement(tag, doc),
    createTextNode: (text) => new FakeTextNode(text, doc),
  };
  return doc;
}

test("storage keys and once/always/guest/deep-link rules", () => {
  const storage = makeMemoryStorage();
  const worldKey = getWorldSplashStorageKey("demo-world");
  const roomKey = getRoomSplashStorageKey("demo-world", "foyer");
  assert.equal(worldKey, `${SPLASH_STORAGE_PREFIX}demo-world:world`);
  assert.equal(roomKey, `${SPLASH_STORAGE_PREFIX}demo-world:room:foyer`);

  const onceCfg = { target: "welcome", mode: "once" };
  assert.equal(
    shouldShowSplash({ worldId: "demo-world", scope: "world", splashConfig: onceCfg, storage }),
    true,
  );
  assert.equal(
    shouldShowSplash({
      worldId: "demo-world",
      scope: "world",
      splashConfig: onceCfg,
      storage,
      deepLinkWiki: "some-page",
    }),
    false,
    "Deep-link #wiki= must bypass once splash",
  );
  assert.equal(
    shouldShowSplash({
      worldId: "demo-world",
      scope: "world",
      splashConfig: onceCfg,
      storage,
      deepLinkSku: "some-sku",
    }),
    false,
    "Deep-link #sku= must bypass once splash",
  );
  assert.equal(
    shouldShowSplash({
      worldId: "demo-world",
      scope: "world",
      splashConfig: onceCfg,
      storage,
      queryDisableSplash: true,
    }),
    false,
    "?splash=0 must suppress auto-splash",
  );
  assert.equal(
    shouldShowSplash({
      worldId: "demo-world",
      scope: "world",
      splashConfig: onceCfg,
      storage,
      queryDisableSplash: true,
      force: true,
    }),
    true,
    "Manual Show Splash (force: true) overrides suppression",
  );

  markSplashSeen(worldKey, storage);
  assert.equal(readSplashSeen(worldKey, storage), true);
  assert.equal(
    shouldShowSplash({ worldId: "demo-world", scope: "world", splashConfig: onceCfg, storage }),
    false,
    "Seen world splash must not show again in once mode",
  );

  markSplashSeen(roomKey, storage);
  assert.equal(
    shouldShowSplash({
      worldId: "demo-world",
      roomId: "foyer",
      scope: "room",
      splashConfig: onceCfg,
      storage,
    }),
    false,
    "Seen room splash must stay unseen only after reset",
  );

  // Other worlds are untouched when resetting one world.
  markSplashSeen(getWorldSplashStorageKey("other-world"), storage);
  const removed = resetSplashSeen("demo-world", { storage });
  assert.equal(removed, 2);
  assert.equal(readSplashSeen(worldKey, storage), false);
  assert.equal(readSplashSeen(roomKey, storage), false);
  assert.equal(readSplashSeen(getWorldSplashStorageKey("other-world"), storage), true);

  // Always mode shows even when seen or deep-linked.
  const alwaysCfg = { target: "welcome", mode: "always" };
  markSplashSeen(worldKey, storage);
  assert.equal(
    shouldShowSplash({
      worldId: "demo-world",
      scope: "world",
      splashConfig: alwaysCfg,
      storage,
      deepLinkWiki: "some-page",
    }),
    true,
  );

  // Guest mode hides once authenticated or edgeSessionUser exists.
  const guestCfg = { target: "/about", mode: "guest" };
  assert.equal(
    shouldShowSplash({
      worldId: "demo-world",
      scope: "world",
      splashConfig: guestCfg,
      storage,
      authenticated: false,
      edgeSessionUser: null,
    }),
    true,
  );
  assert.equal(
    shouldShowSplash({
      worldId: "demo-world",
      scope: "world",
      splashConfig: guestCfg,
      storage,
      authenticated: true,
    }),
    false,
  );
  assert.equal(
    shouldShowSplash({
      worldId: "demo-world",
      scope: "world",
      splashConfig: guestCfg,
      storage,
      authenticated: false,
      edgeSessionUser: { handle: "larry" },
    }),
    false,
  );
});

test("precedence and compiled world resolution for leftys-bar, nsfw-catalog, and client-homepage", async () => {
  const entry = await loadJsEntry();

  // 1. leftys-bar -> entity target "welcome-splash" (once)
  const barSt = entry.initWorld("leftys-bar");
  const barScene = entry.getScene(barSt);
  const barBp = entry.getBlueprint("leftys-bar");
  assert.deepEqual(barScene.splash, { target: "welcome-splash", mode: "once" });
  const barResolved = resolveSplashContent({
    target: barScene.splash.target,
    scene: barScene,
    blueprint: barBp,
  });
  assert.equal(barResolved.kind, "entity");
  assert.match(barResolved.title, /Leisure Suit Laravel/i);
  assert.match(barResolved.bodyMarkdown, /\?mode=tutorial/);
  assert.match(barResolved.bodyMarkdown, /lsl:\/\/world\/nsfw-catalog\/catalog/);

  // 2. nsfw-catalog -> entity target "catalog-overview" (once)
  const nsfwSt = entry.initWorld("nsfw-catalog");
  const nsfwScene = entry.getScene(nsfwSt);
  const nsfwBp = entry.getBlueprint("nsfw-catalog");
  assert.deepEqual(nsfwScene.splash, { target: "catalog-overview", mode: "once" });
  const nsfwResolved = resolveSplashContent({
    target: nsfwScene.splash.target,
    scene: nsfwScene,
    blueprint: nsfwBp,
  });
  assert.equal(nsfwResolved.kind, "entity");
  assert.match(nsfwResolved.bodyMarkdown, /1,008,768-SKU/);
  assert.match(nsfwResolved.bodyMarkdown, /1-vCPU Docker benchmark/i);

  // 3. client-homepage -> route target "/about" (guest)
  const clientSt = entry.initWorld("client-homepage");
  const clientScene = entry.getScene(clientSt);
  const clientBp = entry.getBlueprint("client-homepage");
  assert.deepEqual(clientScene.splash, { target: "/about", mode: "guest" });
  const aboutResolved = resolveSplashContent({
    target: clientScene.splash.target,
    scene: clientScene,
    blueprint: clientBp,
  });
  assert.equal(aboutResolved.kind, "route");
  assert.equal(aboutResolved.route, "/about");
  assert.ok(aboutResolved.title.length > 0);
  assert.ok(aboutResolved.description.length > 0);

  // 4. World splash takes precedence over room splash on initial load.
  const picked = pickActiveSplash({
    scene: {
      splash: { target: "world-note", mode: "once" },
      room: { id: "start", splash: { target: "room-note", mode: "once" } },
    },
    prefer: "auto",
  });
  assert.equal(picked.scope, "world");
  assert.equal(picked.config.target, "world-note");

  const pickedRoom = pickActiveSplash({
    scene: {
      splash: { target: "world-note", mode: "once" },
      room: { id: "start", splash: { target: "room-note", mode: "once" } },
    },
    prefer: "room",
  });
  assert.equal(pickedRoom.scope, "room");
  assert.equal(pickedRoom.roomId, "start");
});

test("dialog UI, Esc/Continue dismiss, audio toggle, guest auto-hide, utility controls, and wizard author settings", async () => {
  const entry = await loadJsEntry();
  const storage = makeMemoryStorage();
  const doc = createFakeDom();
  const dialogEl = doc.createElement("dialog");
  dialogEl.id = "splash-dialog";

  const barSt = entry.initWorld("leftys-bar");
  const barScene = entry.getScene(barSt);
  const barBp = entry.getBlueprint("leftys-bar");

  let audioPlaying = false;
  let tutorialOpened = false;
  const ctrl = createSplashController({
    dialogEl,
    storage,
    hasSoundtrack: true,
    isAudioPlaying: () => audioPlaying,
    onToggleAudio: async () => {
      audioPlaying = !audioPlaying;
      return audioPlaying;
    },
    onOpenTutorial: () => {
      tutorialOpened = true;
    },
  });

  const opened = ctrl.evaluate({
    worldId: "leftys-bar",
    scene: barScene,
    blueprint: barBp,
    prefer: "auto",
  });
  assert.equal(opened, true);
  assert.equal(ctrl.isOpen(), true);
  assert.equal(dialogEl.getAttribute("role"), "dialog");
  assert.equal(dialogEl.getAttribute("aria-modal"), "true");

  const audioBtn = dialogEl.querySelector("#splash-audio-toggle-btn");
  assert.ok(audioBtn, "Music toggle button must render when soundtrack is available");
  await audioBtn.dispatchEvent({ type: "click" });
  assert.equal(audioPlaying, true);
  assert.equal(audioBtn.textContent, "Music: On");

  const closeBtn = dialogEl.querySelector("#splash-close-btn");
  assert.ok(closeBtn, "Compact close button must render in splash header");
  assert.equal(closeBtn.textContent, "×");
  assert.equal(closeBtn.getAttribute("aria-label"), "Close splash screen");

  const tutLink = dialogEl
    .querySelectorAll("a[href]")
    .find((a) => (a.getAttribute("href") || "").includes("mode=tutorial"));
  assert.ok(tutLink, "Welcome splash must expose Start Interactive Tutorial link");
  tutLink.dispatchEvent({ type: "click", target: tutLink });
  assert.equal(tutorialOpened, true);
  assert.equal(ctrl.isOpen(), false, "Clicking link closes dialog and marks once splash seen");
  assert.equal(readSplashSeen(getWorldSplashStorageKey("leftys-bar"), storage), true);

  // Second evaluate does not open until reset.
  assert.equal(
    ctrl.evaluate({ worldId: "leftys-bar", scene: barScene, blueprint: barBp, prefer: "auto" }),
    false,
  );

  // Reset + Esc dismiss test.
  resetSplashSeen("leftys-bar", { storage });
  assert.equal(
    ctrl.evaluate({ worldId: "leftys-bar", scene: barScene, blueprint: barBp, prefer: "auto" }),
    true,
  );
  dialogEl.dispatchEvent({ type: "cancel" });
  assert.equal(ctrl.isOpen(), false);
  assert.equal(readSplashSeen(getWorldSplashStorageKey("leftys-bar"), storage), true);

  // Guest splash auto-hides when authentication unlocks.
  const clientSt = entry.initWorld("client-homepage");
  const clientScene = entry.getScene(clientSt);
  const clientBp = entry.getBlueprint("client-homepage");
  assert.equal(
    ctrl.evaluate({
      worldId: "client-homepage",
      scene: clientScene,
      blueprint: clientBp,
      prefer: "auto",
      authenticated: false,
    }),
    true,
  );
  assert.equal(ctrl.isOpen(), true);
  assert.equal(ctrl.syncAuthState({ authenticated: true }), true);
  assert.equal(ctrl.isOpen(), false);

  // Utility splash buttons wiring.
  const showBtn = doc.createElement("button");
  const resetBtn = doc.createElement("button");
  const utilDialog = doc.createElement("dialog");
  utilDialog.open = true;
  let manualShown = false;
  let resetFired = false;
  wireUtilitySplashControls({
    showBtn,
    resetBtn,
    utilityDialogEl: utilDialog,
    onShowSplash: () => {
      manualShown = true;
    },
    onResetSplash: () => {
      resetFired = true;
    },
  });
  showBtn.click();
  resetBtn.click();
  assert.equal(manualShown, true);
  assert.equal(resetFired, true);
  assert.equal(utilDialog.open, false);

  // Wizard author splash controls update and recompile live #lang lsl source.
  const wizardView = doc.createElement("div");
  let compiledSource = "";
  const wizardState = {
    createKind: "",
    createPrefill: null,
    editThingId: "",
    statusText: "",
    sourceStatusText: "",
    specWorldKey: "",
    compileErrors: [],
    compileStatusText: "",
  };
  renderWizardView({
    wizardView,
    wizardState,
    setMode: () => {},
    onWorldSwitch: () => {},
    announce: () => {},
    app: {
      getWorldId: () => "client-homepage",
      getWorlds: () => [{ id: "client-homepage", title: "Northwind Studio" }],
      getScene: () => clientScene,
      getBlueprint: () => clientBp,
      getSitemap: () => ({ rooms: clientBp.routes }),
      getTransport: () => ({ mode: "local" }),
      loadCustomWorld: async (src) => {
        compiledSource = src;
        return { ok: true, scene: clientScene };
      },
      showSplash: () => true,
    },
  });
  const targetInput = wizardView.querySelector("#wizard-splash-target");
  const modeSelect = wizardView.querySelector("#wizard-splash-mode");
  const applyBtn = wizardView.querySelector("#wizard-apply-splash-btn");
  assert.ok(targetInput && modeSelect && applyBtn, "Wizard splash settings controls must render");
  assert.equal(targetInput.value, "/about");
  assert.equal(modeSelect.value, "guest");
  targetInput.value = "/studio";
  modeSelect.value = "always";
  await applyBtn.click();
  assert.match(compiledSource, /Splash is "\/studio" showing always\./);
});

test("route splash renders interactive markdown links cleanly in showSplash", () => {
  const doc = createFakeDom();
  const dialogEl = doc.createElement("dialog");
  let visitedRoute = "";
  const handle = showSplash(dialogEl, {
    worldId: "custom",
    scope: "world",
    splashConfig: { target: "/about", mode: "guest" },
    blueprint: {
      title: "Studio",
      routes: [{ id: "about", route: "/about", name: "About Us", description: "Independent studio." }],
    },
    scene: {
      title: "Studio",
      allThings: [
        {
          id: "mission",
          roomId: "about",
          isContent: true,
          name: "Mission",
          properties: { title: "Our Mission", slug: "our-mission", body: "Built with **#lang lsl**." },
        },
      ],
    },
    onOpenRoute: (r) => {
      visitedRoute = r;
    },
  });
  assert.ok(handle);
  assert.match(dialogEl.textContent, /About Us/);
  assert.match(dialogEl.textContent, /Our Mission/);
  const routeBtn = dialogEl.querySelector("#splash-route-action-btn");
  assert.ok(routeBtn);
  routeBtn.click();
  assert.equal(visitedRoute, "/about");
  assert.equal(dialogEl.open, false);
});

test("regression: initialRoom manual room splash, listener cleanup without stale room-seen writes, lsl://tutorial & published filtering", () => {
  const storage = makeMemoryStorage();
  const doc = createFakeDom();
  const dialogEl = doc.createElement("dialog");

  // (a) initialRoom manual room splash trigger in a non-starting room.
  const pickedManual = pickActiveSplash({
    prefer: "manual",
    blueprint: {
      initialRoom: "lobby",
      splash: { target: "world-intro", mode: "once" },
    },
    scene: {
      splash: { target: "world-intro", mode: "once" },
      room: { id: "vault", splash: { target: "vault-intro", mode: "once" } },
    },
  });
  assert.equal(pickedManual.scope, "room");
  assert.equal(pickedManual.roomId, "vault");
  assert.equal(pickedManual.config.target, "vault-intro");

  const pickedInitial = pickActiveSplash({
    prefer: "manual",
    blueprint: {
      initialRoom: "lobby",
      splash: { target: "world-intro", mode: "once" },
    },
    scene: {
      splash: { target: "world-intro", mode: "once" },
      room: { id: "lobby", splash: { target: "lobby-intro", mode: "once" } },
    },
  });
  assert.equal(pickedInitial.scope, "world");
  assert.equal(pickedInitial.config.target, "world-intro");

  // (b) Consecutive evaluate({ prefer: "room" }) then evaluate({ prefer: "auto" })
  // closes prior splash cleanly without leaking dialog listeners or writing stale room seen key.
  const seqScene = {
    title: "Seq World",
    splash: { target: "world-note", mode: "once" },
    room: { id: "annex", splash: { target: "annex-note", mode: "once" } },
    allThings: [
      {
        id: "world-note",
        isContent: true,
        properties: { title: "World Note", slug: "world-note", body: "World body [[public-guide]] [[secret-draft]].", published: true },
      },
      {
        id: "annex-note",
        isContent: true,
        properties: { title: "Annex Note", slug: "annex-note", body: "Annex body.", published: true },
      },
      {
        id: "public-id",
        isContent: true,
        properties: { title: "Public Guide", slug: "public-guide", body: "Public.", published: true },
      },
      {
        id: "draft-id",
        isContent: true,
        properties: { title: "Secret Draft", slug: "secret-draft", body: "Hidden.", published: false },
      },
    ],
  };

  let clickedWikilink = "";
  const ctrl = createSplashController({
    dialogEl,
    storage,
    onWikilink: (slug) => {
      clickedWikilink = slug;
    },
  });
  assert.equal(ctrl.evaluate({ worldId: "seq-w", scene: seqScene, prefer: "room" }), true);
  assert.equal((dialogEl.listeners.get("click") || []).length, 1);
  assert.equal((dialogEl.listeners.get("cancel") || []).length, 1);

  assert.equal(ctrl.evaluate({ worldId: "seq-w", scene: seqScene, prefer: "auto" }), true);
  assert.equal(
    readSplashSeen(getRoomSplashStorageKey("seq-w", "annex"), storage),
    false,
    "Replacing an open room splash must not write a stale room-seen key",
  );
  assert.equal((dialogEl.listeners.get("click") || []).length, 1, "Prior dialog click listener must be removed");
  assert.equal((dialogEl.listeners.get("cancel") || []).length, 1, "Prior dialog cancel listener must be removed");

  // Dismissing the second splash marks only world seen and leaves zero listeners on dialogEl.
  dialogEl.dispatchEvent({ type: "cancel" });
  assert.equal(readSplashSeen(getWorldSplashStorageKey("seq-w"), storage), true);
  assert.equal(readSplashSeen(getRoomSplashStorageKey("seq-w", "annex"), storage), false);
  assert.equal((dialogEl.listeners.get("click") || []).length, 0);
  assert.equal((dialogEl.listeners.get("cancel") || []).length, 0);

  // (c) lsl://tutorial renders as an interactive anchor link in markdown.js
  const html = renderMarkdown("[Start Tutorial](lsl://tutorial) and [Check](lsl://tutorial?lesson=1)");
  assert.match(html, /href="lsl:\/\/tutorial"/);
  assert.match(html, /href="lsl:\/\/tutorial\?lesson=1"/);
  const proseDom = renderMarkdownDom(doc, "[Start Tutorial](lsl://tutorial)", []);
  const tutAnchors = proseDom.querySelectorAll("a[href]");
  assert.equal(tutAnchors.length, 1);
  assert.equal(tutAnchors[0].getAttribute("href"), "lsl://tutorial");

  // (d) buildSplashPageIndex filters published: false and passes slug string to onWikilink
  resetSplashSeen("seq-w", { storage });
  assert.equal(ctrl.evaluate({ worldId: "seq-w", scene: seqScene, prefer: "auto" }), true);
  const wikiLinks = dialogEl.querySelectorAll("a[href]").filter((a) => !a.getAttribute("href")?.startsWith("lsl://"));
  const pubAnchor = wikiLinks.find((a) => a.getAttribute("href") === "#wiki/public-guide");
  const draftAnchor = wikiLinks.find((a) => a.getAttribute("href") === "#create/secret-draft");
  assert.ok(pubAnchor, "Published wikilink must resolve to #wiki/public-guide");
  assert.equal(pubAnchor.className, "wikilink");
  assert.ok(draftAnchor, "Unpublished page (published: false) must stay unresolved (#create/secret-draft)");
  assert.match(draftAnchor.className, /wikilink-missing/);
  pubAnchor.dispatchEvent({ type: "click", target: pubAnchor });
  assert.equal(clickedWikilink, "public-guide");
});

test("regression: modes.js popstate shopState uses category '' and resetSearchState clears wiki/blog state", async () => {
  const prevWin = globalThis.window;
  const listeners = new Map();
  let currentHash = "#world=shop-world&mode=browse&sku=widget-100";
  globalThis.window = {
    location: {
      pathname: "/",
      search: "",
      get hash() {
        return currentHash;
      },
      set hash(v) {
        currentHash = v;
      },
    },
    history: {
      state: null,
      pushState(_st, _t, url) {
        const idx = url.indexOf("#");
        if (idx >= 0) currentHash = url.slice(idx);
      },
      replaceState(_st, _t, url) {
        const idx = url.indexOf("#");
        if (idx >= 0) currentHash = url.slice(idx);
      },
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
  };

  try {
    const doc = createFakeDom();
    const advBtn = doc.createElement("button");
    advBtn.dataset.mode = "adventure";
    const brBtn = doc.createElement("button");
    brBtn.dataset.mode = "browse";
    const wizBtn = doc.createElement("button");
    wizBtn.dataset.mode = "wizard";

    let capturedBrowseState = null;
    const ctrl = createModesController({
      adventureView: doc.createElement("div"),
      browseView: doc.createElement("div"),
      browseContentEl: doc.createElement("div"),
      browseSidebarEl: doc.createElement("div"),
      wizardView: doc.createElement("div"),
      modeButtons: [brBtn, advBtn, wizBtn],
      app: {
        getWorldId: () => "shop-world",
        getScene: () => ({
          defaultMode: "browse",
          defaultScope: "all",
          flags: { authenticated: false },
          allThings: [],
        }),
        getBlueprint: () => ({ defaultMode: "browse", defaultScope: "all" }),
      },
      onModeChange: () => {},
    });

    // Trigger popstate with #sku=widget-100 before shopState exists -> verify aligned shopState defaults
    for (const fn of listeners.get("popstate") || []) {
      await fn({ state: { mode: "browse", skuSlug: "widget-100" } });
    }
    const bsAfterPop = ctrl.getBrowseState();
    assert.ok(bsAfterPop.shopState, "popstate with skuSlug must initialize shopState");
    assert.equal(bsAfterPop.shopState.category, "", "popstate fallback must initialize category to empty string");
    assert.equal(bsAfterPop.shopState.page, 1);
    assert.equal(bsAfterPop.shopState.pageSize, 24);
    assert.equal(bsAfterPop.shopState.selectedSkuSlug, "widget-100");
    assert.equal(bsAfterPop.shopState.orderCostCenter, "WORKGROUP-OPS");

    // Mutate wiki/blog flags on browseState, then call resetSearchState and verify full reset
    bsAfterPop.directoryRequested = true;
    bsAfterPop.autoOpenedLanding = true;
    bsAfterPop.blogTab = "wiki";
    bsAfterPop.showRouteMap = true;
    bsAfterPop.wikiTreeFilter = "runbooks";
    bsAfterPop.categoryFilter = "Architecture";
    bsAfterPop.feedFilter = "subscriptions";

    ctrl.resetSearchState(
      { defaultScope: "all" },
      { defaultScope: "all" },
    );
    const bsAfterReset = ctrl.getBrowseState();
    assert.equal(currentHash.includes("sku="), false, "resetSearchState must clear sku from location hash");
    assert.equal(bsAfterReset.directoryRequested, false);
    assert.equal(bsAfterReset.autoOpenedLanding, false);
    assert.equal(bsAfterReset.blogTab, "dispatches");
    assert.equal(bsAfterReset.showRouteMap, false);
    assert.equal(bsAfterReset.wikiTreeFilter, "");
    assert.equal(bsAfterReset.categoryFilter, "");
    assert.equal(bsAfterReset.feedFilter, "all");
    assert.equal(bsAfterReset.shopState, null);
    assert.equal(capturedBrowseState, null);
  } finally {
    globalThis.window = prevWin;
  }
});

test("splash screenshot gallery rejects unsafe URLs, renders Play Store carousel, lightbox nav, and previewWorldMeta", async () => {
  assert.equal(isSafeGalleryImageUrl("./assets/alley-plate.webp"), true);
  assert.equal(isSafeGalleryImageUrl("/assets/bar-plate.webp"), true);
  assert.equal(isSafeGalleryImageUrl("https://example.com/screen.webp"), true);
  assert.equal(isSafeGalleryImageUrl("javascript:alert(1)"), false);
  assert.equal(isSafeGalleryImageUrl("data:image/svg+xml,<svg/>"), false);
  assert.equal(isSafeGalleryImageUrl("./assets/../secret.webp"), false);

  const parsed = parseScreenshotsProperty(
    "./assets/alley-plate.webp|Back Alley\njavascript:evil()|Bad\n./assets/bar-plate.webp|Lefty's Bar",
  );
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].src, "./assets/alley-plate.webp");
  assert.equal(parsed[0].caption, "Back Alley");

  const gallery = extractSplashGallery({
    resolved: {
      thing: {
        properties: {
          screenshots: "./assets/alley-plate.webp|Shot 1\n./assets/bar-plate.webp|Shot 2",
        },
      },
      bodyMarkdown: "",
    },
  });
  assert.equal(gallery.length, 2);

  const doc = createFakeDom();
  const dialogEl = doc.createElement("dialog");
  let openedWorld = null;
  const ctrl = createSplashController({ dialogEl, storage: makeMemoryStorage() });

  const opened = ctrl.previewWorldMeta(
    {
      id: "demo-world",
      title: "Demo World",
      subtitle: "Subtitle",
      splashSummary: "Summary",
      splashBody: "## About\n\nPreview body.",
      screenshots: [
        { src: "./assets/alley-plate.webp", caption: "First" },
        { src: "./assets/bar-plate.webp", caption: "Second" },
      ],
    },
    {
      onOpenWorld: (id) => {
        openedWorld = id;
      },
    },
  );
  assert.equal(opened, true);
  const cards = dialogEl.querySelectorAll(".splash-gallery-card");
  assert.equal(cards.length, 2);

  await cards[0].dispatchEvent({ type: "click" });
  const lb = dialogEl.querySelector(".splash-lightbox");
  assert.ok(lb, "Expected inline lightbox overlay when clicking a screenshot card");
  assert.equal(lb.querySelector(".splash-lightbox-counter").textContent, "1 / 2");
  await lb.querySelector(".splash-lightbox-next").dispatchEvent({ type: "click" });
  const lb2 = dialogEl.querySelector(".splash-lightbox");
  assert.equal(lb2.querySelector(".splash-lightbox-counter").textContent, "2 / 2");
  await lb2.querySelector(".splash-lightbox-close").dispatchEvent({ type: "click" });
  assert.equal(dialogEl.querySelector(".splash-lightbox"), null);

  const ctaBtn = dialogEl.querySelector("#splash-continue-btn");
  assert.equal(ctaBtn.textContent, "Open World");
  assert.equal(dialogEl.querySelector(".splash-mode-hint").textContent, "World preview");
  await ctaBtn.dispatchEvent({ type: "click" });
  assert.equal(openedWorld, "demo-world");
});

test("lightbox Escape closes only lightbox without closing parent splash, restores focus, and calls preview onDismiss", async () => {
  const doc = createFakeDom();
  const docListeners = new Map();
  doc.addEventListener = (type, fn) => {
    const list = docListeners.get(type) || [];
    list.push(fn);
    docListeners.set(type, list);
  };
  doc.removeEventListener = (type, fn) => {
    const list = docListeners.get(type) || [];
    docListeners.set(type, list.filter((f) => f !== fn));
  };
  doc.dispatchEvent = async (ev) => {
    for (const fn of docListeners.get(ev.type) || []) {
      await fn(ev);
    }
  };
  const dialogEl = doc.createElement("dialog");
  const focusLog = [];
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    el.focus = () => {
      focusLog.push(el.className || el.id || tag);
    };
    return el;
  };
  let dismissedReason = "";
  const ctrl = createSplashController({ dialogEl, storage: makeMemoryStorage() });
  ctrl.previewWorldMeta(
    {
      id: "esc-world",
      title: "Escape Test",
      splash: { target: "welcome", mode: "once" },
      screenshots: [
        { src: "./assets/alley-plate.webp", caption: "One" },
        { src: "./assets/bar-plate.webp", caption: "Two" },
      ],
    },
    {
      onDismiss: (info) => {
        dismissedReason = info?.reason || "";
      },
    },
  );
  const cards = dialogEl.querySelectorAll(".splash-gallery-card");
  await cards[0].dispatchEvent({ type: "click" });
  assert.ok(dialogEl.querySelector(".splash-lightbox"), "Lightbox should open");
  assert.ok(focusLog.some((x) => x.includes("splash-lightbox-close")), "Focus should move into lightbox close button");

  // Simulate Escape keydown followed immediately by native dialog cancel event.
  await doc.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  await dialogEl.dispatchEvent({ type: "cancel", preventDefault() {} });
  assert.equal(dialogEl.querySelector(".splash-lightbox"), null, "Lightbox should close on Escape");
  assert.equal(ctrl.isOpen(), true, "Parent splash dialog must stay open after lightbox Escape");
  assert.ok(focusLog[focusLog.length - 1].includes("splash-gallery-card"), "Focus should restore to triggering gallery card");

  // Second Escape closes the parent splash and fires onDismiss.
  await dialogEl.dispatchEvent({ type: "cancel", preventDefault() {} });
  assert.equal(ctrl.isOpen(), false);
  assert.equal(dismissedReason, "escape");

  // Comma-separated screenshots parse cleanly and route-splash items are scanned.
  const commaParsed = parseScreenshotsProperty("./assets/alley-plate.webp|Alley, ./assets/bar-plate.webp|Bar");
  assert.equal(commaParsed.length, 2);
  const routeGallery = extractSplashGallery({
    resolved: {
      kind: "route",
      items: [
        { properties: { screenshots: "./assets/vip-plate.webp|VIP Lounge" } },
      ],
      bodyMarkdown: "",
    },
  });
  assert.equal(routeGallery.length, 1);
  assert.equal(routeGallery[0].src, "./assets/vip-plate.webp");
});
