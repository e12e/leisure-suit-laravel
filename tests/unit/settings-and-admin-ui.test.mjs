import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  UTILITY_TAB_ORDER,
  buildContextualSuggestions,
  buildParserAutocompleteCandidates,
  createUtilityTabsController,
  openUtilityDialogWithTabs,
  renderParserSuggestionChips,
} from "../../adapters/browser/web/utility-ui.js";
import { createAuthController } from "../../adapters/browser/web/auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function createMockDom() {
  const byId = new Map();

  class MockElement {
    constructor(tagName = "div", id = "") {
      this.tagName = String(tagName).toUpperCase();
      this.id = id;
      this.className = "";
      this.attributes = new Map();
      this.dataset = {};
      this.listeners = new Map();
      this.children = [];
      this.parentElement = null;
      this.hidden = false;
      this.disabled = false;
      this.open = false;
      this.returnValue = "";
      this.tabIndex = 0;
      this.value = "";
      this.textContent = "";
      this.focusCount = 0;
      this.scrollIntoViewCount = 0;
      if (id) {
        this.attributes.set("id", id);
        byId.set(id, this);
      }
    }
    setAttribute(k, v) {
      const str = String(v);
      this.attributes.set(k, str);
      if (k === "id") {
        this.id = str;
        byId.set(str, this);
      } else if (k.startsWith("data-")) {
        const camel = k
          .slice(5)
          .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
    }
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    dispatch(type, event = {}) {
      const ev = {
        type,
        target: this,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...event,
      };
      for (const fn of this.listeners.get(type) || []) {
        fn(ev);
      }
      return ev;
    }
    click() {
      this.dispatch("click");
    }
    focus() {
      this.focusCount += 1;
      doc.activeElement = this;
    }
    scrollIntoView() {
      this.scrollIntoViewCount += 1;
    }
    showModal() {
      this.open = true;
    }
    close(val = "") {
      this.open = false;
      this.returnValue = val;
      this.dispatch("close");
    }
    appendChild(child) {
      if (child && typeof child === "object") {
        child.parentElement = this;
        this.children.push(child);
      }
      return child;
    }
    append(...nodes) {
      for (const node of nodes) {
        this.appendChild(node);
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    querySelectorAll(selector) {
      const out = [];
      const matches = (el) => {
        if (selector.startsWith("#")) return el.id === selector.slice(1);
        if (selector === '[role="tab"][data-utility-tab]') {
          return el.getAttribute("role") === "tab" && el.getAttribute("data-utility-tab") !== null;
        }
        if (selector === '[role="tabpanel"][data-utility-panel]') {
          return (
            el.getAttribute("role") === "tabpanel" && el.getAttribute("data-utility-panel") !== null
          );
        }
        return false;
      };
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (matches(ch)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  const root = new MockElement("body");
  const doc = {
    activeElement: null,
    body: root,
    createElement(tag) {
      return new MockElement(tag);
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    querySelectorAll(selector) {
      return root.querySelectorAll(selector);
    },
    querySelector(selector) {
      return root.querySelector(selector);
    },
  };

  return { doc, root, MockElement, byId };
}

test("index.html structures #utility-dialog into 3 ARIA tabs and panels with existing control IDs intact", () => {
  const html = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/index.html"),
    "utf8",
  );

  const utilityMatch = html.match(/<dialog id="utility-dialog"[\s\S]*?<\/dialog>/);
  assert.ok(utilityMatch, "Expected #utility-dialog in index.html");
  const utilityHtml = utilityMatch[0];

  assert.match(utilityHtml, /id="utility-tabs"[^>]*role="tablist"/);
  assert.match(utilityHtml, /id="utility-tab-world"[^>]*data-utility-tab="world"[^>]*aria-selected="true"[^>]*aria-controls="utility-panel-world"/);
  assert.match(utilityHtml, /id="utility-tab-account"[^>]*data-utility-tab="account"[^>]*aria-selected="false"[^>]*aria-controls="utility-panel-account"/);
  assert.match(utilityHtml, /id="utility-tab-audio"[^>]*data-utility-tab="audio"[^>]*aria-selected="false"[^>]*aria-controls="utility-panel-audio"/);

  const worldPanel = utilityHtml.match(
    /<div id="utility-panel-world"[^>]*role="tabpanel"[^>]*>([\s\S]*?)<\/div>\s*<div id="utility-panel-account"/,
  );
  assert.ok(worldPanel, "Expected #utility-panel-world tabpanel");
  for (const id of [
    "world-select",
    "graphics-select",
    "theme-select",
    "open-map-btn",
    "open-computer-btn",
    "open-companion-btn",
    "open-votes-btn",
  ]) {
    assert.ok(worldPanel[1].includes(`id="${id}"`), `Expected #${id} in World tabpanel`);
  }

  const accountPanel = utilityHtml.match(
    /<div id="utility-panel-account"[^>]*role="tabpanel"[^>]*hidden>([\s\S]*?)<\/div>\s*<div id="utility-panel-audio"/,
  );
  assert.ok(accountPanel, "Expected hidden #utility-panel-account tabpanel");
  for (const id of ["auth-slot", "vault-open-btn", "open-admin-panel-btn", "pwa-status-slot"]) {
    assert.ok(accountPanel[1].includes(`id="${id}"`), `Expected #${id} in Account tabpanel`);
  }
  assert.match(accountPanel[1], /id="open-admin-panel-btn"[^>]*hidden/);

  const audioPanel = utilityHtml.match(
    /<div id="utility-panel-audio"[^>]*role="tabpanel"[^>]*hidden>([\s\S]*?)<\/div>\s*<\/dialog>/,
  );
  assert.ok(audioPanel, "Expected hidden #utility-panel-audio tabpanel");
  for (const id of [
    "utility-audio-section",
    "utility-audio-heading",
    "speech-controls-slot",
    "music-controls-slot",
    "reset-btn",
    "export-btn",
    "import-btn",
    "header-secondary-drawer",
  ]) {
    assert.ok(audioPanel[1].includes(`id="${id}"`), `Expected #${id} in Audio & Data tabpanel`);
  }
});

test("createUtilityTabsController handles click, ArrowLeft/ArrowRight/Home/End keyboard navigation, and focusSection: 'audio'", () => {
  assert.deepEqual(UTILITY_TAB_ORDER, ["world", "account", "audio"]);

  const { doc, root, MockElement } = createMockDom();
  const dialog = new MockElement("dialog", "utility-dialog");
  const tabsEl = new MockElement("div", "utility-tabs");
  tabsEl.setAttribute("role", "tablist");

  const tabWorld = new MockElement("button", "utility-tab-world");
  tabWorld.setAttribute("role", "tab");
  tabWorld.setAttribute("data-utility-tab", "world");

  const tabAccount = new MockElement("button", "utility-tab-account");
  tabAccount.setAttribute("role", "tab");
  tabAccount.setAttribute("data-utility-tab", "account");

  const tabAudio = new MockElement("button", "utility-tab-audio");
  tabAudio.setAttribute("role", "tab");
  tabAudio.setAttribute("data-utility-tab", "audio");

  tabsEl.append(tabWorld, tabAccount, tabAudio);

  const panelWorld = new MockElement("div", "utility-panel-world");
  panelWorld.setAttribute("role", "tabpanel");
  panelWorld.setAttribute("data-utility-panel", "world");

  const panelAccount = new MockElement("div", "utility-panel-account");
  panelAccount.setAttribute("role", "tabpanel");
  panelAccount.setAttribute("data-utility-panel", "account");

  const panelAudio = new MockElement("div", "utility-panel-audio");
  panelAudio.setAttribute("role", "tabpanel");
  panelAudio.setAttribute("data-utility-panel", "audio");

  const audioSection = new MockElement("section", "utility-audio-section");
  const audioHeading = new MockElement("h3", "utility-audio-heading");
  audioSection.append(audioHeading);
  panelAudio.append(audioSection);

  dialog.append(tabsEl, panelWorld, panelAccount, panelAudio);
  root.append(dialog);

  const headerOverflowBtn = new MockElement("button", "header-overflow-btn");
  const changes = [];
  const ctrl = createUtilityTabsController({
    tabsEl,
    panels: [panelWorld, panelAccount, panelAudio],
    doc,
    onChange: (id) => changes.push(id),
  });

  // Initial state: World selected
  assert.equal(ctrl.getActiveTab(), "world");
  assert.equal(tabWorld.getAttribute("aria-selected"), "true");
  assert.equal(tabWorld.tabIndex, 0);
  assert.equal(tabAccount.getAttribute("aria-selected"), "false");
  assert.equal(tabAccount.tabIndex, -1);
  assert.equal(panelWorld.hidden, false);
  assert.equal(panelAccount.hidden, true);
  assert.equal(panelAudio.hidden, true);

  // Click switches to Account
  tabAccount.click();
  assert.equal(ctrl.getActiveTab(), "account");
  assert.equal(tabAccount.getAttribute("aria-selected"), "true");
  assert.equal(panelAccount.hidden, false);
  assert.equal(panelWorld.hidden, true);

  // Keyboard ArrowRight wraps from Audio -> World, ArrowLeft wraps from World -> Audio, Home/End work
  const evRight = tabsEl.dispatch("keydown", { key: "ArrowRight", target: tabAccount });
  assert.equal(evRight.defaultPrevented, true);
  assert.equal(ctrl.getActiveTab(), "audio");
  assert.equal(doc.activeElement, tabAudio);

  tabsEl.dispatch("keydown", { key: "ArrowRight", target: tabAudio });
  assert.equal(ctrl.getActiveTab(), "world");
  assert.equal(doc.activeElement, tabWorld);

  tabsEl.dispatch("keydown", { key: "ArrowLeft", target: tabWorld });
  assert.equal(ctrl.getActiveTab(), "audio");
  assert.equal(doc.activeElement, tabAudio);

  tabsEl.dispatch("keydown", { key: "Home", target: tabAudio });
  assert.equal(ctrl.getActiveTab(), "world");
  assert.equal(doc.activeElement, tabWorld);

  tabsEl.dispatch("keydown", { key: "End", target: tabWorld });
  assert.equal(ctrl.getActiveTab(), "audio");
  assert.equal(doc.activeElement, tabAudio);

  // openUtilityDialogWithTabs({ focusSection: "audio" }) selects Audio & Data and focuses #utility-audio-heading
  ctrl.selectTab("world");
  assert.equal(panelAudio.hidden, true);
  const selected = openUtilityDialogWithTabs({
    dialogEl: dialog,
    tabsController: ctrl,
    headerOverflowBtn,
    audioSectionEl: audioSection,
    audioHeadingEl: audioHeading,
    opts: { focusSection: "audio" },
  });
  assert.equal(selected, "audio");
  assert.equal(dialog.open, true);
  assert.equal(headerOverflowBtn.getAttribute("aria-expanded"), "true");
  assert.equal(ctrl.getActiveTab(), "audio");
  assert.equal(panelAudio.hidden, false);
  assert.equal(panelWorld.hidden, true);
  assert.equal(audioSection.scrollIntoViewCount, 1);
  assert.equal(audioHeading.focusCount, 1);
  assert.equal(doc.activeElement, audioHeading);
  assert.ok(changes.includes("audio"));
});

test("#auth-superadmin-panel lives in standalone #admin-dialog (not #auth-dialog) and auth.js lazy-loads admin-observability.js", async () => {
  const html = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/index.html"),
    "utf8",
  );
  const authSrc = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/auth.js"),
    "utf8",
  );

  const authDialogMatch = html.match(/<dialog id="auth-dialog"[\s\S]*?<\/dialog>/);
  const adminDialogMatch = html.match(/<dialog id="admin-dialog"[\s\S]*?<\/dialog>/);
  assert.ok(authDialogMatch, "Expected #auth-dialog");
  assert.ok(adminDialogMatch, "Expected standalone #admin-dialog");

  assert.equal(
    authDialogMatch[0].includes('id="auth-superadmin-panel"'),
    false,
    "#auth-superadmin-panel must NOT be nested inside #auth-dialog",
  );
  assert.ok(
    authDialogMatch[0].includes('id="auth-open-admin-panel-btn"'),
    "Expected #auth-open-admin-panel-btn inside #auth-account-panel",
  );
  assert.match(
    adminDialogMatch[0],
    /<dialog id="admin-dialog" class="utility-dialog admin-dialog" closedby="any" aria-labelledby="admin-dialog-title">/,
  );
  for (const id of [
    "auth-superadmin-panel",
    "auth-admin-refresh-btn",
    "auth-admin-stats",
    "auth-admin-users",
    "auth-admin-sites",
    "auth-admin-observability",
  ]) {
    assert.ok(adminDialogMatch[0].includes(`id="${id}"`), `Expected #${id} inside #admin-dialog`);
  }

  // auth.js must NOT statically import admin-observability.js, and must dynamically import it
  assert.equal(
    /^\s*import\s+[^\n]*admin-observability\.js/m.test(authSrc),
    false,
    "auth.js must not statically import admin-observability.js",
  );
  assert.ok(
    authSrc.includes('import("./admin-observability.js")'),
    "auth.js must lazy-load admin-observability.js via dynamic import()",
  );

  // Runtime test: verify non-super-admin hides triggers, super_admin reveals them, and openAdminDialog lazy-loads observability once
  const { doc, root, MockElement } = createMockDom();
  const authDialog = new MockElement("dialog", "auth-dialog");
  const authAccountPanel = new MockElement("section", "auth-account-panel");
  const authOpenAdminBtn = new MockElement("button", "auth-open-admin-panel-btn");
  authOpenAdminBtn.hidden = true;
  authAccountPanel.append(authOpenAdminBtn);
  authDialog.append(authAccountPanel);

  const accountTabAdminBtn = new MockElement("button", "open-admin-panel-btn");
  accountTabAdminBtn.hidden = true;

  const adminDialog = new MockElement("dialog", "admin-dialog");
  const adminCloseBtn = new MockElement("button", "admin-close-btn");
  const adminStatus = new MockElement("p", "admin-dialog-status");
  const superAdminPanel = new MockElement("section", "auth-superadmin-panel");
  superAdminPanel.hidden = true;
  const adminRefreshBtn = new MockElement("button", "auth-admin-refresh-btn");
  const adminStats = new MockElement("p", "auth-admin-stats");
  const adminUsers = new MockElement("div", "auth-admin-users");
  const adminSites = new MockElement("div", "auth-admin-sites");
  const adminObs = new MockElement("div", "auth-admin-observability");
  superAdminPanel.append(adminRefreshBtn, adminStats, adminUsers, adminSites, adminObs);
  adminDialog.append(adminCloseBtn, adminStatus, superAdminPanel);
  root.append(accountTabAdminBtn, authDialog, adminDialog);

  let loaderCalls = 0;
  let mountCalls = 0;
  let refreshCalls = 0;
  let currentRole = "user";

  const fakeFetch = async (url) => {
    if (url === "./api/auth/me") {
      return new Response(
        JSON.stringify({
          ok: true,
          authenticated: true,
          user: { id: "u-1", handle: "boss", role: currentRole, emailVerified: true },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url === "./api/sites") {
      return new Response(JSON.stringify({ ok: true, sites: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "./api/admin/overview") {
      return new Response(
        JSON.stringify({
          ok: true,
          overview: { totalUsers: 3, verifiedUsers: 2, superAdmins: 1, totalSites: 4, publishedSites: 2 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url === "./api/admin/users") {
      return new Response(JSON.stringify({ ok: true, users: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "./api/admin/sites") {
      return new Response(JSON.stringify({ ok: true, sites: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const ctrl = createAuthController({
    doc,
    dialogEl: authDialog,
    adminDialogEl: adminDialog,
    fetchImpl: fakeFetch,
    locationObj: { protocol: "https:", hostname: "lsl.updraft.work", search: "", href: "https://lsl.updraft.work/" },
    forceProbe: true,
    adminObservabilityLoader: async () => {
      loaderCalls += 1;
      return {
        renderAdminObservabilityPanel() {
          mountCalls += 1;
          return {
            refresh: async () => {
              refreshCalls += 1;
            },
          };
        },
      };
    },
  });

  // Regular user: admin buttons stay hidden and loader is never called
  await ctrl.init();
  assert.equal(accountTabAdminBtn.hidden, true);
  assert.equal(authOpenAdminBtn.hidden, true);
  assert.equal(superAdminPanel.hidden, true);
  assert.equal(loaderCalls, 0);
  const denied = await ctrl.openAdminDialog();
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);
  assert.equal(adminDialog.open, false);

  // Super admin: buttons become visible, but observability is STILL not loaded until #admin-dialog opens
  currentRole = "super_admin";
  await ctrl.probeSession();
  assert.equal(accountTabAdminBtn.hidden, false);
  assert.equal(authOpenAdminBtn.hidden, false);
  assert.equal(superAdminPanel.hidden, false);
  assert.equal(loaderCalls, 0, "admin-observability.js must not load before opening #admin-dialog");

  // Open #admin-dialog while #auth-dialog is open -> closes #auth-dialog, opens #admin-dialog, lazy-loads observability once
  authDialog.open = true;
  const openRes = await ctrl.openAdminDialog();
  assert.equal(openRes.ok, true);
  assert.equal(openRes.observabilityMounted, true);
  assert.equal(authDialog.open, false, "Opening #admin-dialog must close #auth-dialog to prevent stacking");
  assert.equal(adminDialog.open, true);
  assert.equal(loaderCalls, 1);
  assert.equal(mountCalls, 1);

  // Re-opening does not re-import or double-mount observability
  await ctrl.openAdminDialog();
  assert.equal(loaderCalls, 1);
  assert.equal(mountCalls, 1);

  // Explicit refresh invokes observability refresh
  await ctrl.refreshAdminData();
  assert.equal(refreshCalls, 1);
});

test("buildContextualSuggestions generates 2-3 calm contextual commands for varied rooms", () => {
  const roomWithPortableAndExit = {
    room: { id: "alley", name: "Neon Alley", exits: { west: "bar", north: "street" } },
    things: [
      { id: "neon-sign", name: "Neon Sign", portable: false },
      { id: "press-badge", name: "Press Badge", portable: true },
    ],
    inventory: [],
  };
  assert.deepEqual(buildContextualSuggestions(roomWithPortableAndExit), [
    "look",
    "take Press Badge",
    "go west",
  ]);

  const roomWithNonPortableAndVocabExit = {
    room: { id: "bar", name: "Lefty's Bar", exits: { east: "alley" } },
    things: [{ id: "jukebox", name: "Jukebox", portable: false }],
    inventory: [],
  };
  assert.deepEqual(
    buildContextualSuggestions(roomWithNonPortableAndVocabExit, { exits: [["north", "vip", "VIP"]] }),
    ["look", "examine Jukebox", "go north"],
  );

  const roomWithOnlyExit = {
    room: { id: "corridor", name: "Corridor", exits: { south: "foyer" } },
    things: [],
    inventory: [],
  };
  assert.deepEqual(buildContextualSuggestions(roomWithOnlyExit), ["look", "go south"]);

  const emptyRoom = {
    room: { id: "cell", name: "Quiet Room", exits: {} },
    things: [],
    inventory: [],
  };
  assert.deepEqual(buildContextualSuggestions(emptyRoom), ["look", "inventory"]);

  const emptyRoomWithInventory = {
    room: { id: "cell", name: "Quiet Room", exits: {} },
    things: [],
    inventory: [{ id: "keycard", name: "Keycard" }],
  };
  assert.deepEqual(buildContextualSuggestions(emptyRoomWithInventory), ["look", "use Keycard"]);
});

test("renderParserSuggestionChips renders 1-tap contextual chips when empty and autocomplete chips while typing", () => {
  const { doc, MockElement } = createMockDom();
  const containerEl = new MockElement("div", "parser-suggestions");
  const autocompleteEl = new MockElement("datalist", "parser-autocomplete");
  const inputEl = new MockElement("input", "parser-input");

  const scene = {
    room: { id: "alley", name: "Neon Alley", exits: { west: "bar" } },
    things: [
      { id: "badge", name: "Press Badge", portable: true },
      { id: "door", name: "Saloon Door", portable: false },
    ],
    inventory: [],
  };
  const executed = [];

  // Idle state: 3 calm contextual 1-tap chips
  const shownIdle = renderParserSuggestionChips({
    containerEl,
    autocompleteEl,
    inputEl,
    scene,
    currentInput: "",
    doc,
    onRunCommand: (cmd) => executed.push(cmd),
  });
  assert.deepEqual(shownIdle, ["look", "take Press Badge", "go west"]);
  assert.equal(containerEl.children.length, 3);
  assert.equal(containerEl.children[1].dataset.suggestionKind, "contextual");
  assert.ok(autocompleteEl.children.length >= 6);
  assert.ok(
    buildParserAutocompleteCandidates(scene).includes("examine Saloon Door"),
    "Autocomplete candidates must still include examine commands",
  );

  // Clicking a contextual chip immediately executes the command and clears input
  inputEl.value = "stale";
  containerEl.children[1].click();
  assert.deepEqual(executed, ["take Press Badge"]);
  assert.equal(inputEl.value, "");

  // Typing "ex" switches chips to filtered autocomplete matches
  const shownTyped = renderParserSuggestionChips({
    containerEl,
    autocompleteEl,
    inputEl,
    scene,
    currentInput: "ex",
    doc,
    onRunCommand: (cmd) => executed.push(cmd),
  });
  assert.ok(shownTyped.length >= 1 && shownTyped.every((c) => c.toLowerCase().includes("ex")));
  assert.equal(containerEl.children[0].dataset.suggestionKind, "autocomplete");

  // Clicking an autocomplete chip executes immediately
  containerEl.children[0].click();
  assert.equal(executed.at(-1), shownTyped[0]);
});
