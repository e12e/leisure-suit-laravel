/**
 * Accessible Audio I/O & Voice Interface for Leisure Suit Laravel:
 * - Screen-reader-friendly TTS Read Aloud with configurable rate & Stop Speaking
 * - Describe Scene summary for blind / low-vision players
 * - Web Audio synthesized earcons (audio cues for navigation, success, refusal)
 * - Automatic background tracker ducking while speaking or listening
 * - Web Speech API Push-to-Talk + Mobile Unlock Mic + localhost Whisper/AI bridge
 * - Global keyboard shortcuts: Alt+R (Read Aloud), Alt+D (Describe),
 *   Alt+V (Voice Input), Alt+C (Audio Cues), Escape (Stop Speaking)
 */

import { loadUserMedia } from "./storage.js";

const LOCAL_AI_INTENT_URL = "http://127.0.0.1:8080/api/intent";
const LOCAL_AI_VOICE_URL = "http://127.0.0.1:8080/api/voice";
const SPEECH_RATE_KEY = "lsl_speech_rate";
const SPEECH_VOICE_KEY = "lsl_speech_voice";
const SPEECH_TTS_KEY = "lsl_read_aloud";
const SPEECH_EARCONS_KEY = "lsl_audio_cues";

export function sanitizeForSpeech(raw) {
  let text = String(raw || "");
  text = text.replace(/```[^\n]*\n?([\s\S]*?)```/g, "$1");
  text = text.replace(/`([^`]*)`/g, "$1");
  text = text.replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2");
  text = text.replace(/\[\[([^\]]+)\]\]/g, (_m, slug) => String(slug).replace(/[-_]+/g, " "));
  text = text.replace(/!\[([^\]]*)\]\((?:\((?:[^()\n]|\([^()\n]*\))*\)|[^()\n])+\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\((?:\((?:[^()\n]|\([^()\n]*\))*\)|[^()\n])+\)/g, "$1");
  text = text.replace(/\b(?:GET|POST|PUT|PATCH|DELETE|HEAD)\s+\/[^\s)]*/g, "");
  text = text.replace(/\bHTTP\s+\d{3}\b[:\-]?/gi, "");
  text = text.replace(/^\s*#{1,6}\s+(.+)$/gm, "$1.");
  text = text.replace(/^\s*>\s?/gm, "");
  text = text.replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "");
  text = text.replace(/(\*\*|__|\*|_|~~)/g, "");
  text = text.replace(/"([A-Za-z0-9_-]+)"\s*:/g, "$1:");
  text = text.replace(/[{}\[\]]/g, " ");
  return text.replace(/\s+/g, " ").trim();
}

export function chunkTextBySentence(text, maxLen = 240) {
  const clean = String(text || "").trim();
  if (!clean) {
    return [];
  }
  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  const chunks = [];
  let current = "";
  const pushPart = (part) => {
    if (part.length <= maxLen) {
      if (!current) {
        current = part;
      } else if (current.length + 1 + part.length <= maxLen) {
        current = `${current} ${part}`;
      } else {
        chunks.push(current);
        current = part;
      }
      return;
    }
    if (current) {
      chunks.push(current);
      current = "";
    }
    const words = part.split(/\s+/).filter(Boolean);
    for (const word of words) {
      if (word.length > maxLen) {
        if (current) {
          chunks.push(current);
          current = "";
        }
        for (let i = 0; i < word.length; i += maxLen) {
          chunks.push(word.slice(i, i + maxLen));
        }
      } else if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= maxLen) {
        current = `${current} ${word}`;
      } else {
        chunks.push(current);
        current = word;
      }
    }
  };
  for (const s of sentences) {
    pushPart(s);
  }
  if (current) {
    chunks.push(current);
  }
  return chunks;
}

export function rankVoices(voices) {
  if (!Array.isArray(voices)) {
    return [];
  }
  const noveltyRe = /(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|junior|kathy|ralph)/i;
  const neuralRe = /(neural|natural|online|enhanced|siri|google|microsoft)/i;
  return voices
    .filter((v) => v && typeof v.name === "string")
    .map((v, idx) => {
      let score = 0;
      const lang = String(v.lang || "").toLowerCase();
      const name = String(v.name || "");
      if (lang.startsWith("en")) score += 100;
      if (/(natural|neural|online)/i.test(name)) score += 60;
      else if (neuralRe.test(name)) score += 35;
      if (!v.localService) score += 10;
      if (noveltyRe.test(name)) score -= 60;
      if (v.default) score += 5;
      return { v, score, idx };
    })
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
    .map((item) => item.v);
}

export const VOICE_CACHE_NAME = "lsl-neural-voice-v1";
export const VOICE_IDB_NAME = "lsl-neural-voice-db";
export const VOICE_IDB_STORE = "clips";
export const DEFAULT_VOICE_BASE_URL = "./assets/voice/";
export const VOICE_FALLBACK_STATUS =
  "Browser voice fallback — configure neural TTS or voice pack for studio audio";

const DEFAULT_VOICE_PROFILES = {
  narrator: {
    profile: "narrator",
    geminiVoice: "Kore",
    edgeVoice: "en-GB-SoniaNeural",
  },
  merchant: {
    profile: "merchant",
    geminiVoice: "Charon",
    edgeVoice: "en-GB-RyanNeural",
  },
  patron: {
    profile: "patron",
    geminiVoice: "Puck",
    edgeVoice: "en-US-GuyNeural",
  },
  "narrator-alt": {
    profile: "narrator-alt",
    geminiVoice: "Aoede",
    edgeVoice: "en-US-AriaNeural",
  },
};

const NON_SPEAKER_PREFIXES = new Set([
  "http",
  "https",
  "portal",
  "portals",
  "route",
  "routes",
  "exits",
  "inventory",
  "status",
  "warning",
  "error",
  "note",
  "tip",
  "serial",
  "license",
  "certificate",
  "build mode",
  "visible objects",
  "authentication status",
  "scene",
  "title",
  "subtitle",
  "intro",
  "audio",
  "rate",
  "voice",
  "speech",
  "id",
  "url",
  "summary",
  "description",
  "clue verified",
  "evidence",
  "flight network",
  "portal floorplan",
  "site map",
  "trail map",
  "found",
  "no records",
  "read",
]);

const ROLE_PATTERNS = [
  { role: "barkeep", re: /\b(?:barkeep|bartender|barman)\b/i },
  { role: "hawker", re: /\bhawker\b/i },
  { role: "seller", re: /\b(?:seller|peddler)\b/i },
  {
    role: "merchant",
    re: /\b(?:merchant|vendor|shopkeeper|outfitter|proprietor|curator|chef|sysop)\b/i,
  },
  { role: "narrator-alt", re: /\bnarrator[-_\s]*alt\b/i },
  {
    role: "reporter",
    re: /\b(?:reporter|journalist|correspondent|announcer|radio|anchor|editor)\b/i,
  },
  {
    role: "patron",
    re: /\b(?:patron|visitor|guest|traveler|detective|inspector|attorney|guide|scout|ferryman)\b/i,
  },
];

let moduleVoiceManifest = null;
let moduleVoiceBaseUrl = DEFAULT_VOICE_BASE_URL;
const manifestLoadCache = new Map();
const inflightTtsRequests = new Map();

export function normalizeSpeechText(raw) {
  return sanitizeForSpeech(raw).replace(/\s+/g, " ").trim();
}

export function normalizeSpeakerId(speaker) {
  const clean = String(speaker || "narrator")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "narrator";
}

function utf8Encode(str) {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(str);
  }
  const utf8 = unescape(encodeURIComponent(str));
  const out = new Uint8Array(utf8.length);
  for (let i = 0; i < utf8.length; i += 1) {
    out[i] = utf8.charCodeAt(i);
  }
  return out;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256HexFallback(bytes) {
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(off + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  let hex = "";
  for (let i = 0; i < 8; i += 1) {
    hex += h[i].toString(16).padStart(8, "0");
  }
  return hex;
}

async function sha256Utf8(text) {
  const bytes = utf8Encode(text);
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.digest === "function") {
    try {
      const digest = await subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    } catch {
      // Fall through to deterministic pure-JS SHA-256
    }
  }
  return sha256HexFallback(bytes);
}

export async function computeVoiceClipHash(text, speaker = "narrator") {
  const normalizedText = normalizeSpeechText(text);
  const normalizedSpeaker = normalizeSpeakerId(speaker);
  return sha256Utf8(`${normalizedSpeaker}|${normalizedText}`);
}

export async function computeTextOnlyHash(text) {
  return sha256Utf8(normalizeSpeechText(text));
}

function classifyRoleFromDescriptor(descriptor) {
  const text = String(descriptor || "").trim();
  if (!text) return "";
  for (const entry of ROLE_PATTERNS) {
    if (entry.re.test(text)) {
      return entry.role;
    }
  }
  return "";
}

export function detectSpeakerFromLine(text, context = {}) {
  if (typeof context?.speaker === "string" && context.speaker.trim()) {
    return normalizeSpeakerId(context.speaker);
  }
  const entity = context?.entity || context?.thing || null;
  if (entity && typeof entity === "object") {
    const explicit =
      entity.properties?.voice ||
      entity.properties?.speaker ||
      entity.voice ||
      entity.speaker ||
      "";
    if (typeof explicit === "string" && explicit.trim()) {
      return normalizeSpeakerId(explicit);
    }
    const kind = String(entity.kind || "").toLowerCase();
    if (kind === "person" || kind === "guest" || kind === "traveler") {
      const role = classifyRoleFromDescriptor(
        `${entity.name || ""} ${entity.description || ""} ${entity.role || ""}`,
      );
      return role || "patron";
    }
  }

  const rawText = String(text || "").trim();
  const prefixMatch = rawText.match(/^([A-Za-z][A-Za-z0-9 _.'-]{0,48}):\s+(?:["“]([\s\S]+)["”]|([\s\S]+))$/);
  if (prefixMatch) {
    const rawPrefix = prefixMatch[1].trim();
    const lowerPrefix = rawPrefix.toLowerCase();
    if (!NON_SPEAKER_PREFIXES.has(lowerPrefix)) {
      const roleMatch = classifyRoleFromDescriptor(rawPrefix);
      if (roleMatch) {
        return roleMatch;
      }
      const words = rawPrefix.split(/\s+/).filter(Boolean);
      if (words.length >= 1 && words.length <= 3) {
        return normalizeSpeakerId(rawPrefix);
      }
    }
  }

  const sceneThings = Array.isArray(context?.scene?.things)
    ? context.scene.things
    : Array.isArray(context?.people)
      ? context.people
      : [];
  for (const item of sceneThings) {
    if (!item || typeof item !== "object") continue;
    const kind = String(item.kind || "").toLowerCase();
    if (kind !== "person" && kind !== "guest" && kind !== "traveler") continue;
    const name = String(item.name || "").trim();
    if (!name) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const firstWord = name.split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const startsWithPerson =
      new RegExp(`^${escaped}\\b`, "i").test(rawText) ||
      (firstWord.length >= 3 && new RegExp(`^${firstWord}\\s+[a-z]+`, "i").test(rawText));
    if (startsWithPerson) {
      const role = classifyRoleFromDescriptor(
        `${name} ${item.description || ""} ${item.properties?.role || ""}`,
      );
      return role || "patron";
    }
  }

  return "narrator";
}

export function resolveVoiceProfile(speaker = "narrator", voiceMap = null) {
  const norm = normalizeSpeakerId(speaker);
  let base = DEFAULT_VOICE_PROFILES[norm];
  if (!base) {
    if (["barkeep", "bartender", "barman", "hawker", "seller", "peddler", "merchant", "vendor", "shopkeeper", "outfitter", "proprietor", "sysop", "chef"].includes(norm)) {
      base = DEFAULT_VOICE_PROFILES.merchant;
    } else if (["patron", "visitor", "guest", "traveler", "detective", "inspector", "attorney", "guide", "scout", "ferryman"].includes(norm)) {
      base = DEFAULT_VOICE_PROFILES.patron;
    } else if (["narrator-alt", "reporter", "journalist", "correspondent", "announcer", "radio", "anchor", "editor"].includes(norm)) {
      base = DEFAULT_VOICE_PROFILES["narrator-alt"];
    } else {
      const role = classifyRoleFromDescriptor(norm);
      base = DEFAULT_VOICE_PROFILES[role] || DEFAULT_VOICE_PROFILES.narrator;
    }
  }
  const override = voiceMap && typeof voiceMap === "object" ? voiceMap[norm] || voiceMap[base.profile] : null;
  if (typeof override === "string" && override.trim()) {
    return {
      speaker: norm,
      profile: base.profile,
      geminiVoice: override.trim(),
      edgeVoice: override.trim(),
    };
  }
  if (override && typeof override === "object") {
    return {
      speaker: norm,
      profile: base.profile,
      geminiVoice: override.geminiVoice || override.gemini || base.geminiVoice,
      edgeVoice: override.edgeVoice || override.edge || base.edgeVoice,
    };
  }
  return {
    speaker: norm,
    ...base,
  };
}

function normalizeVoiceBaseUrl(baseUrl) {
  const raw = String(baseUrl || DEFAULT_VOICE_BASE_URL).trim() || DEFAULT_VOICE_BASE_URL;
  return raw.endsWith("/") ? raw : `${raw}/`;
}

function joinVoiceUrl(baseUrl, relPath) {
  const cleanRel = String(relPath || "").replace(/^\.\//, "").replace(/^\/+/, "");
  if (/^https?:\/\//i.test(cleanRel) || cleanRel.startsWith("./") || cleanRel.startsWith("../")) {
    return cleanRel;
  }
  return `${normalizeVoiceBaseUrl(baseUrl)}${cleanRel}`;
}

export function setVoiceManifest(manifest, baseUrl = DEFAULT_VOICE_BASE_URL) {
  moduleVoiceBaseUrl = normalizeVoiceBaseUrl(baseUrl);
  moduleVoiceManifest = manifest && typeof manifest === "object" ? manifest : null;
  manifestLoadCache.clear();
  if (moduleVoiceManifest) {
    manifestLoadCache.set(moduleVoiceBaseUrl, Promise.resolve(moduleVoiceManifest));
  }
  return moduleVoiceManifest;
}

export function getVoiceManifest() {
  return moduleVoiceManifest;
}

function lookupManifestClip(manifest, hash) {
  if (!manifest || typeof manifest !== "object" || !hash) {
    return null;
  }
  const table = manifest.clips && typeof manifest.clips === "object" ? manifest.clips : manifest;
  const entry = table[hash];
  if (!entry) return null;
  if (typeof entry === "string") {
    return { hash, file: entry, mimeType: "audio/mpeg" };
  }
  if (typeof entry === "object") {
    return entry;
  }
  return null;
}

const EDGE_PUBLIC_VOICE_BASE_URL = "https://lsl.updraft.work/assets/voice/";

function isStaticHostedOrigin(windowObj = null) {
  const loc = windowObj?.location || (typeof window !== "undefined" ? window.location : null);
  if (!loc) return false;
  const host = String(loc.hostname || "").trim().toLowerCase();
  const proto = String(loc.protocol || "").trim().toLowerCase();
  return (
    proto === "file:" ||
    host === "pages.dev" ||
    host.endsWith(".pages.dev") ||
    host.endsWith(".github.io")
  );
}

export async function loadVoiceManifest(options = {}) {
  if (options.manifest && typeof options.manifest === "object") {
    return options.manifest;
  }
  const baseUrl = normalizeVoiceBaseUrl(options.voiceBaseUrl || moduleVoiceBaseUrl);
  if (moduleVoiceManifest && baseUrl === moduleVoiceBaseUrl && !options.forceReload) {
    return moduleVoiceManifest;
  }
  if (!options.forceReload && manifestLoadCache.has(baseUrl)) {
    return manifestLoadCache.get(baseUrl);
  }
  const fetchImpl = options.fetchImpl || (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null);
  if (!fetchImpl) {
    return null;
  }
  const manifestUrl = options.voiceManifestUrl || `${baseUrl}voice-manifest.json`;
  const promise = (async () => {
    try {
      const resp = await fetchImpl(manifestUrl, {
        cache: "no-cache",
        headers: { Accept: "application/json" },
        signal: createTimeoutSignal(4000),
      });
      const parsed = resp && resp.ok ? await resp.json().catch(() => null) : null;
      const clipCount =
        parsed && parsed.clips && typeof parsed.clips === "object"
          ? Object.keys(parsed.clips).length
          : 0;
      if (
        clipCount === 0 &&
        !options.voiceManifestUrl &&
        !options.voiceBaseUrl &&
        baseUrl !== EDGE_PUBLIC_VOICE_BASE_URL &&
        isStaticHostedOrigin(options.windowObj)
      ) {
        try {
          const fallbackResp = await fetchImpl(`${EDGE_PUBLIC_VOICE_BASE_URL}voice-manifest.json`, {
            cache: "no-cache",
            headers: { Accept: "application/json" },
            signal: createTimeoutSignal(5000),
          });
          if (fallbackResp && fallbackResp.ok) {
            const fallbackParsed = await fallbackResp.json().catch(() => null);
            const fallbackCount =
              fallbackParsed && fallbackParsed.clips && typeof fallbackParsed.clips === "object"
                ? Object.keys(fallbackParsed.clips).length
                : 0;
            if (fallbackCount > 0) {
              moduleVoiceManifest = { ...fallbackParsed, baseUrl: EDGE_PUBLIC_VOICE_BASE_URL };
              moduleVoiceBaseUrl = EDGE_PUBLIC_VOICE_BASE_URL;
              return moduleVoiceManifest;
            }
          }
        } catch {
          // Ignore static CDN fallback error
        }
      }
      if (!parsed || typeof parsed !== "object") {
        return null;
      }
      if (!options.voiceBaseUrl || normalizeVoiceBaseUrl(options.voiceBaseUrl) === moduleVoiceBaseUrl) {
        moduleVoiceManifest = parsed;
        moduleVoiceBaseUrl = baseUrl;
      }
      return parsed;
    } catch {
      return null;
    }
  })();
  manifestLoadCache.set(baseUrl, promise);
  return promise;
}

function buildVoiceCacheRequestKey(hash, windowObj = null) {
  const origin = windowObj?.location?.origin;
  if (typeof origin === "string" && /^https?:\/\//i.test(origin)) {
    return `${origin}/__lsl_voice_v1__/${encodeURIComponent(hash)}`;
  }
  return `https://lsl-voice.local/v1/${encodeURIComponent(hash)}`;
}

function openVoiceIndexedDb(indexedDbImpl) {
  if (!indexedDbImpl || typeof indexedDbImpl.open !== "function") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDbImpl.open(VOICE_IDB_NAME, 1);
      if (!req || typeof req !== "object") {
        resolve(null);
        return;
      }
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (db && !db.objectStoreNames?.contains?.(VOICE_IDB_STORE)) {
            db.createObjectStore(VOICE_IDB_STORE, { keyPath: "hash" });
          }
        } catch {
          // Ignore upgrade errors
        }
      };
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function readCachedVoiceClip(hash, options = {}) {
  if (!hash) return null;
  const windowObj = options.windowObj || (typeof window !== "undefined" ? window : null);
  const cacheStorage = options.cacheStorage ?? windowObj?.caches ?? globalThis.caches ?? null;
  const cacheKey = buildVoiceCacheRequestKey(hash, windowObj);

  if (cacheStorage && typeof cacheStorage.open === "function") {
    try {
      const cache = await cacheStorage.open(VOICE_CACHE_NAME);
      const matched = await cache?.match?.(cacheKey);
      if (matched) {
        const mimeType = matched.headers?.get?.("content-type") || "audio/mpeg";
        let blob = null;
        if (typeof matched.blob === "function") {
          blob = await matched.blob();
        } else if (typeof matched.arrayBuffer === "function") {
          const buf = await matched.arrayBuffer();
          blob = typeof Blob !== "undefined" ? new Blob([buf], { type: mimeType }) : buf;
        }
        if (blob && (blob.size === undefined || blob.size > 0)) {
          return { blob, mimeType, source: "cache-api" };
        }
      }
    } catch {
      // Fall through to IndexedDB
    }
  }

  const idb = options.indexedDB ?? windowObj?.indexedDB ?? globalThis.indexedDB ?? null;
  if (idb && typeof idb.get === "function") {
    try {
      const rec = await idb.get(hash);
      if (rec && (rec.blob || rec.bytes)) {
        const mimeType = rec.mimeType || "audio/mpeg";
        const blob =
          rec.blob ||
          (typeof Blob !== "undefined" ? new Blob([rec.bytes], { type: mimeType }) : rec.bytes);
        return { blob, mimeType, source: "indexeddb" };
      }
    } catch {
      // Ignore mock IDB errors
    }
  } else if (idb && typeof idb.open === "function") {
    const db = await openVoiceIndexedDb(idb);
    if (db) {
      try {
        const rec = await new Promise((resolve) => {
          const tx = db.transaction(VOICE_IDB_STORE, "readonly");
          const store = tx.objectStore(VOICE_IDB_STORE);
          const req = store.get(hash);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        });
        db.close?.();
        if (rec && (rec.blob || rec.bytes)) {
          const mimeType = rec.mimeType || "audio/mpeg";
          const blob =
            rec.blob ||
            (typeof Blob !== "undefined" ? new Blob([rec.bytes], { type: mimeType }) : rec.bytes);
          return { blob, mimeType, source: "indexeddb" };
        }
      } catch {
        db.close?.();
      }
    }
  }

  return null;
}

export async function writeCachedVoiceClip(hash, blobOrBytes, mimeType = "audio/mpeg", options = {}) {
  if (!hash || !blobOrBytes) return false;
  const windowObj = options.windowObj || (typeof window !== "undefined" ? window : null);
  const cacheStorage = options.cacheStorage ?? windowObj?.caches ?? globalThis.caches ?? null;
  const cacheKey = buildVoiceCacheRequestKey(hash, windowObj);
  const safeMime = String(mimeType || "audio/mpeg").trim() || "audio/mpeg";
  const blob =
    typeof Blob !== "undefined" && !(blobOrBytes instanceof Blob)
      ? new Blob([blobOrBytes], { type: safeMime })
      : blobOrBytes;

  let wrote = false;
  if (cacheStorage && typeof cacheStorage.open === "function") {
    try {
      const ResponseCtor = options.ResponseCtor || globalThis.Response;
      if (typeof ResponseCtor === "function") {
        const cache = await cacheStorage.open(VOICE_CACHE_NAME);
        await cache.put(
          cacheKey,
          new ResponseCtor(blob, {
            status: 200,
            headers: { "Content-Type": safeMime },
          }),
        );
        wrote = true;
      }
    } catch {
      // Ignore Cache API write restriction (e.g., non-HTTPS or quota)
    }
  }

  const idb = options.indexedDB ?? windowObj?.indexedDB ?? globalThis.indexedDB ?? null;
  if (idb && typeof idb.put === "function") {
    try {
      await idb.put({ hash, mimeType: safeMime, blob, createdAt: Date.now() });
      wrote = true;
    } catch {
      // Ignore mock IDB write error
    }
  } else if (idb && typeof idb.open === "function") {
    const db = await openVoiceIndexedDb(idb);
    if (db) {
      try {
        const bytes =
          blobOrBytes instanceof Uint8Array
            ? blobOrBytes.slice().buffer
            : typeof blob?.arrayBuffer === "function"
              ? await blob.arrayBuffer()
              : blobOrBytes;
        await new Promise((resolve) => {
          const tx = db.transaction(VOICE_IDB_STORE, "readwrite");
          const store = tx.objectStore(VOICE_IDB_STORE);
          const req = store.put({ hash, mimeType: safeMime, bytes, createdAt: Date.now() });
          req.onsuccess = () => resolve(true);
          req.onerror = () => resolve(false);
        });
        wrote = true;
      } catch {
        // Ignore IDB write error
      } finally {
        db.close?.();
      }
    }
  }

  return wrote;
}

function decodeBase64Bytes(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  if (!clean) return new Uint8Array(0);
  if (typeof atob === "function") {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(clean, "base64"));
  }
  return new Uint8Array(0);
}

function encodeBase64Bytes(bytes) {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

async function fetchLiveNeuralTts({
  hash,
  text,
  profile,
  rate = 1,
  options = {},
  fetchImpl,
}) {
  if (!fetchImpl || !text) return null;
  const existing = inflightTtsRequests.get(hash);
  if (existing) {
    return existing;
  }
  const job = (async () => {
    const localUrl =
      options.localTtsUrl ||
      (options.transportMode === "server"
        ? "./api/tts"
        : options.bridgeEnabled
          ? "http://127.0.0.1:8080/api/tts"
          : "");
    const edgeUrl =
      options.edgeTtsUrl || (options.isAuthenticated ? "./api/ai/tts" : "");

    if (localUrl) {
      try {
        const resp = await fetchImpl(localUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "audio/*, application/json",
          },
          body: JSON.stringify({
            text,
            backend: "auto",
            voice: profile.edgeVoice,
            rate,
          }),
          signal: createTimeoutSignal(15000),
        });
        if (resp && resp.ok) {
          const ct = String(resp.headers?.get?.("content-type") || "").toLowerCase();
          if (ct.includes("application/json")) {
            const payload = await resp.json().catch(() => null);
            if (payload?.audioBase64) {
              const bytes = decodeBase64Bytes(payload.audioBase64);
              if (bytes.byteLength > 0) {
                return { bytes, mimeType: payload.mimeType || "audio/wav", source: "local-tts" };
              }
            }
          } else if (typeof resp.arrayBuffer === "function") {
            const buf = await resp.arrayBuffer();
            if (buf && buf.byteLength > 0) {
              return {
                bytes: new Uint8Array(buf),
                mimeType: ct.split(";")[0].trim() || "audio/wav",
                source: "local-tts",
              };
            }
          }
        }
      } catch {
        // Fall through to Edge BYOK TTS if configured
      }
    }

    if (edgeUrl) {
      try {
        const resp = await fetchImpl(edgeUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            text,
            voice: profile.geminiVoice,
            ...(options.ttsModel ? { model: options.ttsModel } : {}),
          }),
          signal: createTimeoutSignal(25000),
        });
        if (resp && resp.ok) {
          const payload = await resp.json().catch(() => null);
          if (payload?.ok && payload.audioBase64) {
            const bytes = decodeBase64Bytes(payload.audioBase64);
            if (bytes.byteLength > 0) {
              return {
                bytes,
                mimeType: payload.mimeType || "audio/wav",
                source: "edge-tts",
              };
            }
          }
        }
      } catch {
        // Fall through to Tier 4
      }
    }

    return null;
  })().finally(() => {
    inflightTtsRequests.delete(hash);
  });

  inflightTtsRequests.set(hash, job);
  return job;
}

const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

const sharedAudioStateByCtor = new WeakMap();

function getSharedAudioState(windowObj = null) {
  const AudioCtor = windowObj?.Audio || (typeof globalThis.Audio === "function" ? globalThis.Audio : null);
  if (typeof AudioCtor !== "function") return null;
  let state = sharedAudioStateByCtor.get(AudioCtor);
  if (!state) {
    state = {
      AudioCtor,
      element: null,
      unlocked: false,
      activeToken: 0,
    };
    sharedAudioStateByCtor.set(AudioCtor, state);
  }
  return state;
}

function canPlayOggOpus(windowObj = null) {
  const state = getSharedAudioState(windowObj);
  if (!state) return true;
  try {
    const probe = state.element || new state.AudioCtor();
    if (!state.element) state.element = probe;
    if (typeof probe?.canPlayType !== "function") return true;
    const result = String(
      probe.canPlayType('audio/ogg; codecs="opus"') || probe.canPlayType("audio/ogg") || "",
    )
      .trim()
      .toLowerCase();
    return result === "probably" || result === "maybe";
  } catch {
    return true;
  }
}

export function unlockSharedVoiceAudio(windowObj = null) {
  const state = getSharedAudioState(windowObj);
  if (!state || state.unlocked) return false;
  try {
    if (!state.element) {
      state.element = new state.AudioCtor();
    }
    const el = state.element;
    if (!el || typeof el.play !== "function") return false;
    const prevSrc = el.src;
    if (prevSrc && !String(prevSrc).startsWith("data:audio/wav") && state.activeToken > 0) {
      state.unlocked = true;
      return true;
    }
    el.muted = true;
    el.src = SILENT_WAV_DATA_URI;
    state.unlocked = true;
    const ret = el.play();
    if (ret && typeof ret.then === "function") {
      ret
        .then(() => {
          if (state.activeToken === 0) {
            try {
              el.pause?.();
              el.muted = false;
            } catch {
              // Ignore pause cleanup error
            }
          }
        })
        .catch(() => {
          state.unlocked = false;
          try {
            el.muted = false;
          } catch {
            // Ignore
          }
        });
    } else {
      el.muted = false;
    }
    return true;
  } catch {
    return false;
  }
}

async function playAudioSource(
  source,
  { rate = 1, mimeType = "audio/mpeg", windowObj = null, isCancelled = null, onRegisterStop = null, setBgmDucking = null } = {},
) {
  const AudioCtor = windowObj?.Audio || globalThis.Audio;
  if (typeof AudioCtor !== "function") {
    return false;
  }
  const urlApi = windowObj?.URL || globalThis.URL;
  let objectUrl = "";
  let srcUrl = "";
  if (typeof source === "string") {
    srcUrl = source;
  } else if (urlApi && typeof urlApi.createObjectURL === "function") {
    const blob =
      typeof Blob !== "undefined" && !(source instanceof Blob)
        ? new Blob([source], { type: mimeType || "audio/mpeg" })
        : source;
    objectUrl = urlApi.createObjectURL(blob);
    srcUrl = objectUrl;
  } else {
    return false;
  }

  return new Promise((resolve) => {
    let settled = false;
    const shared = getSharedAudioState(windowObj);
    let audio;
    let playToken = 0;
    if (shared && shared.AudioCtor === AudioCtor) {
      if (!shared.element) {
        shared.element = new AudioCtor();
      }
      audio = shared.element;
      shared.activeToken += 1;
      playToken = shared.activeToken;
      try {
        audio.pause?.();
        audio.muted = false;
        audio.src = srcUrl;
      } catch {
        audio = new AudioCtor(srcUrl);
      }
    } else {
      audio = new AudioCtor(srcUrl);
    }
    if ("playbackRate" in audio) {
      audio.playbackRate = Number(rate) || 1;
    }
    const cleanup = () => {
      if (shared && playToken && shared.activeToken === playToken) {
        shared.activeToken = 0;
      }
      if (objectUrl && urlApi && typeof urlApi.revokeObjectURL === "function") {
        try {
          urlApi.revokeObjectURL(objectUrl);
        } catch {
          // Ignore URL revoke error
        }
        objectUrl = "";
      }
      setBgmDucking?.(false);
    };
    const stop = () => {
      try {
        audio.pause?.();
        if ("currentTime" in audio) audio.currentTime = 0;
      } catch {
        // Ignore stop errors
      }
      audio.onended = null;
      audio.onerror = null;
      cleanup();
      if (!settled) {
        settled = true;
        resolve(true);
      }
    };
    onRegisterStop?.(stop);
    if (isCancelled?.()) {
      stop();
      return;
    }
    audio.onended = () => {
      if (shared && playToken && shared.activeToken !== playToken) return;
      audio.onended = null;
      audio.onerror = null;
      cleanup();
      if (!settled) {
        settled = true;
        resolve(true);
      }
    };
    audio.onerror = () => {
      if (shared && playToken && shared.activeToken !== playToken) return;
      audio.onended = null;
      audio.onerror = null;
      cleanup();
      if (!settled) {
        settled = true;
        resolve(false);
      }
    };
    setBgmDucking?.(true);
    try {
      const playRet = audio.play?.();
      if (playRet && typeof playRet.then === "function") {
        playRet.catch(() => {
          if (shared && playToken && shared.activeToken !== playToken) return;
          audio.onended = null;
          audio.onerror = null;
          cleanup();
          if (!settled) {
            settled = true;
            resolve(false);
          }
        });
      }
    } catch {
      audio.onended = null;
      audio.onerror = null;
      cleanup();
      if (!settled) {
        settled = true;
        resolve(false);
      }
    }
  });
}

function speakWithBrowserSynthesis(cleanText, options = {}) {
  const windowObj = options.windowObj || (typeof window !== "undefined" ? window : null);
  const synth = options.synth !== undefined ? options.synth : resolveSpeechSynthesis(windowObj);
  const UtteranceCtor = options.UtteranceCtor || windowObj?.SpeechSynthesisUtterance;
  if (!synth || typeof UtteranceCtor === "undefined") {
    options.announce?.(cleanText);
    return false;
  }
  const chunks = chunkTextBySentence(cleanText, 240);
  if (chunks.length === 0) {
    return false;
  }
  synth.cancel?.();
  const ranked = (() => {
    try {
      return typeof synth.getVoices === "function" ? rankVoices(synth.getVoices()) : [];
    } catch {
      return [];
    }
  })();
  const selectedVoiceKey = String(options.selectedVoiceKey || "");
  const chosenVoice =
    (selectedVoiceKey && ranked.find((v) => (v.voiceURI || v.name) === selectedVoiceKey)) ||
    ranked[0] ||
    null;
  const rate = Number(options.rate) || 1;
  options.setBgmDucking?.(true);

  let idx = 0;
  const speakNextChunk = () => {
    if (options.isCancelled?.()) {
      return;
    }
    if (idx >= chunks.length) {
      options.setBgmDucking?.(false);
      return;
    }
    const utterance = new UtteranceCtor(chunks[idx]);
    idx += 1;
    utterance.rate = rate;
    if (chosenVoice) {
      utterance.voice = chosenVoice;
      utterance.lang = chosenVoice.lang || "en-US";
    } else {
      utterance.lang = "en-US";
    }
    utterance.onend = () => speakNextChunk();
    utterance.onerror = () => {
      if (!options.isCancelled?.()) {
        options.setBgmDucking?.(false);
      }
    };
    synth.speak(utterance);
  };
  speakNextChunk();
  return true;
}

function stripRoomSummaryFraming(cleanText) {
  let text = String(cleanText || "").trim();
  if (!text) return "";
  text = text.replace(/\s+(?:You see:|Exits:|Visible items:)\s.*$/i, "").trim();
  const routeMatch = text.match(/^[^:()]{1,64}\s+\(\/[a-z0-9/_-]*\)\.\s+(.+)$/i);
  if (routeMatch) {
    text = routeMatch[1].trim();
  }
  const colonIdx = text.indexOf(":");
  if (colonIdx > 0 && colonIdx <= 48) {
    text = text.slice(colonIdx + 1).trim();
  }
  return text;
}

async function lookupByTextHashInManifest(manifest, normText) {
  if (!manifest || typeof manifest !== "object" || !normText) return null;
  const th = await computeTextOnlyHash(normText);
  if (manifest.byTextHash && typeof manifest.byTextHash === "object") {
    const mappedHash = manifest.byTextHash[th];
    if (mappedHash) {
      const hit = lookupManifestClip(manifest, mappedHash);
      if (hit) return { entry: hit, hash: mappedHash };
    }
  }
  const table = manifest.clips && typeof manifest.clips === "object" ? manifest.clips : manifest;
  if (table && typeof table === "object") {
    for (const [k, v] of Object.entries(table)) {
      if (v && typeof v === "object" && v.textHash === th) {
        return { entry: v, hash: v.hash || k };
      }
    }
  }
  return null;
}

function inferAudioMimeFromUrl(url, explicitMime = "") {
  if (explicitMime) return explicitMime;
  const lower = String(url || "").toLowerCase();
  if (lower.endsWith(".ogg") || lower.endsWith(".opus")) return "audio/ogg";
  if (lower.endsWith(".wav")) return "audio/wav";
  return "audio/mpeg";
}

function buildTier1AudioCandidates(manifestEntry, matchedHash, baseUrl, windowObj = null) {
  const primaryRel = manifestEntry.url || manifestEntry.file || `${matchedHash}.ogg`;
  const primaryUrl = joinVoiceUrl(baseUrl, primaryRel);
  const primaryMime = inferAudioMimeFromUrl(primaryUrl, manifestEntry.mimeType);

  const mp3Rel = manifestEntry.mp3Url || manifestEntry.mp3File || "";
  const mp3Url = mp3Rel ? joinVoiceUrl(baseUrl, mp3Rel) : "";
  const mp3Mime = mp3Url ? inferAudioMimeFromUrl(mp3Url, manifestEntry.mp3MimeType || "audio/mpeg") : "";

  const candidates = [];
  const pushUnique = (url, mimeType) => {
    if (!url || candidates.some((c) => c.url === url)) return;
    candidates.push({ url, mimeType });
  };

  const prefersOpus = canPlayOggOpus(windowObj);
  if (!prefersOpus && mp3Url) {
    pushUnique(mp3Url, mp3Mime);
  }
  pushUnique(primaryUrl, primaryMime);
  if (prefersOpus && mp3Url) {
    pushUnique(mp3Url, mp3Mime);
  }
  return candidates;
}

async function findManifestEntryWithFallbacks(manifest, cleanText, primarySpeaker, primaryHash, options = {}) {
  const direct = lookupManifestClip(manifest, primaryHash);
  if (direct) {
    return { entry: direct, hash: primaryHash };
  }
  const table = manifest?.clips && typeof manifest.clips === "object" ? manifest.clips : manifest;
  if (!table || typeof table !== "object") {
    return null;
  }

  const directTextHit = await lookupByTextHashInManifest(manifest, cleanText);
  if (directTextHit) {
    return directTextHit;
  }

  const seen = new Set([`${primarySpeaker}|${cleanText}`]);
  const textSeen = new Set([cleanText]);
  const candidates = [];
  const uniqueTexts = [];
  const pushCandidate = (txt, spk = "narrator") => {
    const normTxt = normalizeSpeechText(txt);
    const normSpk = normalizeSpeakerId(spk);
    if (!normTxt) return;
    if (!textSeen.has(normTxt)) {
      textSeen.add(normTxt);
      uniqueTexts.push(normTxt);
    }
    const key = `${normSpk}|${normTxt}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ text: normTxt, speaker: normSpk });
  };

  if (primarySpeaker !== "narrator") {
    pushCandidate(cleanText, "narrator");
  }

  const scene = options.scene && typeof options.scene === "object" ? options.scene : null;
  if (scene?.room?.description) {
    const roomDesc = normalizeSpeechText(scene.room.description);
    if (roomDesc && cleanText.includes(roomDesc)) {
      pushCandidate(roomDesc, "narrator");
    }
  }
  if (scene?.intro) {
    const introText = normalizeSpeechText(scene.intro);
    if (introText && cleanText.includes(introText)) {
      pushCandidate(introText, "narrator");
    }
  }

  const stripped = stripRoomSummaryFraming(cleanText);
  if (stripped && stripped !== cleanText) {
    pushCandidate(stripped, primarySpeaker);
    if (primarySpeaker !== "narrator") {
      pushCandidate(stripped, "narrator");
    }
  }

  const sceneThings = [
    ...(Array.isArray(scene?.things) ? scene.things : []),
    ...(Array.isArray(scene?.inventory) ? scene.inventory : []),
  ];
  for (const t of sceneThings) {
    if (!t?.description) continue;
    const descNorm = normalizeSpeechText(t.description);
    if (descNorm && cleanText.includes(descNorm)) {
      const entitySpeaker = detectSpeakerFromLine(t.description, { entity: t });
      pushCandidate(descNorm, entitySpeaker);
      if (entitySpeaker !== "narrator") {
        pushCandidate(descNorm, "narrator");
      }
    }
  }

  for (const cand of candidates) {
    const candHash = await computeVoiceClipHash(cand.text, cand.speaker);
    const hit = lookupManifestClip(manifest, candHash);
    if (hit) {
      return { entry: hit, hash: candHash };
    }
  }
  for (const candText of uniqueTexts) {
    const textHit = await lookupByTextHashInManifest(manifest, candText);
    if (textHit) {
      return textHit;
    }
  }
  return null;
}

export async function resolveAndPlaySpeechAudio(text, options = {}) {
  const cleanText = normalizeSpeechText(text);
  if (!cleanText) {
    return { ok: false, tier: 0, reason: "empty", hash: null, speaker: "narrator", text: "" };
  }
  const speaker = detectSpeakerFromLine(text, options);
  const profile = resolveVoiceProfile(speaker, options.voiceMap);
  const hash = await computeVoiceClipHash(cleanText, speaker);
  const windowObj = options.windowObj || (typeof window !== "undefined" ? window : null);
  const fetchImpl =
    options.fetchImpl !== undefined
      ? options.fetchImpl
      : typeof globalThis.fetch === "function"
        ? globalThis.fetch.bind(globalThis)
        : null;
  const onStatus = typeof options.onStatus === "function" ? options.onStatus : null;
  const rate = Number(options.rate) || 1;

  const playSource = async (src, meta = {}) => {
    if (typeof options.playAudio === "function") {
      const ok = await options.playAudio(src, { ...meta, hash: meta.hash || hash, speaker, profile, rate });
      return ok !== false;
    }
    return playAudioSource(src, {
      rate,
      mimeType: meta.mimeType || "audio/mpeg",
      windowObj,
      isCancelled: options.isCancelled,
      onRegisterStop: options.onRegisterStop,
      setBgmDucking: options.setBgmDucking,
    });
  };

  // Tier 0: Human-recorded voiceover stored locally or attached to entity
  const lookupHumanVoiceover = async () => {
    if (typeof options.readHumanVoiceover === "function") {
      return await options.readHumanVoiceover(cleanText, speaker, options);
    }
    if (options.disableHumanVoiceover) {
      return null;
    }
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
    if (entityVoUrl && (/^https?:\/\//i.test(entityVoUrl) || entityVoUrl.startsWith("./") || entityVoUrl.startsWith("u/"))) {
      return {
        remoteUrl: entityVoUrl,
        mimeType: inferAudioMimeFromUrl(entityVoUrl),
        source: "human-voiceover",
      };
    }
    return null;
  };

  const humanClip = await lookupHumanVoiceover();
  if (humanClip) {
    if (options.isCancelled?.()) {
      return { ok: false, tier: 0, cancelled: true, hash, speaker, profile: profile.profile, text: cleanText };
    }
    const humanMime = humanClip.mimeType || "audio/webm";
    let humanSrc = humanClip.blob || null;
    if (!humanSrc && humanClip.bytes && typeof Blob !== "undefined") {
      humanSrc = new Blob([humanClip.bytes], { type: humanMime });
    }
    if (!humanSrc && humanClip.remoteUrl) {
      humanSrc = humanClip.remoteUrl;
    }
    if (humanSrc) {
      onStatus?.("Human voiceover");
      const played = await playSource(humanSrc, {
        tier: 0,
        hash,
        mimeType: humanMime,
        source: "human-voiceover",
      });
      if (played) {
        return {
          ok: true,
          tier: 0,
          source: "human-voiceover",
          hash,
          speaker,
          profile: profile.profile,
          text: cleanText,
          mimeType: humanMime,
        };
      }
    }
  }

  // Tier 1: Static pre-generated voice pack manifest (Opus with Safari/iOS MP3 fallback)
  const manifest = await loadVoiceManifest({ ...options, fetchImpl, windowObj });
  const manifestMatch = await findManifestEntryWithFallbacks(manifest, cleanText, speaker, hash, options);
  if (manifestMatch?.entry) {
    const manifestEntry = manifestMatch.entry;
    const matchedHash = manifestMatch.hash || hash;
    const baseUrl = normalizeVoiceBaseUrl(options.voiceBaseUrl || manifest?.baseUrl || moduleVoiceBaseUrl);
    const clipCandidates = buildTier1AudioCandidates(manifestEntry, matchedHash, baseUrl, windowObj);
    for (const candidate of clipCandidates) {
      if (options.isCancelled?.()) {
        return { ok: false, tier: 1, cancelled: true, hash: matchedHash, speaker, profile: profile.profile, text: cleanText };
      }
      const codecLabel = candidate.mimeType.includes("ogg") || candidate.mimeType.includes("opus") ? "Opus" : "MP3";
      onStatus?.(`Neural ${codecLabel} (${profile.profile})`);
      const played = await playSource(candidate.url, {
        tier: 1,
        hash: matchedHash,
        mimeType: candidate.mimeType,
        url: candidate.url,
      });
      if (played) {
        return {
          ok: true,
          tier: 1,
          hash: matchedHash,
          speaker,
          profile: profile.profile,
          text: cleanText,
          url: candidate.url,
          mimeType: candidate.mimeType,
        };
      }
    }
  }

  // Tier 2: Browser Cache API / IndexedDB blob cache
  const cached = await readCachedVoiceClip(hash, { ...options, windowObj });
  if (cached && cached.blob) {
    if (options.isCancelled?.()) {
      return { ok: false, tier: 2, cancelled: true, hash, speaker, profile: profile.profile, text: cleanText };
    }
    onStatus?.(`Neural audio cache (${profile.profile})`);
    const played = await playSource(cached.blob, {
      tier: 2,
      mimeType: cached.mimeType,
      source: cached.source,
    });
    if (played) {
      return {
        ok: true,
        tier: 2,
        source: cached.source,
        hash,
        speaker,
        profile: profile.profile,
        text: cleanText,
        mimeType: cached.mimeType,
      };
    }
  }

  // Tier 3: Single-shot live neural TTS fetch (local /api/tts or Edge BYOK /api/ai/tts)
  const liveAudio = await fetchLiveNeuralTts({
    hash,
    text: cleanText,
    profile,
    rate,
    options,
    fetchImpl,
  });
  if (liveAudio && liveAudio.bytes) {
    const blob =
      typeof Blob !== "undefined"
        ? new Blob([liveAudio.bytes], { type: liveAudio.mimeType })
        : liveAudio.bytes;
    await writeCachedVoiceClip(hash, blob, liveAudio.mimeType, { ...options, windowObj });
    if (options.isCancelled?.()) {
      return { ok: false, tier: 3, cancelled: true, hash, speaker, profile: profile.profile, text: cleanText };
    }
    onStatus?.(`Neural TTS (${profile.profile})`);
    const played = await playSource(blob, {
      tier: 3,
      mimeType: liveAudio.mimeType,
      source: liveAudio.source,
    });
    if (played) {
      return {
        ok: true,
        tier: 3,
        source: liveAudio.source,
        cached: true,
        hash,
        speaker,
        profile: profile.profile,
        text: cleanText,
        mimeType: liveAudio.mimeType,
      };
    }
  }

  // Tier 4: Offline window.speechSynthesis fallback strictly as last resort
  if (options.isCancelled?.()) {
    return { ok: false, tier: 4, cancelled: true, hash, speaker, profile: profile.profile, text: cleanText };
  }
  onStatus?.(VOICE_FALLBACK_STATUS);
  const spoke = speakWithBrowserSynthesis(cleanText, options);
  return {
    ok: spoke,
    tier: 4,
    fallback: true,
    hash,
    speaker,
    profile: profile.profile,
    text: cleanText,
  };
}

function collectLinesForSiteVoicePack({ title = "", pages = [] } = {}) {
  const entries = [];
  if (String(title || "").trim()) {
    entries.push({ text: String(title).trim(), speaker: "narrator" });
  }
  for (const page of Array.isArray(pages) ? pages : []) {
    if (typeof page === "string") {
      entries.push({ text: page, speaker: detectSpeakerFromLine(page) });
      continue;
    }
    if (!page || typeof page !== "object") continue;
    const baseSpeaker = page.speaker || "";
    const parts = [page.title, page.subtitle, page.intro, page.description, page.body];
    for (const part of parts) {
      if (typeof part !== "string" || !part.trim()) continue;
      const chunks = chunkTextBySentence(normalizeSpeechText(part), 600);
      for (const chunk of chunks) {
        entries.push({
          text: chunk,
          speaker: baseSpeaker ? normalizeSpeakerId(baseSpeaker) : detectSpeakerFromLine(chunk, { entity: page.entity }),
        });
      }
    }
    if (Array.isArray(page.lines)) {
      for (const line of page.lines) {
        if (typeof line === "string" && line.trim()) {
          entries.push({
            text: line,
            speaker: baseSpeaker ? normalizeSpeakerId(baseSpeaker) : detectSpeakerFromLine(line),
          });
        } else if (line && typeof line === "object" && line.text) {
          entries.push({
            text: line.text,
            speaker: line.speaker ? normalizeSpeakerId(line.speaker) : detectSpeakerFromLine(line.text),
          });
        }
      }
    }
  }
  return entries;
}

export async function generateSiteVoicePack({
  title = "",
  pages = [],
  siteSlug = "",
  provider = "edge",
  ttsUrl = "",
  uploadUrl = "",
  voiceMap = null,
  fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
  cacheStorage = null,
  indexedDB = null,
  onProgress = null,
} = {}) {
  const rawEntries = collectLinesForSiteVoicePack({ title, pages });
  const uniqueMap = new Map();
  for (const entry of rawEntries) {
    const clean = normalizeSpeechText(entry.text);
    if (!clean) continue;
    const speaker = normalizeSpeakerId(entry.speaker || "narrator");
    const hash = await computeVoiceClipHash(clean, speaker);
    if (!uniqueMap.has(hash)) {
      uniqueMap.set(hash, {
        hash,
        text: clean,
        speaker,
        profile: resolveVoiceProfile(speaker, voiceMap),
      });
    }
  }

  const items = Array.from(uniqueMap.values());
  const manifest = {
    version: 1,
    siteSlug: String(siteSlug || "").trim(),
    provider: String(provider || "edge").trim(),
    generatedAt: new Date().toISOString(),
    clips: {},
  };
  const clips = [];
  const uploadedAssets = [];
  const errors = [];

  const isLocal = provider === "local" || provider === "native";
  const resolvedTtsUrl = ttsUrl || (isLocal ? "./api/tts" : "./api/ai/tts");

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    let audioBytes = null;
    let mimeType = "audio/mpeg";
    let ok = false;

    const cached = await readCachedVoiceClip(item.hash, { cacheStorage, indexedDB });
    if (cached && cached.blob) {
      mimeType = cached.mimeType || "audio/mpeg";
      if (typeof cached.blob.arrayBuffer === "function") {
        audioBytes = new Uint8Array(await cached.blob.arrayBuffer());
      } else if (cached.blob instanceof Uint8Array) {
        audioBytes = cached.blob;
      }
    }

    if (!audioBytes && fetchImpl) {
      try {
        const res = await fetchLiveNeuralTts({
          hash: item.hash,
          text: item.text,
          profile: item.profile,
          options: isLocal ? { localTtsUrl: resolvedTtsUrl } : { edgeTtsUrl: resolvedTtsUrl },
          fetchImpl,
        });
        if (res && res.bytes && res.bytes.byteLength > 0) {
          audioBytes = res.bytes;
          mimeType = res.mimeType || "audio/wav";
          await writeCachedVoiceClip(item.hash, audioBytes, mimeType, { cacheStorage, indexedDB });
        }
      } catch (err) {
        errors.push({ hash: item.hash, error: err?.message || "TTS fetch failed" });
      }
    }

    if (audioBytes && audioBytes.byteLength > 0) {
      ok = true;
      const ext = mimeType.includes("wav") ? "wav" : mimeType.includes("ogg") ? "ogg" : "mp3";
      const file = `${item.hash}.${ext}`;
      let clipUrl = `./assets/voice/${file}`;

      if (uploadUrl && fetchImpl) {
        try {
          const uploadResp = await fetchImpl(uploadUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({
              siteSlug: manifest.siteSlug,
              hash: item.hash,
              file,
              mimeType,
              audioBase64: encodeBase64Bytes(audioBytes),
            }),
          });
          if (uploadResp && uploadResp.ok) {
            const upJson = await uploadResp.json().catch(() => null);
            if (upJson?.url) {
              clipUrl = upJson.url;
            }
            uploadedAssets.push({ hash: item.hash, file, url: clipUrl, mimeType });
          }
        } catch (err) {
          errors.push({ hash: item.hash, error: err?.message || "Asset upload failed" });
        }
      }

      manifest.clips[item.hash] = {
        hash: item.hash,
        file,
        url: clipUrl,
        speaker: item.speaker,
        profile: item.profile.profile,
        voice: isLocal ? item.profile.edgeVoice : item.profile.geminiVoice,
        mimeType,
        byteSize: audioBytes.byteLength,
        textPreview: item.text.slice(0, 80),
      };
      clips.push({ hash: item.hash, file, mimeType, bytes: audioBytes });
    } else {
      errors.push({ hash: item.hash, error: "Neural TTS unavailable for clip" });
    }

    onProgress?.({ completed: i + 1, total: items.length, hash: item.hash, ok });
  }

  return {
    ok: clips.length > 0 || items.length === 0,
    siteSlug: manifest.siteSlug,
    manifest,
    clips,
    uploadedAssets,
    errors,
  };
}

const IN_APP_BROWSER_RE =
  /(?:\bwv\)|FBAN|FBAV|Instagram|Line\/|Discord|MicroMessenger|Telegram|GSA\/|LinkedInApp|Reddit|WhatsApp|Snapchat|TikTok|Slack)/i;

export function isLikelyInAppBrowser(
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
) {
  if (typeof userAgent !== "string" || !userAgent) {
    return false;
  }
  return IN_APP_BROWSER_RE.test(userAgent);
}

export function classifyMicError(errCode, context = {}) {
  const code = String(errCode || "unknown").trim().toLowerCase();
  const isSecureContext = context.isSecureContext !== false;
  const userAgent =
    typeof context.userAgent === "string"
      ? context.userAgent
      : typeof navigator !== "undefined"
        ? navigator.userAgent || ""
        : "";
  const inAppBrowser =
    context.inAppBrowser !== undefined
      ? Boolean(context.inAppBrowser)
      : isLikelyInAppBrowser(userAgent);
  const isAndroid = /Android/i.test(userAgent);
  const isIos = /(?:iPhone|iPad|iPod)/i.test(userAgent);
  const micPermissionState = String(context.micPermissionState || "unknown").toLowerCase();
  const hasGetUserMedia = Boolean(context.hasGetUserMedia);
  const errMessage = String(context.errMessage || "").trim();
  const errSuffix = errMessage ? ` [${code}: ${errMessage}]` : ` [${code}]`;

  if (!isSecureContext) {
    return {
      code,
      message: "Mic denied: voice input requires HTTPS (or localhost).",
      showUnlock: false,
    };
  }

  if (inAppBrowser && (code === "not-allowed" || code === "service-not-allowed" || code === "permission-denied")) {
    return {
      code,
      message:
        "Mic denied in in-app browser. Open this link in Chrome or Safari and allow Microphone.",
      showUnlock: false,
    };
  }

  if (code === "service-not-allowed") {
    if (isAndroid) {
      return {
        code,
        message: `Browser speech recognition service is unavailable on this Android browser. Use Audio > Record Voiceover or allow Google Speech Services / Microphone.${errSuffix}`,
        showUnlock: hasGetUserMedia && micPermissionState !== "granted",
      };
    }
    if (isIos) {
      return {
        code,
        message: `Mic blocked by iOS speech service (enable Settings > Keyboard > Dictation and use Safari).${errSuffix}`,
        showUnlock: hasGetUserMedia && micPermissionState !== "granted",
      };
    }
    return {
      code,
      message: `Mic blocked by OS or browser speech service (on iOS, enable Settings > Keyboard > Dictation and use Safari).${errSuffix}`,
      showUnlock: hasGetUserMedia && micPermissionState !== "granted",
    };
  }

  if (code === "not-allowed" || code === "permission-denied") {
    if (isAndroid) {
      return {
        code,
        message:
          micPermissionState === "denied"
            ? `Mic blocked in Android browser or OS settings. Allow Microphone in site settings and Android Settings > Apps > Browser > Permissions > Microphone, then tap Unlock Mic.${errSuffix}`
            : `Mic access denied on Android. Allow Microphone in Android Settings > Apps > Browser > Permissions > Microphone and browser site settings, then tap Unlock Mic.${errSuffix}`,
        showUnlock: hasGetUserMedia,
      };
    }
    if (micPermissionState === "denied") {
      return {
        code,
        message: `Mic blocked in browser settings. Allow Microphone for this site in your browser settings, then tap Unlock Mic.${errSuffix}`,
        showUnlock: hasGetUserMedia,
      };
    }
    return {
      code,
      message: hasGetUserMedia
        ? `Mic access denied. Tap Unlock Mic or allow Microphone in browser site settings.${errSuffix}`
        : `Mic access denied. Allow Microphone for this site in your browser settings.${errSuffix}`,
      showUnlock: hasGetUserMedia,
    };
  }

  if (code === "audio-capture" || code === "notreadableerror" || code === "trackstarterror") {
    return {
      code,
      message: `No microphone detected or mic is busy in another app.${errSuffix}`,
      showUnlock: hasGetUserMedia && micPermissionState !== "granted",
    };
  }

  if (code === "no-speech") {
    return {
      code,
      message: "No speech detected — tap Push to Talk and speak clearly.",
      showUnlock: false,
    };
  }

  return {
    code,
    message: `Mic error: ${code}${errMessage ? ` (${errMessage})` : ""}`,
    showUnlock: hasGetUserMedia && micPermissionState !== "granted",
  };
}

function readPref(storage, key, fallback = null) {
  try {
    const val = storage?.getItem?.(key);
    return val === null || val === undefined ? fallback : val;
  } catch {
    return fallback;
  }
}

function writePref(storage, key, val) {
  try {
    storage?.setItem?.(key, String(val));
  } catch {
    // Ignore storage restriction
  }
}

function createTimeoutSignal(timeoutMs) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(timeoutMs);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeoutMs);
  return controller.signal;
}

function resolveRecognitionConstructor(windowObj) {
  if (!windowObj) {
    return null;
  }
  return windowObj.SpeechRecognition || windowObj.webkitSpeechRecognition || null;
}

function resolveSpeechSynthesis(windowObj) {
  if (!windowObj || !("speechSynthesis" in windowObj)) {
    return null;
  }
  return windowObj.speechSynthesis || null;
}

export function buildSceneDescriptionText(app) {
  const scene = typeof app?.getScene === "function" ? app.getScene() : null;
  if (!scene || !scene.room) {
    return "Scene not loaded yet.";
  }
  const room = scene.room;
  const things = Array.isArray(scene.things) ? scene.things : [];
  const inventory = Array.isArray(scene.inventory) ? scene.inventory : [];
  const exits = room.exits && typeof room.exits === "object" ? Object.keys(room.exits) : [];
  const auth = Boolean(scene.flags?.authenticated);

  const parts = [
    `${room.name || room.id} (route ${room.route || "/"}).`,
    room.description ? `${room.description}` : "",
    exits.length ? `Exits: ${exits.join(", ")}.` : "No exits listed.",
    things.length
      ? `Visible objects (${things.length}): ${things.map((t) => t.name || t.id).join(", ")}.`
      : "No objects visible in this room.",
    inventory.length
      ? `Inventory: ${inventory.map((t) => t.name || t.id).join(", ")}.`
      : "Inventory is empty.",
    `Authentication status: ${auth ? "authenticated" : "not authenticated"}.`,
  ];
  return parts.filter(Boolean).join(" ");
}

export function initSpeechControls(app, options = {}) {
  const doc = options.doc || (typeof document !== "undefined" ? document : null);
  const windowObj = options.windowObj || (typeof window !== "undefined" ? window : null);
  const navigatorObj = options.navigatorObj || (typeof navigator !== "undefined" ? navigator : null);
  const storage = options.storage || windowObj?.localStorage || null;

  const slot =
    options.slotEl ||
    (typeof app?.getSpeechSlot === "function"
      ? app.getSpeechSlot()
      : doc?.getElementById?.("speech-controls-slot") || null);
  if (!slot || !doc) {
    return null;
  }

  const RecognitionCtor =
    options.RecognitionCtor !== undefined
      ? options.RecognitionCtor
      : resolveRecognitionConstructor(windowObj);
  const synth =
    options.synth !== undefined ? options.synth : resolveSpeechSynthesis(windowObj);
  const isSecureContext = windowObj?.isSecureContext !== false;
  const userAgent =
    typeof options.userAgent === "string"
      ? options.userAgent
      : navigatorObj?.userAgent || "";
  const inAppBrowser = isLikelyInAppBrowser(userAgent);
  const mediaDevices = navigatorObj?.mediaDevices || null;
  const hasGetUserMedia = typeof mediaDevices?.getUserMedia === "function";
  const hasMediaRecorder = typeof windowObj?.MediaRecorder === "function" && hasGetUserMedia;

  const hasNeuralAudioCapability = (() => {
    if (options.enableNeuralCascade === false) return false;
    if (options.enableNeuralCascade === true) return true;
    const hasCustomWindow = options.windowObj !== undefined && options.windowObj !== null;
    const hasAudio =
      typeof options.playAudio === "function" ||
      typeof windowObj?.Audio === "function" ||
      (!hasCustomWindow && typeof globalThis.Audio === "function");
    const hasManifestClips = Boolean(
      moduleVoiceManifest?.clips && Object.keys(moduleVoiceManifest.clips).length > 0,
    );
    return Boolean(
      hasAudio &&
        (options.voiceManifest ||
          options.voiceBaseUrl ||
          hasManifestClips ||
          options.cacheStorage ||
          options.indexedDB ||
          options.localTtsUrl ||
          options.edgeTtsUrl ||
          windowObj?.caches ||
          windowObj?.indexedDB ||
          windowObj?.location),
    );
  })();
  const ttsCapable = Boolean(synth || hasNeuralAudioCapability);

  let listening = false;
  let ttsEnabled = Boolean(ttsCapable && readPref(storage, SPEECH_TTS_KEY, "false") === "true");
  let earconsEnabled = readPref(storage, SPEECH_EARCONS_KEY, "true") !== "false";
  let speechRate = Number(readPref(storage, SPEECH_RATE_KEY, "1")) || 1;
  if (![0.85, 1, 1.25, 1.5].includes(speechRate)) {
    speechRate = 1;
  }
  let selectedVoiceKey = readPref(storage, SPEECH_VOICE_KEY, "");
  let speechQueueToken = 0;
  let bridgeEnabled = false;
  let activeRecognition = null;
  let activeRecorder = null;
  let micPermissionState = "unknown";
  let cueAudioCtx = null;

  const webSpeechMicCanRun = Boolean(RecognitionCtor && isSecureContext);
  const micCanRun = Boolean(webSpeechMicCanRun || (hasMediaRecorder && isSecureContext));

  function setBgmDucking(active) {
    try {
      app?.getTrackerController?.()?.setDucking?.(Boolean(active));
    } catch {
      // Optional tracker integration
    }
  }

  function playEarcon(kind = "ok") {
    if (!earconsEnabled) {
      return;
    }
    const Ctor = windowObj?.AudioContext || windowObj?.webkitAudioContext;
    if (!Ctor) {
      return;
    }
    try {
      if (!cueAudioCtx) {
        cueAudioCtx = new Ctor();
      }
      if (cueAudioCtx.state === "suspended") {
        cueAudioCtx.resume?.().catch(() => null);
      }
      const now = cueAudioCtx.currentTime;
      const notes =
        kind === "error"
          ? [220, 165]
          : kind === "nav"
            ? [440, 554.37, 659.25]
            : [523.25, 659.25];
      notes.forEach((freq, idx) => {
        const osc = cueAudioCtx.createOscillator();
        const gain = cueAudioCtx.createGain();
        osc.type = kind === "error" ? "sawtooth" : "triangle";
        osc.frequency.setValueAtTime(freq, now + idx * 0.055);
        gain.gain.setValueAtTime(0.08, now + idx * 0.055);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.055 + 0.11);
        osc.connect(gain);
        gain.connect(cueAudioCtx.destination);
        osc.start(now + idx * 0.055);
        osc.stop(now + idx * 0.055 + 0.12);
      });
    } catch {
      // Ignore Web Audio cue errors
    }
  }

  function getRankedVoices() {
    if (!synth || typeof synth.getVoices !== "function") {
      return [];
    }
    try {
      return rankVoices(synth.getVoices());
    } catch {
      return [];
    }
  }

  let activeAudioStop = null;

  function stopActiveAudio() {
    if (typeof activeAudioStop === "function") {
      try {
        activeAudioStop();
      } catch {
        // Ignore audio stop errors
      }
      activeAudioStop = null;
    }
  }

  function hasNeuralCascadeSupport() {
    return hasNeuralAudioCapability;
  }

  function buildCascadeOptions(token, extra = {}) {
    const transport = typeof app?.getTransport === "function" ? app.getTransport() : null;
    const authState =
      typeof app?.getAuthController === "function"
        ? app.getAuthController()?.getState?.()
        : null;
    const scene = typeof app?.getScene === "function" ? app.getScene() : null;
    return {
      windowObj,
      synth,
      UtteranceCtor: windowObj?.SpeechSynthesisUtterance,
      selectedVoiceKey,
      rate: speechRate,
      scene,
      transportMode: transport?.mode || "",
      bridgeEnabled,
      isAuthenticated: Boolean(authState?.authenticated || authState?.user),
      voiceBaseUrl: options.voiceBaseUrl,
      voiceManifestUrl: options.voiceManifestUrl,
      manifest: options.voiceManifest,
      voiceMap: options.voiceMap,
      localTtsUrl: options.localTtsUrl,
      edgeTtsUrl: options.edgeTtsUrl,
      ttsModel: options.ttsModel,
      fetchImpl: options.fetchImpl,
      cacheStorage: options.cacheStorage,
      indexedDB: options.indexedDB,
      playAudio: options.playAudio,
      announce: (msg) => app?.announce?.(msg),
      setBgmDucking: (active) => setBgmDucking(active || listening),
      onStatus: (msg) => setStatus(msg),
      isCancelled: () => token !== speechQueueToken,
      onRegisterStop: (stopFn) => {
        activeAudioStop = stopFn;
      },
      ...extra,
    };
  }

  function speakText(text, speakOpts = {}) {
    const clean = sanitizeForSpeech(text);
    if (!clean) {
      return false;
    }
    unlockSharedVoiceAudio(windowObj);
    speechQueueToken += 1;
    const token = speechQueueToken;
    stopActiveAudio();
    synth?.cancel?.();

    if (hasNeuralCascadeSupport()) {
      void resolveAndPlaySpeechAudio(text, buildCascadeOptions(token, speakOpts));
      return true;
    }

    const UtteranceCtor = windowObj?.SpeechSynthesisUtterance;
    if (!synth || typeof UtteranceCtor === "undefined") {
      app?.announce?.(clean);
      return false;
    }
    const chunks = chunkTextBySentence(clean, 240);
    if (chunks.length === 0) {
      return false;
    }
    const ranked = getRankedVoices();
    const chosenVoice =
      (selectedVoiceKey && ranked.find((v) => (v.voiceURI || v.name) === selectedVoiceKey)) ||
      ranked[0] ||
      null;
    setBgmDucking(true);

    let idx = 0;
    const speakNextChunk = () => {
      if (token !== speechQueueToken) {
        return;
      }
      if (idx >= chunks.length) {
        setBgmDucking(listening);
        return;
      }
      const utterance = new UtteranceCtor(chunks[idx]);
      idx += 1;
      utterance.rate = speechRate;
      if (chosenVoice) {
        utterance.voice = chosenVoice;
        utterance.lang = chosenVoice.lang || "en-US";
      } else {
        utterance.lang = "en-US";
      }
      utterance.onend = () => speakNextChunk();
      utterance.onerror = () => {
        if (token === speechQueueToken) {
          setBgmDucking(listening);
        }
      };
      synth.speak(utterance);
    };
    speakNextChunk();
    return true;
  }

  function speakResponseMessages(response) {
    if (!response) {
      return;
    }
    const messages = Array.isArray(response.messages)
      ? response.messages.map((item) => String(item).trim()).filter(Boolean)
      : [];
    if (messages.length === 0) {
      return;
    }
    if (messages.length > 1 && hasNeuralCascadeSupport()) {
      unlockSharedVoiceAudio(windowObj);
      speechQueueToken += 1;
      const token = speechQueueToken;
      stopActiveAudio();
      synth?.cancel?.();
      void (async () => {
        for (const msg of messages) {
          if (token !== speechQueueToken) break;
          await resolveAndPlaySpeechAudio(msg, buildCascadeOptions(token));
        }
      })();
      return;
    }
    speakText(messages.join(" "));
  }

  function stopSpeaking() {
    speechQueueToken += 1;
    stopActiveAudio();
    if (synth) {
      synth.cancel();
    }
    setBgmDucking(listening);
    setStatus("Speech stopped");
  }

  const pttBtn = doc.createElement("button");
  pttBtn.type = "button";
  pttBtn.id = "voice-ptt-btn";
  pttBtn.className = "action-btn speech-btn";
  pttBtn.setAttribute("aria-pressed", "false");
  pttBtn.title = "Voice command input (Alt+V)";
  pttBtn.textContent = micCanRun
    ? "Push to Talk"
    : !isSecureContext
      ? "Mic Needs HTTPS"
      : "Mic Unavailable";
  if (!micCanRun) {
    pttBtn.disabled = true;
    pttBtn.title = !isSecureContext
      ? "Microphone requires HTTPS (or localhost)."
      : "Speech recognition is not available in this browser.";
  }

  const unlockBtn = doc.createElement("button");
  unlockBtn.type = "button";
  unlockBtn.id = "voice-mic-unlock-btn";
  unlockBtn.className = "action-btn speech-btn";
  unlockBtn.textContent = "Unlock Mic";
  unlockBtn.hidden = true;

  const ttsBtn = doc.createElement("button");
  ttsBtn.type = "button";
  ttsBtn.id = "voice-tts-btn";
  ttsBtn.className = "action-btn speech-btn";
  ttsBtn.setAttribute("aria-pressed", String(ttsEnabled));
  ttsBtn.title = "Toggle automatic read-aloud of game responses (Alt+R)";
  ttsBtn.textContent = !ttsCapable
    ? "TTS Unavailable"
    : ttsEnabled
      ? "Read Aloud: On"
      : "Read Aloud: Off";
  if (!ttsCapable) {
    ttsBtn.disabled = true;
    ttsBtn.title = "Web Speech synthesis is not available in this browser.";
  }

  const stopBtn = doc.createElement("button");
  stopBtn.type = "button";
  stopBtn.id = "voice-stop-btn";
  stopBtn.className = "action-btn speech-btn";
  stopBtn.title = "Stop speaking immediately (Escape)";
  stopBtn.textContent = "Stop Speech";

  const describeBtn = doc.createElement("button");
  describeBtn.type = "button";
  describeBtn.id = "voice-describe-btn";
  describeBtn.className = "action-btn speech-btn";
  describeBtn.title = "Describe current room, exits, objects, and inventory (Alt+D)";
  describeBtn.textContent = "Describe Scene";

  const rateWrap = doc.createElement("span");
  rateWrap.className = "speech-rate-wrap";
  const rateLabel = doc.createElement("label");
  rateLabel.htmlFor = "voice-rate-select";
  rateLabel.textContent = "Rate";
  const rateSelect = doc.createElement("select");
  rateSelect.id = "voice-rate-select";
  rateSelect.className = "speech-rate-select";
  for (const val of ["0.85", "1", "1.25", "1.5"]) {
    const opt = doc.createElement("option");
    opt.value = val;
    opt.textContent = `${val === "1" ? "1.0" : val}x`;
    if (Number(val) === speechRate) {
      opt.selected = true;
    }
    rateSelect.append(opt);
  }
  rateSelect.value = String(speechRate);
  rateWrap.append(rateLabel, rateSelect);

  const voiceWrap = doc.createElement("span");
  voiceWrap.className = "speech-voice-wrap";
  const voiceLabel = doc.createElement("label");
  voiceLabel.htmlFor = "voice-select";
  voiceLabel.textContent = "Voice";
  const voiceSelect = doc.createElement("select");
  voiceSelect.id = "voice-select";
  voiceSelect.name = "voice";
  voiceSelect.className = "speech-voice-select";
  voiceSelect.setAttribute("aria-label", "Speech voice");
  if (!synth) {
    voiceSelect.disabled = true;
  }
  function populateVoiceSelect() {
    const ranked = getRankedVoices();
    const opts = [];
    if (ranked.length > 0) {
      for (const v of ranked) {
        const opt = doc.createElement("option");
        const key = v.voiceURI || v.name;
        opt.value = key;
        opt.textContent = `${v.name}${v.lang ? ` (${v.lang})` : ""}`;
        opts.push(opt);
      }
      const autoOpt = doc.createElement("option");
      autoOpt.value = "";
      autoOpt.textContent = "Auto (Best Voice)";
      opts.push(autoOpt);
      voiceSelect.replaceChildren(...opts);
      const matched =
        selectedVoiceKey && ranked.find((v) => (v.voiceURI || v.name) === selectedVoiceKey);
      const targetKey = matched
        ? matched.voiceURI || matched.name
        : ranked[0].voiceURI || ranked[0].name;
      voiceSelect.value = targetKey;
      for (const opt of opts) {
        if (opt.value === targetKey) opt.selected = true;
      }
    } else {
      const autoOpt = doc.createElement("option");
      autoOpt.value = "";
      autoOpt.textContent = !synth ? "Auto (Unavailable)" : "Auto (System)";
      autoOpt.selected = true;
      voiceSelect.replaceChildren(autoOpt);
      voiceSelect.value = "";
    }
  }
  populateVoiceSelect();
  if (synth && typeof synth.addEventListener === "function") {
    synth.addEventListener("voiceschanged", populateVoiceSelect);
  } else if (synth && "onvoiceschanged" in synth) {
    synth.onvoiceschanged = populateVoiceSelect;
  }
  voiceWrap.append(voiceLabel, voiceSelect);

  const earconsBtn = doc.createElement("button");
  earconsBtn.type = "button";
  earconsBtn.id = "voice-earcons-btn";
  earconsBtn.className = "action-btn speech-btn";
  earconsBtn.setAttribute("aria-pressed", String(earconsEnabled));
  earconsBtn.title = "Toggle subtle Web Audio cues for navigation, success, and errors (Alt+C)";
  earconsBtn.textContent = earconsEnabled ? "Audio Cues: On" : "Audio Cues: Off";

  const bridgeBtn = doc.createElement("button");
  bridgeBtn.type = "button";
  bridgeBtn.id = "voice-bridge-btn";
  bridgeBtn.className = "action-btn speech-btn";
  bridgeBtn.setAttribute("aria-pressed", "false");
  bridgeBtn.textContent = "Local AI Bridge: Off";

  const statusSpan = doc.createElement("span");
  statusSpan.id = "speech-status";
  statusSpan.className = "speech-status";
  statusSpan.textContent = !isSecureContext
    ? "Microphone requires HTTPS (or localhost)."
    : webSpeechMicCanRun
      ? "Audio & Voice ready (Alt+D describe, Alt+R read)"
      : hasMediaRecorder
        ? "Audio cues & local Whisper mic ready"
        : "Screen-reader & audio cues ready (Alt+D describe)";

  slot.replaceChildren(
    describeBtn,
    ttsBtn,
    stopBtn,
    rateWrap,
    voiceWrap,
    pttBtn,
    unlockBtn,
    earconsBtn,
    bridgeBtn,
    statusSpan,
  );

  function setStatus(text) {
    statusSpan.textContent = text;
  }

  function updatePttButton(isListening) {
    listening = isListening;
    pttBtn.setAttribute("aria-pressed", String(isListening));
    setBgmDucking(isListening);
    if (micCanRun) {
      pttBtn.textContent = isListening ? "Listening... (Stop)" : "Push to Talk";
    }
  }

  if (micCanRun && typeof navigatorObj?.permissions?.query === "function") {
    try {
      Promise.resolve(navigatorObj.permissions.query({ name: "microphone" }))
        .then((permStatus) => {
          if (permStatus && typeof permStatus.state === "string") {
            micPermissionState = permStatus.state;
            if (micPermissionState === "denied") {
              setStatus(
                /Android/i.test(userAgent)
                  ? "Mic blocked in Android browser or OS settings. Allow Microphone, then tap Unlock Mic."
                  : "Mic blocked in browser settings. Allow Microphone for this site, then tap Unlock Mic.",
              );
              unlockBtn.hidden = !hasGetUserMedia;
            }
          }
          if (typeof permStatus?.addEventListener === "function") {
            permStatus.addEventListener("change", () => {
              micPermissionState = permStatus.state;
              if (micPermissionState === "granted") {
                unlockBtn.hidden = true;
                setStatus("Microphone allowed — tap Push to Talk");
              } else if (micPermissionState === "denied") {
                unlockBtn.hidden = !hasGetUserMedia;
              }
            });
          }
        })
        .catch(() => {
          // Safari and some mobile browsers throw on { name: "microphone" }
        });
    } catch {
      // Ignore synchronous Permissions API refusal
    }
  }

  unlockBtn.addEventListener("click", async () => {
    if (!hasGetUserMedia) {
      setStatus("Allow Microphone access in your browser site settings.");
      unlockBtn.hidden = true;
      return;
    }
    try {
      const stream = await mediaDevices.getUserMedia({ audio: true });
      if (stream && typeof stream.getTracks === "function") {
        for (const track of stream.getTracks()) {
          track?.stop?.();
        }
      }
      micPermissionState = "granted";
      unlockBtn.hidden = true;
      setStatus("Microphone unlocked — tap Push to Talk");
    } catch (err) {
      const errName = err?.name || "";
      if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
        micPermissionState = "denied";
      }
      const classified = classifyMicError(errName || "not-allowed", {
        isSecureContext,
        inAppBrowser,
        userAgent,
        micPermissionState,
        hasGetUserMedia,
        errMessage: err?.message || "",
      });
      unlockBtn.hidden = !classified.showUnlock;
      setStatus(classified.message);
    }
  });

  async function tryLocalAiIntent(transcript) {
    const transport = typeof app?.getTransport === "function" ? app.getTransport() : null;
    const endpoint = transport?.mode === "server" ? "./api/intent" : LOCAL_AI_INTENT_URL;
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ text: transcript }),
      signal: createTimeoutSignal(3500),
    });
    const data = await resp.json();
    return { status: resp.status, ok: resp.ok, data };
  }

  async function handleSpokenTranscript(transcript) {
    const clean = String(transcript || "").trim();
    if (!clean || !app) {
      return;
    }

    if (!bridgeEnabled) {
      setStatus(`Recognized: "${clean}"`);
      await app.runCommand(clean);
      return;
    }

    setStatus(`Bridging "${clean}" to localhost AI...`);
    try {
      const result = await tryLocalAiIntent(clean);
      const payload = result.data;
      if (payload?.action?.verb && typeof app.runAction === "function") {
        setStatus(`AI bridged "${clean}"`);
        await app.runAction(
          payload.action.verb,
          payload.action.direct ?? null,
          payload.action.indirect ?? null,
          payload.action.payload ?? {},
          `[VOICE AI] ${clean}`,
        );
        return;
      }
      if (payload?.scene && typeof app.renderScene === "function") {
        setStatus(`AI executed "${clean}"`);
        app.renderScene(payload);
        if (typeof app.appendTranscriptEntry === "function") {
          app.appendTranscriptEntry(`[VOICE AI] ${clean}`, payload);
        }
        return;
      }
    } catch {
      setStatus(`Local AI unavailable; parsed "${clean}" locally`);
      await app.runCommand(clean);
      return;
    }

    setStatus(`Parsed "${clean}" locally`);
    await app.runCommand(clean);
  }

  async function runMediaRecorderFallback() {
    if (!hasMediaRecorder) {
      return;
    }
    if (listening && activeRecorder) {
      activeRecorder.stop();
      updatePttButton(false);
      setStatus("Uploading voice clip to local Whisper...");
      return;
    }
    try {
      const stream = await mediaDevices.getUserMedia({ audio: true });
      const chunks = [];
      const recorder = new windowObj.MediaRecorder(stream);
      activeRecorder = recorder;
      updatePttButton(true);
      setStatus("Recording voice for local Whisper (tap again to send)...");

      recorder.ondataavailable = (ev) => {
        if (ev?.data?.size > 0) {
          chunks.push(ev.data);
        }
      };
      recorder.onstop = async () => {
        activeRecorder = null;
        updatePttButton(false);
        stream.getTracks().forEach((t) => t?.stop?.());
        try {
          const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
          const fd = new FormData();
          fd.append("audio", blob, "voice.webm");
          const transport = typeof app?.getTransport === "function" ? app.getTransport() : null;
          const endpoint = transport?.mode === "server" ? "./api/voice" : LOCAL_AI_VOICE_URL;
          const resp = await fetch(endpoint, { method: "POST", body: fd });
          const data = await resp.json().catch(() => null);
          if (data?.transcript) {
            await handleSpokenTranscript(data.transcript);
          } else if (data?.messages && typeof app?.renderScene === "function") {
            app.renderScene(data);
          } else {
            setStatus("Local Whisper endpoint did not return a transcript.");
          }
        } catch {
          setStatus("Local Whisper endpoint (127.0.0.1:8080/api/voice) unreachable.");
        }
      };
      recorder.start();
    } catch (err) {
      updatePttButton(false);
      const classified = classifyMicError(err?.name || "not-allowed", {
        isSecureContext,
        inAppBrowser,
        userAgent,
        micPermissionState,
        hasGetUserMedia,
        errMessage: err?.message || "",
      });
      unlockBtn.hidden = !classified.showUnlock;
      setStatus(classified.message);
    }
  }

  pttBtn.addEventListener("click", () => {
    if (!micCanRun) {
      return;
    }
    if (!webSpeechMicCanRun && hasMediaRecorder) {
      void runMediaRecorderFallback();
      return;
    }
    if (listening && activeRecognition) {
      activeRecognition.stop();
      updatePttButton(false);
      setStatus("Microphone stopped");
      return;
    }

    const recognition = new RecognitionCtor();
    activeRecognition = recognition;
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    updatePttButton(true);
    setStatus("Listening for voice command...");

    recognition.onresult = (event) => {
      unlockBtn.hidden = true;
      const transcript = event.results?.[0]?.[0]?.transcript || "";
      if (transcript.trim()) {
        handleSpokenTranscript(transcript);
      } else {
        setStatus("No speech transcript detected");
      }
    };

    recognition.onerror = (event) => {
      updatePttButton(false);
      activeRecognition = null;
      const classified = classifyMicError(event?.error, {
        isSecureContext,
        inAppBrowser,
        userAgent,
        micPermissionState,
        hasGetUserMedia,
        errMessage: event?.message || "",
      });
      unlockBtn.hidden = !classified.showUnlock;
      setStatus(classified.message);
    };

    recognition.onend = () => {
      updatePttButton(false);
      activeRecognition = null;
    };

    try {
      recognition.start();
    } catch {
      updatePttButton(false);
      activeRecognition = null;
      setStatus(
        inAppBrowser
          ? "Could not start microphone in in-app browser. Open in Chrome or Safari."
          : "Could not start microphone",
      );
    }
  });

  function emitAudioState() {
    const EventCtor = windowObj?.CustomEvent || globalThis.CustomEvent;
    if (typeof windowObj?.dispatchEvent === "function" && typeof EventCtor === "function") {
      windowObj.dispatchEvent(
        new EventCtor("lsl:audio-state", {
          detail: {
            ttsEnabled,
            ttsAvailable: ttsCapable,
            earconsEnabled,
          },
        }),
      );
    }
  }

  function toggleTts() {
    if (!ttsCapable) {
      return false;
    }
    unlockSharedVoiceAudio(windowObj);
    ttsEnabled = !ttsEnabled;
    writePref(storage, SPEECH_TTS_KEY, String(ttsEnabled));
    ttsBtn.setAttribute("aria-pressed", String(ttsEnabled));
    ttsBtn.textContent = ttsEnabled ? "Read Aloud: On" : "Read Aloud: Off";
    if (!ttsEnabled) {
      stopSpeaking();
      setStatus("Read aloud off");
      emitAudioState();
      return ttsEnabled;
    }
    setStatus("Read aloud on");
    readActiveContent();
    emitAudioState();
    return ttsEnabled;
  }

  function describeScene() {
    unlockSharedVoiceAudio(windowObj);
    const summary = buildSceneDescriptionText(app);
    setStatus("Described current scene");
    app?.announce?.(summary);
    if (synth || hasNeuralCascadeSupport()) {
      speakText(summary);
    }
    return summary;
  }

  function readActiveContent() {
    unlockSharedVoiceAudio(windowObj);
    const mode = typeof app?.getMode === "function" ? app.getMode() : "adventure";
    if (mode === "browse") {
      const reader = doc?.querySelector?.("#browse-article-reader");
      const readerVisible =
        reader &&
        !reader.closest?.("[inert]") &&
        !reader.closest?.("[hidden]");
      let parts = [];
      if (readerVisible) {
        const title = reader.querySelector?.("#article-reader-title")?.textContent?.trim();
        const body = reader.querySelector?.(".article-body")?.textContent?.trim();
        parts = [title, body].filter(Boolean);
      } else {
        const browseView = doc?.querySelector?.("#browse-view");
        const heading = browseView?.querySelector?.("#browse-heading")?.textContent?.trim();
        const desc = browseView?.querySelector?.(".browse-description")?.textContent?.trim();
        parts = [heading, desc].filter(Boolean);
      }
      const joined = parts.join(". ").trim();
      if (joined) {
        setStatus("Reading page aloud");
        return speakText(joined);
      }
      return describeScene();
    }
    if (mode === "wizard") {
      const scene = typeof app?.getScene === "function" ? app.getScene() : null;
      const summary = `Build mode: ${scene?.title || "Workspace"} (${scene?.room?.route || "/"}).`;
      setStatus("Read build summary");
      return speakText(summary);
    }
    const last = typeof app?.getLastResponse === "function" ? app.getLastResponse() : null;
    if (last) {
      speakResponseMessages(last);
      return true;
    }
    describeScene();
    return Boolean(synth);
  }

  function toggleEarcons() {
    earconsEnabled = !earconsEnabled;
    writePref(storage, SPEECH_EARCONS_KEY, String(earconsEnabled));
    earconsBtn.setAttribute("aria-pressed", String(earconsEnabled));
    earconsBtn.textContent = earconsEnabled ? "Audio Cues: On" : "Audio Cues: Off";
    setStatus(earconsEnabled ? "Audio cues on" : "Audio cues off");
    if (earconsEnabled) {
      playEarcon("ok");
    }
    emitAudioState();
    return earconsEnabled;
  }

  emitAudioState();

  ttsBtn.addEventListener("click", toggleTts);
  stopBtn.addEventListener("click", stopSpeaking);
  describeBtn.addEventListener("click", describeScene);
  earconsBtn.addEventListener("click", toggleEarcons);

  rateSelect.addEventListener("change", () => {
    const val = Number(rateSelect.value) || 1;
    speechRate = val;
    writePref(storage, SPEECH_RATE_KEY, String(val));
    setStatus(`Speech rate ${val}x`);
  });

  voiceSelect.addEventListener("change", () => {
    selectedVoiceKey = voiceSelect.value || "";
    writePref(storage, SPEECH_VOICE_KEY, selectedVoiceKey);
    const chosenLabel =
      voiceSelect.options?.[voiceSelect.selectedIndex]?.textContent || selectedVoiceKey || "Auto";
    setStatus(`Speech voice: ${chosenLabel}`);
  });

  bridgeBtn.addEventListener("click", () => {
    bridgeEnabled = !bridgeEnabled;
    bridgeBtn.setAttribute("aria-pressed", String(bridgeEnabled));
    bridgeBtn.textContent = bridgeEnabled ? "Local AI Bridge: On" : "Local AI Bridge: Off";
    setStatus(
      bridgeEnabled
        ? "Bridge enabled (127.0.0.1:8080/api/intent)"
        : "Bridge disabled (local parser active)",
    );
  });

  if (hasNeuralAudioCapability) {
    void loadVoiceManifest({
      windowObj,
      fetchImpl: options.fetchImpl,
      voiceBaseUrl: options.voiceBaseUrl,
      voiceManifestUrl: options.voiceManifestUrl,
      manifest: options.voiceManifest,
    });
  }

  if (typeof windowObj?.addEventListener === "function") {
    const onFirstUserGesture = () => {
      unlockSharedVoiceAudio(windowObj);
    };
    windowObj.addEventListener("pointerdown", onFirstUserGesture, { once: true, passive: true });
    windowObj.addEventListener("touchstart", onFirstUserGesture, { once: true, passive: true });
    windowObj.addEventListener("click", onFirstUserGesture, { once: true, passive: true });
    windowObj.addEventListener("keydown", onFirstUserGesture, { once: true, passive: true });

    windowObj.addEventListener("lsl:turn", (event) => {
      const label = String(event?.detail?.label || "");
      const res = event?.detail?.response;
      if (!label.startsWith("[INIT")) {
        const hasMoveDiff = Array.isArray(res?.diffs) && res.diffs.some((d) => d?.type === "enter");
        if (res && res.ok === false) {
          playEarcon("error");
        } else if (hasMoveDiff) {
          playEarcon("nav");
        } else if (res) {
          playEarcon("ok");
        }
      }
      if (!ttsEnabled || (!synth && !hasNeuralCascadeSupport()) || label.startsWith("[INIT")) {
        return;
      }
      speakResponseMessages(res);
    });

    windowObj.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        stopSpeaking();
        return;
      }
      if (!event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      const tag = String(event.target?.tagName || "").toUpperCase();
      const editingText =
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        (tag === "INPUT" &&
          !["button", "submit", "checkbox", "radio"].includes(
            String(event.target?.type || "").toLowerCase(),
          ));
      if (editingText) {
        return;
      }
      const k = String(event.key || "").toLowerCase();
      if (k === "r") {
        event.preventDefault();
        toggleTts();
      } else if (k === "d") {
        event.preventDefault();
        describeScene();
      } else if (k === "v" && micCanRun) {
        event.preventDefault();
        pttBtn.click();
      } else if (k === "c") {
        event.preventDefault();
        toggleEarcons();
      }
    });
  }

  return {
    isTtsEnabled: () => ttsEnabled,
    isTtsAvailable: () => Boolean(synth || hasNeuralCascadeSupport()),
    isEarconsEnabled: () => earconsEnabled,
    isBridgeEnabled: () => bridgeEnabled,
    getSpeechRate: () => speechRate,
    getSelectedVoice: () => selectedVoiceKey,
    getMicPermissionState: () => micPermissionState,
    toggleTts,
    toggleEarcons,
    speakText,
    readActiveContent,
    describeScene,
    stopSpeaking,
    playEarcon,
    handleSpokenTranscript,
    resolveAndPlay: (text, extra = {}) => {
      speechQueueToken += 1;
      const token = speechQueueToken;
      stopActiveAudio();
      synth?.cancel?.();
      return resolveAndPlaySpeechAudio(text, buildCascadeOptions(token, extra));
    },
  };
}
