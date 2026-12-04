/**
 * Lefty's CRUD Bar — Sierra AGI/SCI Viewport + SCUMM Verb & Parser Frontend
 */

import { createTransport } from "./transport.js";
import { initSpeechControls } from "./speech.js";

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
};

const appState = {
  transport: null,
  scene: null,
  vocabulary: null,
  lastResponse: null,
  activeVerb: "examine",
  selectedTargetName: "",
  commandHistory: [],
  historyIndex: -1,
  playerPos: { x: 50, y: 82 },
};

const dom = {
  statusRoute: document.getElementById("status-route"),
  statusAuth: document.getElementById("status-auth"),
  statusLedger: document.getElementById("status-ledger"),
  statusHttp: document.getElementById("status-http"),
  statusMode: document.getElementById("status-mode"),
  stageHeading: document.getElementById("stage-heading"),
  roomRouteCaption: document.getElementById("room-route-caption"),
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
  speechSlot: document.getElementById("speech-controls-slot"),
};

function clamp(num, min, max) {
  return Math.min(max, Math.max(min, num));
}

function movePlayerToward(xPercent, yPercent) {
  const px = clamp(Number(xPercent) || 50, 8, 92);
  const py = clamp(Number(yPercent) || 82, 68, 90);
  appState.playerPos = { x: px, y: py };
  dom.playerMarker.style.setProperty("--px", `${px}%`);
  dom.playerMarker.style.setProperty("--py", `${py}%`);
}

function updateSentenceBar() {
  const verbUpper = appState.activeVerb.toUpperCase();
  if (appState.activeVerb === "order") {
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

function renderVerbButtons() {
  const buttons = SCUMM_VERBS.map((verb) => {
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
      if (verb.id === "order") {
        dom.orderDrinkName.focus();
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

  window.dispatchEvent(
    new CustomEvent("lsl:turn", {
      detail: { label: commandLabel, response },
    }),
  );
}

function computeHotspotRect(thing, roomHotspots, fallbackIndex) {
  const staticHs = roomHotspots && roomHotspots[thing.id];
  if (
    staticHs &&
    typeof staticHs.x === "number" &&
    typeof staticHs.y === "number" &&
    typeof staticHs.w === "number" &&
    typeof staticHs.h === "number"
  ) {
    return staticHs;
  }
  // Arranged fallback coordinates along the counter/floor band for dynamically created items (e.g. drink-1).
  const col = fallbackIndex % 4;
  const row = Math.floor(fallbackIndex / 4);
  return {
    x: 36 + col * 13,
    y: 56 + (row % 2) * 14,
    w: 11,
    h: 12,
  };
}

function renderHotspots(scene) {
  const room = scene?.room || {};
  const roomHotspots = room.hotspots || {};
  const roomThings = Array.isArray(scene?.things) ? scene.things : [];
  const buttons = [];

  let fallbackIndex = 0;
  for (const thing of roomThings) {
    const hasStatic = Boolean(roomHotspots[thing.id]);
    const rect = computeHotspotRect(thing, roomHotspots, fallbackIndex);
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

    btn.addEventListener("click", () => {
      movePlayerToward(rect.x + rect.w / 2, rect.y + rect.h);
      handleThingClick(thing);
    });

    buttons.push(btn);
  }

  const exits = room.exits || {};
  const exitLayout = EXIT_HOTSPOTS[room.id] || {};
  const exitEntries = Object.entries(exits);
  exitEntries.forEach(([dir, destId], idx) => {
    const rect = exitLayout[dir] || {
      x: 4 + idx * 14,
      y: 78,
      w: 12,
      h: 14,
      label: `Go ${dir}`,
    };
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

    btn.addEventListener("click", () => {
      movePlayerToward(rect.x + rect.w / 2, rect.y + rect.h);
      executeStructuredAction("go", dir, null, {}, `GO ${dir}`);
    });

    buttons.push(btn);
  });

  dom.hotspotLayer.replaceChildren(...buttons);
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
    btn.addEventListener("click", () => handleThingClick(thing));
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

function renderStatusStrip(scene, response) {
  const route = scene?.room?.route || "/alley";
  const authenticated = Boolean(scene?.flags?.authenticated);
  const allThings = Array.isArray(scene?.allThings) ? scene.allThings : [];
  const guestCount = allThings.filter((t) => t.kind === "guest").length;
  const tabCount = Array.isArray(scene?.relations?.tab) ? scene.relations.tab.length : 0;
  const status = response?.status ?? 200;
  const ok = response ? Boolean(response.ok) : status < 400;

  dom.statusRoute.textContent = `GET ${route}`;
  dom.statusAuth.textContent = `AUTH: ${authenticated}`;
  dom.statusAuth.dataset.auth = String(authenticated);
  dom.statusLedger.textContent = `Guests: ${guestCount} | Tab: ${tabCount}`;
  dom.statusHttp.textContent = `HTTP ${status}`;
  dom.statusHttp.dataset.statusKind = ok ? "ok" : "err";
  dom.statusMode.textContent = appState.transport?.modeLabel || "LOCAL ES6 + IndexedDB";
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

  const room = scene.room || {};
  const backdropFile = room.backdrop || "alley.svg";
  const nextSrc = `./assets/${backdropFile}`;
  if (dom.roomBackdrop.getAttribute("src") !== nextSrc) {
    dom.roomBackdrop.setAttribute("src", nextSrc);
  }
  dom.roomBackdrop.alt = `${room.name || "Room"}: ${room.description || ""}`;
  dom.stageHeading.textContent = room.name || "Room Viewport";
  dom.roomRouteCaption.textContent = room.route || "/";
  document.title = `${room.name || "Room"} — ${scene.title || "Lefty's CRUD Bar"} | Leisure Suit Laravel`;

  renderStatusStrip(scene, response);
  renderHotspots(scene);
  renderInventory(scene);
  renderExits(appState.vocabulary, scene);
  updateSentenceBar();
}

async function executeCommandString(cmdText) {
  const trimmed = String(cmdText || "").trim();
  if (!trimmed || !appState.transport) {
    return null;
  }
  const res = await appState.transport.runCommand(trimmed);
  renderScene(res);
  appendTranscriptEntry(`> ${trimmed}`, res);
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
  return res;
}

function handleThingClick(thing) {
  appState.selectedTargetName = thing.name;
  updateSentenceBar();

  const verb = appState.activeVerb;
  if (verb === "order") {
    const chosenName =
      thing.kind === "drink"
        ? thing.name
        : dom.orderDrinkName.value.trim() || "House Special";
    dom.orderDrinkName.value = chosenName;
    const price = typeof thing.properties?.price === "number" ? thing.properties.price : 10;
    executeStructuredAction(
      "order",
      "drink",
      null,
      { name: chosenName, price },
      `ORDER Drink "${chosenName}"`,
    );
    return;
  }

  if (verb === "go") {
    executeStructuredAction("examine", thing.id, null, {}, `EXAMINE ${thing.name}`);
    return;
  }

  executeStructuredAction(
    verb,
    thing.id,
    null,
    {},
    `${verb.toUpperCase()} ${thing.name}`,
  );
}

function handleSentenceExecute() {
  const verb = appState.activeVerb;
  if (verb === "look") {
    executeStructuredAction("look", null, null, {}, "LOOK");
    return;
  }
  if (verb === "order") {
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

function setupEventListeners() {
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
    movePlayerToward(50, 82);
    dom.transcript.replaceChildren();
    renderScene(res);
    appendTranscriptEntry("[RESET WORLD]", res);
  });

  dom.exportBtn.addEventListener("click", async () => {
    if (!appState.transport) {
      return;
    }
    const data = await appState.transport.exportState();
    const jsonText = JSON.stringify(data, null, 2);
    const blob = new Blob([jsonText], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "leftys-crud-bar-save.json";
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    appendTranscriptEntry("[EXPORT JSON]", {
      ok: true,
      status: 200,
      messages: ["Exported world state JSON download (leftys-crud-bar-save.json)."],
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
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      dom.importError.textContent = "Invalid JSON syntax.";
      return;
    }
    const res = await appState.transport.importState(parsed);
    renderScene(res);
    appendTranscriptEntry("[IMPORT JSON]", res);
    if (res.ok) {
      dom.importDialog.close("import");
    } else {
      dom.importError.textContent = res.messages?.[0] || "Import rejected.";
    }
  });
}

async function initApp() {
  renderVerbButtons();
  updateSentenceBar();
  setupEventListeners();
  initSpeechControls(window.lslApp);

  try {
    const transport = await createTransport();
    appState.transport = transport;
    const initRes = await transport.init();
    renderScene(initRes);
    appendTranscriptEntry(`[INIT ${transport.modeLabel}]`, initRes);
  } catch (err) {
    appendTranscriptEntry("[INIT ERROR]", {
      ok: false,
      status: 500,
      messages: [err?.message || "Failed to initialize game transport."],
      diffs: [],
    });
  }
}

window.lslApp = {
  runCommand: executeCommandString,
  runAction: executeStructuredAction,
  getScene: () => appState.scene,
  getVocabulary: () => appState.vocabulary,
  getLastResponse: () => appState.lastResponse,
  getTransport: () => appState.transport,
  getSpeechSlot: () => dom.speechSlot,
  appendTranscriptEntry,
  renderScene,
};

initApp();
