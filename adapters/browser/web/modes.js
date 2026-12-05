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
  readModeFromLocation,
  writeModeToLocation,
  isSafeHttpUrl,
  isSafeMailto,
} from "./modes/helpers.js";
import { renderBrowseView } from "./modes/browse.js";
import { renderWizardView } from "./modes/wizard.js";
import {
  renderMarkdown,
  renderMarkdownDom,
  extractWikilinks,
  computeBacklinks,
} from "./modes/markdown.js";

export {
  VALID_MODES,
  NIGHT_OWL_DINER_STARTER,
  normalizeMode,
  readModeFromLocation,
  writeModeToLocation,
  isSafeHttpUrl,
  isSafeMailto,
  renderMarkdown,
  renderMarkdownDom,
  extractWikilinks,
  computeBacklinks,
};

export function createModesController(options = {}) {
  const {
    adventureView = null,
    browseView = null,
    browseContentEl = null,
    browseSidebarEl = null,
    wizardView = null,
    modeButtons = [],
    mapController = null,
    app = null,
    onModeChange = null,
    onWorldSwitch = null,
    onAnnounce = null,
    onWizardRender = null,
  } = options;

  let currentMode = normalizeMode(options.initialMode ?? readModeFromLocation());
  const browseState = {
    scope: "room",
    selectedThingId: "",
    inlineEdit: false,
    readerStatus: "",
    readerOk: true,
  };
  const searchState = {
    query: "",
    kind: "",
    active: false,
    hits: [],
    error: "",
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
    specDraft: "",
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

  function updateModeVisibility() {
    if (adventureView) {
      adventureView.hidden = currentMode !== "adventure";
    }
    if (browseView) {
      browseView.hidden = currentMode !== "browse";
    }
    if (wizardView) {
      wizardView.hidden = currentMode !== "wizard";
    }
    for (const btn of modeButtons) {
      if (!btn) continue;
      const btnMode = btn.dataset?.mode;
      btn.setAttribute("aria-pressed", String(btnMode === currentMode));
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
  };

  function renderActiveMode() {
    updateModeVisibility();
    if (currentMode === "browse") {
      renderBrowseView(sharedCtx);
    } else if (currentMode === "wizard") {
      renderWizardView(sharedCtx);
    }
  }

  async function setMode(nextMode, opts = {}) {
    const normalized = normalizeMode(nextMode);
    currentMode = normalized;
    writeModeToLocation(normalized);
    renderActiveMode();
    if (typeof onModeChange === "function") {
      onModeChange(normalized);
    }
    if (!opts.silent) {
      const label =
        normalized === "browse"
          ? "Browse Site mode"
          : normalized === "wizard"
            ? "Wizard / Build Site mode"
            : "Adventure mode";
      announce(`Switched to ${label}.`);
    }
    return normalized;
  }

  function resetSearchState() {
    searchState.query = "";
    searchState.kind = "";
    searchState.active = false;
    searchState.hits = [];
    searchState.error = "";
    browseState.scope = "room";
    browseState.selectedThingId = "";
    browseState.inlineEdit = false;
    browseState.readerStatus = "";
    wizardState.createKind = "";
    wizardState.createPrefill = null;
    wizardState.editThingId = "";
    wizardState.statusText = "";
    wizardState.sourceStatusText = "";
    wizardState.specWorldKey = "";
    wizardState.compileErrors = [];
    wizardState.compileStatusText = "";
  }

  for (const btn of modeButtons) {
    if (!btn) continue;
    btn.addEventListener("click", () => {
      const targetMode = btn.dataset?.mode;
      if (targetMode) {
        setMode(targetMode);
      }
    });
  }

  updateModeVisibility();

  return {
    getMode: () => currentMode,
    setMode,
    renderActiveMode,
    renderBrowseView: () => renderBrowseView(sharedCtx),
    renderWizardView: () => renderWizardView(sharedCtx),
    resetSearchState,
  };
}
