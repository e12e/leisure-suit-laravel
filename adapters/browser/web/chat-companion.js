/**
 * Conversational AI Chat Companion Controller & Pure Translator/Advisor Helpers.
 *
 * Architectural Invariant #3 & ADR 0017:
 * - Strictly translator/advisor-only: outputs are validated against active
 *   vocabulary/canonical verbs and executed solely via deterministic
 *   onExecuteAction / onRunCommand callbacks.
 * - Zero hardcoded showcase worldIds, roomIds, or entityIds.
 * - Zero HTML string injection sinks (strict DOM APIs only).
 * - Strictly relative ./api/ai/chat-turn paths (zero root-absolute paths).
 */

import { installDialogLightDismiss } from "./modes/helpers.js";

export const CANONICAL_COMPANION_VERBS = Object.freeze([
  "look",
  "examine",
  "go",
  "travel",
  "take",
  "drop",
  "use",
  "talk",
  "order",
  "create",
  "delete",
  "update",
  "read",
  "edit",
  "search",
  "inventory",
  "help",
]);

export const MAX_USER_TEXT_CHARS = 1200;
export const MAX_COMPANION_PROMPT_CHARS = 1200;
export const MAX_HISTORY_TURNS = 10;
export const MAX_HISTORY_TURN_CHARS = 600;
export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434/api/chat";
export const DEFAULT_OLLAMA_MODEL = "qwen3:4b";

const VERB_TOKEN_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function clampText(raw, maxLen) {
  if (typeof raw !== "string") return "";
  return raw.trim().slice(0, maxLen);
}

function cleanSingleLine(raw, maxLen = 200) {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\r\n\0\t]+/g, " ").trim().slice(0, maxLen);
}

export function isAllowedOllamaUrl(rawUrl) {
  const text = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!text) return false;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function normalizeThingList(rawList, maxItems = 64) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const item of rawList.slice(0, maxItems)) {
    if (Array.isArray(item) && item.length >= 1) {
      const id = cleanSingleLine(String(item[0] ?? ""), 80);
      const name = cleanSingleLine(String(item[1] ?? id), 120);
      const kind = cleanSingleLine(String(item[2] ?? "thing"), 60);
      if (id) out.push([id, name || id, kind || "thing"]);
    } else if (item && typeof item === "object") {
      const id = cleanSingleLine(String(item.id ?? ""), 80);
      const name = cleanSingleLine(String(item.name ?? item.title ?? id), 120);
      const kind = cleanSingleLine(String(item.kind ?? "thing"), 60);
      if (id) out.push([id, name || id, kind || "thing"]);
    }
  }
  return out;
}

function normalizeExitList(rawList, maxItems = 32) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const item of rawList.slice(0, maxItems)) {
    if (Array.isArray(item) && item.length >= 1) {
      const dir = cleanSingleLine(String(item[0] ?? ""), 40);
      const target = cleanSingleLine(String(item[1] ?? ""), 80);
      const label = cleanSingleLine(String(item[2] ?? target), 120);
      if (dir) out.push([dir, target, label || target]);
    } else if (item && typeof item === "object") {
      const dir = cleanSingleLine(String(item.direction ?? item.dir ?? ""), 40);
      const target = cleanSingleLine(String(item.targetId ?? item.to ?? ""), 80);
      const label = cleanSingleLine(String(item.name ?? item.label ?? target), 120);
      if (dir) out.push([dir, target, label || target]);
    }
  }
  return out;
}

export function normalizeVocabulary(rawVocab) {
  const src = rawVocab && typeof rawVocab === "object" && !Array.isArray(rawVocab) ? rawVocab : {};
  const rawVerbs = Array.isArray(src.verbs) ? src.verbs : [];
  const verbs = [];
  const seenVerbs = new Set();
  for (const v of rawVerbs.slice(0, 64)) {
    const clean = typeof v === "string" ? v.trim().toLowerCase() : "";
    if (clean && VERB_TOKEN_RE.test(clean) && !seenVerbs.has(clean)) {
      seenVerbs.add(clean);
      verbs.push(clean);
    }
  }

  const visibleThings = normalizeThingList(src.visibleThings ?? src["visible-things"]);
  const inventory = normalizeThingList(src.inventory);
  const exits = normalizeExitList(src.exits);
  const rawKinds = Array.isArray(src.kinds) ? src.kinds : [];
  const kinds = [];
  const seenKinds = new Set();
  for (const k of rawKinds.slice(0, 48)) {
    const clean = typeof k === "string" ? cleanSingleLine(k, 60) : "";
    if (clean && !seenKinds.has(clean)) {
      seenKinds.add(clean);
      kinds.push(clean);
    }
  }

  return { verbs, visibleThings, inventory, exits, kinds };
}

function deriveVocabFromScene(scene) {
  if (!scene || typeof scene !== "object") return {};
  return {
    verbs: Array.isArray(scene.vocabulary?.verbs) ? scene.vocabulary.verbs : [],
    visibleThings: Array.isArray(scene.things) ? scene.things : [],
    inventory: Array.isArray(scene.inventory) ? scene.inventory : [],
    exits: Array.isArray(scene.exits) ? scene.exits : [],
    kinds: scene.kinds && typeof scene.kinds === "object" ? Object.keys(scene.kinds) : [],
  };
}

export function buildCompanionContext({
  scene = null,
  vocabulary = null,
  worldTitle = "",
  roomName = "",
  companionPrompt = "",
  userText = "",
  history = [],
} = {}) {
  const safeScene = scene && typeof scene === "object" ? scene : {};
  const resolvedWorldTitle = cleanSingleLine(
    worldTitle || safeScene.title || safeScene.worldTitle || "Current World",
    200,
  );
  const resolvedRoomName = cleanSingleLine(
    roomName || safeScene.room?.name || safeScene.roomName || safeScene.room?.id || "",
    200,
  );
  const roomDescription = clampText(safeScene.room?.description || "", 400);
  const resolvedCompanionPrompt = clampText(
    companionPrompt || safeScene.companionPrompt || "",
    MAX_COMPANION_PROMPT_CHARS,
  );
  const normalizedVocab = normalizeVocabulary(
    vocabulary || safeScene.vocabulary || deriveVocabFromScene(safeScene),
  );

  const rawHistory = Array.isArray(history) ? history.slice(-MAX_HISTORY_TURNS) : [];
  const boundedHistory = [];
  for (const item of rawHistory) {
    if (!item || typeof item !== "object") continue;
    const role = item.role === "assistant" || item.role === "model" ? "assistant" : "user";
    const text = clampText(String(item.text ?? item.content ?? ""), MAX_HISTORY_TURN_CHARS);
    if (text) {
      boundedHistory.push({ role, text });
    }
  }

  return {
    worldTitle: resolvedWorldTitle || "Current World",
    roomName: resolvedRoomName,
    roomDescription,
    companionPrompt: resolvedCompanionPrompt,
    vocabulary: normalizedVocab,
    history: boundedHistory,
    userText: clampText(userText, MAX_USER_TEXT_CHARS),
  };
}

export function buildCompanionSystemPrompt(context) {
  const ctx = context && typeof context === "object" ? context : buildCompanionContext();
  const vocab = normalizeVocabulary(ctx.vocabulary);
  const allowedVerbs = vocab.verbs.length > 0 ? vocab.verbs : [...CANONICAL_COMPANION_VERBS];
  const formatEntries = (entries) =>
    entries.length === 0
      ? "none"
      : entries.map(([id, name, kind]) => `${id} (${name}, ${kind})`).join("; ");
  const formatExits = (entries) =>
    entries.length === 0
      ? "none"
      : entries.map(([dir, target, label]) => `${dir} -> ${target} (${label})`).join("; ");

  const lines = [
    `You are an advisory companion and natural-language command translator for the #lang lsl world "${ctx.worldTitle}".`,
    "Strict invariants:",
    "- You are translator/advisor-only. Never emit SQL, JavaScript, HTML, or state mutations.",
    "- Never claim to bypass Before/Check rulebooks or authentication locks.",
    "- Output ONLY a single valid JSON object with exact keys: \"reply\", \"proposedAction\", \"confidence\".",
    "- \"reply\": concise helpful response string.",
    `- "proposedAction": either null or {"verb": string, "direct": string|null, "indirect": string|null, "commandText": string}.`,
    `- "proposedAction.verb" MUST be strictly one of: ${allowedVerbs.join(", ")}.`,
    "- Set \"proposedAction\" to null when the user is asking a question that does not need an in-world command.",
    "- \"confidence\": number between 0 and 1.",
  ];
  if (ctx.companionPrompt) {
    lines.push(`World Companion Persona: ${ctx.companionPrompt}`);
  }
  lines.push("Active World Context:");
  lines.push(`- Room: ${ctx.roomName || "unknown"}`);
  if (ctx.roomDescription) {
    lines.push(`- Room description: ${ctx.roomDescription}`);
  }
  lines.push(`- Allowed verbs: ${allowedVerbs.join(", ")}`);
  lines.push(`- Visible things: ${formatEntries(vocab.visibleThings)}`);
  lines.push(`- Inventory: ${formatEntries(vocab.inventory)}`);
  lines.push(`- Exits: ${formatExits(vocab.exits)}`);
  lines.push(`- Kinds: ${vocab.kinds.length > 0 ? vocab.kinds.join(", ") : "none"}`);
  return lines.join("\n");
}

export function validateProposedAction(rawAction, vocabulary = null) {
  if (!rawAction || typeof rawAction !== "object" || Array.isArray(rawAction)) {
    return null;
  }
  const verb = typeof rawAction.verb === "string" ? rawAction.verb.trim().toLowerCase() : "";
  if (!verb || !VERB_TOKEN_RE.test(verb)) {
    return null;
  }

  const normVocab = normalizeVocabulary(vocabulary);
  const allowedVerbs =
    normVocab.verbs.length > 0 ? new Set(normVocab.verbs) : new Set(CANONICAL_COMPANION_VERBS);
  if (!allowedVerbs.has(verb)) {
    return null;
  }

  const direct =
    typeof rawAction.direct === "string" && rawAction.direct.trim()
      ? cleanSingleLine(rawAction.direct, 160)
      : null;
  const indirect =
    typeof rawAction.indirect === "string" && rawAction.indirect.trim()
      ? cleanSingleLine(rawAction.indirect, 160)
      : null;

  const fallbackCommand = [verb, direct, indirect].filter(Boolean).join(" ");
  let commandText =
    typeof rawAction.commandText === "string" && rawAction.commandText.trim()
      ? cleanSingleLine(rawAction.commandText, 200)
      : fallbackCommand;

  const leadingWord = commandText.split(/\s+/)[0]?.toLowerCase() || "";
  if (leadingWord !== verb) {
    commandText = fallbackCommand;
  }

  return {
    verb,
    direct,
    indirect,
    commandText,
  };
}

function tryParseJsonCandidate(rawText) {
  if (rawText && typeof rawText === "object" && !Array.isArray(rawText)) {
    return rawText;
  }
  const trimmed = typeof rawText === "string" ? rawText.trim() : "";
  if (!trimmed) return null;

  const stripped = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    const parsed = JSON.parse(stripped);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Attempt balanced-brace JSON extraction below
  }

  const firstBrace = stripped.indexOf("{");
  const lastBrace = stripped.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(stripped.slice(firstBrace, lastBrace + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function parseCompanionModelOutput(rawOutput, vocabulary = null) {
  const obj = tryParseJsonCandidate(rawOutput);
  if (obj) {
    const proposedAction = validateProposedAction(obj.proposedAction, vocabulary);
    let reply = typeof obj.reply === "string" ? obj.reply.trim().slice(0, 2000) : "";
    if (!reply) {
      reply = proposedAction
        ? `Suggested action: ${proposedAction.commandText}`
        : "No reply returned.";
    }
    const rawConf = Number(obj.confidence);
    const confidence = Number.isFinite(rawConf) ? Math.max(0, Math.min(1, rawConf)) : null;
    return {
      reply,
      proposedAction,
      confidence,
      validJson: true,
    };
  }

  const plainReply =
    typeof rawOutput === "string" ? rawOutput.trim().slice(0, 2000) : "";
  return {
    reply: plainReply || "No reply returned.",
    proposedAction: null,
    confidence: null,
    validJson: false,
  };
}

function getGeminiNanoApi(globalObj = globalThis) {
  if (!globalObj || typeof globalObj !== "object") return null;
  if (globalObj.LanguageModel && typeof globalObj.LanguageModel.create === "function") {
    return { kind: "standard", api: globalObj.LanguageModel };
  }
  if (
    globalObj.ai?.languageModel &&
    typeof globalObj.ai.languageModel.create === "function"
  ) {
    return { kind: "legacy", api: globalObj.ai.languageModel };
  }
  return null;
}

async function checkGeminiNanoAvailability(globalObj = globalThis) {
  const detected = getGeminiNanoApi(globalObj);
  if (!detected) {
    return {
      available: false,
      statusText:
        "Browser Gemini Nano (LanguageModel) is unavailable in this browser. Select Edge BYOK or Local Ollama.",
    };
  }
  try {
    if (typeof detected.api.availability === "function") {
      const status = await detected.api.availability();
      if (status === "unavailable" || status === "no") {
        return {
          available: false,
          statusText: `Browser Gemini Nano reported unavailable (${status}).`,
        };
      }
      return { available: true, statusText: `Browser Gemini Nano (${status}).` };
    }
    if (typeof detected.api.capabilities === "function") {
      const caps = await detected.api.capabilities();
      const avail = caps?.available || "readily";
      if (avail === "no" || avail === "unavailable") {
        return {
          available: false,
          statusText: `Browser Gemini Nano reported unavailable (${avail}).`,
        };
      }
      return { available: true, statusText: `Browser Gemini Nano (${avail}).` };
    }
    return { available: true, statusText: "Browser Gemini Nano ready." };
  } catch (err) {
    return {
      available: false,
      statusText: err?.message || "Browser Gemini Nano check failed.",
    };
  }
}

export function createChatCompanionController({
  dialogEl = null,
  titleEl = null,
  bodyEl = null,
  closeBtnEl = null,
  getScene = null,
  getVocabulary = null,
  onExecuteAction = null,
  onRunCommand = null,
  onSpeakReply = null,
  onAnnounce = null,
  fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
  edgeAvailable = true,
  doc = null,
  globalObj = globalThis,
  defaultProvider = "",
  ollamaUrl = DEFAULT_OLLAMA_URL,
  ollamaModel = DEFAULT_OLLAMA_MODEL,
} = {}) {
  function isEdgeSupported() {
    return typeof edgeAvailable === "function" ? Boolean(edgeAvailable()) : Boolean(edgeAvailable);
  }

  const initialProvider =
    defaultProvider === "edge" || defaultProvider === "gemini-nano" || defaultProvider === "ollama"
      ? defaultProvider
      : isEdgeSupported()
        ? "edge"
        : getGeminiNanoApi(globalObj)
          ? "gemini-nano"
          : "ollama";

  const state = {
    provider: initialProvider,
    edgeProvider: "gemini",
    ollamaUrl: String(ollamaUrl || DEFAULT_OLLAMA_URL),
    ollamaModel: String(ollamaModel || DEFAULT_OLLAMA_MODEL),
    autoRun: false,
    busy: false,
    draftText: "",
    statusText: "",
    statusOk: true,
    nanoAvailability: null,
    messages: [],
  };

  let initialized = false;
  let nanoSession = null;

  function resolveDoc() {
    return doc || bodyEl?.ownerDocument || dialogEl?.ownerDocument || globalThis.document || null;
  }

  function announce(msg) {
    if (typeof onAnnounce === "function" && msg) {
      onAnnounce(msg);
    }
  }

  function setStatus(text, ok = true) {
    state.statusText = String(text || "");
    state.statusOk = Boolean(ok);
  }

  function getActiveVocabulary(scene) {
    const rawVocab =
      typeof getVocabulary === "function"
        ? getVocabulary()
        : scene?.vocabulary || deriveVocabFromScene(scene);
    return normalizeVocabulary(rawVocab);
  }

  async function executeProposal(proposal) {
    const scene = typeof getScene === "function" ? getScene() || {} : {};
    const vocab = getActiveVocabulary(scene);
    const valid = validateProposedAction(proposal, vocab);
    if (!valid) {
      setStatus("Proposed action rejected by vocabulary guard.", false);
      render();
      return { ok: false, error: "Proposed action rejected by vocabulary guard." };
    }

    let res = null;
    try {
      if (typeof onExecuteAction === "function") {
        res = await onExecuteAction(
          valid.verb,
          valid.direct,
          valid.indirect,
          {},
          valid.commandText,
        );
      } else if (typeof onRunCommand === "function") {
        res = await onRunCommand(valid.commandText);
      } else {
        setStatus("No deterministic action executor is configured.", false);
        render();
        return { ok: false, error: "No deterministic action executor is configured." };
      }
    } catch (err) {
      const errMsg = err?.message || "Action execution failed.";
      setStatus(errMsg, false);
      render();
      return { ok: false, error: errMsg };
    }

    const resultMessages = Array.isArray(res?.messages) ? res.messages.filter(Boolean) : [];
    const summary =
      resultMessages.length > 0
        ? resultMessages.join(" ")
        : res?.ok === false
          ? `Action rejected (${valid.commandText}).`
          : `Executed: ${valid.commandText}`;
    setStatus(summary, res?.ok !== false);
    announce(summary);
    render();
    return res || { ok: true, commandText: valid.commandText };
  }

  async function runEdgeTurn(ctx) {
    if (!isEdgeSupported()) {
      return {
        ok: false,
        error: "Edge BYOK requires an authenticated Edge Worker host. Choose Gemini Nano or Local Ollama.",
      };
    }
    if (typeof fetchImpl !== "function") {
      return { ok: false, error: "Fetch API unavailable." };
    }

    let res;
    try {
      res = await fetchImpl("./api/ai/chat-turn", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          provider: state.edgeProvider,
          userText: ctx.userText,
          worldTitle: ctx.worldTitle,
          roomName: ctx.roomName,
          companionPrompt: ctx.companionPrompt,
          vocabulary: ctx.vocabulary,
          history: ctx.history,
        }),
      });
    } catch (err) {
      return { ok: false, error: err?.message || "Edge chat request failed." };
    }

    let payload = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }

    if (!res.ok || !payload?.ok) {
      return {
        ok: false,
        error: payload?.error || `Edge chat request failed (HTTP ${res.status || 0}).`,
      };
    }

    const parsed = parseCompanionModelOutput(
      {
        reply: payload.reply,
        proposedAction: payload.proposedAction ?? null,
        confidence: payload.confidence ?? null,
      },
      ctx.vocabulary,
    );
    return {
      ok: true,
      reply: parsed.reply,
      proposedAction: parsed.proposedAction,
      confidence: parsed.confidence,
    };
  }

  async function runGeminiNanoTurn(ctx) {
    const avail = await checkGeminiNanoAvailability(globalObj);
    state.nanoAvailability = avail;
    if (!avail.available) {
      return { ok: false, error: avail.statusText };
    }

    const detected = getGeminiNanoApi(globalObj);
    const systemPrompt = buildCompanionSystemPrompt(ctx);
    try {
      if (nanoSession && typeof nanoSession.destroy === "function") {
        nanoSession.destroy();
      }
      nanoSession = null;

      if (detected.kind === "standard") {
        nanoSession = await detected.api.create({
          initialPrompts: [{ role: "system", content: systemPrompt }],
        });
      } else {
        nanoSession = await detected.api.create({ systemPrompt });
      }

      const historyPrefix =
        ctx.history.length > 0
          ? `Recent turns:\n${ctx.history.map((h) => `${h.role}: ${h.text}`).join("\n")}\n\n`
          : "";
      const rawReply = await nanoSession.prompt(`${historyPrefix}User: ${ctx.userText}`);
      const parsed = parseCompanionModelOutput(rawReply, ctx.vocabulary);
      return {
        ok: true,
        reply: parsed.reply,
        proposedAction: parsed.proposedAction,
        confidence: parsed.confidence,
      };
    } catch (err) {
      return {
        ok: false,
        error: err?.message || "Browser Gemini Nano prompt failed.",
      };
    }
  }

  async function runOllamaTurn(ctx) {
    const endpoint = String(state.ollamaUrl || "").trim() || DEFAULT_OLLAMA_URL;
    if (!isAllowedOllamaUrl(endpoint)) {
      return {
        ok: false,
        error:
          "Blocked Ollama URL: only loopback hosts (127.0.0.1, localhost, [::1]) are permitted.",
      };
    }
    if (typeof fetchImpl !== "function") {
      return { ok: false, error: "Fetch API unavailable." };
    }

    const systemPrompt = buildCompanionSystemPrompt(ctx);
    const model = String(state.ollamaModel || "").trim() || DEFAULT_OLLAMA_MODEL;
    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model,
          stream: false,
          format: "json",
          messages: [
            { role: "system", content: systemPrompt },
            ...ctx.history.map((h) => ({
              role: h.role === "assistant" ? "assistant" : "user",
              content: h.text,
            })),
            { role: "user", content: ctx.userText },
          ],
        }),
      });
    } catch (err) {
      return { ok: false, error: err?.message || "Local Ollama request failed." };
    }

    let payload = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }

    if (!res.ok) {
      return {
        ok: false,
        error: payload?.error || `Local Ollama returned HTTP ${res.status || 0}.`,
      };
    }

    const rawText = payload?.message?.content ?? payload?.response ?? "";
    const parsed = parseCompanionModelOutput(rawText, ctx.vocabulary);
    return {
      ok: true,
      reply: parsed.reply,
      proposedAction: parsed.proposedAction,
      confidence: parsed.confidence,
    };
  }

  async function sendMessage(rawText) {
    const userText = clampText(String(rawText ?? ""), MAX_USER_TEXT_CHARS);
    if (!userText) {
      setStatus("Enter a message before sending.", false);
      render();
      return { ok: false, error: "Enter a message before sending." };
    }
    if (state.busy) {
      return { ok: false, error: "A companion turn is already in progress." };
    }

    const scene = typeof getScene === "function" ? getScene() || {} : {};
    const vocab = getActiveVocabulary(scene);
    const historyForTurn = state.messages.map((m) => ({
      role: m.role,
      text: m.text,
    }));
    const ctx = buildCompanionContext({
      scene,
      vocabulary: vocab,
      userText,
      history: historyForTurn,
    });

    state.messages.push({
      id: `u-${Date.now()}-${state.messages.length}`,
      role: "user",
      text: userText,
      proposedAction: null,
    });
    state.draftText = "";
    state.busy = true;
    setStatus(`Querying ${state.provider}...`, true);
    render();

    let result;
    try {
      if (state.provider === "edge") {
        result = await runEdgeTurn(ctx);
      } else if (state.provider === "gemini-nano") {
        result = await runGeminiNanoTurn(ctx);
      } else {
        result = await runOllamaTurn(ctx);
      }
    } finally {
      state.busy = false;
    }

    if (!result.ok) {
      setStatus(result.error || "Companion request failed.", false);
      render();
      return result;
    }

    const assistantMsg = {
      id: `a-${Date.now()}-${state.messages.length}`,
      role: "assistant",
      text: result.reply,
      proposedAction: result.proposedAction || null,
      confidence: result.confidence ?? null,
      provider: state.provider,
    };
    state.messages.push(assistantMsg);
    if (state.messages.length > 40) {
      state.messages = state.messages.slice(-40);
    }

    setStatus("Companion replied.", true);
    render();
    announce(assistantMsg.text);

    if (state.autoRun && assistantMsg.proposedAction) {
      await executeProposal(assistantMsg.proposedAction);
    }

    return { ok: true, message: assistantMsg };
  }

  function render() {
    if (!bodyEl) return;
    const d = resolveDoc();
    if (!d) return;

    const scene = typeof getScene === "function" ? getScene() || {} : {};
    if (titleEl) {
      const worldTitle = cleanSingleLine(scene.title || "", 120);
      titleEl.textContent = worldTitle ? `Companion — ${worldTitle}` : "AI Companion";
    }

    const nodes = [];

    const personaText = clampText(scene.companionPrompt || "", MAX_COMPANION_PROMPT_CHARS);
    if (personaText) {
      const personaBox = d.createElement("p");
      personaBox.className = "companion-persona-summary dialog-copy";
      personaBox.textContent = personaText;
      nodes.push(personaBox);
    }

    const configPanel = d.createElement("div");
    configPanel.className = "companion-controls";

    const providerRow = d.createElement("div");
    providerRow.className = "field-group";
    const providerLabel = d.createElement("label");
    providerLabel.htmlFor = "companion-provider-select";
    providerLabel.textContent = "Provider";
    const providerSelect = d.createElement("select");
    providerSelect.id = "companion-provider-select";
    providerSelect.name = "provider";

    const providerOptions = [
      { value: "edge", label: "Edge BYOK (Cloud Vault)" },
      { value: "gemini-nano", label: "Browser Gemini Nano (Local)" },
      { value: "ollama", label: "Local Ollama (127.0.0.1)" },
    ];
    for (const optDef of providerOptions) {
      const opt = d.createElement("option");
      opt.value = optDef.value;
      opt.textContent = optDef.label;
      if (optDef.value === state.provider) {
        opt.selected = true;
      }
      providerSelect.append(opt);
    }
    providerSelect.value = state.provider;
    providerSelect.addEventListener("change", async () => {
      state.provider = providerSelect.value;
      if (state.provider === "gemini-nano") {
        const avail = await checkGeminiNanoAvailability(globalObj);
        state.nanoAvailability = avail;
        setStatus(avail.statusText, avail.available);
      } else if (state.provider === "edge" && !isEdgeSupported()) {
        setStatus(
          "Edge BYOK is unavailable on this host. Use Browser Gemini Nano or Local Ollama.",
          false,
        );
      } else {
        setStatus("", true);
      }
      render();
    });
    providerRow.append(providerLabel, providerSelect);
    configPanel.append(providerRow);

    if (state.provider === "edge") {
      const edgeRow = d.createElement("div");
      edgeRow.className = "field-group";
      const edgeLbl = d.createElement("label");
      edgeLbl.htmlFor = "companion-edge-provider-select";
      edgeLbl.textContent = "Vault Key";
      const edgeSelect = d.createElement("select");
      edgeSelect.id = "companion-edge-provider-select";
      edgeSelect.name = "edgeProvider";
      for (const ep of [
        { value: "gemini", label: "Google AI Studio (Gemini)" },
        { value: "openrouter", label: "OpenRouter" },
      ]) {
        const opt = d.createElement("option");
        opt.value = ep.value;
        opt.textContent = ep.label;
        if (ep.value === state.edgeProvider) opt.selected = true;
        edgeSelect.append(opt);
      }
      edgeSelect.value = state.edgeProvider;
      edgeSelect.addEventListener("change", () => {
        state.edgeProvider = edgeSelect.value === "openrouter" ? "openrouter" : "gemini";
      });
      edgeRow.append(edgeLbl, edgeSelect);
      configPanel.append(edgeRow);
    }

    if (state.provider === "ollama") {
      const ollamaRow = d.createElement("div");
      ollamaRow.className = "companion-ollama-fields";

      const urlGroup = d.createElement("div");
      urlGroup.className = "field-group";
      const urlLbl = d.createElement("label");
      urlLbl.htmlFor = "companion-ollama-url";
      urlLbl.textContent = "Ollama URL (loopback only)";
      const urlInput = d.createElement("input");
      urlInput.id = "companion-ollama-url";
      urlInput.type = "url";
      urlInput.value = state.ollamaUrl;
      urlInput.addEventListener("input", () => {
        state.ollamaUrl = urlInput.value;
      });
      urlGroup.append(urlLbl, urlInput);

      const modelGroup = d.createElement("div");
      modelGroup.className = "field-group";
      const modelLbl = d.createElement("label");
      modelLbl.htmlFor = "companion-ollama-model";
      modelLbl.textContent = "Model";
      const modelInput = d.createElement("input");
      modelInput.id = "companion-ollama-model";
      modelInput.type = "text";
      modelInput.value = state.ollamaModel;
      modelInput.addEventListener("input", () => {
        state.ollamaModel = modelInput.value;
      });
      modelGroup.append(modelLbl, modelInput);

      ollamaRow.append(urlGroup, modelGroup);
      configPanel.append(ollamaRow);
    }

    const autoRunWrap = d.createElement("div");
    autoRunWrap.className = "field-checkbox";
    const autoRunInput = d.createElement("input");
    autoRunInput.id = "companion-autorun-toggle";
    autoRunInput.type = "checkbox";
    autoRunInput.checked = Boolean(state.autoRun);
    autoRunInput.addEventListener("change", () => {
      state.autoRun = Boolean(autoRunInput.checked);
    });
    const autoRunLbl = d.createElement("label");
    autoRunLbl.htmlFor = "companion-autorun-toggle";
    autoRunLbl.textContent = "Auto-run validated actions";
    autoRunWrap.append(autoRunInput, autoRunLbl);
    configPanel.append(autoRunWrap);

    nodes.push(configPanel);

    if (state.statusText) {
      const statusP = d.createElement("p");
      statusP.className = state.statusOk ? "wizard-status-ok" : "dialog-error";
      statusP.setAttribute("role", "status");
      statusP.textContent = state.statusText;
      nodes.push(statusP);
    }

    const msgList = d.createElement("ol");
    msgList.id = "companion-message-list";
    msgList.className = "companion-messages";
    msgList.setAttribute("role", "log");

    for (const msg of state.messages) {
      const li = d.createElement("li");
      li.className = `companion-message companion-message-${msg.role}`;

      const roleLabel = d.createElement("strong");
      roleLabel.className = "companion-message-role";
      roleLabel.textContent = msg.role === "user" ? "You" : "Companion";

      const bodyP = d.createElement("p");
      bodyP.className = "companion-message-text";
      bodyP.textContent = msg.text;

      li.append(roleLabel, bodyP);

      if (msg.role === "assistant") {
        const msgActions = d.createElement("div");
        msgActions.className = "companion-message-actions";

        if (msg.proposedAction?.commandText) {
          const runChip = d.createElement("button");
          runChip.type = "button";
          runChip.className = "action-btn primary-btn companion-run-chip";
          runChip.textContent = `Run: ${msg.proposedAction.commandText}`;
          runChip.addEventListener("click", () => {
            void executeProposal(msg.proposedAction);
          });
          msgActions.append(runChip);
        }

        if (typeof onSpeakReply === "function") {
          const speakBtn = d.createElement("button");
          speakBtn.type = "button";
          speakBtn.className = "action-btn companion-speak-btn";
          speakBtn.textContent = "Speak";
          speakBtn.addEventListener("click", () => {
            void onSpeakReply(msg.text, msg);
          });
          msgActions.append(speakBtn);
        }

        if (msgActions.children.length > 0) {
          li.append(msgActions);
        }
      }

      msgList.append(li);
    }
    nodes.push(msgList);

    const form = d.createElement("form");
    form.id = "companion-chat-form";
    form.className = "companion-form";

    const inputGroup = d.createElement("div");
    inputGroup.className = "field-group";
    const inputLabel = d.createElement("label");
    inputLabel.htmlFor = "companion-chat-input";
    inputLabel.textContent = "Ask companion or describe an action";
    const inputEl = d.createElement("textarea");
    inputEl.id = "companion-chat-input";
    inputEl.name = "userText";
    inputEl.rows = 2;
    inputEl.maxLength = MAX_USER_TEXT_CHARS;
    inputEl.placeholder = "e.g. Inspect the room or tell me what to do next";
    inputEl.value = state.draftText;
    inputEl.addEventListener("input", () => {
      state.draftText = inputEl.value;
    });
    inputGroup.append(inputLabel, inputEl);

    const formActions = d.createElement("div");
    formActions.className = "dialog-actions";
    const sendBtn = d.createElement("button");
    sendBtn.id = "companion-send-btn";
    sendBtn.type = "submit";
    sendBtn.className = "action-btn primary-btn";
    sendBtn.disabled = state.busy;
    sendBtn.textContent = state.busy ? "Thinking..." : "Send";

    const clearBtn = d.createElement("button");
    clearBtn.id = "companion-clear-btn";
    clearBtn.type = "button";
    clearBtn.className = "action-btn";
    clearBtn.textContent = "Clear";
    clearBtn.addEventListener("click", () => {
      state.messages = [];
      state.draftText = "";
      setStatus("", true);
      render();
    });

    formActions.append(sendBtn, clearBtn);
    form.append(inputGroup, formActions);
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void sendMessage(inputEl.value);
    });
    nodes.push(form);

    bodyEl.replaceChildren(...nodes);
  }

  function wireEvents() {
    if (initialized) return;
    initialized = true;
    closeBtnEl?.addEventListener("click", () => {
      close("close");
    });
    if (dialogEl) {
      installDialogLightDismiss(dialogEl);
      dialogEl.addEventListener("close", () => {
        if ("returnValue" in dialogEl) {
          dialogEl.returnValue = "";
        }
      });
    }
  }

  function open() {
    wireEvents();
    if (state.provider === "gemini-nano") {
      void checkGeminiNanoAvailability(globalObj).then((avail) => {
        state.nanoAvailability = avail;
        if (!avail.available) {
          setStatus(avail.statusText, false);
          render();
        }
      });
    }
    render();
    if (dialogEl) {
      if (typeof dialogEl.showModal === "function" && !dialogEl.open) {
        dialogEl.showModal();
      } else {
        dialogEl.open = true;
      }
    }
  }

  function close(reason = "close") {
    if (!dialogEl) return;
    if (typeof dialogEl.close === "function" && dialogEl.open) {
      dialogEl.close(reason);
    } else {
      dialogEl.open = false;
    }
  }

  return {
    open,
    openDialog: open,
    close,
    render,
    sendMessage,
    executeProposal,
    setProvider(next) {
      if (next === "edge" || next === "gemini-nano" || next === "ollama") {
        state.provider = next;
        render();
      }
    },
    setEdgeProvider(next) {
      if (next === "gemini" || next === "openrouter") {
        state.edgeProvider = next;
        render();
      }
    },
    setAutoRun(enabled) {
      state.autoRun = Boolean(enabled);
      render();
    },
    clearHistory() {
      state.messages = [];
      render();
    },
    getState() {
      return {
        provider: state.provider,
        edgeProvider: state.edgeProvider,
        ollamaUrl: state.ollamaUrl,
        ollamaModel: state.ollamaModel,
        autoRun: state.autoRun,
        busy: state.busy,
        statusText: state.statusText,
        statusOk: state.statusOk,
        messages: state.messages.map((m) => ({ ...m })),
      };
    },
  };
}
