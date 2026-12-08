/**
 * External CSP-safe Web Speech accessibility script for published /u/:handle/:slug pages.
 */
(() => {
  const VOICE_STORAGE_KEY = "lsl_speech_voice";
  const statusEl = typeof document !== "undefined" ? document.getElementById("pub-audio-status") : null;
  const rateEl = typeof document !== "undefined" ? document.getElementById("pub-rate-select") : null;
  const voiceEl = typeof document !== "undefined" ? document.getElementById("pub-voice-select") : null;
  const readBtn = typeof document !== "undefined" ? document.getElementById("pub-read-btn") : null;
  const stopBtn = typeof document !== "undefined" ? document.getElementById("pub-stop-btn") : null;
  const describeBtn = typeof document !== "undefined" ? document.getElementById("pub-describe-btn") : null;
  const voiceBtn = typeof document !== "undefined" ? document.getElementById("pub-voice-btn") : null;
  const synth =
    typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
  const Rec =
    typeof window !== "undefined"
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;
  const savedRate =
    typeof localStorage !== "undefined" ? localStorage.getItem("lsl_speech_rate") : null;
  if (savedRate && rateEl) rateEl.value = savedRate;
  rateEl?.addEventListener("change", () => {
    try {
      localStorage.setItem("lsl_speech_rate", rateEl.value);
    } catch {
      // Ignore storage errors
    }
  });

  function sanitizeForSpeech(raw) {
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

  function chunkTextBySentence(text, maxLen = 240) {
    const clean = String(text || "").trim();
    if (!clean) return [];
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
    if (current) chunks.push(current);
    return chunks;
  }

  function rankVoices(voices) {
    if (!Array.isArray(voices)) return [];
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

  let selectedVoiceKey = "";
  try {
    selectedVoiceKey = typeof localStorage !== "undefined" ? localStorage.getItem(VOICE_STORAGE_KEY) || "" : "";
  } catch {
    selectedVoiceKey = "";
  }

  function getAvailableVoices() {
    if (!synth || typeof synth.getVoices !== "function") return [];
    try {
      return rankVoices(synth.getVoices());
    } catch {
      return [];
    }
  }

  function populateVoices() {
    if (!voiceEl) return;
    const ranked = getAvailableVoices();
    const current = selectedVoiceKey;
    voiceEl.replaceChildren();
    if (ranked.length > 0) {
      for (const v of ranked) {
        const opt = document.createElement("option");
        const key = v.voiceURI || v.name;
        opt.value = key;
        opt.textContent = `${v.name}${v.lang ? ` (${v.lang})` : ""}`;
        voiceEl.append(opt);
      }
      const autoOpt = document.createElement("option");
      autoOpt.value = "";
      autoOpt.textContent = "Auto (Best Voice)";
      voiceEl.append(autoOpt);
      const matched = current && ranked.find((v) => (v.voiceURI || v.name) === current);
      const targetKey = matched
        ? matched.voiceURI || matched.name
        : ranked[0].voiceURI || ranked[0].name;
      voiceEl.value = targetKey;
      for (const opt of voiceEl.options) {
        if (opt.value === targetKey) opt.selected = true;
      }
    } else {
      const autoOpt = document.createElement("option");
      autoOpt.value = "";
      autoOpt.textContent = "Auto (System)";
      autoOpt.selected = true;
      voiceEl.append(autoOpt);
      voiceEl.value = "";
    }
  }

  populateVoices();
  if (synth && typeof synth.addEventListener === "function") {
    synth.addEventListener("voiceschanged", populateVoices);
  } else if (synth && "onvoiceschanged" in synth) {
    synth.onvoiceschanged = populateVoices;
  }

  voiceEl?.addEventListener("change", () => {
    selectedVoiceKey = voiceEl.value || "";
    try {
      localStorage.setItem(VOICE_STORAGE_KEY, selectedVoiceKey);
    } catch {
      // Ignore storage errors
    }
  });

  let speakToken = 0;
  let activeAudioStop = null;

  const VOICE_CACHE_NAME = "lsl-neural-voice-v1";
  const VOICE_IDB_NAME = "lsl-neural-voice-db";
  const VOICE_IDB_STORE = "clips";
  const DEFAULT_VOICE_BASE_URL = "./assets/voice/";
  const VOICE_FALLBACK_STATUS =
    "Browser voice fallback — configure neural TTS or voice pack for studio audio";

  const DEFAULT_VOICE_PROFILES = {
    narrator: { profile: "narrator", geminiVoice: "Kore", edgeVoice: "en-GB-SoniaNeural" },
    merchant: { profile: "merchant", geminiVoice: "Charon", edgeVoice: "en-GB-RyanNeural" },
    patron: { profile: "patron", geminiVoice: "Puck", edgeVoice: "en-US-GuyNeural" },
    "narrator-alt": { profile: "narrator-alt", geminiVoice: "Aoede", edgeVoice: "en-US-AriaNeural" },
  };

  const NON_SPEAKER_PREFIXES = new Set([
    "http", "https", "portal", "portals", "route", "routes", "exits", "inventory",
    "status", "warning", "error", "note", "tip", "serial", "license", "certificate",
    "build mode", "visible objects", "authentication status", "scene", "title",
    "subtitle", "intro", "audio", "rate", "voice", "speech", "id", "url",
    "summary", "description", "clue verified", "evidence", "flight network",
    "portal floorplan", "site map", "trail map", "found", "no records", "read",
  ]);

  const ROLE_PATTERNS = [
    { role: "barkeep", re: /\b(?:barkeep|bartender|barman)\b/i },
    { role: "hawker", re: /\bhawker\b/i },
    { role: "seller", re: /\b(?:seller|peddler)\b/i },
    { role: "merchant", re: /\b(?:merchant|vendor|shopkeeper|outfitter|proprietor|curator|chef|sysop)\b/i },
    { role: "narrator-alt", re: /\bnarrator[-_\s]*alt\b/i },
    { role: "reporter", re: /\b(?:reporter|journalist|correspondent|announcer|radio|anchor|editor)\b/i },
    { role: "patron", re: /\b(?:patron|visitor|guest|traveler|detective|inspector|attorney|guide|scout|ferryman)\b/i },
  ];

  const metaVoiceBase =
    typeof document !== "undefined"
      ? document.querySelector?.('meta[name="lsl-voice-base"]')?.getAttribute?.("content") || ""
      : "";
  let moduleVoiceBaseUrl =
    (typeof window !== "undefined" && window.__LSL_VOICE_BASE_URL__) ||
    metaVoiceBase ||
    DEFAULT_VOICE_BASE_URL;
  let moduleVoiceManifest = null;
  const manifestLoadCache = new Map();
  const inflightTtsRequests = new Map();

  function setStatus(text) {
    if (statusEl) {
      statusEl.textContent = text;
    } else if (typeof document !== "undefined") {
      const alt = document.getElementById?.("speech-status");
      if (alt) alt.textContent = text;
    }
  }

  function normalizeSpeechText(raw) {
    return sanitizeForSpeech(raw).replace(/\s+/g, " ").trim();
  }

  function normalizeSpeakerId(speaker) {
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

  async function sha256Utf8(str) {
    const bytes = utf8Encode(str);
    const subtle = globalThis.crypto?.subtle;
    if (subtle && typeof subtle.digest === "function") {
      try {
        const digest = await subtle.digest("SHA-256", bytes);
        return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
      } catch {
        // Fall back to deterministic pure-JS SHA-256
      }
    }
    return sha256HexFallback(bytes);
  }

  async function computeVoiceClipHash(text, speaker = "narrator") {
    const normalizedText = normalizeSpeechText(text);
    const normalizedSpeaker = normalizeSpeakerId(speaker);
    return sha256Utf8(`${normalizedSpeaker}|${normalizedText}`);
  }

  async function computeTextOnlyHash(text) {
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

  function detectSpeakerFromLine(text, context = {}) {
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
        if (roleMatch) return roleMatch;
        const words = rawPrefix.split(/\s+/).filter(Boolean);
        if (words.length >= 1 && words.length <= 3) {
          return normalizeSpeakerId(rawPrefix);
        }
      }
    }
    return "narrator";
  }

  function resolveVoiceProfile(speaker = "narrator", voiceMap = null) {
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
    if (override && typeof override === "object") {
      return {
        speaker: norm,
        profile: base.profile,
        geminiVoice: override.geminiVoice || override.gemini || base.geminiVoice,
        edgeVoice: override.edgeVoice || override.edge || base.edgeVoice,
      };
    }
    return { speaker: norm, ...base };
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

  function setVoiceManifest(manifest, baseUrl = DEFAULT_VOICE_BASE_URL) {
    moduleVoiceBaseUrl = normalizeVoiceBaseUrl(baseUrl);
    moduleVoiceManifest = manifest && typeof manifest === "object" ? manifest : null;
    manifestLoadCache.clear();
    if (moduleVoiceManifest) {
      manifestLoadCache.set(moduleVoiceBaseUrl, Promise.resolve(moduleVoiceManifest));
    }
    return moduleVoiceManifest;
  }

  function getVoiceManifest() {
    return moduleVoiceManifest;
  }

  function lookupManifestClip(manifest, hash) {
    if (!manifest || typeof manifest !== "object" || !hash) return null;
    const table = manifest.clips && typeof manifest.clips === "object" ? manifest.clips : manifest;
    const entry = table[hash];
    if (!entry) return null;
    if (typeof entry === "string") return { hash, file: entry, mimeType: "audio/mpeg" };
    if (typeof entry === "object") return entry;
    return null;
  }

  async function loadVoiceManifest(options = {}) {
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
    if (!fetchImpl) return null;
    const manifestUrl = options.voiceManifestUrl || `${baseUrl}voice-manifest.json`;
    const promise = (async () => {
      try {
        const resp = await fetchImpl(manifestUrl, { headers: { Accept: "application/json" } });
        if (!resp || !resp.ok) return null;
        const parsed = await resp.json().catch(() => null);
        if (!parsed || typeof parsed !== "object") return null;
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
    if (!indexedDbImpl || typeof indexedDbImpl.open !== "function") return Promise.resolve(null);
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

  async function readCachedVoiceClip(hash, options = {}) {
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
        // Ignore IDB errors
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

  async function writeCachedVoiceClip(hash, blobOrBytes, mimeType = "audio/mpeg", options = {}) {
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
            new ResponseCtor(blob, { status: 200, headers: { "Content-Type": safeMime } }),
          );
          wrote = true;
        }
      } catch {
        // Ignore Cache API errors
      }
    }

    const idb = options.indexedDB ?? windowObj?.indexedDB ?? globalThis.indexedDB ?? null;
    if (idb && typeof idb.put === "function") {
      try {
        await idb.put({ hash, mimeType: safeMime, blob, createdAt: Date.now() });
        wrote = true;
      } catch {
        // Ignore IDB errors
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
          // Ignore IDB errors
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

  async function fetchLiveNeuralTts({ hash, text, profile, rate = 1, options = {}, fetchImpl }) {
    if (!fetchImpl || !text) return null;
    const existing = inflightTtsRequests.get(hash);
    if (existing) return existing;

    const metaTts =
      typeof document !== "undefined"
        ? document.querySelector?.('meta[name="lsl-tts-endpoint"]')?.getAttribute?.("content") || ""
        : "";
    const localUrl =
      options.localTtsUrl ||
      (typeof window !== "undefined" && window.__LSL_LOCAL_TTS_URL__) ||
      (options.transportMode === "server" ? "./api/tts" : "");
    const edgeUrl =
      options.edgeTtsUrl ||
      (typeof window !== "undefined" && window.__LSL_TTS_ENDPOINT__) ||
      metaTts ||
      (options.isAuthenticated ? "./api/ai/tts" : "");

    const job = (async () => {
      if (localUrl) {
        try {
          const resp = await fetchImpl(localUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "audio/*, application/json" },
            body: JSON.stringify({ text, backend: "auto", voice: profile.edgeVoice, rate }),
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
          // Fall through
        }
      }

      if (edgeUrl) {
        try {
          const resp = await fetchImpl(edgeUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({
              text,
              voice: profile.geminiVoice,
              ...(options.ttsModel ? { model: options.ttsModel } : {}),
            }),
          });
          if (resp && resp.ok) {
            const payload = await resp.json().catch(() => null);
            if (payload?.ok && payload.audioBase64) {
              const bytes = decodeBase64Bytes(payload.audioBase64);
              if (bytes.byteLength > 0) {
                return { bytes, mimeType: payload.mimeType || "audio/wav", source: "edge-tts" };
              }
            }
          }
        } catch {
          // Fall through
        }
      }
      return null;
    })().finally(() => {
      inflightTtsRequests.delete(hash);
    });

    inflightTtsRequests.set(hash, job);
    return job;
  }

  const pubSharedAudioStateByCtor = new WeakMap();
  const SILENT_WAV_DATA_URI =
    "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

  function getPubSharedAudioState(windowObj = null) {
    const AudioCtor = windowObj?.Audio || (typeof globalThis.Audio === "function" ? globalThis.Audio : null);
    if (typeof AudioCtor !== "function") return null;
    let state = pubSharedAudioStateByCtor.get(AudioCtor);
    if (!state) {
      state = { AudioCtor, element: null, unlocked: false, activeToken: 0 };
      pubSharedAudioStateByCtor.set(AudioCtor, state);
    }
    return state;
  }

  function unlockPubSharedAudio(windowObj = null) {
    const state = getPubSharedAudioState(windowObj);
    if (!state || state.unlocked) return false;
    try {
      if (!state.element) state.element = new state.AudioCtor();
      const el = state.element;
      if (!el || typeof el.play !== "function") return false;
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
                // Ignore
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

  function canPlayOggOpus(windowObj = null) {
    const state = getPubSharedAudioState(windowObj);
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

  async function playAudioSource(
    source,
    { rate = 1, mimeType = "audio/mpeg", windowObj = null, isCancelled = null, onRegisterStop = null } = {},
  ) {
    const AudioCtor = windowObj?.Audio || globalThis.Audio;
    if (typeof AudioCtor !== "function") return false;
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
      const shared = getPubSharedAudioState(windowObj);
      let audio;
      let playToken = 0;
      if (shared && shared.AudioCtor === AudioCtor) {
        if (!shared.element) shared.element = new AudioCtor();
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
      if ("playbackRate" in audio) audio.playbackRate = Number(rate) || 1;
      const cleanup = () => {
        if (shared && playToken && shared.activeToken === playToken) {
          shared.activeToken = 0;
        }
        if (objectUrl && urlApi && typeof urlApi.revokeObjectURL === "function") {
          try {
            urlApi.revokeObjectURL(objectUrl);
          } catch {
            // Ignore
          }
          objectUrl = "";
        }
      };
      const stop = () => {
        try {
          audio.pause?.();
          if ("currentTime" in audio) audio.currentTime = 0;
        } catch {
          // Ignore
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
      try {
        const p = audio.play?.();
        if (p && typeof p.then === "function") {
          p.catch(() => {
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

  function speakWithBrowserSynthesis(clean, options = {}) {
    const windowObj = options.windowObj || (typeof window !== "undefined" ? window : null);
    const activeSynth = options.synth !== undefined ? options.synth : synth;
    const UttCtor =
      options.UtteranceCtor ||
      windowObj?.SpeechSynthesisUtterance ||
      (typeof SpeechSynthesisUtterance !== "undefined" ? SpeechSynthesisUtterance : undefined);
    if (!activeSynth || typeof UttCtor === "undefined") {
      setStatus(clean);
      return false;
    }
    const chunks = chunkTextBySentence(clean, 240);
    if (chunks.length === 0) return false;
    activeSynth.cancel?.();
    const ranked = (() => {
      try {
        return typeof activeSynth.getVoices === "function" ? rankVoices(activeSynth.getVoices()) : [];
      } catch {
        return [];
      }
    })();
    const voiceKey = String(options.selectedVoiceKey ?? selectedVoiceKey ?? "");
    const chosenVoice =
      (voiceKey && ranked.find((v) => (v.voiceURI || v.name) === voiceKey)) || ranked[0] || null;
    const rate = Number(options.rate || rateEl?.value || 1) || 1;

    let idx = 0;
    const speakNext = () => {
      if (options.isCancelled?.()) return;
      if (idx >= chunks.length) {
        return;
      }
      const u = new UttCtor(chunks[idx]);
      idx += 1;
      u.rate = rate;
      if (chosenVoice) {
        u.voice = chosenVoice;
        if (chosenVoice.lang) u.lang = chosenVoice.lang;
      } else {
        u.lang = "en-US";
      }
      u.onend = () => speakNext();
      u.onerror = () => {};
      activeSynth.speak(u);
    };
    speakNext();
    return true;
  }

  async function resolveAndPlaySpeechAudio(text, options = {}) {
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
    const statusCb = typeof options.onStatus === "function" ? options.onStatus : setStatus;
    const rate = Number(options.rate || rateEl?.value || 1) || 1;

    const playSource = async (src, meta = {}) => {
      if (typeof options.playAudio === "function") {
        const ok = await options.playAudio(src, { ...meta, hash, speaker, profile, rate });
        return ok !== false;
      }
      return playAudioSource(src, {
        rate,
        mimeType: meta.mimeType || "audio/mpeg",
        windowObj,
        isCancelled: options.isCancelled,
        onRegisterStop: options.onRegisterStop,
      });
    };

    // Tier 1: Static pre-generated voice pack manifest (Opus with Safari/iOS MP3 fallback)
    const manifest = await loadVoiceManifest({ ...options, fetchImpl });
    let manifestEntry = lookupManifestClip(manifest, hash);
    let matchedHash = hash;
    if (!manifestEntry && manifest && typeof manifest === "object") {
      const th = await computeTextOnlyHash(cleanText);
      const mapped = manifest.byTextHash?.[th];
      if (mapped) {
        const hit = lookupManifestClip(manifest, mapped);
        if (hit) {
          manifestEntry = hit;
          matchedHash = mapped;
        }
      }
    }
    if (!manifestEntry && speaker !== "narrator") {
      const narratorHash = await computeVoiceClipHash(cleanText, "narrator");
      const narratorEntry = lookupManifestClip(manifest, narratorHash);
      if (narratorEntry) {
        manifestEntry = narratorEntry;
        matchedHash = narratorHash;
      }
    }
    if (manifestEntry) {
      const baseUrl = normalizeVoiceBaseUrl(options.voiceBaseUrl || moduleVoiceBaseUrl);
      const primaryRel = manifestEntry.url || manifestEntry.file || `${matchedHash}.ogg`;
      const primaryUrl = joinVoiceUrl(baseUrl, primaryRel);
      const primaryMime =
        manifestEntry.mimeType || (primaryUrl.toLowerCase().endsWith(".ogg") ? "audio/ogg" : "audio/mpeg");
      const mp3Rel = manifestEntry.mp3Url || manifestEntry.mp3File || "";
      const mp3Url = mp3Rel ? joinVoiceUrl(baseUrl, mp3Rel) : "";
      const mp3Mime = mp3Url ? manifestEntry.mp3MimeType || "audio/mpeg" : "";
      const candidates = [];
      const pushUnique = (u, m) => {
        if (u && !candidates.some((c) => c.url === u)) candidates.push({ url: u, mimeType: m });
      };
      const prefersOpus = canPlayOggOpus(windowObj);
      if (!prefersOpus && mp3Url) pushUnique(mp3Url, mp3Mime);
      pushUnique(primaryUrl, primaryMime);
      if (prefersOpus && mp3Url) pushUnique(mp3Url, mp3Mime);

      for (const candidate of candidates) {
        if (options.isCancelled?.()) {
          return { ok: false, tier: 1, cancelled: true, hash: matchedHash, speaker, profile: profile.profile, text: cleanText };
        }
        const codecLabel = candidate.mimeType.includes("ogg") || candidate.mimeType.includes("opus") ? "Opus" : "MP3";
        statusCb(`Neural ${codecLabel} (${profile.profile})`);
        const played = await playSource(candidate.url, {
          tier: 1,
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
      statusCb(`Neural audio cache (${profile.profile})`);
      const played = await playSource(cached.blob, { tier: 2, mimeType: cached.mimeType, source: cached.source });
      if (played) {
        return { ok: true, tier: 2, source: cached.source, hash, speaker, profile: profile.profile, text: cleanText };
      }
    }

    // Tier 3: Single-shot live neural TTS fetch
    const liveAudio = await fetchLiveNeuralTts({ hash, text: cleanText, profile, rate, options, fetchImpl });
    if (liveAudio && liveAudio.bytes) {
      const blob =
        typeof Blob !== "undefined"
          ? new Blob([liveAudio.bytes], { type: liveAudio.mimeType })
          : liveAudio.bytes;
      await writeCachedVoiceClip(hash, blob, liveAudio.mimeType, { ...options, windowObj });
      if (options.isCancelled?.()) {
        return { ok: false, tier: 3, cancelled: true, hash, speaker, profile: profile.profile, text: cleanText };
      }
      statusCb(`Neural TTS (${profile.profile})`);
      const played = await playSource(blob, { tier: 3, mimeType: liveAudio.mimeType, source: liveAudio.source });
      if (played) {
        return { ok: true, tier: 3, source: liveAudio.source, cached: true, hash, speaker, profile: profile.profile, text: cleanText };
      }
    }

    // Tier 4: Offline window.speechSynthesis fallback strictly as last resort
    if (options.isCancelled?.()) {
      return { ok: false, tier: 4, cancelled: true, hash, speaker, profile: profile.profile, text: cleanText };
    }
    statusCb(VOICE_FALLBACK_STATUS);
    const spoke = speakWithBrowserSynthesis(cleanText, options);
    return { ok: spoke, tier: 4, fallback: true, hash, speaker, profile: profile.profile, text: cleanText };
  }

  function stopActiveAudio() {
    if (typeof activeAudioStop === "function") {
      try {
        activeAudioStop();
      } catch {
        // Ignore stop errors
      }
      activeAudioStop = null;
    }
  }

  function speak(text) {
    const clean = sanitizeForSpeech(text);
    if (!clean) return;
    speakToken += 1;
    const token = speakToken;
    stopActiveAudio();
    synth?.cancel?.();

    const hasAudioSupport =
      typeof Audio === "function" ||
      Boolean(moduleVoiceManifest) ||
      Boolean(typeof window !== "undefined" && (window.__LSL_VOICE_BASE_URL__ || window.__LSL_TTS_ENDPOINT__));
    if (hasAudioSupport) {
      void resolveAndPlaySpeechAudio(text, {
        isCancelled: () => token !== speakToken,
        onRegisterStop: (fn) => {
          activeAudioStop = fn;
        },
        onStatus: setStatus,
      });
      return;
    }
    speakWithBrowserSynthesis(clean, { isCancelled: () => token !== speakToken });
  }

  const pubAudioApi = {
    VOICE_CACHE_NAME,
    VOICE_FALLBACK_STATUS,
    sanitizeForSpeech,
    normalizeSpeechText,
    normalizeSpeakerId,
    chunkTextBySentence,
    rankVoices,
    computeVoiceClipHash,
    detectSpeakerFromLine,
    resolveVoiceProfile,
    setVoiceManifest,
    getVoiceManifest,
    loadVoiceManifest,
    readCachedVoiceClip,
    writeCachedVoiceClip,
    resolveAndPlaySpeechAudio,
  };
  if (typeof globalThis !== "undefined") {
    globalThis.__lslPubAudio = pubAudioApi;
  }
  if (typeof window !== "undefined") {
    window.__lslPubAudio = pubAudioApi;
  }

  function buildSummary() {
    const h1 = typeof document !== "undefined" ? document.querySelector?.("h1")?.textContent || "Published site" : "Published site";
    const cards =
      typeof document !== "undefined"
        ? Array.from(document.querySelectorAll?.("#pub-records-grid article.card h3") || []).map(
            (el) => el.textContent,
          )
        : [];
    return `${h1}. ${cards.length} published records${cards.length ? `: ${cards.join(", ")}` : "."}`;
  }

  readBtn?.addEventListener("click", () => {
    unlockPubSharedAudio(window);
    const mainText = document.getElementById("site-main")?.innerText || buildSummary();
    speak(mainText.slice(0, 4000));
  });
  stopBtn?.addEventListener("click", () => {
    speakToken += 1;
    stopActiveAudio();
    synth?.cancel?.();
    setStatus("Speech stopped");
  });
  describeBtn?.addEventListener("click", () => {
    unlockPubSharedAudio(window);
    speak(buildSummary());
  });
  voiceBtn?.addEventListener("click", () => {
    if (!Rec) {
      setStatus("Web Speech recognition is not available in this browser.");
      return;
    }
    const r = new Rec();
    r.lang = "en-US";
    setStatus("Listening...");
    r.onresult = (ev) => {
      const cmd = String(ev.results?.[0]?.[0]?.transcript || "")
        .trim()
        .toLowerCase();
      if (cmd.includes("stop")) {
        speakToken += 1;
        stopActiveAudio();
        synth?.cancel?.();
        return;
      }
      if (cmd.includes("describe") || cmd.includes("summary")) {
        speak(buildSummary());
        return;
      }
      if (cmd.includes("read")) {
        speak(document.getElementById("site-main")?.innerText || buildSummary());
        return;
      }
      const matches = Array.from(
        document.querySelectorAll("#pub-records-grid article.card"),
      ).filter((c) => c.innerText.toLowerCase().includes(cmd));
      speak(
        matches.length
          ? `Found ${matches.length} matching records: ${matches.map((m) => m.querySelector("h3")?.textContent).join(", ")}`
          : `No records matching ${cmd}`,
      );
    };
    r.onerror = (ev) => {
      setStatus(`Voice error: ${ev?.error || "unknown"}`);
    };
    try {
      r.start();
    } catch {
      setStatus("Could not start voice input.");
    }
  });
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        speakToken += 1;
        stopActiveAudio();
        synth?.cancel?.();
        return;
      }
      if (ev.altKey && ev.key.toLowerCase() === "d") {
        ev.preventDefault();
        describeBtn?.click();
      }
      if (ev.altKey && ev.key.toLowerCase() === "r") {
        ev.preventDefault();
        readBtn?.click();
      }
    });

    if (typeof navigator !== "undefined" && navigator.serviceWorker?.register && window.location?.protocol !== "file:") {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => null);
    }

    const installBtn = typeof document !== "undefined" ? document.getElementById?.("pub-install-btn") : null;
    let deferredPrompt = null;
    window.addEventListener("beforeinstallprompt", (ev) => {
      ev.preventDefault();
      deferredPrompt = ev;
      if (installBtn) {
        installBtn.hidden = false;
      }
    });
    installBtn?.addEventListener("click", async () => {
      if (!deferredPrompt) return;
      try {
        await deferredPrompt.prompt();
        await deferredPrompt.userChoice;
      } catch {
        // Ignore prompt cancellation
      }
      deferredPrompt = null;
      installBtn.hidden = true;
    });
  }
})();
