/**
 * Triple Interface Mode Controller & Barrel:
 *   - Adventure (Canvas 2D SCI Stage + SCUMM Verbs + Parser)
 *   - Browse Site (Multi-page route/wiki reader + Search + Sitemap/TOC sidebar)
 *   - Wizard / Build Site (Template switcher + Live CRUD + Blueprint + .lsl studio)
 */

import {
  VALID_MODES,
  NIGHT_OWL_DINER_STARTER,
  normalizeMode,
  normalizeSurface,
  readModeFromLocation,
  readSurfaceFromLocation,
  readWikiSlugFromLocation,
  readSkuSlugFromLocation,
  writeModeToLocation,
  writeWikiLocation,
  writeSkuLocation,
  isSafeHttpUrl,
  isSafeMailto,
  slugifyText,
} from "./modes/helpers.js";
import {
  renderMarkdown,
  renderMarkdownDom,
  extractWikilinks,
  computeBacklinks,
  slugifyHeadingAnchor,
} from "./modes/markdown.js";

let cachedBrowseModule = null;
let browseLoadPromise = null;
let cachedWizardModule = null;
let wizardLoadPromise = null;

function loadBrowseModule() {
  if (cachedBrowseModule) return Promise.resolve(cachedBrowseModule);
  if (!browseLoadPromise) {
    browseLoadPromise = import("./modes/browse.js").then((mod) => {
      cachedBrowseModule = mod;
      return mod;
    });
  }
  return browseLoadPromise;
}

function loadWizardModule() {
  if (cachedWizardModule) return Promise.resolve(cachedWizardModule);
  if (!wizardLoadPromise) {
    wizardLoadPromise = import("./modes/wizard.js").then((mod) => {
      cachedWizardModule = mod;
      return mod;
    });
  }
  return wizardLoadPromise;
}

export function readStandaloneConfig() {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") {
    return null;
  }
  const el = document.getElementById("lsl-standalone-config");
  const raw = el?.textContent?.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export const MODE_ORDER = ["browse", "adventure", "wizard"];

export {
  VALID_MODES,
  NIGHT_OWL_DINER_STARTER,
  normalizeMode,
  normalizeSurface,
  readModeFromLocation,
  readSurfaceFromLocation,
  readWikiSlugFromLocation,
  readSkuSlugFromLocation,
  writeModeToLocation,
  writeWikiLocation,
  writeSkuLocation,
  isSafeHttpUrl,
  isSafeMailto,
  renderMarkdown,
  renderMarkdownDom,
  extractWikilinks,
  computeBacklinks,
  slugifyHeadingAnchor,
};

export function createModesController(options = {}) {
  const {
    adventureView = null,
    browseView = null,
    browseContentEl = null,
    browseSidebarEl = null,
    wizardView = null,
    pagerEl = null,
    modeButtons = [],
    mapController = null,
    app = null,
    onModeChange = null,
    onWorldSwitch = null,
    onAnnounce = null,
    onWizardRender = null,
    onOpenCompose = null,
  } = options;

  const standaloneConfig = options.standaloneConfig || readStandaloneConfig();
  let activeSurface = normalizeSurface(
    options.initialSurface ?? standaloneConfig?.surface ?? readSurfaceFromLocation(),
  );
  let currentMode = normalizeMode(
    options.initialMode ??
      (activeSurface === "web"
        ? "browse"
        : activeSurface === "game"
          ? "adventure"
          : readModeFromLocation()),
  );
  let programmaticTargetMode = null;
  let programmaticTimer = null;
  let programmaticRafId = null;
  let programmaticScrollGen = 0;
  let maxHistorySeq = 0;
  let historySeq = 0;

  function allocHistorySeq() {
    maxHistorySeq += 1;
    historySeq = maxHistorySeq;
    return historySeq;
  }

  function cloneArticleStack(stack) {
    return Array.isArray(stack) ? stack.map((entry) => ({ ...entry })) : [];
  }

  function clearProgrammaticTimers() {
    if (programmaticTimer) {
      clearTimeout(programmaticTimer);
      programmaticTimer = null;
    }
    if (programmaticRafId !== null && typeof globalThis.cancelAnimationFrame === "function") {
      globalThis.cancelAnimationFrame(programmaticRafId);
      programmaticRafId = null;
    }
  }

  const browseState = {
    scope: null,
    roomFilter: "",
    filterQuery: "",
    selectedThingId: "",
    inlineEdit: false,
    inlineDraftValues: {},
    inlineUnlockHint: null,
    readerStatus: "",
    readerOk: true,
    lastTriggerThingId: "",
    historyDepth: 0,
    articleStack: [],
    directorySeq: 0,
    hasDirectoryBehind: true,
    initialWikiSeeded: false,
    pendingFocusTarget: "",
    feedFilter: "all",
    rssStatus: "",
    rssOk: true,
    rssBusy: false,
    shopState: null,
    shopPack: null,
    shopPackUrl: "",
    shopPackError: "",
  };
  const searchState = {
    query: "",
    kind: "",
    submittedQuery: "",
    submittedKind: "",
    pendingQuery: "",
    pendingKind: "",
    requestSeq: 0,
    active: false,
    hits: [],
    error: "",
    unlockHint: null,
  };
  const wizardState = {
    createKind: "",
    createPrefill: null,
    editThingId: "",
    statusText: "",
    statusOk: true,
    statusCode: 200,
    sourceStatusText: "",
    specWorldKey: "",
    specDraft: null,
    compileErrors: [],
    compileStatusText: "",
    compileStatusOk: true,
    studioTab: "routes",
  };

  function announce(text) {
    if (typeof onAnnounce === "function" && text) {
      onAnnounce(text);
    }
  }

  function updatePaneInert(pane, isActive) {
    if (!pane) return;
    pane.hidden = false;
    pane.inert = !isActive;
    if (typeof pane.setAttribute === "function" && typeof pane.removeAttribute === "function") {
      if (isActive) {
        pane.removeAttribute("inert");
      } else {
        pane.setAttribute("inert", "");
      }
    }
  }

  function updateModeVisibility() {
    if (typeof document !== "undefined" && document.body?.dataset) {
      document.body.dataset.mode = currentMode;
    }
    if (typeof document !== "undefined" && document.documentElement?.dataset) {
      if (activeSurface === "web" || activeSurface === "game") {
        document.documentElement.dataset.surface = activeSurface;
      } else {
        delete document.documentElement.dataset.surface;
      }
    }
    const lockedToWeb = activeSurface === "web";
    const lockedToGame = activeSurface === "game";
    const hideChrome = lockedToWeb || lockedToGame;
    if (typeof document !== "undefined") {
      const switcher = document.querySelector?.(".mode-switcher");
      if (switcher) switcher.hidden = hideChrome;
      const worldSel = document.getElementById?.("world-select");
      if (worldSel) worldSel.hidden = hideChrome;
      const quickBar = document.getElementById?.("quick-worlds-bar");
      if (quickBar && hideChrome) quickBar.hidden = true;
      const voteBtn = document.getElementById?.("vote-board-btn");
      if (voteBtn) voteBtn.hidden = hideChrome;
      const openVotesBtn = document.getElementById?.("open-votes-btn");
      if (openVotesBtn) openVotesBtn.hidden = hideChrome;
      const sponsorLink = document.getElementById?.("header-sponsor-link");
      if (sponsorLink) sponsorLink.hidden = hideChrome;
      const overflowBtn = document.getElementById?.("header-overflow-btn");
      if (overflowBtn) overflowBtn.hidden = hideChrome;
      const stageBrowseBtn = document.getElementById?.("stage-open-browse-btn");
      if (stageBrowseBtn) stageBrowseBtn.hidden = lockedToGame;
      const webNav = document.getElementById?.("surface-web-nav");
      if (webNav) webNav.hidden = !lockedToWeb;
      const gameStrip = document.getElementById?.("surface-game-strip");
      if (gameStrip) gameStrip.hidden = !lockedToGame;
    }
    updatePaneInert(adventureView, currentMode === "adventure" && !lockedToWeb);
    updatePaneInert(browseView, currentMode === "browse" && !lockedToGame);
    updatePaneInert(wizardView, currentMode === "wizard" && !hideChrome);
    for (const btn of modeButtons) {
      if (!btn) continue;
      const btnMode = btn.dataset?.mode;
      const hiddenForSurface =
        (lockedToWeb && btnMode !== "browse") || (lockedToGame && btnMode !== "adventure");
      btn.hidden = hiddenForSurface;
      const isSelected = btnMode === currentMode;
      btn.setAttribute("aria-selected", String(isSelected));
      btn.tabIndex = isSelected ? 0 : -1;
    }
  }

  function applySurfacePolicy(rawSurface) {
    const norm = normalizeSurface(rawSurface);
    activeSurface = norm === "web" || norm === "game" ? norm : "";
    if (activeSurface === "web") {
      currentMode = "browse";
    } else if (activeSurface === "game") {
      currentMode = "adventure";
    }
    updateModeVisibility();
    return activeSurface || "hybrid";
  }

  function syncPagerScroll(mode, { instant = false } = {}) {
    if (!pagerEl || typeof pagerEl.scrollTo !== "function") {
      return;
    }
    const width = Number(pagerEl.clientWidth) || 0;
    if (width <= 0) {
      return;
    }
    const idx = MODE_ORDER.indexOf(mode);
    if (idx < 0) {
      return;
    }
    const targetLeft = idx * width;
    const curLeft = Number(pagerEl.scrollLeft) || 0;
    const wasProgrammatic = programmaticTargetMode !== null;

    clearProgrammaticTimers();

    if (!wasProgrammatic && Math.abs(curLeft - targetLeft) <= 2) {
      return;
    }

    programmaticScrollGen += 1;
    const gen = programmaticScrollGen;
    programmaticTargetMode = mode;
    const nearTarget = Math.abs(curLeft - targetLeft) <= 4;

    if (!instant) {
      if (wasProgrammatic && nearTarget) {
        const nudge =
          targetLeft === 0
            ? 1
            : Math.abs(curLeft - (targetLeft + 1)) < 0.5
              ? targetLeft - 1
              : targetLeft + 1;
        pagerEl.scrollTo({ left: nudge, behavior: "auto" });
      }
      pagerEl.scrollTo({ left: targetLeft, behavior: "auto" });
      if (wasProgrammatic && typeof globalThis.requestAnimationFrame === "function") {
        programmaticRafId = globalThis.requestAnimationFrame(() => {
          programmaticRafId = null;
          if (gen !== programmaticScrollGen || programmaticTargetMode !== mode) {
            return;
          }
          pagerEl.scrollTo({ left: targetLeft, behavior: "auto" });
        });
      }
      const timeoutMs = wasProgrammatic && Math.abs(curLeft - targetLeft) <= 2 ? 200 : 850;
      programmaticTimer = setTimeout(() => {
        if (gen === programmaticScrollGen) {
          programmaticTargetMode = null;
          programmaticTimer = null;
        }
      }, timeoutMs);
    } else {
      if (wasProgrammatic && typeof globalThis.requestAnimationFrame === "function") {
        if (nearTarget) {
          const nudge =
            targetLeft === 0
              ? 1
              : Math.abs(curLeft - (targetLeft + 1)) < 0.5
                ? targetLeft - 1
                : targetLeft + 1;
          pagerEl.scrollTo({ left: nudge, behavior: "auto" });
        }
        pagerEl.scrollTo({ left: targetLeft, behavior: "auto" });
        programmaticRafId = globalThis.requestAnimationFrame(() => {
          programmaticRafId = null;
          if (gen !== programmaticScrollGen || programmaticTargetMode !== mode) {
            return;
          }
          pagerEl.scrollTo({ left: targetLeft, behavior: "instant" });
        });
      } else {
        pagerEl.scrollTo({ left: targetLeft, behavior: "instant" });
      }
      programmaticTimer = setTimeout(() => {
        if (gen === programmaticScrollGen) {
          programmaticTargetMode = null;
          programmaticTimer = null;
        }
      }, 150);
    }
  }

  async function inspectThingInAdventure(thingId, roomId) {
    await setMode("adventure", { silent: true });
    const scene = app?.getScene?.();
    if (roomId && scene?.room?.id !== roomId && typeof app?.travelTo === "function") {
      const travelRes = await app.travelTo(roomId);
      if (!travelRes?.ok) {
        announce(travelRes?.messages?.[0] || "Unable to enter room.");
        return travelRes;
      }
    }
    const resolvedThing = Array.isArray(scene?.allThings)
      ? scene.allThings.find((t) => t.id === thingId)
      : null;
    const label = resolvedThing?.name || thingId;
    if (typeof app?.runAction === "function") {
      return app.runAction("examine", thingId, null, {}, `EXAMINE ${label}`);
    }
    return null;
  }

  function openThingInWizard(thingId) {
    wizardState.editThingId = thingId || "";
    wizardState.statusText = "";
    return setMode("wizard");
  }

  function prefillWizardCreate(kindName, prefill) {
    if (kindName) wizardState.createKind = kindName;
    wizardState.createPrefill = prefill || null;
    wizardState.statusText = "";
    return setMode("wizard");
  }

  function openComposeModal(opts = {}) {
    if (typeof onOpenCompose === "function") {
      return onOpenCompose(opts);
    }
    if (typeof app?.openCompose === "function") {
      return app.openCompose(opts);
    }
    return prefillWizardCreate(opts.kind, opts);
  }

  function openArticle(thingOrId, opts = {}) {
    const scene = app?.getScene?.() || {};
    const authenticated = Boolean(scene?.flags?.authenticated);
    const allThings = Array.isArray(scene.allThings) ? scene.allThings : [];
    const visibleThings = authenticated
      ? allThings
      : allThings.filter((t) => t?.properties?.published !== false);
    const target =
      typeof thingOrId === "string"
        ? visibleThings.find((t) => t.id === thingOrId || t.properties?.slug === thingOrId)
        : thingOrId && (authenticated || thingOrId?.properties?.published !== false)
          ? thingOrId
          : null;
    if (!target) {
      return false;
    }
    const slug = String(target.properties?.slug || target.id);
    const worldId = app?.getWorldId?.() || "";
    browseState.lastTriggerThingId = opts.triggerThingId || browseState.lastTriggerThingId || target.id;
    browseState.selectedThingId = target.id;
    browseState.inlineEdit = Boolean(opts.editMode);
    browseState.inlineDraftValues = {};
    browseState.inlineUnlockHint = null;
    browseState.readerStatus = "";
    browseState.readerOk = true;
    browseState.pendingFocusTarget = "article";
    if (opts.pushHistory !== false) {
      if (browseState.articleStack.at(-1)?.thingId !== target.id) {
        if (browseState.articleStack.length === 0) {
          browseState.hasDirectoryBehind = true;
          browseState.directorySeq = historySeq;
        }
        const seq = allocHistorySeq();
        browseState.articleStack.push({
          thingId: target.id,
          slug,
          depth: browseState.articleStack.length + 1,
          entrySeq: seq,
        });
        browseState.historyDepth = browseState.articleStack.length;
        writeWikiLocation(slug, {
          push: true,
          worldId,
          stateObj: {
            mode: "browse",
            worldId,
            wikiSlug: slug,
            thingId: target.id,
            depth: browseState.historyDepth,
            seq,
            directorySeq: browseState.directorySeq,
            hasDirectoryBehind: browseState.hasDirectoryBehind,
            articleStack: cloneArticleStack(browseState.articleStack),
          },
        });
      }
    }
    renderActiveMode();
    return true;
  }

  function goBackFromArticle() {
    const worldId = app?.getWorldId?.() || "";
    const historyObj = globalThis.window?.history;
    if (browseState.articleStack.length >= 2) {
      const targetEntry = browseState.articleStack[browseState.articleStack.length - 2];
      const delta = targetEntry.entrySeq - historySeq;
      if (delta === -1 && typeof historyObj?.back === "function") {
        historyObj.back();
        return;
      }
      if (delta < -1 && typeof historyObj?.go === "function") {
        historyObj.go(delta);
        return;
      }
      if (delta <= -1 && typeof historyObj?.back === "function") {
        historyObj.back();
        return;
      }
      browseState.articleStack.pop();
      browseState.selectedThingId = targetEntry.thingId;
      browseState.historyDepth = browseState.articleStack.length;
      browseState.inlineEdit = false;
      browseState.inlineDraftValues = {};
      browseState.inlineUnlockHint = null;
      browseState.readerStatus = "";
      browseState.pendingFocusTarget = "article";
      writeWikiLocation(targetEntry.slug, { push: false, worldId });
      renderActiveMode();
      return;
    }

    if (browseState.hasDirectoryBehind) {
      const delta = browseState.directorySeq - historySeq;
      if (delta === -1 && typeof historyObj?.back === "function") {
        historyObj.back();
        return;
      }
      if (delta < -1 && typeof historyObj?.go === "function") {
        historyObj.go(delta);
        return;
      }
      if (delta <= -1 && typeof historyObj?.back === "function") {
        historyObj.back();
        return;
      }
    }

    browseState.selectedThingId = "";
    browseState.inlineEdit = false;
    browseState.inlineDraftValues = {};
    browseState.inlineUnlockHint = null;
    browseState.readerStatus = "";
    browseState.pendingFocusTarget = "index";
    browseState.articleStack = [];
    browseState.historyDepth = 0;
    browseState.hasDirectoryBehind = true;
    const seq = allocHistorySeq();
    browseState.directorySeq = seq;
    writeWikiLocation("", {
      push: true,
      worldId,
      stateObj: {
        mode: "browse",
        worldId,
        wikiSlug: "",
        depth: 0,
        seq,
        directorySeq: seq,
        hasDirectoryBehind: true,
        articleStack: [],
      },
    });
    renderActiveMode();
  }

  const sharedCtx = {
    adventureView,
    browseView,
    browseContentEl,
    browseSidebarEl,
    wizardView,
    mapController,
    app,
    browseState,
    searchState,
    wizardState,
    onWorldSwitch,
    onWizardRender,
    announce,
    setMode,
    inspectThingInAdventure,
    openThingInWizard,
    prefillWizardCreate,
    openComposeModal,
    openArticle,
    goBackFromArticle,
  };

  function renderActiveMode() {
    updateModeVisibility();
    if (currentMode === "browse") {
      if (activeSurface === "game") return null;
      if (cachedBrowseModule) {
        return cachedBrowseModule.renderBrowseView(sharedCtx);
      }
      return loadBrowseModule().then(
        (mod) => {
          if (currentMode === "browse" && activeSurface !== "game") {
            return mod.renderBrowseView(sharedCtx);
          }
          return null;
        },
        (err) => {
          console.error("[modes] Failed to load browse module:", err);
          return null;
        },
      );
    } else if (currentMode === "wizard") {
      if (activeSurface === "game" || activeSurface === "web") return null;
      if (cachedWizardModule) {
        return cachedWizardModule.renderWizardView(sharedCtx);
      }
      return loadWizardModule().then(
        (mod) => {
          if (currentMode === "wizard" && activeSurface !== "game" && activeSurface !== "web") {
            return mod.renderWizardView(sharedCtx);
          }
          return null;
        },
        (err) => {
          console.error("[modes] Failed to load wizard module:", err);
          return null;
        },
      );
    }
    return null;
  }

  function commitModeState(normalized, opts = {}) {
    const prevMode = currentMode;
    currentMode = normalized;
    if (!opts.fromPopstate) {
      const worldId = app?.getWorldId?.() || "";
      const activeThing = browseState.selectedThingId
        ? (app?.getScene?.()?.allThings || []).find((t) => t.id === browseState.selectedThingId)
        : null;
      const activeSlug = browseState.selectedThingId
        ? String(activeThing?.properties?.slug || browseState.selectedThingId)
        : "";
      const hasOpenArticle = Boolean(browseState.selectedThingId && activeSlug);
      const leavingOpenArticle =
        prevMode === "browse" && normalized !== "browse" && hasOpenArticle;
      const returningToOpenArticle =
        prevMode !== "browse" && normalized === "browse" && hasOpenArticle;
      if (leavingOpenArticle || returningToOpenArticle) {
        const seq = allocHistorySeq();
        writeModeToLocation(normalized, {
          push: true,
          ...(returningToOpenArticle ? { wikiSlug: activeSlug } : {}),
          stateObj: {
            mode: normalized,
            worldId,
            ...(returningToOpenArticle
              ? {
                  wikiSlug: activeSlug,
                  thingId: browseState.selectedThingId,
                  depth: browseState.historyDepth,
                }
              : {}),
            seq,
            directorySeq: browseState.directorySeq,
            hasDirectoryBehind: browseState.hasDirectoryBehind,
            articleStack: cloneArticleStack(browseState.articleStack),
          },
        });
      } else {
        const nextWikiSlug =
          normalized === "browse"
            ? hasOpenArticle
              ? activeSlug
              : browseState.initialWikiSeeded
                ? ""
                : undefined
            : undefined;
        writeModeToLocation(normalized, {
          push: false,
          wikiSlug: nextWikiSlug,
          stateObj: {
            mode: normalized,
            worldId,
            ...(hasOpenArticle && normalized === "browse"
              ? {
                  wikiSlug: activeSlug,
                  thingId: browseState.selectedThingId,
                  depth: browseState.historyDepth,
                }
              : {}),
            seq: historySeq,
            directorySeq: browseState.directorySeq,
            hasDirectoryBehind: browseState.hasDirectoryBehind,
            articleStack: cloneArticleStack(browseState.articleStack),
          },
        });
      }
    }
    const renderResult = renderActiveMode();
    if (typeof onModeChange === "function") {
      onModeChange(normalized);
    }
    if (!opts.silent) {
      const label =
        normalized === "browse"
          ? "Web mode"
          : normalized === "wizard"
            ? "Build mode"
            : "Game mode";
      announce(`Switched to ${label}.`);
    }
    return renderResult;
  }

  async function setMode(nextMode, opts = {}) {
    let normalized = normalizeMode(nextMode);
    if (activeSurface === "web") {
      normalized = "browse";
    } else if (activeSurface === "game") {
      normalized = "adventure";
    }
    await commitModeState(normalized, opts);
    if (!opts.fromScroll) {
      const isDesktop =
        typeof globalThis.window?.matchMedia === "function" &&
        globalThis.window.matchMedia("(min-width: 901px)").matches;
      syncPagerScroll(normalized, { instant: Boolean(opts.instant || isDesktop) });
    }
    return normalized;
  }

  function handleSnapCommit(targetPane) {
    if (!targetPane) return;
    const snappedMode = targetPane.dataset?.mode;
    if (!snappedMode || !VALID_MODES.includes(snappedMode)) {
      return;
    }
    if (programmaticTargetMode && snappedMode !== programmaticTargetMode) {
      return;
    }
    if (snappedMode === programmaticTargetMode) {
      programmaticTargetMode = null;
      clearProgrammaticTimers();
    }
    if (snappedMode !== currentMode) {
      commitModeState(snappedMode, { fromScroll: true });
    }
  }

  if (pagerEl && typeof pagerEl.addEventListener === "function") {
    pagerEl.addEventListener("scrollsnapchange", (ev) => {
      handleSnapCommit(ev?.snapTargetInline);
    });
    pagerEl.addEventListener("scrollend", () => {
      if (!programmaticTargetMode) return;
      const idx = MODE_ORDER.indexOf(programmaticTargetMode);
      const width = Number(pagerEl.clientWidth) || 0;
      if (idx >= 0 && width > 0) {
        const targetLeft = idx * width;
        if (Math.abs((Number(pagerEl.scrollLeft) || 0) - targetLeft) <= 2) {
          programmaticTargetMode = null;
          clearProgrammaticTimers();
        }
      }
    });
    const supportsSnapEvents =
      typeof globalThis.HTMLElement === "function" &&
      "onscrollsnapchange" in globalThis.HTMLElement.prototype;
    if (!supportsSnapEvents && typeof globalThis.IntersectionObserver === "function") {
      const observer = new globalThis.IntersectionObserver(
        (entries) => {
          let bestEntry = null;
          for (const entry of entries) {
            if (
              entry.intersectionRatio >= 0.9 &&
              (!bestEntry || entry.intersectionRatio > bestEntry.intersectionRatio)
            ) {
              bestEntry = entry;
            }
          }
          if (bestEntry) {
            handleSnapCommit(bestEntry.target);
          }
        },
        { root: pagerEl, threshold: [0.9, 1.0] },
      );
      for (const pane of [browseView, adventureView, wizardView]) {
        if (pane) observer.observe(pane);
      }
    }
    if (typeof globalThis.ResizeObserver === "function") {
      const ro = new globalThis.ResizeObserver(() => {
        syncPagerScroll(currentMode, { instant: true });
      });
      ro.observe(pagerEl);
    }
  }

  if (typeof globalThis.window?.addEventListener === "function") {
    globalThis.window.addEventListener("popstate", async (ev) => {
      const popState = ev?.state || null;
      const slug = readWikiSlugFromLocation() || popState?.wikiSlug || "";
      const skuSlug = readSkuSlugFromLocation() || popState?.skuSlug || "";
      const urlMode = readModeFromLocation({ allowNull: true });
      const scene = app?.getScene?.() || {};
      const targetMode = normalizeMode(popState?.mode || urlMode || scene?.defaultMode || currentMode);
      const authenticated = Boolean(scene?.flags?.authenticated);
      const allThings = Array.isArray(scene.allThings) ? scene.allThings : [];
      const visibleThings = authenticated
        ? allThings
        : allThings.filter((t) => t?.properties?.published !== false);
      browseState.inlineEdit = false;
      browseState.inlineDraftValues = {};
      browseState.inlineUnlockHint = null;
      browseState.readerStatus = "";
      if (skuSlug) {
        if (!browseState.shopState) {
          browseState.shopState = {
            tab: "shop",
            query: "",
            category: "",
            sort: "featured",
            page: 1,
            pageSize: 24,
            selectedSkuSlug: skuSlug,
            detailQty: 1,
            cartOpen: false,
            orderCustomer: "",
            orderNote: "",
            orderCostCenter: "WORKGROUP-OPS",
            lastOrderId: "",
            statusMessage: "",
            offlineStatus: "",
            offlineBusy: false,
          };
        } else {
          browseState.shopState.tab = "shop";
          browseState.shopState.selectedSkuSlug = skuSlug;
          browseState.shopState.detailQty = 1;
        }
      } else if (browseState.shopState && browseState.shopState.selectedSkuSlug) {
        browseState.shopState.selectedSkuSlug = "";
      }
      if (typeof popState?.seq === "number") {
        historySeq = popState.seq;
        if (historySeq > maxHistorySeq) {
          maxHistorySeq = historySeq;
        }
      }
      if (typeof popState?.directorySeq === "number") {
        browseState.directorySeq = popState.directorySeq;
      }
      if (typeof popState?.hasDirectoryBehind === "boolean") {
        browseState.hasDirectoryBehind = popState.hasDirectoryBehind;
      }
      if (slug) {
        const match = visibleThings.find(
          (t) =>
            t.id === slug ||
            t.properties?.slug === slug ||
            slugifyText(t.properties?.title || t.name) === slug,
        );
        const resolvedThingId = match?.id || "";
        browseState.selectedThingId = resolvedThingId;
        if (Array.isArray(popState?.articleStack) && popState.articleStack.length > 0) {
          browseState.articleStack = cloneArticleStack(popState.articleStack);
        } else if (resolvedThingId) {
          const stackIdx = browseState.articleStack.findIndex(
            (e) => e.thingId === resolvedThingId || e.slug === slug,
          );
          if (stackIdx >= 0) {
            browseState.articleStack = browseState.articleStack.slice(0, stackIdx + 1);
            if (typeof popState?.seq !== "number") {
              historySeq = browseState.articleStack[stackIdx].entrySeq ?? historySeq;
            }
          } else {
            browseState.articleStack = [
              {
                thingId: resolvedThingId,
                slug,
                depth: Number(popState?.depth ?? 0),
                entrySeq: typeof popState?.seq === "number" ? popState.seq : 0,
              },
            ];
          }
        }
        browseState.historyDepth = Math.max(
          0,
          Number(popState?.depth ?? (browseState.articleStack.length || browseState.historyDepth - 1)),
        );
        browseState.pendingFocusTarget = "article";
      } else {
        browseState.selectedThingId = "";
        browseState.articleStack = [];
        browseState.historyDepth = Math.max(0, Number(popState?.depth ?? 0));
        browseState.hasDirectoryBehind = true;
        if (typeof popState?.seq === "number") {
          browseState.directorySeq = popState.seq;
        } else {
          historySeq = browseState.directorySeq;
        }
        browseState.pendingFocusTarget = targetMode === "browse" ? "index" : "";
      }
      if (targetMode !== currentMode) {
        await setMode(targetMode, { silent: true, fromPopstate: true, instant: true });
      } else if (currentMode === "browse" && activeSurface !== "game") {
        await renderActiveMode();
      }
    });
  }

  function resetSearchState(scene = null, blueprint = null) {
    const hadWiki = Boolean(browseState.selectedThingId || readWikiSlugFromLocation());
    const hadSku = Boolean(browseState.shopState?.selectedSkuSlug || readSkuSlugFromLocation());
    searchState.requestSeq = (searchState.requestSeq || 0) + 1;
    searchState.query = "";
    searchState.kind = "";
    searchState.submittedQuery = "";
    searchState.submittedKind = "";
    searchState.pendingQuery = "";
    searchState.pendingKind = "";
    searchState.active = false;
    searchState.hits = [];
    searchState.error = "";
    searchState.unlockHint = null;
    const activeScene = scene || app?.getScene?.() || null;
    const activeBp = blueprint || app?.getBlueprint?.() || null;
    browseState.scope = activeScene?.defaultScope || activeBp?.defaultScope || null;
    browseState.roomFilter = "";
    browseState.filterQuery = "";
    browseState.selectedThingId = "";
    browseState.inlineEdit = false;
    browseState.inlineDraftValues = {};
    browseState.inlineUnlockHint = null;
    browseState.readerStatus = "";
    browseState.historyDepth = 0;
    browseState.articleStack = [];
    browseState.directorySeq = historySeq;
    browseState.hasDirectoryBehind = true;
    browseState.initialWikiSeeded = true;
    browseState.pendingFocusTarget = "";
    browseState.directoryRequested = false;
    browseState.autoOpenedLanding = false;
    browseState.blogTab = "dispatches";
    browseState.showRouteMap = false;
    browseState.wikiTreeFilter = "";
    browseState.categoryFilter = "";
    browseState.feedFilter = "all";
    browseState.shopState = null;
    browseState.shopPack = null;
    browseState.shopPackUrl = "";
    browseState.shopPackError = "";
    if (hadWiki || hadSku) {
      writeModeToLocation(currentMode, {
        push: false,
        wikiSlug: "",
        skuSlug: "",
        stateObj: {
          mode: currentMode,
          worldId: app?.getWorldId?.() || "",
          seq: historySeq,
          directorySeq: browseState.directorySeq,
          hasDirectoryBehind: true,
          articleStack: [],
          skuSlug: "",
        },
      });
    }
    wizardState.createKind = "";
    wizardState.createPrefill = null;
    wizardState.editThingId = "";
    wizardState.statusText = "";
    wizardState.sourceStatusText = "";
    wizardState.specWorldKey = "";
    wizardState.compileErrors = [];
    wizardState.compileStatusText = "";
  }

  const orderedButtons = MODE_ORDER.map((m) =>
    modeButtons.find((b) => b?.dataset?.mode === m),
  ).filter(Boolean);

  for (const btn of modeButtons) {
    if (!btn) continue;
    btn.addEventListener("click", () => {
      const targetMode = btn.dataset?.mode;
      if (targetMode) {
        setMode(targetMode);
      }
    });
    btn.addEventListener("keydown", (ev) => {
      if (!orderedButtons.length) return;
      const curIdx = orderedButtons.indexOf(btn);
      if (curIdx < 0) return;
      let nextIdx = -1;
      if (ev.key === "ArrowRight") nextIdx = (curIdx + 1) % orderedButtons.length;
      else if (ev.key === "ArrowLeft") nextIdx = (curIdx - 1 + orderedButtons.length) % orderedButtons.length;
      else if (ev.key === "Home") nextIdx = 0;
      else if (ev.key === "End") nextIdx = orderedButtons.length - 1;
      if (nextIdx >= 0) {
        ev.preventDefault?.();
        const nextBtn = orderedButtons[nextIdx];
        const nextMode = nextBtn?.dataset?.mode;
        if (nextMode) {
          void setMode(nextMode);
          nextBtn.focus?.();
        }
      }
    });
  }

  updateModeVisibility();

  return {
    getMode: () => currentMode,
    getSurface: () => activeSurface || "hybrid",
    applySurfacePolicy,
    setMode,
    openArticle,
    goBackFromArticle,
    renderActiveMode,
    renderBrowseView: () => {
      if (activeSurface === "game") return null;
      if (cachedBrowseModule) return cachedBrowseModule.renderBrowseView(sharedCtx);
      return loadBrowseModule().then(
        (mod) => mod.renderBrowseView(sharedCtx),
        (err) => {
          console.error("[modes] Failed to load browse module:", err);
          return null;
        },
      );
    },
    renderWizardView: () => {
      if (activeSurface === "game" || activeSurface === "web") return null;
      if (cachedWizardModule) return cachedWizardModule.renderWizardView(sharedCtx);
      return loadWizardModule().then(
        (mod) => mod.renderWizardView(sharedCtx),
        (err) => {
          console.error("[modes] Failed to load wizard module:", err);
          return null;
        },
      );
    },
    resetBrowseToRoom: () => {
      browseState.scope = "room";
      browseState.roomFilter = "";
      browseState.selectedThingId = "";
      browseState.inlineEdit = false;
      browseState.inlineDraftValues = {};
      browseState.inlineUnlockHint = null;
      browseState.readerStatus = "";
    },
    getBrowseState: () => browseState,
    resetSearchState,
  };
}
