/**
 * Human Voiceover Recorder & Photo/Webcam Capture (Zero AI Required).
 *
 * - Requests microphone or camera ONLY on explicit user click after inline privacy context.
 * - Immediately stops every MediaStreamTrack on stop, capture, cancel, error, or dialog close.
 * - Saves human voiceovers locally in IndexedDB (USER_MEDIA_STORE) and optionally syncs to Edge R2.
 * - Resizes and strips EXIF from uploaded photos or webcam captures onto an offscreen <canvas>.
 */

import {
  computeTextOnlyHash,
  computeVoiceClipHash,
  isLikelyInAppBrowser,
  normalizeSpeechText,
  normalizeSpeakerId,
} from "./speech.js";
import { installDialogLightDismiss } from "./modes/helpers.js";
import { deleteUserMedia, listUserMedia, loadUserMedia, saveUserMedia } from "./storage.js";

const VOICEOVER_CLIP_PREFIX = "voiceover:clip:";
const VOICEOVER_TEXT_PREFIX = "voiceover:text:";
const POSTER_OVERRIDE_PREFIX = "poster-override:";
const VOICEOVER_MAX_SECONDS = 90;
const VOICEOVER_MAX_FILE_BYTES = 10 * 1024 * 1024;

export function isSafePosterDisplayUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 8 * 1024 * 1024 || trimmed.includes("..") || trimmed.startsWith("//")) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  if (/^\.\/(?:assets|u)\/[a-zA-Z0-9._/%-]+$/.test(trimmed)) {
    return true;
  }
  if (/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function parsePosterCustomizeCommand(rawCommand) {
  const clean = String(rawCommand || "").trim();
  if (!clean) return { matched: false, targetNeedle: "", prompt: "" };
  const stripped = clean
    .replace(/^(?:well\s*,?\s*|so\s*,?\s*)+/i, "")
    .replace(/^(?:i\s+(?:want\s+to|would\s+like\s+to|'d\s+like\s+to|need\s+to)\s+|can\s+you\s+|please\s+)+/i, "")
    .trim();
  const verbMatch = stripped.match(/^(?:change|replace|edit|customize|regenerate|redraw|swap|update)\s+(.+)$/i);
  if (!verbMatch) {
    return { matched: false, targetNeedle: "", prompt: "" };
  }
  const rest = verbMatch[1].trim().replace(/[.!?]+$/, "");
  const splitMatch = rest.match(/^(.+?)\s+(?:to|with|into|for)\s+(.+)$/i);
  const targetRaw = (splitMatch ? splitMatch[1] : rest).trim();
  if (!/\b(?:poster|sign|billboard|ad|flyer)\b/i.test(targetRaw)) {
    return { matched: false, targetNeedle: "", prompt: "" };
  }
  const cleanedTarget = targetRaw
    .replace(/^(?:this|the|that|current|my)\s+/i, "")
    .trim()
    .toLowerCase();
  const targetNeedle = /^(?:poster|sign|billboard|ad|flyer)$/i.test(cleanedTarget)
    ? ""
    : cleanedTarget;
  const rawPrompt = splitMatch ? splitMatch[2].trim().replace(/^["']|["']$/g, "") : "";
  const prompt = /^something\s+else$/i.test(rawPrompt) ? "" : rawPrompt;
  return { matched: true, targetNeedle, prompt };
}

function inferAudioMimeFromFile(file) {
  const rawType = String(file?.type || "").trim();
  if (rawType) {
    return normalizeAudioMime(rawType);
  }
  const name = String(file?.name || "").toLowerCase();
  if (name.endsWith(".ogg") || name.endsWith(".opus")) return "audio/ogg";
  if (name.endsWith(".mp3")) return "audio/mpeg";
  if (name.endsWith(".m4a") || name.endsWith(".mp4") || name.endsWith(".aac")) return "audio/mp4";
  if (name.endsWith(".wav")) return "audio/wav";
  return "audio/webm";
}

/**
 * List available audio input devices without blocking capture when unsupported.
 */
export async function listAudioInputDevices(mediaDevices = globalThis.navigator?.mediaDevices) {
  if (!mediaDevices || typeof mediaDevices.enumerateDevices !== "function") {
    return [];
  }
  try {
    const devices = await mediaDevices.enumerateDevices();
    if (!Array.isArray(devices)) {
      return [];
    }
    const seen = new Set();
    const out = [];
    for (const dev of devices) {
      if (dev?.kind !== "audioinput") continue;
      const deviceId = String(dev.deviceId || "").trim();
      if (!deviceId || seen.has(deviceId)) continue;
      seen.add(deviceId);
      const label = String(dev.label || "").trim() || `Microphone ${out.length + 1}`;
      out.push({ deviceId, label });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Classify microphone/camera capture failures into actionable mobile & desktop guidance.
 */
export function diagnoseMediaPermissionError(kind = "microphone", err = null, env = {}) {
  const feature = kind === "camera" ? "camera" : "microphone";
  const featureTitle = feature === "camera" ? "Camera" : "Microphone";
  const doc = env.doc ?? (typeof document !== "undefined" ? document : null);
  const userAgent =
    env.userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  const isAndroid = /Android/i.test(userAgent);
  const errName = String(err?.name || "").trim();
  const errMsg = String(err?.message || "").trim();
  const permState = String(env.permissionState || "unknown").toLowerCase();
  const isSecureContext =
    env.isSecureContext !== undefined
      ? Boolean(env.isSecureContext)
      : globalThis.isSecureContext !== false;

  const policyBlocked =
    doc?.permissionsPolicy?.allowsFeature?.(feature) === false ||
    doc?.featurePolicy?.allowsFeature?.(feature) === false;

  const diagParts = [];
  if (errName || errMsg) {
    diagParts.push(errMsg ? `${errName || "Error"}: ${errMsg}` : errName);
  }
  if (permState && permState !== "unknown") {
    diagParts.push(`perm=${permState}`);
  }
  if (policyBlocked) {
    diagParts.push("policy=blocked");
  }
  if (!isSecureContext) {
    diagParts.push("secure=false");
  }
  const detail = diagParts.length > 0 ? `[${diagParts.join(" | ")}]` : "";
  const withDetail = (text) => (detail ? `${text} (${detail})` : text);

  if (policyBlocked) {
    return {
      reason: "policy-blocked",
      showReload: true,
      detail,
      message: withDetail(
        feature === "microphone"
          ? "This tab loaded under an older cached security policy that blocks microphone access. Tap Reload Page to activate permissions, or use Record via Device Mic / Upload Audio File below."
          : "This tab loaded under an older cached security policy that blocks camera access. Tap Reload Page to activate permissions, or upload an image file above.",
      ),
    };
  }

  if (!isSecureContext) {
    return {
      reason: "insecure-context",
      showReload: false,
      detail,
      message: withDetail(
        feature === "microphone"
          ? "Live microphone capture requires HTTPS (or localhost). Open the HTTPS URL, or use Record via Device Mic / Upload / Record Audio File below."
          : "Live camera capture requires HTTPS (or localhost). Open the HTTPS URL, or upload an image file above.",
      ),
    };
  }

  if (isLikelyInAppBrowser(userAgent)) {
    return {
      reason: "in-app-browser",
      showReload: false,
      detail,
      message: withDetail(
        feature === "microphone"
          ? "In-app browsers block live microphone pop-ups. Open this link in Safari or Chrome for live capture, or use Record via Device Mic / Upload / Record Audio File below."
          : "In-app browsers block live camera pop-ups. Open this link in Safari or Chrome for live capture, or upload an image file above.",
      ),
    };
  }

  if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
    const systemDenied = /system/i.test(errMsg);
    if (systemDenied || (isAndroid && permState === "prompt")) {
      return {
        reason: "denied",
        showReload: false,
        detail,
        message: withDetail(
          feature === "microphone"
            ? "Android blocked microphone access at the OS level before showing a site prompt. Enable Microphone in Android Settings > Apps > [Your Browser] > Permissions > Microphone, close any floating screen overlays, or use Record via Device Mic / Upload / Record Audio File below."
            : "Android blocked camera access at the OS level before showing a site prompt. Enable Camera in Android Settings > Apps > [Your Browser] > Permissions > Camera, close any floating screen overlays, or upload an image file above.",
        ),
      };
    }
    return {
      reason: "denied",
      showReload: false,
      detail,
      message: withDetail(
        feature === "microphone"
          ? "Microphone permission was blocked without a pop-up. Allow Microphone in your browser site settings (address bar lock/tune/aA icon) and OS privacy settings, or use Record via Device Mic / Upload / Record Audio File below."
          : "Camera permission was blocked without a pop-up. Allow Camera in your browser site settings (address bar lock/tune/aA icon) and OS privacy settings, or upload an image file above.",
      ),
    };
  }

  if (errName === "NotReadableError" || errName === "TrackStartError" || errName === "AbortError") {
    return {
      reason: "busy",
      showReload: false,
      detail,
      message: withDetail(
        feature === "microphone"
          ? "Microphone could not start (busy in another app, headset HFP conflict, or hardware muted). Select another Microphone above or use Upload / Record Audio File below."
          : "Camera could not start (busy in another app or hardware unavailable). Upload an image file above instead.",
      ),
    };
  }

  if (errName === "NotFoundError" || errName === "DevicesNotFoundError" || errName === "OverconstrainedError") {
    return {
      reason: "not-found",
      showReload: false,
      detail,
      message: withDetail(`No ${feature} device was detected.`),
    };
  }

  return {
    reason: "error",
    showReload: false,
    detail,
    message: withDetail(errMsg || `Could not access ${featureTitle.toLowerCase()}.`),
  };
}

const AUDIO_MIME_PREFERENCE = [
  { mimeType: "audio/ogg;codecs=opus", baseMime: "audio/ogg", ext: "ogg" },
  { mimeType: "audio/webm;codecs=opus", baseMime: "audio/webm", ext: "webm" },
  { mimeType: "audio/webm", baseMime: "audio/webm", ext: "webm" },
  { mimeType: "audio/mp4", baseMime: "audio/mp4", ext: "m4a" },
];

export function pickBestAudioRecorderMime(MediaRecorderCtor = globalThis.MediaRecorder) {
  if (!MediaRecorderCtor || typeof MediaRecorderCtor.isTypeSupported !== "function") {
    return { mimeType: "", baseMime: "audio/webm", ext: "webm" };
  }
  for (const candidate of AUDIO_MIME_PREFERENCE) {
    try {
      if (MediaRecorderCtor.isTypeSupported(candidate.mimeType)) {
        return { ...candidate };
      }
    } catch {
      // Ignore probe error on unsupported MIME string
    }
  }
  return { mimeType: "", baseMime: "audio/webm", ext: "webm" };
}

export function normalizeAudioMime(rawMime) {
  const clean = String(rawMime || "").split(";")[0].trim().toLowerCase();
  if (clean === "audio/ogg" || clean === "application/ogg") return "audio/ogg";
  if (clean === "audio/webm" || clean === "video/webm") return "audio/webm";
  if (clean === "audio/mp4" || clean === "audio/m4a" || clean === "audio/aac") return "audio/mp4";
  if (clean === "audio/mpeg" || clean === "audio/mp3") return "audio/mpeg";
  if (clean === "audio/wav" || clean === "audio/wave" || clean === "audio/x-wav") return "audio/wav";
  return "audio/webm";
}

export function audioExtForMime(rawMime) {
  const norm = normalizeAudioMime(rawMime);
  if (norm === "audio/ogg") return "ogg";
  if (norm === "audio/mpeg") return "mp3";
  if (norm === "audio/mp4") return "m4a";
  if (norm === "audio/wav") return "wav";
  return "webm";
}

/**
 * Encode mono Float32 PCM samples [-1, 1] into a 16-bit little-endian RIFF/WAVE buffer.
 */
export function encodePcmFloatToWav(floatSamples, sampleRate = 24000) {
  const samples = floatSamples instanceof Float32Array ? floatSamples : Float32Array.from(floatSamples || []);
  const rate = Math.max(8000, Math.min(96000, Math.floor(Number(sampleRate) || 24000)));
  const dataBytes = samples.length * 2;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);

  const writeAscii = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      out[offset + i] = str.charCodeAt(i);
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); // byteRate
  view.setUint16(32, 2, true); // blockAlign
  view.setUint16(34, 16, true); // bitsPerSample
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  let pos = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, Number(samples[i]) || 0));
    view.setInt16(pos, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    pos += 2;
  }
  return out;
}

async function toArrayBufferAndBytes(blobOrBytes) {
  if (!blobOrBytes) return { buffer: new ArrayBuffer(0), byteSize: 0 };
  if (blobOrBytes instanceof Uint8Array) {
    const copy = blobOrBytes.slice();
    return { buffer: copy.buffer, byteSize: copy.byteLength };
  }
  if (blobOrBytes instanceof ArrayBuffer) {
    return { buffer: blobOrBytes.slice(0), byteSize: blobOrBytes.byteLength };
  }
  if (typeof blobOrBytes.arrayBuffer === "function") {
    const buf = await blobOrBytes.arrayBuffer();
    return { buffer: buf, byteSize: buf.byteLength };
  }
  return { buffer: new ArrayBuffer(0), byteSize: 0 };
}

function hydrateVoiceoverRecord(rec) {
  if (!rec || typeof rec !== "object") return null;
  const mimeType = normalizeAudioMime(rec.mimeType);
  let blob = rec.blob || null;
  if (!blob && rec.bytes && typeof Blob !== "undefined") {
    blob = new Blob([rec.bytes], { type: mimeType });
  }
  if (!blob && !rec.bytes && !rec.remoteUrl) {
    return null;
  }
  return {
    ...rec,
    mimeType,
    blob,
    source: "human-voiceover",
  };
}

export async function saveHumanVoiceover(
  {
    text,
    speaker = "narrator",
    blob = null,
    bytes = null,
    mimeType = "audio/webm",
    targetLabel = "",
    remoteUrl = "",
    pendingSync = false,
    syncSiteSlug = "",
    syncApiBase = "./",
    syncedAt = "",
  } = {},
  options = {},
) {
  const normText = normalizeSpeechText(text);
  if (!normText) {
    throw new Error("Voiceover text cannot be empty.");
  }
  const normSpeaker = normalizeSpeakerId(speaker);
  const clipHash = await computeVoiceClipHash(normText, normSpeaker);
  const textHash = await computeTextOnlyHash(normText);
  const safeMime = normalizeAudioMime(mimeType || blob?.type || "audio/webm");
  const payload = await toArrayBufferAndBytes(bytes || blob);
  const cleanRemoteUrl = String(remoteUrl || "").trim();
  if (payload.byteSize === 0 && !cleanRemoteUrl) {
    throw new Error("Voiceover audio payload is empty.");
  }

  const saver = typeof options.saveMedia === "function" ? options.saveMedia : saveUserMedia;
  const clipRecord = {
    id: `${VOICEOVER_CLIP_PREFIX}${clipHash}`,
    kind: "voiceover",
    clipHash,
    textHash,
    speaker: normSpeaker,
    text: normText,
    targetLabel: String(targetLabel || "").trim().slice(0, 160),
    mimeType: safeMime,
    bytes: payload.buffer,
    byteSize: payload.byteSize,
    remoteUrl: cleanRemoteUrl,
    pendingSync: Boolean(pendingSync && !cleanRemoteUrl),
    syncSiteSlug: String(syncSiteSlug || "").trim().toLowerCase(),
    syncApiBase: String(syncApiBase || "./").trim() || "./",
    ...(syncedAt ? { syncedAt: String(syncedAt) } : {}),
    updatedAt: new Date().toISOString(),
  };
  await saver(clipRecord);

  await saver({
    id: `${VOICEOVER_TEXT_PREFIX}${textHash}`,
    kind: "voiceover-alias",
    clipHash,
    textHash,
    clipId: clipRecord.id,
    speaker: normSpeaker,
    updatedAt: clipRecord.updatedAt,
  });

  return hydrateVoiceoverRecord(clipRecord);
}

export async function readHumanVoiceover(text, speaker = "narrator", options = {}) {
  const normText = normalizeSpeechText(text);
  if (!normText) return null;
  const normSpeaker = normalizeSpeakerId(speaker);
  const loader = typeof options.loadMedia === "function" ? options.loadMedia : loadUserMedia;

  const clipHash = await computeVoiceClipHash(normText, normSpeaker);
  const exact = hydrateVoiceoverRecord(await loader(`${VOICEOVER_CLIP_PREFIX}${clipHash}`));
  if (exact) return exact;

  const textHash = await computeTextOnlyHash(normText);
  const alias = await loader(`${VOICEOVER_TEXT_PREFIX}${textHash}`);
  if (alias?.clipId) {
    const byText = hydrateVoiceoverRecord(await loader(alias.clipId));
    if (byText) return byText;
  }
  return null;
}

export async function listHumanVoiceovers(options = {}) {
  const lister = typeof options.listMedia === "function" ? options.listMedia : listUserMedia;
  const rows = await lister("voiceover");
  return (Array.isArray(rows) ? rows : []).map(hydrateVoiceoverRecord).filter(Boolean);
}

export async function listPendingVoiceovers(options = {}) {
  const items = await listHumanVoiceovers(options);
  return items.filter(
    (item) => item.pendingSync === true && !item.remoteUrl && Boolean(item.blob || item.bytes),
  );
}

export async function deleteHumanVoiceover(text, speaker = "narrator", options = {}) {
  const normText = normalizeSpeechText(text);
  if (!normText) return false;
  const normSpeaker = normalizeSpeakerId(speaker);
  const remover = typeof options.deleteMedia === "function" ? options.deleteMedia : deleteUserMedia;
  const clipHash = await computeVoiceClipHash(normText, normSpeaker);
  const textHash = await computeTextOnlyHash(normText);
  await remover(`${VOICEOVER_CLIP_PREFIX}${clipHash}`);
  await remover(`${VOICEOVER_TEXT_PREFIX}${textHash}`);
  return true;
}

function posterOverrideId(worldId = "default", thingId = "", slideIndex = 0) {
  const cleanWorld = String(worldId || "default").trim().toLowerCase() || "default";
  const cleanThing = String(thingId || "").trim().toLowerCase();
  const idx = Math.max(0, Math.floor(Number(slideIndex) || 0));
  return `${POSTER_OVERRIDE_PREFIX}${cleanWorld}:${cleanThing}:${idx}`;
}

export async function saveCustomPoster(
  {
    worldId = "default",
    thingId = "",
    slideIndex = 0,
    url = "",
    dataUrl = "",
    remoteUrl = "",
    source = "user-upload",
    prompt = "",
    label = "",
  } = {},
  options = {},
) {
  const cleanThing = String(thingId || "").trim().toLowerCase();
  if (!cleanThing) {
    throw new Error("Custom poster requires a thingId.");
  }
  const cleanWorld = String(worldId || "default").trim().toLowerCase() || "default";
  const idx = Math.max(0, Math.floor(Number(slideIndex) || 0));
  const displayUrl = String(remoteUrl || dataUrl || url || "").trim();
  if (!isSafePosterDisplayUrl(displayUrl)) {
    throw new Error("Unsupported or unsafe poster image URL.");
  }
  const saver = typeof options.saveMedia === "function" ? options.saveMedia : saveUserMedia;
  const record = {
    id: posterOverrideId(cleanWorld, cleanThing, idx),
    kind: "poster-override",
    worldId: cleanWorld,
    thingId: cleanThing,
    slideIndex: idx,
    url: displayUrl,
    remoteUrl: String(remoteUrl || "").trim(),
    dataUrl: isSafePosterDisplayUrl(dataUrl) ? String(dataUrl).trim() : "",
    source: String(source || "user-upload").trim(),
    prompt: String(prompt || "").trim().slice(0, 1000),
    label: String(label || "").trim().slice(0, 160),
    updatedAt: new Date().toISOString(),
  };
  return saver(record);
}

export async function readCustomPoster(worldId = "default", thingId = "", slideIndex = 0, options = {}) {
  const cleanThing = String(thingId || "").trim().toLowerCase();
  if (!cleanThing) return null;
  const loader = typeof options.loadMedia === "function" ? options.loadMedia : loadUserMedia;
  const rec = await loader(posterOverrideId(worldId, cleanThing, slideIndex));
  return rec && isSafePosterDisplayUrl(rec.url) ? rec : null;
}

export async function listCustomPostersForThing(worldId = "default", thingId = "", options = {}) {
  const cleanWorld = String(worldId || "default").trim().toLowerCase() || "default";
  const cleanThing = String(thingId || "").trim().toLowerCase();
  const out = new Map();
  if (!cleanThing) return out;
  const lister = typeof options.listMedia === "function" ? options.listMedia : listUserMedia;
  const rows = await lister("poster-override");
  for (const row of Array.isArray(rows) ? rows : []) {
    if (
      row &&
      String(row.worldId || "").trim().toLowerCase() === cleanWorld &&
      String(row.thingId || "").trim().toLowerCase() === cleanThing &&
      isSafePosterDisplayUrl(row.url)
    ) {
      out.set(Math.max(0, Math.floor(Number(row.slideIndex) || 0)), row);
    }
  }
  return out;
}

export async function deleteCustomPoster(worldId = "default", thingId = "", slideIndex = 0, options = {}) {
  const cleanThing = String(thingId || "").trim().toLowerCase();
  if (!cleanThing) return false;
  const remover = typeof options.deleteMedia === "function" ? options.deleteMedia : deleteUserMedia;
  await remover(posterOverrideId(worldId, cleanThing, slideIndex));
  return true;
}

export function stopMediaStream(stream) {
  if (!stream || typeof stream.getTracks !== "function") return;
  try {
    for (const track of stream.getTracks()) {
      try {
        track.stop?.();
      } catch {
        // Ignore track cleanup error
      }
    }
  } catch {
    // Ignore stream cleanup error
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const Reader = globalThis.FileReader;
    if (typeof Reader !== "function") {
      reject(new Error("FileReader unavailable"));
      return;
    }
    const reader = new Reader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Failed to read Blob as Data URL"));
    reader.readAsDataURL(blob);
  });
}

function loadImageElementFromBlob(blob, doc) {
  return new Promise((resolve, reject) => {
    const urlApi = globalThis.URL;
    if (!urlApi || typeof urlApi.createObjectURL !== "function") {
      reject(new Error("URL.createObjectURL unavailable"));
      return;
    }
    const objUrl = urlApi.createObjectURL(blob);
    const ImgCtor = doc?.defaultView?.Image || globalThis.Image;
    const img = typeof ImgCtor === "function" ? new ImgCtor() : doc.createElement("img");
    img.onload = () => {
      urlApi.revokeObjectURL?.(objUrl);
      resolve(img);
    };
    img.onerror = () => {
      urlApi.revokeObjectURL?.(objUrl);
      reject(new Error("Could not decode image"));
    };
    img.src = objUrl;
  });
}

/**
 * Resize and re-encode an image source onto a fresh <canvas>, stripping EXIF metadata.
 * When `squareCrop` is true, center-crops to 1:1 (suitable for profile headshots).
 */
export async function processImageBlobToDataUrl(
  source,
  { maxDim = 1280, squareCrop = false, quality = 0.86, doc = globalThis.document } = {},
) {
  if (!source) {
    throw new Error("No image source supplied.");
  }
  const effectiveMax = Math.max(64, Math.min(2048, Number(maxDim) || 1280));
  let drawable = source;
  let srcW = Number(source.videoWidth || source.naturalWidth || source.width || 0);
  let srcH = Number(source.videoHeight || source.naturalHeight || source.height || 0);
  let createdBitmap = false;

  if (!srcW || !srcH) {
    if (typeof globalThis.createImageBitmap === "function" && source instanceof Blob) {
      drawable = await globalThis.createImageBitmap(source);
      srcW = drawable.width;
      srcH = drawable.height;
      createdBitmap = true;
    } else if (source instanceof Blob && doc) {
      drawable = await loadImageElementFromBlob(source, doc);
      srcW = drawable.naturalWidth || drawable.width;
      srcH = drawable.naturalHeight || drawable.height;
    }
  }

  if (!srcW || !srcH || !doc || typeof doc.createElement !== "function") {
    if (source instanceof Blob) {
      const dataUrl = await blobToDataUrl(source);
      return {
        blob: source,
        dataUrl,
        mimeType: source.type || "image/png",
        width: srcW || 0,
        height: srcH || 0,
      };
    }
    throw new Error("Canvas image processing requires a browser document.");
  }

  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;
  if (squareCrop) {
    const side = Math.min(srcW, srcH);
    sx = Math.floor((srcW - side) / 2);
    sy = Math.floor((srcH - side) / 2);
    sw = side;
    sh = side;
  }

  const scale = Math.min(1, effectiveMax / Math.max(sw, sh));
  const outW = Math.max(1, Math.round(sw * scale));
  const outH = Math.max(1, Math.round(sh * scale));

  const canvas = doc.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    if (createdBitmap && typeof drawable.close === "function") drawable.close();
    throw new Error("2D canvas context unavailable.");
  }
  ctx.drawImage(drawable, sx, sy, sw, sh, 0, 0, outW, outH);
  if (createdBitmap && typeof drawable.close === "function") {
    drawable.close();
  }

  const encodeCanvas = (mime) =>
    new Promise((resolve) => {
      if (typeof canvas.toBlob === "function") {
        canvas.toBlob((b) => resolve(b), mime, quality);
      } else {
        resolve(null);
      }
    });

  let outBlob = await encodeCanvas("image/webp");
  let outMime = "image/webp";
  if (!outBlob || outBlob.type !== "image/webp") {
    outBlob = await encodeCanvas("image/jpeg");
    outMime = "image/jpeg";
  }
  const dataUrl = outBlob
    ? await blobToDataUrl(outBlob)
    : canvas.toDataURL(outMime, quality);

  return {
    blob: outBlob,
    dataUrl,
    mimeType: outMime,
    width: outW,
    height: outH,
  };
}

function resolveRelativeEdgeUploadUrl(apiBase, siteSlug, resourcePath) {
  const cleanSlug = encodeURIComponent(String(siteSlug || "").trim().toLowerCase());
  const rel = `api/sites/${cleanSlug}/${resourcePath}`;
  if (apiBase && /^https?:\/\//i.test(String(apiBase))) {
    const baseStr = String(apiBase).endsWith("/") ? String(apiBase) : `${apiBase}/`;
    return new URL(rel, baseStr).toString();
  }
  const origin = globalThis.window?.location?.href || "http://localhost/";
  const prefix = apiBase ? String(apiBase) : "./";
  const resolvedBase = new URL(prefix, origin).toString();
  return new URL(rel, resolvedBase.endsWith("/") ? resolvedBase : `${resolvedBase}/`).toString();
}

export async function uploadMediaToEdge({
  apiBase = "./",
  siteSlug = "",
  kind = "asset",
  blob,
  mimeType = "",
  extraFields = {},
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleanSlug = String(siteSlug || "").trim().toLowerCase();
  if (!cleanSlug || !blob || typeof fetchImpl !== "function") {
    return { ok: false, skipped: true, reason: "offline-or-no-site" };
  }

  const isVoiceover = kind === "voiceover";
  const endpointUrl = resolveRelativeEdgeUploadUrl(
    apiBase,
    cleanSlug,
    isVoiceover ? "voiceovers" : "assets",
  );
  const FormDataCtor = globalThis.FormData;
  if (typeof FormDataCtor !== "function") {
    return { ok: false, skipped: true, reason: "no-formdata" };
  }

  const fd = new FormDataCtor();
  const safeMime = mimeType || blob.type || (isVoiceover ? "audio/webm" : "image/webp");
  const ext = isVoiceover
    ? audioExtForMime(safeMime)
    : safeMime === "image/png"
      ? "png"
      : safeMime === "image/jpeg"
        ? "jpg"
        : "webp";
  fd.append("file", blob, `upload.${ext}`);
  for (const [k, v] of Object.entries(extraFields || {})) {
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      fd.append(k, String(v).trim());
    }
  }

  let res;
  try {
    res = await fetchImpl(endpointUrl, {
      method: "POST",
      credentials: "include",
      body: fd,
    });
  } catch (err) {
    return {
      ok: false,
      networkError: true,
      status: 0,
      error: err?.message || "Network unavailable.",
    };
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    return {
      ok: false,
      status: res.status,
      error: data?.error || `Upload failed (${res.status}).`,
    };
  }
  return {
    ok: true,
    media: isVoiceover ? data.voiceover : data.asset,
  };
}

export async function flushPendingVoiceovers({
  getContext = null,
  uploadImpl = uploadMediaToEdge,
  fetchImpl = globalThis.fetch,
  listMedia = undefined,
  saveMedia = undefined,
  isOnline = undefined,
} = {}) {
  const pending = await listPendingVoiceovers({ listMedia });
  if (typeof isOnline === "function" && !isOnline()) {
    return { syncedMediaCount: 0, remainingMediaCount: pending.length };
  }
  if (pending.length === 0) {
    return { syncedMediaCount: 0, remainingMediaCount: 0 };
  }

  const ctx = typeof getContext === "function" ? getContext() || {} : {};
  const saver = typeof saveMedia === "function" ? saveMedia : saveUserMedia;
  let syncedMediaCount = 0;

  for (const item of pending) {
    const siteSlug = String(item.syncSiteSlug || ctx.siteSlug || "").trim().toLowerCase();
    if (!siteSlug || ctx.signedIn === false) {
      continue;
    }
    const blob =
      item.blob ||
      (item.bytes && typeof Blob !== "undefined"
        ? new Blob([item.bytes], { type: item.mimeType || "audio/webm" })
        : null);
    if (!blob) {
      continue;
    }
    const up = await uploadImpl({
      apiBase: item.syncApiBase || ctx.apiBase || "./",
      siteSlug,
      kind: "voiceover",
      blob,
      mimeType: item.mimeType,
      extraFields: {
        clipHash: item.clipHash,
        textHash: item.textHash,
        targetLabel: item.targetLabel || String(item.text || "").slice(0, 80),
      },
      fetchImpl,
    });
    if (up?.networkError || up?.status === 0 || up?.status === 401) {
      break;
    }
    if (up?.ok && up.media?.url) {
      const updatedRecord = {
        id: item.id,
        kind: "voiceover",
        clipHash: item.clipHash,
        textHash: item.textHash,
        speaker: item.speaker,
        text: item.text,
        targetLabel: item.targetLabel || "",
        mimeType: item.mimeType,
        bytes: item.bytes,
        byteSize: item.byteSize,
        remoteUrl: up.media.url,
        pendingSync: false,
        syncSiteSlug: siteSlug,
        syncApiBase: item.syncApiBase || ctx.apiBase || "./",
        syncedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await saver(updatedRecord);
      syncedMediaCount += 1;
    }
  }

  return {
    syncedMediaCount,
    remainingMediaCount: Math.max(0, pending.length - syncedMediaCount),
  };
}

export function createMediaCaptureController({
  dialogEl = null,
  titleEl = null,
  bodyEl = null,
  closeBtnEl = null,
  getContext = null,
  onAnnounce = null,
  onSyncChange = null,
} = {}) {
  let activeStream = null;
  let activeRecorder = null;
  let activeTimerId = null;
  let activeFinalizeTimerId = null;
  let activeMeterStop = null;
  let onAbortRecording = null;
  let previewAudioEl = null;
  let previewObjectUrl = "";

  function announce(msg) {
    if (typeof onAnnounce === "function" && msg) {
      onAnnounce(msg);
    }
  }

  async function reloadWithServiceWorkerUpdate() {
    try {
      const sw = globalThis.navigator?.serviceWorker;
      if (sw && typeof sw.getRegistrations === "function") {
        const regs = await sw.getRegistrations();
        if (Array.isArray(regs)) {
          await Promise.allSettled(regs.map((reg) => reg?.update?.()));
        }
      }
    } catch {
      // Ignore SW update failure before reload
    }
    globalThis.location?.reload?.();
  }

  function startMicLevelMonitor(doc, stream, track, onMuteDetected = null) {
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (typeof Ctor !== "function" || !stream) {
      return () => ({ meterAvailable: false, maxRms: 0 });
    }
    let audioCtx = null;
    let source = null;
    let analyser = null;
    let monitorId = null;
    let closed = false;
    let maxRms = 0;
    let silentTicks = 0;

    try {
      audioCtx = new Ctor();
      audioCtx.resume?.().catch?.(() => {});
      source = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      const samples = new Float32Array(analyser.fftSize);

      monitorId = globalThis.setInterval?.(() => {
        if (closed || !analyser) return;
        let rms = 0;
        if (typeof analyser.getFloatTimeDomainData === "function") {
          analyser.getFloatTimeDomainData(samples);
          let sumSq = 0;
          for (let i = 0; i < samples.length; i += 1) {
            sumSq += samples[i] * samples[i];
          }
          rms = Math.sqrt(sumSq / samples.length);
        }
        if (rms > maxRms) {
          maxRms = rms;
        }
        if (rms < 0.0015 || track?.muted) {
          silentTicks += 1;
        } else {
          silentTicks = 0;
        }
        const levelVal = Math.min(1, Number((rms * 4).toFixed(3)));
        const meterEl = doc?.getElementById?.("media-voice-level");
        if (meterEl) {
          meterEl.value = levelVal;
        }
        const levelTextEl = doc?.getElementById?.("media-voice-level-text");
        if (levelTextEl) {
          if (track?.muted) {
            levelTextEl.textContent = "Mic muted in OS or hardware";
          } else if (silentTicks >= 25 && maxRms < 0.0015) {
            levelTextEl.textContent = "Mic silent — check OS Sound Input";
          } else {
            const pct = Math.min(100, Math.round(levelVal * 100));
            levelTextEl.textContent = `Mic level: ${pct}%`;
          }
        }
        if (track?.muted && typeof onMuteDetected === "function") {
          onMuteDetected();
        }
      }, 100);
    } catch {
      if (monitorId) {
        globalThis.clearInterval?.(monitorId);
        monitorId = null;
      }
      try {
        void audioCtx?.close?.()?.catch?.(() => {});
      } catch {
        // Ignore close failure
      }
      return () => ({ meterAvailable: false, maxRms: 0 });
    }

    return () => {
      if (closed) {
        return { meterAvailable: true, maxRms };
      }
      closed = true;
      if (monitorId) {
        globalThis.clearInterval?.(monitorId);
        monitorId = null;
      }
      try {
        source?.disconnect?.();
      } catch {
        // Ignore disconnect error
      }
      try {
        analyser?.disconnect?.();
      } catch {
        // Ignore disconnect error
      }
      try {
        void audioCtx?.close?.()?.catch?.(() => {});
      } catch {
        // Ignore close error
      }
      audioCtx = null;
      source = null;
      analyser = null;
      return { meterAvailable: true, maxRms };
    };
  }

  function cleanupAudioPreview() {
    if (previewAudioEl) {
      try {
        previewAudioEl.pause?.();
      } catch {
        // Ignore pause error
      }
      previewAudioEl = null;
    }
    if (previewObjectUrl) {
      try {
        globalThis.URL?.revokeObjectURL?.(previewObjectUrl);
      } catch {
        // Ignore revoke error
      }
      previewObjectUrl = "";
    }
  }

  function stopActiveStreams() {
    if (activeTimerId) {
      globalThis.clearInterval?.(activeTimerId);
      activeTimerId = null;
    }
    if (activeFinalizeTimerId) {
      globalThis.clearTimeout?.(activeFinalizeTimerId);
      activeFinalizeTimerId = null;
    }
    if (activeMeterStop) {
      try {
        activeMeterStop();
      } catch {
        // Ignore meter stop error
      }
      activeMeterStop = null;
    }
    if (onAbortRecording) {
      try {
        onAbortRecording();
      } catch {
        // Ignore abort callback error
      }
      onAbortRecording = null;
    }
    if (activeRecorder && activeRecorder.state && activeRecorder.state !== "inactive") {
      try {
        activeRecorder.stop();
      } catch {
        // Ignore stop error
      }
    }
    activeRecorder = null;
    if (activeStream) {
      stopMediaStream(activeStream);
      activeStream = null;
    }
    cleanupAudioPreview();
  }

  function openDialog() {
    if (!dialogEl) return;
    if (typeof dialogEl.showModal === "function" && !dialogEl.open) {
      dialogEl.showModal();
    } else {
      dialogEl.open = true;
    }
  }

  function closeDialog(reason = "close") {
    stopActiveStreams();
    if (!dialogEl) return;
    if (typeof dialogEl.close === "function" && dialogEl.open) {
      dialogEl.close(reason);
    } else {
      dialogEl.open = false;
    }
  }

  if (closeBtnEl) {
    closeBtnEl.addEventListener("click", () => closeDialog("close"));
  }
  if (dialogEl) {
    installDialogLightDismiss(dialogEl);
    dialogEl.addEventListener("close", () => {
      stopActiveStreams();
      if ("returnValue" in dialogEl) {
        dialogEl.returnValue = "";
      }
    });
    dialogEl.addEventListener("cancel", () => {
      stopActiveStreams();
    });
  }

  function resolveCtx() {
    return typeof getContext === "function" ? getContext() || {} : {};
  }

  async function openVoiceoverRecorder({
    text = "",
    speaker = "narrator",
    label = "",
    onSaved = null,
  } = {}) {
    if (!dialogEl || !titleEl || !bodyEl) return;
    const doc = bodyEl.ownerDocument || dialogEl.ownerDocument || globalThis.document;
    stopActiveStreams();

    const normSpeaker = normalizeSpeakerId(speaker || "narrator");
    let draftText = normalizeSpeechText(text || "");
    let recordedBlob = null;
    let recordedMime = "";
    let existingVoiceover = draftText ? await readHumanVoiceover(draftText, normSpeaker) : null;
    let elapsedSec = 0;
    let statusText = existingVoiceover
      ? "A saved human voiceover already overrides AI speech for this text."
      : "Press Start Recording or use Record via Device Mic / Upload Audio File below.";
    let statusOk = true;
    let lastMicDiag = null;
    let isRecording = false;
    let isFinalizing = false;
    let chunks = [];
    let selectedDeviceId = "";
    let audioInputs = [];
    let activeTrackLabel = "";
    let trackWasMuted = false;
    let aborted = false;

    titleEl.textContent = label ? `Record Voiceover — ${label}` : "Record Voiceover";

    function syncDeviceSelectDom() {
      const sel = doc.getElementById("media-voice-device-select");
      if (!sel) return;
      const opts = [];
      const defaultOpt = doc.createElement("option");
      defaultOpt.value = "";
      defaultOpt.textContent = "Default system microphone";
      defaultOpt.selected = !selectedDeviceId;
      opts.push(defaultOpt);
      for (const dev of audioInputs) {
        const opt = doc.createElement("option");
        opt.value = dev.deviceId;
        opt.textContent = dev.label;
        opt.selected = selectedDeviceId === dev.deviceId;
        opts.push(opt);
      }
      sel.replaceChildren(...opts);
      sel.value = selectedDeviceId;
      sel.disabled = isRecording || isFinalizing;
    }

    async function refreshAudioInputs({ updateDom = false } = {}) {
      const devices = await listAudioInputDevices(globalThis.navigator?.mediaDevices);
      if (aborted) return;
      audioInputs = devices;
      if (selectedDeviceId && !devices.some((d) => d.deviceId === selectedDeviceId)) {
        selectedDeviceId = "";
      }
      if (updateDom && !isRecording && !isFinalizing) {
        syncDeviceSelectDom();
      }
    }

    function stopRecordingGracefully() {
      if (activeTimerId) {
        globalThis.clearInterval?.(activeTimerId);
        activeTimerId = null;
      }
      if (!activeRecorder || activeRecorder.state === "inactive") {
        if (activeMeterStop) {
          activeMeterStop();
          activeMeterStop = null;
        }
        if (activeStream) {
          stopMediaStream(activeStream);
          activeStream = null;
        }
        activeRecorder = null;
        isRecording = false;
        isFinalizing = false;
        renderRecorder();
        return;
      }

      isFinalizing = true;
      statusOk = true;
      statusText = "Finalizing audio recording...";
      const recBtn = doc.getElementById("media-voice-record-btn");
      if (recBtn) {
        recBtn.disabled = true;
        recBtn.textContent = "Finalizing...";
      }
      const stEl = doc.getElementById("media-voice-status");
      if (stEl) {
        stEl.className = "wizard-status-ok";
        stEl.textContent = statusText;
      }

      if (activeFinalizeTimerId) {
        globalThis.clearTimeout?.(activeFinalizeTimerId);
      }
      const timedRecorder = activeRecorder;
      const timedStream = activeStream;
      activeFinalizeTimerId = globalThis.setTimeout?.(() => {
        activeFinalizeTimerId = null;
        if (!isFinalizing || aborted) return;
        if (activeMeterStop) {
          activeMeterStop();
          activeMeterStop = null;
        }
        if (timedStream) {
          stopMediaStream(timedStream);
        }
        if (activeStream === timedStream) activeStream = null;
        if (activeRecorder === timedRecorder) activeRecorder = null;
        onAbortRecording = null;
        isFinalizing = false;
        isRecording = false;
        statusOk = false;
        statusText =
          "Recording timed out while finalizing. Select another Microphone above or use Record via Device Mic / Upload Audio File.";
        renderRecorder();
        announce(statusText);
      }, 2500);

      try {
        // Let MediaRecorder flush its final dataavailable chunk before onstop stops the tracks.
        activeRecorder.stop();
      } catch {
        if (activeFinalizeTimerId) {
          globalThis.clearTimeout?.(activeFinalizeTimerId);
          activeFinalizeTimerId = null;
        }
        if (activeMeterStop) {
          activeMeterStop();
          activeMeterStop = null;
        }
        if (activeStream) {
          stopMediaStream(activeStream);
          activeStream = null;
        }
        activeRecorder = null;
        onAbortRecording = null;
        isFinalizing = false;
        isRecording = false;
        statusOk = false;
        statusText = "Microphone recording failed to stop cleanly.";
        renderRecorder();
      }
    }

    function handleAudioFileSelection(fileInput) {
      const file = fileInput?.files?.[0];
      if (!file) return;
      if (file.size <= 0) {
        statusOk = false;
        statusText = "Selected audio file is empty.";
        renderRecorder();
        announce(statusText);
        return;
      }
      if (file.size > VOICEOVER_MAX_FILE_BYTES) {
        statusOk = false;
        statusText = "Audio file exceeds 10 MB limit.";
        renderRecorder();
        announce(statusText);
        return;
      }
      lastMicDiag = null;
      recordedMime = inferAudioMimeFromFile(file);
      recordedBlob = file;
      statusOk = true;
      statusText = `Loaded ${file.name || "audio clip"} (${(file.size / 1024).toFixed(1)} KB). Preview or Save Voiceover to activate.`;
      renderRecorder();
      announce(statusText);
    }

    function renderRecorder() {
      const wrap = doc.createElement("div");
      wrap.className = "media-capture-stack";

      const privacyNote = doc.createElement("p");
      privacyNote.className = "hint-text media-privacy-note";
      privacyNote.textContent =
        "Microphone access runs only after you click Start Recording (or use Record via Device Mic / Upload Audio File on mobile). Saving only overrides this specific line; default neural AI voice continues for all other lines.";

      const textGroup = doc.createElement("div");
      textGroup.className = "field-group";
      const textLbl = doc.createElement("label");
      textLbl.htmlFor = "media-voice-prompt-text";
      textLbl.textContent = "Line or Description to Read Aloud";
      const textArea = doc.createElement("textarea");
      textArea.id = "media-voice-prompt-text";
      textArea.rows = 3;
      textArea.value = draftText;
      textArea.addEventListener("input", () => {
        draftText = textArea.value;
      });
      textGroup.append(textLbl, textArea);

      const deviceGroup = doc.createElement("div");
      deviceGroup.className = "field-group voice-device-row";
      const deviceLbl = doc.createElement("label");
      deviceLbl.htmlFor = "media-voice-device-select";
      deviceLbl.textContent = "Microphone";
      const deviceSelect = doc.createElement("select");
      deviceSelect.id = "media-voice-device-select";
      deviceSelect.disabled = isRecording || isFinalizing;
      const defaultOpt = doc.createElement("option");
      defaultOpt.value = "";
      defaultOpt.textContent = "Default system microphone";
      defaultOpt.selected = !selectedDeviceId;
      deviceSelect.append(defaultOpt);
      for (const dev of audioInputs) {
        const opt = doc.createElement("option");
        opt.value = dev.deviceId;
        opt.textContent = dev.label;
        opt.selected = selectedDeviceId === dev.deviceId;
        deviceSelect.append(opt);
      }
      deviceSelect.value = selectedDeviceId;
      deviceSelect.addEventListener("change", () => {
        selectedDeviceId = String(deviceSelect.value || "");
      });
      deviceGroup.append(deviceLbl, deviceSelect);

      const meterRow = doc.createElement("div");
      meterRow.className = "voice-recorder-meter";
      const timerSpan = doc.createElement("span");
      timerSpan.id = "media-voice-timer";
      timerSpan.className = "route-pill";
      timerSpan.textContent = isFinalizing
        ? "Finalizing..."
        : isRecording
          ? `REC ${elapsedSec}s / ${VOICEOVER_MAX_SECONDS}s`
          : recordedBlob
            ? `Recorded (${(recordedBlob.size / 1024).toFixed(1)} KB, ${audioExtForMime(recordedMime).toUpperCase()})`
            : existingVoiceover
              ? "Human voiceover active"
              : "Ready";
      meterRow.append(timerSpan);

      if (isRecording) {
        const levelWrap = doc.createElement("div");
        levelWrap.className = "voice-level-meter";
        const levelMeter = doc.createElement("meter");
        levelMeter.id = "media-voice-level";
        levelMeter.min = 0;
        levelMeter.max = 1;
        levelMeter.low = 0.02;
        levelMeter.high = 0.6;
        levelMeter.value = 0;
        const levelText = doc.createElement("span");
        levelText.id = "media-voice-level-text";
        levelText.className = "hint-text";
        levelText.textContent = activeTrackLabel ? `Listening (${activeTrackLabel})...` : "Listening...";
        levelWrap.append(levelMeter, levelText);
        meterRow.append(levelWrap);
      }

      const controls = doc.createElement("div");
      controls.className = "media-action-row";

      const recordBtn = doc.createElement("button");
      recordBtn.type = "button";
      recordBtn.id = "media-voice-record-btn";
      recordBtn.className = isRecording ? "action-btn danger-btn" : "action-btn primary-btn";
      recordBtn.textContent = isFinalizing
        ? "Finalizing..."
        : isRecording
          ? "Stop Recording"
          : "Start Recording";
      recordBtn.disabled = isFinalizing;
      if (!isFinalizing) {
        recordBtn.autofocus = true;
      }
      recordBtn.addEventListener("click", async () => {
        if (isFinalizing) {
          return;
        }
        if (isRecording) {
          stopRecordingGracefully();
          return;
        }
        const mediaDevices = globalThis.navigator?.mediaDevices;
        if (!mediaDevices || typeof mediaDevices.getUserMedia !== "function") {
          lastMicDiag = diagnoseMediaPermissionError(
            "microphone",
            {
              name: "NotSupportedError",
              message: "Microphone capture is not available in this browser context (HTTPS or localhost required).",
            },
            {
              doc,
              userAgent: globalThis.navigator?.userAgent || "",
              isSecureContext: globalThis.isSecureContext !== false,
            },
          );
          statusOk = false;
          statusText = lastMicDiag.message;
          renderRecorder();
          announce(statusText);
          return;
        }
        try {
          cleanupAudioPreview();
          lastMicDiag = null;
          aborted = false;

          // Call getUserMedia as the very first await to preserve mobile transient user activation.
          let stream;
          if (selectedDeviceId) {
            try {
              stream = await mediaDevices.getUserMedia({
                audio: { deviceId: { exact: selectedDeviceId } },
              });
            } catch (devErr) {
              if (devErr?.name === "OverconstrainedError" || devErr?.name === "NotFoundError") {
                selectedDeviceId = "";
                stream = await mediaDevices.getUserMedia({ audio: true });
              } else {
                throw devErr;
              }
            }
          } else {
            stream = await mediaDevices.getUserMedia({ audio: true });
          }

          activeStream = stream;
          const track = stream.getAudioTracks?.()?.[0] || null;
          activeTrackLabel = String(track?.label || "").trim();
          trackWasMuted = Boolean(track?.muted);
          track?.addEventListener?.("mute", () => {
            trackWasMuted = true;
          });
          void refreshAudioInputs({ updateDom: false });

          const MediaRec = globalThis.MediaRecorder;
          if (typeof MediaRec !== "function") {
            stopMediaStream(stream);
            activeStream = null;
            statusOk = false;
            statusText =
              "MediaRecorder is unsupported in this browser. Use Record via Device Mic / Upload Audio File below.";
            renderRecorder();
            return;
          }
          const picked = pickBestAudioRecorderMime(MediaRec);
          const recOpts = picked.mimeType ? { mimeType: picked.mimeType } : undefined;
          let recorder;
          if (recOpts) {
            try {
              recorder = new MediaRec(stream, recOpts);
            } catch {
              recorder = new MediaRec(stream);
            }
          } else {
            recorder = new MediaRec(stream);
          }
          activeRecorder = recorder;
          chunks = [];
          recordedBlob = null;
          elapsedSec = 0;
          isRecording = true;
          isFinalizing = false;
          statusOk = true;
          statusText = activeTrackLabel
            ? `Recording live from ${activeTrackLabel}...`
            : "Recording live from microphone...";

          activeMeterStop = startMicLevelMonitor(doc, stream, track, () => {
            trackWasMuted = true;
          });
          onAbortRecording = () => {
            aborted = true;
          };

          recorder.ondataavailable = (ev) => {
            if (ev?.data && ev.data.size > 0) {
              chunks.push(ev.data);
            }
          };
          recorder.onstop = () => {
            if (activeTimerId) {
              globalThis.clearInterval?.(activeTimerId);
              activeTimerId = null;
            }
            if (activeFinalizeTimerId) {
              globalThis.clearTimeout?.(activeFinalizeTimerId);
              activeFinalizeTimerId = null;
            }
            const meterRes = activeMeterStop
              ? activeMeterStop()
              : { meterAvailable: false, maxRms: 0 };
            activeMeterStop = null;
            onAbortRecording = null;
            stopMediaStream(stream);
            if (activeStream === stream) activeStream = null;
            if (activeRecorder === recorder) activeRecorder = null;
            if (aborted) {
              isRecording = false;
              isFinalizing = false;
              return;
            }
            isRecording = false;
            isFinalizing = false;
            const outMime = normalizeAudioMime(recorder.mimeType || picked.baseMime || "audio/webm");
            recordedMime = outMime;
            recordedBlob = new Blob(chunks, { type: outMime });
            const deviceSuffix = activeTrackLabel ? ` from '${activeTrackLabel}'` : "";
            if (recordedBlob.size === 0) {
              statusOk = false;
              statusText = activeTrackLabel
                ? `Recording produced 0 bytes from '${activeTrackLabel}'. Select another Microphone above, check OS Sound Input, or use Record via Device Mic / Upload Audio File.`
                : "Recording produced no audio. Select another Microphone above, check OS Sound Input, or use Record via Device Mic / Upload Audio File.";
            } else if (
              trackWasMuted ||
              (meterRes.meterAvailable && elapsedSec >= 1 && meterRes.maxRms < 0.0015)
            ) {
              statusOk = false;
              statusText = `Captured ${elapsedSec}s${deviceSuffix}, but input sounded silent or muted. Check OS Sound Input or choose another Microphone above.`;
            } else {
              statusOk = true;
              statusText = `Captured ${elapsedSec}s voiceover${deviceSuffix}. Preview or Save Voiceover to activate.`;
            }
            renderRecorder();
            announce(statusText);
          };
          recorder.onerror = () => {
            stopActiveStreams();
            isRecording = false;
            isFinalizing = false;
            statusOk = false;
            statusText = "Microphone recording encountered an error.";
            renderRecorder();
          };
          if (picked.baseMime === "audio/mp4" || !picked.mimeType) {
            recorder.start();
          } else {
            recorder.start(500);
          }
          activeTimerId = globalThis.setInterval?.(() => {
            elapsedSec += 1;
            const tEl = doc.getElementById("media-voice-timer");
            if (tEl) tEl.textContent = `REC ${elapsedSec}s / ${VOICEOVER_MAX_SECONDS}s`;
            if (elapsedSec >= VOICEOVER_MAX_SECONDS) {
              stopRecordingGracefully();
            }
          }, 1000);
          renderRecorder();
          announce("Microphone recording started.");
        } catch (err) {
          let permissionState = "unknown";
          try {
            const p = await globalThis.navigator?.permissions?.query?.({ name: "microphone" });
            if (p && typeof p.state === "string") {
              permissionState = p.state;
            }
          } catch {
            // Safari and some browsers do not support permissions.query for microphone
          }
          stopActiveStreams();
          isRecording = false;
          isFinalizing = false;
          statusOk = false;
          lastMicDiag = diagnoseMediaPermissionError("microphone", err, {
            doc,
            userAgent: globalThis.navigator?.userAgent || "",
            permissionState,
            isSecureContext: globalThis.isSecureContext !== false,
          });
          statusText = lastMicDiag.message;
          renderRecorder();
          announce(statusText);
        }
      });
      controls.append(recordBtn);

      if (!isRecording && !isFinalizing) {
        const captureLabel = doc.createElement("label");
        captureLabel.className = "action-btn";
        captureLabel.htmlFor = "media-voice-capture-input";
        captureLabel.textContent = "Record via Device Mic";
        const captureInput = doc.createElement("input");
        captureInput.type = "file";
        captureInput.id = "media-voice-capture-input";
        captureInput.accept = "audio/*";
        captureInput.setAttribute("capture", "user");
        captureInput.className = "sr-only";
        captureInput.addEventListener("change", () => handleAudioFileSelection(captureInput));
        captureLabel.append(captureInput);
        controls.append(captureLabel);

        const uploadLabel = doc.createElement("label");
        uploadLabel.className = "action-btn";
        uploadLabel.htmlFor = "media-voice-file-input";
        uploadLabel.textContent = "Upload Audio File";
        const fileInput = doc.createElement("input");
        fileInput.type = "file";
        fileInput.id = "media-voice-file-input";
        fileInput.accept = "audio/*";
        fileInput.className = "sr-only";
        fileInput.addEventListener("change", () => handleAudioFileSelection(fileInput));
        uploadLabel.append(fileInput);
        controls.append(uploadLabel);
      }

      if (lastMicDiag?.showReload) {
        const reloadBtn = doc.createElement("button");
        reloadBtn.type = "button";
        reloadBtn.id = "media-voice-reload-btn";
        reloadBtn.className = "action-btn";
        reloadBtn.textContent = "Reload Page";
        reloadBtn.addEventListener("click", () => {
          void reloadWithServiceWorkerUpdate();
        });
        controls.append(reloadBtn);
      }

      const playableBlob = recordedBlob || existingVoiceover?.blob || null;
      if (playableBlob) {
        const audioWrap = doc.createElement("div");
        audioWrap.className = "media-audio-preview-wrap";
        const audioEl = doc.createElement("audio");
        audioEl.controls = true;
        audioEl.preload = "auto";
        audioEl.id = "media-voice-preview-audio";
        cleanupAudioPreview();
        if (typeof globalThis.URL?.createObjectURL === "function") {
          previewObjectUrl = globalThis.URL.createObjectURL(playableBlob);
          audioEl.src = previewObjectUrl;
        }
        previewAudioEl = audioEl;
        audioWrap.append(audioEl);
        meterRow.append(audioWrap);
      }

      if (recordedBlob && recordedBlob.size > 0) {
        const saveBtn = doc.createElement("button");
        saveBtn.type = "button";
        saveBtn.id = "media-voice-save-btn";
        saveBtn.className = "action-btn primary-btn";
        saveBtn.textContent = "Save Voiceover";
        saveBtn.addEventListener("click", async () => {
          const cleanPrompt = normalizeSpeechText(draftText);
          if (!cleanPrompt) {
            statusOk = false;
            statusText = "Enter the text line to associate with this voiceover.";
            renderRecorder();
            return;
          }
          let remoteUrl = "";
          const runtimeCtx = resolveCtx();
          const onlineNow = globalThis.navigator?.onLine !== false;
          if (onlineNow && runtimeCtx.siteSlug && runtimeCtx.signedIn) {
            const clipHash = await computeVoiceClipHash(cleanPrompt, normSpeaker);
            const textHash = await computeTextOnlyHash(cleanPrompt);
            const up = await uploadMediaToEdge({
              apiBase: runtimeCtx.apiBase || "./",
              siteSlug: runtimeCtx.siteSlug,
              kind: "voiceover",
              blob: recordedBlob,
              mimeType: recordedMime,
              extraFields: {
                clipHash,
                textHash,
                targetLabel: label || cleanPrompt.slice(0, 80),
              },
            });
            if (up.ok && up.media?.url) {
              remoteUrl = up.media.url;
            }
          }
          const shouldQueueSync = !remoteUrl && !runtimeCtx.staticSandbox;
          const saved = await saveHumanVoiceover({
            text: cleanPrompt,
            speaker: normSpeaker,
            blob: recordedBlob,
            mimeType: recordedMime,
            targetLabel: label || "",
            remoteUrl,
            pendingSync: shouldQueueSync,
            syncSiteSlug: runtimeCtx.siteSlug || "",
            syncApiBase: runtimeCtx.apiBase || "./",
          });
          existingVoiceover = saved;
          statusOk = true;
          statusText = remoteUrl
            ? "Saved human voiceover locally and synced to hosted site."
            : shouldQueueSync
              ? "Saved human voiceover locally and queued to sync when online."
              : "Saved human voiceover locally (overrides AI voiceover).";
          if (typeof onSyncChange === "function") {
            onSyncChange(saved);
          }
          if (typeof onSaved === "function") {
            onSaved(saved);
          }
          renderRecorder();
          announce(statusText);
        });
        controls.append(saveBtn);

        const dlLink = doc.createElement("a");
        dlLink.className = "action-btn";
        dlLink.textContent = "Download Audio";
        dlLink.download = `voiceover-${Date.now()}.${audioExtForMime(recordedMime)}`;
        if (previewObjectUrl) {
          dlLink.href = previewObjectUrl;
        }
        controls.append(dlLink);
      }

      if (existingVoiceover) {
        const delBtn = doc.createElement("button");
        delBtn.type = "button";
        delBtn.id = "media-voice-remove-btn";
        delBtn.className = "action-btn";
        delBtn.textContent = "Remove Custom Voiceover";
        delBtn.addEventListener("click", async () => {
          await deleteHumanVoiceover(draftText, normSpeaker);
          existingVoiceover = null;
          recordedBlob = null;
          statusOk = true;
          statusText = "Custom human voiceover removed; default voice restored.";
          if (typeof onSyncChange === "function") {
            onSyncChange(null);
          }
          renderRecorder();
          announce(statusText);
        });
        controls.append(delBtn);
      }

      const statusP = doc.createElement("p");
      statusP.id = "media-voice-status";
      statusP.className = statusOk ? "wizard-status-ok" : "dialog-error";
      statusP.setAttribute("role", "status");
      statusP.textContent = statusText;

      wrap.append(privacyNote, textGroup, deviceGroup, meterRow, controls, statusP);
      bodyEl.replaceChildren(wrap);
    }

    renderRecorder();
    openDialog();
    void refreshAudioInputs({ updateDom: true });
  }

  async function openPhotoCapture({
    title = "Add Photo or Headshot",
    defaultSquare = false,
    initialUrl = "",
    assetKind = "attachment",
    onSelected = null,
  } = {}) {
    if (!dialogEl || !titleEl || !bodyEl) return;
    const doc = bodyEl.ownerDocument || dialogEl.ownerDocument || globalThis.document;
    stopActiveStreams();

    let squareCrop = Boolean(defaultSquare);
    let facingMode = "user";
    let cameraActive = false;
    let captureSource = "user-upload";
    let previewResult = initialUrl
      ? { dataUrl: initialUrl, blob: null, mimeType: "", width: 0, height: 0 }
      : null;
    let statusText = "Upload an image file or open the camera on demand (nothing leaves your device unless you upload to a hosted site).";
    let statusOk = true;
    let lastCamDiag = null;

    titleEl.textContent = title;

    function renderPhotoDialog() {
      const wrap = doc.createElement("div");
      wrap.className = "media-capture-stack";

      const privacyNote = doc.createElement("p");
      privacyNote.className = "hint-text media-privacy-note";
      privacyNote.textContent =
        "Camera permission is requested only when you click Open Camera. EXIF metadata is stripped automatically before saving.";

      const optionRow = doc.createElement("div");
      optionRow.className = "media-action-row";
      const cropLabel = doc.createElement("label");
      cropLabel.className = "media-checkbox-label";
      const cropCb = doc.createElement("input");
      cropCb.type = "checkbox";
      cropCb.id = "media-photo-square-cb";
      cropCb.checked = squareCrop;
      cropCb.addEventListener("change", () => {
        squareCrop = Boolean(cropCb.checked);
      });
      cropLabel.append(cropCb, doc.createTextNode(" Square 1:1 headshot crop (strips EXIF)"));
      optionRow.append(cropLabel);

      // File Upload Section
      const uploadRow = doc.createElement("div");
      uploadRow.className = "field-group";
      const fileLbl = doc.createElement("label");
      fileLbl.htmlFor = "media-photo-file-input";
      fileLbl.textContent = "Upload Picture (PNG, JPEG, or WebP)";
      const fileInput = doc.createElement("input");
      fileInput.type = "file";
      fileInput.id = "media-photo-file-input";
      fileInput.accept = "image/png,image/jpeg,image/webp";
      fileInput.autofocus = true;
      fileInput.addEventListener("change", async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        try {
          stopActiveStreams();
          cameraActive = false;
            previewResult = await processImageBlobToDataUrl(file, {
            maxDim: squareCrop ? 720 : 1280,
            squareCrop,
            doc,
          });
          captureSource = "user-upload";
          statusOk = true;
          statusText = `Prepared ${previewResult.width}x${previewResult.height} ${previewResult.mimeType} (${((previewResult.blob?.size || previewResult.dataUrl.length) / 1024).toFixed(1)} KB).`;
        } catch (err) {
          statusOk = false;
          statusText = err?.message || "Could not process selected image.";
        }
        renderPhotoDialog();
        announce(statusText);
      });
      uploadRow.append(fileLbl, fileInput);

      // Camera Section
      const camControls = doc.createElement("div");
      camControls.className = "media-action-row";

      const openCamBtn = doc.createElement("button");
      openCamBtn.type = "button";
      openCamBtn.id = "media-camera-open-btn";
      openCamBtn.className = "action-btn";
      openCamBtn.textContent = cameraActive ? "Close Camera" : "Open Camera";
      openCamBtn.addEventListener("click", async () => {
        if (cameraActive) {
          stopActiveStreams();
          cameraActive = false;
          statusOk = true;
          statusText = "Camera closed.";
          renderPhotoDialog();
          return;
        }
        const mediaDevices = globalThis.navigator?.mediaDevices;
        if (!mediaDevices || typeof mediaDevices.getUserMedia !== "function") {
          lastCamDiag = diagnoseMediaPermissionError(
            "camera",
            {
              name: "NotSupportedError",
              message: "Camera capture is not available in this browser context (HTTPS or localhost required).",
            },
            {
              doc,
              userAgent: globalThis.navigator?.userAgent || "",
              isSecureContext: globalThis.isSecureContext !== false,
            },
          );
          statusOk = false;
          statusText = lastCamDiag.message;
          renderPhotoDialog();
          announce(statusText);
          return;
        }
        try {
          lastCamDiag = null;
          const stream = await mediaDevices.getUserMedia({
            video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
          });
          activeStream = stream;
          cameraActive = true;
          statusOk = true;
          statusText = "Camera active. Frame your shot and press Capture Photo.";
          renderPhotoDialog();
        } catch (err) {
          let permissionState = "unknown";
          try {
            const p = await globalThis.navigator?.permissions?.query?.({ name: "camera" });
            if (p && typeof p.state === "string") {
              permissionState = p.state;
            }
          } catch {
            // Safari and some browsers do not support permissions.query for camera
          }
          stopActiveStreams();
          cameraActive = false;
          statusOk = false;
          lastCamDiag = diagnoseMediaPermissionError("camera", err, {
            doc,
            userAgent: globalThis.navigator?.userAgent || "",
            permissionState,
            isSecureContext: globalThis.isSecureContext !== false,
          });
          statusText = lastCamDiag.message;
          renderPhotoDialog();
          announce(statusText);
        }
      });
      camControls.append(openCamBtn);

      if (lastCamDiag?.showReload) {
        const reloadCamBtn = doc.createElement("button");
        reloadCamBtn.type = "button";
        reloadCamBtn.id = "media-camera-reload-btn";
        reloadCamBtn.className = "action-btn";
        reloadCamBtn.textContent = "Reload Page";
        reloadCamBtn.addEventListener("click", () => {
          void reloadWithServiceWorkerUpdate();
        });
        camControls.append(reloadCamBtn);
      }

      let videoEl = null;
      if (cameraActive && activeStream) {
        const switchBtn = doc.createElement("button");
        switchBtn.type = "button";
        switchBtn.id = "media-camera-switch-btn";
        switchBtn.className = "action-btn";
        switchBtn.textContent = facingMode === "user" ? "Use Rear Camera" : "Use Front Camera";
        switchBtn.addEventListener("click", async () => {
          facingMode = facingMode === "user" ? "environment" : "user";
          stopActiveStreams();
          cameraActive = false;
          openCamBtn.click();
        });

        const snapBtn = doc.createElement("button");
        snapBtn.type = "button";
        snapBtn.id = "media-camera-capture-btn";
        snapBtn.className = "action-btn primary-btn";
        snapBtn.textContent = "Capture Photo";
        snapBtn.addEventListener("click", async () => {
          if (!videoEl || !videoEl.videoWidth) {
            statusOk = false;
            statusText = "Camera frame is not ready yet.";
            renderPhotoDialog();
            return;
          }
          try {
            previewResult = await processImageBlobToDataUrl(videoEl, {
              maxDim: squareCrop ? 720 : 1280,
              squareCrop,
              doc,
            });
            captureSource = "webcam";
            stopActiveStreams();
            cameraActive = false;
            statusOk = true;
            statusText = `Captured ${previewResult.width}x${previewResult.height} photo and stopped camera.`;
          } catch (err) {
            statusOk = false;
            statusText = err?.message || "Capture failed.";
          }
          renderPhotoDialog();
          announce(statusText);
        });
        camControls.append(switchBtn, snapBtn);

        videoEl = doc.createElement("video");
        videoEl.id = "media-camera-video";
        videoEl.className = "camera-preview-video";
        videoEl.autoplay = true;
        videoEl.playsInline = true;
        videoEl.muted = true;
        videoEl.srcObject = activeStream;
      }

      const stageBox = doc.createElement("div");
      stageBox.className = "media-preview-stage";
      if (videoEl) {
        stageBox.append(videoEl);
      } else if (previewResult?.dataUrl) {
        const img = doc.createElement("img");
        img.id = "media-photo-preview-img";
        img.className = squareCrop ? "media-thumb-preview media-thumb-square" : "media-thumb-preview";
        img.src = previewResult.dataUrl;
        img.alt = "Selected photo preview";
        stageBox.append(img);
      }

      const confirmRow = doc.createElement("div");
      confirmRow.className = "media-action-row";
      if (previewResult?.dataUrl && !cameraActive) {
        const useBtn = doc.createElement("button");
        useBtn.type = "button";
        useBtn.id = "media-photo-use-btn";
        useBtn.className = "action-btn primary-btn";
        useBtn.textContent = "Use This Photo";
        useBtn.addEventListener("click", async () => {
          let chosenUrl = previewResult.dataUrl;
          const runtimeCtx = resolveCtx();
          if (previewResult.blob && runtimeCtx.siteSlug && runtimeCtx.signedIn) {
            const up = await uploadMediaToEdge({
              apiBase: runtimeCtx.apiBase || "./",
              siteSlug: runtimeCtx.siteSlug,
              kind: "asset",
              blob: previewResult.blob,
              mimeType: previewResult.mimeType,
              extraFields: {
                assetKind,
                source: captureSource,
                targetLabel: title,
              },
            });
            if (up.ok && up.media?.url) {
              chosenUrl = up.media.url;
            }
          }
          if (previewResult.blob) {
            const mediaId = `photo:${Date.now()}`;
            const payload = await toArrayBufferAndBytes(previewResult.blob);
            await saveUserMedia({
              id: mediaId,
              kind: "photo",
              mimeType: previewResult.mimeType || "image/webp",
              bytes: payload.buffer,
              byteSize: payload.byteSize,
              dataUrl: previewResult.dataUrl,
              remoteUrl: chosenUrl !== previewResult.dataUrl ? chosenUrl : "",
            }).catch(() => {});
          }
          if (typeof onSelected === "function") {
            onSelected(chosenUrl, previewResult);
          }
          closeDialog("selected");
          announce("Photo applied.");
        });
        confirmRow.append(useBtn);
      }

      const statusP = doc.createElement("p");
      statusP.id = "media-photo-status";
      statusP.className = statusOk ? "wizard-status-ok" : "dialog-error";
      statusP.setAttribute("role", "status");
      statusP.textContent = statusText;

      wrap.append(privacyNote, optionRow, uploadRow, camControls, stageBox, confirmRow, statusP);
      bodyEl.replaceChildren(wrap);
    }

    renderPhotoDialog();
    openDialog();
  }

  return {
    openVoiceoverRecorder,
    openPhotoCapture,
    stopActiveStreams,
    close: () => closeDialog("close"),
  };
}
