import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  listWorlds,
  initWorld,
  compileLsl,
  initCustomWorld,
  getScene,
  getVocabulary,
  getSitemap,
  searchWorld,
  runCommand,
  runAction,
  getBlueprint,
  exportState,
  importState,
} from "../dist/js-entry.js";
import { LocalRacketScriptTransport, sanitizeEdgeUrl, getConfiguredEdgeUrl, isStaticSandboxOrigin, fetchSameOriginJson } from "../dist/transport.js";
import { createMapController, getMapThemeForWorld, renderMapGraph } from "../dist/map.js";
import {
  createModesController,
  NIGHT_OWL_DINER_STARTER,
  isSafeHttpUrl,
  isSafeMailto,
} from "../dist/modes.js";
import {
  PASSKEY_PROVIDER_HINTS,
  resolveAuthenticatorProviderHint,
  extractAaguidFromAuthData,
  base64UrlToUint8Array,
  uint8ArrayToBase64Url,
  ensureWebAuthnSupport,
  serializeCredentialResponse,
  isLikelyInAppBrowser,
  createAuthController,
} from "../dist/auth.js";
import { classifyMicError, initSpeechControls } from "../dist/speech.js";
import { compileStaticBundle, createStoredZipBytes } from "../dist/static-bundle.js";
import { createVaultController, performStepUp, saveVaultKey } from "../dist/auth/vault.js";

function assertPlainJsValue(val, path = "root") {
  if (val === null || typeof val === "boolean" || typeof val === "number" || typeof val === "string") {
    return;
  }
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i += 1) {
      assertPlainJsValue(val[i], `${path}[${i}]`);
    }
    return;
  }
  assert.equal(typeof val, "object", `Expected plain object at ${path}, got ${typeof val}`);
  const proto = Object.getPrototypeOf(val);
  assert.ok(
    proto === Object.prototype || proto === null,
    `Expected plain JS object at ${path}, got prototype ${proto?.constructor?.name}`
  );
  for (const [k, v] of Object.entries(val)) {
    assert.equal(typeof k, "string", `Expected string key at ${path}.${k}`);
    assertPlainJsValue(v, `${path}.${k}`);
  }
}

// 1. Initial world state in Back Alley (/alley), unauthenticated
let s = initWorld();
const s0Scene = getScene(s);
assertPlainJsValue(s0Scene, "s0Scene");
assert.equal(s0Scene.room.id, "back-alley");
assert.equal(s0Scene.room.route, "/alley");
assert.equal(s0Scene.flags.authenticated, false);

const s0Vocab = getVocabulary(s);
assertPlainJsValue(s0Vocab, "s0Vocab");
assert.ok(Array.isArray(s0Vocab.verbs) && s0Vocab.verbs.includes("order"));
assert.ok(Array.isArray(s0Vocab.kinds) && s0Vocab.kinds.includes("drink"));
assert.ok(Array.isArray(s0Vocab.exits) && s0Vocab.exits.some((e) => e[0] === "west"));

// 2. Parse error & unauthenticated refusal
const errEmpty = runCommand(s, "   ");
assert.equal(errEmpty.ok, false);
assert.equal(errEmpty.status, 400);
assertPlainJsValue(errEmpty.messages, "errEmpty.messages");
assert.ok(errEmpty.messages.length >= 1);

const errUnknown = runCommand(s, "frobnicate");
assert.equal(errUnknown.ok, false);
assert.equal(errUnknown.status, 400);
assertPlainJsValue(errUnknown.messages, "errUnknown.messages");

const rOrderDenied = runCommand(s, "order drink");
assert.equal(rOrderDenied.ok, false);
assert.equal(rOrderDenied.status, 401);
assertPlainJsValue(rOrderDenied.messages, "rOrderDenied.messages");
assert.ok(rOrderDenied.messages.some((m) => m.includes("Show some ID")));
assertPlainJsValue(rOrderDenied.scene, "rOrderDenied.scene");
assertPlainJsValue(rOrderDenied.vocabulary, "rOrderDenied.vocabulary");
s = rOrderDenied.state;

// 3. Take ID card & use ID card -> authenticated === true
const rTake = runCommand(s, "take ID card");
assert.equal(rTake.ok, true);
assert.equal(rTake.status, 200);
assertPlainJsValue(rTake.diffs, "rTake.diffs");
s = rTake.state;

const rUse = runCommand(s, "use ID card");
assert.equal(rUse.ok, true);
assert.equal(rUse.status, 200);
assert.equal(rUse.scene.flags.authenticated, true);
s = rUse.state;

// 4. Move west to Leftys Bar (/bar)
const rWest = runCommand(s, "west");
assert.equal(rWest.ok, true);
assert.equal(rWest.status, 200);
assert.equal(rWest.scene.room.route, "/bar");
s = rWest.state;

// 5. Order drink "Gin Fizz" -> 201, Tab relation links larry -> created drink
const rOrder = runCommand(s, 'order drink "Gin Fizz"');
assert.equal(rOrder.ok, true);
assert.equal(rOrder.status, 201);
assertPlainJsValue(rOrder.diffs, "rOrder.diffs");
assertPlainJsValue(rOrder.scene, "rOrder.scene");

const createdThing = rOrder.scene.things.find((t) => t.name === "Gin Fizz");
assert.ok(createdThing, "Gin Fizz should appear in scene.things");
const createdId = createdThing.id;
assert.ok(
  rOrder.scene.relations.tab.some(([fromId, toId]) => fromId === "larry" && toId === createdId),
  "scene.relations.tab should link larry to newly created drink"
);
s = rOrder.state;

// 6. Test runAction update with payload object + optional arg count + ambiguity (300)
const rUpdate = runAction(s, "update", createdId, null, { price: 14 });
assert.equal(rUpdate.ok, true);
assert.equal(rUpdate.status, 200);
const updatedThing = rUpdate.scene.things.find((t) => t.id === createdId);
assert.equal(updatedThing.properties.price, 14);
s = rUpdate.state;

const rExam = runAction(s, "examine", createdId);
assert.equal(rExam.ok, true);
assert.equal(rExam.status, 200);
assertPlainJsValue(rExam.messages, "rExam.messages");

const rOrder2 = runCommand(s, 'order drink "House Lager"');
assert.equal(rOrder2.ok, true);
assert.equal(rOrder2.status, 201);
const lagerId = rOrder2.scene.things.find((t) => t.name === "House Lager")?.id;
assert.ok(lagerId);
const rAmbig = runCommand(rOrder2.state, "examine house");
assert.equal(rAmbig.ok, false);
assert.equal(rAmbig.status, 300);
assertPlainJsValue(rAmbig.messages, "rAmbig.messages");
assert.ok(rAmbig.messages[0].includes("Which did you mean"));

// 7. Delete created drink via runAction -> 200, removed from scene.things & scene.relations.tab
const rDelete = runAction(s, "delete", createdId, null, {});
assert.equal(rDelete.ok, true);
assert.equal(rDelete.status, 200);
assert.ok(
  !rDelete.scene.things.some((t) => t.id === createdId),
  "Deleted drink should be removed from scene.things"
);
assert.ok(
  !rDelete.scene.relations.tab.some(([, toId]) => toId === createdId),
  "Deleted drink should be removed from scene.relations.tab"
);
s = rDelete.state;

// 8. Move north to VIP Lounge (/vip)
const rNorth = runCommand(s, "north");
assert.equal(rNorth.ok, true);
assert.equal(rNorth.status, 200);
assert.equal(rNorth.scene.room.route, "/vip");
s = rNorth.state;

// 9. Export -> JSON round-trip -> import -> verify preserved state
const exported = exportState(s);
assertPlainJsValue(exported, "exported");
const jsonText = JSON.stringify(exported);
const parsed = JSON.parse(jsonText);
const restored = importState(parsed);
const restoredScene = getScene(restored);
assertPlainJsValue(restoredScene, "restoredScene");
assert.equal(restoredScene.room.route, "/vip");
assert.equal(restoredScene.flags.authenticated, true);

const afterRestore = runCommand(restored, 'order drink "VIP Fizz"');
assert.equal(afterRestore.ok, true);
assert.equal(afterRestore.status, 201);
assert.ok(afterRestore.scene.things.some((t) => t.name === "VIP Fizz"));

// 10. PR 22 multi-world / sitemap / search / blueprint exports
const worlds = listWorlds();
assertPlainJsValue(worlds, "worlds");
assert.equal(worlds.length, 11);
assert.deepEqual(
  worlds.map((w) => w.id),
  ["leftys-bar", "blog-wiki", "tiny-linkedin", "oregon-trail", "where-is-larry", "chirper", "rss-reader", "client-homepage", "webapp-tutorial", "nsfw-catalog", "corporate-wiki"]
);

const sitemap = getSitemap(restored);
assertPlainJsValue(sitemap, "sitemap");
assert.equal(sitemap.currentRoom, "vip-lounge");
assert.equal(sitemap.rooms.length, 4);
assert.ok(sitemap.edges.length >= 6);

const velvetHits = searchWorld(restored, "Velvet");
assertPlainJsValue(velvetHits, "velvetHits");
assert.ok(velvetHits.some((h) => h.id === "velvet-martini"));
assert.ok(velvetHits.some((h) => h.id === "velvet-ledger"));

const bourbonHits = searchWorld(restored, "Bourbon", "drink");
assertPlainJsValue(bourbonHits, "bourbonHits");
assert.equal(bourbonHits.length, 1);
assert.equal(bourbonHits[0].id, "reserve-bourbon");
assert.equal(bourbonHits[0].kind, "drink");

const bp = getBlueprint();
assertPlainJsValue(bp, "bp");
assert.equal(bp.worldId, "leftys-bar");
assert.ok(bp.lslSource.startsWith("#lang lsl"));
assert.equal(bp.routes.length, 4);
assert.ok(bp.models.some((m) => m.name === "drink"));
assert.ok(bp.relations.some((r) => r.name === "tab"));
assert.ok(bp.rules.length >= 8);

// 11. PR 24 UI Modules (map.js, modes.js, index.html, style.css) across all 3 worlds
function createMockDom() {
  class MockElement {
    constructor(tagName, ownerDocument, ns = null) {
      this.tagName = String(tagName || "div").toUpperCase();
      this.ownerDocument = ownerDocument;
      this.namespaceURI = ns;
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.style = {
        props: new Map(),
        setProperty: (k, v) => this.style.props.set(k, String(v)),
        getPropertyValue: (k) => this.style.props.get(k) || "",
      };
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.selected = false;
      this.value = "";
      this.title = "";
      this.name = "";
      this.autocomplete = "";
      this.placeholder = "";
      this.maxLength = 0;
      this.target = "";
      this.rel = "";
      this.open = false;
      this.returnValue = "";
      this._textContent = "";
    }

    get id() {
      return this.attributes.get("id") || "";
    }
    set id(val) {
      this.attributes.set("id", String(val));
    }

    get className() {
      return this.attributes.get("class") || "";
    }
    set className(val) {
      this.attributes.set("class", String(val));
    }

    get htmlFor() {
      return this.attributes.get("for") || "";
    }
    set htmlFor(val) {
      this.attributes.set("for", String(val));
    }

    get type() {
      return this.attributes.get("type") || "";
    }
    set type(val) {
      this.attributes.set("type", String(val));
    }

    get href() {
      return this.attributes.get("href") || "";
    }
    set href(val) {
      this.attributes.set("href", String(val));
    }

    get textContent() {
      if (this.children.length === 0) {
        return this._textContent;
      }
      return this._textContent + this.children.map((c) => c.textContent).join("");
    }
    set textContent(val) {
      this.children = [];
      this._textContent = String(val ?? "");
    }

    get options() {
      return this.children.filter((c) => c.tagName === "OPTION");
    }

    setAttribute(name, val) {
      this.attributes.set(name, String(val));
    }
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }
    removeAttribute(name) {
      this.attributes.delete(name);
    }
    remove() {}

    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === "object") {
          this.children.push(n);
          if (this.tagName === "SELECT" && n.tagName === "OPTION" && n.selected) {
            this.value = n.value;
          }
        }
      }
      if (this.tagName === "SELECT" && !this.value && this.options.length > 0) {
        this.value = this.options[0].value;
      }
    }

    replaceChildren(...nodes) {
      this.children = [];
      this._textContent = "";
      this.append(...nodes);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) {
        this.listeners.set(type, []);
      }
      this.listeners.get(type).push(fn);
    }

    async dispatch(type, extra = {}) {
      const handlers = this.listeners.get(type) || [];
      const event = {
        type,
        target: this,
        preventDefault() {},
        ...extra,
      };
      for (const h of handlers) {
        await h(event);
      }
    }

    click() {
      return this.dispatch("click");
    }

    focus() {}

    showModal() {
      this.open = true;
    }

    close(val = "") {
      this.open = false;
      this.returnValue = val;
    }

    _walk(pred) {
      const out = [];
      for (const child of this.children) {
        if (pred(child)) {
          out.push(child);
        }
        out.push(...child._walk(pred));
      }
      return out;
    }

    querySelectorAll(selector) {
      if (selector.startsWith("#")) {
        const targetId = selector.slice(1);
        return this._walk((el) => el.id === targetId);
      }
      if (selector.startsWith(".")) {
        const cls = selector.slice(1);
        return this._walk((el) => el.className.split(/\s+/).includes(cls));
      }
      const attrMatch = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/);
      if (attrMatch) {
        const [, k, v] = attrMatch;
        return this._walk((el) => el.getAttribute(k) === v);
      }
      const tagUpper = selector.toUpperCase();
      return this._walk((el) => el.tagName === tagUpper);
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  const doc = {
    createElement(tag) {
      return new MockElement(tag, doc, null);
    },
    createElementNS(ns, tag) {
      return new MockElement(tag, doc, ns);
    },
  };
  return doc;
}

function createEntryLoader() {
  return async () => ({
    listWorlds,
    initWorld,
    getScene,
    getVocabulary,
    getSitemap,
    searchWorld,
    runCommand,
    runAction,
    getBlueprint,
    exportState,
    importState,
  });
}

assert.equal(getMapThemeForWorld("leftys-bar", getScene(initWorld("leftys-bar"))).buttonLabel, "Bar Map");
assert.equal(getMapThemeForWorld("blog-wiki", getScene(initWorld("blog-wiki"))).buttonLabel, "Table of Contents");
assert.equal(getMapThemeForWorld("tiny-linkedin", getScene(initWorld("tiny-linkedin"))).buttonLabel, "Yellow Pages");
assert.equal(isSafeHttpUrl("https://racket-lang.org"), true);
assert.equal(isSafeHttpUrl("javascript:alert(1)"), false);
assert.equal(isSafeMailto("grace@hopper.example.org"), true);
assert.equal(isSafeMailto("invalid email"), false);

const mockDoc = createMockDom();
const transport = new LocalRacketScriptTransport({ loadEntry: createEntryLoader() });
let currentEnvelope = await transport.init("leftys-bar");
let currentSitemap = await transport.getSitemap();
let currentBlueprint = await transport.getBlueprint("leftys-bar");
const announcements = [];

const mapDialog = mockDoc.createElement("dialog");
const mapTitle = mockDoc.createElement("h2");
const mapSubtitle = mockDoc.createElement("p");
const mapBody = mockDoc.createElement("div");
const mapStatus = mockDoc.createElement("p");
const mapCloseBtn = mockDoc.createElement("button");
const browseSidebar = mockDoc.createElement("aside");

const adventureView = mockDoc.createElement("div");
const browseView = mockDoc.createElement("div");
const browseContent = mockDoc.createElement("div");
const wizardView = mockDoc.createElement("div");
const modeAdvBtn = mockDoc.createElement("button");
modeAdvBtn.dataset.mode = "adventure";
const modeBrowseBtn = mockDoc.createElement("button");
modeBrowseBtn.dataset.mode = "browse";
const modeWizardBtn = mockDoc.createElement("button");
modeWizardBtn.dataset.mode = "wizard";

const appBridge = {
  getWorldId: () => transport.getWorldId(),
  getWorlds: () => listWorlds(),
  getScene: () => currentEnvelope.scene,
  getSitemap: () => currentSitemap,
  getBlueprint: () => currentBlueprint,
  getTransport: () => transport,
  async travelTo(roomId) {
    currentEnvelope = await transport.travelTo(roomId);
    currentSitemap = await transport.getSitemap();
    modesCtrl.renderActiveMode();
    return currentEnvelope;
  },
  async runAction(verb, direct, indirect, payload) {
    currentEnvelope = await transport.runAction(verb, direct, indirect, payload);
    currentSitemap = await transport.getSitemap();
    modesCtrl.renderActiveMode();
    return currentEnvelope;
  },
};

const mapCtrl = createMapController({
  dialogEl: mapDialog,
  bodyEl: mapBody,
  titleEl: mapTitle,
  subtitleEl: mapSubtitle,
  statusEl: mapStatus,
  closeBtnEl: mapCloseBtn,
  sidebarEl: browseSidebar,
  onTravel: (roomId) => appBridge.travelTo(roomId),
  onAnnounce: (msg) => announcements.push(msg),
});

let wizardRenderHook = null;
const modesCtrl = createModesController({
  adventureView,
  browseView,
  browseContentEl: browseContent,
  browseSidebarEl: browseSidebar,
  wizardView,
  modeButtons: [modeAdvBtn, modeBrowseBtn, modeWizardBtn],
  mapController: mapCtrl,
  app: appBridge,
  initialMode: "adventure",
  onWorldSwitch: async (wid) => {
    currentEnvelope = await transport.selectWorld(wid);
    currentSitemap = await transport.getSitemap();
    currentBlueprint = await transport.getBlueprint(wid);
    modesCtrl.resetSearchState();
    modesCtrl.renderActiveMode();
  },
  onAnnounce: (msg) => announcements.push(msg),
  onWizardRender: (slot, ctx) => {
    wizardRenderHook?.(slot, ctx);
  },
});

// Test Map modal & 401 guard in leftys-bar
mapCtrl.openModal(currentSitemap, getMapThemeForWorld("leftys-bar", currentEnvelope.scene));
assert.equal(mapDialog.open, true);
assert.ok(mapBody.querySelector("svg")?.getAttribute("aria-hidden") === "true");
const vipBtn = mapBody.querySelectorAll("button").find((b) => b.dataset.roomId === "vip-lounge");
assert.ok(vipBtn && vipBtn.dataset.locked === "true");
await vipBtn.click();
assert.equal(mapDialog.open, true, "401 travel refusal must keep map modal open");
assert.ok(mapStatus.textContent.includes("401"));

// Unlock via id-card and Quick Travel to VIP Lounge
await appBridge.runAction("take", "id-card", null, {});
await appBridge.runAction("use", "id-card", null, {});
currentSitemap = await transport.getSitemap();
mapCtrl.openModal(currentSitemap, getMapThemeForWorld("leftys-bar", currentEnvelope.scene));
const vipUnlockedBtn = mapBody.querySelectorAll("button").find((b) => b.dataset.roomId === "vip-lounge");
await vipUnlockedBtn.click();
assert.equal(mapDialog.open, false, "Successful Quick Travel must close map modal");
assert.equal(currentEnvelope.scene.room.id, "vip-lounge");

// Switch to Browse mode in leftys-bar + test search with null/false roomId handling
await modesCtrl.setMode("browse");
assert.equal(adventureView.inert, true);
assert.equal(browseView.inert, false);
assert.equal(wizardView.inert, true);
assert.ok(browseSidebar.querySelectorAll("button").some((b) => b.getAttribute("aria-current") === "location"));
const searchInput = browseContent.querySelector("#browse-search-input");
const searchForm = browseContent.querySelector("#browse-search-form");
assert.ok(searchInput && searchForm);
searchInput.value = "ID";
await searchForm.dispatch("submit");
assert.ok(browseContent.textContent.includes("Inventory"), "Inventory search hit should handle null/false roomId");

// Switch to Wizard mode in leftys-bar: order drink, update price, delete cross-room drink
await modesCtrl.setMode("wizard");
assert.equal(wizardView.inert, false);
assert.ok(wizardView.querySelector("#wizard-publish-slot"), "Wizard must include #wizard-publish-slot for PR 26");
assert.ok(wizardView.querySelector("#lsl-source-preview").textContent.includes("#lang lsl"));
const createForm = wizardView.querySelector("#wizard-create-form");
const drinkNameField = wizardView.querySelector("#wizard-create-name");
const drinkPriceField = wizardView.querySelector("#wizard-create-price");
drinkNameField.value = "Emerald Fizz";
drinkPriceField.value = "15";
await createForm.dispatch("submit");
assert.ok(
  currentEnvelope.scene.allThings.some((t) => t.name === "Emerald Fizz" && t.properties.price === 15),
  "Wizard should order Drink with numeric price in leftys-bar"
);

// Edit House Ale (in leftys-bar while player is in vip-lounge) and Delete it (verifies cross-room carry-out-delete)
const editSelect = wizardView.querySelector("#wizard-edit-select");
editSelect.value = "house-ale";
await editSelect.dispatch("change");
const editPriceField = wizardView.querySelector("#wizard-edit-price");
editPriceField.value = "9";
await wizardView.querySelector("#wizard-edit-form").dispatch("submit");
assert.equal(
  currentEnvelope.scene.allThings.find((t) => t.id === "house-ale")?.properties.price,
  9
);
await wizardView.querySelector("#wizard-delete-btn").click();
assert.equal(
  currentEnvelope.scene.allThings.some((t) => t.id === "house-ale"),
  false,
  "Wizard delete should travel to item room when required by carry-out-delete"
);

// Regression test (Challenge 1 / Finding 1): Editing carried inventory item preserves ownerId & inventory
const editSelectInv = wizardView.querySelector("#wizard-edit-select");
editSelectInv.value = "id-card";
await editSelectInv.dispatch("change");
const editRoomSelect = wizardView.querySelector("#wizard-edit-room");
assert.equal(editRoomSelect.value, "", "Carried inventory item should default #wizard-edit-room to empty keep option");
assert.ok(
  editRoomSelect.options[0]?.textContent.includes("In Player Inventory (keep)"),
  "Carried inventory item should render In Player Inventory (keep) option"
);
const editDescField = wizardView.querySelector("#wizard-edit-description");
editDescField.value = "Laminated VIP card with holographic seal.";
await wizardView.querySelector("#wizard-edit-form").dispatch("submit");
const updatedIdCard = currentEnvelope.scene.allThings.find((t) => t.id === "id-card");
assert.equal(updatedIdCard?.ownerId, "player", "Editing carried item must preserve ownerId === 'player'");
assert.ok(
  currentEnvelope.scene.inventory.some((t) => t.id === "id-card"),
  "Editing carried item must keep it in scene.inventory"
);
assert.equal(updatedIdCard?.description, "Laminated VIP card with holographic seal.");

// Test Blog / Wiki world across Browse, Map 401 Drafts guard, and Wizard CRUD
currentEnvelope = await transport.selectWorld("blog-wiki");
currentSitemap = await transport.getSitemap();
currentBlueprint = await transport.getBlueprint("blog-wiki");
modesCtrl.resetSearchState();
await modesCtrl.setMode("browse");
assert.ok(browseContent.textContent.includes("Hello Racket World"));
const routeMapToggle = browseContent.querySelector("#browse-route-map-toggle-btn");
if (routeMapToggle) {
  await routeMapToggle.click();
}
const draftsBtn = browseSidebar.querySelectorAll("button").find((b) => b.dataset.roomId === "drafts-archive");
assert.ok(draftsBtn && draftsBtn.dataset.locked === "true");
await draftsBtn.click();
assert.equal(currentEnvelope.scene.room.id, "editorial-desk", "Drafts Archive must stay locked without Author Badge");

// Guest search must not leak unpublished /drafts records, and Browse Search 'Go to Route' 401 displays inline error inside resultsPanel
const blogSearchInput = browseContent.querySelector("#browse-search-input");
const blogSearchForm = browseContent.querySelector("#browse-search-form");
blogSearchInput.value = "Roadmap";
await blogSearchForm.dispatch("submit");
const guestDraftPanel = browseContent.querySelector(".browse-search-results");
assert.ok(guestDraftPanel, "Search results panel should render for guest Roadmap query");
assert.equal(
  guestDraftPanel.textContent.includes("WASM Bundle Roadmap"),
  false,
  "Guest search must not leak unpublished /drafts record WASM Bundle Roadmap"
);

blogSearchInput.value = "Rulebook";
await blogSearchForm.dispatch("submit");
const resultsPanel = browseContent.querySelector(".browse-search-results");
assert.ok(resultsPanel, "Search results panel should render for Rulebook query");
const goToRouteBtn = resultsPanel.querySelectorAll("button").find((b) => b.textContent === "Go to Route");
assert.ok(goToRouteBtn, "Cross-route search hit should include Go to Route button");
const origTravelTo = appBridge.travelTo;
appBridge.travelTo = async () => ({
  ok: false,
  status: 401,
  messages: ["Route locked (HTTP 401)."],
  scene: currentEnvelope.scene,
});
try {
  await goToRouteBtn.click();
} finally {
  appBridge.travelTo = origTravelTo;
}
assert.equal(currentEnvelope.scene.room.id, "editorial-desk");
const refreshedResults = browseContent.querySelector(".browse-search-results");
const inlineErr = refreshedResults?.querySelector(".dialog-error");
assert.ok(
  inlineErr && inlineErr.textContent.includes("401"),
  "Browse Search 'Go to Route' 401 refusal must display inline error in resultsPanel"
);
assert.ok(
  refreshedResults?.querySelector(".search-hit-card"),
  "Search hit cards should remain visible alongside inline 401 travel error"
);

await modesCtrl.setMode("wizard");
await wizardView.querySelector("#wizard-auth-btn").click();
assert.equal(currentEnvelope.scene.flags.authenticated, true);
wizardView.querySelector("#wizard-create-title").value = "Wave 10 Dispatch";
wizardView.querySelector("#wizard-create-slug").value = "wave-10-dispatch";
wizardView.querySelector("#wizard-create-body").value = "Live post created in Wizard mode.";
wizardView.querySelector("#wizard-create-published").checked = true;
await wizardView.querySelector("#wizard-create-form").dispatch("submit");
assert.ok(
  currentEnvelope.scene.allThings.some((t) => t.properties?.slug === "wave-10-dispatch" && t.properties?.published === true)
);

// Test Tiny LinkedIn world across Browse (clickable links), Map (Yellow Pages), and Wizard CRUD
currentEnvelope = await transport.selectWorld("tiny-linkedin");
currentSitemap = await transport.getSitemap();
currentBlueprint = await transport.getBlueprint("tiny-linkedin");
modesCtrl.resetSearchState();
await modesCtrl.setMode("browse");
const links = browseContent.querySelectorAll("a");
assert.ok(links.some((a) => a.getAttribute("href") === "https://hopper.example.org"));
assert.ok(links.some((a) => a.getAttribute("href") === "mailto:grace@hopper.example.org"));

// Verify Yellow Pages map & Tiny LinkedIn Wizard numeric Experience CRUD
mapCtrl.openModal(currentSitemap, getMapThemeForWorld("tiny-linkedin", currentEnvelope.scene));
assert.equal(mapTitle.textContent, "Yellow Pages");
mapCtrl.closeModal();

await modesCtrl.setMode("wizard");
const kindSel = wizardView.querySelector("#wizard-create-kind");
kindSel.value = "experience";
await kindSel.dispatch("change");
wizardView.querySelector("#wizard-create-role").value = "Principal Systems Architect";
wizardView.querySelector("#wizard-create-company").value = "Paren Labs";
wizardView.querySelector("#wizard-create-years").value = "12";
wizardView.querySelector("#wizard-create-skills").value = "Racket, SQLite, WebAuthn";
await wizardView.querySelector("#wizard-create-form").dispatch("submit");
assert.ok(
  currentEnvelope.scene.allThings.some(
    (t) => t.kind === "experience" && t.properties?.years === 12 && t.properties?.company === "Paren Labs"
  ),
  "Tiny LinkedIn Wizard should create Experience with numeric years"
);

// Verify Server-mode graceful fallback (disabled template switching + empty lslSource)
const serverTransport = { mode: "server", modeLabel: "NATIVE SERVER API", getWorldId: () => "tiny-linkedin" };
const origGetTransport = appBridge.getTransport;
const origGetBlueprint = appBridge.getBlueprint;
appBridge.getTransport = () => serverTransport;
appBridge.getBlueprint = () => ({ ...currentBlueprint, rules: [], relations: [], lslSource: "" });
modesCtrl.renderActiveMode();
assert.ok(
  wizardView.querySelector("#wizard-download-lsl-btn").disabled === true,
  "Download .lsl button must be disabled when server blueprint lslSource is empty"
);
assert.ok(
  wizardView.querySelectorAll(".template-btn").some((b) => b.disabled === true),
  "Non-active starter template buttons must be disabled in server mode"
);
appBridge.getTransport = origGetTransport;
appBridge.getBlueprint = origGetBlueprint;

// Verify dist/index.html & dist/style.css accessibility & relative path invariants
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, "../dist");
const indexHtml = fs.readFileSync(path.join(distDir, "index.html"), "utf8");
const styleEntryCss = fs.readFileSync(path.join(distDir, "style.css"), "utf8");
for (const subCss of ["tokens.css", "stage.css", "modes.css", "audio-tracker.css"]) {
  assert.ok(fs.existsSync(path.join(distDir, "styles", subCss)), `dist/styles/${subCss} must be bundled`);
}
const styleCss = [
  styleEntryCss,
  ...Array.from(styleEntryCss.matchAll(/@import\s+url\(\s*["'](\.\/styles\/[^"']+)["']\s*\)\s*;/g)).map((m) =>
    fs.readFileSync(path.join(distDir, m[1].replace(/^\.\//, "")), "utf8"),
  ),
].join("\n");

assert.equal((indexHtml.match(/<h1\b/g) || []).length, 1, "dist/index.html must contain exactly one <h1>");
assert.ok(indexHtml.includes('<meta name="lsl-edge-url" content="https://lsl.updraft.work">'));
assert.ok(indexHtml.includes('<meta name="lsl-sponsor-url" content="https://github.com/sponsors/e12e">'));
assert.ok(indexHtml.includes('id="header-sponsor-link"'));
assert.ok(indexHtml.includes('id="local-storage-banner"'));
assert.ok(indexHtml.includes('<nav class="mode-switcher" aria-label="Interface mode">'));
assert.ok(indexHtml.includes('<aside id="browse-sitemap-sidebar"'));
assert.ok(indexHtml.includes('id="auth-slot"'));
assert.ok(indexHtml.includes('<dialog id="auth-dialog"'));
assert.ok(indexHtml.includes('aria-labelledby="auth-dialog-title"'));
assert.ok(indexHtml.includes('aria-describedby="auth-dialog-desc"'));
assert.ok(indexHtml.includes('<label for="auth-handle">'));
assert.ok(indexHtml.includes('autocomplete="username webauthn"'));
assert.ok(indexHtml.includes('<label for="auth-display-name">'));
assert.equal((indexHtml.match(/aria-live="polite"/g) || []).length, 1, "Single centralized aria-live='polite' announcer");
assert.ok(!indexHtml.includes('<ol id="transcript" class="transcript-list" aria-live'));
assert.ok(styleCss.includes("prefers-reduced-motion: reduce"));
assert.ok(styleCss.includes("min-block-size: 44px"));
assert.match(styleCss, /\.field-checkbox\s+label\s*\{[^}]*min-block-size:\s*44px/);
assert.ok(fs.existsSync(path.join(distDir, "auth.js")), "dist/auth.js must be bundled");

// ===========================================================================
// 12. PR 26 Browser Passkey Client (auth.js), Fallbacks, Signal API & Publish
// ===========================================================================

// 12a. Pure Base64URL, AAGUID UX hint, and offline WebAuthn shim checks
{
  const sampleBytes = new Uint8Array([0, 1, 2, 254, 255, 42, 99]);
  const b64u = uint8ArrayToBase64Url(sampleBytes);
  assert.ok(!b64u.includes("+") && !b64u.includes("/") && !b64u.includes("="));
  assert.deepEqual(base64UrlToUint8Array(b64u), sampleBytes);

  // Build synthetic authData with AT bit (0x40) + iCloud Keychain AAGUID bytes at 37..52
  const authData = new Uint8Array(55);
  authData[32] = 0x41; // UP | AT
  const icloudHex = "fbfc3007154e4ecc8c0b6e02055707bd";
  for (let i = 0; i < 16; i += 1) {
    authData[37 + i] = Number.parseInt(icloudHex.slice(i * 2, i * 2 + 2), 16);
  }
  const aaguid = extractAaguidFromAuthData(authData);
  assert.equal(aaguid, "fbfc3007-154e-4ecc-8c0b-6e02055707bd");
  assert.equal(resolveAuthenticatorProviderHint(aaguid), "iCloud Keychain");
  assert.equal(PASSKEY_PROVIDER_HINTS[aaguid], "iCloud Keychain");

  // Without AT flag, extractAaguidFromAuthData returns null
  authData[32] = 0x01;
  assert.equal(extractAaguidFromAuthData(authData), null);

  // Undefined PublicKeyCredential handled cleanly
  assert.equal(ensureWebAuthnSupport(undefined).supported, false);

  // Bare PublicKeyCredential gets offline Baseline 2025 shims installed
  class ShimPKC {
    static async isConditionalMediationAvailable() {
      return true;
    }
    static async isUserVerifyingPlatformAuthenticatorAvailable() {
      return true;
    }
  }
  const support = ensureWebAuthnSupport(ShimPKC);
  assert.equal(support.supported, true);
  assert.equal(support.polyfilled, true);
  const caps = await ShimPKC.getClientCapabilities();
  assert.equal(caps.conditionalGet, true);
  assert.equal(caps.passkeyPlatformAuthenticator, true);

  const parsedCreate = ShimPKC.parseCreationOptionsFromJSON({
    challenge: uint8ArrayToBase64Url(new Uint8Array([10, 20, 30])),
    rp: { id: "edge.example.com", name: "LSL" },
    user: { id: uint8ArrayToBase64Url(new Uint8Array([1, 2, 3, 4])), name: "ada" },
    excludeCredentials: [{ id: uint8ArrayToBase64Url(new Uint8Array([9, 8])), type: "public-key" }],
  });
  assert.ok(parsedCreate.challenge instanceof Uint8Array);
  assert.ok(parsedCreate.user.id instanceof Uint8Array);
  assert.ok(parsedCreate.excludeCredentials[0].id instanceof Uint8Array);
  assert.equal(parsedCreate.rp.id, "edge.example.com");

  const parsedReq = ShimPKC.parseRequestOptionsFromJSON({
    challenge: uint8ArrayToBase64Url(new Uint8Array([7, 6, 5])),
    rpId: "edge.example.com",
    allowCredentials: [{ id: uint8ArrayToBase64Url(new Uint8Array([4, 3])), type: "public-key" }],
  });
  assert.ok(parsedReq.challenge instanceof Uint8Array);
  assert.ok(parsedReq.allowCredentials[0].id instanceof Uint8Array);

  const mockCred = new ShimPKC();
  mockCred.id = "cred-shim-1";
  mockCred.rawId = new Uint8Array([5, 6, 7]).buffer;
  mockCred.type = "public-key";
  mockCred.response = {
    clientDataJSON: new Uint8Array([1, 2]).buffer,
    authenticatorData: new Uint8Array([3, 4]).buffer,
    signature: new Uint8Array([5, 6]).buffer,
    userHandle: new Uint8Array([7, 8]).buffer,
  };
  const jsonCred = mockCred.toJSON();
  assert.equal(jsonCred.id, "cred-shim-1");
  assert.equal(typeof jsonCred.rawId, "string");
  assert.equal(typeof jsonCred.response.signature, "string");
}

// Helper to build a mock #auth-dialog tree matching index.html
function createMockAuthDialog(doc, edgeMetaUrl = "") {
  const dialog = doc.createElement("dialog");
  dialog.id = "auth-dialog";
  const closeBtn = doc.createElement("button");
  closeBtn.id = "auth-close-btn";
  const fallbackNotice = doc.createElement("div");
  fallbackNotice.id = "auth-fallback-notice";
  fallbackNotice.hidden = true;
  const form = doc.createElement("form");
  form.id = "auth-form";
  const handleInput = doc.createElement("input");
  handleInput.id = "auth-handle";
  const displayNameInput = doc.createElement("input");
  displayNameInput.id = "auth-display-name";
  const signInBtn = doc.createElement("button");
  signInBtn.id = "auth-signin-btn";
  const registerBtn = doc.createElement("button");
  registerBtn.id = "auth-register-btn";
  const statusEl = doc.createElement("p");
  statusEl.id = "auth-dialog-status";
  form.append(handleInput, displayNameInput, signInBtn, registerBtn);
  dialog.append(closeBtn, fallbackNotice, form, statusEl);

  const metaEl = doc.createElement("meta");
  metaEl.setAttribute("name", "lsl-edge-url");
  metaEl.setAttribute("content", edgeMetaUrl);
  const queryDoc = {
    createElement: (t) => doc.createElement(t),
    createElementNS: (ns, t) => doc.createElementNS(ns, t),
    querySelector(sel) {
      if (sel === 'meta[name="lsl-edge-url"]') {
        return metaEl;
      }
      return dialog.querySelector(sel);
    },
  };
  return { dialog, fallbackNotice, handleInput, displayNameInput, signInBtn, registerBtn, statusEl, queryDoc };
}

// 12b. Static sandbox (GitHub Pages / file: / 404 HTML / 501) graceful fallback
{
  assert.equal(isStaticSandboxOrigin({ protocol: "file:", hostname: "" }), true);
  assert.equal(isStaticSandboxOrigin({ protocol: "https:", hostname: "e12e.github.io" }), true);
  assert.equal(isStaticSandboxOrigin({ protocol: "https:", hostname: "lsl-edge.example.workers.dev" }), false);

  const { dialog, fallbackNotice, signInBtn, registerBtn, queryDoc } = createMockAuthDialog(
    mockDoc,
    "https://lsl-edge.example.workers.dev/",
  );
  assert.equal(getConfiguredEdgeUrl(queryDoc), "https://lsl-edge.example.workers.dev");

  const authSlot = mockDoc.createElement("div");
  authSlot.id = "auth-slot";
  const wizardPublishSlot = mockDoc.createElement("div");
  wizardPublishSlot.id = "wizard-publish-slot";

  let fetchCalls = 0;
  const pagesCtrl = createAuthController({
    slotEl: authSlot,
    dialogEl: dialog,
    doc: queryDoc,
    app: appBridge,
    locationObj: { protocol: "https:", hostname: "e12e.github.io" },
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error("Should not fetch /api/auth/me on github.io");
    },
  });
  const pagesState = await pagesCtrl.init();
  assert.equal(fetchCalls, 0, "github.io static sandbox must not emit guaranteed-404 auth probe");
  assert.equal(pagesState.edgeAvailable, false);
  assert.equal(pagesState.fallbackReason, "github-pages");
  assert.ok(authSlot.textContent.includes("Offline (Sandbox)"));
  assert.equal(fallbackNotice.hidden, false);
  assert.ok(fallbackNotice.textContent.includes("Cloudflare Workers + D1"));
  assert.equal(fallbackNotice.querySelector("a")?.getAttribute("href"), "https://lsl-edge.example.workers.dev");
  assert.equal(signInBtn.disabled, true);
  assert.equal(registerBtn.disabled, true);

  pagesCtrl.mountWizardPublish(wizardPublishSlot, { worldId: "tiny-linkedin" });
  assert.ok(wizardPublishSlot.querySelector("#wizard-publish-fallback"));

  // Non-static origin returning HTTP 404 HTML or 501 JSON degrades cleanly without throwing
  for (const [status, ctype, body] of [
    [404, "text/html", "<html>404</html>"],
    [501, "application/json", JSON.stringify({ ok: false })],
  ]) {
    const fallbackAuthSlot = mockDoc.createElement("div");
    const fallbackCtrl = createAuthController({
      slotEl: fallbackAuthSlot,
      dialogEl: createMockAuthDialog(mockDoc).dialog,
      doc: mockDoc,
      app: appBridge,
      locationObj: { protocol: "https:", hostname: "localhost" },
      fetchImpl: async () => ({
        ok: false,
        status,
        headers: { get: (h) => (h.toLowerCase() === "content-type" ? ctype : null) },
        json: async () => JSON.parse(body),
      }),
    });
    const st = await fallbackCtrl.init();
    assert.equal(st.edgeAvailable, false);
    assert.equal(st.fallbackReason, `http-${status}`);
  }
}

// 12c. Native WebAuthn flow, Conditional UI AbortController, server rpId,
//      segregated signalUnknownCredential, and Wizard Publishing across re-renders
{
  const {
    dialog,
    handleInput,
    displayNameInput,
    queryDoc,
  } = createMockAuthDialog(mockDoc);
  const authSlot = mockDoc.createElement("div");
  authSlot.id = "auth-slot";

  const SERVER_RP_ID = "edge-parent.example.com";
  const WINDOW_HOST = "sub.edge-parent.example.com"; // intentionally different from SERVER_RP_ID

  const serverSites = new Map();
  let serverSessionUser = null;
  let verifyLoginMode = "unknown"; // "unknown" | "ok"
  let verifyRegisterMode = "orphan"; // "orphan" | "ok"
  const apiCalls = [];
  const signalCalls = [];
  const credGetCalls = [];
  const credCreateCalls = [];

  class MockNativePKC {
    static async getClientCapabilities() {
      return { conditionalGet: true, passkeyPlatformAuthenticator: true };
    }
    static parseCreationOptionsFromJSON(json) {
      return {
        ...json,
        challenge: base64UrlToUint8Array(json.challenge),
        user: { ...json.user, id: base64UrlToUint8Array(json.user.id) },
      };
    }
    static parseRequestOptionsFromJSON(json) {
      return {
        ...json,
        challenge: base64UrlToUint8Array(json.challenge),
      };
    }
    static async signalUnknownCredential(arg) {
      signalCalls.push(arg);
    }
  }

  let nextGetBehavior = "pending"; // "pending" | "not_allowed" | "ok_unknown" | "ok_valid"
  let nextCreateBehavior = "invalid_state"; // "invalid_state" | "ok_orphan" | "ok_valid"

  const mockCredentialsApi = {
    async get(opts) {
      credGetCalls.push(opts);
      if (opts.mediation === "conditional") {
        // Stay pending until aborted via AbortController
        return new Promise((_resolve, reject) => {
          opts.signal?.addEventListener?.("abort", () => {
            const err = new Error("Aborted conditional mediation");
            err.name = "AbortError";
            reject(err);
          });
          if (opts.signal?.aborted) {
            const err = new Error("Aborted conditional mediation");
            err.name = "AbortError";
            reject(err);
          }
        });
      }
      if (nextGetBehavior === "not_allowed") {
        const err = new Error("User cancelled");
        err.name = "NotAllowedError";
        throw err;
      }
      const credId = nextGetBehavior === "ok_unknown" ? "cred-unknown-1" : "cred-ada-1";
      return {
        id: credId,
        rawId: new Uint8Array([1, 2, 3]),
        type: "public-key",
        toJSON() {
          return {
            id: credId,
            rawId: uint8ArrayToBase64Url(new Uint8Array([1, 2, 3])),
            type: "public-key",
            response: {
              clientDataJSON: "e30",
              authenticatorData: "AAAA",
              signature: "AQID",
              userHandle: null,
            },
            clientExtensionResults: {},
          };
        },
      };
    },
    async create(opts) {
      credCreateCalls.push(opts);
      if (nextCreateBehavior === "invalid_state") {
        const err = new Error("Credential already exists");
        err.name = "InvalidStateError";
        throw err;
      }
      const authData = new Uint8Array(55);
      authData[32] = 0x41;
      const icloudHex = "fbfc3007154e4ecc8c0b6e02055707bd";
      for (let i = 0; i < 16; i += 1) {
        authData[37 + i] = Number.parseInt(icloudHex.slice(i * 2, i * 2 + 2), 16);
      }
      const credId = nextCreateBehavior === "ok_orphan" ? "cred-orphan-1" : "cred-ada-1";
      return {
        id: credId,
        rawId: new Uint8Array([9, 8, 7]),
        type: "public-key",
        response: {
          getAuthenticatorData: () => authData,
          getTransports: () => ["internal"],
        },
        toJSON() {
          return {
            id: credId,
            rawId: uint8ArrayToBase64Url(new Uint8Array([9, 8, 7])),
            type: "public-key",
            response: {
              clientDataJSON: "e30",
              attestationObject: "AQID",
              transports: ["internal"],
            },
            clientExtensionResults: {},
          };
        },
      };
    },
  };

  const makeMockResp = (status, jsonBody) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (h.toLowerCase() === "content-type" ? "application/json" : null) },
    json: async () => jsonBody,
  });

  const mockEdgeFetch = async (url, opts = {}) => {
    const method = opts.method || "GET";
    const body = opts.body ? JSON.parse(opts.body) : null;
    apiCalls.push({ url: String(url), method, body });

    if (url === "./api/auth/me" && method === "GET") {
      return makeMockResp(200, {
        ok: true,
        status: 200,
        authenticated: Boolean(serverSessionUser),
        user: serverSessionUser,
      });
    }
    if (url === "./api/auth/login/options" && method === "POST") {
      return makeMockResp(200, {
        ok: true,
        status: 200,
        rpId: SERVER_RP_ID,
        challengeId: "chal-login-1",
        options: {
          challenge: uint8ArrayToBase64Url(new Uint8Array([1, 2, 3, 4])),
          rpId: SERVER_RP_ID,
          allowCredentials: [],
          userVerification: "preferred",
        },
      });
    }
    if (url === "./api/auth/login/verify" && method === "POST") {
      if (verifyLoginMode === "unknown") {
        return makeMockResp(404, {
          ok: false,
          status: 404,
          code: "UNKNOWN_CREDENTIAL",
          error: "Unknown passkey credential.",
        });
      }
      serverSessionUser = { id: "user-1", handle: "ada", displayName: "Ada Lovelace" };
      return makeMockResp(200, {
        ok: true,
        status: 200,
        verified: true,
        user: serverSessionUser,
        credentialId: body.response.id,
      });
    }
    if (url === "./api/auth/register/options" && method === "POST") {
      return makeMockResp(200, {
        ok: true,
        status: 200,
        rpId: SERVER_RP_ID,
        challengeId: "chal-reg-1",
        options: {
          challenge: uint8ArrayToBase64Url(new Uint8Array([5, 6, 7, 8])),
          rp: { id: SERVER_RP_ID, name: "Leisure Suit Laravel Edge" },
          user: {
            id: uint8ArrayToBase64Url(new Uint8Array([11, 12])),
            name: body.handle,
            displayName: body.displayName,
          },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }],
          authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "preferred" },
        },
      });
    }
    if (url === "./api/auth/register/verify" && method === "POST") {
      if (verifyRegisterMode === "orphan") {
        return makeMockResp(400, { ok: false, status: 400, error: "Challenge mismatch" });
      }
      serverSessionUser = { id: "user-1", handle: "ada", displayName: "Ada Lovelace" };
      return makeMockResp(200, {
        ok: true,
        status: 200,
        verified: true,
        user: serverSessionUser,
        credentialId: body.response.id,
      });
    }
    if (url === "./api/auth/logout" && method === "POST") {
      serverSessionUser = null;
      return makeMockResp(200, { ok: true, status: 200, authenticated: false, user: null });
    }
    if (url === "./api/sites" && method === "GET") {
      return makeMockResp(200, { ok: true, status: 200, sites: Array.from(serverSites.values()) });
    }
    if (url === "./api/sites" && method === "POST") {
      if (serverSites.has(body.slug)) {
        return makeMockResp(409, { ok: false, status: 409, error: "Slug exists" });
      }
      const site = {
        id: `site-${body.slug}`,
        ownerUserId: serverSessionUser.id,
        slug: body.slug,
        title: body.title,
        worldTemplate: body.world_template,
        published: Boolean(body.published),
        state: body.state_json,
      };
      serverSites.set(body.slug, site);
      return makeMockResp(201, { ok: true, status: 201, site });
    }
    if (url.startsWith("./api/sites/") && url.endsWith("/action") && method === "PUT") {
      const slug = decodeURIComponent(url.slice("./api/sites/".length, -"/action".length));
      const existing = serverSites.get(slug);
      if (!existing) {
        return makeMockResp(404, { ok: false, status: 404, error: "Not found" });
      }
      const updated = {
        ...existing,
        title: body.title ?? existing.title,
        worldTemplate: body.world_template ?? existing.worldTemplate,
        published: typeof body.published === "boolean" ? body.published : existing.published,
        state: body.state_json ?? existing.state,
      };
      serverSites.set(slug, updated);
      return makeMockResp(200, { ok: true, status: 200, site: updated, state: updated.state });
    }
    return makeMockResp(404, { ok: false, status: 404 });
  };

  const authCtrl = createAuthController({
    slotEl: authSlot,
    dialogEl: dialog,
    doc: queryDoc,
    app: appBridge,
    fetchImpl: mockEdgeFetch,
    publicKeyCredential: MockNativePKC,
    credentialsApi: mockCredentialsApi,
    locationObj: { protocol: "https:", hostname: WINDOW_HOST },
  });

  wizardRenderHook = (slot, ctx) => authCtrl.mountWizardPublish(slot, ctx);

  // Init probes /api/auth/me and arms Conditional UI
  const initState = await authCtrl.init();
  assert.equal(initState.edgeAvailable, true);
  assert.equal(initState.authenticated, false);
  assert.equal(credGetCalls.length, 1);
  assert.equal(credGetCalls[0].mediation, "conditional");
  const conditionalSignal = credGetCalls[0].signal;
  assert.equal(conditionalSignal.aborted, false);

  // Explicit sign-in NotAllowedError aborts Conditional UI and NEVER calls signalUnknownCredential
  nextGetBehavior = "not_allowed";
  authCtrl.openDialog();
  const cancelledRes = await authCtrl.signInWithPasskey();
  assert.equal(cancelledRes.cancelled, true);
  assert.equal(conditionalSignal.aborted, true, "Explicit sign-in must abort prior Conditional UI");
  assert.equal(signalCalls.length, 0, "NotAllowedError must NOT trigger signalUnknownCredential");
  // Wait a microtask for Conditional UI re-arm while dialog is open
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(credGetCalls.length >= 2 && credGetCalls.at(-1).mediation === "conditional", "Cancelled sign-in with open dialog must re-arm Conditional UI");

  // Explicit sign-in 404 UNKNOWN_CREDENTIAL invokes signalUnknownCredential with server rpId (NOT WINDOW_HOST)
  nextGetBehavior = "ok_unknown";
  verifyLoginMode = "unknown";
  const unknownRes = await authCtrl.signInWithPasskey();
  assert.equal(unknownRes.status, 404);
  assert.equal(signalCalls.length, 1);
  assert.deepEqual(signalCalls[0], { rpId: SERVER_RP_ID, credentialId: "cred-unknown-1" });
  assert.notEqual(signalCalls[0].rpId, WINDOW_HOST);

  // Registration InvalidStateError does NOT invoke signalUnknownCredential
  nextCreateBehavior = "invalid_state";
  const dupRes = await authCtrl.registerPasskey({ handle: "ada", displayName: "Ada" });
  assert.equal(dupRes.ok, false);
  assert.equal(signalCalls.length, 1);

  // Registration orphaned verification failure invokes signalUnknownCredential with server rpId
  nextCreateBehavior = "ok_orphan";
  verifyRegisterMode = "orphan";
  const orphanRes = await authCtrl.registerPasskey({ handle: "ada", displayName: "Ada" });
  assert.equal(orphanRes.ok, false);
  assert.equal(orphanRes.orphanedSignaled, true);
  assert.equal(signalCalls.length, 2);
  assert.deepEqual(signalCalls[1], { rpId: SERVER_RP_ID, credentialId: "cred-orphan-1" });

  // Successful registration via dialog form submit + AAGUID provider hint
  nextCreateBehavior = "ok_valid";
  verifyRegisterMode = "ok";
  handleInput.value = "ada";
  displayNameInput.value = "Ada Lovelace";
  await dialog.querySelector("#auth-form").dispatch("submit");
  const authedState = authCtrl.getState();
  assert.equal(authedState.authenticated, true);
  assert.equal(authedState.user.handle, "ada");
  assert.equal(dialog.open, false);
  assert.equal(authSlot.querySelector("#auth-user-badge")?.textContent, "@ada");

  // Wizard Publish drawer: POST ./api/sites, survive renderActiveMode() re-renders, then PUT ./api/sites/:slug/action
  await modesCtrl.setMode("wizard");
  const slugInput = wizardView.querySelector("#wizard-publish-slug");
  assert.ok(slugInput, "Authenticated user must see #wizard-publish-slug");
  slugInput.value = "my-tiny-linkedin";
  await slugInput.dispatch("input");
  await wizardView.querySelector("#wizard-publish-form").dispatch("submit");

  assert.ok(
    apiCalls.some((c) => c.url === "./api/sites" && c.method === "POST" && c.body.slug === "my-tiny-linkedin" && c.body.state_json?.currentRoom),
    "First publish must POST ./api/sites with state_json"
  );
  const pubLink = wizardView.querySelector("#wizard-publish-link");
  assert.equal(pubLink?.getAttribute("href") || pubLink?.href, "./u/ada/my-tiny-linkedin");

  // Re-render Wizard view (destroying & recreating #wizard-publish-slot) -> publish state must persist!
  modesCtrl.renderActiveMode();
  assert.equal(wizardView.querySelector("#wizard-publish-slug")?.value, "my-tiny-linkedin");
  assert.equal(
    wizardView.querySelector("#wizard-publish-link")?.getAttribute("href") || wizardView.querySelector("#wizard-publish-link")?.href,
    "./u/ada/my-tiny-linkedin",
  );
  assert.equal(wizardView.querySelector("#wizard-publish-btn")?.textContent, "Update Published Site");

  // Second submit updates existing site via PUT ./api/sites/my-tiny-linkedin/action
  await wizardView.querySelector("#wizard-publish-form").dispatch("submit");
  assert.ok(
    apiCalls.some((c) => c.url === "./api/sites/my-tiny-linkedin/action" && c.method === "PUT"),
    "Updating existing slug must PUT ./api/sites/:slug/action"
  );

  // Guard exportState() without currentRoom cleanly
  const origGetTransportForPub = appBridge.getTransport;
  appBridge.getTransport = () => ({ mode: "server", exportState: async () => ({ format: "lsl-server-scene-snapshot" }) });
  const badPubRes = await authCtrl.publishCurrentSite();
  assert.equal(badPubRes.ok, false);
  assert.equal(badPubRes.status, 400);
  appBridge.getTransport = origGetTransportForPub;

  // Sign out clears session & updates both #auth-slot and #wizard-publish-slot
  await authCtrl.signOut();
  assert.equal(authCtrl.getState().authenticated, false);
  assert.ok(authSlot.querySelector("#auth-open-btn"));
  assert.ok(wizardView.querySelector("#wizard-publish-signin-btn"));

  // Explicit sign-in succeeding returns authenticated user and restores sites
  nextGetBehavior = "ok_valid";
  verifyLoginMode = "ok";
  const okLoginRes = await authCtrl.signInWithPasskey();
  assert.equal(okLoginRes.ok, true);
  assert.equal(authCtrl.getState().authenticated, true);
  assert.equal(authCtrl.getState().user.handle, "ada");
}

// 12d. PR 26 Iteration 2 Regression Tests (async races, malformed options, frozen PKC, URL validation, world switch)
{
  const makeResp = (status, jsonBody) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (h.toLowerCase() === "content-type" ? "application/json" : null) },
    json: async () => jsonBody,
  });

  // (1) PUBLISH_SIGNOUT_CRASH & (4) PUBLISH_CONCURRENT_DOUBLE_SUBMIT
  {
    const { dialog, queryDoc } = createMockAuthDialog(mockDoc);
    const authSlot = mockDoc.createElement("div");
    const wizardSlot = mockDoc.createElement("div");

    let resolveExport;
    let exportCalls = 0;
    let resolvePublishFetch;
    let postSiteCount = 0;

    const fakeApp = {
      getWorldId: () => "tiny-linkedin",
      getScene: () => ({ title: "Tiny LinkedIn" }),
      getTransport: () => ({
        exportState: async () => {
          exportCalls += 1;
          return new Promise((resolve) => {
            resolveExport = resolve;
          });
        },
      }),
      announce() {},
    };

    const raceFetch = async (url, opts = {}) => {
      const method = opts.method || "GET";
      if (url === "./api/auth/me" && method === "GET") {
        return makeResp(200, {
          ok: true,
          status: 200,
          authenticated: true,
          user: { id: "u1", handle: "ada", displayName: "Ada" },
        });
      }
      if (url === "./api/sites" && method === "GET") {
        return makeResp(200, { ok: true, status: 200, sites: [] });
      }
      if (url === "./api/sites" && method === "POST") {
        postSiteCount += 1;
        return new Promise((resolve) => {
          resolvePublishFetch = resolve;
        });
      }
      if (url === "./api/auth/logout" && method === "POST") {
        return makeResp(200, { ok: true, status: 200, authenticated: false, user: null });
      }
      return makeResp(404, { ok: false, status: 404 });
    };

    const ctrl = createAuthController({
      slotEl: authSlot,
      dialogEl: dialog,
      doc: queryDoc,
      app: fakeApp,
      fetchImpl: raceFetch,
      locationObj: { protocol: "https:", hostname: "edge.example.com" },
    });
    await ctrl.init();
    ctrl.mountWizardPublish(wizardSlot, { worldId: "tiny-linkedin" });

    // Concurrent double submit while exportState() is suspended -> second rejected with 409, only 1 POST
    const p1 = ctrl.publishCurrentSite();
    const p2 = ctrl.publishCurrentSite();
    const p2Res = await p2;
    assert.equal(p2Res.ok, false);
    assert.equal(p2Res.status, 409, "Concurrent double-submit must return 409");
    assert.equal(exportCalls, 1, "Second concurrent publish must not call exportState()");

    resolveExport({ worldId: "tiny-linkedin", currentRoom: "lobby", things: [] });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(postSiteCount, 1, "Only one POST ./api/sites must be issued");

    // Sign out while POST ./api/sites is still suspended -> must NOT crash reading user.handle
    const signOutPromise = ctrl.signOut();
    resolvePublishFetch(
      makeResp(201, {
        ok: true,
        status: 201,
        site: { slug: "tiny-linkedin", title: "Tiny LinkedIn", worldTemplate: "tiny-linkedin", published: true },
      }),
    );
    const [p1Res] = await Promise.all([p1, signOutPromise]);
    assert.equal(p1Res.ok, false);
    assert.equal(p1Res.status, 401, "In-flight publish invalidated by signOut must return 401 cleanly");
    assert.equal(ctrl.getState().authenticated, false);
    assert.equal(ctrl.getState().publish.busy, false);
    assert.equal(ctrl.getState().publish.publishedUrl, "");
  }

  // (2) CONDITIONAL_UI_RACE_WITH_EXPLICIT_SIGNIN
  {
    const { dialog, queryDoc } = createMockAuthDialog(mockDoc);
    const authSlot = mockDoc.createElement("div");
    const capResolvers = [];
    const getCalls = [];

    class RacePKC {
      static getClientCapabilities() {
        return new Promise((resolve) => {
          capResolvers.push(resolve);
        });
      }
      static parseRequestOptionsFromJSON(json) {
        return { ...json, challenge: base64UrlToUint8Array(json.challenge) };
      }
    }

    const mockCreds = {
      async get(opts) {
        getCalls.push(opts);
        return {
          id: "cred-race-1",
          rawId: new Uint8Array([1, 2]),
          type: "public-key",
          toJSON() {
            return {
              id: "cred-race-1",
              rawId: "AQI",
              type: "public-key",
              response: { clientDataJSON: "e30", authenticatorData: "AAAA", signature: "AQID", userHandle: null },
              clientExtensionResults: {},
            };
          },
        };
      },
      async create() {
        return null;
      },
    };

    const ctrl = createAuthController({
      slotEl: authSlot,
      dialogEl: dialog,
      doc: queryDoc,
      app: appBridge,
      publicKeyCredential: RacePKC,
      credentialsApi: mockCreds,
      locationObj: { protocol: "https:", hostname: "edge.example.com" },
      fetchImpl: async (url) => {
        if (url === "./api/auth/me") {
          return makeResp(200, { ok: true, status: 200, authenticated: false, user: null });
        }
        if (url === "./api/auth/login/options") {
          return makeResp(200, {
            ok: true,
            status: 200,
            rpId: "edge.example.com",
            challengeId: "c-race",
            options: { challenge: "AQID", rpId: "edge.example.com" },
          });
        }
        if (url === "./api/auth/login/verify") {
          return makeResp(200, {
            ok: true,
            status: 200,
            verified: true,
            user: { id: "u1", handle: "ada", displayName: "Ada" },
          });
        }
        if (url === "./api/sites") {
          return makeResp(200, { ok: true, status: 200, sites: [] });
        }
        return makeResp(404, { ok: false, status: 404 });
      },
    });

    // Probe session first without calling init()'s checkCapabilities
    await ctrl.probeSession();
    const condPromise = ctrl.initializeConditionalAutofill();
    const loginPromise = ctrl.signInWithPasskey();
    // Resolve deferred capabilities after explicit sign-in has already begun
    assert.equal(capResolvers.length, 2, "Both conditional and explicit ceremonies should have awaited capabilities");
    for (const resolve of capResolvers) {
      resolve({ conditionalGet: true, passkeyPlatformAuthenticator: true });
    }

    const [condStarted, loginRes] = await Promise.all([condPromise, loginPromise]);
    assert.equal(condStarted, false, "Pending Conditional UI must abort cleanly when explicit sign-in starts");
    assert.equal(loginRes.ok, true);
    assert.ok(
      getCalls.every((c) => c.mediation !== "conditional"),
      "Conditional credentials.get must NOT fire after explicit sign-in started",
    );
  }

  // (3) PARSE_REQUEST_OPTIONS_UNCAUGHT, PARSE_CREATION_OPTIONS_UNCAUGHT, and getAuthenticatorData() throw
  {
    const { dialog, statusEl, queryDoc } = createMockAuthDialog(mockDoc);
    const authSlot = mockDoc.createElement("div");
    const signalCalls = [];
    let throwOnGetAuthData = false;

    class BadParsePKC {
      static async getClientCapabilities() {
        return { conditionalGet: true, passkeyPlatformAuthenticator: true };
      }
      static parseRequestOptionsFromJSON() {
        throw new SyntaxError("Bad base64url in request options");
      }
      static parseCreationOptionsFromJSON() {
        throw new SyntaxError("Bad base64url in creation options");
      }
      static async signalUnknownCredential(arg) {
        signalCalls.push(arg);
      }
    }

    const ctrl = createAuthController({
      slotEl: authSlot,
      dialogEl: dialog,
      doc: queryDoc,
      app: appBridge,
      publicKeyCredential: BadParsePKC,
      credentialsApi: {
        async get() {
          throw new Error("Should not reach credentials.get on bad options");
        },
        async create() {
          return {
            id: "cred-authdata-err",
            rawId: new Uint8Array([1, 2]),
            type: "public-key",
            response: {
              getAuthenticatorData() {
                if (throwOnGetAuthData) {
                  throw new Error("Malformed authData");
                }
                return new Uint8Array(0);
              },
            },
            toJSON() {
              return {
                id: "cred-authdata-err",
                rawId: "AQI",
                type: "public-key",
                response: { clientDataJSON: "e30", attestationObject: "AQID" },
                clientExtensionResults: {},
              };
            },
          };
        },
      },
      locationObj: { protocol: "https:", hostname: "edge.example.com" },
      fetchImpl: async (url) => {
        if (url === "./api/auth/me") {
          return makeResp(200, { ok: true, status: 200, authenticated: false, user: null });
        }
        if (url === "./api/auth/login/options") {
          return makeResp(200, { ok: true, status: 200, rpId: "edge.example.com", challengeId: "c1", options: { challenge: "!!!" } });
        }
        if (url === "./api/auth/register/options") {
          return makeResp(200, { ok: true, status: 200, rpId: "edge.example.com", challengeId: "c2", options: { challenge: "!!!" } });
        }
        if (url === "./api/auth/register/verify") {
          return makeResp(200, { ok: true, status: 200, verified: true, user: { id: "u2", handle: "grace", displayName: "Grace" } });
        }
        if (url === "./api/sites") {
          return makeResp(200, { ok: true, status: 200, sites: [] });
        }
        return makeResp(404, { ok: false, status: 404 });
      },
    });

    await ctrl.probeSession();
    const condRes = await ctrl.initializeConditionalAutofill();
    assert.equal(condRes, false, "initializeConditionalAutofill must catch parseRequestOptionsFromJSON error");

    const loginErrRes = await ctrl.signInWithPasskey();
    assert.equal(loginErrRes.ok, false, "signInWithPasskey must return { ok: false } instead of rejecting");
    assert.ok(statusEl.textContent.includes("Bad base64url"));
    assert.equal(signalCalls.length, 0, "Parse error must NOT invoke signalUnknownCredential");

    const regErrRes = await ctrl.registerPasskey({ handle: "grace", displayName: "Grace" });
    assert.equal(regErrRes.ok, false, "registerPasskey must return { ok: false } instead of rejecting");
    assert.ok(statusEl.textContent.includes("Bad base64url"));
    assert.equal(signalCalls.length, 0);

    // Also test getAuthenticatorData() throwing during registration
    BadParsePKC.parseCreationOptionsFromJSON = (json) => ({ ...json, challenge: new Uint8Array([1, 2]) });
    throwOnGetAuthData = true;
    const regAuthDataErrRes = await ctrl.registerPasskey({ handle: "grace", displayName: "Grace" });
    assert.equal(regAuthDataErrRes.ok, true, "Throwing getAuthenticatorData() must not crash registration");
    assert.equal(regAuthDataErrRes.aaguid, null);
  }

  // (5) WEBAUTHN_FROZEN_PKC_THROWS & (6) EXPLICIT_EDGE_URL_UNVALIDATED
  {
    const FrozenPKC = Object.freeze(function FrozenPKC() {});
    const frozenSupport = ensureWebAuthnSupport(FrozenPKC);
    assert.equal(frozenSupport.supported, true, "ensureWebAuthnSupport must not throw on frozen PublicKeyCredential");

    const FullyFrozenPKC = Object.freeze(function FullyFrozenPKC() {});
    Object.freeze(FullyFrozenPKC.prototype);
    const fullyFrozenSupport = ensureWebAuthnSupport(FullyFrozenPKC);
    assert.equal(fullyFrozenSupport.supported, true, "ensureWebAuthnSupport must not throw when both PKC and prototype are frozen");
    assert.equal(fullyFrozenSupport.polyfilled, false);

    assert.equal(sanitizeEdgeUrl("javascript:alert(1)"), "");
    assert.equal(sanitizeEdgeUrl("JAVASCRIPT:alert(1)"), "");
    assert.equal(sanitizeEdgeUrl("data:text/html,xss"), "");
    assert.equal(sanitizeEdgeUrl("vbscript:msgbox(1)"), "");
    assert.equal(sanitizeEdgeUrl("http://evil.example.com"), "");
    assert.equal(sanitizeEdgeUrl("http://localhost.evil.com"), "");
    assert.equal(sanitizeEdgeUrl("//evil.com"), "");
    assert.equal(sanitizeEdgeUrl("https://"), "");
    assert.equal(sanitizeEdgeUrl("https://lsl-edge.example.workers.dev/"), "https://lsl-edge.example.workers.dev");

    const { dialog, fallbackNotice, queryDoc } = createMockAuthDialog(mockDoc);
    const authSlot = mockDoc.createElement("div");
    const badUrlCtrl = createAuthController({
      slotEl: authSlot,
      dialogEl: dialog,
      doc: queryDoc,
      app: appBridge,
      edgeUrl: "javascript:alert(document.domain)",
      publicKeyCredential: FrozenPKC,
      locationObj: { protocol: "https:", hostname: "e12e.github.io" },
    });
    const st = await badUrlCtrl.init();
    assert.equal(st.edgeUrl, "", "Invalid explicit edgeUrl must be sanitized to empty string");
    assert.equal(fallbackNotice.querySelector("a"), null, "Sanitized invalid edgeUrl must not render <a> link");
  }

  // (7) World switch clears publishedUrl when slug is not dirty
  {
    const { dialog, queryDoc } = createMockAuthDialog(mockDoc);
    const authSlot = mockDoc.createElement("div");
    const wizardSlot = mockDoc.createElement("div");
    let currentWorld = "tiny-linkedin";

    const fakeApp = {
      getWorldId: () => currentWorld,
      getScene: () => ({ title: currentWorld }),
      getTransport: () => ({
        exportState: async () => ({ worldId: currentWorld, currentRoom: "lobby", things: [] }),
      }),
      announce() {},
    };

    const ctrl = createAuthController({
      slotEl: authSlot,
      dialogEl: dialog,
      doc: queryDoc,
      app: fakeApp,
      locationObj: { protocol: "https:", hostname: "edge.example.com" },
      fetchImpl: async (url, opts = {}) => {
        if (url === "./api/auth/me") {
          return makeResp(200, { ok: true, status: 200, authenticated: true, user: { id: "u1", handle: "ada" } });
        }
        if (url === "./api/sites" && (!opts.method || opts.method === "GET")) {
          return makeResp(200, { ok: true, status: 200, sites: [] });
        }
        if (url === "./api/sites" && opts.method === "POST") {
          const body = JSON.parse(opts.body);
          return makeResp(201, {
            ok: true,
            status: 201,
            site: { slug: body.slug, title: body.title, worldTemplate: body.world_template, published: true },
          });
        }
        return makeResp(404, { ok: false, status: 404 });
      },
    });
    await ctrl.init();
    ctrl.mountWizardPublish(wizardSlot, { worldId: "tiny-linkedin" });
    const pubOk = await ctrl.publishCurrentSite();
    assert.equal(pubOk.ok, true);
    assert.equal(ctrl.getState().publish.publishedUrl, "./u/ada/tiny-linkedin");

    // Switch world -> publishedUrl and statusText should clear for the new world
    currentWorld = "blog-wiki";
    ctrl.mountWizardPublish(wizardSlot, { worldId: "blog-wiki" });
    assert.equal(ctrl.getState().publish.slug, "blog-wiki");
    assert.equal(ctrl.getState().publish.publishedUrl, "");
  }
}

// 12e. PR 26 Iteration 3 Regression Tests (7 Challenger async races + world-switch header link)
{
  const makeResp = (status, jsonBody) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (h.toLowerCase() === "content-type" ? "application/json" : null) },
    json: async () => jsonBody,
  });

  // (1) CONCURRENT_CEREMONY_OVERLAP & (2) CEREMONY_FIRES_AFTER_DIALOG_CLOSE
  {
    const { dialog, queryDoc } = createMockAuthDialog(mockDoc);
    const authSlot = mockDoc.createElement("div");
    let capResolvers = [];
    let getCalls = 0;
    let createCalls = 0;
    let loginOptCalls = 0;
    let regOptCalls = 0;
    let activeWebAuthn = 0;
    let maxConcurrentWebAuthn = 0;

    class DeferredCapPKC {
      static getClientCapabilities() {
        return new Promise((resolve) => {
          capResolvers.push(resolve);
        });
      }
      static parseRequestOptionsFromJSON(json) {
        return { ...json, challenge: base64UrlToUint8Array(json.challenge) };
      }
      static parseCreationOptionsFromJSON(json) {
        return {
          ...json,
          challenge: base64UrlToUint8Array(json.challenge),
          user: { ...json.user, id: base64UrlToUint8Array(json.user.id) },
        };
      }
    }

    const trackedCreds = {
      async get() {
        getCalls += 1;
        activeWebAuthn += 1;
        maxConcurrentWebAuthn = Math.max(maxConcurrentWebAuthn, activeWebAuthn);
        await new Promise((r) => setTimeout(r, 5));
        activeWebAuthn -= 1;
        return {
          id: "cred-login-1",
          rawId: new Uint8Array([1, 2]),
          type: "public-key",
          toJSON() {
            return {
              id: "cred-login-1",
              rawId: "AQI",
              type: "public-key",
              response: { clientDataJSON: "e30", authenticatorData: "AAAA", signature: "AQID", userHandle: null },
              clientExtensionResults: {},
            };
          },
        };
      },
      async create() {
        createCalls += 1;
        activeWebAuthn += 1;
        maxConcurrentWebAuthn = Math.max(maxConcurrentWebAuthn, activeWebAuthn);
        await new Promise((r) => setTimeout(r, 5));
        activeWebAuthn -= 1;
        return {
          id: "cred-reg-1",
          rawId: new Uint8Array([3, 4]),
          type: "public-key",
          toJSON() {
            return {
              id: "cred-reg-1",
              rawId: "AwQ",
              type: "public-key",
              response: { clientDataJSON: "e30", attestationObject: "AQID" },
              clientExtensionResults: {},
            };
          },
        };
      },
    };

    const ctrl = createAuthController({
      slotEl: authSlot,
      dialogEl: dialog,
      doc: queryDoc,
      app: appBridge,
      publicKeyCredential: DeferredCapPKC,
      credentialsApi: trackedCreds,
      locationObj: { protocol: "https:", hostname: "edge.example.com" },
      fetchImpl: async (url) => {
        if (url === "./api/auth/me") {
          return makeResp(200, { ok: true, status: 200, authenticated: false, user: null });
        }
        if (url === "./api/auth/login/options") {
          loginOptCalls += 1;
          return makeResp(200, { ok: true, status: 200, rpId: "edge.example.com", challengeId: "c1", options: { challenge: "AQID" } });
        }
        if (url === "./api/auth/login/verify") {
          return makeResp(200, { ok: true, status: 200, verified: true, user: { id: "u1", handle: "ada" } });
        }
        if (url === "./api/auth/register/options") {
          regOptCalls += 1;
          return makeResp(200, {
            ok: true,
            status: 200,
            rpId: "edge.example.com",
            challengeId: "c2",
            options: { challenge: "AQID", rp: { id: "edge.example.com", name: "LSL" }, user: { id: "AQI", name: "ada", displayName: "Ada" } },
          });
        }
        if (url === "./api/auth/register/verify") {
          return makeResp(200, { ok: true, status: 200, verified: true, user: { id: "u1", handle: "ada" } });
        }
        if (url === "./api/sites") {
          return makeResp(200, { ok: true, status: 200, sites: [] });
        }
        return makeResp(404, { ok: false, status: 404 });
      },
    });

    const initP = ctrl.init();
    assert.equal(capResolvers.length, 1);
    capResolvers.splice(0).forEach((r) => r({ conditionalGet: false, passkeyPlatformAuthenticator: true }));
    await initP;

    // (1) CONCURRENT_CEREMONY_OVERLAP: signInWithPasskey + registerPasskey while checkCapabilities() is pending
    const signInP = ctrl.signInWithPasskey();
    const regP = ctrl.registerPasskey({ handle: "ada", displayName: "Ada" });
    assert.equal(capResolvers.length, 2);
    capResolvers.forEach((r) => r({ conditionalGet: false, passkeyPlatformAuthenticator: true }));
    capResolvers = [];

    const [signInRes, regRes] = await Promise.all([signInP, regP]);
    assert.equal(signInRes.ok, false);
    assert.equal(signInRes.cancelled, true, "Superseded signInWithPasskey must return cancelled: true");
    assert.equal(regRes.ok, true, "Superseding registerPasskey must succeed");
    assert.equal(getCalls, 0, "Superseded signInWithPasskey must never invoke credentials.get");
    assert.equal(createCalls, 1, "Only winning ceremony must invoke credentials.create");
    assert.equal(maxConcurrentWebAuthn, 1, "At most 1 WebAuthn ceremony may run concurrently");

    // Sign out for dialog-close test
    await ctrl.signOut();
    getCalls = 0;
    createCalls = 0;
    loginOptCalls = 0;
    regOptCalls = 0;

    // (2) CEREMONY_FIRES_AFTER_DIALOG_CLOSE: close dialog while checkCapabilities() is pending
    capResolvers.splice(0).forEach((r) => r({ conditionalGet: false, passkeyPlatformAuthenticator: true }));
    await new Promise((r) => setTimeout(r, 0));

    ctrl.openDialog();
    const pLoginAfterClose = ctrl.signInWithPasskey();
    assert.ok(capResolvers.length >= 1, "checkCapabilities() must be pending");
    await dialog.querySelector("#auth-close-btn").dispatch("click");
    capResolvers.splice(0).forEach((r) => r({ conditionalGet: false, passkeyPlatformAuthenticator: true }));
    const closedLoginRes = await pLoginAfterClose;
    assert.equal(closedLoginRes.ok, false);
    assert.equal(closedLoginRes.cancelled, true, "signInWithPasskey after dialog close must return cancelled: true");
    assert.equal(loginOptCalls, 0, "Aborted ceremony must not fetch login options after dialog close");
    assert.equal(getCalls, 0, "Aborted ceremony must not invoke credentials.get after dialog close");

    ctrl.openDialog();
    const pRegAfterClose = ctrl.registerPasskey({ handle: "ada", displayName: "Ada" });
    assert.ok(capResolvers.length >= 1, "checkCapabilities() must be pending");
    await dialog.querySelector("#auth-close-btn").dispatch("click");
    capResolvers.splice(0).forEach((r) => r({ conditionalGet: false, passkeyPlatformAuthenticator: true }));
    const closedRegRes = await pRegAfterClose;
    assert.equal(closedRegRes.ok, false);
    assert.equal(closedRegRes.cancelled, true, "registerPasskey after dialog close must return cancelled: true");
    assert.equal(regOptCalls, 0, "Aborted ceremony must not fetch register options after dialog close");
    assert.equal(createCalls, 0, "Aborted ceremony must not invoke credentials.create after dialog close");
  }

  // (3) REGISTER_VERIFY_RELOGS_AFTER_SIGNOUT & login verify symmetry
  {
    const { dialog, queryDoc } = createMockAuthDialog(mockDoc);
    const authSlot = mockDoc.createElement("div");
    const signalCalls = [];
    let resolveRegVerify;
    let resolveLoginVerify;

    class FastPKC {
      static async getClientCapabilities() {
        return { conditionalGet: false, passkeyPlatformAuthenticator: true };
      }
      static parseRequestOptionsFromJSON(json) {
        return { ...json, challenge: base64UrlToUint8Array(json.challenge) };
      }
      static parseCreationOptionsFromJSON(json) {
        return {
          ...json,
          challenge: base64UrlToUint8Array(json.challenge),
          user: { ...json.user, id: base64UrlToUint8Array(json.user.id) },
        };
      }
      static async signalUnknownCredential(arg) {
        signalCalls.push(arg);
      }
    }

    const ctrl = createAuthController({
      slotEl: authSlot,
      dialogEl: dialog,
      doc: queryDoc,
      app: appBridge,
      publicKeyCredential: FastPKC,
      credentialsApi: {
        async get() {
          return {
            id: "cred-l1",
            rawId: new Uint8Array([1]),
            type: "public-key",
            toJSON() {
              return { id: "cred-l1", rawId: "AQ", type: "public-key", response: { clientDataJSON: "e30", authenticatorData: "AAAA", signature: "AQ" }, clientExtensionResults: {} };
            },
          };
        },
        async create() {
          return {
            id: "cred-r1",
            rawId: new Uint8Array([2]),
            type: "public-key",
            toJSON() {
              return { id: "cred-r1", rawId: "Ag", type: "public-key", response: { clientDataJSON: "e30", attestationObject: "AQ" }, clientExtensionResults: {} };
            },
          };
        },
      },
      locationObj: { protocol: "https:", hostname: "edge.example.com" },
      fetchImpl: async (url) => {
        if (url === "./api/auth/me") {
          return makeResp(200, { ok: true, status: 200, authenticated: true, user: { id: "u1", handle: "ada" } });
        }
        if (url === "./api/sites") {
          return makeResp(200, { ok: true, status: 200, sites: [] });
        }
        if (url === "./api/auth/register/options") {
          return makeResp(200, {
            ok: true,
            status: 200,
            rpId: "edge.example.com",
            challengeId: "cr1",
            options: { challenge: "AQID", rp: { id: "edge.example.com", name: "LSL" }, user: { id: "AQI", name: "ada", displayName: "Ada" } },
          });
        }
        if (url === "./api/auth/register/verify") {
          return new Promise((resolve) => {
            resolveRegVerify = resolve;
          });
        }
        if (url === "./api/auth/login/options") {
          return makeResp(200, { ok: true, status: 200, rpId: "edge.example.com", challengeId: "cl1", options: { challenge: "AQID" } });
        }
        if (url === "./api/auth/login/verify") {
          return new Promise((resolve) => {
            resolveLoginVerify = resolve;
          });
        }
        if (url === "./api/auth/logout") {
          return makeResp(200, { ok: true, status: 200, authenticated: false, user: null });
        }
        return makeResp(404, { ok: false, status: 404 });
      },
    });

    await ctrl.init();
    assert.equal(ctrl.getState().authenticated, true);

    const regP = ctrl.registerPasskey({ handle: "ada", displayName: "Ada" });
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(resolveRegVerify, "register/verify must be suspended in flight");
    await ctrl.signOut();
    resolveRegVerify(makeResp(200, { ok: true, status: 200, verified: true, user: { id: "u1", handle: "ada" } }));
    const regRes = await regP;
    assert.equal(regRes.ok, false, "register/verify after signOut must not succeed");
    assert.equal(regRes.cancelled, true);
    assert.equal(ctrl.getState().authenticated, false, "signOut during register/verify must keep authenticated=false");
    assert.equal(ctrl.getState().user, null);
    assert.equal(signalCalls.length, 0, "signOut interruption must not trigger signalUnknownCredential");

    // Login verify symmetry after signOut
    const loginP = ctrl.signInWithPasskey();
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(resolveLoginVerify, "login/verify must be suspended in flight");
    await ctrl.signOut();
    resolveLoginVerify(makeResp(200, { ok: true, status: 200, verified: true, user: { id: "u1", handle: "ada" } }));
    const loginRes = await loginP;
    assert.equal(loginRes.ok, false, "login/verify after signOut must not succeed");
    assert.equal(loginRes.cancelled, true);
    assert.equal(ctrl.getState().authenticated, false);
  }

  // (4) PROBE_SESSION_STALE_OVERWRITE
  {
    const { dialog, queryDoc } = createMockAuthDialog(mockDoc);
    const authSlot = mockDoc.createElement("div");
    let resolveStaleMe;
    let meCount = 0;

    class FastLoginPKC {
      static async getClientCapabilities() {
        return { conditionalGet: false, passkeyPlatformAuthenticator: true };
      }
      static parseRequestOptionsFromJSON(json) {
        return { ...json, challenge: base64UrlToUint8Array(json.challenge) };
      }
    }

    const ctrl = createAuthController({
      slotEl: authSlot,
      dialogEl: dialog,
      doc: queryDoc,
      app: appBridge,
      publicKeyCredential: FastLoginPKC,
      credentialsApi: {
        async get() {
          return {
            id: "cred-p1",
            rawId: new Uint8Array([1]),
            type: "public-key",
            toJSON() {
              return { id: "cred-p1", rawId: "AQ", type: "public-key", response: { clientDataJSON: "e30", authenticatorData: "AAAA", signature: "AQ" }, clientExtensionResults: {} };
            },
          };
        },
        async create() {
          return null;
        },
      },
      locationObj: { protocol: "https:", hostname: "edge.example.com" },
      fetchImpl: async (url) => {
        if (url === "./api/auth/me") {
          meCount += 1;
          if (meCount === 1) {
            return makeResp(200, { ok: true, status: 200, authenticated: false, user: null });
          }
          return new Promise((resolve) => {
            resolveStaleMe = resolve;
          });
        }
        if (url === "./api/auth/login/options") {
          return makeResp(200, { ok: true, status: 200, rpId: "edge.example.com", challengeId: "cp1", options: { challenge: "AQID" } });
        }
        if (url === "./api/auth/login/verify") {
          return makeResp(200, { ok: true, status: 200, verified: true, user: { id: "u1", handle: "ada" } });
        }
        if (url === "./api/sites") {
          return makeResp(200, { ok: true, status: 200, sites: [] });
        }
        return makeResp(404, { ok: false, status: 404 });
      },
    });

    await ctrl.probeSession();
    const staleProbeP = ctrl.probeSession();
    const signInRes = await ctrl.signInWithPasskey();
    assert.equal(signInRes.ok, true);
    assert.equal(ctrl.getState().authenticated, true);

    resolveStaleMe(makeResp(200, { ok: true, status: 200, authenticated: false, user: null }));
    await staleProbeP;
    assert.equal(ctrl.getState().authenticated, true, "Stale probeSession must NOT overwrite newer login session");
    assert.equal(ctrl.getState().user?.handle, "ada");
    assert.equal(authSlot.querySelector("#auth-user-badge")?.textContent, "@ada");
  }

  // (5) LOAD_SIGNOUT_IMPORT_RACE, (6) LOAD_USER_SWITCH_RACE, (7) LOAD_CONCURRENT_STALE_OVERWRITE
  {
    const { dialog, queryDoc } = createMockAuthDialog(mockDoc);
    const authSlot = mockDoc.createElement("div");
    let activeUser = { id: "u-ada", handle: "ada" };
    let resolveSlowFetch;
    let resolveImport;
    let importedOrder = [];
    let suspendImport = false;

    const fakeApp = {
      getWorldId: () => "tiny-linkedin",
      getScene: () => ({ title: "Tiny LinkedIn" }),
      getTransport: () => ({ exportState: async () => ({ worldId: "tiny-linkedin", currentRoom: "lobby" }) }),
      async importPublishedState(state) {
        if (suspendImport) {
          await new Promise((resolve) => {
            resolveImport = resolve;
          });
        }
        importedOrder.push(state.slug);
        return { ok: true };
      },
      announce() {},
    };

    const ctrl = createAuthController({
      slotEl: authSlot,
      dialogEl: dialog,
      doc: queryDoc,
      app: fakeApp,
      locationObj: { protocol: "https:", hostname: "edge.example.com" },
      fetchImpl: async (url, opts = {}) => {
        if (url === "./api/auth/me") {
          return makeResp(200, { ok: true, status: 200, authenticated: Boolean(activeUser), user: activeUser });
        }
        if (url === "./api/sites" && (!opts.method || opts.method === "GET")) {
          return makeResp(200, { ok: true, status: 200, sites: [] });
        }
        if (url === "./api/auth/logout" && opts.method === "POST") {
          activeUser = null;
          return makeResp(200, { ok: true, status: 200, authenticated: false, user: null });
        }
        if (url === "./api/sites/my-site") {
          return makeResp(200, { ok: true, status: 200, site: { slug: "my-site", published: true, state: { slug: "my-site", currentRoom: "lobby" } } });
        }
        if (url === "./api/sites/ada-site") {
          return makeResp(200, { ok: true, status: 200, site: { slug: "ada-site", published: true, state: { slug: "ada-site", currentRoom: "lobby" } } });
        }
        if (url === "./api/sites/slow-site") {
          return new Promise((resolve) => {
            resolveSlowFetch = resolve;
          });
        }
        if (url === "./api/sites/fast-site") {
          return makeResp(200, { ok: true, status: 200, site: { slug: "fast-site", published: true, state: { slug: "fast-site", currentRoom: "lobby" } } });
        }
        return makeResp(404, { ok: false, status: 404 });
      },
    });

    await ctrl.init();

    // (5) LOAD_SIGNOUT_IMPORT_RACE
    suspendImport = true;
    const loadSignoutP = ctrl.loadPublishedSite("my-site");
    await new Promise((r) => setTimeout(r, 0));
    await ctrl.signOut();
    resolveImport();
    const loadSignoutRes = await loadSignoutP;
    assert.equal(loadSignoutRes.ok, false, "loadPublishedSite after signOut during import must fail");
    assert.equal(loadSignoutRes.cancelled, true);
    assert.equal(ctrl.getState().authenticated, false);
    assert.equal(ctrl.getState().publish.publishedUrl, "");
    assert.notEqual(ctrl.getState().publish.slug, "my-site");

    // Re-login as @ada for (6) LOAD_USER_SWITCH_RACE
    activeUser = { id: "u-ada", handle: "ada" };
    await ctrl.probeSession();
    suspendImport = true;
    resolveImport = null;
    const loadUserSwitchP = ctrl.loadPublishedSite("ada-site");
    await new Promise((r) => setTimeout(r, 0));
    activeUser = { id: "u-grace", handle: "grace" };
    await ctrl.probeSession();
    resolveImport();
    const loadUserSwitchRes = await loadUserSwitchP;
    assert.equal(loadUserSwitchRes.ok, false, "loadPublishedSite after user switch during import must fail");
    assert.equal(loadUserSwitchRes.cancelled, true);
    assert.equal(ctrl.getState().user.handle, "grace");
    assert.notEqual(ctrl.getState().publish.publishedUrl, "./u/grace/ada-site");
    assert.notEqual(ctrl.getState().publish.slug, "ada-site");

    // (7) LOAD_CONCURRENT_STALE_OVERWRITE
    suspendImport = false;
    importedOrder = [];
    const slowLoadP = ctrl.loadPublishedSite("slow-site");
    const fastLoadP = ctrl.loadPublishedSite("fast-site");
    const fastRes = await fastLoadP;
    assert.equal(fastRes.ok, true);
    resolveSlowFetch(makeResp(200, { ok: true, status: 200, site: { slug: "slow-site", published: true, state: { slug: "slow-site", currentRoom: "lobby" } } }));
    const slowRes = await slowLoadP;
    assert.equal(slowRes.ok, false, "Stale concurrent slow-site load must not overwrite fast-site");
    assert.equal(slowRes.cancelled, true);
    assert.deepEqual(importedOrder, ["fast-site"], "Stale slow-site must not invoke importPublishedState after fast-site");
    assert.equal(ctrl.getState().publish.slug, "fast-site");
    assert.equal(ctrl.getState().publish.publishedUrl, "./u/grace/fast-site");

    // Also test concurrent overlap while slow-site is suspended inside importPublishedState
    let slowImportOnly = true;
    resolveImport = null;
    fakeApp.importPublishedState = async (state) => {
      if (slowImportOnly && state.slug === "ada-site") {
        slowImportOnly = false;
        await new Promise((resolve) => {
          resolveImport = resolve;
        });
      }
      return { ok: true };
    };
    const slowImportP = ctrl.loadPublishedSite("ada-site");
    await new Promise((r) => setTimeout(r, 0));
    const fastOverrideP = ctrl.loadPublishedSite("fast-site");
    const fastOverrideRes = await fastOverrideP;
    assert.equal(fastOverrideRes.ok, true);
    resolveImport();
    const slowImportRes = await slowImportP;
    assert.equal(slowImportRes.ok, false, "slow-site suspended during importPublishedState must not overwrite fast-site");
    assert.equal(slowImportRes.cancelled, true);
    assert.equal(ctrl.getState().publish.slug, "fast-site");
    assert.equal(ctrl.getState().publish.publishedUrl, "./u/grace/fast-site");
  }

  // (8) World-switch clears header #auth-published-link outside Wizard mode
  {
    const { dialog, queryDoc } = createMockAuthDialog(mockDoc);
    const authSlot = mockDoc.createElement("div");
    let currentWorld = "tiny-linkedin";

    const fakeApp = {
      getWorldId: () => currentWorld,
      getScene: () => ({ title: currentWorld }),
      getTransport: () => ({
        exportState: async () => ({ worldId: currentWorld, currentRoom: "lobby", things: [] }),
      }),
      announce() {},
    };

    const ctrl = createAuthController({
      slotEl: authSlot,
      dialogEl: dialog,
      doc: queryDoc,
      app: fakeApp,
      locationObj: { protocol: "https:", hostname: "edge.example.com" },
      fetchImpl: async (url, opts = {}) => {
        if (url === "./api/auth/me") {
          return makeResp(200, { ok: true, status: 200, authenticated: true, user: { id: "u1", handle: "ada" } });
        }
        if (url === "./api/sites" && (!opts.method || opts.method === "GET")) {
          return makeResp(200, { ok: true, status: 200, sites: [] });
        }
        if (url === "./api/sites" && opts.method === "POST") {
          const body = JSON.parse(opts.body);
          return makeResp(201, {
            ok: true,
            status: 201,
            site: { slug: body.slug, title: body.title, worldTemplate: body.world_template, published: true },
          });
        }
        return makeResp(404, { ok: false, status: 404 });
      },
    });
    await ctrl.init();
    const wizardSlot = mockDoc.createElement("div");
    ctrl.mountWizardPublish(wizardSlot, { worldId: "tiny-linkedin" });
    const pubRes = await ctrl.publishCurrentSite();
    assert.equal(pubRes.ok, true);
    assert.ok(authSlot.querySelector("#auth-published-link"), "Header must show #auth-published-link after publishing");

    // Simulate switching worlds while in Adventure / Browse mode (calling onWorldChange without re-mounting Wizard)
    currentWorld = "blog-wiki";
    ctrl.onWorldChange("blog-wiki");
    assert.equal(ctrl.getState().publish.slug, "blog-wiki");
    assert.equal(ctrl.getState().publish.publishedUrl, "");
    assert.equal(
      authSlot.querySelector("#auth-published-link"),
      null,
      "Switching worlds outside Wizard mode must clear stale #auth-published-link from header",
    );

    const distAppSource = fs.readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/app.js"),
      "utf8",
    );
    assert.ok(
      distAppSource.includes("onWorldChange"),
      "dist/app.js must wire authController.onWorldChange on world switch",
    );
  }
}

// 14. PR 33 Mobile Passkey & Microphone Handling
{
  const makeResp = (status, json) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "application/json; charset=utf-8" },
    async json() {
      return json;
    },
  });

  // 14.1 User-agent in-app browser classification
  assert.equal(isLikelyInAppBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Discord/250.0"), true);
  assert.equal(isLikelyInAppBrowser("Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36"), true);
  assert.equal(isLikelyInAppBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1"), false);
  assert.equal(isLikelyInAppBrowser("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/133.0.0.0 Mobile Safari/537.36"), false);

  // 14.2 Conditional autofill async abort settles before explicit sign-in or registration
  {
    const { dialog, queryDoc } = createMockAuthDialog(mockDoc);
    const authSlot = mockDoc.createElement("div");
    let conditionalSettled = true;
    let sawSettledBeforeGet = false;
    let sawSettledBeforeCreate = false;

    const AsyncAbortPKC = {
      getClientCapabilities: async () => ({ conditionalGet: true, passkeyPlatformAuthenticator: true }),
      parseRequestOptionsFromJSON: (j) => j,
      parseCreationOptionsFromJSON: (j) => j,
    };

    const creds = {
      async get(opts) {
        if (opts.mediation === "conditional") {
          conditionalSettled = false;
          return new Promise((_resolve, reject) => {
            opts.signal.addEventListener("abort", () => {
              setTimeout(() => {
                conditionalSettled = true;
                const err = new Error("Aborted");
                err.name = "AbortError";
                reject(err);
              }, 15);
            });
          });
        }
        sawSettledBeforeGet = conditionalSettled;
        return {
          id: "cred-m1",
          rawId: "AQ",
          type: "public-key",
          response: { clientDataJSON: "e30", authenticatorData: "AAAA", signature: "AQ" },
        };
      },
      async create() {
        sawSettledBeforeCreate = conditionalSettled;
        return {
          id: "cred-m2",
          rawId: "Ag",
          type: "public-key",
          response: { clientDataJSON: "e30", attestationObject: "AQ", authenticatorData: "AAAA" },
        };
      },
    };

    const ctrl = createAuthController({
      slotEl: authSlot,
      dialogEl: dialog,
      doc: queryDoc,
      publicKeyCredential: AsyncAbortPKC,
      credentialsApi: creds,
      locationObj: { protocol: "https:", hostname: "edge.example.com" },
      fetchImpl: async (url) => {
        if (url === "./api/auth/me") return makeResp(200, { ok: true, status: 200, authenticated: false, user: null });
        if (url === "./api/auth/login/options") return makeResp(200, { ok: true, status: 200, rpId: "edge.example.com", challengeId: "c1", options: { challenge: "AQID" } });
        if (url === "./api/auth/login/verify") return makeResp(200, { ok: true, status: 200, verified: true, user: { id: "u1", handle: "ada" } });
        if (url === "./api/auth/register/options") return makeResp(200, { ok: true, status: 200, rpId: "edge.example.com", challengeId: "c2", options: { challenge: "AQID", rp: { id: "edge.example.com" }, user: { id: "AQI", name: "ada" } } });
        if (url === "./api/auth/register/verify") return makeResp(200, { ok: true, status: 200, verified: true, user: { id: "u1", handle: "ada" } });
        if (url === "./api/sites") return makeResp(200, { ok: true, status: 200, sites: [] });
        return makeResp(404, { ok: false, status: 404 });
      },
    });

    await ctrl.init();
    assert.equal(conditionalSettled, false, "Conditional get should be actively pending after init");
    const loginRes = await ctrl.signInWithPasskey();
    assert.equal(loginRes.ok, true);
    assert.equal(sawSettledBeforeGet, true, "Conditional abort must finish before explicit credentials.get()");

    await ctrl.signOut();
    await ctrl.initializeConditionalAutofill();
    assert.equal(conditionalSettled, false, "Conditional get should re-arm before registration");
    const regRes = await ctrl.registerPasskey({ handle: "ada", displayName: "Ada" });
    assert.equal(regRes.ok, true);
    assert.equal(sawSettledBeforeCreate, true, "Conditional abort must finish before explicit credentials.create()");
  }

  // 14.3 openDialog() retries probeSession() after transient offline probe & in-app browser diagnostics
  {
    const { dialog, queryDoc } = createMockAuthDialog(mockDoc);
    const authSlot = mockDoc.createElement("div");
    let meHealthy = false;

    const DiagPKC = {
      getClientCapabilities: async () => ({ conditionalGet: false, passkeyPlatformAuthenticator: true }),
      parseRequestOptionsFromJSON: (j) => j,
      parseCreationOptionsFromJSON: (j) => j,
    };

    const ctrl = createAuthController({
      slotEl: authSlot,
      dialogEl: dialog,
      doc: queryDoc,
      publicKeyCredential: DiagPKC,
      credentialsApi: {
        async get() {
          const e = new Error("Not allowed in embedded webview");
          e.name = "NotAllowedError";
          throw e;
        },
        async create() {
          const e = new Error("Authenticator failed");
          e.name = "OperationError";
          throw e;
        },
      },
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Instagram",
      locationObj: { protocol: "https:", hostname: "edge.example.com" },
      fetchImpl: async (url) => {
        if (url === "./api/auth/me") {
          return meHealthy
            ? makeResp(200, { ok: true, status: 200, authenticated: false, user: null })
            : makeResp(503, { ok: false, status: 503 });
        }
        if (url === "./api/auth/login/options") {
          return makeResp(200, { ok: true, status: 200, rpId: "edge.example.com", challengeId: "c1", options: { challenge: "AQ" } });
        }
        if (url === "./api/auth/register/options") {
          return makeResp(200, { ok: true, status: 200, rpId: "edge.example.com", challengeId: "c2", options: { challenge: "AQ", rp: { id: "edge.example.com" }, user: { id: "AQ", name: "ada" } } });
        }
        return makeResp(404, { ok: false, status: 404 });
      },
    });

    await ctrl.init();
    assert.equal(ctrl.getState().edgeAvailable, false);
    meHealthy = true;
    ctrl.openDialog();
    const probeDeadline = Date.now() + 2000;
    while (!ctrl.getState().edgeAvailable && Date.now() < probeDeadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.equal(ctrl.getState().edgeAvailable, true, "openDialog must retry transient offline probe on non-static origin");
    const noticeText = dialog.querySelector("#auth-fallback-notice")?.textContent || "";
    assert.ok(noticeText.includes("Chrome or Safari"), "In-app browser must show Chrome/Safari warning in #auth-fallback-notice");

    const blockedLogin = await ctrl.signInWithPasskey();
    assert.equal(blockedLogin.ok, false);
    assert.equal(blockedLogin.cancelled, true);
    assert.ok((dialog.querySelector("#auth-dialog-status")?.textContent || "").includes("Chrome or Safari"));

    const opErrReg = await ctrl.registerPasskey({ handle: "ada" });
    assert.equal(opErrReg.ok, false);
    assert.ok((dialog.querySelector("#auth-dialog-status")?.textContent || "").includes("OperationError"));
  }

  // 14.4 Mobile microphone error classification & Unlock Mic flow
  {
    assert.ok(classifyMicError("not-allowed", { isSecureContext: false }).message.includes("HTTPS"));
    assert.ok(
      classifyMicError("not-allowed", { isSecureContext: true, inAppBrowser: true }).message.includes("Chrome or Safari"),
    );
    assert.ok(
      classifyMicError("service-not-allowed", { isSecureContext: true }).message.includes("Dictation"),
    );
    assert.ok(classifyMicError("audio-capture", { isSecureContext: true }).message.includes("No microphone"));
    assert.ok(classifyMicError("no-speech", { isSecureContext: true }).message.includes("No speech detected"));

    const speechSlot = mockDoc.createElement("div");

    // Insecure context disables Push to Talk cleanly
    const insecureSlot = mockDoc.createElement("div");
    initSpeechControls(null, {
      doc: mockDoc,
      slotEl: insecureSlot,
      windowObj: { isSecureContext: false },
      navigatorObj: { userAgent: "" },
      RecognitionCtor: function FakeRec() {},
    });
    assert.equal(insecureSlot.querySelector("#voice-ptt-btn").disabled, true);
    assert.equal(insecureSlot.querySelector("#voice-ptt-btn").textContent, "Mic Needs HTTPS");

    // Permission recovery via Unlock Mic button calls getUserMedia and stops all tracks
    let trackStopped = 0;
    let getUserMediaCalls = 0;
    function ErroringRecognition() {
      this.start = () => {
        this.onerror?.({ error: "not-allowed" });
      };
      this.stop = () => {};
    }

    initSpeechControls(null, {
      doc: mockDoc,
      slotEl: speechSlot,
      windowObj: { isSecureContext: true, addEventListener() {} },
      RecognitionCtor: ErroringRecognition,
      navigatorObj: {
        userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/133.0.0.0 Mobile Safari/537.36",
        permissions: {
          async query() {
            return { state: "prompt", addEventListener() {} };
          },
        },
        mediaDevices: {
          async getUserMedia(constraints) {
            getUserMediaCalls += 1;
            assert.deepEqual(constraints, { audio: true });
            return {
              getTracks() {
                return [{ stop() { trackStopped += 1; } }];
              },
            };
          },
        },
      },
    });

    await new Promise((r) => setTimeout(r, 0));
    await speechSlot.querySelector("#voice-ptt-btn").dispatch("click");
    const unlockBtn = speechSlot.querySelector("#voice-mic-unlock-btn");
    assert.equal(unlockBtn.hidden, false, "Unlock Mic button must appear after recoverable not-allowed error");

    await unlockBtn.dispatch("click");
    assert.equal(getUserMediaCalls, 1);
    assert.equal(trackStopped, 1, "Unlock Mic must stop getUserMedia audio tracks immediately");
    assert.equal(unlockBtn.hidden, true, "Unlock Mic button must hide after granting mic access");
    assert.ok(speechSlot.querySelector("#speech-status").textContent.includes("Microphone unlocked"));
  }
}

// ---------------------------------------------------------------------------
// 15. Wave B: Runtime #lang lsl Compiler, initCustomWorld & Live Spec Studio
// ---------------------------------------------------------------------------
{
  // 15.1 Direct compileLsl diagnostics & valid custom world execution
  const badCompile = compileLsl('Title is "Broken".\nNoDot is a room\n');
  assert.equal(badCompile.ok, false);
  assert.ok(Array.isArray(badCompile.errors) && badCompile.errors.length >= 1);
  assert.equal(badCompile.errors[0].line, 2);

  const okCompile = compileLsl(NIGHT_OWL_DINER_STARTER);
  assert.equal(okCompile.ok, true);
  assert.equal(okCompile.blueprint.title, "Night Owl Diner");
  assert.equal(okCompile.blueprint.routes.length, 2);

  let customState = initCustomWorld(NIGHT_OWL_DINER_STARTER, "custom");
  const initialCustomScene = getScene(customState);
  assert.equal(initialCustomScene.room.route, "/diner");
  assert.equal(initialCustomScene.room.backdrop, "motif:diner");

  // Guard blocks Kitchen until Counter Key is used
  const blockedRes = runAction(customState, "travel", "kitchen", false, {});
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.status, 401);

  const unlockRes = runAction(customState, "use", "counter-key", false, {});
  assert.equal(unlockRes.ok, true);
  customState = unlockRes.state;
  const kitchenRes = runAction(customState, "travel", "kitchen", false, {});
  assert.equal(kitchenRes.ok, true);
  assert.equal(kitchenRes.scene.room.route, "/kitchen");
  customState = kitchenRes.state;

  // exportState & importState preserve lslSource cleanly across snapshots
  const exportedCustom = exportState(customState);
  assert.equal(exportedCustom.worldId, "custom");
  assert.ok(exportedCustom.lslSource.includes("Night Owl Diner"));
  const reimported = importState(exportedCustom, "custom");
  assert.equal(getScene(reimported).room.route, "/kitchen");
  assert.equal(getBlueprint(reimported).title, "Night Owl Diner");

  // 15.2 LocalRacketScriptTransport loadCustomWorld & compileLsl
  const customTransport = new LocalRacketScriptTransport({ worldId: "leftys-bar" });
  await customTransport.init("leftys-bar");
  const errEnv = await customTransport.loadCustomWorld('Title is "Nope".\n');
  assert.equal(errEnv.ok, false);
  assert.equal(errEnv.status, 422);

  const okEnv = await customTransport.loadCustomWorld(NIGHT_OWL_DINER_STARTER, "custom");
  assert.equal(okEnv.ok, true);
  assert.equal(okEnv.status, 200);
  assert.equal(customTransport.getWorldId(), "custom");
  const liveBp = await customTransport.getBlueprint();
  assert.equal(liveBp.title, "Night Owl Diner");
  const cherryHits = await customTransport.search("Cherry");
  assert.ok(cherryHits.some((h) => h.id === "cherry-pie"));
  const lockedEspressoHits = await customTransport.search("Espresso");
  assert.equal(
    lockedEspressoHits.some((h) => h.id === "cold-espresso"),
    false,
    "Locked Kitchen item cold-espresso must stay hidden from unauthenticated search"
  );

  // 15.3 Live Spec Studio UI in Wizard mode
  const mockDoc = {
    createElement(tag) {
      const children = [];
      const attrs = new Map();
      const classSet = new Set();
      const listeners = new Map();
      const el = {
        tagName: tag.toUpperCase(),
        ownerDocument: mockDoc,
        id: "",
        name: "",
        type: "",
        value: "",
        textContent: "",
        innerHTML: "",
        disabled: false,
        checked: false,
        hidden: false,
        rows: 0,
        spellcheck: true,
        placeholder: "",
        htmlFor: "",
        dataset: {},
        style: {},
        classList: {
          add(...cls) {
            cls.forEach((c) => classSet.add(c));
          },
        },
        set className(val) {
          classSet.clear();
          String(val).split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c));
        },
        get className() {
          return [...classSet].join(" ");
        },
        children,
        append(...nodes) {
          for (const n of nodes) {
            if (typeof n === "string") {
              el.textContent += n;
            } else if (n) {
              children.push(n);
            }
          }
        },
        replaceChildren(...nodes) {
          children.length = 0;
          el.append(...nodes);
        },
        setAttribute(k, v) {
          attrs.set(k, String(v));
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        addEventListener(evt, fn) {
          if (!listeners.has(evt)) listeners.set(evt, []);
          listeners.get(evt).push(fn);
        },
        async dispatch(evt, payload = {}) {
          for (const fn of listeners.get(evt) || []) {
            await fn({ preventDefault() {}, ...payload });
          }
        },
        querySelector(sel) {
          if (sel.startsWith("#")) {
            const targetId = sel.slice(1);
            const queue = [...children];
            while (queue.length > 0) {
              const cur = queue.shift();
              if (cur.id === targetId) return cur;
              if (Array.isArray(cur.children)) queue.push(...cur.children);
            }
          }
          return null;
        },
      };
      return el;
    },
  };

  const advEl = mockDoc.createElement("div");
  const brwEl = mockDoc.createElement("div");
  const brwContent = mockDoc.createElement("div");
  const brwSide = mockDoc.createElement("div");
  const wizEl = mockDoc.createElement("div");
  const customApp = {
    getWorldId: () => customTransport.getWorldId(),
    getWorlds: () => [{ id: "leftys-bar", title: "Lefty's CRUD Bar" }],
    getScene: () => getScene(customTransport.state),
    getSitemap: () => ({ rooms: [{ id: "diner-floor", name: "The Diner Floor", route: "/diner" }] }),
    getBlueprint: () => liveBp,
    getTransport: () => customTransport,
    loadCustomWorld: (s, wid) => customTransport.loadCustomWorld(s, wid),
  };
  const studioModes = createModesController({
    adventureView: advEl,
    browseView: brwEl,
    browseContentEl: brwContent,
    browseSidebarEl: brwSide,
    wizardView: wizEl,
    app: customApp,
    initialMode: "adventure",
  });
  assert.equal(studioModes.getMode(), "adventure", "Default mode stays adventure");
  await studioModes.setMode("wizard", { silent: true });
  const editorEl = wizEl.querySelector("#lsl-spec-editor");
  assert.ok(editorEl, "Live Spec Studio textarea #lsl-spec-editor exists");
  assert.ok(editorEl.value.includes("Night Owl Diner"));
  assert.ok(wizEl.querySelector("#wizard-compile-lsl-btn"), "Compile button exists");
  assert.ok(wizEl.querySelector("#wizard-diner-starter-btn"), "Diner starter button exists");
  assert.ok(wizEl.querySelector("#wizard-compile-errors"), "Diagnostics list exists");
  assert.ok(wizEl.querySelector("#wizard-mcp-panel"), "AI / MCP Access panel exists");
  assert.ok(wizEl.querySelector("#wizard-mcp-config"), "MCP client config block exists");
  assert.ok(wizEl.querySelector("#wizard-mcp-tokens-slot"), "MCP token slot exists");

// ---------------------------------------------------------------------------
// 16. Wave D: Accessible Audio I/O & Stdio MCP Bridge
// ---------------------------------------------------------------------------
  const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist");
  const indexHtml = fs.readFileSync(path.join(distDir, "index.html"), "utf8");
  assert.ok(indexHtml.includes('class="accessible-audio-bar"'), "Top accessible audio bar present");
  assert.ok(indexHtml.includes('id="sr-alert"'), "Assertive ARIA live region #sr-alert present");
  assert.ok(indexHtml.includes('id="room-objects-list"'), "Keyboard-navigable #room-objects-list present");
  assert.equal((indexHtml.match(/aria-live="polite"/g) || []).length, 1, "Strictly one polite live region");

  const duckHistory = [];
  const spokenTexts = [];
  const audioSlot = mockDoc.createElement("div");
  const windowListeners = new Map();
  const fakeWindow = {
    isSecureContext: true,
    addEventListener(ev, fn) {
      if (!windowListeners.has(ev)) windowListeners.set(ev, []);
      windowListeners.get(ev).push(fn);
    },
  };
  const speechApp = {
    getScene: () => ({
      room: { id: "back-alley", name: "The Back Alley", route: "/alley", description: "Neon alley.", exits: { west: "leftys-bar" } },
      things: [{ id: "id-card", name: "ID Card" }],
      inventory: [],
      flags: { authenticated: false },
    }),
    getTrackerController: () => ({
      setDucking(active) {
        duckHistory.push(Boolean(active));
      },
    }),
    announce(msg) {
      speechApp._lastAnnounced = msg;
    },
  };

  let resolvePlaybackDone = null;
  const playbackDone = new Promise((r) => {
    resolvePlaybackDone = r;
  });

  const spCtrl = initSpeechControls(speechApp, {
    doc: mockDoc,
    slotEl: audioSlot,
    windowObj: fakeWindow,
    navigatorObj: { userAgent: "" },
    RecognitionCtor: null,
    ttsAvailable: true,
    isWasmSimdSupported: () => true,
    readHumanVoiceover: async () => null,
    synthesizeSpeech: async (text) => {
      spokenTexts.push(text);
      return { samples: new Float32Array([0, 0.25, -0.25, 0]), sampleRate: 24000, voice: "v3" };
    },
    playAudio: async () => {
      duckHistory.push(true);
      duckHistory.push(false);
      resolvePlaybackDone?.();
      return true;
    },
  });

  assert.ok(audioSlot.querySelector("#voice-describe-btn"), "Describe Scene button rendered");
  assert.ok(audioSlot.querySelector("#voice-stop-btn"), "Stop Speech button rendered");
  assert.ok(audioSlot.querySelector("#voice-rate-select"), "Speech Rate selector rendered");
  assert.ok(audioSlot.querySelector("#voice-earcons-btn"), "Audio Cues button rendered");

  const desc = spCtrl.describeScene();
  assert.ok(desc.includes("The Back Alley") && desc.includes("ID Card"));
  let playbackTimer;
  try {
    await Promise.race([
      playbackDone,
      new Promise((_resolve, reject) => {
        playbackTimer = setTimeout(
          () => reject(new Error("Timed out waiting for TTS describeScene playback completion")),
          5000,
        );
      }),
    ]);
  } finally {
    clearTimeout(playbackTimer);
  }
  assert.ok(spokenTexts.some((t) => t.includes("The Back Alley")));
  assert.deepEqual(duckHistory.slice(0, 2), [true, false], "TTS speaks with tracker ducking on then off");
  assert.ok(fs.existsSync(path.join(distDir, "tts-engine.js")), "Expected dist/tts-engine.js");
  assert.ok(fs.existsSync(path.join(distDir, "assets/tts/weights/v3.pdn")), "Expected dist/assets/tts/weights/v3.pdn");

  // Spawn scripts/mcp_stdio_server.mjs in local mode and run initialize + tools/list + tools/call
  const stdioScript = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "mcp_stdio_server.mjs");
  const rpcInput = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_worlds", arguments: {} } }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "compile_lsl_spec", arguments: { lslSource: 'Title is "Stdio Test".\nLobby is a room.\n' } },
    }),
  ].join("\n") + "\n";

  const stdout = execFileSync(process.execPath, [stdioScript], {
    input: rpcInput,
    encoding: "utf8",
  });
  const lines = stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(lines.length, 4, "Notification returns no line; 4 requests return 4 JSON-RPC lines");
  assert.equal(lines[0].result.protocolVersion, "2024-11-05");
  assert.ok(lines[1].result.tools.some((t) => t.name === "run_world_command"));
  assert.equal(lines[2].result.structuredContent.worlds.length, 11);
  assert.equal(lines[3].result.structuredContent.ok, true);
  assert.equal(lines[3].result.structuredContent.blueprint.title, "Stdio Test");

  // Oregon Trail & Where in the World Is Larry? bundle + map themes + rulebooks
  assert.equal(getMapThemeForWorld("oregon-trail", getScene(initWorld("oregon-trail"))).buttonLabel, "Trail Map");
  assert.equal(getMapThemeForWorld("where-is-larry", getScene(initWorld("where-is-larry"))).buttonLabel, "World Atlas");

  let oregonState = initWorld("oregon-trail");
  assert.equal(getScene(oregonState).room.id, "independence-outpost");
  assert.equal(runCommand(oregonState, "west").status, 401);
  oregonState = runCommand(oregonState, "use Oxen Yoke").state;
  const riverRes = runCommand(oregonState, "west");
  assert.equal(riverRes.ok, true);
  assert.equal(getScene(riverRes.state).room.id, "kansas-river-crossing");

  let huntState = initWorld("where-is-larry");
  assert.equal(getScene(huntState).room.id, "detective-hq");
  const parisRes = runCommand(huntState, "east");
  assert.equal(parisRes.ok, true);
  assert.equal(getScene(parisRes.state).room.id, "paris-cafe");
  assert.equal(runCommand(parisRes.state, "east").status, 401);
  huntState = runCommand(parisRes.state, "use Bistro Receipt").state;
  assert.equal(getScene(runCommand(huntState, "east").state).room.id, "tokyo-neon-alley");

  // 17. Track C3: dist/static-bundle.js, dist/auth/vault.js, and #vault-dialog DOM checks
  assert.ok(indexHtml.includes('id="vault-dialog"'), "Expected #vault-dialog in dist/index.html");
  assert.ok(indexHtml.includes('id="vault-open-btn"'), "Expected #vault-open-btn in dist/index.html");
  assert.equal(typeof createVaultController, "function");
  assert.equal(typeof performStepUp, "function");
  assert.equal(typeof saveVaultKey, "function");

  const bundlePreview = compileStaticBundle({
    worldId: "oregon-trail",
    lslSource: 'Title is "Trail Smoke".\nOutpost is a room.\n',
    scene: getScene(oregonState),
    blueprint: getBlueprint(oregonState),
    snapshot: exportState(oregonState),
  });
  assert.ok(bundlePreview.files["manifest.json"].includes('"start_url": "./"'));
  assert.ok(bundlePreview.files["world.lsl"].includes("Trail Smoke"));
  assert.equal(Object.hasOwn(bundlePreview.files, ".nojekyll"), true);
  assert.equal(Object.hasOwn(bundlePreview.files, "snapshot.json"), true);
  assert.equal(Object.hasOwn(bundlePreview.files, "index.html"), false);
  const zipBytes = createStoredZipBytes(bundlePreview.files);
  assert.ok(zipBytes instanceof Uint8Array && zipBytes.byteLength > 100);
}

console.log("smoke_browser_bundle.mjs: all assertions passed");
