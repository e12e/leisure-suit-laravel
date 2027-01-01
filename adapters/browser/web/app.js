/**
 * Leisure Suit Laravel — Unified Adventure / Browse / Wizard Frontend (PR 24)
 */

import {
  createTransport,
  fallbackTokenizeLsl,
  fetchSameOriginJson,
  getConfiguredEdgeUrl,
  isStaticSandboxOrigin,
  readPublishedSiteFromLocation,
  readRoomRouteFromLocation,
} from "./transport.js";
import {
  computeTextOnlyHash,
  computeVoiceClipHash,
  initSpeechControls,
} from "./speech.js";
import { initQuickAudioControls } from "./audio-quick.js";
import {
  createUtilityTabsController,
  openUtilityDialogWithTabs,
  renderParserSuggestionChips,
  wireUtilitySplashControls,
} from "./utility-ui.js";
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
import {
  createModesController,
  readModeFromLocation,
  readSurfaceFromLocation,
  readStandaloneConfig,
} from "./modes.js";
import {
  readSkuSlugFromLocation,
  readTutorialModeFromLocation,
  readWikiSlugFromLocation,
} from "./modes/helpers.js";
import { createSplashController, resetSplashSeen } from "./splash.js";
import { createMapController, getMapThemeForWorld } from "./map.js";
import {
  loadAiIntentModule,
  loadVaultModule,
  loadVoteBoardModule,
  looksLikeVoteCommand,
} from "./lazy-modules.js";
import { initTrackerControls } from "./tracker.js";
import {
  buildMobileThingActions,
  computeWorldVerbs,
  groupRoomHotspots,
} from "./verbs.js";
import { createReaderModalController } from "./reader-modal.js";
import { createComposeModalController } from "./compose-modal.js";
import { createSearchModalController } from "./search-modal.js";
import {
  createMediaCaptureController,
  deleteCustomPoster,
  isSafePosterDisplayUrl,
  listCustomPostersForThing,
  parsePosterCustomizeCommand,
  saveCustomPoster,
} from "./media-capture.js";
import {
  findAuthUnlockThing,
  formatDiff,
  installDialogLightDismiss,
  isSafeHttpUrl,
  slugifyText,
  unlockAuthWithHint,
} from "./modes/helpers.js";
import { fallbackMarkdownExcerpt, fallbackMarkdownToc } from "./modes/markdown.js";
import { initPwaControls } from "./pwa.js";
import { loadUserMedia, saveSiteSyncMeta } from "./storage.js";
import { renderWorldBrowser } from "./world-browser.js";

let authModulePromise = null;
let syncModulePromise = null;

function loadAuthModule() {
  if (!authModulePromise) {
    authModulePromise = import("./auth.js");
  }
  return authModulePromise;
}

function loadSyncModule() {
  if (!syncModulePromise) {
    syncModulePromise = import("./sync.js");
  }
  return syncModulePromise;
}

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

const GRAPHICS_STORAGE_KEY = "lsl:graphics-style";
const THEME_STORAGE_KEY = "lsl:theme";
const MOBILE_VERB_DRAWER_KEY = "lsl:mobile-verb-drawer";
const CLASSIC_CONTROLS_DRAWER_KEY = "lsl:classic-controls-drawer";

function getActiveWorldIdFallback() {
  return appState.transport?.getWorldId?.() || appState.worlds?.[0]?.id || "default";
}

function findOrderCreateKind(scene = appState.scene, blueprint = appState.blueprint) {
  const kinds = Array.isArray(blueprint?.createKinds)
    ? blueprint.createKinds
    : Array.isArray(scene?.createKinds)
      ? scene.createKinds
      : [];
  return kinds.find((k) => k?.primaryVerb === "order") || null;
}

const appState = {
  transport: null,
  stage: null,
  stageManifest: null,
  graphicsStyle: "sci",
  modesController: null,
  mapController: null,
  authController: null,
  vaultController: null,
  speechController: null,
  trackerController: null,
  syncController: null,
  readerModal: null,
  composeModal: null,
  searchModal: null,
  computerModal: null,
  companionModal: null,
  splashController: null,
  tutorialHandle: null,
  utilityTabs: null,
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
  bootReady: false,
  portalReturnStack: [],
  activeSiteMeta: null,
  voiceoverPacks: [],
  activeVoiceoverPack: null,
};

const dom = {
  appTitle: document.getElementById("app-title"),
  appSubtitle: document.getElementById("app-subtitle"),
  worldSelect: document.getElementById("world-select"),
  headerWorldsBtn: document.getElementById("header-worlds-btn"),
  worldsDialog: document.getElementById("worlds-dialog"),
  worldsCloseBtn: document.getElementById("worlds-close-btn"),
  worldBrowserSlot: document.getElementById("world-browser-slot"),
  graphicsSelect: document.getElementById("graphics-select"),
  themeSelect: document.getElementById("theme-select"),
  headerSearchBtn: document.getElementById("header-search-btn"),
  headerOverflowBtn: document.getElementById("header-overflow-btn"),
  utilityDialog: document.getElementById("utility-dialog"),
  utilityTabs: document.getElementById("utility-tabs"),
  utilityCloseBtn: document.getElementById("utility-close-btn"),
  quickSearchDialog: document.getElementById("quick-search-dialog"),
  quickSearchTitle: document.getElementById("quick-search-dialog-title"),
  quickSearchBody: document.getElementById("quick-search-body"),
  quickSearchCloseBtn: document.getElementById("quick-search-close-btn"),
  composeDialog: document.getElementById("compose-dialog"),
  composeTitle: document.getElementById("compose-dialog-title"),
  composeBody: document.getElementById("compose-dialog-body"),
  composeCloseBtn: document.getElementById("compose-close-btn"),
  hotspotActionDialog: document.getElementById("hotspot-action-dialog"),
  hotspotActionTitle: document.getElementById("hotspot-action-title"),
  hotspotActionBody: document.getElementById("hotspot-action-body"),
  hotspotActionCloseBtn: document.getElementById("hotspot-action-close-btn"),
  modePager: document.getElementById("mode-pager"),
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
  quickWorldsBar: document.getElementById("quick-worlds-bar"),
  stageHeading: document.getElementById("stage-heading"),
  gameStatusHud: document.getElementById("game-status-hud"),
  stageDescription: document.getElementById("stage-description"),
  roomRouteCaption: document.getElementById("room-route-caption"),
  stagePortalReturnBtn: document.getElementById("stage-portal-return-btn"),
  surfacePortalReturnBtn: document.getElementById("surface-portal-return-btn"),
  stageOpenBrowseBtn: document.getElementById("stage-open-browse-btn"),
  stageFrame: document.getElementById("stage-frame"),
  stageFullscreenBtn: document.getElementById("stage-fullscreen-btn"),
  stageMenuShortcutBtn: document.getElementById("stage-menu-shortcut-btn"),
  stageAudioToolbar: document.getElementById("stage-audio-toolbar"),
  roomBackdrop: document.getElementById("room-backdrop"),
  hotspotLayer: document.getElementById("hotspot-layer"),
  playerMarker: document.getElementById("player-marker"),
  latestResponse: document.getElementById("latest-response"),
  adventureUnlockBanner: document.getElementById("adventure-unlock-banner"),
  classicControlsDrawer: document.getElementById("classic-controls-drawer"),
  mobileVerbDrawer: document.getElementById("mobile-verb-drawer"),
  transcriptDrawer: document.getElementById("transcript-drawer"),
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
  parserAutocomplete: document.getElementById("parser-autocomplete"),
  parserSuggestions: document.getElementById("parser-suggestions"),
  aiIntentSlot: document.getElementById("ai-intent-slot"),
  aiIntentFeedback: document.getElementById("ai-intent-feedback"),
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
  adminDialog: document.getElementById("admin-dialog"),
  readerDialog: document.getElementById("reader-dialog"),
  readerDialogTitle: document.getElementById("reader-dialog-title"),
  readerDialogBody: document.getElementById("reader-dialog-body"),
  readerCloseBtn: document.getElementById("reader-close-btn"),
  musicSlot: document.getElementById("music-controls-slot"),
  speechSlot: document.getElementById("speech-controls-slot"),
  utilityAudioSection: document.getElementById("utility-audio-section"),
  utilityAudioHeading: document.getElementById("utility-audio-heading"),
  pwaStatusSlot: document.getElementById("pwa-status-slot"),
  conflictDialog: document.getElementById("conflict-dialog"),
  vaultOpenBtn: document.getElementById("vault-open-btn"),
  vaultDialog: document.getElementById("vault-dialog"),
  vaultDialogBody: document.getElementById("vault-dialog-body"),
  vaultDialogStatus: document.getElementById("vault-dialog-status"),
  vaultCloseBtn: document.getElementById("vault-close-btn"),
  openComputerBtn: document.getElementById("open-computer-btn"),
  computerDialog: document.getElementById("computer-dialog"),
  computerDialogTitle: document.getElementById("computer-dialog-title"),
  computerDialogBody: document.getElementById("computer-dialog-body"),
  computerStepBackBtn: document.getElementById("computer-step-back-btn"),
  computerCloseBtn: document.getElementById("computer-close-btn"),
  posterDialog: document.getElementById("poster-dialog"),
  posterDialogTitle: document.getElementById("poster-dialog-title"),
  posterCloseBtn: document.getElementById("poster-close-btn"),
  posterPrevBtn: document.getElementById("poster-prev-btn"),
  posterNextBtn: document.getElementById("poster-next-btn"),
  posterSlideCounter: document.getElementById("poster-slide-counter"),
  posterCustomizeBtn: document.getElementById("poster-customize-btn"),
  posterZoomBtn: document.getElementById("poster-zoom-btn"),
  posterDialogImage: document.getElementById("poster-dialog-image"),
  posterDialogCaption: document.getElementById("poster-dialog-caption"),
  posterDialogDisclaimer: document.getElementById("poster-dialog-disclaimer"),
  posterCustomizePanel: document.getElementById("poster-customize-panel"),
  posterUploadBtn: document.getElementById("poster-upload-btn"),
  posterVaultBtn: document.getElementById("poster-vault-btn"),
  posterResetBtn: document.getElementById("poster-reset-btn"),
  posterAiForm: document.getElementById("poster-ai-form"),
  posterAiPrompt: document.getElementById("poster-ai-prompt"),
  posterAiModel: document.getElementById("poster-ai-model"),
  posterAiGenerateBtn: document.getElementById("poster-ai-generate-btn"),
  posterCustomizeStatus: document.getElementById("poster-customize-status"),
  openCompanionBtn: document.getElementById("open-companion-btn"),
  companionDialog: document.getElementById("companion-dialog"),
  companionDialogTitle: document.getElementById("companion-dialog-title"),
  companionDialogBody: document.getElementById("companion-dialog-body"),
  companionCloseBtn: document.getElementById("companion-close-btn"),
  openVotesBtn: document.getElementById("open-votes-btn"),
  voteDialog: document.getElementById("vote-dialog"),
  voteDialogTitle: document.getElementById("vote-dialog-title"),
  voteDialogBody: document.getElementById("vote-dialog-body"),
  voteCloseBtn: document.getElementById("vote-close-btn"),
  mediaCaptureDialog: document.getElementById("media-capture-dialog"),
  mediaCaptureTitle: document.getElementById("media-capture-title"),
  mediaCaptureBody: document.getElementById("media-capture-body"),
  mediaCaptureCloseBtn: document.getElementById("media-capture-close-btn"),
  splashDialog: document.getElementById("splash-dialog"),
  openTutorialBtn: document.getElementById("open-tutorial-btn"),
  utilityShowSplashBtn: document.getElementById("utility-show-splash-btn"),
  utilityResetSplashBtn: document.getElementById("utility-reset-splash-btn"),
  edgeSandboxLink: document.getElementById("edge-sandbox-link"),
  headerSponsorLink: document.getElementById("header-sponsor-link"),
  docsSponsorLink: document.getElementById("docs-sponsor-link"),
  localStorageBanner: document.getElementById("local-storage-banner"),
  surfaceWebNav: document.getElementById("surface-web-nav"),
  surfaceGameStrip: document.getElementById("surface-game-strip"),
  surfaceGameTitle: document.getElementById("surface-game-title"),
  surfaceGameRoom: document.getElementById("surface-game-room"),
  surfaceGameMapBtn: document.getElementById("surface-game-map-btn"),
  surfaceGameAudioBtn: document.getElementById("surface-game-audio-btn"),
  surfaceGameSettingsBtn: document.getElementById("surface-game-settings-btn"),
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

function normalizeThemeChoice(val) {
  const s = typeof val === "string" ? val.trim().toLowerCase() : "";
  return s === "light" || s === "dark" || s === "auto" ? s : "auto";
}

function readThemePreference() {
  if (typeof window !== "undefined" && window.__lslTheme?.readStoredTheme) {
    return window.__lslTheme.readStoredTheme();
  }
  try {
    return normalizeThemeChoice(window.localStorage?.getItem?.(THEME_STORAGE_KEY));
  } catch {
    return "auto";
  }
}

function applyThemePreference(nextTheme, { persist = true } = {}) {
  const normalized = normalizeThemeChoice(nextTheme);
  if (typeof window !== "undefined" && window.__lslTheme) {
    if (persist) {
      window.__lslTheme.persistTheme(normalized);
    }
    window.__lslTheme.applyTheme(normalized);
  } else {
    if (persist) {
      try {
        window.localStorage?.setItem?.(THEME_STORAGE_KEY, normalized);
      } catch {
        // Ignore storage SecurityError
      }
    }
    document.documentElement.dataset.theme = normalized;
    const csMeta = document.querySelector('meta[name="color-scheme"]');
    if (csMeta) {
      csMeta.setAttribute("content", normalized === "auto" ? "light dark" : normalized);
    }
  }
  if (dom.themeSelect && dom.themeSelect.value !== normalized) {
    dom.themeSelect.value = normalized;
  }
  return normalized;
}

function updateParserAutocomplete(scene, vocabulary, currentInput = "") {
  renderParserSuggestionChips({
    containerEl: dom.parserSuggestions,
    autocompleteEl: dom.parserAutocomplete,
    inputEl: dom.parserInput,
    scene,
    vocabulary,
    currentInput,
    doc: document,
    onRunCommand: async (cmd) => {
      const clean = String(cmd || "").trim();
      if (!clean) return;
      appState.commandHistory.push(clean);
      appState.historyIndex = appState.commandHistory.length;
      await executeCommandString(clean);
    },
  });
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
  if (/^asset:[a-z0-9][a-z0-9._-]*$/i.test(rawBackdrop)) {
    const assetId = rawBackdrop.slice("asset:".length);
    const pubSite = readPublishedSiteFromLocation();
    if (pubSite) {
      return `./u/${encodeURIComponent(pubSite.handle)}/${encodeURIComponent(pubSite.slug)}/assets/${encodeURIComponent(assetId)}`;
    }
    const authState = appState.authController?.getState?.();
    if (authState?.authenticated && authState?.user?.handle && authState?.publish?.slug) {
      return `./u/${encodeURIComponent(authState.user.handle)}/${encodeURIComponent(authState.publish.slug)}/assets/${encodeURIComponent(assetId)}`;
    }
    return `./assets/${assetId}`;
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
  return "./assets/alley.svg";
}

function updateSentenceBar() {
  const verbUpper = appState.activeVerb.toUpperCase();
  if (appState.activeVerb === "order") {
    const orderKind = findOrderCreateKind();
    const kindLabel = orderKind?.label || orderKind?.kind || "Item";
    const itemName = dom.orderDrinkName.value.trim() || kindLabel;
    dom.sentencePreview.textContent = `ORDER ${kindLabel} "${itemName}"`;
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
        appState.composeModal?.open?.();
      } else if (verb.id === "search") {
        void appState.searchModal?.open?.({ modeContext: "adventure" });
      }
    });
    return btn;
  });
  dom.verbGrid.replaceChildren(...buttons);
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

  if (status === 401 && response?.unlockHint?.name) {
    const hintText = `Unlock hint: ${response.unlockHint.verb || "use"} ${response.unlockHint.name}`;
    if (!messages.some((m) => m.includes(response.unlockHint.name))) {
      const hintP = document.createElement("p");
      hintP.className = "hint-text";
      hintP.textContent = hintText;
      li.append(hintP);
    }
  }

  dom.transcript.append(li);
  while (dom.transcript.children.length > 80) {
    dom.transcript.firstElementChild?.remove();
  }
  dom.transcript.scrollTop = dom.transcript.scrollHeight;

  if (dom.latestResponse) {
    const latestText = messages.length > 0 ? messages.join(" ") : commandLabel;
    dom.latestResponse.textContent = latestText;
    dom.latestResponse.dataset.ok = String(ok);
    dom.latestResponse.hidden = !latestText;
  }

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

function applyHotspotEdgeAlignment(btn, rect) {
  if (!btn || !rect) return;
  const centerX = (Number(rect.x) || 0) + (Number(rect.w) || 0) / 2;
  if (centerX <= 22) {
    btn.classList.add("hotspot-align-start");
  } else if (centerX >= 78) {
    btn.classList.add("hotspot-align-end");
  }
  if ((Number(rect.y) || 0) >= 78) {
    btn.classList.add("hotspot-align-top");
  }
}

function layoutHotspotTags() {
  if (!dom.stageFrame || !dom.hotspotLayer) return;
  const frameRect = dom.stageFrame.getBoundingClientRect?.();
  if (!frameRect || frameRect.width <= 0 || frameRect.height <= 0) return;

  const innerLeft = frameRect.left + (dom.stageFrame.clientLeft || 0);
  const innerTop = frameRect.top + (dom.stageFrame.clientTop || 0);
  const innerWidth = dom.stageFrame.clientWidth || frameRect.width;
  const innerHeight = dom.stageFrame.clientHeight || frameRect.height;
  const pad = 2;
  const boundLeft = innerLeft + pad;
  const boundTop = innerTop + pad;
  const boundRight = innerLeft + innerWidth - pad;
  const boundBottom = innerTop + innerHeight - pad;

  const buttons = Array.from(dom.hotspotLayer.querySelectorAll(".hotspot-btn"));
  for (const btn of buttons) {
    const tag = btn.querySelector(".hotspot-tag");
    if (!tag) continue;
    tag.style.setProperty("--tag-x", "0px");
    tag.style.setProperty("--tag-y", "0px");
  }

  const placed = [];
  if (dom.stageAudioToolbar) {
    const toolbarRect = dom.stageAudioToolbar.getBoundingClientRect?.();
    if (toolbarRect && toolbarRect.width > 0 && toolbarRect.height > 0) {
      placed.push({
        left: toolbarRect.left,
        top: toolbarRect.top,
        right: toolbarRect.right,
        bottom: toolbarRect.bottom,
      });
    }
  }
  const gap = 2;
  const overlapsPlaced = (rect) =>
    placed.some(
      (p) =>
        rect.left < p.right + gap &&
        rect.right + gap > p.left &&
        rect.top < p.bottom + gap &&
        rect.bottom + gap > p.top,
    );
  const clampDx = (tagRect, dx) => {
    let nextDx = dx;
    if (tagRect.right + nextDx > boundRight) {
      nextDx -= tagRect.right + nextDx - boundRight;
    }
    if (tagRect.left + nextDx < boundLeft) {
      nextDx += boundLeft - (tagRect.left + nextDx);
    }
    return nextDx;
  };
  const clampDy = (tagRect, dy) => {
    let nextDy = dy;
    if (tagRect.bottom + nextDy > boundBottom) {
      nextDy -= tagRect.bottom + nextDy - boundBottom;
    }
    if (tagRect.top + nextDy < boundTop) {
      nextDy += boundTop - (tagRect.top + nextDy);
    }
    return nextDy;
  };

  for (const btn of buttons) {
    const tag = btn.querySelector(".hotspot-tag");
    if (!tag) continue;
    const tagRect = tag.getBoundingClientRect();
    if (!tagRect || tagRect.width <= 0 || tagRect.height <= 0) continue;

    const btnRect = btn.getBoundingClientRect();
    const baseDx = clampDx(tagRect, 0);
    const baseDy = clampDy(tagRect, 0);
    let bestDx = baseDx;
    let bestDy = baseDy;

    const makeBox = (dx, dy) => ({
      left: tagRect.left + dx,
      top: tagRect.top + dy,
      right: tagRect.right + dx,
      bottom: tagRect.bottom + dy,
    });

    if (overlapsPlaced(makeBox(bestDx, bestDy))) {
      const stepY = Math.ceil(tagRect.height + 3);
      const topOfBtnDy = btnRect.top + 2 - tagRect.top;
      const aboveBtnDy = btnRect.top - tagRect.height - 3 - tagRect.top;
      const belowBtnDy = btnRect.bottom + 3 - tagRect.top;
      const yOffsets = [
        baseDy,
        topOfBtnDy,
        aboveBtnDy,
        belowBtnDy,
        baseDy - stepY,
        baseDy + stepY,
        baseDy - stepY * 2,
        baseDy + stepY * 2,
        baseDy - stepY * 3,
        baseDy + stepY * 3,
      ];
      const xOffsets = [0, -24, 24, -48, 48, -72, 72, -96, 96];
      let bestDist = Infinity;
      let foundClear = false;
      for (const rawDy of yOffsets) {
        for (const offX of xOffsets) {
          const candDx = clampDx(tagRect, baseDx + offX);
          const candDy = clampDy(tagRect, rawDy);
          const box = makeBox(candDx, candDy);
          if (
            box.left < boundLeft - 0.5 ||
            box.right > boundRight + 0.5 ||
            box.top < boundTop - 0.5 ||
            box.bottom > boundBottom + 0.5
          ) {
            continue;
          }
          if (!overlapsPlaced(box)) {
            const dist = Math.abs(candDx - baseDx) + Math.abs(candDy - baseDy);
            if (!foundClear || dist < bestDist) {
              foundClear = true;
              bestDist = dist;
              bestDx = candDx;
              bestDy = candDy;
            }
          }
        }
      }
    }

    tag.style.setProperty("--tag-x", `${Math.round(bestDx * 100) / 100}px`);
    tag.style.setProperty("--tag-y", `${Math.round(bestDy * 100) / 100}px`);
    placed.push(makeBox(bestDx, bestDy));
  }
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
    applyHotspotEdgeAlignment(btn, rect);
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
  const exitHotspots =
    room.exitHotspots && typeof room.exitHotspots === "object" ? room.exitHotspots : null;
  const exitEntries = Object.entries(exits);
  exitEntries.forEach(([dir, destId], idx) => {
    const rect = computeExitHotspotRect(dir, idx, exitHotspots);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "hotspot-btn exit-hotspot";
    applyHotspotEdgeAlignment(btn, rect);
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
    shelfBtn.className = "hotspot-btn shelf-hotspot hotspot-align-end";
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
  layoutHotspotTags();
  if (typeof globalThis.requestAnimationFrame === "function") {
    globalThis.requestAnimationFrame(() => layoutHotspotTags());
  }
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

function formatLedgerSummary(scene) {
  const summary = Array.isArray(scene?.ledgerSummary) ? scene.ledgerSummary : [];
  if (summary.length > 0) {
    return summary
      .map((entry) => `${entry?.label || entry?.kind || "Records"}: ${Number(entry?.count ?? 0)}`)
      .join(" | ");
  }
  const allThings = Array.isArray(scene?.allThings) ? scene.allThings : [];
  const kindCount = Object.keys(scene?.kinds || {}).length;
  return `Records: ${allThings.length} | Kinds: ${kindCount}`;
}

function renderStatusStrip(scene, response) {
  const route = scene?.room?.route || "/";
  const authenticated = Boolean(scene?.flags?.authenticated);
  const status = response?.status ?? 200;
  const ok = response ? Boolean(response.ok) : status < 400;

  dom.statusRoute.textContent = `GET ${route}`;
  dom.statusAuth.textContent = `AUTH: ${authenticated}`;
  dom.statusAuth.dataset.auth = String(authenticated);
  const ledgerText = formatLedgerSummary(scene);
  dom.statusLedger.textContent = ledgerText;
  if (dom.gameStatusHud) {
    const summaryArr =
      Array.isArray(scene?.statusSummary) && scene.statusSummary.length > 0
        ? scene.statusSummary
        : Array.isArray(scene?.ledgerSummary) && scene.ledgerSummary.length > 0
          ? scene.ledgerSummary
          : null;
    const hasCustomStatus = Boolean(summaryArr);
    dom.gameStatusHud.textContent = hasCustomStatus ? ledgerText : "";
    dom.gameStatusHud.hidden = !hasCustomStatus;
  }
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
  if (dom.localStorageBanner) {
    const authState = appState.authController?.getState?.();
    const isEdgeSignedIn = Boolean(authState?.edgeAvailable && authState?.authenticated);
    const isLocalStorageOnly = appState.transport?.mode === "local" && !isEdgeSignedIn;
    dom.localStorageBanner.hidden = !isLocalStorageOnly;
  }
}

function updateHeaderTheme(worldId, scene) {
  const titleText = scene?.title || "Leisure Suit Laravel";
  dom.appTitle.textContent = titleText;
  dom.appSubtitle.textContent =
    (typeof scene?.subtitle === "string" && scene.subtitle.trim()) ||
    (typeof appState.blueprint?.subtitle === "string" && appState.blueprint.subtitle.trim()) ||
    (typeof scene?.intro === "string" && scene.intro.trim()) ||
    "Interactive #lang lsl Web Application";
  const mapTheme = getMapThemeForWorld(worldId, scene);
  dom.openMapBtn.textContent = mapTheme.buttonLabel;
  if (dom.worldSelect && worldId && dom.worldSelect.value !== worldId) {
    const hasOption = Array.from(dom.worldSelect.options).some((opt) => opt.value === worldId);
    if (hasOption) {
      dom.worldSelect.value = worldId;
    }
  }
}

function renderAdventureUnlockBanner(response) {
  if (!dom.adventureUnlockBanner) {
    return;
  }
  const scene = appState.scene || {};
  const authenticated = Boolean(scene?.flags?.authenticated);
  if (response?.status === 401 && !authenticated) {
    const authItem = findAuthUnlockThing(scene, appState.blueprint, response?.unlockHint);
    if (authItem) {
      const msgSpan = document.createElement("span");
      msgSpan.className = "unlock-hint";
      msgSpan.textContent = response.messages?.[0] || `Unlock with ${authItem.name}.`;

      const unlockBtn = document.createElement("button");
      unlockBtn.type = "button";
      unlockBtn.id = "adventure-unlock-btn";
      unlockBtn.className = "action-btn primary-btn";
      const vLabel =
        (authItem.unlockVerb || "use").charAt(0).toUpperCase() +
        (authItem.unlockVerb || "use").slice(1);
      unlockBtn.textContent = `${vLabel} ${authItem.name} (Unlock)`;
      unlockBtn.addEventListener("click", async () => {
        const unlockRes = await unlockAuthWithHint(window.lslApp, response?.unlockHint);
        if (unlockRes?.res) {
          renderScene(unlockRes.res);
          appendTranscriptEntry(
            `[${(authItem.unlockVerb || "use").toUpperCase()} ${authItem.name}]`,
            unlockRes.res,
          );
          await refreshSitemapAndViews();
        }
      });

      dom.adventureUnlockBanner.replaceChildren(msgSpan, unlockBtn);
      dom.adventureUnlockBanner.hidden = false;
      return;
    }
  }
  if (response?.ok || authenticated) {
    dom.adventureUnlockBanner.hidden = true;
    dom.adventureUnlockBanner.replaceChildren();
  }
}

function renderSurfaceChrome(scene, sitemap = null) {
  const standalone = readStandaloneConfig();
  const activeSurface =
    standalone?.surface ||
    document.documentElement?.dataset?.surface ||
    appState.modesController?.getSurface?.() ||
    "";
  const room = scene?.room || {};
  if (dom.surfaceGameTitle) {
    dom.surfaceGameTitle.textContent = scene?.title || dom.appTitle?.textContent || "World";
  }
  if (dom.surfaceGameRoom) {
    dom.surfaceGameRoom.textContent = room.name || room.route || "Room";
  }
  if (dom.surfaceGameStrip) {
    dom.surfaceGameStrip.hidden = activeSurface !== "game";
  }
  if (dom.surfaceWebNav) {
    if (activeSurface !== "web") {
      dom.surfaceWebNav.hidden = true;
      dom.surfaceWebNav.replaceChildren();
      return;
    }
    const rooms = Array.isArray(sitemap?.rooms) ? sitemap.rooms : [];
    const activeRoomId = room.id || "";
    const links = rooms.map((entry) => {
      const a = document.createElement("a");
      a.className = "surface-web-nav-link";
      const routePath = String(entry?.route || "/");
      a.href = `#mode=browse&room=${encodeURIComponent(routePath)}`;
      a.textContent = entry?.name || routePath;
      if (entry?.id && entry.id === activeRoomId) {
        a.setAttribute("aria-current", "page");
      }
      a.addEventListener("click", (ev) => {
        ev.preventDefault();
        if (entry?.id && entry.id !== appState.scene?.room?.id) {
          void travelToRoom(entry.id);
        }
      });
      return a;
    });
    dom.surfaceWebNav.replaceChildren(...links);
    dom.surfaceWebNav.hidden = links.length === 0;
  }
}

const PORTAL_STACK_STORAGE_KEY = "lsl:portal-return-stack";
const PORTAL_STACK_MAX = 16;

function resolveEdgeRequestUrl(relativePath) {
  const cleanRel = String(relativePath || "").replace(/^\.\//, "").replace(/^\/+/, "");
  const authEdge = appState.authController?.getState?.()?.edgeUrl;
  const configured = authEdge || getConfiguredEdgeUrl();
  if (configured && /^https?:\/\//i.test(configured)) {
    return `${configured.replace(/\/+$/, "")}/${cleanRel}`;
  }
  return `./${cleanRel}`;
}

async function fetchEdgeJson(relativePath, init = {}) {
  const url = resolveEdgeRequestUrl(relativePath);
  try {
    const res = await fetch(url, {
      credentials: "include",
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {}),
      },
      ...init,
    });
    const json = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, json, error: json?.error || null };
  } catch (err) {
    return { ok: false, status: 0, json: null, error: err?.message || "Network request failed." };
  }
}

function savePortalReturnStackToSession() {
  try {
    const compact = appState.portalReturnStack.map((item) => ({
      handle: item.handle || "",
      slug: item.slug || "",
      worldId: item.worldId || "",
      roomId: item.roomId || "",
      roomRoute: item.roomRoute || "/",
      worldTitle: item.worldTitle || "",
      sourceKind: item.sourceKind || "local",
    }));
    globalThis.sessionStorage?.setItem?.(PORTAL_STACK_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage failures
  }
}

function updatePortalReturnButtons() {
  const stack = appState.portalReturnStack;
  const top = stack.length > 0 ? stack[stack.length - 1] : null;
  const label = top
    ? `Return to ${top.worldTitle || top.slug || top.worldId || "Source World"}`
    : "Return to Source World";
  if (dom.stagePortalReturnBtn) {
    dom.stagePortalReturnBtn.hidden = !top;
    dom.stagePortalReturnBtn.textContent = label;
  }
  if (dom.surfacePortalReturnBtn) {
    dom.surfacePortalReturnBtn.hidden = !top;
    dom.surfacePortalReturnBtn.textContent = top ? `Return (${top.worldTitle || top.slug || "Back"})` : "Return";
  }
  if (appState.scene && typeof appState.scene === "object") {
    appState.scene.portalReturnStack = stack.slice();
  }
}

function parseStagePortalTarget(target) {
  if (target && typeof target === "object") {
    return {
      handle: String(target.handle || "").replace(/^@/, "").trim(),
      slug: String(target.slug || target.siteSlug || "").trim(),
      room: String(target.room || target.roomSlug || target.targetRoom || target.roomId || "").trim(),
    };
  }
  const raw = String(target || "").trim();
  const m = raw.match(/(?:\[\[world:)?@?([a-z0-9._-]+)\/([a-z0-9._-]+)(?:\/([^\]]+))?\]?\]?/i);
  if (!m) return { handle: "", slug: "", room: "" };
  return { handle: m[1] || "", slug: m[2] || "", room: (m[3] || "").trim() };
}

async function resolveActiveSiteHandleAndSlug() {
  if (appState.activeSiteMeta?.handle && appState.activeSiteMeta?.slug) {
    return { handle: appState.activeSiteMeta.handle, slug: appState.activeSiteMeta.slug };
  }
  const locSite = readPublishedSiteFromLocation();
  if (locSite?.handle && locSite?.slug) return locSite;
  const auth = appState.authController?.getState?.();
  if (auth?.user?.handle && auth?.publish?.slug) {
    return { handle: auth.user.handle, slug: auth.publish.slug };
  }
  return null;
}

async function loadVoiceoverPacksForSite(siteRef = null) {
  const target = siteRef || (await resolveActiveSiteHandleAndSlug());
  if (!target?.handle || !target?.slug) {
    appState.voiceoverPacks = [];
    appState.quickAudioController?.syncVoiceoverPacks?.([], "builtin:heart-v3");
    return [];
  }
  const res = await fetchEdgeJson(
    `./api/sites/public/${encodeURIComponent(target.handle)}/${encodeURIComponent(target.slug)}/voiceover-packs`,
  );
  const packs = res.ok && Array.isArray(res.json?.packs) ? res.json.packs : [];
  appState.voiceoverPacks = packs;
  const activeId = appState.activeVoiceoverPack?.id || "builtin:heart-v3";
  const matched = packs.find((p) => String(p.id) === String(activeId)) || null;
  if (!matched && activeId !== "builtin:heart-v3") {
    appState.activeVoiceoverPack = null;
  }
  appState.quickAudioController?.syncVoiceoverPacks?.(
    packs,
    matched ? matched.id : "builtin:heart-v3",
  );
  window.dispatchEvent(
    new CustomEvent("lsl:voiceover-packs", {
      detail: { packs, activePackId: matched ? matched.id : "builtin:heart-v3" },
    }),
  );
  return packs;
}

function setVoiceoverPack(packOrId) {
  if (!packOrId || packOrId === "builtin:heart-v3" || packOrId?.id === "builtin:heart-v3") {
    appState.activeVoiceoverPack = null;
    return null;
  }
  const pack =
    typeof packOrId === "string"
      ? appState.voiceoverPacks.find((p) => String(p.id) === packOrId) || null
      : packOrId;
  appState.activeVoiceoverPack = pack || null;
  return appState.activeVoiceoverPack;
}

async function enterStagePortal(target) {
  const parsed = parseStagePortalTarget(target);
  if (!parsed.handle || !parsed.slug) {
    return { ok: false, error: "Invalid stage portal target." };
  }
  const currentSnapshot = {
    handle: appState.activeSiteMeta?.handle || "",
    slug: appState.activeSiteMeta?.slug || "",
    siteId: appState.activeSiteMeta?.id || "",
    worldId: getActiveWorldIdFallback(),
    roomId: appState.scene?.room?.id || "",
    roomRoute: appState.scene?.room?.route || "/",
    worldTitle: appState.scene?.title || getActiveWorldIdFallback(),
    lslSource: appState.scene?.lslSource || appState.blueprint?.lslSource || "",
    stateSnapshot: appState.transport?.exportState ? await appState.transport.exportState().catch(() => null) : null,
    sourceKind: appState.activeSiteMeta?.slug ? "published" : "local",
  };

  const query = parsed.room ? `?room=${encodeURIComponent(parsed.room)}` : "";
  const resp = await fetchEdgeJson(
    `./api/sites/public/${encodeURIComponent(parsed.handle)}/${encodeURIComponent(parsed.slug)}/stage${query}`,
  );
  if (!resp.ok || !resp.json?.ok) {
    const reason =
      resp.status === 451
        ? `Stage unavailable (quarantined: ${resp.json?.quarantine_reason || "moderation hold"}).`
        : resp.json?.error || `Could not open @${parsed.handle}/${parsed.slug}.`;
    announceAlert(reason);
    appendTranscriptEntry(`[PORTAL @${parsed.handle}/${parsed.slug}]`, {
      ok: false,
      status: resp.status || 404,
      messages: [reason],
      diffs: [],
    });
    return { ok: false, status: resp.status, quarantined: resp.status === 451, error: reason };
  }

  const stageData = resp.json;
  appState.portalReturnStack = [...appState.portalReturnStack, currentSnapshot].slice(-PORTAL_STACK_MAX);
  savePortalReturnStackToSession();

  let loaded = null;
  if (typeof stageData.lsl_source === "string" && stageData.lsl_source.trim()) {
    loaded = await loadCustomWorld(stageData.lsl_source, stageData.slug || parsed.slug, {
      preserveMode: true,
    });
  }
  if ((!loaded || !loaded.ok) && stageData.state_json) {
    loaded = await importPublishedState({
      ...stageData.state_json,
      ...(stageData.lsl_source ? { lslSource: stageData.lsl_source } : {}),
    });
  }
  if (!loaded || !loaded.ok) {
    appState.portalReturnStack.pop();
    savePortalReturnStackToSession();
    updatePortalReturnButtons();
    const errMsg = loaded?.messages?.[0] || "Target stage LSL failed pure sandbox compilation.";
    announceAlert(errMsg);
    return { ok: false, error: errMsg };
  }

  appState.activeSiteMeta = {
    id: stageData.site_id || "",
    handle: stageData.handle || parsed.handle,
    slug: stageData.slug || parsed.slug,
    title: stageData.title || parsed.slug,
    version: Number(stageData.version || 1),
  };

  const targetRoom = parsed.room || stageData.requested_room || stageData.entry_room || "";
  if (targetRoom && targetRoom !== appState.scene?.room?.id) {
    await travelToRoom(targetRoom).catch(() => null);
  }
  if (Array.isArray(stageData.voiceover_packs)) {
    appState.voiceoverPacks = stageData.voiceover_packs;
    appState.quickAudioController?.syncVoiceoverPacks?.(
      stageData.voiceover_packs,
      appState.activeVoiceoverPack?.id || "builtin:heart-v3",
    );
  } else {
    void loadVoiceoverPacksForSite({ handle: parsed.handle, slug: parsed.slug });
  }
  updatePortalReturnButtons();
  const msg = `Entered stage @${parsed.handle}/${parsed.slug}${targetRoom ? ` (${targetRoom})` : ""}.`;
  appendTranscriptEntry(`[STAGE PORTAL]`, { ok: true, status: 200, messages: [msg], diffs: [] });
  announce(msg);
  return { ok: true, scene: appState.scene, message: msg };
}

async function returnFromStagePortal() {
  if (appState.portalReturnStack.length === 0) {
    return { ok: false, message: "No source world on portal return stack." };
  }
  const prev = appState.portalReturnStack.pop();
  savePortalReturnStackToSession();

  if (prev.sourceKind === "published" && prev.lslSource) {
    await loadCustomWorld(prev.lslSource, prev.slug || prev.worldId, { preserveMode: true });
  } else if (prev.stateSnapshot) {
    await importPublishedState(prev.stateSnapshot);
  } else if (prev.worldId) {
    await selectWorld(prev.worldId, { preserveMode: true });
  }

  if (prev.roomId && prev.roomId !== appState.scene?.room?.id) {
    await travelToRoom(prev.roomId).catch(() => null);
  }
  appState.activeSiteMeta =
    prev.handle && prev.slug
      ? { id: prev.siteId || "", handle: prev.handle, slug: prev.slug, title: prev.worldTitle || "" }
      : null;
  updatePortalReturnButtons();
  void loadVoiceoverPacksForSite();
  const msg = `Returned to ${prev.worldTitle || prev.worldId || "source world"}.`;
  appendTranscriptEntry("[PORTAL RETURN]", { ok: true, status: 200, messages: [msg], diffs: [] });
  announce(msg);
  return { ok: true, scene: appState.scene, message: msg };
}

async function computeUtf8Sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text ?? ""));
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.digest === "function") {
    try {
      const digest = await subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    } catch {
      return "";
    }
  }
  return "";
}

async function resolveXanaduTransclusion({ handle, slug, recordSlug, version = null, sha256 = "" }) {
  if (!handle || !slug || !recordSlug) {
    return { ok: false, status: 400, error: "Invalid transclusion reference." };
  }
  const qs = new URLSearchParams();
  if (version !== null && version !== undefined && String(version).trim() !== "") {
    qs.set("version", String(version).replace(/^v/i, ""));
  }
  const cleanPinSha = String(sha256 || "").trim().toLowerCase();
  if (cleanPinSha) qs.set("sha256", cleanPinSha);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const resp = await fetchEdgeJson(
    `./api/sites/public/${encodeURIComponent(handle)}/${encodeURIComponent(slug)}/transclude/${encodeURIComponent(recordSlug)}${suffix}`,
  );
  if (!resp.ok || !resp.json?.ok) {
    return {
      ok: false,
      status: resp.status,
      quarantined: resp.status === 451 || Boolean(resp.json?.quarantined),
      tombstone: resp.status === 404 || resp.status === 451,
      integrityMismatch: resp.status === 409,
      error:
        resp.status === 451
          ? `Transcluded record quarantined (${resp.json?.quarantine_reason || "moderation hold"}).`
          : resp.status === 409
            ? "Integrity checksum mismatch against pinned sha256."
            : resp.json?.error || "Transcluded record unavailable.",
      json: resp.json,
    };
  }
  if (cleanPinSha) {
    const contentText = String(resp.json.content_markdown ?? "");
    const computedSha = await computeUtf8Sha256Hex(contentText);
    const serverSha = String(resp.json.sha256 || "").trim().toLowerCase();
    if ((computedSha && computedSha !== cleanPinSha) || (serverSha && serverSha !== cleanPinSha)) {
      return {
        ok: false,
        status: 409,
        integrityMismatch: true,
        error: "Integrity checksum mismatch against pinned sha256.",
        json: resp.json,
      };
    }
  }
  return { ok: true, status: 200, data: resp.json };
}

function renderTransclusionIntoNode(el, result, ref, onReload) {
  const doc = el.ownerDocument || document;
  el.classList.remove("is-loading");
  const isFigureHost = String(el.tagName || "").toUpperCase() === "FIGURE";
  const baseSrc = `@${ref.handle}/${ref.slug}/p/${ref.recordSlug}`;

  if (!result?.ok) {
    el.classList.add("xanadu-tombstone");
    if (result?.integrityMismatch) {
      el.classList.add("xanadu-hash-mismatch");
    }
    const existingCaption = el.querySelector?.(":scope > figcaption.xanadu-attribution");
    const existingBody = el.querySelector?.(":scope > .xanadu-transclusion-body");
    const msgText = result?.integrityMismatch
      ? "[Transclusion blocked: SHA-256 checksum mismatch]"
      : `[Transclusion unavailable: ${baseSrc} quarantined or unpublished]`;
    if (isFigureHost && existingCaption && existingBody) {
      existingBody.textContent = msgText;
      return;
    }
    const bodyEl = doc.createElement("div");
    bodyEl.className = result?.integrityMismatch
      ? "xanadu-transclusion-body xanadu-mismatch"
      : "xanadu-transclusion-body";
    bodyEl.textContent = msgText;
    if (isFigureHost) {
      const cap = doc.createElement("figcaption");
      cap.className = "xanadu-attribution";
      const badge = doc.createElement("span");
      badge.className = "xanadu-origin-badge";
      badge.textContent = `${baseSrc}${ref.version ? `@v${String(ref.version).replace(/^v/i, "")}` : ""}`;
      cap.append(badge);
      el.replaceChildren(cap, bodyEl);
    } else {
      const box = doc.createElement("div");
      box.className = result?.integrityMismatch ? "xanadu-mismatch" : "xanadu-tombstone";
      box.append(bodyEl);
      el.replaceChildren(box);
    }
    return;
  }

  el.classList.remove("xanadu-tombstone", "xanadu-hash-mismatch", "is-tombstone");
  const d = result.data;
  const originText = `@${d.handle}/${d.slug}/p/${d.record_slug}@v${d.pinned_version}`;

  const caption = doc.createElement("figcaption");
  caption.className = "xanadu-attribution xanadu-provenance";

  const provBtn = doc.createElement("button");
  provBtn.type = "button";
  provBtn.className = "action-btn xanadu-origin-badge xanadu-provenance-btn";
  provBtn.dataset.action = "stage-portal";
  provBtn.dataset.xanaduOrigin = originText;
  provBtn.textContent = originText;
  provBtn.addEventListener("click", () => {
    void enterStagePortal({ handle: d.handle, slug: d.slug, room: "" });
  });
  caption.append(provBtn);

  if (d.sha256) {
    const shaPill = doc.createElement("span");
    shaPill.className = "route-pill";
    shaPill.textContent = `sha256:${String(d.sha256).slice(0, 10)}`;
    caption.append(shaPill);
  }

  if (Number(d.latest_version) > Number(d.pinned_version)) {
    const updBtn = doc.createElement("button");
    updBtn.type = "button";
    updBtn.className = "action-btn xanadu-update-btn";
    updBtn.dataset.xanaduUpdate = `v${d.latest_version}`;
    updBtn.textContent = `Update to v${d.latest_version}`;
    updBtn.addEventListener("click", async () => {
      updBtn.disabled = true;
      const nextRes = await resolveXanaduTransclusion({
        handle: d.handle,
        slug: d.slug,
        recordSlug: d.record_slug,
        version: d.latest_version,
      });
      renderTransclusionIntoNode(el, nextRes, ref, onReload);
      if (typeof onReload === "function") onReload(nextRes);
    });
    caption.append(updBtn);
  }

  const bodyEl = doc.createElement("div");
  bodyEl.className = "xanadu-transclusion-body";
  const bodyLines = String(d.content_markdown || "").split(/\n{2,}/);
  for (const paraText of bodyLines) {
    if (!paraText.trim()) continue;
    const p = doc.createElement("p");
    p.textContent = paraText.trim();
    bodyEl.append(p);
  }
  if (!bodyEl.firstChild) {
    const emptyP = doc.createElement("p");
    emptyP.textContent = d.title || ref.recordSlug;
    bodyEl.append(emptyP);
  }

  if (isFigureHost) {
    el.replaceChildren(caption, bodyEl);
  } else {
    const figure = doc.createElement("figure");
    figure.className = "xanadu-transclusion-card";
    figure.append(caption, bodyEl);
    el.replaceChildren(figure);
  }
}

function parseXanaduRefFromNode(node) {
  const rawSource =
    node.dataset.xanaduSource ||
    node.dataset.xanaduTarget ||
    node.textContent ||
    "";
  const parsedMatch = String(rawSource).match(
    /@?([a-z0-9._-]+)\/([a-z0-9._-]+)(?:\/p)?\/([a-z0-9._-]+)(?:@v?(\d+))?(?:[#?&]sha256[:=]([a-f0-9]+))?/i,
  );
  const rawVer = node.dataset.xanaduVersion || node.dataset.version || parsedMatch?.[4] || "";
  const rawSha = node.dataset.xanaduSha256 || node.dataset.sha256 || parsedMatch?.[5] || "";
  return {
    handle: node.dataset.handle || parsedMatch?.[1] || "",
    slug: node.dataset.slug || parsedMatch?.[2] || "",
    recordSlug: node.dataset.recordSlug || parsedMatch?.[3] || "",
    version: rawVer ? String(rawVer).replace(/^v/i, "") : null,
    sha256: String(rawSha || "").replace(/^#?sha256[:=]/i, "").trim(),
  };
}

async function hydrateXanaduTransclusions(rootEl, opts = {}) {
  if (!rootEl || typeof rootEl.querySelectorAll !== "function") return;
  const nodes = Array.from(rootEl.querySelectorAll(".xanadu-transclusion"));
  for (const node of nodes) {
    if (node.dataset.xanaduHydrated === "true") continue;
    node.dataset.xanaduHydrated = "true";
    const ref = parseXanaduRefFromNode(node);
    if (!ref.handle || !ref.slug || !ref.recordSlug) continue;
    node.classList.add("is-loading");
    const result = await resolveXanaduTransclusion(ref);
    renderTransclusionIntoNode(node, result, ref, opts.onUpdated);
  }
}

function resolveActiveSiteIdForApi(explicitId = "") {
  const auth = appState.authController?.getState?.();
  return (
    explicitId ||
    appState.activeSiteMeta?.id ||
    auth?.publish?.siteId ||
    auth?.sites?.[0]?.id ||
    ""
  );
}

async function forkCurrentWorld({ specSource = "" } = {}) {
  const siteId = resolveActiveSiteIdForApi();
  if (siteId) {
    const resp = await fetchEdgeJson(`./api/sites/${encodeURIComponent(siteId)}/fork`, {
      method: "POST",
      body: JSON.stringify({
        title: `${appState.scene?.title || "World"} (Fork)`,
        ...(specSource ? { lsl_source: specSource } : {}),
      }),
    });
    if (resp.ok && resp.json?.ok && resp.json.site) {
      const forkedSite = resp.json.site;
      const forkedLsl =
        resp.json.snapshot?.lslSource ||
        forkedSite.lslSource ||
        specSource ||
        appState.scene?.lslSource ||
        "";
      appState.activeSiteMeta = {
        id: forkedSite.id,
        handle: forkedSite.handle || appState.authController?.getState?.()?.user?.handle || "",
        slug: forkedSite.slug,
        title: forkedSite.title || appState.scene?.title || "Fork",
        version: Number(forkedSite.version || 1),
      };
      if (forkedLsl) {
        await loadCustomWorld(forkedLsl, forkedSite.slug, { preserveMode: true });
      }
      await appState.computerModal?.open?.(appState.scene, appState.blueprint, {
        tab: "spec",
        sitemap: appState.sitemap,
      });
      return {
        ok: true,
        site: forkedSite,
        scene: appState.scene,
        message: `Forked to @${appState.activeSiteMeta.handle || "you"}/${forkedSite.slug}.`,
      };
    }
    if (resp.status === 401) {
      return { ok: false, error: "Sign in with a passkey to create a cloud fork." };
    }
  }
  const source =
    specSource || appState.scene?.lslSource || appState.blueprint?.lslSource || "";
  if (!source) {
    return { ok: false, error: "No editable #lang lsl source available to fork." };
  }
  const forkSlug = `fork-${slugifyText(appState.scene?.title || getActiveWorldIdFallback()) || "world"}`;
  const localRes = await loadCustomWorld(source, forkSlug, { preserveMode: true });
  if (localRes?.ok) {
    await appState.computerModal?.open?.(appState.scene, appState.blueprint, {
      tab: "spec",
      sitemap: appState.sitemap,
    });
    return {
      ok: true,
      scene: appState.scene,
      message: `Opened local sandbox fork (${forkSlug}) in Card Spec.`,
    };
  }
  return { ok: false, error: localRes?.messages?.[0] || "Could not fork world." };
}

async function fetchPatchesForSite(siteIdOverride = "") {
  const siteId = resolveActiveSiteIdForApi(siteIdOverride);
  if (!siteId) return { ok: true, patches: [] };
  const resp = await fetchEdgeJson(`./api/sites/${encodeURIComponent(siteId)}/patches`);
  if (!resp.ok) return { ok: false, patches: [], error: resp.error || "Failed to load patches." };
  return { ok: true, patches: Array.isArray(resp.json?.patches) ? resp.json.patches : [] };
}

async function submitPatchForSite(payload = {}, siteIdOverride = "") {
  const siteId = resolveActiveSiteIdForApi(siteIdOverride);
  if (!siteId) return { ok: false, error: "Select or publish a target site first." };
  const resp = await fetchEdgeJson(`./api/sites/${encodeURIComponent(siteId)}/patches`, {
    method: "POST",
    body: JSON.stringify({
      patch_kind: payload.patch_kind || "lsl_diff",
      title: payload.title || "Community patch",
      summary: payload.summary || "",
      lsl_patch_source: payload.lsl_patch_source || "",
      payload: payload.payload || null,
      base_version: Number(payload.base_version || appState.activeSiteMeta?.version || 1),
      source_site_id: payload.source_site_id || appState.activeSiteMeta?.id || null,
    }),
  });
  return resp.ok
    ? { ok: true, patch: resp.json?.patch || null }
    : { ok: false, error: resp.error || "Patch submission failed." };
}

async function mergePatchForSite(patchOrId, siteIdOverride = "") {
  const siteId = resolveActiveSiteIdForApi(siteIdOverride);
  const patchId = typeof patchOrId === "string" ? patchOrId : patchOrId?.id;
  if (!siteId || !patchId) return { ok: false, error: "Missing site or patch id." };
  const resp = await fetchEdgeJson(
    `./api/sites/${encodeURIComponent(siteId)}/patches/${encodeURIComponent(patchId)}/merge`,
    { method: "POST", body: "{}" },
  );
  return resp.ok
    ? { ok: true, patch: resp.json?.patch || null, snapshot: resp.json?.snapshot || null }
    : { ok: false, error: resp.error || "Merge gate rejected patch.", checks: resp.json?.checks };
}

async function rollbackPatchForSite(patchOrId, siteIdOverride = "") {
  const siteId = resolveActiveSiteIdForApi(siteIdOverride);
  const patchId = typeof patchOrId === "string" ? patchOrId : patchOrId?.id;
  if (!siteId || !patchId) return { ok: false, error: "Missing site or patch id." };
  const resp = await fetchEdgeJson(
    `./api/sites/${encodeURIComponent(siteId)}/patches/${encodeURIComponent(patchId)}/rollback`,
    { method: "POST", body: "{}" },
  );
  return resp.ok
    ? { ok: true, patch: resp.json?.patch || null }
    : { ok: false, error: resp.error || "Rollback failed." };
}

async function exportPatchForSite(patchOrId, siteIdOverride = "") {
  const siteId = resolveActiveSiteIdForApi(siteIdOverride);
  const patchId = typeof patchOrId === "string" ? patchOrId : patchOrId?.id;
  if (!siteId || !patchId) return { ok: false, error: "Missing site or patch id." };
  const resp = await fetchEdgeJson(
    `./api/sites/${encodeURIComponent(siteId)}/patches/${encodeURIComponent(patchId)}/export`,
  );
  return resp.ok ? { ok: true, ...resp.json } : { ok: false, error: resp.error || "Export failed." };
}

async function previewPatchInSandbox(patch) {
  const src = String(patch?.lslPatchSource || patch?.lsl_patch_source || "").trim();
  if (!src) return { ok: true, message: "Record patch validated for sandbox preview." };
  const compiled = await compileLsl(src);
  if (compiled?.ok) return { ok: true, diagnostics: [] };
  return {
    ok: false,
    error: compiled?.errors?.[0]?.message || "Patch LSL source failed sandbox compilation.",
    diagnostics: compiled?.errors || [],
  };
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

  const worldId = getActiveWorldIdFallback();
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
  if (dom.stageOpenBrowseBtn) {
    dom.stageOpenBrowseBtn.textContent = "Open in Web";
  }
  const activeSurface =
    readStandaloneConfig()?.surface || document.documentElement?.dataset?.surface || "";
  if (activeSurface === "game" || activeSurface === "web") {
    document.title = `${room.name || "Room"} — ${scene.title || "App"}`;
  } else {
    document.title = `${room.name || "Room"} — ${scene.title || "Leisure Suit Laravel"} | Leisure Suit Laravel`;
  }

  if (appState.previousRoomId && room.id && room.id !== appState.previousRoomId) {
    appState.selectedTargetName = "";
  }

  updateHeaderTheme(worldId, scene);
  renderSurfaceChrome(scene, appState.sitemap);
  updatePortalReturnButtons();
  renderStatusStrip(scene, response);
  renderVerbButtons(scene, appState.blueprint);
  renderHotspots(scene);
  renderRoomObjects(scene);
  renderInventory(scene);
  renderExits(appState.vocabulary, scene);
  updateSentenceBar();
  renderAdventureUnlockBanner(response);
  updateParserAutocomplete(scene, appState.vocabulary, dom.parserInput?.value || "");

  const preservePos = !appState.forceSpawnReset && room.id === appState.previousRoomId;
  appState.previousRoomId = room.id || null;
  appState.forceSpawnReset = false;

  const authStateForSplash = appState.authController?.getState?.();
  appState.splashController?.syncAuthState?.({
    authenticated: Boolean(scene?.flags?.authenticated),
    edgeSessionUser: authStateForSplash?.authenticated ? (authStateForSplash.user || { authenticated: true }) : null,
  });

  if (appState.stage && typeof appState.stage.setScene === "function") {
    let stageScene = scene;
    const rawBd = typeof room.backdrop === "string" ? room.backdrop.trim() : "";
    if (/^asset:/i.test(rawBd) && typeof window !== "undefined" && window.location?.href) {
      try {
        const absUrl = new URL(nextSrc, window.location.href).href;
        if (absUrl.startsWith("https://")) {
          stageScene = { ...scene, room: { ...room, backdrop: absUrl } };
        }
      } catch {
        // Keep original scene if URL resolution fails
      }
    }
    appState.stage.setScene(stageScene, { preservePosition: preservePos }).catch(() => null);
    void syncStagePosterOverrides(stageScene);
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
  renderSurfaceChrome(appState.scene, appState.sitemap);
  if (appState.computerModal?.getState?.().open) {
    appState.computerModal.setScene(appState.scene, appState.blueprint, appState.sitemap);
  }
  appState.modesController?.renderActiveMode?.();
}

async function refreshBlueprint() {
  if (!appState.transport) {
    return null;
  }
  try {
    const bp = await appState.transport.getBlueprint(appState.transport.getWorldId());
    if (bp && Array.isArray(bp.rules)) {
      const kindNames = new Set(
        (Array.isArray(bp.kinds) ? bp.kinds : [])
          .map((k) => String(k?.kind || k?.name || "").trim().toLowerCase())
          .filter(Boolean),
      );
      for (const r of bp.rules) {
        if (
          r &&
          Array.isArray(r.targetSpec) &&
          r.targetSpec.length === 2 &&
          r.targetSpec[0] === "id" &&
          typeof r.targetSpec[1] === "string" &&
          !kindNames.has(r.targetSpec[1].toLowerCase())
        ) {
          r.targetSpec = r.targetSpec[1];
        }
      }
    }
    appState.blueprint = bp;
  } catch {
    appState.blueprint = null;
  }
  return appState.blueprint;
}

function isMapCommandText(cmdText, scene = appState.scene) {
  const clean = String(cmdText || "").trim().toLowerCase();
  if (clean === "map" || clean === "sitemap") {
    return true;
  }
  const m = clean.match(/^(?:use|examine|open|read)\s+(?:the\s+)?(.+)$/);
  if (!m) {
    return false;
  }
  const target = m[1].trim();
  const targetHyphen = target.replace(/\s+/g, "-");
  const allThings = Array.isArray(scene?.allThings) ? scene.allThings : [];
  return allThings.some((t) => {
    if (t?.isMap !== true) {
      return false;
    }
    const idNorm = String(t.id || "").toLowerCase();
    const nameNorm = String(t.name || "").toLowerCase();
    return target === idNorm || targetHyphen === idNorm || target === nameNorm;
  });
}

async function openMapModal() {
  if (!appState.mapController) {
    return;
  }
  if (!appState.sitemap && appState.transport) {
    appState.sitemap = await appState.transport.getSitemap().catch(() => null);
  }
  const worldId = getActiveWorldIdFallback();
  const theme = getMapThemeForWorld(worldId, appState.scene);
  appState.mapController.openModal(appState.sitemap, theme);
}

async function handleResponseSideEffects(res, opts = {}) {
  const diffs = Array.isArray(res?.diffs) ? res.diffs : [];
  const openScreenDiff = diffs.find((d) => d?.type === "open-screen");
  if (openScreenDiff) {
    if (readStandaloneConfig()?.surface === "game") {
      const tab = String(openScreenDiff.tab || "form").trim().toLowerCase();
      const mode = String(openScreenDiff.mode || "").trim().toLowerCase();
      if (tab === "media") {
        appState.mediaCapture?.openVoiceoverRecorder?.({
          scene: res?.scene || appState.scene,
        });
      } else if (
        ["form", "datasheet", "modern", "template", "spec", "vintage", "shell"].includes(tab)
      ) {
        await appState.computerModal?.open?.(res?.scene || appState.scene, appState.blueprint, {
          tab,
          mode: mode || "browse",
          kind: openScreenDiff.kind || "",
          sitemap: appState.sitemap,
        });
      }
    } else {
      const tab = String(openScreenDiff.tab || "form").trim().toLowerCase();
      const mode = String(openScreenDiff.mode || "").trim().toLowerCase();
      if (tab === "vault") {
        void appState.vaultController?.openDialog?.({ provider: mode });
      } else if (tab === "publish" || tab === "self-host") {
        await appState.modesController?.setMode?.("wizard", { instant: true });
        appState.authController?.refreshWizardPublish?.();
        const targetSelect = document.getElementById("wizard-deploy-target");
        if (
          targetSelect &&
          ["cloudflare-pages", "github-pages", "neocities"].includes(mode)
        ) {
          targetSelect.value = mode;
          targetSelect.dispatchEvent(new Event("change", { bubbles: true }));
        }
        const focusTarget =
          document.getElementById("wizard-deploy-target") ||
          document.getElementById("wizard-publish-btn") ||
          document.getElementById("wizard-publish-signin-btn");
        const scrollTarget =
          document.getElementById("wizard-publish-slot") || focusTarget;
        scrollTarget?.scrollIntoView?.({ block: "nearest" });
        focusTarget?.focus?.();
      } else if (tab === "admin") {
        const authState = appState.authController?.getState?.();
        if (authState?.authenticated && authState?.user?.role === "super_admin") {
          void appState.authController?.openAdminDialog?.();
        } else {
          appState.authController?.openDialog?.();
        }
      } else if (tab === "media") {
        appState.mediaCapture?.openVoiceoverRecorder?.({
          scene: res?.scene || appState.scene,
        });
      } else {
        await appState.computerModal?.open?.(res?.scene || appState.scene, appState.blueprint, {
          tab,
          mode: mode || "browse",
          kind: openScreenDiff.kind || "",
          sitemap: appState.sitemap,
        });
      }
    }
  }
  const stagePortalDiff = diffs.find(
    (d) => d?.type === "stage-portal" && d?.handle && (d?.siteSlug || d?.slug),
  );
  if (stagePortalDiff) {
    await enterStagePortal({
      handle: stagePortalDiff.handle,
      slug: stagePortalDiff.siteSlug || stagePortalDiff.slug,
      room: stagePortalDiff.targetRoom || stagePortalDiff.room || "",
    });
  }
  const teleportDiff = diffs.find((d) => d?.type === "teleport" && d?.worldId);
  if (teleportDiff) {
    await teleportToWorldRoute(teleportDiff.worldId, teleportDiff.roomRoute || "/", {
      preserveMode: opts.preserveMode !== false,
    });
  }
  const msgs = Array.isArray(res?.messages) ? res.messages : [];
  if (res?.ok && msgs.some((m) => String(m).includes("/api/sites/public"))) {
    const publicResp = await fetchEdgeJson("./api/sites/public");
    if (publicResp.ok && Array.isArray(publicResp.json?.sites)) {
      const publicSites = publicResp.json.sites;
      const summaryLines = publicSites.length
        ? publicSites
            .slice(0, 10)
            .map((s) => `@${s.handle || "user"}/${s.slug} — ${s.title || s.slug}`)
        : ["No public community worlds published yet."];
      appendTranscriptEntry("[COMMUNITY SITES]", {
        ok: true,
        status: 200,
        messages: summaryLines,
        diffs: [],
      });
      announce(summaryLines[0]);
    }
  }
}

function isSafeRelativePosterUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s || s.includes("..")) return false;
  return s.startsWith("./assets/") || isSafeHttpUrl(s);
}

const posterGalleryState = {
  thing: null,
  worldId: "default",
  originalSlides: [],
  slides: [],
  overrideMap: new Map(),
  baseDisclaimer: "",
  index: 0,
  title: "Poster",
  customizeOpen: false,
  lastPosterThingId: "",
  generation: 0,
};

function setPosterCustomizeOpen(open) {
  posterGalleryState.customizeOpen = Boolean(open);
  if (dom.posterCustomizePanel) {
    dom.posterCustomizePanel.hidden = !posterGalleryState.customizeOpen;
  }
  if (dom.posterCustomizeBtn) {
    dom.posterCustomizeBtn.setAttribute("aria-expanded", String(posterGalleryState.customizeOpen));
  }
}

function setPosterCustomizeStatus(text, isError = false) {
  if (!dom.posterCustomizeStatus) return;
  dom.posterCustomizeStatus.textContent = String(text || "");
  dom.posterCustomizeStatus.className = isError ? "dialog-error" : "hint-text";
}

function renderPosterSlide() {
  const slides = posterGalleryState.slides;
  if (!slides.length) return;
  const idx = ((posterGalleryState.index % slides.length) + slides.length) % slides.length;
  posterGalleryState.index = idx;
  const currentUrl = slides[idx];
  const override = posterGalleryState.overrideMap.get(idx) || null;
  if (dom.posterDialogImage) {
    dom.posterDialogImage.src = currentUrl;
    dom.posterDialogImage.alt = `${posterGalleryState.title} (${idx + 1} of ${slides.length})`;
    dom.posterDialogImage.hidden = false;
    dom.posterDialogImage.classList.remove("is-zoomed");
  }
  if (dom.posterZoomBtn) {
    dom.posterZoomBtn.setAttribute("aria-pressed", "false");
    dom.posterZoomBtn.textContent = "Zoom 100%";
  }
  if (dom.posterResetBtn) {
    dom.posterResetBtn.hidden = !override;
  }
  if (dom.posterDialogDisclaimer) {
    const disc = override
      ? override.source === "ai-gemini"
        ? "Custom AI-generated poster (BYOK Gemini)."
        : "Custom uploaded photo (stored locally in IndexedDB)."
      : posterGalleryState.baseDisclaimer;
    dom.posterDialogDisclaimer.textContent = disc;
    dom.posterDialogDisclaimer.hidden = !disc;
  }
  const hasMultiple = slides.length > 1;
  if (dom.posterPrevBtn) dom.posterPrevBtn.hidden = !hasMultiple;
  if (dom.posterNextBtn) dom.posterNextBtn.hidden = !hasMultiple;
  if (dom.posterSlideCounter) {
    dom.posterSlideCounter.hidden = !hasMultiple;
    dom.posterSlideCounter.textContent = `${idx + 1} / ${slides.length}`;
  }
}

function applyPosterOverridesToSlides() {
  posterGalleryState.slides = posterGalleryState.originalSlides.map((orig, idx) => {
    const ov = posterGalleryState.overrideMap.get(idx);
    return ov && isSafePosterDisplayUrl(ov.url) ? ov.url : orig;
  });
}

let stagePosterSyncGen = 0;

async function syncStagePosterOverrides(sceneObj = appState.scene) {
  if (!appState.stage || typeof appState.stage.setPosterOverrides !== "function") {
    return;
  }
  const gen = (stagePosterSyncGen += 1);
  const worldId = getActiveWorldIdFallback();
  const things = Array.isArray(sceneObj?.things) ? sceneObj.things : [];
  const posterThings = things.filter(
    (t) => t?.id && isSafePosterDisplayUrl(t?.properties?.poster || t?.props?.poster || ""),
  );
  const overrideMap = new Map();
  await Promise.all(
    posterThings.map(async (thing) => {
      try {
        const ovMap = await listCustomPostersForThing(worldId, thing.id);
        const slide0 = ovMap?.get?.(0);
        if (slide0 && isSafePosterDisplayUrl(slide0.url)) {
          overrideMap.set(String(thing.id).toLowerCase(), slide0.url);
        }
      } catch {
        // Ignore IndexedDB lookup failure on static/restricted origins
      }
    }),
  );
  if (gen !== stagePosterSyncGen) {
    return;
  }
  appState.stage.setPosterOverrides(overrideMap);
}

function openPosterModal(thing, opts = {}) {
  if (!dom.posterDialog || !thing) return;
  const stageCloseUpUrl = appState.stage?.getPosterCloseUpUrl?.(thing.id) || "";
  const primaryUrl = isSafePosterDisplayUrl(stageCloseUpUrl)
    ? stageCloseUpUrl
    : String(thing.properties?.poster || thing.props?.poster || "").trim();
  const galleryRaw = String(
    thing.properties?.["poster-gallery"] ||
      thing.properties?.posterGallery ||
      thing.props?.["poster-gallery"] ||
      thing.props?.posterGallery ||
      "",
  );
  const candidates = [primaryUrl, ...galleryRaw.split(",")]
    .map((u) => u.trim())
    .filter((u) => u && isSafePosterDisplayUrl(u));
  const uniqueSlides = Array.from(new Set(candidates));
  if (uniqueSlides.length === 0) return;

  const gen = (posterGalleryState.generation += 1);
  const worldId = getActiveWorldIdFallback();
  const disc = String(thing.properties?.disclaimer || "").trim();
  const looksAi = /ai-generated/i.test(String(thing.description || ""));
  const baseDisc =
    disc ||
    (looksAi
      ? "AI-generated tribute art (not an original print). Shown for creative reference with archival attribution."
      : "");

  posterGalleryState.thing = thing;
  posterGalleryState.worldId = worldId;
  posterGalleryState.lastPosterThingId = thing.id || "";
  posterGalleryState.originalSlides = uniqueSlides;
  posterGalleryState.overrideMap = new Map();
  posterGalleryState.slides = [...uniqueSlides];
  posterGalleryState.baseDisclaimer = baseDisc;
  posterGalleryState.index = 0;
  posterGalleryState.title = String(thing.name || "Poster");

  if (dom.posterDialogTitle) {
    dom.posterDialogTitle.textContent = posterGalleryState.title;
  }
  if (dom.posterDialogCaption) {
    dom.posterDialogCaption.textContent = String(thing.description || "");
  }
  if (dom.posterAiPrompt) {
    const initialPrompt =
      typeof opts.initialPrompt === "string" && opts.initialPrompt.trim()
        ? opts.initialPrompt.trim()
        : String(thing.visualPrompt || thing.description || "").trim();
    dom.posterAiPrompt.value = initialPrompt;
  }
  setPosterCustomizeStatus("");
  setPosterCustomizeOpen(Boolean(opts.customize));
  renderPosterSlide();

  if (typeof dom.posterDialog.showModal === "function" && !dom.posterDialog.open) {
    dom.posterDialog.showModal();
  } else {
    dom.posterDialog.open = true;
  }

  if (thing.id) {
    void listCustomPostersForThing(worldId, thing.id)
      .then((ovMap) => {
        if (gen !== posterGalleryState.generation || !ovMap || ovMap.size === 0) {
          return;
        }
        posterGalleryState.overrideMap = ovMap;
        applyPosterOverridesToSlides();
        renderPosterSlide();
      })
      .catch(() => {});
  }
}

function findPosterThingInScene(needle = "", sceneObj = appState.scene) {
  const pool = [
    ...(Array.isArray(sceneObj?.things) ? sceneObj.things : []),
    ...(Array.isArray(sceneObj?.inventory) ? sceneObj.inventory : []),
  ];
  const posterThings = pool.filter((t) =>
    isSafePosterDisplayUrl(t?.properties?.poster || t?.props?.poster || ""),
  );
  if (posterThings.length === 0) return null;
  const cleanNeedle = String(needle || "").trim().toLowerCase();
  if (cleanNeedle) {
    const byNeedle = posterThings.find((t) => {
      const name = String(t.name || "").trim().toLowerCase();
      const id = String(t.id || "").trim().toLowerCase();
      return name === cleanNeedle || id === cleanNeedle || name.includes(cleanNeedle);
    });
    if (byNeedle) return byNeedle;
  }
  if (posterGalleryState.lastPosterThingId) {
    const byLast = posterThings.find((t) => t.id === posterGalleryState.lastPosterThingId);
    if (byLast) return byLast;
  }
  return posterThings[0];
}

function maybeOpenPosterFromCommand(trimmedCmd, res) {
  if (!res?.ok) return;
  const m = String(trimmedCmd || "")
    .trim()
    .match(/^(?:examine|inspect|look(?:\s+at)?|read|view|x)\s+(.+)$/i);
  if (!m) return;
  const needle = m[1].trim().toLowerCase().replace(/[.!?]+$/, "");
  if (!needle) return;
  const targetId = String(res?.resolvedTargetId || "").trim().toLowerCase();
  const pool = [
    ...(Array.isArray(res?.scene?.things) ? res.scene.things : []),
    ...(Array.isArray(appState.scene?.things) ? appState.scene.things : []),
    ...(Array.isArray(res?.scene?.inventory) ? res.scene.inventory : []),
  ];
  const matched = pool.find((t) => {
    const hasPoster = isSafePosterDisplayUrl(t?.properties?.poster || t?.props?.poster);
    if (!hasPoster) return false;
    const name = String(t.name || "").trim().toLowerCase();
    const id = String(t.id || "").trim().toLowerCase();
    return (targetId && id === targetId) || name === needle || id === needle || name.includes(needle);
  });
  if (matched) {
    openPosterModal(matched);
  }
}

async function executeCommandString(cmdText) {
  const trimmed = String(cmdText || "").trim();
  if (!trimmed || !appState.transport) {
    return null;
  }
  const prevRoomId = appState.scene?.room?.id || "";
  if (trimmed.toLowerCase() === "return" && appState.portalReturnStack.length > 0) {
    const portalRes = await returnFromStagePortal();
    return {
      ok: Boolean(portalRes?.ok),
      handledLocally: true,
      messages: [portalRes?.message || "Returned to source world."],
      scene: appState.scene,
    };
  }
  const posterIntent = parsePosterCustomizeCommand(trimmed);
  if (posterIntent.matched) {
    const targetThing = findPosterThingInScene(posterIntent.targetNeedle, appState.scene);
    if (targetThing) {
      openPosterModal(targetThing, {
        customize: true,
        initialPrompt: posterIntent.prompt,
      });
      const handledRes = {
        ok: true,
        handledLocally: true,
        messages: [
          `Opening poster customizer for ${targetThing.name}. Upload a photo, capture via camera, or regenerate with your Gemini API key.`,
        ],
      };
      appendTranscriptEntry(`> ${trimmed}`, handledRes);
      announce(handledRes.messages[0]);
      return handledRes;
    }
    const missingRes = {
      ok: false,
      handledLocally: true,
      messages: [
        "No customizable poster found in this room. Examine a room with a poster or switch to Build Mode.",
      ],
    };
    appendTranscriptEntry(`> ${trimmed}`, missingRes);
    announce(missingRes.messages[0]);
    return missingRes;
  }
  const voteIntent = looksLikeVoteCommand(trimmed)
    ? (await loadVoteBoardModule()).parseVoteCommand(trimmed)
    : { matched: false, action: "", title: "" };
  if (voteIntent.matched) {
    await appState.voteBoard?.openDialog?.({
      title: voteIntent.action === "suggest" ? voteIntent.title : "",
    });
    const handledRes = {
      ok: true,
      handledLocally: true,
      messages: [
        voteIntent.action === "suggest"
          ? `Opened Vote Board with suggestion: "${voteIntent.title}". Review or click Submit & Upvote.`
          : "Opened Community Vote & Suggestions board.",
      ],
    };
    appendTranscriptEntry(`> ${trimmed}`, handledRes);
    announce(handledRes.messages[0]);
    return handledRes;
  }
  appState.aiIntentController?.showFeedback?.("");
  let res = await appState.transport.runCommand(trimmed);
  let transcriptPrompt = `> ${trimmed}`;

  const isParseFailure =
    res &&
    res.ok === false &&
    (!res.status || res.status === 400 || res.status === 422) &&
    !res.unlockHint;

  if (
    isParseFailure &&
    appState.aiIntentController &&
    appState.aiIntentController.getMode() !== "off"
  ) {
    const translated = await appState.aiIntentController.translate(
      trimmed,
      appState.vocabulary,
    );
    if (translated?.ok && translated.intent) {
      if (translated.needsConfirmation) {
        appState.aiIntentController.showFeedback(
          `Confirm translated action (${translated.source}):`,
          { confirmIntent: translated.intent, rawText: trimmed },
        );
        announce(`Confirm ${translated.canonical}`);
        return res;
      }
      const { verb, direct, indirect, name } = translated.intent;
      const payload = name ? { name } : {};
      res = await appState.transport.runAction(verb, direct, indirect, payload);
      transcriptPrompt = `> ${trimmed}  [-> ${translated.canonical}]`;
      appState.aiIntentController.showFeedback(
        `Interpreted "${trimmed}" -> ${translated.canonical} (${translated.source})`,
      );
    }
  }

  renderScene(res);
  appendTranscriptEntry(transcriptPrompt, res);
  await refreshSitemapAndViews();
  await handleResponseSideEffects(res, { preserveMode: true });
  maybeOpenPosterFromCommand(trimmed, res);
  const nextRoomId = res?.scene?.room?.id || appState.scene?.room?.id || "";
  if (nextRoomId && nextRoomId !== prevRoomId) {
    evaluateRoomSplashIfEntered(prevRoomId, nextRoomId);
  }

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
  const prevRoomId = appState.scene?.room?.id || "";
  const res = await appState.transport.runAction(verb, direct, indirect, payload);
  renderScene(res);
  const displayLabel =
    label || `[${String(verb).toUpperCase()}]${direct ? ` ${direct}` : ""}`;
  appendTranscriptEntry(displayLabel, res);
  await refreshSitemapAndViews();
  await handleResponseSideEffects(res, { preserveMode: true });
  const nextRoomId = res?.scene?.room?.id || appState.scene?.room?.id || "";
  if (nextRoomId && nextRoomId !== prevRoomId) {
    evaluateRoomSplashIfEntered(prevRoomId, nextRoomId);
  }
  return res;
}

async function travelToRoom(roomId) {
  if (!appState.transport) {
    return null;
  }
  const prevRoomId = appState.scene?.room?.id || "";
  const res = await appState.transport.travelTo(roomId);
  renderScene(res);
  appendTranscriptEntry(`[TRAVEL] ${roomId}`, res);
  await refreshSitemapAndViews();
  const nextRoomId = res?.scene?.room?.id || appState.scene?.room?.id || "";
  if (nextRoomId && nextRoomId !== prevRoomId) {
    evaluateRoomSplashIfEntered(prevRoomId, nextRoomId);
  }
  return res;
}

async function selectWorld(worldId, opts = {}) {
  if (!appState.transport) {
    return null;
  }
  const prevMode = appState.modesController?.getMode?.() || "adventure";
  const res = await appState.transport.selectWorld(worldId);
  const activeWorld = appState.transport.getWorldId();
  appState.activeSiteMeta = null;
  void loadVoiceoverPacksForSite();
  populateWorldPicker(appState.worlds, appState.transport, res?.scene || null);
  if (!res?.ok) {
    appendTranscriptEntry(`[SWITCH WORLD ${worldId}]`, res);
    return res;
  }
  appState.selectedTargetName = "";
  appState.forceSpawnReset = true;
  movePlayerToward(50, 82);
  dom.transcript.replaceChildren();
  await refreshBlueprint();
  appState.modesController?.resetSearchState?.(res.scene, appState.blueprint);
  renderScene(res);
  appendTranscriptEntry(`[WORLD ${activeWorld}]`, res);
  appState.authController?.onWorldChange?.(activeWorld);
  const defaultMode = res?.scene?.defaultMode || appState.blueprint?.defaultMode || "adventure";
  const targetMode = opts.preserveMode ? prevMode : defaultMode;
  await appState.modesController?.setMode?.(targetMode, { silent: true, instant: true });
  await refreshSitemapAndViews();
  appState.splashController?.close?.("world-switch");
  if (!opts.suppressSplash) {
    evaluateWorldSplash({ prefer: "auto" });
  }
  announce(`Switched to ${res.scene?.title || activeWorld}.`);
  return res;
}

async function teleportToWorldRoute(worldId, roomRoute = "/", opts = {}) {
  const targetWorld = String(worldId || "").trim().toLowerCase();
  if (!targetWorld || !appState.transport) {
    return null;
  }
  const currentWorld = String(appState.transport.getWorldId?.() || "").toLowerCase();
  let res = null;
  if (currentWorld !== targetWorld) {
    res = await selectWorld(targetWorld, {
      preserveMode: opts.preserveMode !== false,
    });
    if (!res?.ok) {
      return res;
    }
  }
  const cleanRoute = String(roomRoute || "/").trim() || "/";
  if (cleanRoute !== "/") {
    const rooms = Array.isArray(appState.sitemap?.rooms) ? appState.sitemap.rooms : [];
    const stripped = cleanRoute.replace(/^\/+/, "").toLowerCase();
    const matchedRoom = rooms.find(
      (r) =>
        String(r?.route || "").toLowerCase() === cleanRoute.toLowerCase() ||
        String(r?.id || "").toLowerCase() === stripped,
    );
    if (matchedRoom && matchedRoom.id !== appState.scene?.room?.id) {
      if (typeof appState.transport.teleportArrive === "function") {
        res = await appState.transport.teleportArrive(matchedRoom.id);
        renderScene(res);
        appendTranscriptEntry(`[PORTAL] ${matchedRoom.id}`, res);
        await refreshSitemapAndViews();
      } else {
        res = await travelToRoom(matchedRoom.id);
      }
    }
  }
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

async function loadCustomWorld(sourceText, worldId = "custom", opts = {}) {
  if (!appState.transport || typeof appState.transport.loadCustomWorld !== "function") {
    return {
      ok: false,
      status: 501,
      messages: ["Live custom world execution is only available in Local ES6 mode."],
      errors: [{ line: 1, column: 1, message: "Not supported in this transport mode." }],
      diffs: [],
    };
  }
  const prevRoomRoute = opts.preserveRoom ? appState.scene?.room?.route || null : null;
  const prevRoomId = opts.preserveRoom ? appState.scene?.room?.id || null : null;
  let res = await appState.transport.loadCustomWorld(sourceText, worldId);
  if (!res?.ok) {
    return res;
  }
  const activeWorld = appState.transport.getWorldId();
  appState.selectedTargetName = "";
  appState.forceSpawnReset = true;
  movePlayerToward(50, 82);
  await refreshBlueprint();
  if (opts.preserveRoom && (prevRoomRoute || prevRoomId)) {
    const nextSitemap = await appState.transport.getSitemap().catch(() => null);
    const rooms = Array.isArray(nextSitemap?.rooms) ? nextSitemap.rooms : [];
    const matchedRoom = rooms.find(
      (r) =>
        (prevRoomRoute && r.route === prevRoomRoute) ||
        (prevRoomId && r.id === prevRoomId),
    );
    if (matchedRoom && matchedRoom.id !== res.scene?.room?.id) {
      const travelRes = await appState.transport.travelTo(matchedRoom.id).catch(() => null);
      if (travelRes?.ok && travelRes?.scene) {
        res = { ...res, scene: travelRes.scene, vocabulary: travelRes.vocabulary || res.vocabulary };
      }
    }
  }
  appState.modesController?.resetSearchState?.(res.scene, appState.blueprint);
  populateWorldPicker(appState.worlds, appState.transport, res.scene);
  renderScene(res);
  appendTranscriptEntry(`[COMPILE ${activeWorld}]`, res);
  appState.authController?.onWorldChange?.(activeWorld);
  const defaultMode = res?.scene?.defaultMode || appState.blueprint?.defaultMode || null;
  if (!opts.preserveMode && defaultMode) {
    await appState.modesController?.setMode?.(defaultMode, { silent: true, instant: true });
  }
  await refreshSitemapAndViews();
  appState.splashController?.close?.("custom-compile");
  if (!opts.suppressSplash) {
    evaluateWorldSplash({ prefer: "auto" });
  }
  announce(`Compiled custom world ${res.scene?.title || activeWorld}.`);
  return res;
}

function isMobileViewport() {
  if (typeof document !== "undefined" && document.body?.dataset?.stageFullscreen === "true") {
    return true;
  }
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    (window.matchMedia("(max-width: 767px)").matches ||
      window.matchMedia("(orientation: landscape) and (max-height: 500px)").matches)
  );
}

function setStageFullscreenActive(active) {
  if (typeof document === "undefined" || !document.body) return;
  if (active) {
    document.body.dataset.stageFullscreen = "true";
  } else {
    delete document.body.dataset.stageFullscreen;
  }
  if (dom.stageFullscreenBtn) {
    dom.stageFullscreenBtn.setAttribute("aria-pressed", String(Boolean(active)));
  }
}

async function toggleStageFullscreen() {
  const next = document.body?.dataset?.stageFullscreen !== "true";
  setStageFullscreenActive(next);
  try {
    if (next && !document.fullscreenElement && typeof document.documentElement?.requestFullscreen === "function") {
      await document.documentElement.requestFullscreen();
    } else if (!next && document.fullscreenElement && typeof document.exitFullscreen === "function") {
      await document.exitFullscreen();
    }
  } catch {
    // Graceful CSS cinema fallback when Fullscreen API is unavailable or blocked
  }
}

function openHotspotActionSheet(thing, opts = {}) {
  if (!dom.hotspotActionDialog || !dom.hotspotActionBody || !dom.hotspotActionTitle) {
    return false;
  }
  const actions = buildMobileThingActions(thing, appState.scene, appState.blueprint, opts);
  if (actions.length === 0) {
    return false;
  }
  dom.hotspotActionTitle.textContent = thing.name || thing.id;

  const nodes = [];
  if (thing.description) {
    const descP = document.createElement("p");
    descP.className = "dialog-copy";
    descP.textContent = thing.description;
    nodes.push(descP);
  }

  const btnRow = document.createElement("div");
  btnRow.className = "hotspot-action-list";
  for (const act of actions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = act.primary ? "action-btn primary-btn" : "action-btn";
    btn.dataset.actionId = act.id;
    btn.textContent = act.label;
    btn.addEventListener("click", () => {
      if (dom.hotspotActionDialog.open && typeof dom.hotspotActionDialog.close === "function") {
        dom.hotspotActionDialog.close(act.id);
      }
      appState.activeVerb = act.id;
      for (const sibling of dom.verbGrid.querySelectorAll(".verb-btn")) {
        sibling.setAttribute("aria-pressed", String(sibling.dataset.verb === act.id));
      }
      updateSentenceBar();
      void handleThingClick(thing, { ...opts, fromActionSheet: true });
    });
    btnRow.append(btn);
  }
  nodes.push(btnRow);
  dom.hotspotActionBody.replaceChildren(...nodes);

  if (typeof dom.hotspotActionDialog.showModal === "function" && !dom.hotspotActionDialog.open) {
    dom.hotspotActionDialog.showModal();
  } else {
    dom.hotspotActionDialog.open = true;
  }
  return true;
}

async function handleThingClick(thing, opts = {}) {
  appState.selectedTargetName = thing.name;
  updateSentenceBar();

  if (isMobileViewport() && !opts.fromActionSheet) {
    if (openHotspotActionSheet(thing, opts)) {
      return null;
    }
  }

  const verb = appState.activeVerb;

  if (opts.fromInventory && thing?.isMap === true && (verb === "use" || verb === "examine")) {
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

  if (verb === "order") {
    const orderKind = findOrderCreateKind();
    const targetKind = orderKind?.kind || thing.kind || "thing";
    const chosenName =
      thing.kind === targetKind
        ? thing.name
        : dom.orderDrinkName.value.trim() || orderKind?.label || "House Special";
    dom.orderDrinkName.value = chosenName;
    const price = typeof thing.properties?.price === "number" ? thing.properties.price : 10;
    return executeStructuredAction(
      "order",
      targetKind,
      null,
      { name: chosenName, price },
      `ORDER ${orderKind?.label || targetKind} "${chosenName}"`,
    );
  }

  if (verb === "read" || verb === "edit") {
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

  if (verb === "go") {
    const res = await executeStructuredAction("examine", thing.id, null, {}, `EXAMINE ${thing.name}`);
    if (res?.ok && (thing.properties?.poster || thing.props?.poster)) {
      openPosterModal(thing);
    }
    return res;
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
  if (
    (verb === "examine" || verb === "look" || verb === "read") &&
    res?.ok &&
    (thing.properties?.poster || thing.props?.poster)
  ) {
    openPosterModal(thing);
  }
  if (thing?.isMap === true && verb === "use" && res?.ok) {
    await openMapModal();
  }
  return res;
}

function handleSentenceExecute() {
  const verb = appState.activeVerb;
  if (verb === "look") {
    executeStructuredAction("look", null, null, {}, "LOOK");
    return;
  }
  if (verb === "order") {
    const orderKind = findOrderCreateKind();
    const targetKind = orderKind?.kind || "thing";
    const itemName = dom.orderDrinkName.value.trim() || "House Special";
    executeStructuredAction(
      "order",
      targetKind,
      null,
      { name: itemName, price: 12 },
      `ORDER ${orderKind?.label || targetKind} "${itemName}"`,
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

function populateWorldPicker(worlds, transport, sceneOverride = null) {
  if (!dom.worldSelect) {
    return;
  }
  const activeId = transport.getWorldId();
  const baseList = Array.isArray(worlds) && worlds.length > 0 ? worlds : [];
  const titleHint = sceneOverride?.title || appState.scene?.title || "Custom Spec";
  const rawList =
    activeId && activeId !== "default" && !baseList.some((w) => w.id === activeId)
      ? [...baseList, { id: activeId, title: titleHint }]
      : baseList;
  const seenIds = new Set();
  const list = rawList.filter((w) => {
    if (!w?.id || seenIds.has(w.id)) return false;
    seenIds.add(w.id);
    return true;
  });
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
  } else {
    dom.worldSelect.disabled = false;
  }

  renderQuickWorldsBar(list, activeId, transport);

  if (dom.worldBrowserSlot) {
    appState.worldBrowserHandle = renderWorldBrowser(dom.worldBrowserSlot, {
      doc: document,
      worlds: list,
      activeWorldId: activeId,
      disabled: transport.mode === "server",
      onSelectWorld: (targetWorldId) => {
        closeWorldsDialogIfOpen();
        closeUtilityDialogIfOpen();
        if (targetWorldId && targetWorldId !== transport.getWorldId()) {
          selectWorld(targetWorldId);
        }
      },
      onPreviewWorld: (worldMeta) => {
        closeWorldsDialogIfOpen();
        appState.splashController?.previewWorldMeta?.(worldMeta, {
          isCurrent: worldMeta.id === transport.getWorldId(),
          onOpenWorld: (targetWorldId) => {
            if (targetWorldId && targetWorldId !== transport.getWorldId()) {
              selectWorld(targetWorldId);
            }
          },
          onDismiss: (info) => {
            if (
              info?.reason !== "preview-open" &&
              info?.reason !== "world-teleport" &&
              info?.reason !== "replaced" &&
              info?.reason !== "world-switch"
            ) {
              openWorldsDialog({ focusSearch: false });
            }
          },
        });
      },
    });
  }
}

function renderQuickWorldsBar(worlds, activeId, transport) {
  const bar = dom.quickWorldsBar;
  if (!bar) {
    return;
  }
  const featured = Array.isArray(worlds)
    ? worlds.filter((w) => w && w.featured === true && typeof w.id === "string" && w.id)
    : [];
  const surface =
    readStandaloneConfig()?.surface ||
    document.documentElement?.dataset?.surface ||
    document.body?.dataset?.surface ||
    "";
  const hideBar =
    !transport ||
    transport.mode === "server" ||
    surface === "web-only" ||
    surface === "web" ||
    surface === "game" ||
    Boolean(readPublishedSiteFromLocation()) ||
    featured.length < 2;
  if (hideBar) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  const items = featured.map((w) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "action-btn quick-world-btn";
    btn.dataset.worldId = w.id;
    btn.textContent = w.title || w.id;
    if (w.id === activeId) {
      btn.setAttribute("aria-current", "true");
    }
    btn.addEventListener("click", () => {
      if (w.id !== transport.getWorldId()) {
        selectWorld(w.id);
      }
    });
    return btn;
  });
  const browseWorldsBtn = document.createElement("button");
  browseWorldsBtn.type = "button";
  browseWorldsBtn.id = "quick-browse-worlds-btn";
  browseWorldsBtn.className = "action-btn quick-world-btn";
  browseWorldsBtn.textContent = "Browse Worlds";
  browseWorldsBtn.addEventListener("click", () => {
    openWorldsDialog({ focusSearch: true });
  });
  bar.replaceChildren(...items, browseWorldsBtn);
  bar.hidden = false;
}

function closeWorldsDialogIfOpen() {
  if (dom.worldsDialog?.open && typeof dom.worldsDialog.close === "function") {
    dom.worldsDialog.close("handoff");
  }
}

function openWorldsDialog({ focusSearch = true } = {}) {
  if (!dom.worldsDialog) return false;
  closeUtilityDialogIfOpen();
  appState.worldBrowserHandle?.refresh?.();
  if (typeof dom.worldsDialog.showModal === "function") {
    if (!dom.worldsDialog.open) {
      dom.worldsDialog.showModal();
    }
  } else {
    dom.worldsDialog.setAttribute?.("open", "");
  }
  if (focusSearch) {
    setTimeout(() => {
      document.getElementById("world-browser-search")?.focus?.();
    }, 30);
  }
  return true;
}

function closeUtilityDialogIfOpen() {
  if (dom.utilityDialog?.open && typeof dom.utilityDialog.close === "function") {
    dom.utilityDialog.close("handoff");
  }
}

function openUtilityDialog(opts = {}) {
  return openUtilityDialogWithTabs({
    dialogEl: dom.utilityDialog,
    tabsController: appState.utilityTabs,
    headerOverflowBtn: dom.headerOverflowBtn,
    audioSectionEl: dom.utilityAudioSection,
    audioHeadingEl: dom.utilityAudioHeading,
    opts,
  });
}

function getSplashContextFlags() {
  const authState = appState.authController?.getState?.();
  const edgeSessionUser = authState?.authenticated
    ? authState.user || { authenticated: true }
    : null;
  return {
    worldId: getActiveWorldIdFallback(),
    scene: appState.scene,
    blueprint: appState.blueprint,
    authenticated: Boolean(appState.scene?.flags?.authenticated || authState?.authenticated),
    edgeSessionUser,
    deepLinkWiki: readWikiSlugFromLocation(),
    deepLinkSku: readSkuSlugFromLocation(),
  };
}

function evaluateWorldSplash(opts = {}) {
  return Boolean(
    appState.splashController?.evaluate?.({
      ...getSplashContextFlags(),
      prefer: opts.prefer || "auto",
      force: Boolean(opts.force),
    }),
  );
}

function evaluateRoomSplashIfEntered(prevRoomId, nextRoomId) {
  if (!nextRoomId || nextRoomId === prevRoomId) {
    return false;
  }
  return Boolean(
    appState.splashController?.evaluate?.({
      ...getSplashContextFlags(),
      prefer: "room",
    }),
  );
}

function showSplash(opts = {}) {
  if (opts?.force === false) {
    return evaluateWorldSplash(opts);
  }
  return Boolean(appState.splashController?.openManual?.(getSplashContextFlags()));
}

function resetSplashScreens(opts = {}) {
  const worldId = getActiveWorldIdFallback();
  const removed = resetSplashSeen(worldId, { all: Boolean(opts?.all) });
  announce("Intro and splash screens reset to unseen.");
  return removed;
}

async function openTutorial(opts = {}) {
  appState.splashController?.close?.("open-tutorial");
  const worlds = Array.isArray(appState.worlds) ? appState.worlds : [];
  const tutorialWorld =
    worlds.find(
      (w) =>
        Array.isArray(w?.kinds) &&
        w.kinds.some((k) => String(k || "").trim().toLowerCase() === "lesson"),
    ) || worlds.find((w) => /tutorial/i.test(String(w?.title || w?.id || "")));
  const targetWorldId = tutorialWorld?.id || "";
  if (targetWorldId && targetWorldId !== getActiveWorldIdFallback()) {
    await selectWorld(targetWorldId, { suppressSplash: true });
  }
  await appState.modesController?.setMode?.("browse", { instant: true });
  const explicitSlug = String(opts?.lessonId || "").trim();
  let targetSlug = explicitSlug;
  if (!targetSlug) {
    const things = Array.isArray(appState.scene?.allThings) ? appState.scene.allThings : [];
    const lessons = things
      .filter((t) => String(t?.kind || "").toLowerCase() === "lesson" && t?.properties?.slug)
      .sort((a, b) => {
        const ao = Number(a?.properties?.["lesson-order"]);
        const bo = Number(b?.properties?.["lesson-order"]);
        const aOk = Number.isFinite(ao);
        const bOk = Number.isFinite(bo);
        if (aOk && bOk && ao !== bo) return ao - bo;
        if (aOk && !bOk) return -1;
        if (!aOk && bOk) return 1;
        return 0;
      });
    targetSlug = String(lessons[0]?.properties?.slug || "").trim();
  }
  if (!targetSlug) {
    return false;
  }
  return Boolean(appState.modesController?.openArticle?.(targetSlug));
}

function setupEventListeners() {
  dom.worldSelect?.addEventListener("change", () => {
    selectWorld(dom.worldSelect.value);
  });

  dom.graphicsSelect?.addEventListener("change", () => {
    setGraphicsStyle(dom.graphicsSelect.value);
  });

  dom.themeSelect?.addEventListener("change", () => {
    applyThemePreference(dom.themeSelect.value, { persist: true });
    announce(`Theme switched to ${dom.themeSelect.value}.`);
  });

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", (ev) => {
      if (!ev || ev.key === THEME_STORAGE_KEY || ev.key === null) {
        applyThemePreference(readThemePreference(), { persist: false });
      }
    });
  }

  dom.openMapBtn?.addEventListener("click", () => {
    closeUtilityDialogIfOpen();
    openMapModal();
  });

  dom.surfaceGameMapBtn?.addEventListener("click", () => {
    closeUtilityDialogIfOpen();
    openMapModal();
  });

  dom.surfaceGameAudioBtn?.addEventListener("click", () => {
    openUtilityDialog({ tab: "audio", focusAudio: true });
  });

  dom.surfaceGameSettingsBtn?.addEventListener("click", () => {
    openUtilityDialog();
  });

  dom.openComputerBtn?.addEventListener("click", () => {
    closeUtilityDialogIfOpen();
    appState.computerModal?.open?.(appState.scene, appState.blueprint, {
      tab: "form",
      sitemap: appState.sitemap,
    });
  });

  dom.openCompanionBtn?.addEventListener("click", () => {
    closeUtilityDialogIfOpen();
    appState.companionModal?.open?.();
  });

  dom.openVotesBtn?.addEventListener("click", () => {
    closeUtilityDialogIfOpen();
    void appState.voteBoard?.openDialog?.();
  });

  dom.openTutorialBtn?.addEventListener("click", () => {
    void openTutorial();
  });

  wireUtilitySplashControls({
    showBtn: dom.utilityShowSplashBtn,
    resetBtn: dom.utilityResetSplashBtn,
    utilityDialogEl: dom.utilityDialog,
    onShowSplash: () => showSplash({ force: true }),
    onResetSplash: () => resetSplashScreens(),
  });

  if (dom.tutorialDialog) {
    installDialogLightDismiss(dom.tutorialDialog, () => dom.tutorialDialog?.close?.());
  }

  if (dom.posterDialog) {
    installDialogLightDismiss(dom.posterDialog, () => dom.posterDialog?.close?.());
    dom.posterCloseBtn?.addEventListener("click", () => dom.posterDialog?.close?.());
    dom.posterPrevBtn?.addEventListener("click", () => {
      posterGalleryState.index -= 1;
      renderPosterSlide();
    });
    dom.posterNextBtn?.addEventListener("click", () => {
      posterGalleryState.index += 1;
      renderPosterSlide();
    });
    const togglePosterZoom = () => {
      if (!dom.posterDialogImage) return;
      const zoomed = dom.posterDialogImage.classList.toggle("is-zoomed");
      if (dom.posterZoomBtn) {
        dom.posterZoomBtn.setAttribute("aria-pressed", String(zoomed));
        dom.posterZoomBtn.textContent = zoomed ? "Fit Screen" : "Zoom 100%";
      }
    };
    dom.posterZoomBtn?.addEventListener("click", togglePosterZoom);
    dom.posterDialogImage?.addEventListener("click", togglePosterZoom);
    dom.posterCustomizeBtn?.addEventListener("click", () => {
      setPosterCustomizeOpen(!posterGalleryState.customizeOpen);
    });
    dom.posterUploadBtn?.addEventListener("click", () => {
      const thing = posterGalleryState.thing;
      if (!thing) return;
      const slideIdx = posterGalleryState.index;
      const currentSlide = posterGalleryState.slides[slideIdx] || "";
      appState.mediaCapture?.openPhotoCapture?.({
        title: `Replace ${posterGalleryState.title}`,
        defaultSquare: false,
        initialUrl: currentSlide,
        assetKind: "poster",
        onSelected: async (chosenUrl) => {
          const saved = await saveCustomPoster({
            worldId: posterGalleryState.worldId,
            thingId: thing.id,
            slideIndex: slideIdx,
            url: chosenUrl,
            source: "user-upload",
            label: posterGalleryState.title,
          });
          posterGalleryState.overrideMap.set(slideIdx, saved);
          applyPosterOverridesToSlides();
          renderPosterSlide();
          void syncStagePosterOverrides(appState.scene);
          setPosterCustomizeStatus(`Saved replacement photo for ${posterGalleryState.title}.`);
          announce(`Updated ${posterGalleryState.title}.`);
        },
      });
    });
    dom.posterVaultBtn?.addEventListener("click", () => {
      appState.vaultController?.openDialog?.({ provider: "gemini" });
    });
    dom.posterResetBtn?.addEventListener("click", async () => {
      const thing = posterGalleryState.thing;
      if (!thing) return;
      const slideIdx = posterGalleryState.index;
      await deleteCustomPoster(posterGalleryState.worldId, thing.id, slideIdx);
      posterGalleryState.overrideMap.delete(slideIdx);
      applyPosterOverridesToSlides();
      renderPosterSlide();
      void syncStagePosterOverrides(appState.scene);
      setPosterCustomizeStatus("Restored original poster artwork.");
      announce(`Restored original poster for ${posterGalleryState.title}.`);
    });
    dom.posterAiForm?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const thing = posterGalleryState.thing;
      if (!thing) return;
      const prompt = String(dom.posterAiPrompt?.value || "").trim();
      if (!prompt) {
        setPosterCustomizeStatus("Enter an image prompt first.", true);
        return;
      }
      const auth = appState.authController?.getState?.() || {};
      const siteSlug = String(auth.publish?.slug || "").trim().toLowerCase();
      const model = String(dom.posterAiModel?.value || "gemini-3.1-flash-image");
      if (dom.posterAiGenerateBtn) dom.posterAiGenerateBtn.disabled = true;
      setPosterCustomizeStatus("Generating replacement poster via BYOK Gemini...");
      try {
        const { generateAiImage } = await loadVaultModule();
        const res = await generateAiImage({
          siteSlug,
          roomId: appState.scene?.room?.id || "",
          assetKind: "poster",
          model,
          prompt,
        });
        const assetUrl = res?.json?.asset?.url || res?.json?.asset?.dataUrl || "";
        if (!res?.ok || !assetUrl) {
          const code = res?.json?.code || "";
          const hint =
            res?.status === 401 || code === "KEY_NOT_FOUND" || code === "MASTER_KEY_UNCONFIGURED"
              ? " Sign in with your passkey and store a Gemini API key in the API Key Vault."
              : "";
          setPosterCustomizeStatus(`${res?.error || "AI poster generation failed."}${hint}`, true);
          return;
        }
        const slideIdx = posterGalleryState.index;
        const saved = await saveCustomPoster({
          worldId: posterGalleryState.worldId,
          thingId: thing.id,
          slideIndex: slideIdx,
          url: assetUrl,
          source: "ai-gemini",
          prompt,
          label: posterGalleryState.title,
        });
        posterGalleryState.overrideMap.set(slideIdx, saved);
        applyPosterOverridesToSlides();
        renderPosterSlide();
        void syncStagePosterOverrides(appState.scene);
        setPosterCustomizeStatus(`Generated custom poster via ${model} and saved locally.`);
        announce(`Regenerated ${posterGalleryState.title} with AI.`);
      } finally {
        if (dom.posterAiGenerateBtn) dom.posterAiGenerateBtn.disabled = false;
      }
    });
    dom.posterDialog.addEventListener("keydown", (ev) => {
      if (posterGalleryState.slides.length <= 1) return;
      if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        posterGalleryState.index -= 1;
        renderPosterSlide();
      } else if (ev.key === "ArrowRight") {
        ev.preventDefault();
        posterGalleryState.index += 1;
        renderPosterSlide();
      }
    });
  }

  dom.stageOpenBrowseBtn?.addEventListener("click", () => {
    appState.modesController?.setMode?.("browse");
  });

  dom.stageFullscreenBtn?.addEventListener("click", () => {
    void toggleStageFullscreen();
  });

  dom.stageMenuShortcutBtn?.addEventListener("click", () => {
    openUtilityDialog();
  });

  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && document.body?.dataset?.stageFullscreen === "true") {
      setStageFullscreenActive(false);
    }
  });

  dom.headerWorldsBtn?.addEventListener("click", () => {
    openWorldsDialog({ focusSearch: true });
  });

  dom.worldsCloseBtn?.addEventListener("click", () => {
    closeWorldsDialogIfOpen();
  });

  if (dom.worldsDialog) {
    installDialogLightDismiss(dom.worldsDialog);
  }

  dom.headerSearchBtn?.addEventListener("click", () => {
    closeWorldsDialogIfOpen();
    closeUtilityDialogIfOpen();
    void appState.searchModal?.open?.({ modeContext: "header" });
  });

  dom.headerOverflowBtn?.addEventListener("click", () => {
    openUtilityDialog();
  });

  dom.utilityCloseBtn?.addEventListener("click", () => {
    closeUtilityDialogIfOpen();
  });

  if (dom.utilityDialog) {
    appState.utilityTabs = createUtilityTabsController({
      tabsEl: dom.utilityTabs,
      panels: Array.from(dom.utilityDialog.querySelectorAll('[role="tabpanel"][data-utility-panel]')),
      doc: document,
      initialTab: "world",
    });
    installDialogLightDismiss(dom.utilityDialog);
    dom.utilityDialog.addEventListener("close", () => {
      dom.utilityDialog.returnValue = "";
      dom.headerOverflowBtn?.setAttribute("aria-expanded", "false");
    });
    // Prevent modal stacking if secondary slot buttons open #auth-dialog / #admin-dialog / #vault-dialog / #mod-browser-dialog / #conflict-dialog
    dom.utilityDialog.addEventListener(
      "click",
      (ev) => {
        const trigger = ev.target?.closest?.(
          "#auth-open-btn, #auth-account-btn, #open-admin-panel-btn, #vault-open-btn, #tracker-browse-mod-btn, #pwa-conflict-open-btn",
        );
        if (trigger && dom.utilityDialog.open) {
          dom.utilityDialog.close("handoff");
        }
      },
      true,
    );
  }
  if (dom.adminDialog) {
    installDialogLightDismiss(dom.adminDialog);
  }

  dom.vaultOpenBtn?.addEventListener("click", () => {
    closeUtilityDialogIfOpen();
    void appState.vaultController?.openDialog?.();
  });
  if (dom.vaultDialog) {
    installDialogLightDismiss(dom.vaultDialog);
  }

  dom.hotspotActionCloseBtn?.addEventListener("click", () => {
    if (dom.hotspotActionDialog?.open && typeof dom.hotspotActionDialog.close === "function") {
      dom.hotspotActionDialog.close("close");
    }
  });
  if (dom.hotspotActionDialog) {
    installDialogLightDismiss(dom.hotspotActionDialog);
    dom.hotspotActionDialog.addEventListener("close", () => {
      dom.hotspotActionDialog.returnValue = "";
    });
  }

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

  dom.parserInput.addEventListener("input", () => {
    updateParserAutocomplete(appState.scene, appState.vocabulary, dom.parserInput.value);
  });

  dom.parserInput.addEventListener("focus", () => {
    updateParserAutocomplete(appState.scene, appState.vocabulary, dom.parserInput.value);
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
    await refreshBlueprint();
    populateWorldPicker(appState.worlds, appState.transport, res?.scene || null);
    appState.modesController?.resetSearchState?.(res?.scene, appState.blueprint);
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
    closeUtilityDialogIfOpen();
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
      await refreshBlueprint();
      populateWorldPicker(appState.worlds, appState.transport, res.scene);
      appState.modesController?.resetSearchState?.(res.scene, appState.blueprint);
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
}

async function importPublishedState(snapshot) {
  if (!appState.transport || !snapshot) {
    return null;
  }
  const res = await appState.transport.importState(snapshot);
  if (res.ok) {
    appState.forceSpawnReset = true;
    await refreshBlueprint();
    populateWorldPicker(appState.worlds, appState.transport, res.scene);
    appState.modesController?.resetSearchState?.(res.scene, appState.blueprint);
  }
  renderScene(res);
  appendTranscriptEntry("[IMPORT PUBLISHED]", res);
  await refreshSitemapAndViews();
  return res;
}

async function initApp() {
  const standaloneConfig = readStandaloneConfig();
  const lockedStandaloneSurface =
    standaloneConfig?.surface === "web" || standaloneConfig?.surface === "game"
      ? standaloneConfig.surface
      : "";
  const initialExplicitMode = lockedStandaloneSurface
    ? lockedStandaloneSurface === "web"
      ? "browse"
      : "adventure"
    : readModeFromLocation({ allowNull: true });
  const initialRoomRoute = readRoomRouteFromLocation();
  applyThemePreference(readThemePreference(), { persist: false });
  applyDocumentGraphicsStyle(loadSavedGraphicsStyle());
  if (dom.edgeSandboxLink) {
    const isSandbox = isStaticSandboxOrigin();
    const edgeUrl = getConfiguredEdgeUrl() || "https://lsl.updraft.work/";
    if (isSandbox) {
      dom.edgeSandboxLink.href = edgeUrl;
      dom.edgeSandboxLink.textContent = "Open Edge App (Passkeys)";
    } else {
      dom.edgeSandboxLink.href = "https://e12e.github.io/leisure-suit-laravel/";
      dom.edgeSandboxLink.textContent = "Open Static Sandbox";
    }
  }
  const sponsorMeta = document.querySelector('meta[name="lsl-sponsor-url"]');
  const rawSponsorUrl =
    typeof sponsorMeta?.getAttribute?.("content") === "string"
      ? sponsorMeta.getAttribute("content").trim()
      : "";
  const validSponsorUrl = isSafeHttpUrl(rawSponsorUrl) ? rawSponsorUrl : "";
  for (const sponsorEl of [dom.headerSponsorLink, dom.docsSponsorLink]) {
    if (!sponsorEl) continue;
    if (validSponsorUrl) {
      sponsorEl.href = validSponsorUrl;
      sponsorEl.hidden = false;
    } else {
      sponsorEl.hidden = true;
    }
  }
  renderVerbButtons();
  updateSentenceBar();
  setupEventListeners();
  appState.speechController = initSpeechControls(window.lslApp, {
    ttsAvailable: standaloneConfig?.ttsEnabled !== false,
    readHumanVoiceover: async (cleanText, speaker, options = {}) => {
      const hash = await computeVoiceClipHash(cleanText, speaker);
      const exactRec = await loadUserMedia(`voiceover:clip:${hash}`).catch(() => null);
      if (exactRec && (exactRec.blob || exactRec.bytes || exactRec.remoteUrl)) {
        return exactRec;
      }
      const th = await computeTextOnlyHash(cleanText);
      const alias = await loadUserMedia(`voiceover:text:${th}`).catch(() => null);
      if (alias?.clipId) {
        const byTextRec = await loadUserMedia(alias.clipId).catch(() => null);
        if (byTextRec && (byTextRec.blob || byTextRec.bytes || byTextRec.remoteUrl)) {
          return byTextRec;
        }
      }
      const entityVoUrl = String(
        options.entity?.properties?.voiceoverUrl || options.entity?.properties?.voiceover || "",
      ).trim();
      if (
        entityVoUrl &&
        (/^https?:\/\//i.test(entityVoUrl) ||
          entityVoUrl.startsWith("./") ||
          entityVoUrl.startsWith("u/"))
      ) {
        return {
          remoteUrl: entityVoUrl,
          mimeType: "audio/ogg",
          source: "human-voiceover",
        };
      }
      const packClips = Array.isArray(appState.activeVoiceoverPack?.manifest?.clips)
        ? appState.activeVoiceoverPack.manifest.clips
        : [];
      if (packClips.length > 0) {
        const entityId = String(options.entity?.id || "").trim().toLowerCase();
        const entityName = String(options.entity?.name || "").trim().toLowerCase();
        const matchedClip = packClips.find(
          (c) =>
            c &&
            c.url &&
            (c.clipHash === hash ||
              c.textHash === th ||
              (entityId && String(c.targetLabel || "").toLowerCase() === entityId) ||
              (entityName && String(c.targetLabel || "").toLowerCase() === entityName)),
        );
        if (matchedClip) {
          return {
            remoteUrl: matchedClip.url,
            mimeType: matchedClip.mimeType || "audio/ogg",
            source: "voiceover-pack",
          };
        }
      }
      return null;
    },
  });
  appState.trackerController = initTrackerControls(window.lslApp);
  appState.quickAudioController = initQuickAudioControls(window.lslApp);
  dom.stagePortalReturnBtn?.addEventListener("click", () => {
    void returnFromStagePortal();
  });
  dom.surfacePortalReturnBtn?.addEventListener("click", () => {
    void returnFromStagePortal();
  });
  if (lockedStandaloneSurface !== "game") {
    const [syncMod, authMod] = await Promise.all([
      loadSyncModule().catch(() => null),
      loadAuthModule().catch(() => null),
    ]);
    if (syncMod?.createSyncController) {
      appState.syncController = syncMod.createSyncController({
        statusSlotEl: dom.pwaStatusSlot,
        dialogEl: dom.conflictDialog,
        app: window.lslApp,
      });
      await appState.syncController.init().catch(() => null);
      void initPwaControls(appState.syncController);
    } else {
      void initPwaControls(null);
    }
    if (authMod?.initAuthControls) {
      appState.authController = authMod.initAuthControls(window.lslApp, {
        dialogEl: dom.authDialog,
        adminDialogEl: dom.adminDialog,
      });
    }
  } else {
    void initPwaControls(null);
  }
  appState.vaultController = (() => {
    let instance = null;
    let loading = null;
    const ensureLoaded = async () => {
      if (instance) return instance;
      if (!loading) {
        loading = loadVaultModule().then(({ createVaultController }) => {
          instance = createVaultController({
            dialogEl: dom.vaultDialog,
            bodyEl: dom.vaultDialogBody,
            statusEl: dom.vaultDialogStatus,
            closeBtnEl: dom.vaultCloseBtn,
            app: window.lslApp,
          });
          return instance;
        });
      }
      return loading;
    };
    return {
      openDialog: async (...args) => (await ensureLoaded()).openDialog(...args),
      closeDialog: () => instance?.closeDialog?.(),
    };
  })();

  if (typeof window.matchMedia === "function") {
    const mql = window.matchMedia("(max-width: 767px)");
    const readSavedKey = (storageKey) => {
      try {
        const raw = window.localStorage?.getItem?.(storageKey);
        if (raw === "true") return true;
        if (raw === "false") return false;
      } catch {
        // Ignore storage errors
      }
      return null;
    };
    const syncDrawers = () => {
      if (dom.classicControlsDrawer) {
        const savedClassic = readSavedKey(CLASSIC_CONTROLS_DRAWER_KEY);
        dom.classicControlsDrawer.open = savedClassic !== null ? savedClassic : false;
      }
      if (dom.mobileVerbDrawer) {
        const savedVerb = readSavedKey(MOBILE_VERB_DRAWER_KEY);
        dom.mobileVerbDrawer.open = !mql.matches ? true : savedVerb !== null ? savedVerb : false;
      }
      if (dom.transcriptDrawer) {
        dom.transcriptDrawer.open = false;
      }
    };
    syncDrawers();
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", syncDrawers);
    } else if (typeof mql.addListener === "function") {
      mql.addListener(syncDrawers);
    }
    dom.classicControlsDrawer?.addEventListener("toggle", () => {
      try {
        window.localStorage?.setItem?.(
          CLASSIC_CONTROLS_DRAWER_KEY,
          String(Boolean(dom.classicControlsDrawer.open)),
        );
      } catch {
        // Ignore storage errors
      }
    });
    dom.mobileVerbDrawer?.addEventListener("toggle", () => {
      if (!mql.matches) {
        return;
      }
      try {
        window.localStorage?.setItem?.(
          MOBILE_VERB_DRAWER_KEY,
          String(Boolean(dom.mobileVerbDrawer.open)),
        );
      } catch {
        // Ignore storage errors
      }
    });
  }

  appState.mapController = createMapController({
    dialogEl: dom.mapDialog,
    bodyEl: dom.mapDialogBody,
    titleEl: dom.mapDialogTitle,
    subtitleEl: dom.mapDialogSubtitle,
    statusEl: dom.mapDialogStatus,
    closeBtnEl: dom.mapCloseBtn,
    sidebarEl: dom.browseSidebar,
    onTravel: async (roomId, _room, source) => {
      const res = await travelToRoom(roomId);
      if (res?.ok && source === "sidebar") {
        appState.modesController?.resetBrowseToRoom?.();
        appState.modesController?.renderActiveMode?.();
      }
      return res;
    },
    onAnnounce: announce,
  });

  appState.composeModal = createComposeModalController({
    dialogEl: dom.composeDialog,
    titleEl: dom.composeTitle,
    bodyEl: dom.composeBody,
    closeBtnEl: dom.composeCloseBtn,
    app: window.lslApp,
    onAnnounce: announce,
    onCreated: (res) => {
      renderScene(res);
      void refreshSitemapAndViews();
    },
  });

  appState.splashController = createSplashController({
    dialogEl: dom.splashDialog,
    hasSoundtrack: (scene) => Boolean(scene?.room?.soundtrack || scene?.soundtrack || appState.trackerController),
    isAudioPlaying: () => Boolean(appState.trackerController?.getState?.()?.playing),
    onToggleAudio: async () => {
      await appState.trackerController?.toggle?.();
      return Boolean(appState.trackerController?.getState?.()?.playing);
    },
    onWorldTeleport: async (teleportOrWorldId, roomRouteArg = "/") => {
      const targetWorldId =
        typeof teleportOrWorldId === "string"
          ? teleportOrWorldId
          : teleportOrWorldId?.worldId;
      const roomRoute =
        typeof teleportOrWorldId === "string"
          ? roomRouteArg || "/"
          : teleportOrWorldId?.roomRoute || "/";
      if (targetWorldId) {
        await teleportToWorldRoute(targetWorldId, roomRoute, { preserveMode: false });
      }
    },
    onWikilink: async (slug) => {
      await appState.modesController?.setMode?.("browse", { instant: true });
      appState.modesController?.openArticle?.(slug);
    },
    onOpenRoute: async (route) => {
      const rooms = Array.isArray(appState.sitemap?.rooms) ? appState.sitemap.rooms : [];
      const cleanRoute = String(route || "").trim().toLowerCase();
      const matchedRoom = rooms.find((r) => String(r?.route || "").trim().toLowerCase() === cleanRoute);
      if (matchedRoom && matchedRoom.id !== appState.scene?.room?.id) {
        await travelToRoom(matchedRoom.id);
      }
    },
    onOpenArticle: async (slug) => {
      await appState.modesController?.setMode?.("browse", { instant: true });
      appState.modesController?.openArticle?.(slug);
    },
    onOpenTutorial: () => {
      void openTutorial();
    },
    onSwitchMode: (mode) => {
      void appState.modesController?.setMode?.(mode, { instant: true });
    },
    onAnnounce: announce,
  });

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("lsl:audio-state", (ev) => {
      appState.splashController?.syncAudioState?.(Boolean(ev?.detail?.playing));
    });
  }

  appState.mediaCapture = createMediaCaptureController({
    dialogEl: dom.mediaCaptureDialog,
    titleEl: dom.mediaCaptureTitle,
    bodyEl: dom.mediaCaptureBody,
    closeBtnEl: dom.mediaCaptureCloseBtn,
    onAnnounce: announce,
    onSyncChange: () => {
      void appState.syncController?.notifyMediaQueued?.();
    },
    getContext: () => {
      const auth = appState.authController?.getState?.() || {};
      return {
        apiBase: auth.edgeUrl || getConfiguredEdgeUrl() || "./",
        siteSlug: auth.publish?.slug || auth.offlineHint?.lastSlug || "",
        signedIn: Boolean(auth.authenticated && auth.user),
        staticSandbox:
          auth.fallbackReason === "github-pages" || auth.fallbackReason === "file-protocol",
        worldId: getActiveWorldIdFallback(),
      };
    },
  });

  appState.voteBoard = (() => {
    let instance = null;
    let loading = null;
    const ensureLoaded = async () => {
      if (instance) return instance;
      if (!loading) {
        loading = loadVoteBoardModule().then(({ createVoteBoardController }) => {
          instance = createVoteBoardController({
            dialogEl: dom.voteDialog,
            titleEl: dom.voteDialogTitle,
            bodyEl: dom.voteDialogBody,
            closeBtnEl: dom.voteCloseBtn,
            app: window.lslApp,
            onAnnounce: announce,
            onSyncChange: () => {
              void appState.syncController?.notifyMediaQueued?.();
            },
          });
          return instance;
        });
      }
      return loading;
    };
    return {
      openDialog: async (...args) => (await ensureLoaded()).openDialog(...args),
      closeDialog: () => instance?.closeDialog?.(),
    };
  })();

  appState.readerModal = createReaderModalController({
    dialogEl: dom.readerDialog,
    titleEl: dom.readerDialogTitle,
    bodyEl: dom.readerDialogBody,
    closeBtnEl: dom.readerCloseBtn,
    app: window.lslApp,
    onAnnounce: announce,
    onCreateMissing: (targetName, sourceThing) => {
      appState.composeModal?.open?.({
        kind: sourceThing?.kind || "",
        title: targetName,
        slug: slugifyText(targetName),
        onCreated: () => {
          void refreshSitemapAndViews();
        },
      });
    },
  });

  appState.searchModal = createSearchModalController({
    dialogEl: dom.quickSearchDialog,
    titleEl: dom.quickSearchTitle,
    bodyEl: dom.quickSearchBody,
    closeBtnEl: dom.quickSearchCloseBtn,
    app: window.lslApp,
    onAnnounce: announce,
    onOpenReader: (thing, opts) => {
      appState.readerModal?.openThing?.(thing, appState.scene, opts);
    },
    onOpenInWiki: async (thing) => {
      await appState.modesController?.setMode?.("browse", { silent: true, instant: true });
      appState.modesController?.openArticle?.(thing);
    },
    onCreateMissing: (opts) => {
      appState.composeModal?.open?.(opts);
    },
  });

  if (lockedStandaloneSurface === "game") {
    if (dom.openComputerBtn) dom.openComputerBtn.hidden = true;
    if (dom.openCompanionBtn) dom.openCompanionBtn.hidden = true;
  }
  const noopModalController = {
    open: async (_scene, _bp, opts = {}) => {
      const requestedTab = String(opts?.tab || "terminal").trim() || "terminal";
      const msg = `Terminal (${requestedTab}) is not bundled in standalone game mode; continue via commands or open the full workspace.`;
      appendTranscriptEntry("[TERMINAL]", { ok: true, status: 200, messages: [msg], diffs: [] });
      announce(msg);
    },
    close: () => {},
    setScene: () => {},
    getState: () => ({ open: false }),
  };

  // Lazy-loaded modal controllers for heavy secondary modules (computer-ui.js,
  // static-bundle.js, chat-companion.js) to keep initial ES module startup lean.
  appState.computerModal = (() => {
    let instance = null;
    let loading = null;
    const ensureLoaded = async () => {
      if (instance) return instance;
      if (!loading) {
        loading = (async () => {
          try {
            const [{ createComputerScreenController }, _staticBundleMod, jsEntryMod] = await Promise.all([
              import("./computer-ui.js"),
              import("./static-bundle.js").catch(() => null),
              typeof globalThis.__lslTalMetalRenderer === "function" &&
              typeof globalThis.__lslShopTalRenderer === "function"
                ? Promise.resolve(null)
                : import("./js-entry.js").catch(() => null),
            ]);
            if (jsEntryMod) {
              if (typeof jsEntryMod.renderSiteWithTalMetal === "function") {
                globalThis.__lslTalMetalRenderer = jsEntryMod.renderSiteWithTalMetal;
              }
              if (typeof jsEntryMod.buildTalMetalContext === "function") {
                globalThis.__lslTalMetalContextBuilder = jsEntryMod.buildTalMetalContext;
              }
              if (typeof jsEntryMod.renderShopTalPage === "function") {
                globalThis.__lslShopTalRenderer = jsEntryMod.renderShopTalPage;
              }
            }
            instance = createComputerScreenController({
              dialogEl: dom.computerDialog,
              titleEl: dom.computerDialogTitle,
              bodyEl: dom.computerDialogBody,
              stepBackBtnEl: dom.computerStepBackBtn,
              closeBtnEl: dom.computerCloseBtn,
              onExecuteAction: executeStructuredAction,
              onTravelRoom: travelToRoom,
              onStagePortal: enterStagePortal,
              getSitemap: () => appState.sitemap,
              onRunCommand: async (cmd) => {
                const res = await executeCommandString(cmd);
                return {
                  scene: res?.scene || appState.scene,
                  output: Array.isArray(res?.messages) ? res.messages.join("\n") : "",
                };
              },
              onCompileWorld: async (sourceText) => {
                const res = await loadCustomWorld(
                  sourceText,
                  appState.activeSiteMeta?.slug || getActiveWorldIdFallback(),
                  { preserveMode: true, preserveRoom: true },
                );
                return {
                  ok: Boolean(res?.ok),
                  scene: res?.scene || appState.scene,
                  blueprint: appState.blueprint,
                  diagnostics: res?.errors || [],
                  message: res?.messages?.[0] || "Compiled custom world.",
                  error: res?.errors?.[0]?.message || res?.messages?.[0] || "",
                };
              },
              onFormatLsl: async (sourceText) => {
                const formatted = await window.lslApp.formatLsl(sourceText);
                return formatted?.text || sourceText;
              },
              onForkWorld: forkCurrentWorld,
              onPortalReturn: returnFromStagePortal,
              onFetchPatches: () => fetchPatchesForSite(),
              onSubmitPatch: (payload) => submitPatchForSite(payload),
              onMergePatch: (patch) => mergePatchForSite(patch),
              onRollbackPatch: (patch) => rollbackPatchForSite(patch),
              onExportPatch: (patch) => exportPatchForSite(patch),
              onPreviewPatch: (patch) => previewPatchInSandbox(patch),
              onSearchWorld: (queryText) => appState.transport?.searchWorld?.(queryText),
              renderDesignPreviewHtml: (sceneArg, optsArg = {}) => {
                const opts =
                  optsArg && typeof optsArg === "object" && Object.keys(optsArg).length > 0
                    ? optsArg
                    : sceneArg || {};
                const targetScene =
                  (optsArg && typeof optsArg === "object" ? sceneArg : opts.scene) || appState.scene || {};
                const bp = opts.blueprint || appState.blueprint || {};
                const customTemplateHtml = String(opts.customTemplateHtml || "").trim();
                const rawMode = String(opts.mode || "").trim();
                if ((rawMode === "vintage-web-1996" || rawMode === "vintage-crt") && !customTemplateHtml) {
                  return "";
                }
                const modeDesign = String(
                  opts.design || targetScene.design || bp.design || "",
                ).trim();
                const templatePack = String(
                  opts.templatePack || bp.templatePack || targetScene.templatePack || "",
                ).trim().toLowerCase();
                const talRenderFn =
                  typeof globalThis.__lslTalMetalRenderer === "function"
                    ? globalThis.__lslTalMetalRenderer
                    : typeof jsEntryMod?.renderSiteWithTalMetal === "function"
                      ? jsEntryMod.renderSiteWithTalMetal
                      : null;
                const talContextFn =
                  typeof globalThis.__lslTalMetalContextBuilder === "function"
                    ? globalThis.__lslTalMetalContextBuilder
                    : typeof jsEntryMod?.buildTalMetalContext === "function"
                      ? jsEntryMod.buildTalMetalContext
                      : null;
                const shopRenderFn =
                  typeof globalThis.__lslShopTalRenderer === "function"
                    ? globalThis.__lslShopTalRenderer
                    : typeof jsEntryMod?.renderShopTalPage === "function"
                      ? jsEntryMod.renderShopTalPage
                      : null;
                try {
                  let html = "";
                  if ((templatePack === "shop" || modeDesign === "catalog-store") && !customTemplateHtml && typeof shopRenderFn === "function") {
                    const siteTitle = targetScene.title || bp.title || "Storefront";
                    html = shopRenderFn("catalog.html", {
                      site: {
                        title: siteTitle,
                        subtitle: targetScene.subtitle || bp.subtitle || "",
                        homeHref: "./index.html",
                        orderHref: "./order.html",
                        wishlistHref: "./wishlist.html",
                        accountHref: "./account.html",
                        architectureHref: "./architecture.html",
                      },
                      page: {
                        docTitle: siteTitle,
                        title: siteTitle,
                        intro: targetScene.intro || bp.intro || "",
                      },
                    });
                  } else if (typeof talRenderFn === "function") {
                    const allThings = Array.isArray(targetScene.allThings)
                      ? targetScene.allThings
                      : Array.isArray(targetScene.things)
                        ? targetScene.things
                        : [];
                    const talData =
                      typeof talContextFn === "function"
                        ? talContextFn({
                            title: targetScene.title || bp.title || "Site Preview",
                            subtitle: targetScene.subtitle || bp.subtitle || "",
                            intro: targetScene.intro || bp.intro || "",
                            things: allThings,
                            allThings,
                            routes: Array.isArray(bp.routes) ? bp.routes : [],
                            revisions: [],
                            siteVersion: 1,
                            slotOverrides: bp.slotOverrides || {},
                            layoutBindings: bp.layoutBindings || {},
                            staticMode: true,
                            isHome: true,
                          })
                        : null;
                    html = talRenderFn({
                      templateName: opts.template || bp.template || targetScene.template || "",
                      customTemplateHtml,
                      designKey: modeDesign,
                      layoutName: talData?.layoutName || "landing",
                      context: talData?.context || {
                        site: {
                          title: targetScene.title || bp.title || "Site Preview",
                          subtitle: targetScene.subtitle || bp.subtitle || "",
                          intro: targetScene.intro || bp.intro || "",
                        },
                      },
                      slotOverrides: bp.slotOverrides || {},
                      layoutBindings: bp.layoutBindings || {},
                    });
                  }
                  return String(html || "").replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
                } catch {
                  return "";
                }
              },
              onAnnounce: announce,
            });
            return instance;
          } catch {
            instance = noopModalController;
            return instance;
          }
        })();
      }
      return loading;
    };
    return {
      open: async (...args) => (await ensureLoaded()).open(...args),
      close: () => instance?.close?.(),
      setScene: (...args) => instance?.setScene?.(...args),
      getState: () => (instance ? instance.getState() : { open: false }),
    };
  })();

  appState.aiIntentController =
    lockedStandaloneSurface === "game"
      ? {
          getMode: () => "off",
          translate: async () => null,
          showFeedback: () => {},
        }
      : (() => {
          let instance = null;
          let loading = null;
          const ensureLoaded = async () => {
            if (instance) return instance;
            if (!loading) {
              loading = loadAiIntentModule().then(({ createBrowserIntentController }) => {
                instance = createBrowserIntentController({
                  slotEl: dom.aiIntentSlot,
                  feedbackEl: dom.aiIntentFeedback,
                  onConfirmAction: async (intent) => {
                    const payload = intent.name ? { name: intent.name } : {};
                    await executeStructuredAction(
                      intent.verb,
                      intent.direct,
                      intent.indirect,
                      payload,
                    );
                  },
                  onAnnounce: announce,
                });
                return instance;
              });
            }
            return loading;
          };
          dom.parserInput?.addEventListener("focus", () => {
            void ensureLoaded();
          }, { once: true });
          return {
            getMode: () => (instance ? instance.getMode() : "off"),
            translate: async (...args) => (await ensureLoaded()).translate(...args),
            showFeedback: (msg, opts) => {
              if (!instance && !msg) return;
              if (instance) {
                instance.showFeedback(msg, opts);
              } else {
                void ensureLoaded().then((ctrl) => ctrl.showFeedback(msg, opts));
              }
            },
          };
        })();

  appState.companionModal =
    lockedStandaloneSurface === "game"
      ? noopModalController
      : (() => {
          let instance = null;
          let loading = null;
          const ensureLoaded = async () => {
            if (instance) return instance;
            if (!loading) {
              loading = import("./chat-companion.js").then(({ createChatCompanionController }) => {
                instance = createChatCompanionController({
                  dialogEl: dom.companionDialog,
                  titleEl: dom.companionDialogTitle,
                  bodyEl: dom.companionDialogBody,
                  closeBtnEl: dom.companionCloseBtn,
                  getScene: () => appState.scene,
                  getVocabulary: () => appState.vocabulary,
                  onExecuteAction: executeStructuredAction,
                  onRunCommand: executeCommandString,
                  onSpeakReply: (text) => appState.speechController?.speakText?.(text),
                  onAnnounce: announce,
                  edgeAvailable: !isStaticSandboxOrigin(),
                });
                return instance;
              });
            }
            return loading;
          };
          return {
            open: async (...args) => (await ensureLoaded()).open(...args),
            close: () => instance?.close?.(),
          };
        })();

  if (dom.stageFrame && typeof globalThis.ResizeObserver === "function") {
    const stageRo = new globalThis.ResizeObserver(() => {
      layoutHotspotTags();
    });
    stageRo.observe(dom.stageFrame);
  }

  const ensureModesController = (initialMode) => {
    if (!appState.modesController) {
      appState.modesController = createModesController({
        adventureView: dom.adventureView,
        browseView: dom.browseView,
        browseContentEl: dom.browseContent,
        browseSidebarEl: dom.browseSidebar,
        wizardView: dom.wizardView,
        pagerEl: dom.modePager,
        modeButtons: [dom.modeBrowseBtn, dom.modeAdventureBtn, dom.modeWizardBtn],
        mapController: appState.mapController,
        app: window.lslApp,
        ...(initialMode ? { initialMode } : {}),
        onModeChange: (mode) => {
          appState.quickAudioController?.syncMode?.(mode);
          if (mode === "adventure") {
            layoutHotspotTags();
          }
        },
        onWorldSwitch: (worldId) => selectWorld(worldId),
        onAnnounce: announce,
        onOpenCompose: (opts) => appState.composeModal?.open?.(opts),
        onWizardRender: (publishSlot, ctx) =>
          appState.authController?.mountWizardPublish?.(publishSlot, ctx),
      });
    }
    return appState.modesController;
  };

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
    const initRes = await transport.init(standaloneConfig?.worldId || null);
    appState.worlds = await transport.listWorlds().catch(() => []);
    if (!lockedStandaloneSurface) {
      populateWorldPicker(appState.worlds, transport, initRes?.scene || null);
    }
    await refreshBlueprint();

    const urlSurface = readSurfaceFromLocation();
    const initialSurface =
      lockedStandaloneSurface ||
      urlSurface ||
      initRes?.scene?.deploySurface ||
      appState.blueprint?.deploySurface ||
      "";
    const targetMode =
      initialSurface === "web"
        ? "browse"
        : initialSurface === "game"
          ? "adventure"
          : initialExplicitMode ||
            initRes?.scene?.defaultMode ||
            appState.blueprint?.defaultMode ||
            "adventure";
    ensureModesController(targetMode);
    appState.modesController?.applySurfacePolicy?.(initialSurface);
    renderScene(initRes);
    appendTranscriptEntry(`[INIT ${transport.modeLabel}]`, initRes);
    await appState.modesController?.setMode?.(targetMode, { silent: true, instant: true });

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
        appState.activeSiteMeta = {
          id: pubResp.json.site.id || "",
          handle: pubSite.handle,
          slug: pubResp.json.site.slug || pubSite.slug,
          title: pubResp.json.site.title || appState.scene?.title || pubSite.slug,
          version: Number(pubResp.json.site.version ?? 1),
        };
        void loadVoiceoverPacksForSite({ handle: pubSite.handle, slug: pubResp.json.site.slug || pubSite.slug });
        await saveSiteSyncMeta(pubResp.json.site.slug || pubSite.slug, {
          slug: pubResp.json.site.slug || pubSite.slug,
          baseVersion: Number(pubResp.json.site.version ?? 1),
          baseState: structuredClone(pubResp.json.site.state),
        }).catch(() => null);
        const pubSurface =
          urlSurface ||
          pubResp.json.site.state?.deploySurface ||
          appState.scene?.deploySurface ||
          appState.blueprint?.deploySurface ||
          "";
        appState.modesController?.applySurfacePolicy?.(pubSurface);
        const requestedMode =
          pubSurface === "web"
            ? "browse"
            : pubSurface === "game"
              ? "adventure"
              : initialExplicitMode ||
                readModeFromLocation({ allowNull: true }) ||
                appState.scene?.defaultMode ||
                appState.blueprint?.defaultMode ||
                "adventure";
        await appState.modesController?.setMode?.(requestedMode, { silent: true, instant: true });
      }
    } else if (initialRoomRoute && initialRoomRoute !== "/") {
      const sitemap = await transport.getSitemap().catch(() => null);
      if (sitemap) {
        appState.sitemap = sitemap;
      }
      const rooms = Array.isArray(sitemap?.rooms) ? sitemap.rooms : [];
      const cleanRoute = initialRoomRoute.trim();
      const cleanLower = cleanRoute.toLowerCase();
      const withLeadingSlash = cleanLower.startsWith("/") ? cleanLower : `/${cleanLower}`;
      const stripped = cleanLower.replace(/^\/+/, "");
      const matchedRoom = rooms.find((r) => {
        const rRoute = String(r?.route || "").toLowerCase();
        const rId = String(r?.id || "").toLowerCase();
        return rRoute === cleanLower || rRoute === withLeadingSlash || rId === stripped;
      });
      if (matchedRoom && matchedRoom.id !== appState.scene?.room?.id) {
        await travelToRoom(matchedRoom.id);
      }
    }

    await refreshSitemapAndViews();
    await appState.authController?.init?.().catch(() => null);

    if (readTutorialModeFromLocation() && lockedStandaloneSurface !== "game") {
      void openTutorial();
    } else {
      evaluateWorldSplash({ prefer: "auto" });
    }
  } catch (err) {
    appendTranscriptEntry("[INIT ERROR]", {
      ok: false,
      status: 500,
      messages: [err?.message || "Failed to initialize game transport."],
      diffs: [],
    });
  } finally {
    ensureModesController(initialExplicitMode || "adventure");
    appState.bootReady = true;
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
    const isAuth = Boolean(res?.scene?.flags?.authenticated || session?.authenticated);
    appState.splashController?.syncAuthState?.({
      authenticated: isAuth,
      edgeSessionUser: session?.authenticated ? (session.user || { authenticated: true }) : null,
    });
  }
  return res;
}

window.lslApp = {
  runCommand: executeCommandString,
  runAction: executeStructuredAction,
  travelTo: travelToRoom,
  teleportToWorldRoute,
  selectWorld,
  compileLsl,
  loadCustomWorld,
  formatLsl: (sourceText) =>
    typeof appState.transport?.formatLsl === "function"
      ? appState.transport.formatLsl(sourceText)
      : { ok: true, text: String(sourceText ?? ""), errors: [], error: null },
  syncSessionFlags,
  setGraphicsStyle,
  getGraphicsStyle: () => appState.graphicsStyle,
  setMode: (mode, opts = {}) =>
    appState.modesController?.setMode?.(mode, { instant: true, ...opts }),
  getMode: () => appState.modesController?.getMode?.() || "adventure",
  openMap: openMapModal,
  showSplash,
  resetSplashScreens,
  openTutorial,
  openComputerScreen: (opts = {}) =>
    appState.computerModal?.open?.(appState.scene, appState.blueprint, {
      sitemap: appState.sitemap,
      ...(opts && typeof opts === "object" ? opts : {}),
    }),
  openChatCompanion: () => appState.companionModal?.open?.(),
  openVoteBoard: (opts = {}) => appState.voteBoard?.openDialog?.(opts),
  openUtilityDialog,
  selectUtilityTab: (tabId) => appState.utilityTabs?.selectTab?.(tabId),
  openAdminDialog: () => appState.authController?.openAdminDialog?.(),
  openPosterModal,
  openPosterCustomizer: (thing, opts = {}) =>
    openPosterModal(thing, { customize: true, ...opts }),
  openReader: (thing, opts) => appState.readerModal?.openThing?.(thing, appState.scene, opts),
  openCompose: (opts) => appState.composeModal?.open?.(opts),
  openSearch: (opts) => appState.searchModal?.open?.(opts),
  openVoiceoverRecorder: (opts) => appState.mediaCapture?.openVoiceoverRecorder?.(opts),
  openPhotoCapture: (opts) => appState.mediaCapture?.openPhotoCapture?.(opts),
  getMediaCaptureController: () => appState.mediaCapture,
  renderSiteWithTalMetal: (opts) =>
    typeof globalThis.__lslTalMetalRenderer === "function"
      ? globalThis.__lslTalMetalRenderer(opts)
      : "",
  buildTalMetalContext: (opts) =>
    typeof globalThis.__lslTalMetalContextBuilder === "function"
      ? globalThis.__lslTalMetalContextBuilder(opts)
      : null,
  renderShopTalPage: (tpl, ctx, opts) =>
    typeof globalThis.__lslShopTalRenderer === "function"
      ? globalThis.__lslShopTalRenderer(tpl, ctx, opts)
      : "",
  markdownExcerpt: (md, maxLen) =>
    typeof appState.transport?.markdownExcerpt === "function"
      ? appState.transport.markdownExcerpt(md, maxLen)
      : fallbackMarkdownExcerpt(md, maxLen),
  markdownToc: (md) =>
    typeof appState.transport?.markdownToc === "function"
      ? appState.transport.markdownToc(md)
      : fallbackMarkdownToc(md),
  tokenizeLsl: (sourceText) =>
    typeof appState.transport?.tokenizeLsl === "function"
      ? appState.transport.tokenizeLsl(sourceText)
      : fallbackTokenizeLsl(sourceText),
  isThingReadable: (thingId) =>
    typeof appState.transport?.isThingReadable === "function"
      ? appState.transport.isThingReadable(thingId)
      : null,
  getWorldId: () => getActiveWorldIdFallback(),
  getWorlds: () => appState.worlds,
  getScene: () => appState.scene,
  isBootReady: () => Boolean(appState.bootReady),
  getVocabulary: () => appState.vocabulary,
  getSitemap: () => appState.sitemap,
  getBlueprint: () => appState.blueprint,
  getLastResponse: () => appState.lastResponse,
  getTransport: () => appState.transport,
  getSpeechSlot: () => dom.speechSlot,
  getMusicSlot: () => dom.musicSlot,
  getAuthSlot: () => dom.authSlot,
  getAuthController: () => appState.authController,
  getVaultController: () => appState.vaultController,
  openVault: (opts = {}) => appState.vaultController?.openDialog?.(opts),
  getSpeechController: () => appState.speechController,
  getTrackerController: () => appState.trackerController,
  getSyncController: () => appState.syncController,
  importPublishedState,
  enterStagePortal,
  returnFromStagePortal,
  getPortalReturnStack: () => appState.portalReturnStack.slice(),
  resolveXanaduTransclusion,
  hydrateXanaduTransclusions,
  forkCurrentWorld,
  loadVoiceoverPacksForSite,
  getVoiceoverPacks: () => appState.voiceoverPacks.slice(),
  getVoiceoverPack: () => appState.activeVoiceoverPack || { id: "builtin:heart-v3" },
  setVoiceoverPack,
  fetchPatchesForSite,
  submitPatchForSite,
  mergePatchForSite,
  rollbackPatchForSite,
  exportPatchForSite,
  previewPatchInSandbox,
  getActiveSiteMeta: () => appState.activeSiteMeta,
  announce,
  announceAlert,
  appendTranscriptEntry,
  renderScene,
};

initApp();
