/**
 * Leisure Suit Laravel — Unified Adventure / Browse / Wizard Frontend (PR 24)
 */

import {
  createTransport,
  fetchSameOriginJson,
  getConfiguredEdgeUrl,
  isStaticSandboxOrigin,
  readPublishedSiteFromLocation,
} from "./transport.js";
import { initSpeechControls } from "./speech.js";
import {
  createStageController,
  loadStageManifest,
  resolveRoomConfig,
  resolveStylePlate,
  normalizeGraphicsStyle,
  computeHotspotOverlayRect,
  computeExitHotspotRect,
  hasManifestRoom,
  isSafeBackdropUrl,
} from "./stage.js";
import { createModesController, readModeFromLocation } from "./modes.js";
import { createMapController, getMapThemeForWorld } from "./map.js";
import { initAuthControls } from "./auth.js";
import { initTrackerControls } from "./tracker.js";
import { computeWorldVerbs, groupRoomHotspots } from "./verbs.js";
import { createReaderModalController } from "./reader-modal.js";
import { createSyncController } from "./sync.js";
import { initPwaControls } from "./pwa.js";
import { saveSiteSyncMeta } from "./storage.js";

const SCUMM_VERBS = [
  { id: "look", label: "LOOK" },
  { id: "examine", label: "EXAMINE" },
  { id: "take", label: "TAKE" },
  { id: "use", label: "USE" },
  { id: "talk", label: "TALK" },
  { id: "go", label: "GO" },
  { id: "order", label: "ORDER" },
  { id: "delete", label: "DELETE" },
];

const EXIT_HOTSPOTS = {
  "back-alley": {
    west: { x: 3, y: 32, w: 11, h: 46, label: "Door -> Bar" },
  },
  "leftys-bar": {
    north: { x: 76, y: 24, w: 13, h: 40, label: "VIP -> Upstairs" },
    east: { x: 91, y: 28, w: 8, h: 48, label: "Door -> Alley" },
  },
  "vip-lounge": {
    south: { x: 42, y: 84, w: 16, h: 14, label: "Stairs -> Bar" },
  },
  "editorial-desk": {
    east: { x: 87, y: 34, w: 11, h: 40, label: "East -> Wiki" },
    north: { x: 42, y: 12, w: 16, h: 16, label: "North -> Drafts" },
  },
  "wiki-archive": {
    west: { x: 3, y: 34, w: 11, h: 40, label: "West -> Site" },
  },
  "drafts-archive": {
    south: { x: 42, y: 84, w: 16, h: 14, label: "South -> Site" },
  },
  "networking-lobby": {
    east: { x: 87, y: 34, w: 11, h: 40, label: "East -> Rolodex" },
    north: { x: 42, y: 12, w: 16, h: 16, label: "North -> CV" },
  },
  "contact-rolodex": {
    west: { x: 3, y: 34, w: 11, h: 40, label: "West -> Lobby" },
  },
  "cv-studio": {
    south: { x: 42, y: 84, w: 16, h: 14, label: "South -> Lobby" },
  },
};

const WORLD_SUBTITLES = {
  "leftys-bar": "Sierra AGI/SCI + RESTful CRUD Adventure",
  "blog-wiki": "LSL Blog & Wiki — Multi-Page Routes & Editorial Guards",
  "tiny-linkedin": "Tiny LinkedIn — Contacts, WebPages & CV Directory",
  "oregon-trail": "The Oregon Trail (1848) — Wagon Supplies, River Crossings & Historical Journal",
  "where-is-larry": "Where in the World Is Larry? — Global Geography Clues & Interpol Pursuit",
};

const EXISTING_SVG_BACKDROPS = new Set(["alley.svg", "bar.svg", "vip.svg"]);
const MAP_ITEM_IDS = new Set([
  "bar-map",
  "table-of-contents",
  "yellow-pages",
  "trail-map",
  "world-atlas",
]);
const GRAPHICS_STORAGE_KEY = "lsl:graphics-style";

const appState = {
  transport: null,
  stage: null,
  stageManifest: null,
  graphicsStyle: "sci",
  modesController: null,
  mapController: null,
  authController: null,
  speechController: null,
  trackerController: null,
  syncController: null,
  readerModal: null,
  worlds: [],
  scene: null,
  vocabulary: null,
  sitemap: null,
  blueprint: null,
  lastResponse: null,
  activeVerb: "examine",
  selectedTargetName: "",
  commandHistory: [],
  historyIndex: -1,
  playerPos: { x: 50, y: 82 },
  previousRoomId: null,
  forceSpawnReset: true,
};

const dom = {
  appTitle: document.getElementById("app-title"),
  appSubtitle: document.getElementById("app-subtitle"),
  worldSelect: document.getElementById("world-select"),
  worldPickerNote: document.getElementById("world-picker-note"),
  graphicsSelect: document.getElementById("graphics-select"),
  modeAdventureBtn: document.getElementById("mode-adventure-btn"),
  modeBrowseBtn: document.getElementById("mode-browse-btn"),
  modeWizardBtn: document.getElementById("mode-wizard-btn"),
  openMapBtn: document.getElementById("open-map-btn"),
  authSlot: document.getElementById("auth-slot"),
  statusRoute: document.getElementById("status-route"),
  statusAuth: document.getElementById("status-auth"),
  statusLedger: document.getElementById("status-ledger"),
  statusHttp: document.getElementById("status-http"),
  statusMode: document.getElementById("status-mode"),
  adventureView: document.getElementById("adventure-view"),
  browseView: document.getElementById("browse-view"),
  browseContent: document.getElementById("browse-content"),
  browseSidebar: document.getElementById("browse-sitemap-sidebar"),
  wizardView: document.getElementById("wizard-view"),
  srAnnouncer: document.getElementById("sr-announcer"),
  srAlert: document.getElementById("sr-alert"),
  stageHeading: document.getElementById("stage-heading"),
  stageDescription: document.getElementById("stage-description"),
  roomRouteCaption: document.getElementById("room-route-caption"),
  stageFrame: document.getElementById("stage-frame"),
  roomBackdrop: document.getElementById("room-backdrop"),
  hotspotLayer: document.getElementById("hotspot-layer"),
  playerMarker: document.getElementById("player-marker"),
  transcript: document.getElementById("transcript"),
  sentencePreview: document.getElementById("sentence-preview"),
  executeSentenceBtn: document.getElementById("execute-sentence-btn"),
  orderPanel: document.getElementById("order-panel"),
  orderDrinkName: document.getElementById("order-drink-name"),
  orderSubmitBtn: document.getElementById("order-submit-btn"),
  verbGrid: document.getElementById("verb-grid"),
  roomObjectsList: document.getElementById("room-objects-list"),
  inventoryList: document.getElementById("inventory-list"),
  exitsList: document.getElementById("exits-list"),
  parserForm: document.getElementById("parser-form"),
  parserInput: document.getElementById("parser-input"),
  resetBtn: document.getElementById("reset-btn"),
  exportBtn: document.getElementById("export-btn"),
  importBtn: document.getElementById("import-btn"),
  importDialog: document.getElementById("import-dialog"),
  importFile: document.getElementById("import-file"),
  importTextarea: document.getElementById("import-textarea"),
  importError: document.getElementById("import-error"),
  importCancelBtn: document.getElementById("import-cancel-btn"),
  importConfirmBtn: document.getElementById("import-confirm-btn"),
  mapDialog: document.getElementById("map-dialog"),
  mapDialogTitle: document.getElementById("map-dialog-title"),
  mapDialogSubtitle: document.getElementById("map-dialog-subtitle"),
  mapDialogBody: document.getElementById("map-dialog-body"),
  mapDialogStatus: document.getElementById("map-dialog-status"),
  mapCloseBtn: document.getElementById("map-close-btn"),
  authDialog: document.getElementById("auth-dialog"),
  readerDialog: document.getElementById("reader-dialog"),
  readerDialogTitle: document.getElementById("reader-dialog-title"),
  readerDialogBody: document.getElementById("reader-dialog-body"),
  readerCloseBtn: document.getElementById("reader-close-btn"),
  musicSlot: document.getElementById("music-controls-slot"),
  speechSlot: document.getElementById("speech-controls-slot"),
  pwaStatusSlot: document.getElementById("pwa-status-slot"),
  conflictDialog: document.getElementById("conflict-dialog"),
  mobileAudioToggle: document.getElementById("mobile-audio-toggle"),
  mobileHeaderToggle: document.getElementById("mobile-header-toggle"),
  headerSecondaryDrawer: document.getElementById("header-secondary-drawer"),
  edgeSandboxLink: document.getElementById("edge-sandbox-link"),
};

function clamp(num, min, max) {
  return Math.min(max, Math.max(min, num));
}

function announce(text) {
  const clean = typeof text === "string" ? text.trim() : "";
  if (!clean || !dom.srAnnouncer) {
    return;
  }
  dom.srAnnouncer.textContent = "";
  queueMicrotask(() => {
    if (dom.srAnnouncer) {
      dom.srAnnouncer.textContent = clean;
    }
  });
}

function announceAlert(text) {
  const clean = typeof text === "string" ? text.trim() : "";
  if (!clean || !dom.srAlert) {
    return;
  }
  dom.srAlert.textContent = "";
  queueMicrotask(() => {
    if (dom.srAlert) {
      dom.srAlert.textContent = clean;
    }
  });
}

function movePlayerToward(xPercent, yPercent) {
  const px = clamp(Number(xPercent) || 50, 8, 92);
  const py = clamp(Number(yPercent) || 82, 68, 90);
  appState.playerPos = { x: px, y: py };
  if (dom.playerMarker) {
    dom.playerMarker.style.setProperty("--px", `${px}%`);
    dom.playerMarker.style.setProperty("--py", `${py}%`);
  }
}

async function walkBeforeAction(xPercent, yPercent) {
  movePlayerToward(xPercent, yPercent);
  if (!appState.stage || typeof appState.stage.walkTo !== "function") {
    return true;
  }
  try {
    const walkRes = await appState.stage.walkTo(xPercent, yPercent);
    return !walkRes?.cancelled;
  } catch {
    return true;
  }
}

function loadSavedGraphicsStyle() {
  try {
    return normalizeGraphicsStyle(window.localStorage?.getItem?.(GRAPHICS_STORAGE_KEY));
  } catch {
    return "sci";
  }
}

function applyDocumentGraphicsStyle(style) {
  const normalized = normalizeGraphicsStyle(style);
  appState.graphicsStyle = normalized;
  document.documentElement.dataset.graphicsStyle = normalized;
  if (document.body) {
    document.body.dataset.graphicsStyle = normalized;
  }
  if (dom.graphicsSelect && dom.graphicsSelect.value !== normalized) {
    dom.graphicsSelect.value = normalized;
  }
  return normalized;
}

async function setGraphicsStyle(nextStyle) {
  const normalized = applyDocumentGraphicsStyle(nextStyle);
  try {
    window.localStorage?.setItem?.(GRAPHICS_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage quota or private browsing errors
  }

  if (appState.stage && typeof appState.stage.setGraphicsStyle === "function") {
    await appState.stage.setGraphicsStyle(normalized).catch(() => null);
  }

  if (appState.scene && dom.roomBackdrop) {
    const nextSrc = resolveSafeBackdropSrc(appState.scene);
    if (dom.roomBackdrop.getAttribute("src") !== nextSrc) {
      dom.roomBackdrop.setAttribute("src", nextSrc);
    }
  }

  const label =
    normalized === "noir"
      ? "90s LA Street-Noir (Terminator / Blade Runner)"
      : "SCI / VGA (1990s)";
  announce(`Graphics style switched to ${label}.`);
  window.dispatchEvent(
    new CustomEvent("lsl:graphics", {
      detail: { style: normalized, label },
    }),
  );
  return normalized;
}

function resolveSafeBackdropSrc(scene) {
  const room = scene?.room || {};
  const rawBackdrop = typeof room.backdrop === "string" ? room.backdrop.trim() : "";
  if (rawBackdrop.startsWith("https://") && isSafeBackdropUrl(rawBackdrop)) {
    return rawBackdrop;
  }
  if (appState.stageManifest) {
    if (hasManifestRoom(appState.stageManifest, scene)) {
      const cfg = resolveRoomConfig(appState.stageManifest, scene);
      const activePlate = resolveStylePlate(cfg, appState.graphicsStyle);
      if (appState.graphicsStyle === "noir" && (activePlate?.webp || activePlate?.png)) {
        return activePlate.webp || activePlate.png;
      }
      if (cfg?.svgFallback) {
        return cfg.svgFallback;
      }
      if (activePlate?.png || cfg?.plate?.png) {
        return activePlate?.png || cfg.plate.png;
      }
    }
    const defaultCfg = resolveRoomConfig(appState.stageManifest, appState.stageManifest.defaultRoom);
    if (defaultCfg?.svgFallback) {
      return defaultCfg.svgFallback;
    }
  }
  if (EXISTING_SVG_BACKDROPS.has(rawBackdrop)) {
    return `./assets/${rawBackdrop}`;
  }
  return "./assets/alley.svg";
}

function updateSentenceBar() {
  const verbUpper = appState.activeVerb.toUpperCase();
  const worldId = appState.transport?.getWorldId?.() || "leftys-bar";
  if (appState.activeVerb === "order" && worldId === "leftys-bar") {
    const drinkName = dom.orderDrinkName.value.trim() || "Drink";
    dom.sentencePreview.textContent = `ORDER Drink "${drinkName}"`;
    dom.orderPanel.hidden = false;
  } else if (appState.activeVerb === "look") {
    dom.sentencePreview.textContent = appState.selectedTargetName
      ? `LOOK ${appState.selectedTargetName}`
      : "LOOK (Current Room)";
    dom.orderPanel.hidden = true;
  } else {
    const target = appState.selectedTargetName || "...";
    dom.sentencePreview.textContent = `${verbUpper} ${target}`;
    dom.orderPanel.hidden = true;
  }
}

function renderVerbButtons(scene = appState.scene, blueprint = appState.blueprint) {
  const verbs = scene ? computeWorldVerbs(scene, blueprint) : SCUMM_VERBS;
  if (!verbs.some((v) => v.id === appState.activeVerb)) {
    appState.activeVerb = "examine";
  }
  const buttons = verbs.map((verb) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "verb-btn";
    btn.dataset.verb = verb.id;
    btn.textContent = verb.label;
    btn.setAttribute("aria-pressed", String(appState.activeVerb === verb.id));
    btn.addEventListener("click", () => {
      appState.activeVerb = verb.id;
      appState.selectedTargetName = "";
      for (const sibling of dom.verbGrid.querySelectorAll(".verb-btn")) {
        sibling.setAttribute("aria-pressed", String(sibling.dataset.verb === verb.id));
      }
      updateSentenceBar();
      if (verb.id === "order" && !dom.orderPanel.hidden) {
        dom.orderDrinkName.focus();
      } else if (verb.id === "create") {
        appState.modesController?.setMode?.("wizard");
      } else if (verb.id === "search") {
        appState.modesController?.setMode?.("browse");
      }
    });
    return btn;
  });
  dom.verbGrid.replaceChildren(...buttons);
}

function formatDiff(diff) {
  if (!diff || typeof diff !== "object") {
    return String(diff);
  }
  switch (diff.type) {
    case "create":
      return `+ create ${diff.id} (${diff.kind || "thing"})`;
    case "update":
      return `~ update ${diff.id}`;
    case "delete":
      return `- delete ${diff.id}`;
    case "enter":
      return `-> enter ${diff.room}`;
    case "move":
      return `-> move ${diff.id} -> ${diff.ownerId || diff.roomId || "world"}`;
    default:
      return JSON.stringify(diff);
  }
}

function appendTranscriptEntry(commandLabel, response) {
  const li = document.createElement("li");
  li.className = "transcript-entry";
  const ok = Boolean(response?.ok);
  const status = response?.status ?? 200;
  li.dataset.ok = String(ok);

  const meta = document.createElement("div");
  meta.className = "entry-meta";

  const cmdSpan = document.createElement("span");
  cmdSpan.className = "entry-cmd";
  cmdSpan.textContent = commandLabel;

  const statusSpan = document.createElement("span");
  statusSpan.className = "entry-status";
  statusSpan.dataset.ok = String(ok);
  statusSpan.textContent = `HTTP ${status}`;

  meta.append(cmdSpan, statusSpan);
  li.append(meta);

  const messages = Array.isArray(response?.messages) ? response.messages : [];
  for (const msg of messages) {
    const p = document.createElement("p");
    p.textContent = msg;
    li.append(p);
  }

  const diffs = Array.isArray(response?.diffs) ? response.diffs : [];
  if (diffs.length > 0) {
    const diffP = document.createElement("p");
    diffP.className = "entry-diffs";
    diffP.textContent = diffs.map(formatDiff).join(" | ");
    li.append(diffP);
  }

  dom.transcript.append(li);
  while (dom.transcript.children.length > 80) {
    dom.transcript.firstElementChild?.remove();
  }
  dom.transcript.scrollTop = dom.transcript.scrollHeight;

  if (messages.length > 0 && !String(commandLabel).startsWith("[INIT")) {
    if (!ok || status >= 400) {
      announceAlert(messages.join(" "));
    } else {
      announce(messages.join(" "));
    }
  }

  window.dispatchEvent(
    new CustomEvent("lsl:turn", {
      detail: { label: commandLabel, response },
    }),
  );
}

function renderHotspots(scene) {
  const room = scene?.room || {};
  const roomHotspots = room.hotspots || {};
  const roomThings = Array.isArray(scene?.things) ? scene.things : [];
  const { direct, shelf } = groupRoomHotspots(roomThings, 6);
  const buttons = [];

  let fallbackIndex = 0;
  for (const thing of direct) {
    const hasStatic = Boolean(roomHotspots[thing.id]);
    const rect = computeHotspotOverlayRect(thing, roomHotspots, fallbackIndex);
    if (!hasStatic) {
      fallbackIndex += 1;
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "hotspot-btn";
    btn.style.setProperty("--hx", `${rect.x}%`);
    btn.style.setProperty("--hy", `${rect.y}%`);
    btn.style.setProperty("--hw", `${rect.w}%`);
    btn.style.setProperty("--hh", `${rect.h}%`);
    btn.setAttribute("aria-label", `${appState.activeVerb.toUpperCase()} ${thing.name}`);

    const tag = document.createElement("span");
    tag.className = "hotspot-tag";
    tag.textContent = thing.name;
    btn.append(tag);

    btn.addEventListener("click", async () => {
      const arrived = await walkBeforeAction(rect.x + rect.w / 2, rect.y + rect.h);
      if (!arrived) {
        return;
      }
      await handleThingClick(thing);
    });

    buttons.push(btn);
  }

  const exits = room.exits || {};
  const customLayout = EXIT_HOTSPOTS[room.id] || null;
  const exitEntries = Object.entries(exits);
  exitEntries.forEach(([dir, destId], idx) => {
    const rect = customLayout?.[dir] || computeExitHotspotRect(dir, idx, room.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "hotspot-btn exit-hotspot";
    btn.style.setProperty("--hx", `${rect.x}%`);
    btn.style.setProperty("--hy", `${rect.y}%`);
    btn.style.setProperty("--hw", `${rect.w}%`);
    btn.style.setProperty("--hh", `${rect.h}%`);
    btn.setAttribute("aria-label", `Go ${dir} (${destId})`);

    const tag = document.createElement("span");
    tag.className = "hotspot-tag";
    tag.textContent = rect.label || dir.toUpperCase();
    btn.append(tag);

    btn.addEventListener("click", async () => {
      const arrived = await walkBeforeAction(rect.x + rect.w / 2, rect.y + rect.h);
      if (!arrived) {
        return;
      }
      await executeStructuredAction("go", dir, null, {}, `GO ${dir}`);
    });

    buttons.push(btn);
  });

  if (shelf) {
    const shelfBtn = document.createElement("button");
    shelfBtn.type = "button";
    shelfBtn.className = "hotspot-btn shelf-hotspot";
    shelfBtn.style.setProperty("--hx", "78%");
    shelfBtn.style.setProperty("--hy", "22%");
    shelfBtn.style.setProperty("--hw", "18%");
    shelfBtn.style.setProperty("--hh", "16%");
    shelfBtn.setAttribute("aria-label", shelf.label);
    const shelfTag = document.createElement("span");
    shelfTag.className = "hotspot-tag";
    shelfTag.textContent = shelf.label;
    shelfBtn.append(shelfTag);
    shelfBtn.addEventListener("click", () => {
      appState.readerModal?.openArchiveShelf?.(shelf.items, scene);
    });
    buttons.push(shelfBtn);
  }

  dom.hotspotLayer.replaceChildren(...buttons);
}

function renderRoomObjects(scene) {
  if (!dom.roomObjectsList) {
    return;
  }
  const things = Array.isArray(scene?.things) ? scene.things : [];
  if (things.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-note";
    li.textContent = "Nothing visible here";
    dom.roomObjectsList.replaceChildren(li);
    return;
  }
  const items = things.map((thing) => {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip-btn";
    btn.textContent = thing.name;
    btn.setAttribute("aria-label", `${appState.activeVerb.toUpperCase()} ${thing.name}`);
    btn.addEventListener("click", async () => {
      await handleThingClick(thing);
    });
    li.append(btn);
    return li;
  });
  dom.roomObjectsList.replaceChildren(...items);
}

function renderInventory(scene) {
  const inventory = Array.isArray(scene?.inventory) ? scene.inventory : [];
  if (inventory.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-note";
    li.textContent = "Empty pockets";
    dom.inventoryList.replaceChildren(li);
    return;
  }

  const items = inventory.map((thing) => {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip-btn";
    btn.textContent = thing.name;
    btn.addEventListener("click", async () => {
      await handleThingClick(thing, { fromInventory: true });
    });
    li.append(btn);
    return li;
  });
  dom.inventoryList.replaceChildren(...items);
}

function renderExits(vocabulary, scene) {
  const vocabExits = Array.isArray(vocabulary?.exits) ? vocabulary.exits : [];
  const entries =
    vocabExits.length > 0
      ? vocabExits
      : Object.entries(scene?.room?.exits || {}).map(([dir, dst]) => [dir, dst, dst]);

  if (entries.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-note";
    li.textContent = "No exits";
    dom.exitsList.replaceChildren(li);
    return;
  }

  const items = entries.map(([dir, _dstId, dstName]) => {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip-btn";
    btn.textContent = `${dir.toUpperCase()} -> ${dstName}`;
    btn.addEventListener("click", () => {
      executeStructuredAction("go", dir, null, {}, `GO ${dir}`);
    });
    li.append(btn);
    return li;
  });
  dom.exitsList.replaceChildren(...items);
}

function formatLedgerSummary(worldId, scene) {
  const allThings = Array.isArray(scene?.allThings) ? scene.allThings : [];
  if (worldId === "leftys-bar") {
    const guestCount = allThings.filter((t) => t.kind === "guest").length;
    const tabCount = Array.isArray(scene?.relations?.tab) ? scene.relations.tab.length : 0;
    return `Guests: ${guestCount} | Tab: ${tabCount}`;
  }
  if (worldId === "blog-wiki") {
    const postCount = allThings.filter((t) => t.kind === "post").length;
    const wikiCount = allThings.filter((t) => t.kind === "wikipage").length;
    return `Posts: ${postCount} | Wiki: ${wikiCount}`;
  }
  if (worldId === "tiny-linkedin") {
    const contactCount = allThings.filter((t) => t.kind === "contact").length;
    const expCount = allThings.filter((t) => t.kind === "experience").length;
    return `Contacts: ${contactCount} | CV: ${expCount}`;
  }
  if (worldId === "oregon-trail") {
    const supplyCount = allThings.filter((t) => t.kind === "supply").length;
    const journalCount = allThings.filter((t) => t.kind === "journalentry").length;
    return `Supplies: ${supplyCount} | Journal: ${journalCount}`;
  }
  if (worldId === "where-is-larry") {
    const clueCount = allThings.filter((t) => t.kind === "clue").length;
    const sightingCount = allThings.filter((t) => t.kind === "sighting").length;
    return `Clues: ${clueCount} | Sightings: ${sightingCount}`;
  }
  const kindCount = Object.keys(scene?.kinds || {}).length;
  return `Records: ${allThings.length} | Kinds: ${kindCount}`;
}

function renderStatusStrip(scene, response) {
  const worldId = appState.transport?.getWorldId?.() || "leftys-bar";
  const route = scene?.room?.route || "/";
  const authenticated = Boolean(scene?.flags?.authenticated);
  const status = response?.status ?? 200;
  const ok = response ? Boolean(response.ok) : status < 400;

  dom.statusRoute.textContent = `GET ${route}`;
  dom.statusAuth.textContent = `AUTH: ${authenticated}`;
  dom.statusAuth.dataset.auth = String(authenticated);
  dom.statusLedger.textContent = formatLedgerSummary(worldId, scene);
  dom.statusHttp.textContent = `HTTP ${status}`;
  dom.statusHttp.dataset.statusKind = ok ? "ok" : "err";
  const edgeHost =
    typeof window !== "undefined" &&
    !isStaticSandboxOrigin() &&
    appState.transport?.mode === "local" &&
    window.location?.protocol === "https:"
      ? "EDGE WORKER (Passkeys Active)"
      : null;
  dom.statusMode.textContent = edgeHost || appState.transport?.modeLabel || "LOCAL SANDBOX";
}

function updateHeaderTheme(worldId, scene) {
  const titleText = scene?.title || "Leisure Suit Laravel";
  dom.appTitle.textContent = titleText;
  dom.appSubtitle.textContent =
    WORLD_SUBTITLES[worldId] || scene?.intro || "Interactive #lang lsl Web Application";
  const mapTheme = getMapThemeForWorld(worldId, scene);
  dom.openMapBtn.textContent = mapTheme.buttonLabel;
  if (dom.worldSelect && dom.worldSelect.value !== worldId) {
    const hasOption = Array.from(dom.worldSelect.options).some((opt) => opt.value === worldId);
    if (hasOption) {
      dom.worldSelect.value = worldId;
    }
  }
}

function renderScene(response) {
  if (!response) {
    return;
  }
  appState.lastResponse = response;
  if (response.scene) {
    appState.scene = response.scene;
  }
  if (response.vocabulary) {
    appState.vocabulary = response.vocabulary;
  }

  const scene = appState.scene;
  if (!scene) {
    return;
  }

  const worldId = appState.transport?.getWorldId?.() || "leftys-bar";
  const room = scene.room || {};
  const nextSrc = resolveSafeBackdropSrc(scene);
  if (dom.roomBackdrop.getAttribute("src") !== nextSrc) {
    dom.roomBackdrop.setAttribute("src", nextSrc);
  }
  const roomDescText = `${room.name || "Room"}: ${room.description || ""}`;
  dom.roomBackdrop.alt = roomDescText;
  if (dom.stageDescription) {
    dom.stageDescription.textContent = roomDescText;
  }

  dom.stageHeading.textContent = room.name || "Room Viewport";
  dom.roomRouteCaption.textContent = room.route || "/";
  document.title = `${room.name || "Room"} — ${scene.title || "Leisure Suit Laravel"} | Leisure Suit Laravel`;

  updateHeaderTheme(worldId, scene);
  renderStatusStrip(scene, response);
  renderVerbButtons(scene, appState.blueprint);
  renderHotspots(scene);
  renderRoomObjects(scene);
  renderInventory(scene);
  renderExits(appState.vocabulary, scene);
  updateSentenceBar();

  const preservePos = !appState.forceSpawnReset && room.id === appState.previousRoomId;
  appState.previousRoomId = room.id || null;
  appState.forceSpawnReset = false;

  if (appState.stage && typeof appState.stage.setScene === "function") {
    appState.stage.setScene(scene, { preservePosition: preservePos }).catch(() => null);
  }

  window.dispatchEvent(
    new CustomEvent("lsl:scene", {
      detail: { worldId, scene },
    }),
  );
}

async function refreshSitemapAndViews() {
  if (!appState.transport) {
    return;
  }
  const worldId = appState.transport.getWorldId();
  try {
    appState.sitemap = await appState.transport.getSitemap();
  } catch {
    appState.sitemap = null;
  }
  const theme = getMapThemeForWorld(worldId, appState.scene);
  appState.mapController?.updateModalIfOpen?.(appState.sitemap, theme);
  appState.modesController?.renderActiveMode?.();
}

async function refreshBlueprint() {
  if (!appState.transport) {
    return null;
  }
  try {
    appState.blueprint = await appState.transport.getBlueprint(appState.transport.getWorldId());
  } catch {
    appState.blueprint = null;
  }
  return appState.blueprint;
}

function isMapCommandText(cmdText) {
  const clean = String(cmdText || "").trim().toLowerCase();
  if (clean === "map" || clean === "sitemap") {
    return true;
  }
  return /^(use|examine|open|read)\s+(the\s+)?(bar[\s-]map|table[\s-]of[\s-]contents|yellow[\s-]pages|trail[\s-]map|world[\s-]atlas)$/.test(
    clean,
  );
}

async function openMapModal() {
  if (!appState.mapController) {
    return;
  }
  if (!appState.sitemap && appState.transport) {
    appState.sitemap = await appState.transport.getSitemap().catch(() => null);
  }
  const worldId = appState.transport?.getWorldId?.() || "leftys-bar";
  const theme = getMapThemeForWorld(worldId, appState.scene);
  appState.mapController.openModal(appState.sitemap, theme);
}

async function executeCommandString(cmdText) {
  const trimmed = String(cmdText || "").trim();
  if (!trimmed || !appState.transport) {
    return null;
  }
  const res = await appState.transport.runCommand(trimmed);
  renderScene(res);
  appendTranscriptEntry(`> ${trimmed}`, res);
  await refreshSitemapAndViews();

  const isMapResult =
    res?.ok &&
    (isMapCommandText(trimmed) ||
      (Array.isArray(res.messages) && res.messages.some((m) => String(m).startsWith("Map: "))));
  if (isMapResult) {
    await openMapModal();
  }
  return res;
}

async function executeStructuredAction(verb, direct = null, indirect = null, payload = {}, label = null) {
  if (!appState.transport) {
    return null;
  }
  const res = await appState.transport.runAction(verb, direct, indirect, payload);
  renderScene(res);
  const displayLabel =
    label || `[${String(verb).toUpperCase()}]${direct ? ` ${direct}` : ""}`;
  appendTranscriptEntry(displayLabel, res);
  await refreshSitemapAndViews();
  return res;
}

async function travelToRoom(roomId) {
  if (!appState.transport) {
    return null;
  }
  const res = await appState.transport.travelTo(roomId);
  renderScene(res);
  appendTranscriptEntry(`[TRAVEL] ${roomId}`, res);
  await refreshSitemapAndViews();
  return res;
}

async function selectWorld(worldId) {
  if (!appState.transport) {
    return null;
  }
  const res = await appState.transport.selectWorld(worldId);
  const activeWorld = appState.transport.getWorldId();
  populateWorldPicker(appState.worlds, appState.transport);
  if (!res?.ok) {
    appendTranscriptEntry(`[SWITCH WORLD ${worldId}]`, res);
    return res;
  }
  appState.selectedTargetName = "";
  appState.forceSpawnReset = true;
  movePlayerToward(50, 82);
  dom.transcript.replaceChildren();
  appState.modesController?.resetSearchState?.();
  await refreshBlueprint();
  renderScene(res);
  appendTranscriptEntry(`[WORLD ${activeWorld}]`, res);
  appState.authController?.onWorldChange?.(activeWorld);
  await refreshSitemapAndViews();
  announce(`Switched to ${res.scene?.title || activeWorld}.`);
  return res;
}

async function compileLsl(sourceText) {
  if (!appState.transport || typeof appState.transport.compileLsl !== "function") {
    return {
      ok: false,
      errors: [{ line: 1, column: 1, message: "Live compiler is only available in Local ES6 mode." }],
      blueprint: null,
    };
  }
  return appState.transport.compileLsl(sourceText);
}

async function loadCustomWorld(sourceText, worldId = "custom") {
  if (!appState.transport || typeof appState.transport.loadCustomWorld !== "function") {
    return {
      ok: false,
      status: 501,
      messages: ["Live custom world execution is only available in Local ES6 mode."],
      errors: [{ line: 1, column: 1, message: "Not supported in this transport mode." }],
      diffs: [],
    };
  }
  const res = await appState.transport.loadCustomWorld(sourceText, worldId);
  if (!res?.ok) {
    return res;
  }
  const activeWorld = appState.transport.getWorldId();
  appState.selectedTargetName = "";
  appState.forceSpawnReset = true;
  movePlayerToward(50, 82);
  appState.modesController?.resetSearchState?.();
  await refreshBlueprint();
  populateWorldPicker(appState.worlds, appState.transport);
  renderScene(res);
  appendTranscriptEntry(`[COMPILE ${activeWorld}]`, res);
  appState.authController?.onWorldChange?.(activeWorld);
  await refreshSitemapAndViews();
  announce(`Compiled custom world ${res.scene?.title || activeWorld}.`);
  return res;
}

async function handleThingClick(thing, opts = {}) {
  appState.selectedTargetName = thing.name;
  updateSentenceBar();

  const verb = appState.activeVerb;
  const worldId = appState.transport?.getWorldId?.() || "leftys-bar";

  if (opts.fromInventory && MAP_ITEM_IDS.has(thing.id) && (verb === "use" || verb === "examine")) {
    const res = await executeStructuredAction(
      verb,
      thing.id,
      null,
      {},
      `${verb.toUpperCase()} ${thing.name}`,
    );
    await openMapModal();
    return res;
  }

  if (verb === "order" && worldId === "leftys-bar") {
    const chosenName =
      thing.kind === "drink"
        ? thing.name
        : dom.orderDrinkName.value.trim() || "House Special";
    dom.orderDrinkName.value = chosenName;
    const price = typeof thing.properties?.price === "number" ? thing.properties.price : 10;
    return executeStructuredAction(
      "order",
      "drink",
      null,
      { name: chosenName, price },
      `ORDER Drink "${chosenName}"`,
    );
  }

  if (verb === "read" || (verb === "edit" && thing.isContent)) {
    const res = await executeStructuredAction(
      "examine",
      thing.id,
      null,
      {},
      `EXAMINE ${thing.name}`,
    );
    appState.readerModal?.openThing?.(thing, res?.scene || appState.scene, {
      editMode: verb === "edit",
    });
    return res;
  }

  if (verb === "edit") {
    return appState.modesController?.setMode?.("wizard");
  }

  if (verb === "go") {
    return executeStructuredAction("examine", thing.id, null, {}, `EXAMINE ${thing.name}`);
  }

  const res = await executeStructuredAction(
    verb,
    thing.id,
    null,
    {},
    `${verb.toUpperCase()} ${thing.name}`,
  );
  if (verb === "examine" && thing.isContent && res?.ok) {
    appState.readerModal?.openThing?.(thing, res?.scene || appState.scene);
  }
  if (MAP_ITEM_IDS.has(thing.id) && verb === "use" && res?.ok) {
    await openMapModal();
  }
  return res;
}

function handleSentenceExecute() {
  const verb = appState.activeVerb;
  const worldId = appState.transport?.getWorldId?.() || "leftys-bar";
  if (verb === "look") {
    executeStructuredAction("look", null, null, {}, "LOOK");
    return;
  }
  if (verb === "order" && worldId === "leftys-bar") {
    const drinkName = dom.orderDrinkName.value.trim() || "Gin Fizz";
    executeStructuredAction(
      "order",
      "drink",
      null,
      { name: drinkName, price: 12 },
      `ORDER Drink "${drinkName}"`,
    );
    return;
  }
  if (appState.selectedTargetName) {
    executeStructuredAction(
      verb,
      appState.selectedTargetName,
      null,
      {},
      `${verb.toUpperCase()} ${appState.selectedTargetName}`,
    );
    return;
  }
  dom.parserInput.focus();
}

function populateWorldPicker(worlds, transport) {
  if (!dom.worldSelect) {
    return;
  }
  const activeId = transport.getWorldId();
  const baseList = Array.isArray(worlds) && worlds.length > 0 ? worlds : [];
  const list =
    activeId === "custom" && !baseList.some((w) => w.id === "custom")
      ? [...baseList, { id: "custom", title: appState.scene?.title || "Custom Spec" }]
      : baseList;
  if (list.length > 0) {
    const opts = list.map((w) => {
      const opt = document.createElement("option");
      opt.value = w.id;
      opt.textContent = w.title || w.id;
      opt.selected = w.id === activeId;
      return opt;
    });
    dom.worldSelect.replaceChildren(...opts);
  }
  dom.worldSelect.value = activeId;

  if (transport.mode === "server") {
    dom.worldSelect.disabled = true;
    if (dom.worldPickerNote) {
      dom.worldPickerNote.hidden = false;
      dom.worldPickerNote.textContent = "Server runs one --world at a time";
    }
  } else {
    dom.worldSelect.disabled = false;
    if (dom.worldPickerNote) {
      dom.worldPickerNote.hidden = true;
      dom.worldPickerNote.textContent = "";
    }
  }
}

function setupEventListeners() {
  dom.worldSelect?.addEventListener("change", () => {
    selectWorld(dom.worldSelect.value);
  });

  dom.graphicsSelect?.addEventListener("change", () => {
    setGraphicsStyle(dom.graphicsSelect.value);
  });

  dom.openMapBtn?.addEventListener("click", () => {
    openMapModal();
  });

  dom.executeSentenceBtn.addEventListener("click", handleSentenceExecute);
  dom.orderSubmitBtn.addEventListener("click", () => {
    appState.activeVerb = "order";
    handleSentenceExecute();
  });
  dom.orderDrinkName.addEventListener("input", updateSentenceBar);

  dom.parserForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const raw = dom.parserInput.value.trim();
    if (!raw) {
      return;
    }
    appState.commandHistory.push(raw);
    appState.historyIndex = appState.commandHistory.length;
    dom.parserInput.value = "";
    await executeCommandString(raw);
  });

  dom.parserInput.addEventListener("keydown", (event) => {
    if (event.key === "ArrowUp") {
      if (appState.commandHistory.length === 0) {
        return;
      }
      event.preventDefault();
      appState.historyIndex = Math.max(0, appState.historyIndex - 1);
      dom.parserInput.value = appState.commandHistory[appState.historyIndex] ?? "";
    } else if (event.key === "ArrowDown") {
      if (appState.commandHistory.length === 0) {
        return;
      }
      event.preventDefault();
      appState.historyIndex = Math.min(appState.commandHistory.length, appState.historyIndex + 1);
      dom.parserInput.value = appState.commandHistory[appState.historyIndex] ?? "";
    }
  });

  dom.resetBtn.addEventListener("click", async () => {
    if (!appState.transport) {
      return;
    }
    const res = await appState.transport.reset();
    appState.selectedTargetName = "";
    appState.forceSpawnReset = true;
    movePlayerToward(50, 82);
    dom.transcript.replaceChildren();
    appState.modesController?.resetSearchState?.();
    renderScene(res);
    appendTranscriptEntry("[RESET WORLD]", res);
    await refreshSitemapAndViews();
  });

  dom.exportBtn.addEventListener("click", async () => {
    if (!appState.transport) {
      return;
    }
    const worldId = appState.transport.getWorldId();
    const filename = `${worldId}-save.json`;
    const data = await appState.transport.exportState();
    const jsonText = JSON.stringify(data, null, 2);
    const blob = new Blob([jsonText], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    appendTranscriptEntry("[EXPORT JSON]", {
      ok: true,
      status: 200,
      messages: [`Exported world state JSON download (${filename}).`],
      diffs: [],
    });
  });

  dom.importBtn.addEventListener("click", () => {
    dom.importError.textContent = "";
    dom.importTextarea.value = "";
    dom.importFile.value = "";
    dom.importDialog.showModal();
  });

  dom.importFile.addEventListener("change", async () => {
    const file = dom.importFile.files?.[0];
    if (!file) {
      return;
    }
    try {
      dom.importTextarea.value = await file.text();
      dom.importError.textContent = "";
    } catch {
      dom.importError.textContent = "Unable to read the selected file.";
      announce("Unable to read the selected file.");
    }
  });

  dom.importCancelBtn.addEventListener("click", () => {
    dom.importDialog.close("cancel");
  });

  dom.importDialog.addEventListener("close", () => {
    dom.importDialog.returnValue = "";
  });

  dom.importConfirmBtn.addEventListener("click", async () => {
    const raw = dom.importTextarea.value.trim();
    if (!raw) {
      dom.importError.textContent = "Paste JSON or choose a save file first.";
      announce("Paste JSON or choose a save file first.");
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      dom.importError.textContent = "Invalid JSON syntax.";
      announce("Invalid JSON syntax.");
      return;
    }
    const res = await appState.transport.importState(parsed);
    if (res.ok) {
      appState.forceSpawnReset = true;
      if (dom.worldSelect) {
        dom.worldSelect.value = appState.transport.getWorldId();
      }
      appState.modesController?.resetSearchState?.();
      await refreshBlueprint();
    }
    renderScene(res);
    appendTranscriptEntry("[IMPORT JSON]", res);
    await refreshSitemapAndViews();
    if (res.ok) {
      dom.importDialog.close("import");
    } else {
      dom.importError.textContent = res.messages?.[0] || "Import rejected.";
      announce(dom.importError.textContent);
    }
  });

  if (dom.mobileAudioToggle) {
    const audioBar = dom.mobileAudioToggle.closest(".accessible-audio-bar");
    dom.mobileAudioToggle.addEventListener("click", () => {
      if (!audioBar) return;
      const expanded = audioBar.classList.toggle("mobile-expanded");
      dom.mobileAudioToggle.setAttribute("aria-expanded", expanded ? "true" : "false");
    });
  }

  if (dom.mobileHeaderToggle && dom.headerSecondaryDrawer) {
    dom.mobileHeaderToggle.addEventListener("click", () => {
      const expanded = dom.headerSecondaryDrawer.classList.toggle("mobile-expanded");
      dom.mobileHeaderToggle.setAttribute("aria-expanded", expanded ? "true" : "false");
    });
  }
}

async function importPublishedState(snapshot) {
  if (!appState.transport || !snapshot) {
    return null;
  }
  const res = await appState.transport.importState(snapshot);
  if (res.ok) {
    appState.forceSpawnReset = true;
    if (dom.worldSelect) {
      dom.worldSelect.value = appState.transport.getWorldId();
    }
    appState.modesController?.resetSearchState?.();
    await refreshBlueprint();
  }
  renderScene(res);
  appendTranscriptEntry("[IMPORT PUBLISHED]", res);
  await refreshSitemapAndViews();
  return res;
}

async function initApp() {
  applyDocumentGraphicsStyle(loadSavedGraphicsStyle());
  if (dom.edgeSandboxLink) {
    const isSandbox = isStaticSandboxOrigin();
    const edgeUrl = getConfiguredEdgeUrl() || "https://leisure-suit-laravel-edge.incus.workers.dev/";
    if (isSandbox) {
      dom.edgeSandboxLink.href = edgeUrl;
      dom.edgeSandboxLink.textContent = "Open Edge App (Passkeys)";
    } else {
      dom.edgeSandboxLink.href = "https://e12e.github.io/leisure-suit-laravel/";
      dom.edgeSandboxLink.textContent = "Open Static Sandbox";
    }
  }
  renderVerbButtons();
  updateSentenceBar();
  setupEventListeners();
  appState.speechController = initSpeechControls(window.lslApp);
  appState.trackerController = initTrackerControls(window.lslApp);
  appState.syncController = createSyncController({
    statusSlotEl: dom.pwaStatusSlot,
    dialogEl: dom.conflictDialog,
    app: window.lslApp,
  });
  await appState.syncController.init().catch(() => null);
  void initPwaControls(appState.syncController);
  appState.authController = initAuthControls(window.lslApp, {
    dialogEl: dom.authDialog,
  });

  appState.mapController = createMapController({
    dialogEl: dom.mapDialog,
    bodyEl: dom.mapDialogBody,
    titleEl: dom.mapDialogTitle,
    subtitleEl: dom.mapDialogSubtitle,
    statusEl: dom.mapDialogStatus,
    closeBtnEl: dom.mapCloseBtn,
    sidebarEl: dom.browseSidebar,
    onTravel: (roomId) => travelToRoom(roomId),
    onAnnounce: announce,
  });

  appState.readerModal = createReaderModalController({
    dialogEl: dom.readerDialog,
    titleEl: dom.readerDialogTitle,
    bodyEl: dom.readerDialogBody,
    closeBtnEl: dom.readerCloseBtn,
    app: window.lslApp,
    onAnnounce: announce,
  });

  appState.modesController = createModesController({
    adventureView: dom.adventureView,
    browseView: dom.browseView,
    browseContentEl: dom.browseContent,
    browseSidebarEl: dom.browseSidebar,
    wizardView: dom.wizardView,
    modeButtons: [dom.modeAdventureBtn, dom.modeBrowseBtn, dom.modeWizardBtn],
    mapController: appState.mapController,
    app: window.lslApp,
    onWorldSwitch: (worldId) => selectWorld(worldId),
    onAnnounce: announce,
    onWizardRender: (publishSlot, ctx) =>
      appState.authController?.mountWizardPublish?.(publishSlot, ctx),
  });

  try {
    const manifest = await loadStageManifest("./assets/manifest.json").catch(() => null);
    appState.stageManifest = manifest;
    appState.stage = createStageController({
      stageFrame: dom.stageFrame,
      manifest,
      manifestUrl: "./assets/manifest.json",
      graphicsStyle: appState.graphicsStyle,
    });
    await appState.stage.init().catch(() => null);

    const transport = await createTransport();
    appState.transport = transport;
    const initRes = await transport.init();
    appState.worlds = await transport.listWorlds().catch(() => []);
    populateWorldPicker(appState.worlds, transport);
    await refreshBlueprint();
    renderScene(initRes);
    appendTranscriptEntry(`[INIT ${transport.modeLabel}]`, initRes);

    const pubSite = readPublishedSiteFromLocation();
    if (pubSite) {
      const pubUrl = `./api/sites/public/${encodeURIComponent(pubSite.handle)}/${encodeURIComponent(pubSite.slug)}`;
      const pubResp = await fetchSameOriginJson(pubUrl).catch(() => null);
      if (pubResp?.ok && pubResp.json?.site?.state) {
        const snapshot = {
          ...pubResp.json.site.state,
          ...(pubResp.json.site.lslSource ? { lslSource: pubResp.json.site.lslSource } : {}),
        };
        await importPublishedState(snapshot);
        await saveSiteSyncMeta(pubResp.json.site.slug || pubSite.slug, {
          slug: pubResp.json.site.slug || pubSite.slug,
          baseVersion: Number(pubResp.json.site.version ?? 1),
          baseState: structuredClone(pubResp.json.site.state),
        }).catch(() => null);
        const requestedMode = readModeFromLocation();
        if (requestedMode !== "adventure") {
          await appState.modesController?.setMode?.(requestedMode, { silent: true });
        }
      }
    }

    await refreshSitemapAndViews();
    await appState.authController?.init?.().catch(() => null);
  } catch (err) {
    appendTranscriptEntry("[INIT ERROR]", {
      ok: false,
      status: 500,
      messages: [err?.message || "Failed to initialize game transport."],
      diffs: [],
    });
  }
}

async function syncSessionFlags(session = {}) {
  if (!appState.transport || typeof appState.transport.syncSessionFlags !== "function") {
    return null;
  }
  const res = await appState.transport.syncSessionFlags(session);
  if (res) {
    renderScene(res);
    appState.modesController?.refresh?.();
  }
  return res;
}

window.lslApp = {
  runCommand: executeCommandString,
  runAction: executeStructuredAction,
  travelTo: travelToRoom,
  selectWorld,
  compileLsl,
  loadCustomWorld,
  syncSessionFlags,
  setGraphicsStyle,
  getGraphicsStyle: () => appState.graphicsStyle,
  setMode: (mode) => appState.modesController?.setMode?.(mode),
  getMode: () => appState.modesController?.getMode?.() || "adventure",
  openMap: openMapModal,
  openReader: (thing, opts) => appState.readerModal?.openThing?.(thing, appState.scene, opts),
  getWorldId: () => appState.transport?.getWorldId?.() || "leftys-bar",
  getWorlds: () => appState.worlds,
  getScene: () => appState.scene,
  getVocabulary: () => appState.vocabulary,
  getSitemap: () => appState.sitemap,
  getBlueprint: () => appState.blueprint,
  getLastResponse: () => appState.lastResponse,
  getTransport: () => appState.transport,
  getSpeechSlot: () => dom.speechSlot,
  getMusicSlot: () => dom.musicSlot,
  getAuthSlot: () => dom.authSlot,
  getAuthController: () => appState.authController,
  getSpeechController: () => appState.speechController,
  getTrackerController: () => appState.trackerController,
  getSyncController: () => appState.syncController,
  importPublishedState,
  announce,
  announceAlert,
  appendTranscriptEntry,
  renderScene,
};

initApp();
