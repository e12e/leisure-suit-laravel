/**
 * Accessible Audio I/O & Voice Interface for Leisure Suit Laravel:
 * - Tier 0: Human-recorded voiceovers stored locally (IndexedDB) or attached to entities
 * - Tier 1: Bundled on-device mesm-tts (Heart v3, Apache-2.0) WebAssembly neural synthesis
 * - Web Audio synthesized earcons (audio cues for navigation, success, refusal)
 * - Automatic background tracker ducking while speaking or listening
 * - Web Speech API Push-to-Talk + Mobile Unlock Mic + localhost Whisper/AI bridge
 * - Global keyboard shortcuts: Alt+R (Read Aloud), Alt+D (Describe),
 *   Alt+V (Voice Input), Alt+C (Audio Cues), Escape (Stop Speaking)
 *
 * Zero dependency on browser Web Speech synthesis, server-side TTS, or edge TTS APIs.
 */

import { loadUserMedia } from "./storage.js";
import {
  MESM_DEFAULT_VOICE,
  MESM_UNSUPPORTED_STATUS,
  getVoiceCatalog,
  isWasmSimdSupported,
  resolveMesmVoice,
  speakWithMesmTts,
  stopActiveSynthesis,
} from "./tts-engine.js";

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

const DEFAULT_VOICE_PROFILES = {
  narrator: { profile: "narrator", voiceId: MESM_DEFAULT_VOICE },
  merchant: { profile: "merchant", voiceId: MESM_DEFAULT_VOICE },
  patron: { profile: "patron", voiceId: MESM_DEFAULT_VOICE },
  "narrator-alt": { profile: "narrator-alt", voiceId: MESM_DEFAULT_VOICE },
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
      voiceId: override.trim(),
    };
  }
  if (override && typeof override === "object" && override.voiceId) {
    return {
      speaker: norm,
      profile: base.profile,
      voiceId: String(override.voiceId).trim() || base.voiceId,
    };
  }
  const resolved = resolveMesmVoice(norm, base.voiceId);
  return {
    speaker: norm,
    profile: base.profile,
    voiceId: resolved.voiceId,
  };
}

function inferAudioMimeFromUrl(url, explicitMime = "") {
  if (explicitMime) return explicitMime;
  const lower = String(url || "").toLowerCase();
  if (lower.endsWith(".ogg") || lower.endsWith(".opus")) return "audio/ogg";
  if (lower.endsWith(".wav")) return "audio/wav";
  return "audio/mpeg";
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

export async function resolveAndPlaySpeechAudio(text, options = {}) {
  const cleanText = normalizeSpeechText(text);
  if (!cleanText) {
    return { ok: false, tier: 0, reason: "empty", hash: null, speaker: "narrator", text: "" };
  }
  const speaker = detectSpeakerFromLine(text, options);
  const profile = resolveVoiceProfile(speaker, options.voiceMap);
  const hash = await computeVoiceClipHash(cleanText, speaker);
  const windowObj = options.windowObj || (typeof window !== "undefined" ? window : null);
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

  // Tier 1: On-device mesm-tts WASM synthesis (Heart v3 bundled + optional cached voices)
  const engine = options.ttsEngine || null;
  const speakFn = typeof engine?.speakWithMesmTts === "function" ? engine.speakWithMesmTts : speakWithMesmTts;
  const synthRes = await speakFn(cleanText, {
    speaker,
    selectedVoiceKey: options.selectedVoiceKey || profile.voiceId || MESM_DEFAULT_VOICE,
    rate,
    windowObj,
    ttsBaseUrl: options.ttsBaseUrl,
    useWorker: options.useWorker,
    cacheStorage: options.cacheStorage,
    isWasmSimdSupported: options.isWasmSimdSupported || engine?.isWasmSimdSupported,
    synthesizeSpeech: options.synthesizeSpeech || engine?.synthesizeSpeech,
    playAudio: typeof options.playAudio === "function"
      ? (wavBytes, meta) => options.playAudio(wavBytes, { ...meta, hash, speaker, profile, rate })
      : null,
    playWavBlob: (wavBytes, meta) =>
      playAudioSource(wavBytes, {
        rate: meta?.rate || 1,
        mimeType: meta?.mimeType || "audio/wav",
        windowObj,
        isCancelled: options.isCancelled,
        onRegisterStop: options.onRegisterStop,
        setBgmDucking: options.setBgmDucking,
      }),
    isCancelled: options.isCancelled,
    onRegisterStop: options.onRegisterStop,
    setBgmDucking: options.setBgmDucking,
    onStatus,
  });

  return {
    ...synthRes,
    tier: 1,
    hash,
    speaker,
    profile: profile.profile,
    text: cleanText,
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
  const isSecureContext = windowObj?.isSecureContext !== false;
  const userAgent =
    typeof options.userAgent === "string"
      ? options.userAgent
      : navigatorObj?.userAgent || "";
  const inAppBrowser = isLikelyInAppBrowser(userAgent);
  const mediaDevices = navigatorObj?.mediaDevices || null;
  const hasGetUserMedia = typeof mediaDevices?.getUserMedia === "function";
  const hasMediaRecorder = typeof windowObj?.MediaRecorder === "function" && hasGetUserMedia;

  const ttsCapable =
    options.ttsAvailable !== undefined
      ? Boolean(options.ttsAvailable)
      : typeof options.isWasmSimdSupported === "function"
        ? Boolean(options.isWasmSimdSupported())
        : isWasmSimdSupported();

  let listening = false;
  let ttsEnabled = Boolean(ttsCapable && readPref(storage, SPEECH_TTS_KEY, "false") === "true");
  let earconsEnabled = readPref(storage, SPEECH_EARCONS_KEY, "true") !== "false";
  let speechRate = Number(readPref(storage, SPEECH_RATE_KEY, "1")) || 1;
  if (![0.85, 1, 1.25, 1.5].includes(speechRate)) {
    speechRate = 1;
  }
  let selectedVoiceKey = readPref(storage, SPEECH_VOICE_KEY, MESM_DEFAULT_VOICE) || MESM_DEFAULT_VOICE;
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

  let activeAudioStop = null;

  function stopActiveAudio() {
    stopActiveSynthesis();
    if (typeof activeAudioStop === "function") {
      try {
        activeAudioStop();
      } catch {
        // Ignore audio stop errors
      }
      activeAudioStop = null;
    }
  }

  function buildCascadeOptions(token, extra = {}) {
    const scene = typeof app?.getScene === "function" ? app.getScene() : null;
    return {
      windowObj,
      selectedVoiceKey,
      rate: speechRate,
      scene,
      voiceMap: options.voiceMap,
      ttsBaseUrl: options.ttsBaseUrl,
      useWorker: options.useWorker,
      cacheStorage: options.cacheStorage,
      ttsEngine: options.ttsEngine,
      synthesizeSpeech: options.synthesizeSpeech,
      isWasmSimdSupported: options.isWasmSimdSupported,
      readHumanVoiceover: options.readHumanVoiceover,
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
    if (!ttsCapable && !options.readHumanVoiceover) {
      setStatus(MESM_UNSUPPORTED_STATUS);
      app?.announce?.(clean);
      return false;
    }
    unlockSharedVoiceAudio(windowObj);
    speechQueueToken += 1;
    const token = speechQueueToken;
    stopActiveAudio();
    void resolveAndPlaySpeechAudio(text, buildCascadeOptions(token, speakOpts));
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
    if (messages.length > 1 && ttsCapable) {
      unlockSharedVoiceAudio(windowObj);
      speechQueueToken += 1;
      const token = speechQueueToken;
      stopActiveAudio();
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
    ttsBtn.title = MESM_UNSUPPORTED_STATUS;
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
  if (!ttsCapable) {
    voiceSelect.disabled = true;
  }
  function populateVoiceSelect() {
    const catalog = getVoiceCatalog();
    const opts = [];
    for (const v of catalog) {
      const opt = doc.createElement("option");
      opt.value = v.id;
      opt.textContent = v.label;
      opts.push(opt);
    }
    voiceSelect.replaceChildren(...opts);
    const matched = catalog.find((v) => v.id === selectedVoiceKey);
    const targetKey = matched ? matched.id : MESM_DEFAULT_VOICE;
    selectedVoiceKey = targetKey;
    voiceSelect.value = targetKey;
    for (const opt of opts) {
      if (opt.value === targetKey) opt.selected = true;
    }
  }
  populateVoiceSelect();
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
  statusSpan.textContent = !ttsCapable
    ? MESM_UNSUPPORTED_STATUS
    : !isSecureContext
      ? "On-device TTS ready (microphone requires HTTPS)."
      : webSpeechMicCanRun
        ? "On-device Heart v3 TTS & Voice ready (Alt+D describe, Alt+R read)"
        : hasMediaRecorder
          ? "On-device Heart v3 TTS & local Whisper mic ready"
          : "On-device Heart v3 TTS & audio cues ready (Alt+D describe)";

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
    if (ttsCapable) {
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
    return ttsCapable;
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
    selectedVoiceKey = voiceSelect.value || MESM_DEFAULT_VOICE;
    writePref(storage, SPEECH_VOICE_KEY, selectedVoiceKey);
    const chosenLabel =
      voiceSelect.options?.[voiceSelect.selectedIndex]?.textContent || selectedVoiceKey;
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
      if (!ttsEnabled || !ttsCapable || label.startsWith("[INIT")) {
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
    isTtsAvailable: () => ttsCapable,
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
      return resolveAndPlaySpeechAudio(text, buildCascadeOptions(token, extra));
    },
  };
}
