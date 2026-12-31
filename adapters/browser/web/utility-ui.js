/**
 * Stage 4 UI helpers:
 * - Accessible ARIA tablist controller for `#utility-dialog` (`World`, `Account`, `Audio & Data`).
 * - Contextual 1-tap room suggestion chips + vocabulary-backed autocomplete for `#parser-suggestions`.
 */

export const UTILITY_TAB_ORDER = Object.freeze(["world", "account", "audio"]);

export function normalizeUtilityTabId(tabId) {
  const raw = String(tabId || "").trim().toLowerCase();
  if (raw === "world" || raw === "display") return "world";
  if (raw === "account" || raw === "auth" || raw === "sync") return "account";
  if (raw === "audio" || raw === "audio-data" || raw === "data" || raw === "music" || raw === "voice") {
    return "audio";
  }
  return "world";
}

export function createUtilityTabsController(options = {}) {
  const {
    tabsEl = null,
    tabs: explicitTabs = null,
    panels: explicitPanels = null,
    doc = typeof document !== "undefined" ? document : null,
    initialTab = "world",
    onChange = null,
  } = options;

  const tabButtons = Array.isArray(explicitTabs)
    ? explicitTabs.filter(Boolean)
    : Array.from(tabsEl?.querySelectorAll?.('[role="tab"][data-utility-tab]') || []);

  const panelEls = Array.isArray(explicitPanels)
    ? explicitPanels.filter(Boolean)
    : Array.from(doc?.querySelectorAll?.('[role="tabpanel"][data-utility-panel]') || []);

  let activeTab = normalizeUtilityTabId(initialTab);

  function getTabId(btn) {
    return normalizeUtilityTabId(
      btn?.dataset?.utilityTab || btn?.getAttribute?.("data-utility-tab") || "world",
    );
  }

  function getPanelId(panel) {
    return normalizeUtilityTabId(
      panel?.dataset?.utilityPanel || panel?.getAttribute?.("data-utility-panel") || "world",
    );
  }

  function selectTab(nextTabId, { focus = false } = {}) {
    const normalized = normalizeUtilityTabId(nextTabId);
    activeTab = normalized;
    let activeBtn = null;

    for (const btn of tabButtons) {
      const isSelected = getTabId(btn) === normalized;
      btn.setAttribute?.("aria-selected", String(isSelected));
      btn.tabIndex = isSelected ? 0 : -1;
      if (isSelected) {
        activeBtn = btn;
      }
    }

    for (const panel of panelEls) {
      panel.hidden = getPanelId(panel) !== normalized;
    }

    if (focus && activeBtn && typeof activeBtn.focus === "function") {
      activeBtn.focus();
    }
    if (typeof onChange === "function") {
      onChange(normalized);
    }
    return normalized;
  }

  function handleKeyDown(event) {
    if (!event || tabButtons.length === 0) return;
    const key = event.key;
    if (key !== "ArrowRight" && key !== "ArrowLeft" && key !== "Home" && key !== "End") {
      return;
    }
    const targetBtn = tabButtons.find((btn) => btn === event.target) ||
      tabButtons.find((btn) => getTabId(btn) === activeTab) ||
      tabButtons[0];
    const currentIndex = Math.max(0, tabButtons.indexOf(targetBtn));
    let nextIndex = currentIndex;

    if (key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % tabButtons.length;
    } else if (key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + tabButtons.length) % tabButtons.length;
    } else if (key === "Home") {
      nextIndex = 0;
    } else if (key === "End") {
      nextIndex = tabButtons.length - 1;
    }

    event.preventDefault?.();
    const nextBtn = tabButtons[nextIndex];
    if (nextBtn) {
      selectTab(getTabId(nextBtn), { focus: true });
    }
  }

  for (const btn of tabButtons) {
    btn.addEventListener?.("click", () => {
      selectTab(getTabId(btn));
    });
  }

  if (tabsEl && typeof tabsEl.addEventListener === "function") {
    tabsEl.addEventListener("keydown", handleKeyDown);
  } else {
    for (const btn of tabButtons) {
      btn.addEventListener?.("keydown", handleKeyDown);
    }
  }

  selectTab(activeTab);

  return {
    selectTab,
    getActiveTab: () => activeTab,
    getTabButtons: () => [...tabButtons],
    getPanels: () => [...panelEls],
  };
}

export function openUtilityDialogWithTabs(options = {}) {
  const {
    dialogEl = null,
    tabsController = null,
    headerOverflowBtn = null,
    audioSectionEl = null,
    audioHeadingEl = null,
    opts = {},
  } = options;

  if (!dialogEl) {
    return null;
  }

  const requestedTab = opts?.tab
    ? normalizeUtilityTabId(opts.tab)
    : opts?.focusSection === "audio"
      ? "audio"
      : opts?.focusSection === "account"
        ? "account"
        : "world";

  tabsController?.selectTab?.(requestedTab);

  if (typeof dialogEl.showModal === "function" && !dialogEl.open) {
    try {
      dialogEl.showModal();
    } catch {
      dialogEl.open = true;
    }
  } else {
    dialogEl.open = true;
  }

  headerOverflowBtn?.setAttribute?.("aria-expanded", "true");

  if (opts?.focusSection === "audio") {
    audioSectionEl?.scrollIntoView?.({ behavior: "auto", block: "start" });
    audioHeadingEl?.focus?.();
  }

  return requestedTab;
}

export function wireUtilitySplashControls(options = {}) {
  const {
    showBtn = null,
    resetBtn = null,
    utilityDialogEl = null,
    onShowSplash = null,
    onResetSplash = null,
  } = options;

  if (showBtn && typeof showBtn.addEventListener === "function") {
    showBtn.addEventListener("click", () => {
      if (utilityDialogEl?.open && typeof utilityDialogEl.close === "function") {
        utilityDialogEl.close();
      }
      onShowSplash?.();
    });
  }

  if (resetBtn && typeof resetBtn.addEventListener === "function") {
    resetBtn.addEventListener("click", () => {
      onResetSplash?.();
    });
  }
}

function extractExitDirections(scene, vocabulary) {
  const dirs = [];
  const seen = new Set();
  const pushDir = (raw) => {
    const clean = String(raw || "").trim();
    const low = clean.toLowerCase();
    if (!clean || seen.has(low)) return;
    seen.add(low);
    dirs.push(clean);
  };
  if (Array.isArray(vocabulary?.exits) && vocabulary.exits.length > 0) {
    for (const ex of vocabulary.exits) {
      pushDir(Array.isArray(ex) ? ex[0] : ex);
    }
  }
  const roomExits = scene?.room?.exits;
  if (roomExits && typeof roomExits === "object") {
    for (const dir of Object.keys(roomExits)) {
      pushDir(dir);
    }
  }
  return dirs;
}

export function buildContextualSuggestions(scene, vocabulary = null) {
  const suggestions = [];
  const seen = new Set();
  const add = (cmd) => {
    const clean = String(cmd || "").trim();
    const low = clean.toLowerCase();
    if (!clean || seen.has(low)) return;
    seen.add(low);
    suggestions.push(clean);
  };

  add("look");

  const roomThings = Array.isArray(scene?.things) ? scene.things : [];
  const firstPortable = roomThings.find(
    (t) => t && (t.portable === true || t.takeable === true) && (t.name || t.id),
  );
  if (firstPortable) {
    add(`take ${firstPortable.name || firstPortable.id}`);
  } else {
    const firstVisible = roomThings.find((t) => t && (t.name || t.id));
    if (firstVisible) {
      add(`examine ${firstVisible.name || firstVisible.id}`);
    }
  }

  const exitDirs = extractExitDirections(scene, vocabulary);
  if (exitDirs.length > 0) {
    add(`go ${exitDirs[0]}`);
  }

  if (suggestions.length < 2) {
    const inv = Array.isArray(scene?.inventory) ? scene.inventory : [];
    const firstInv = inv.find((t) => t && (t.name || t.id));
    if (firstInv) {
      add(`use ${firstInv.name || firstInv.id}`);
    } else {
      add("inventory");
    }
  }

  return suggestions.slice(0, 3);
}

export function buildParserAutocompleteCandidates(scene, vocabulary = null) {
  const candidates = [];
  const seen = new Set();
  const addCmd = (cmd) => {
    const clean = String(cmd || "").trim();
    const low = clean.toLowerCase();
    if (!clean || seen.has(low)) return;
    seen.add(low);
    candidates.push(clean);
  };

  for (const base of ["look", "inventory", "map", "search"]) {
    addCmd(base);
  }
  for (const dir of extractExitDirections(scene, vocabulary)) {
    addCmd(`go ${dir}`);
  }
  const roomThings = Array.isArray(scene?.things) ? scene.things : [];
  for (const t of roomThings.slice(0, 6)) {
    const name = t?.name || t?.id;
    if (!name) continue;
    addCmd(`examine ${name}`);
    if (t?.takeable || t?.portable) addCmd(`take ${name}`);
    addCmd(`use ${name}`);
  }
  const inv = Array.isArray(scene?.inventory) ? scene.inventory : [];
  for (const t of inv.slice(0, 4)) {
    const name = t?.name || t?.id;
    if (name) addCmd(`use ${name}`);
  }

  return candidates;
}

export function renderParserSuggestionChips(options = {}) {
  const {
    containerEl = null,
    autocompleteEl = null,
    inputEl = null,
    scene = null,
    vocabulary = null,
    currentInput = "",
    onRunCommand = null,
    doc = typeof document !== "undefined" ? document : null,
  } = options;

  const candidates = buildParserAutocompleteCandidates(scene, vocabulary);

  if (autocompleteEl && doc) {
    const opts = candidates.map((cmd) => {
      const opt = doc.createElement("option");
      opt.value = cmd;
      opt.textContent = cmd;
      return opt;
    });
    autocompleteEl.replaceChildren(...opts);
  }

  if (!containerEl || !doc) {
    return [];
  }

  const q = String(currentInput || "").trim().toLowerCase();
  const isAutocomplete = q.length > 0;
  const shown = isAutocomplete
    ? candidates.filter((c) => c.toLowerCase().includes(q)).slice(0, 4)
    : buildContextualSuggestions(scene, vocabulary);

  const chips = shown.map((cmd) => {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "action-btn parser-suggestion-chip";
    btn.dataset.command = cmd;
    btn.dataset.suggestionKind = isAutocomplete ? "autocomplete" : "contextual";
    btn.textContent = cmd;
    btn.addEventListener("click", () => {
      if (inputEl && "value" in inputEl) {
        inputEl.value = "";
      }
      if (typeof onRunCommand === "function") {
        void onRunCommand(cmd);
      }
    });
    return btn;
  });

  containerEl.replaceChildren(...chips);
  return shown;
}
