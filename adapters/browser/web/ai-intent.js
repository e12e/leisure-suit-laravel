/**
 * Opt-in Browser WASM Intent Translator Controller (ADR 0027).
 *
 * Strictly translator-only (AGENTS.md Invariant #3):
 *   - Never mutates world state, emits SQL, or bypasses #lang lsl rulebooks.
 *   - Every translated utterance resolves to a bounded 4-field action tuple:
 *       { verb, direct, indirect, name }
 *     validated against the active room's valid-vocabulary before execution.
 *   - Supports BOTH selectable browser WASM backends inside ./ai-worker.js:
 *       * Tier 1A ("ranker"): ~23 MB quantized ONNX sentence-embedding candidate ranker
 *       * Tier 1B ("llm"):    ~105 MB / ~230 MB wllama GBNF-constrained tiny instruct LLM
 */

export const AI_INTENT_STORAGE_KEY = "lsl:ai-intent-mode";

export const AI_INTENT_MODES = Object.freeze([
  {
    id: "off",
    label: "AI: Off (Tier 0)",
    shortLabel: "Strict + Fuzzy",
    sizeLabel: "0 MB",
    description: "Deterministic #lang lsl parser with Tier-0 synonyms and typo tolerance.",
  },
  {
    id: "ranker",
    label: "AI: Fast Ranker (~23 MB)",
    shortLabel: "WASM Ranker",
    sizeLabel: "~23 MB",
    modelId: "Xenova/all-MiniLM-L6-v2",
    description: "Quantized ONNX WASM encoder ranking legal room commands (mobile-friendly).",
  },
  {
    id: "llm-135m",
    label: "AI: Tiny LLM 135M (~105 MB)",
    shortLabel: "WASM LLM 135M",
    sizeLabel: "~105 MB",
    modelId: "bartowski/SmolLM2-135M-Instruct-GGUF/SmolLM2-135M-Instruct-Q4_K_M.gguf",
    description: "wllama WASM tiny instruct LLM with dynamic room-scoped GBNF grammar.",
  },
  {
    id: "llm-360m",
    label: "AI: Tiny LLM 360M (~230 MB)",
    shortLabel: "WASM LLM 360M",
    sizeLabel: "~230 MB",
    modelId: "bartowski/SmolLM2-360M-Instruct-GGUF/SmolLM2-360M-Instruct-Q4_K_M.gguf",
    description: "Higher-accuracy wllama WASM instruct LLM with GBNF grammar constraints.",
  },
]);

const DESTRUCTIVE_VERBS = new Set(["delete", "drop", "teleport"]);
const ALLOWED_INTENT_KEYS = new Set(["verb", "direct", "indirect", "name"]);

const VERB_SYNONYM_HINTS = {
  look: ["look", "around", "room", "describe", "where", "surroundings", "see"],
  examine: ["examine", "inspect", "read", "check", "view", "details", "about", "what"],
  take: ["take", "grab", "pick", "collect", "get", "acquire", "pocket"],
  drop: ["drop", "discard", "put", "leave", "toss", "set"],
  use: ["use", "activate", "open", "unlock", "press", "flash", "show", "drink", "sip", "wear"],
  talk: ["talk", "speak", "ask", "chat", "greet", "hello", "say", "tell"],
  go: ["go", "walk", "head", "move", "enter", "exit", "step", "direction"],
  travel: ["travel", "warp", "map", "visit", "goto"],
  order: ["order", "buy", "pour", "serve", "request"],
  create: ["create", "new", "add", "write", "post", "publish"],
  delete: ["delete", "remove", "erase", "cancel", "trash"],
  search: ["search", "find", "lookup", "query", "filter"],
  inventory: ["inventory", "carrying", "bag", "items", "pockets", "status"],
  help: ["help", "commands", "verbs", "hint", "instructions"],
};

function normalizeVocab(vocab) {
  const v = vocab && typeof vocab === "object" ? vocab : {};
  const verbs = Array.isArray(v.verbs) ? v.verbs.map((x) => String(x).toLowerCase()) : [];
  const visibleThings = Array.isArray(v.visibleThings || v["visible-things"])
    ? (v.visibleThings || v["visible-things"])
    : [];
  const inventory = Array.isArray(v.inventory) ? v.inventory : [];
  const exits = Array.isArray(v.exits) ? v.exits : [];
  const kinds = Array.isArray(v.kinds) ? v.kinds.map((x) => String(x).toLowerCase()) : [];

  const normThing = (entry) => {
    if (Array.isArray(entry)) {
      return {
        id: String(entry[0] || ""),
        name: String(entry[1] || entry[0] || ""),
        kind: String(entry[2] || "thing"),
      };
    }
    return {
      id: String(entry?.id || ""),
      name: String(entry?.name || entry?.id || ""),
      kind: String(entry?.kind || "thing"),
    };
  };

  const normExit = (entry) => {
    if (Array.isArray(entry)) {
      return {
        direction: String(entry[0] || ""),
        roomId: String(entry[1] || ""),
        roomName: String(entry[2] || entry[1] || ""),
      };
    }
    return {
      direction: String(entry?.direction || entry?.dir || ""),
      roomId: String(entry?.roomId || entry?.target || ""),
      roomName: String(entry?.roomName || entry?.name || entry?.roomId || ""),
    };
  };

  return {
    verbs,
    visibleThings: visibleThings.map(normThing).filter((t) => t.id),
    inventory: inventory.map(normThing).filter((t) => t.id),
    exits: exits.map(normExit).filter((e) => e.direction),
    kinds,
  };
}

export function enumerateLegalCandidates(vocab) {
  const nv = normalizeVocab(vocab);
  const verbSet = new Set(nv.verbs);
  const candidates = [];
  const push = (verb, direct, phrase) => {
    if (!verbSet.has(verb)) return;
    candidates.push({ verb, direct, indirect: null, name: null, phrase });
  };

  push("look", null, "look around the room and describe surroundings");
  push("inventory", null, "check inventory and items I am carrying");
  push("help", null, "help list available commands and verbs");

  const seenThingIds = new Set();
  const allThings = [...nv.visibleThings, ...nv.inventory];
  for (const t of allThings) {
    if (seenThingIds.has(t.id)) continue;
    seenThingIds.add(t.id);
    const kindLower = t.kind.toLowerCase();
    const isPerson = kindLower === "person" || kindLower === "guest" || kindLower === "author";
    push("examine", t.id, `examine inspect read look at ${t.name} (${t.kind})`);
    push("use", t.id, `use activate open flash ${t.name}`);
    if (isPerson) {
      push("talk", t.id, `talk speak ask chat with ${t.name}`);
    } else {
      push("take", t.id, `take grab pick up collect ${t.name}`);
    }
  }

  for (const inv of nv.inventory) {
    push("drop", inv.id, `drop put down discard ${inv.name}`);
  }

  for (const ex of nv.exits) {
    push("go", ex.direction, `go walk head ${ex.direction} to ${ex.roomName}`);
  }

  for (const k of nv.kinds) {
    if (k === "thing" || k === "person" || k === "scenery" || k === "content" || k === "map") {
      continue;
    }
    push("create", k, `create add new ${k}`);
    push("order", k, `order buy request ${k}`);
  }

  return candidates;
}

function escapeGbnfLiteral(str) {
  return String(str)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r|\n/g, " ");
}

function gbnfStringUnion(values, includeNull = false) {
  const unique = Array.from(new Set(values.filter(Boolean)));
  const alts = unique.map((v) => `"\\"${escapeGbnfLiteral(v)}\\""`);
  if (includeNull || alts.length === 0) {
    alts.unshift('"null"');
  }
  return alts.join(" | ");
}

export function buildRoomGbnfGrammar(vocab) {
  const nv = normalizeVocab(vocab);
  const directValues = [
    ...nv.visibleThings.map((t) => t.id),
    ...nv.inventory.map((t) => t.id),
    ...nv.exits.map((e) => e.direction),
    ...nv.exits.map((e) => e.roomId),
    ...nv.kinds,
  ];
  const indirectValues = [
    ...nv.visibleThings.map((t) => t.id),
    ...nv.inventory.map((t) => t.id),
  ];

  const verbRule = gbnfStringUnion(nv.verbs.length ? nv.verbs : ["look"], false);
  const directRule = gbnfStringUnion(directValues, true);
  const indirectRule = gbnfStringUnion(indirectValues, true);

  return [
    'root ::= "{" ws "\\"verb\\":" ws verb "," ws "\\"direct\\":" ws direct "," ws "\\"indirect\\":" ws indirect "," ws "\\"name\\":" ws name-val ws "}"',
    `verb ::= ${verbRule}`,
    `direct ::= ${directRule}`,
    `indirect ::= ${indirectRule}`,
    'name-val ::= "null" | "\\"" safe-chars "\\""',
    'safe-chars ::= [a-zA-Z0-9 _.,!?-]{1,64}',
    'ws ::= [ \\t\\n]*',
  ].join("\n");
}

export function buildIntentPrompt(vocab, userText) {
  const nv = normalizeVocab(vocab);
  const visible = nv.visibleThings.map((t) => `${t.id} (${t.name}, ${t.kind})`).join("; ") || "none";
  const inv = nv.inventory.map((t) => `${t.id} (${t.name}, ${t.kind})`).join("; ") || "none";
  const exits = nv.exits.map((e) => `${e.direction} -> ${e.roomId} (${e.roomName})`).join("; ") || "none";
  const kinds = nv.kinds.join(", ") || "none";
  return {
    system:
      'Translate player English into one JSON object {"verb", "direct", "indirect", "name"}. ' +
      `Allowed verbs: ${nv.verbs.join(", ")}. ` +
      `Visible: ${visible}. Inventory: ${inv}. Exits: ${exits}. Kinds: ${kinds}. ` +
      "Output ONLY valid JSON. Use null for unused slots.",
    user: String(userText || "").trim(),
  };
}

export function validateTranslatedIntent(rawObj, vocab) {
  if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) {
    return { ok: false, error: "Intent output must be a JSON object." };
  }
  for (const key of Object.keys(rawObj)) {
    if (!ALLOWED_INTENT_KEYS.has(key)) {
      return { ok: false, error: `Unexpected intent key: ${key}` };
    }
  }
  const nv = normalizeVocab(vocab);
  const verb = typeof rawObj.verb === "string" ? rawObj.verb.trim().toLowerCase() : "";
  if (!verb || !nv.verbs.includes(verb)) {
    return { ok: false, error: `Disallowed verb: ${verb || "(empty)"}` };
  }

  const allowedThingIds = new Set([
    ...nv.visibleThings.map((t) => t.id),
    ...nv.inventory.map((t) => t.id),
  ]);
  const allowedExitDirs = new Set(nv.exits.map((e) => e.direction));
  const allowedExitRooms = new Set(nv.exits.map((e) => e.roomId));
  const allowedKinds = new Set(nv.kinds);

  const normSlot = (val) => {
    if (val === null || val === undefined) return null;
    const s = String(val).trim();
    return s === "" || s.toLowerCase() === "null" ? null : s;
  };

  const direct = normSlot(rawObj.direct);
  const indirect = normSlot(rawObj.indirect);
  const name = normSlot(rawObj.name);

  if (direct !== null) {
    const validDirect =
      verb === "search"
        ? direct.length <= 80 && !/[;<>]/.test(direct)
        : allowedThingIds.has(direct) ||
          allowedExitDirs.has(direct) ||
          allowedExitRooms.has(direct) ||
          allowedKinds.has(direct);
    if (!validDirect) {
      return { ok: false, error: `Target "${direct}" is not in active room vocabulary.` };
    }
  }

  if (indirect !== null && !allowedThingIds.has(indirect)) {
    return { ok: false, error: `Indirect target "${indirect}" is not in active room vocabulary.` };
  }

  if (name !== null && (name.length > 120 || /<script|;--|\bDROP\s+TABLE\b/i.test(name))) {
    return { ok: false, error: "Rejected unsafe or oversized name payload." };
  }

  return {
    ok: true,
    intent: {
      verb,
      direct,
      indirect,
      name,
    },
  };
}

function tokenizeSimple(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function charTrigrams(text) {
  const s = `  ${String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}  `;
  const grams = new Map();
  for (let i = 0; i <= s.length - 3; i += 1) {
    const g = s.slice(i, i + 3);
    grams.set(g, (grams.get(g) || 0) + 1);
  }
  return grams;
}

function cosineMap(a, b) {
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (const [k, va] of a.entries()) {
    magA += va * va;
    const vb = b.get(k);
    if (vb) dot += va * vb;
  }
  for (const vb of b.values()) {
    magB += vb * vb;
  }
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

export function rankCandidatesLexical(userText, candidates) {
  const qTokens = tokenizeSimple(userText);
  const qSet = new Set(qTokens);
  const qGrams = charTrigrams(userText);
  const scored = candidates.map((cand) => {
    const cTokens = tokenizeSimple(cand.phrase);
    const cSet = new Set(cTokens);
    let tokenHits = 0;
    for (const t of qSet) {
      if (cSet.has(t)) tokenHits += 1;
    }
    const verbHints = VERB_SYNONYM_HINTS[cand.verb] || [];
    let verbBoost = 0;
    for (const h of verbHints) {
      if (qSet.has(h)) {
        verbBoost = 0.28;
        break;
      }
    }
    const directTokens = cand.direct ? tokenizeSimple(cand.direct.replace(/-/g, " ")) : [];
    let directBoost = 0;
    for (const dt of directTokens) {
      if (qSet.has(dt) || qTokens.some((qt) => qt.length >= 4 && dt.includes(qt))) {
        directBoost += 0.32;
      }
    }
    const tokenRatio = qSet.size > 0 ? tokenHits / Math.max(qSet.size, 1) : 0;
    const triSim = cosineMap(qGrams, charTrigrams(cand.phrase));
    const score = Math.min(0.99, tokenRatio * 0.45 + triSim * 0.35 + verbBoost + Math.min(0.45, directBoost));
    return { candidate: cand, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

export function isDestructiveIntent(intent) {
  return Boolean(intent && DESTRUCTIVE_VERBS.has(String(intent.verb || "").toLowerCase()));
}

export function formatCanonicalCommand(intent) {
  if (!intent || !intent.verb) return "";
  const parts = [intent.verb];
  if (intent.direct) parts.push(intent.direct);
  if (intent.indirect) parts.push("with", intent.indirect);
  if (intent.name) parts.push(`"${intent.name}"`);
  return parts.join(" ");
}

export function createBrowserIntentController(options = {}) {
  const {
    slotEl = null,
    feedbackEl = null,
    workerFactory = null,
    storage = typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null,
    onConfirmAction = null,
    onAnnounce = null,
  } = options;

  let mode = "off";
  try {
    const saved = storage?.getItem?.(AI_INTENT_STORAGE_KEY);
    if (saved && AI_INTENT_MODES.some((m) => m.id === saved)) {
      mode = saved;
    }
  } catch {
    mode = "off";
  }

  let worker = null;
  let reqSeq = 0;
  let statusText = "";
  const pending = new Map();

  function ensureWorker() {
    if (worker) return worker;
    if (typeof workerFactory === "function") {
      worker = workerFactory();
    } else if (typeof globalThis.Worker === "function") {
      worker = new globalThis.Worker(new URL("./ai-worker.js", import.meta.url), {
        type: "module",
      });
    } else {
      return null;
    }
    worker.onmessage = (ev) => {
      const msg = ev?.data || {};
      if (msg.type === "progress") {
        statusText = msg.message || `Loading ${msg.percent || 0}%...`;
        renderControls();
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) {
          entry.resolve(msg);
        } else {
          entry.reject(new Error(msg.error || "WASM AI worker error."));
        }
      }
    };
    worker.onerror = (err) => {
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(err?.message || "WASM AI worker crashed."));
      }
      pending.clear();
      worker = null;
    };
    return worker;
  }

  function callWorker(payload, timeoutMs = 6000) {
    const w = ensureWorker();
    if (!w) {
      return Promise.reject(new Error("Web Worker unavailable."));
    }
    return new Promise((resolve, reject) => {
      const id = ++reqSeq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("WASM AI inference timed out."));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      w.postMessage({ ...payload, id });
    });
  }

  function showFeedback(text, opts = {}) {
    if (!feedbackEl) return;
    feedbackEl.hidden = !text;
    feedbackEl.replaceChildren();
    if (!text) return;
    const doc = feedbackEl.ownerDocument || document;
    const span = doc.createElement("span");
    span.textContent = text;
    feedbackEl.append(span);
    if (opts.confirmIntent && typeof onConfirmAction === "function") {
      const confirmBtn = doc.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "action-btn primary-btn";
      confirmBtn.textContent = `Confirm: ${formatCanonicalCommand(opts.confirmIntent)}`;
      confirmBtn.addEventListener("click", async () => {
        showFeedback(`Executed: ${formatCanonicalCommand(opts.confirmIntent)}`);
        await onConfirmAction(opts.confirmIntent, opts.rawText || "");
      });
      const cancelBtn = doc.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "action-btn";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", () => {
        showFeedback("");
      });
      feedbackEl.append(confirmBtn, cancelBtn);
    }
  }

  function renderControls() {
    if (!slotEl) return;
    const doc = slotEl.ownerDocument || document;
    slotEl.replaceChildren();

    const select = doc.createElement("select");
    select.id = "ai-intent-mode-select";
    select.className = "ai-intent-select";
    select.setAttribute("aria-label", "Browser WASM AI command translator");
    for (const m of AI_INTENT_MODES) {
      const opt = doc.createElement("option");
      opt.value = m.id;
      opt.textContent = m.label;
      if (m.id === mode) opt.selected = true;
      select.append(opt);
    }
    select.addEventListener("change", () => {
      setMode(select.value);
    });
    slotEl.append(select);

    if (mode !== "off") {
      const clearBtn = doc.createElement("button");
      clearBtn.type = "button";
      clearBtn.id = "ai-intent-clear-cache-btn";
      clearBtn.className = "action-btn";
      clearBtn.title = "Clear cached browser WASM AI model weights";
      clearBtn.textContent = "Clear Cache";
      clearBtn.addEventListener("click", async () => {
        await clearCache();
      });
      slotEl.append(clearBtn);
    }

    if (statusText) {
      const st = doc.createElement("span");
      st.className = "hint-text";
      st.textContent = statusText;
      slotEl.append(st);
    }
  }

  function setMode(nextMode) {
    if (!AI_INTENT_MODES.some((m) => m.id === nextMode)) return;
    mode = nextMode;
    statusText = "";
    try {
      storage?.setItem?.(AI_INTENT_STORAGE_KEY, mode);
    } catch {
      // Ignore storage errors
    }
    renderControls();
    const meta = AI_INTENT_MODES.find((m) => m.id === mode);
    onAnnounce?.(`Command AI set to ${meta?.label || mode}.`);
  }

  async function clearCache() {
    statusText = "Clearing cache...";
    renderControls();
    try {
      if (worker) {
        await callWorker({ type: "clear-cache" }, 4000);
      }
      if (typeof globalThis.caches?.keys === "function") {
        const names = await globalThis.caches.keys();
        for (const n of names) {
          if (n.includes("transformers") || n.includes("wllama") || n.includes("lsl-wasm-ai")) {
            await globalThis.caches.delete(n);
          }
        }
      }
      statusText = "Cache cleared";
    } catch {
      statusText = "Cache cleared";
    }
    renderControls();
    onAnnounce?.("Browser AI model cache cleared.");
  }

  async function translate(rawText, vocab) {
    const trimmed = String(rawText || "").trim();
    if (!trimmed || mode === "off") {
      return { ok: false, skipped: true };
    }
    const candidates = enumerateLegalCandidates(vocab);
    if (candidates.length === 0) {
      return { ok: false, error: "No legal actions available in current room." };
    }

    let rawResult = null;
    let confidence = 0;
    let source = mode;

    try {
      if (mode === "ranker") {
        const resp = await callWorker(
          { type: "rank", text: trimmed, candidates },
          5500,
        );
        rawResult = resp.intent;
        confidence = Number(resp.confidence || 0);
        source = resp.source || "wasm-ranker";
      } else if (mode === "llm-135m" || mode === "llm-360m") {
        const grammar = buildRoomGbnfGrammar(vocab);
        const prompt = buildIntentPrompt(vocab, trimmed);
        const meta = AI_INTENT_MODES.find((m) => m.id === mode);
        const resp = await callWorker(
          {
            type: "generate",
            text: trimmed,
            modelId: meta?.modelId,
            grammar,
            prompt,
            candidates,
          },
          8000,
        );
        rawResult = resp.intent;
        confidence = Number(resp.confidence || 0.78);
        source = resp.source || "wasm-llm";
      }
    } catch {
      // Graceful fallback to deterministic lexical candidate ranker
      const ranked = rankCandidatesLexical(trimmed, candidates);
      if (ranked.length > 0 && ranked[0].score >= 0.42) {
        rawResult = {
          verb: ranked[0].candidate.verb,
          direct: ranked[0].candidate.direct,
          indirect: null,
          name: null,
        };
        confidence = ranked[0].score;
        source = "lexical-fallback";
      }
    }

    if (!rawResult) {
      return { ok: false, error: "Could not map input to a legal room action." };
    }

    const validated = validateTranslatedIntent(rawResult, vocab);
    if (!validated.ok) {
      return { ok: false, error: validated.error };
    }

    const needsConfirmation = isDestructiveIntent(validated.intent) && confidence < 0.85;
    return {
      ok: true,
      intent: validated.intent,
      canonical: formatCanonicalCommand(validated.intent),
      confidence,
      source,
      needsConfirmation,
    };
  }

  renderControls();

  return {
    getMode: () => mode,
    setMode,
    translate,
    clearCache,
    showFeedback,
    destroy: () => {
      if (worker) {
        worker.terminate?.();
        worker = null;
      }
    },
  };
}
