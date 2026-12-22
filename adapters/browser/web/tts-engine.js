/**
 * On-Device Neural TTS Engine (mesm-tts / Paradee v3, Apache-2.0).
 * - Bundles Heart v3 (weights/v3.pdn) + lossless Apache-2.0 PLX2 US frontend
 * - Runs in a Web Worker when available, or directly in Node 24 / main thread
 * - Supports optional lazy-loaded Phonon voices cached in Cache API (zero external CSP)
 * - Zero dependency on browser Web Speech synthesis, server TTS, or GPL eSpeak NG
 */

export const MESM_SAMPLE_RATE = 24000;
export const MESM_DEFAULT_VOICE = "v3";
export const MESM_VOICE_CACHE_NAME = "lsl-tts-voices-v1";
export const MESM_UNSUPPORTED_STATUS =
  "On-device neural TTS requires WebAssembly SIMD in this browser.";

export const MESM_VOICE_CATALOG = [
  {
    id: "v3",
    label: "Heart v3 (Built-in Offline)",
    accent: "US",
    gender: "female",
    bundled: true,
    file: "weights/v3.pdn",
    bytes: 929992,
    sha256: "b851978ac240b355025d6d5279e84a2c96d3e1c052eec6d5bac17241ec8e91a0",
  },
  { id: "maeve", label: "Maeve (Optional UK Female)", accent: "UK", gender: "female", bundled: false, file: "voices/maeve.pdn" },
  { id: "bryony", label: "Bryony (Optional UK Female)", accent: "UK", gender: "female", bundled: false, file: "voices/bryony.pdn" },
  { id: "edwin", label: "Edwin (Optional UK Male)", accent: "UK", gender: "male", bundled: false, file: "voices/edwin.pdn" },
  { id: "hugh", label: "Hugh (Optional UK Male)", accent: "UK", gender: "male", bundled: false, file: "voices/hugh.pdn" },
  { id: "wren", label: "Wren (Optional US Female)", accent: "US", gender: "female", bundled: false, file: "voices/wren.pdn" },
  { id: "everly", label: "Everly (Optional US Female)", accent: "US", gender: "female", bundled: false, file: "voices/everly.pdn" },
  { id: "hadley", label: "Hadley (Optional US Female)", accent: "US", gender: "female", bundled: false, file: "voices/hadley.pdn" },
  { id: "miles", label: "Miles (Optional US Male)", accent: "US", gender: "male", bundled: false, file: "voices/miles.pdn" },
  { id: "trevor", label: "Trevor (Optional US Male)", accent: "US", gender: "male", bundled: false, file: "voices/trevor.pdn" },
];

// Minimal valid WebAssembly module exercising a single v128.const SIMD128 instruction.
const WASM_SIMD_PROBE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
  0x03, 0x02, 0x01, 0x00,
  0x0a, 0x16, 0x01, 0x14, 0x00, 0xfd, 0x0c,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x0b,
]);

const DEFAULT_SPEAKER_SPEEDS = {
  narrator: 1.0,
  "narrator-alt": 1.02,
  merchant: 0.96,
  barkeep: 0.95,
  patron: 1.04,
  reporter: 1.05,
};

let cachedSimdSupported = null;
let directParadeePromise = null;
let directLoadedVoice = null;
let workerInstance = null;
let workerLoadedVoice = null;
let workerLoadPromise = null;
let workerRequestSeq = 0;
let sharedAudioCtx = null;
const pendingWorkerJobs = new Map();

export function isWasmSimdSupported() {
  if (cachedSimdSupported !== null) {
    return cachedSimdSupported;
  }
  try {
    cachedSimdSupported =
      typeof WebAssembly === "object" &&
      typeof WebAssembly.validate === "function" &&
      WebAssembly.validate(WASM_SIMD_PROBE);
  } catch {
    cachedSimdSupported = false;
  }
  return cachedSimdSupported;
}

export function getVoiceCatalog() {
  return MESM_VOICE_CATALOG.map((entry) => ({ ...entry }));
}

export function resolveMesmVoice(speaker = "narrator", selectedVoiceKey = "") {
  const normSpeaker = String(speaker || "narrator").trim().toLowerCase() || "narrator";
  const reqKey = String(selectedVoiceKey || "").trim().toLowerCase();
  const matched =
    reqKey && MESM_VOICE_CATALOG.find((v) => v.id === reqKey);
  const chosen = matched || MESM_VOICE_CATALOG[0];
  const speedMultiplier = DEFAULT_SPEAKER_SPEEDS[normSpeaker] ?? 1.0;
  return {
    voiceId: chosen.id,
    label: chosen.label,
    bundled: Boolean(chosen.bundled),
    file: chosen.file,
    speedMultiplier,
  };
}

export function encodeFloat32AsWav(samples, sampleRate = MESM_SAMPLE_RATE) {
  const src = samples instanceof Float32Array ? samples : new Float32Array(samples || 0);
  const numSamples = src.length;
  const dataLen = numSamples * 2;
  const out = new Uint8Array(44 + dataLen);
  const view = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 36 + dataLen, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  out.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  out.set([0x64, 0x61, 0x74, 0x61], 36); // data
  view.setUint32(40, dataLen, true);
  let off = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const s = Math.max(-1, Math.min(1, src[i]));
    view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    off += 2;
  }
  return out;
}

function voiceCacheKey(voiceId) {
  const origin =
    typeof globalThis.location?.origin === "string" && /^https?:\/\//i.test(globalThis.location.origin)
      ? globalThis.location.origin
      : "https://lsl-tts.local";
  return `${origin}/__lsl_tts_voice_v1__/${encodeURIComponent(String(voiceId || "").toLowerCase())}.pdn`;
}

export async function getCachedVoiceBytes(voiceId, cacheStorage = null) {
  const id = String(voiceId || "").trim().toLowerCase();
  if (!id || id === MESM_DEFAULT_VOICE) return null;
  const cachesApi = cacheStorage ?? globalThis.caches ?? null;
  if (!cachesApi || typeof cachesApi.open !== "function") return null;
  try {
    const cache = await cachesApi.open(MESM_VOICE_CACHE_NAME);
    const resp = await cache?.match?.(voiceCacheKey(id));
    if (!resp) return null;
    const buf = await resp.arrayBuffer();
    return buf && buf.byteLength > 0 ? new Uint8Array(buf) : null;
  } catch {
    return null;
  }
}

export async function cacheVoiceBytes(voiceId, bytes, cacheStorage = null) {
  const id = String(voiceId || "").trim().toLowerCase();
  if (!id || !(bytes instanceof Uint8Array) || bytes.byteLength === 0) return false;
  const cachesApi = cacheStorage ?? globalThis.caches ?? null;
  if (!cachesApi || typeof cachesApi.open !== "function" || typeof globalThis.Response !== "function") {
    return false;
  }
  try {
    const cache = await cachesApi.open(MESM_VOICE_CACHE_NAME);
    await cache.put(
      voiceCacheKey(id),
      new globalThis.Response(bytes, { status: 200, headers: { "Content-Type": "application/octet-stream" } }),
    );
    return true;
  } catch {
    return false;
  }
}

export async function installOptionalVoice(voiceId, { bytes = null, baseUrl = null, fetchImpl = null, cacheStorage = null } = {}) {
  const id = String(voiceId || "").trim().toLowerCase();
  const entry = MESM_VOICE_CATALOG.find((v) => v.id === id);
  if (!entry) {
    throw new Error(`Unknown mesm-tts voice: ${id}`);
  }
  if (entry.bundled) return { ok: true, voiceId: id, bundled: true };
  if (bytes instanceof Uint8Array && bytes.byteLength > 0) {
    const cached = await cacheVoiceBytes(id, bytes, cacheStorage);
    return { ok: cached, voiceId: id, source: "imported" };
  }
  const f = fetchImpl || (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null);
  if (!f) {
    throw new Error("No fetch implementation available to install voice.");
  }
  const root = baseUrl ? new URL(baseUrl, import.meta.url) : new URL("./assets/tts/", import.meta.url);
  const url = new URL(entry.file, root).href;
  const resp = await f(url);
  if (!resp || !resp.ok) {
    throw new Error(`Could not download voice ${id}: HTTP ${resp?.status || 0}`);
  }
  const data = new Uint8Array(await resp.arrayBuffer());
  const cached = await cacheVoiceBytes(id, data, cacheStorage);
  return { ok: cached, voiceId: id, bytes: data.byteLength, source: "same-origin" };
}

function defaultTtsBaseUrl() {
  return new URL("./assets/tts/", import.meta.url).href;
}

function concatFloat32Chunks(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const merged = new Float32Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.length;
  }
  return merged;
}

async function resolveModelArg(voiceId, cacheStorage = null) {
  const id = String(voiceId || MESM_DEFAULT_VOICE).trim().toLowerCase() || MESM_DEFAULT_VOICE;
  if (id === MESM_DEFAULT_VOICE) {
    return { voiceId: MESM_DEFAULT_VOICE, modelArg: MESM_DEFAULT_VOICE };
  }
  const cached = await getCachedVoiceBytes(id, cacheStorage);
  if (cached) {
    return { voiceId: id, modelArg: cached };
  }
  return { voiceId: MESM_DEFAULT_VOICE, modelArg: MESM_DEFAULT_VOICE };
}

async function ensureDirectParadee(voiceId, baseUrl, cacheStorage) {
  const resolved = await resolveModelArg(voiceId, cacheStorage);
  if (!directParadeePromise || directLoadedVoice !== resolved.voiceId) {
    directLoadedVoice = resolved.voiceId;
    const base = baseUrl || defaultTtsBaseUrl();
    const paradeeUrl = new URL("paradee.mjs", base).href;
    directParadeePromise = import(paradeeUrl).then((mod) =>
      mod.loadParadee({
        base,
        model: resolved.modelArg,
        warmup: true,
      }),
    );
  }
  return { tts: await directParadeePromise, voiceId: resolved.voiceId };
}

function getOrCreateWorker(baseUrl) {
  if (workerInstance) return workerInstance;
  const workerUrl = new URL("paradee-worker.mjs", baseUrl || defaultTtsBaseUrl());
  const w = new globalThis.Worker(workerUrl, { type: "module" });
  w.onmessage = ({ data: m }) => {
    if (!m || typeof m !== "object") return;
    if (m.op === "loaded") {
      if (workerLoadPromise?._resolve) {
        workerLoadPromise._resolve(m.info || {});
      }
      return;
    }
    const job = pendingWorkerJobs.get(m.id);
    if (!job) {
      if (m.op === "error" && workerLoadPromise?._reject) {
        workerLoadPromise._reject(new Error(m.message || "mesm-tts worker failed to load"));
      }
      return;
    }
    if (m.op === "chunk" && m.samples) {
      job.chunks.push(m.samples instanceof Float32Array ? m.samples : new Float32Array(m.samples));
    } else if (m.op === "done") {
      pendingWorkerJobs.delete(m.id);
      job.resolve({
        samples: concatFloat32Chunks(job.chunks),
        sampleRate: MESM_SAMPLE_RATE,
        audioSec: Number(m.audio_s || 0),
        computeMs: Number(m.compute_ms || 0),
      });
    } else if (m.op === "error") {
      pendingWorkerJobs.delete(m.id);
      job.reject(new Error(m.message || "mesm-tts synthesis error"));
    }
  };
  w.onerror = (ev) => {
    const err = new Error(ev?.message || "mesm-tts worker error");
    if (workerLoadPromise?._reject) {
      workerLoadPromise._reject(err);
    }
    for (const [id, job] of pendingWorkerJobs.entries()) {
      pendingWorkerJobs.delete(id);
      job.reject(err);
    }
    workerInstance = null;
    workerLoadedVoice = null;
    workerLoadPromise = null;
  };
  workerInstance = w;
  return w;
}

async function ensureWorkerLoaded(voiceId, baseUrl, cacheStorage) {
  const resolved = await resolveModelArg(voiceId, cacheStorage);
  const w = getOrCreateWorker(baseUrl);
  if (workerLoadedVoice === resolved.voiceId && workerLoadPromise) {
    await workerLoadPromise;
    return { worker: w, voiceId: resolved.voiceId, info: workerLoadPromise._info || {} };
  }
  let resolveFn;
  let rejectFn;
  const p = new Promise((res, rej) => {
    resolveFn = (info) => {
      p._info = info;
      p._resolve = null;
      p._reject = null;
      res(info);
    };
    rejectFn = (err) => {
      p._resolve = null;
      p._reject = null;
      workerLoadedVoice = null;
      workerLoadPromise = null;
      rej(err);
    };
  });
  p._resolve = resolveFn;
  p._reject = rejectFn;
  workerLoadedVoice = resolved.voiceId;
  workerLoadPromise = p;
  const base = baseUrl || defaultTtsBaseUrl();
  const payload = { op: "load", base, model: resolved.modelArg, warmup: true };
  if (resolved.modelArg instanceof Uint8Array) {
    const copy = resolved.modelArg.slice();
    payload.model = copy;
    w.postMessage(payload, [copy.buffer]);
  } else {
    w.postMessage(payload);
  }
  const info = await p;
  return { worker: w, voiceId: resolved.voiceId, info };
}

export function stopActiveSynthesis() {
  if (workerInstance) {
    try {
      workerInstance.postMessage({ op: "stop" });
    } catch {
      // Ignore worker postMessage errors
    }
  }
  for (const [id, job] of pendingWorkerJobs.entries()) {
    pendingWorkerJobs.delete(id);
    job.resolve({ samples: new Float32Array(0), sampleRate: MESM_SAMPLE_RATE, cancelled: true });
  }
}

export async function synthesizeSpeech(
  text,
  {
    voice = MESM_DEFAULT_VOICE,
    speed = 1,
    baseUrl = null,
    useWorker = true,
    cacheStorage = null,
  } = {},
) {
  const cleanText = String(text || "").trim();
  if (!cleanText) {
    return {
      samples: new Float32Array(0),
      sampleRate: MESM_SAMPLE_RATE,
      voice: MESM_DEFAULT_VOICE,
      build: "none",
      durationSec: 0,
    };
  }
  if (!isWasmSimdSupported()) {
    const err = new Error(MESM_UNSUPPORTED_STATUS);
    err.code = "WASM_SIMD_UNSUPPORTED";
    throw err;
  }
  const safeSpeed = Math.max(0.5, Math.min(2.0, Number(speed) || 1));
  const canUseWorker =
    useWorker !== false &&
    typeof globalThis.Worker === "function" &&
    typeof window !== "undefined";

  if (canUseWorker) {
    try {
      const { worker, voiceId, info } = await ensureWorkerLoaded(voice, baseUrl, cacheStorage);
      workerRequestSeq += 1;
      const id = workerRequestSeq;
      const result = await new Promise((resolve, reject) => {
        pendingWorkerJobs.set(id, { chunks: [], resolve, reject });
        worker.postMessage({ op: "speak", id, text: cleanText, speed: safeSpeed, first: 16, chunk: 40 });
      });
      const samples = result.samples || new Float32Array(0);
      return {
        samples,
        sampleRate: result.sampleRate || MESM_SAMPLE_RATE,
        voice: voiceId,
        build: info?.build || "wasm-worker",
        durationSec: samples.length / (result.sampleRate || MESM_SAMPLE_RATE),
      };
    } catch (workerErr) {
      if (workerErr?.code === "WASM_SIMD_UNSUPPORTED") throw workerErr;
      // Fall through to direct in-thread load if module Worker cannot start.
    }
  }

  const { tts, voiceId } = await ensureDirectParadee(voice, baseUrl, cacheStorage);
  const samples = await tts.synth(cleanText, { speed: safeSpeed });
  return {
    samples,
    sampleRate: tts.sampleRate || MESM_SAMPLE_RATE,
    voice: voiceId,
    build: tts.info?.build || "wasm-direct",
    durationSec: samples.length / (tts.sampleRate || MESM_SAMPLE_RATE),
  };
}

function getSharedAudioContext(windowObj = null) {
  const CtxCtor =
    windowObj?.AudioContext ||
    windowObj?.webkitAudioContext ||
    globalThis.AudioContext ||
    globalThis.webkitAudioContext ||
    null;
  if (typeof CtxCtor !== "function") return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
    try {
      sharedAudioCtx = new CtxCtor({ sampleRate: MESM_SAMPLE_RATE });
    } catch {
      try {
        sharedAudioCtx = new CtxCtor();
      } catch {
        return null;
      }
    }
  }
  return sharedAudioCtx;
}

async function playSamplesViaWebAudio(
  samples,
  sampleRate,
  { windowObj = null, isCancelled = null, onRegisterStop = null, setBgmDucking = null } = {},
) {
  const ctx = getSharedAudioContext(windowObj);
  if (!ctx || typeof ctx.createBuffer !== "function" || typeof ctx.createBufferSource !== "function") {
    return false;
  }
  try {
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      await ctx.resume().catch(() => null);
    }
    const buf = ctx.createBuffer(1, samples.length, sampleRate);
    buf.copyToChannel(samples, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);

    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        src.onended = null;
        setBgmDucking?.(false);
        resolve(ok);
      };
      const stop = () => {
        try {
          src.stop?.();
        } catch {
          // Ignore double-stop errors
        }
        try {
          src.disconnect?.();
        } catch {
          // Ignore disconnect errors
        }
        finish(true);
      };
      onRegisterStop?.(stop);
      if (isCancelled?.()) {
        stop();
        return;
      }
      setBgmDucking?.(true);
      src.onended = () => {
        try {
          src.disconnect?.();
        } catch {
          // Ignore
        }
        finish(true);
      };
      try {
        src.start(0);
      } catch {
        finish(false);
      }
    });
  } catch {
    return false;
  }
}

export async function speakWithMesmTts(text, options = {}) {
  const cleanText = String(text || "").trim();
  if (!cleanText) {
    return { ok: false, tier: 1, reason: "empty", source: "mesm-tts" };
  }
  const simdOk =
    typeof options.isWasmSimdSupported === "function"
      ? Boolean(options.isWasmSimdSupported())
      : isWasmSimdSupported();
  if (!simdOk) {
    options.onStatus?.(MESM_UNSUPPORTED_STATUS);
    return { ok: false, tier: 1, reason: "wasm-simd-unsupported", source: "mesm-tts" };
  }

  const resolved = resolveMesmVoice(options.speaker, options.selectedVoiceKey);
  const speed = Math.max(0.5, Math.min(2.0, (Number(options.rate) || 1) * resolved.speedMultiplier));
  const synthFn = typeof options.synthesizeSpeech === "function" ? options.synthesizeSpeech : synthesizeSpeech;

  let result;
  try {
    result = await synthFn(cleanText, {
      voice: resolved.voiceId,
      speed,
      baseUrl: options.ttsBaseUrl || null,
      useWorker: options.useWorker !== false,
      cacheStorage: options.cacheStorage || null,
    });
  } catch (err) {
    if (err?.code === "WASM_SIMD_UNSUPPORTED") {
      options.onStatus?.(MESM_UNSUPPORTED_STATUS);
      return { ok: false, tier: 1, reason: "wasm-simd-unsupported", source: "mesm-tts" };
    }
    options.onStatus?.(err?.message || "On-device TTS synthesis failed.");
    return { ok: false, tier: 1, reason: "synthesis-error", source: "mesm-tts", error: err?.message || String(err) };
  }

  if (options.isCancelled?.()) {
    return { ok: false, tier: 1, cancelled: true, source: "mesm-tts", voice: result?.voice || resolved.voiceId };
  }

  const samples = result?.samples;
  const sampleRate = result?.sampleRate || MESM_SAMPLE_RATE;
  if (!samples || samples.length === 0) {
    return { ok: false, tier: 1, reason: "empty-audio", source: "mesm-tts", voice: result?.voice || resolved.voiceId };
  }

  const label = `On-device neural TTS (${result.voice || resolved.voiceId})`;
  options.onStatus?.(label);

  if (typeof options.playAudio === "function") {
    const wavBytes = encodeFloat32AsWav(samples, sampleRate);
    const ok = await options.playAudio(wavBytes, {
      tier: 1,
      mimeType: "audio/wav",
      source: "mesm-tts",
      voice: result.voice || resolved.voiceId,
      sampleRate,
      samples,
    });
    return {
      ok: ok !== false,
      tier: 1,
      source: "mesm-tts",
      voice: result.voice || resolved.voiceId,
      sampleRate,
      durationSec: samples.length / sampleRate,
    };
  }

  const windowObj = options.windowObj || (typeof window !== "undefined" ? window : null);
  const playedWebAudio = await playSamplesViaWebAudio(samples, sampleRate, {
    windowObj,
    isCancelled: options.isCancelled,
    onRegisterStop: options.onRegisterStop,
    setBgmDucking: options.setBgmDucking,
  });
  if (playedWebAudio) {
    return {
      ok: true,
      tier: 1,
      source: "mesm-tts",
      voice: result.voice || resolved.voiceId,
      sampleRate,
      durationSec: samples.length / sampleRate,
    };
  }

  if (typeof options.playWavBlob === "function") {
    const wavBytes = encodeFloat32AsWav(samples, sampleRate);
    const ok = await options.playWavBlob(wavBytes, { mimeType: "audio/wav", rate: 1 });
    return {
      ok: ok !== false,
      tier: 1,
      source: "mesm-tts",
      voice: result.voice || resolved.voiceId,
      sampleRate,
      durationSec: samples.length / sampleRate,
    };
  }

  return {
    ok: false,
    tier: 1,
    reason: "audio-playback-unavailable",
    source: "mesm-tts",
    voice: result.voice || resolved.voiceId,
  };
}
