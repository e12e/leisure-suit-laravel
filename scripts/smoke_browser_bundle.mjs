import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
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
} from "../dist/js-entry.js";
import { LocalRacketScriptTransport } from "../dist/transport.js";
import { createMapController, getMapThemeForWorld, renderMapGraph } from "../dist/map.js";
import { createModesController, isSafeHttpUrl, isSafeMailto } from "../dist/modes.js";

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
assert.equal(worlds.length, 3);
assert.deepEqual(
  worlds.map((w) => w.id),
  ["leftys-bar", "blog-wiki", "tiny-linkedin"]
);

const sitemap = getSitemap(restored);
assertPlainJsValue(sitemap, "sitemap");
assert.equal(sitemap.currentRoom, "vip-lounge");
assert.equal(sitemap.rooms.length, 3);
assert.ok(sitemap.edges.length >= 4);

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
assert.equal(bp.routes.length, 3);
assert.ok(bp.models.some((m) => m.name === "drink"));
assert.ok(bp.relations.some((r) => r.name === "tab"));
assert.equal(bp.rules.length, 8);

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

assert.equal(getMapThemeForWorld("leftys-bar").buttonLabel, "Bar Map");
assert.equal(getMapThemeForWorld("blog-wiki").buttonLabel, "Table of Contents");
assert.equal(getMapThemeForWorld("tiny-linkedin").buttonLabel, "Yellow Pages");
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
});

// Test Map modal & 401 guard in leftys-bar
mapCtrl.openModal(currentSitemap, getMapThemeForWorld("leftys-bar"));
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
mapCtrl.openModal(currentSitemap, getMapThemeForWorld("leftys-bar"));
const vipUnlockedBtn = mapBody.querySelectorAll("button").find((b) => b.dataset.roomId === "vip-lounge");
await vipUnlockedBtn.click();
assert.equal(mapDialog.open, false, "Successful Quick Travel must close map modal");
assert.equal(currentEnvelope.scene.room.id, "vip-lounge");

// Switch to Browse mode in leftys-bar + test search with null/false roomId handling
await modesCtrl.setMode("browse");
assert.equal(adventureView.hidden, true);
assert.equal(browseView.hidden, false);
assert.equal(wizardView.hidden, true);
assert.ok(browseSidebar.querySelectorAll("button").some((b) => b.getAttribute("aria-current") === "location"));
const searchInput = browseContent.querySelector("#browse-search-input");
const searchForm = browseContent.querySelector("#browse-search-form");
assert.ok(searchInput && searchForm);
searchInput.value = "ID";
await searchForm.dispatch("submit");
assert.ok(browseContent.textContent.includes("Inventory"), "Inventory search hit should handle null/false roomId");

// Switch to Wizard mode in leftys-bar: order drink, update price, delete cross-room drink
await modesCtrl.setMode("wizard");
assert.equal(wizardView.hidden, false);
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
const draftsBtn = browseSidebar.querySelectorAll("button").find((b) => b.dataset.roomId === "drafts-archive");
assert.ok(draftsBtn && draftsBtn.dataset.locked === "true");
await draftsBtn.click();
assert.equal(currentEnvelope.scene.room.id, "editorial-desk", "Drafts Archive must stay locked without Author Badge");

// Regression test (Finding 3): Browse Search 'Go to Route' 401 displays inline error inside resultsPanel
const blogSearchInput = browseContent.querySelector("#browse-search-input");
const blogSearchForm = browseContent.querySelector("#browse-search-form");
blogSearchInput.value = "Roadmap";
await blogSearchForm.dispatch("submit");
const resultsPanel = browseContent.querySelector(".browse-search-results");
assert.ok(resultsPanel, "Search results panel should render for Roadmap query");
const goToRouteBtn = resultsPanel.querySelectorAll("button").find((b) => b.textContent === "Go to Route");
assert.ok(goToRouteBtn, "Locked room search hit should include Go to Route button");
await goToRouteBtn.click();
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
mapCtrl.openModal(currentSitemap, getMapThemeForWorld("tiny-linkedin"));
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
const styleCss = fs.readFileSync(path.join(distDir, "style.css"), "utf8");

assert.equal((indexHtml.match(/<h1\b/g) || []).length, 1, "dist/index.html must contain exactly one <h1>");
assert.ok(indexHtml.includes('<nav class="mode-switcher" aria-label="Interface mode">'));
assert.ok(indexHtml.includes('<aside id="browse-sitemap-sidebar"'));
assert.ok(indexHtml.includes('id="auth-slot"'));
assert.equal((indexHtml.match(/aria-live="polite"/g) || []).length, 1, "Single centralized aria-live='polite' announcer");
assert.ok(!indexHtml.includes('<ol id="transcript" class="transcript-list" aria-live'));
assert.ok(styleCss.includes("prefers-reduced-motion: reduce"));
assert.ok(styleCss.includes("min-block-size: 44px"));
assert.match(styleCss, /\.field-checkbox\s+label\s*\{[^}]*min-block-size:\s*44px/);

console.log("smoke_browser_bundle.mjs: all assertions passed");
