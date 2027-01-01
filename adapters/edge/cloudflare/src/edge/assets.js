/**
 * R2 SITE_ASSETS Magic-Byte Validation, Persistence, and Public Asset Serving.
 */

import { assertSameOrigin, ensureTrackBSchema, ensureTrackCSchema, getSessionUser } from "./auth.js";
import {
  ensureNormalizedSchema,
  findOwnedSiteOrError,
  resolveSiteOrCanonicalTarget,
  VALID_VISIBILITIES,
} from "./sites.js";
import {
  checkEdgeRateLimit,
  FORBIDDEN_PROP_KEYS,
  jsonResponse,
  readBoundedText,
  readJsonBody,
  safeDecodeURIComponent,
  validateHandle,
  validateSlug,
} from "./security.js";

export const MAX_ASSET_BYTES = 2 * 1024 * 1024;
export const MAX_VOICEOVER_BYTES = 5 * 1024 * 1024;
export const MAX_VOICEOVER_PACK_BYTES = 16 * 1024 * 1024;
export const MAX_STATIC_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_STATIC_TOTAL_BYTES = 25 * 1024 * 1024;
export const MAX_STATIC_FILE_COUNT = 500;
export const DEFAULT_MAX_GLOBAL_ASSET_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB hard cutoff (< 10 GB R2 free tier)
export const DEFAULT_MAX_USER_ASSET_BYTES = 25 * 1024 * 1024; // 25 MB per user
export const DEFAULT_MAX_SITE_ASSET_BYTES = 15 * 1024 * 1024; // 15 MB per site
export const DEFAULT_MAX_USER_ASSET_COUNT = 50; // 50 assets per user
export const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/webp", "image/jpeg"]);
export const ALLOWED_AUDIO_MIMES = new Set([
  "audio/ogg",
  "audio/webm",
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
]);

function positiveQuota(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}
const ASSET_ID_RE = /^[a-z0-9][a-z0-9_-]{1,127}$/i;
const EMBEDDED_ACTIVE_MARKUP_RE =
  /<(?:svg|html|script|iframe|foreignobject)\b|<!doctype\b|javascript\s*:|\bon(?:load|error)\s*=/i;

function isAsciiAlpha(b) {
  return (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a);
}

function isPrintableAscii(b) {
  return b >= 0x20 && b <= 0x7e;
}

function validatePngStructure(bytes) {
  // Minimum valid PNG: 8B signature + 25B IHDR + 12B IEND = 45 bytes
  if (bytes.byteLength < 45) return false;
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return false;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let chunkIndex = 0;
  let hasIdat = false;

  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false);
    if (length > 0x7fffffff || offset + 12 + length > bytes.byteLength) {
      return false;
    }
    const t0 = bytes[offset + 4];
    const t1 = bytes[offset + 5];
    const t2 = bytes[offset + 6];
    const t3 = bytes[offset + 7];
    if (!isAsciiAlpha(t0) || !isAsciiAlpha(t1) || !isAsciiAlpha(t2) || !isAsciiAlpha(t3)) {
      return false;
    }
    const type = String.fromCharCode(t0, t1, t2, t3);

    if (chunkIndex === 0) {
      if (type !== "IHDR" || length !== 13) return false;
      const width = view.getUint32(offset + 8, false);
      const height = view.getUint32(offset + 12, false);
      if (width === 0 || height === 0) return false;
    } else if (type === "IDAT") {
      if (length > 0) {
        hasIdat = true;
      }
    }

    if (type === "IEND") {
      return chunkIndex >= 2 && hasIdat === true && length === 0 && offset + 12 === bytes.byteLength;
    }

    offset += 12 + length;
    chunkIndex += 1;
  }

  return false;
}

function validateWebpStructure(bytes) {
  // Minimum RIFF/WEBP: 12B RIFF+WEBP + 8B subchunk header + >= 5B payload
  if (bytes.byteLength < 25) return false;
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return false;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffSize = view.getUint32(4, true);
  if (riffSize < 12 || riffSize % 2 !== 0 || 8 + riffSize !== bytes.byteLength) {
    return false;
  }

  let offset = 12;
  let chunkIndex = 0;
  let hasBitstream = false;

  while (offset + 8 <= bytes.byteLength) {
    const f0 = bytes[offset];
    const f1 = bytes[offset + 1];
    const f2 = bytes[offset + 2];
    const f3 = bytes[offset + 3];
    if (!isPrintableAscii(f0) || !isPrintableAscii(f1) || !isPrintableAscii(f2) || !isPrintableAscii(f3)) {
      return false;
    }
    const fourcc = String.fromCharCode(f0, f1, f2, f3);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkSize === 0 || offset + 8 + chunkSize > bytes.byteLength) {
      return false;
    }

    if (chunkIndex === 0 && fourcc !== "VP8 " && fourcc !== "VP8L" && fourcc !== "VP8X") {
      return false;
    }
    if (fourcc === "VP8 ") {
      if (chunkSize < 10) return false;
      // Still WebP VP8 bitstream starts with a keyframe carrying sync bytes 9D 01 2A
      if (
        (bytes[offset + 8] & 0x01) !== 0 ||
        bytes[offset + 11] !== 0x9d ||
        bytes[offset + 12] !== 0x01 ||
        bytes[offset + 13] !== 0x2a
      ) {
        return false;
      }
      hasBitstream = true;
    } else if (fourcc === "VP8L") {
      if (chunkSize < 5 || bytes[offset + 8] !== 0x2f) return false;
      hasBitstream = true;
    } else if (fourcc === "VP8X") {
      if (chunkSize !== 10) return false;
      hasBitstream = true;
    }

    const padded = chunkSize + (chunkSize & 1);
    if (offset + 8 + padded > bytes.byteLength) {
      return false;
    }
    offset += 8 + padded;
    chunkIndex += 1;
  }

  return offset === bytes.byteLength && hasBitstream;
}

function validateJpegStructure(bytes) {
  if (bytes.byteLength < 12) return false;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  if (bytes[bytes.byteLength - 2] !== 0xff || bytes[bytes.byteLength - 1] !== 0xd9) {
    return false;
  }

  let offset = 2;
  let segmentCount = 0;

  while (offset + 2 <= bytes.byteLength) {
    while (offset + 1 < bytes.byteLength && bytes[offset] === 0xff && bytes[offset + 1] === 0xff) {
      offset += 1;
    }
    if (offset + 2 > bytes.byteLength || bytes[offset] !== 0xff) {
      return false;
    }
    const marker = bytes[offset + 1];
    if (marker === 0x00 || marker === 0xff || (marker !== 0x01 && marker < 0xc0)) {
      return false;
    }
    if (marker === 0xd9) {
      return segmentCount >= 1 && offset + 2 === bytes.byteLength;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2;
      continue;
    }

    if (offset + 4 > bytes.byteLength - 2) {
      return false;
    }
    const segLen = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (segLen < 2 || offset + 2 + segLen > bytes.byteLength - 2) {
      return false;
    }
    segmentCount += 1;
    offset += 2 + segLen;

    if (marker === 0xda) {
      while (offset < bytes.byteLength - 1) {
        if (bytes[offset] === 0xff) {
          const nextByte = bytes[offset + 1];
          if (nextByte === 0x00 || (nextByte >= 0xd0 && nextByte <= 0xd7)) {
            offset += 2;
            continue;
          }
          if (nextByte === 0xff) {
            offset += 1;
            continue;
          }
          break;
        }
        offset += 1;
      }
    }
  }

  return false;
}

function hasEmbeddedActiveMarkup(bytes) {
  const latin1 = new TextDecoder("latin1").decode(bytes);
  return EMBEDDED_ACTIVE_MARKUP_RE.test(latin1);
}

export function detectImageFormat(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  let detected = null;
  if (validatePngStructure(bytes)) {
    detected = { mimeType: "image/png", ext: "png" };
  } else if (validateWebpStructure(bytes)) {
    detected = { mimeType: "image/webp", ext: "webp" };
  } else if (validateJpegStructure(bytes)) {
    detected = { mimeType: "image/jpeg", ext: "jpg" };
  }
  if (!detected || hasEmbeddedActiveMarkup(bytes)) {
    return null;
  }
  return detected;
}

export function detectAudioFormat(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12) return null;
  let detected = null;
  // Ogg container ("OggS")
  if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
    detected = { mimeType: "audio/ogg", ext: "ogg" };
  } else if (
    // WebM / EBML ("1A 45 DF A3")
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    detected = { mimeType: "audio/webm", ext: "webm" };
  } else if (
    // RIFF WAVE ("RIFF" + "WAVE")
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    detected = { mimeType: "audio/wav", ext: "wav" };
  } else if (
    // ISO BMFF MP4/M4A ("ftyp" at offset 4)
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    detected = { mimeType: "audio/mp4", ext: "m4a" };
  } else if (
    // MP3 ("ID3" tag or MPEG frame sync 11 bits)
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
  ) {
    detected = { mimeType: "audio/mpeg", ext: "mp3" };
  }
  if (!detected || hasEmbeddedActiveMarkup(bytes)) {
    return null;
  }
  return detected;
}

async function computeSha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function deleteR2KeysIfUnreferenced(env, objectKeys = []) {
  const uniqueKeys = Array.from(new Set((Array.isArray(objectKeys) ? objectKeys : []).filter(Boolean)));
  if (uniqueKeys.length === 0) return 0;
  let deletedCount = 0;
  for (const key of uniqueKeys) {
    let refCount = 0;
    try {
      const row = await env.DB.prepare(
        `SELECT
           (SELECT COUNT(*) FROM site_media WHERE object_key = ?) +
           (SELECT COUNT(*) FROM site_assets WHERE r2_key = ?) +
           (SELECT COUNT(*) FROM site_voiceovers WHERE r2_key = ?) AS cnt`,
      )
        .bind(key, key, key)
        .first();
      refCount = Number(row?.cnt || 0);
    } catch {
      const aRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM site_assets WHERE r2_key = ?").bind(key).first().catch(() => ({ cnt: 0 }));
      const vRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM site_voiceovers WHERE r2_key = ?").bind(key).first().catch(() => ({ cnt: 0 }));
      refCount = Number(aRow?.cnt || 0) + Number(vRow?.cnt || 0);
    }
    if (refCount === 0) {
      if (env?.SITE_ASSETS && typeof env.SITE_ASSETS.delete === "function") {
        await env.SITE_ASSETS.delete(key).catch(() => {});
      }
      deletedCount += 1;
    }
  }
  return deletedCount;
}

async function recordSiteMediaRow(env, { ownerUserId, siteSlug, objectKey, contentType, sizeBytes, sha256 }) {
  try {
    await ensureTrackBSchema(env.DB);
    const siteRow = await env.DB.prepare("SELECT id FROM sites WHERE owner_user_id = ? AND slug = ?")
      .bind(ownerUserId, siteSlug)
      .first();
    if (!siteRow?.id) return;
    await env.DB.prepare(
      "INSERT INTO site_media (id, site_id, object_key, content_type, size_bytes, sha256) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(crypto.randomUUID(), siteRow.id, objectKey, contentType, Number(sizeBytes || 0), sha256)
      .run();
  } catch {
    // Non-fatal if site_media insert is skipped
  }
}

async function checkR2StorageQuota(env, userId, siteSlug, incomingBytes) {
  const maxGlobalBytes = positiveQuota(env?.MAX_R2_GLOBAL_BYTES, DEFAULT_MAX_GLOBAL_ASSET_BYTES);
  const maxUserBytes = positiveQuota(env?.MAX_R2_USER_BYTES, DEFAULT_MAX_USER_ASSET_BYTES);
  const maxSiteBytes = positiveQuota(env?.MAX_R2_SITE_BYTES, DEFAULT_MAX_SITE_ASSET_BYTES);
  const maxUserAssets = positiveQuota(env?.MAX_R2_USER_ASSETS, DEFAULT_MAX_USER_ASSET_COUNT);

  const assetUsage = await env.DB.prepare(
    `SELECT
       COALESCE(SUM(byte_size), 0) AS global_bytes,
       COALESCE(SUM(CASE WHEN owner_user_id = ? THEN byte_size ELSE 0 END), 0) AS user_bytes,
       COALESCE(SUM(CASE WHEN owner_user_id = ? AND site_slug = ? THEN byte_size ELSE 0 END), 0) AS site_bytes,
       COALESCE(SUM(CASE WHEN owner_user_id = ? THEN 1 ELSE 0 END), 0) AS user_count
     FROM site_assets`,
  )
    .bind(userId, userId, siteSlug, userId)
    .first();

  const voiceUsage = await env.DB.prepare(
    `SELECT
       COALESCE(SUM(byte_size), 0) AS global_bytes,
       COALESCE(SUM(CASE WHEN owner_user_id = ? THEN byte_size ELSE 0 END), 0) AS user_bytes,
       COALESCE(SUM(CASE WHEN owner_user_id = ? AND site_slug = ? THEN byte_size ELSE 0 END), 0) AS site_bytes,
       COALESCE(SUM(CASE WHEN owner_user_id = ? THEN 1 ELSE 0 END), 0) AS user_count
     FROM site_voiceovers`,
  )
    .bind(userId, userId, siteSlug, userId)
    .first()
    .catch(() => null);

  const globalBytes = Number(assetUsage?.global_bytes || 0) + Number(voiceUsage?.global_bytes || 0);
  const userBytes = Number(assetUsage?.user_bytes || 0) + Number(voiceUsage?.user_bytes || 0);
  const siteBytes = Number(assetUsage?.site_bytes || 0) + Number(voiceUsage?.site_bytes || 0);
  const userCount = Number(assetUsage?.user_count || 0) + Number(voiceUsage?.user_count || 0);

  return (
    globalBytes + incomingBytes <= maxGlobalBytes &&
    userBytes + incomingBytes <= maxUserBytes &&
    siteBytes + incomingBytes <= maxSiteBytes &&
    userCount + 1 <= maxUserAssets
  );
}

async function resolveOwnedMediaSite(request, env, rawSlug, limitKeyPrefix) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return { errorResponse: jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401) };
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) {
    return { errorResponse: originErr };
  }
  const decSlug = safeDecodeURIComponent(rawSlug);
  const slug = decSlug === null ? null : validateSlug(decSlug);
  if (!slug) {
    return { errorResponse: jsonResponse({ ok: false, status: 400, error: "Invalid site slug." }, 400) };
  }
  const rate = await checkEdgeRateLimit(env, "RL_SITE", `${limitKeyPrefix}:${user.id}`, 40, 60_000);
  if (!rate.ok) {
    return {
      errorResponse: jsonResponse(
        { ok: false, status: 429, error: "Media upload rate limit exceeded." },
        429,
        { "Retry-After": String(rate.retryAfterSeconds || 60) },
      ),
    };
  }

  await ensureTrackCSchema(env.DB);
  const siteRow = await env.DB.prepare(
    "SELECT id, owner_user_id, slug, published FROM sites WHERE owner_user_id = ? AND slug = ?",
  )
    .bind(user.id, slug)
    .first();
  if (!siteRow) {
    return { errorResponse: jsonResponse({ ok: false, status: 404, error: "Owned site not found." }, 404) };
  }
  return { user, slug, siteRow };
}

async function parseUploadedMediaPayload(request, maxBytes) {
  const clHeader = request.headers?.get?.("content-length");
  if (clHeader !== null && clHeader !== undefined && clHeader !== "") {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > maxBytes + 64 * 1024) {
      return { errorResponse: jsonResponse({ ok: false, status: 413, error: "Upload payload exceeds size limit." }, 413) };
    }
  }

  const ct = String(request.headers?.get?.("content-type") || "").toLowerCase();
  if (ct.includes("multipart/form-data")) {
    let form;
    try {
      form = await request.formData();
    } catch {
      return { errorResponse: jsonResponse({ ok: false, status: 400, error: "Invalid multipart form body." }, 400) };
    }
    const file = form.get("file");
    if (!file || typeof file.arrayBuffer !== "function") {
      return { errorResponse: jsonResponse({ ok: false, status: 400, error: "Missing 'file' field in upload." }, 400) };
    }
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (bytes.byteLength > maxBytes) {
      return { errorResponse: jsonResponse({ ok: false, status: 413, error: "Uploaded file exceeds size cap." }, 413) };
    }
    const meta = {};
    for (const key of ["assetKind", "roomId", "source", "clipHash", "textHash", "targetLabel"]) {
      const val = form.get(key);
      if (typeof val === "string") meta[key] = val.trim();
    }
    return { bytes, meta };
  }

  const buf = await request.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.byteLength > maxBytes) {
    return { errorResponse: jsonResponse({ ok: false, status: 413, error: "Uploaded payload exceeds size cap." }, 413) };
  }
  return {
    bytes,
    meta: {
      assetKind: String(request.headers?.get?.("x-asset-kind") || "").trim(),
      roomId: String(request.headers?.get?.("x-room-id") || "").trim(),
      source: String(request.headers?.get?.("x-media-source") || "").trim(),
      clipHash: String(request.headers?.get?.("x-clip-hash") || "").trim(),
      textHash: String(request.headers?.get?.("x-text-hash") || "").trim(),
      targetLabel: String(request.headers?.get?.("x-target-label") || "").trim(),
    },
  };
}

export async function storeVerifiedSiteAsset(
  env,
  {
    user,
    siteSlug,
    roomId = "",
    assetKind = "plate",
    bytes,
    promptSummary = "",
    provider = "gemini",
    model = "",
  },
) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    return {
      ok: false,
      status: 422,
      code: "INVALID_IMAGE_BYTES",
      error: "Image payload is empty or invalid.",
    };
  }
  if (bytes.byteLength > MAX_ASSET_BYTES) {
    return {
      ok: false,
      status: 413,
      code: "ASSET_TOO_LARGE",
      error: "Image exceeds 2 MB size cap.",
    };
  }
  const fmt = detectImageFormat(bytes);
  if (!fmt) {
    return {
      ok: false,
      status: 422,
      code: "INVALID_IMAGE_BYTES",
      error: "Image payload failed PNG/WebP/JPEG magic-byte inspection.",
    };
  }
  if (!env?.SITE_ASSETS || typeof env.SITE_ASSETS.put !== "function") {
    return {
      ok: false,
      status: 503,
      code: "R2_UNCONFIGURED",
      error: "R2 SITE_ASSETS bucket is not configured.",
    };
  }

  await ensureTrackCSchema(env.DB);
  const sha256 = await computeSha256Hex(bytes);

  // Deduplicate identical uploads for the same user + site before touching R2
  const existingDup = await env.DB.prepare(
    "SELECT id, mime_type, byte_size, sha256, room_id, asset_kind, provider, model FROM site_assets WHERE owner_user_id = ? AND site_slug = ? AND sha256 = ? LIMIT 1",
  )
    .bind(user.id, siteSlug, sha256)
    .first();
  if (existingDup) {
    return {
      ok: true,
      deduplicated: true,
      asset: {
        id: existingDup.id,
        url: `/u/${encodeURIComponent(user.handle)}/${encodeURIComponent(siteSlug)}/assets/${existingDup.id}`,
        mimeType: existingDup.mime_type,
        byteSize: Number(existingDup.byte_size || bytes.byteLength),
        sha256: existingDup.sha256,
        roomId: String(existingDup.room_id || ""),
        assetKind: existingDup.asset_kind || assetKind,
        provider: existingDup.provider || provider,
        model: existingDup.model || model,
      },
    };
  }

  // Enforce global, per-user, and per-site R2 byte/count quotas before R2 PUT
  const withinQuota = await checkR2StorageQuota(env, user.id, siteSlug, bytes.byteLength);
  if (!withinQuota) {
    return {
      ok: false,
      status: 507,
      code: "STORAGE_QUOTA_EXCEEDED",
      error: "Asset storage quota exceeded.",
    };
  }

  const assetId = crypto.randomUUID();
  const r2Key = `sites/${user.id}/${siteSlug}/assets/${assetId}.${fmt.ext}`;

  await env.SITE_ASSETS.put(r2Key, bytes, {
    httpMetadata: {
      contentType: fmt.mimeType,
      cacheControl: "public, max-age=31536000, immutable",
    },
    customMetadata: {
      assetId,
      ownerUserId: user.id,
      siteSlug,
      sha256,
    },
  });

  try {
    await env.DB.prepare(
      `INSERT INTO site_assets (
        id, owner_user_id, site_slug, room_id, asset_kind, mime_type, byte_size, sha256, r2_key, prompt_summary, provider, model
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        assetId,
        user.id,
        siteSlug,
        String(roomId || ""),
        assetKind,
        fmt.mimeType,
        bytes.byteLength,
        sha256,
        r2Key,
        String(promptSummary || ""),
        String(provider || "gemini"),
        String(model || ""),
      )
      .run();
    await recordSiteMediaRow(env, {
      ownerUserId: user.id,
      siteSlug,
      objectKey: r2Key,
      contentType: fmt.mimeType,
      sizeBytes: bytes.byteLength,
      sha256,
    });
  } catch (err) {
    if (typeof env.SITE_ASSETS.delete === "function") {
      await env.SITE_ASSETS.delete(r2Key).catch(() => {});
    }
    throw err;
  }

  return {
    ok: true,
    asset: {
      id: assetId,
      url: `/u/${encodeURIComponent(user.handle)}/${encodeURIComponent(siteSlug)}/assets/${assetId}`,
      mimeType: fmt.mimeType,
      byteSize: bytes.byteLength,
      sha256,
      roomId: String(roomId || ""),
      assetKind,
      provider,
      model,
    },
  };
}

export async function storeVerifiedSiteVoiceover(
  env,
  {
    user,
    siteSlug,
    bytes,
    clipHash = "",
    textHash = "",
    targetLabel = "",
  },
) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    return {
      ok: false,
      status: 422,
      code: "INVALID_AUDIO_BYTES",
      error: "Audio payload is empty or invalid.",
    };
  }
  if (bytes.byteLength > MAX_VOICEOVER_BYTES) {
    return {
      ok: false,
      status: 413,
      code: "VOICEOVER_TOO_LARGE",
      error: "Voiceover exceeds 5 MB size cap.",
    };
  }
  const fmt = detectAudioFormat(bytes);
  if (!fmt) {
    return {
      ok: false,
      status: 422,
      code: "INVALID_AUDIO_BYTES",
      error: "Audio payload failed Ogg/WebM/MP3/MP4/WAV magic-byte inspection.",
    };
  }
  if (!env?.SITE_ASSETS || typeof env.SITE_ASSETS.put !== "function") {
    return {
      ok: false,
      status: 503,
      code: "R2_UNCONFIGURED",
      error: "R2 SITE_ASSETS bucket is not configured.",
    };
  }

  await ensureTrackCSchema(env.DB);
  const sha256 = await computeSha256Hex(bytes);
  const cleanClipHash = String(clipHash || "").trim().slice(0, 128);
  const cleanTextHash = String(textHash || "").trim().slice(0, 128);
  const cleanLabel = String(targetLabel || "").trim().slice(0, 160);

  const existingDup = await env.DB.prepare(
    "SELECT id, mime_type, byte_size, sha256, clip_hash, text_hash, target_label FROM site_voiceovers WHERE owner_user_id = ? AND site_slug = ? AND sha256 = ? LIMIT 1",
  )
    .bind(user.id, siteSlug, sha256)
    .first();
  if (existingDup) {
    return {
      ok: true,
      deduplicated: true,
      voiceover: {
        id: existingDup.id,
        url: `/u/${encodeURIComponent(user.handle)}/${encodeURIComponent(siteSlug)}/voiceovers/${existingDup.id}`,
        mimeType: existingDup.mime_type,
        byteSize: Number(existingDup.byte_size || bytes.byteLength),
        sha256: existingDup.sha256,
        clipHash: existingDup.clip_hash || cleanClipHash,
        textHash: existingDup.text_hash || cleanTextHash,
        targetLabel: existingDup.target_label || cleanLabel,
      },
    };
  }

  const withinQuota = await checkR2StorageQuota(env, user.id, siteSlug, bytes.byteLength);
  if (!withinQuota) {
    return {
      ok: false,
      status: 507,
      code: "STORAGE_QUOTA_EXCEEDED",
      error: "Voiceover storage quota exceeded.",
    };
  }

  const voiceoverId = crypto.randomUUID();
  const r2Key = `sites/${user.id}/${siteSlug}/voiceovers/${voiceoverId}.${fmt.ext}`;
  await env.SITE_ASSETS.put(r2Key, bytes, {
    httpMetadata: {
      contentType: fmt.mimeType,
      cacheControl: "public, max-age=31536000, immutable",
    },
    customMetadata: {
      voiceoverId,
      ownerUserId: user.id,
      siteSlug,
      sha256,
    },
  });

  try {
    await env.DB.prepare(
      `INSERT INTO site_voiceovers (
        id, owner_user_id, site_slug, clip_hash, text_hash, target_label, mime_type, byte_size, sha256, r2_key
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        voiceoverId,
        user.id,
        siteSlug,
        cleanClipHash,
        cleanTextHash,
        cleanLabel,
        fmt.mimeType,
        bytes.byteLength,
        sha256,
        r2Key,
      )
      .run();
    await recordSiteMediaRow(env, {
      ownerUserId: user.id,
      siteSlug,
      objectKey: r2Key,
      contentType: fmt.mimeType,
      sizeBytes: bytes.byteLength,
      sha256,
    });
  } catch (err) {
    if (typeof env.SITE_ASSETS.delete === "function") {
      await env.SITE_ASSETS.delete(r2Key).catch(() => {});
    }
    throw err;
  }

  return {
    ok: true,
    voiceover: {
      id: voiceoverId,
      url: `/u/${encodeURIComponent(user.handle)}/${encodeURIComponent(siteSlug)}/voiceovers/${voiceoverId}`,
      mimeType: fmt.mimeType,
      byteSize: bytes.byteLength,
      sha256,
      clipHash: cleanClipHash,
      textHash: cleanTextHash,
      targetLabel: cleanLabel,
    },
  };
}

export async function handleUploadSiteAsset(request, env, rawSlug) {
  const ctx = await resolveOwnedMediaSite(request, env, rawSlug, "upload_asset");
  if (ctx.errorResponse) return ctx.errorResponse;
  const parsed = await parseUploadedMediaPayload(request, MAX_ASSET_BYTES);
  if (parsed.errorResponse) return parsed.errorResponse;

  const rawKind = parsed.meta.assetKind;
  const assetKind = ["plate", "sprite", "attachment"].includes(rawKind) ? rawKind : "attachment";
  const provider = parsed.meta.source === "webcam" ? "webcam" : "user-upload";
  const stored = await storeVerifiedSiteAsset(env, {
    user: ctx.user,
    siteSlug: ctx.slug,
    roomId: parsed.meta.roomId || "",
    assetKind,
    bytes: parsed.bytes,
    promptSummary: parsed.meta.targetLabel || "",
    provider,
    model: "human",
  });
  if (!stored.ok) {
    return jsonResponse(
      { ok: false, status: stored.status || 422, code: stored.code, error: stored.error },
      stored.status || 422,
    );
  }
  return jsonResponse({ ok: true, status: 201, asset: stored.asset }, 201);
}

export async function handleUploadSiteVoiceover(request, env, rawSlug) {
  const ctx = await resolveOwnedMediaSite(request, env, rawSlug, "upload_voiceover");
  if (ctx.errorResponse) return ctx.errorResponse;
  const parsed = await parseUploadedMediaPayload(request, MAX_VOICEOVER_BYTES);
  if (parsed.errorResponse) return parsed.errorResponse;

  const stored = await storeVerifiedSiteVoiceover(env, {
    user: ctx.user,
    siteSlug: ctx.slug,
    bytes: parsed.bytes,
    clipHash: parsed.meta.clipHash || "",
    textHash: parsed.meta.textHash || "",
    targetLabel: parsed.meta.targetLabel || "",
  });
  if (!stored.ok) {
    return jsonResponse(
      { ok: false, status: stored.status || 422, code: stored.code, error: stored.error },
      stored.status || 422,
    );
  }
  return jsonResponse({ ok: true, status: 201, voiceover: stored.voiceover }, 201);
}

export async function handleListSiteVoiceovers(request, env, rawSlug) {
  const ctx = await resolveOwnedMediaSite(request, env, rawSlug, "list_voiceovers");
  if (ctx.errorResponse) return ctx.errorResponse;
  const rows = await env.DB.prepare(
    `SELECT id, clip_hash, text_hash, target_label, mime_type, byte_size, sha256, created_at
     FROM site_voiceovers
     WHERE owner_user_id = ? AND site_slug = ?
     ORDER BY created_at DESC LIMIT 100`,
  )
    .bind(ctx.user.id, ctx.slug)
    .all();
  const voiceovers = (rows?.results || []).map((row) => ({
    id: row.id,
    url: `/u/${encodeURIComponent(ctx.user.handle)}/${encodeURIComponent(ctx.slug)}/voiceovers/${row.id}`,
    clipHash: row.clip_hash || "",
    textHash: row.text_hash || "",
    targetLabel: row.target_label || "",
    mimeType: row.mime_type,
    byteSize: Number(row.byte_size || 0),
    sha256: row.sha256,
    createdAt: row.created_at,
  }));
  return jsonResponse({ ok: true, status: 200, voiceovers }, 200);
}

export async function handleDeleteSiteVoiceover(request, env, rawSlug, rawVoiceoverId) {
  const ctx = await resolveOwnedMediaSite(request, env, rawSlug, "delete_voiceover");
  if (ctx.errorResponse) return ctx.errorResponse;
  const decId = safeDecodeURIComponent(rawVoiceoverId);
  const voiceoverId = decId ? decId.trim() : "";
  if (!voiceoverId || !ASSET_ID_RE.test(voiceoverId)) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid voiceover ID." }, 400);
  }
  const row = await env.DB.prepare(
    "SELECT id, r2_key FROM site_voiceovers WHERE id = ? AND owner_user_id = ? AND site_slug = ?",
  )
    .bind(voiceoverId, ctx.user.id, ctx.slug)
    .first();
  if (!row) {
    return jsonResponse({ ok: false, status: 404, error: "Voiceover not found." }, 404);
  }
  await env.DB.prepare(
    "DELETE FROM site_voiceovers WHERE id = ? AND owner_user_id = ? AND site_slug = ?",
  )
    .bind(voiceoverId, ctx.user.id, ctx.slug)
    .run();
  await env.DB.prepare(
    "DELETE FROM site_media WHERE site_id = ? AND object_key = ?",
  )
    .bind(ctx.siteRow.id, row.r2_key)
    .run()
    .catch(() => {});
  await deleteR2KeysIfUnreferenced(env, [row.r2_key]);
  return jsonResponse({ ok: true, status: 200, deletedVoiceoverId: voiceoverId }, 200);
}

async function serveStoredR2Media(request, env, rawHandle, rawSlug, rawMediaId, ctx, { table, allowedMimes, notFoundMessage }) {
  const decHandle = safeDecodeURIComponent(rawHandle);
  const decSlug = safeDecodeURIComponent(rawSlug);
  const decMediaId = safeDecodeURIComponent(rawMediaId);
  if (decHandle === null || decSlug === null || decMediaId === null) {
    return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding." }, 400);
  }

  const handle = validateHandle(decHandle);
  const slug = validateSlug(decSlug);
  const mediaId = decMediaId.trim();
  if (!handle || !slug || !ASSET_ID_RE.test(mediaId)) {
    return jsonResponse({ ok: false, status: 404, error: notFoundMessage }, 404);
  }

  const edgeCache = typeof caches !== "undefined" && caches?.default ? caches.default : null;
  let cacheKey = null;
  if (edgeCache) {
    const cacheUrl = new URL(request.url);
    cacheUrl.search = "";
    cacheKey = new Request(cacheUrl.toString(), { method: "GET" });
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      const cachedEtag = cached.headers.get("etag");
      if (cachedEtag && request.headers.get("if-none-match") === cachedEtag) {
        return new Response(null, { status: 304, headers: cached.headers });
      }
      return cached;
    }
  }

  await ensureTrackCSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT a.id, a.owner_user_id, a.site_slug, a.mime_type, a.byte_size, a.sha256, a.r2_key, s.published
     FROM ${table} a
     JOIN users u ON u.id = a.owner_user_id
     JOIN sites s ON s.owner_user_id = a.owner_user_id AND s.slug = a.site_slug
     WHERE u.handle = ? AND a.site_slug = ? AND a.id = ?`,
  )
    .bind(handle, slug, mediaId)
    .first();

  if (!row) {
    return jsonResponse({ ok: false, status: 404, error: notFoundMessage }, 404);
  }

  if (!row.published) {
    const sessionUser = await getSessionUser(request, env);
    if (!sessionUser || sessionUser.id !== row.owner_user_id) {
      return jsonResponse({ ok: false, status: 404, error: notFoundMessage }, 404);
    }
  }

  if (!allowedMimes.has(row.mime_type)) {
    return jsonResponse({ ok: false, status: 404, error: notFoundMessage }, 404);
  }

  const etag = row.sha256 ? `"${row.sha256}"` : null;
  if (row.published && etag && request.headers.get("if-none-match") === etag) {
    const headers304 = new Headers();
    headers304.set("ETag", etag);
    headers304.set("Cache-Control", "public, max-age=31536000, immutable");
    return new Response(null, { status: 304, headers: headers304 });
  }

  const r2Obj = await env?.SITE_ASSETS?.get?.(row.r2_key);
  if (!r2Obj) {
    return jsonResponse({ ok: false, status: 404, error: notFoundMessage }, 404);
  }

  const headers = new Headers();
  headers.set("Content-Type", row.mime_type);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set(
    "Cache-Control",
    row.published ? "public, max-age=31536000, immutable" : "private, no-store",
  );
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  if (etag) {
    headers.set("ETag", etag);
  }

  const response = new Response(r2Obj.body, {
    status: 200,
    headers,
  });
  if (edgeCache && cacheKey && row.published) {
    const putPromise = edgeCache.put(cacheKey, response.clone());
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(putPromise);
    } else {
      await putPromise;
    }
  }
  return response;
}

export async function handleGetSiteAsset(request, env, rawHandle, rawSlug, rawAssetId, ctx = null) {
  return serveStoredR2Media(request, env, rawHandle, rawSlug, rawAssetId, ctx, {
    table: "site_assets",
    allowedMimes: ALLOWED_IMAGE_MIMES,
    notFoundMessage: "Asset not found.",
  });
}

export async function handleGetSiteVoiceover(request, env, rawHandle, rawSlug, rawVoiceoverId, ctx = null) {
  return serveStoredR2Media(request, env, rawHandle, rawSlug, rawVoiceoverId, ctx, {
    table: "site_voiceovers",
    allowedMimes: ALLOWED_AUDIO_MIMES,
    notFoundMessage: "Voiceover not found.",
  });
}

function decodeBase64Audio(rawInput) {
  if (typeof rawInput !== "string" || !rawInput.trim()) return null;
  let b64 = rawInput.trim();
  const commaIdx = b64.indexOf(",");
  if (b64.startsWith("data:") && commaIdx !== -1) {
    b64 = b64.slice(commaIdx + 1).trim();
  }
  b64 = b64.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function formatVoiceoverPackRow(row) {
  let manifest = { clips: [] };
  try {
    manifest = JSON.parse(row.manifest_json || "{}");
  } catch {
    manifest = { clips: [] };
  }
  return {
    id: row.id,
    siteId: row.site_id,
    authorUserId: row.author_user_id,
    authorHandle: row.author_handle || undefined,
    title: row.title,
    locale: row.locale || "en-GB",
    visibility: row.visibility || "public",
    manifest,
    totalBytes: Number(row.total_bytes || 0),
    quarantined: Boolean(row.quarantined_at),
    quarantinedAt: row.quarantined_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function handleListPublicVoiceoverPacks(_request, env, rawHandle, rawSlug) {
  const decHandle = safeDecodeURIComponent(rawHandle);
  const decSlug = safeDecodeURIComponent(rawSlug);
  if (decHandle === null || decSlug === null) {
    return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding." }, 400);
  }
  const handle = validateHandle(decHandle);
  const slug = validateSlug(decSlug);
  if (!handle || !slug) {
    return jsonResponse({ ok: false, status: 404, error: "Published site not found." }, 404);
  }
  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);

  const siteRow = await env.DB.prepare(
    "SELECT s.id, s.published, s.visibility, s.quarantined_at, s.quarantine_reason FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE u.handle = ? AND s.slug = ?",
  )
    .bind(handle, slug)
    .first();
  if (!siteRow) {
    return jsonResponse({ ok: false, status: 404, error: "Published site not found." }, 404);
  }
  if (siteRow.quarantined_at) {
    return jsonResponse(
      {
        ok: false,
        status: 451,
        error: "Quarantined",
        quarantined: true,
        quarantine_reason: siteRow.quarantine_reason || "Quarantined by moderation.",
      },
      451,
    );
  }
  if (!siteRow.published || siteRow.visibility === "private") {
    return jsonResponse({ ok: false, status: 404, error: "Published site not found." }, 404);
  }

  const rows = await env.DB.prepare(
    `SELECT p.*, u.handle AS author_handle
     FROM voiceover_packs p
     JOIN users u ON u.id = p.author_user_id
     WHERE p.site_id = ? AND p.quarantined_at IS NULL AND p.visibility != 'private'
     ORDER BY p.created_at DESC`,
  )
    .bind(siteRow.id)
    .all();

  return jsonResponse({
    ok: true,
    status: 200,
    packs: (rows?.results || []).map(formatVoiceoverPackRow),
  });
}

export async function handleListSiteVoiceoverPacks(request, env, rawSiteId) {
  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);
  const user = await getSessionUser(request, env);
  const resolved = await resolveSiteOrCanonicalTarget(env, rawSiteId, user);
  if (resolved.errorResponse) return resolved.errorResponse;
  if (resolved.kind !== "site") {
    return jsonResponse({ ok: true, status: 200, packs: [] });
  }
  const siteRow = resolved.site;
  const isOwnerOrAdmin =
    Boolean(user) &&
    (siteRow.owner_user_id === user.id || user.role === "admin" || user.role === "super_admin");
  if (!isOwnerOrAdmin) {
    if (siteRow.quarantined_at) {
      return jsonResponse(
        {
          ok: false,
          status: 451,
          error: "Quarantined",
          quarantined: true,
          quarantine_reason: siteRow.quarantine_reason || "Quarantined by moderation.",
        },
        451,
      );
    }
    if (!siteRow.published || siteRow.visibility === "private") {
      return jsonResponse({ ok: false, status: 403, error: "Forbidden." }, 403);
    }
  }

  const rows = await env.DB.prepare(
    isOwnerOrAdmin
      ? `SELECT p.*, u.handle AS author_handle
         FROM voiceover_packs p
         JOIN users u ON u.id = p.author_user_id
         WHERE p.site_id = ?
         ORDER BY p.created_at DESC`
      : `SELECT p.*, u.handle AS author_handle
         FROM voiceover_packs p
         JOIN users u ON u.id = p.author_user_id
         WHERE p.site_id = ? AND p.quarantined_at IS NULL AND p.visibility != 'private'
         ORDER BY p.created_at DESC`,
  )
    .bind(siteRow.id)
    .all();

  return jsonResponse({
    ok: true,
    status: 200,
    packs: (rows?.results || []).map(formatVoiceoverPackRow),
  });
}

export async function handleCreateVoiceoverPack(request, env, rawSiteId) {
  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const rate = await checkEdgeRateLimit(env, "RL_SITE", `vopack:${user.id}`, 30, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Voiceover pack upload rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }

  const resolved = await resolveSiteOrCanonicalTarget(env, rawSiteId, user);
  if (resolved.errorResponse) return resolved.errorResponse;
  if (resolved.kind !== "site") {
    return jsonResponse({ ok: false, status: 404, error: "Site not found." }, 404);
  }
  const siteRow = resolved.site;
  if (siteRow.quarantined_at) {
    return jsonResponse(
      {
        ok: false,
        status: 451,
        error: "Quarantined",
        quarantined: true,
        quarantine_reason: siteRow.quarantine_reason || "Quarantined by moderation.",
      },
      451,
    );
  }

  const isOwner = siteRow.owner_user_id === user.id;
  const isAdmin = user.role === "admin" || user.role === "super_admin";
  const trustTier = Number(user.trust_tier ?? 1);
  if (!isOwner && !isAdmin) {
    if (!siteRow.published || siteRow.visibility === "private" || trustTier < 2) {
      return jsonResponse(
        { ok: false, status: 403, error: "Forbidden: owner or Tier 2 contributor required." },
        403,
      );
    }
  }

  const body = await readJsonBody(request, { maxBytes: 24 * 1024 * 1024 });
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const title = typeof body.title === "string" ? body.title.trim().slice(0, 120) : "";
  if (!title) {
    return jsonResponse({ ok: false, status: 400, error: "Voiceover pack title is required." }, 400);
  }
  const locale = typeof body.locale === "string" && body.locale.trim() ? body.locale.trim().slice(0, 24) : "en-GB";
  let visibility = "public";
  if (body.visibility !== undefined) {
    const rawVis = typeof body.visibility === "string" ? body.visibility.trim().toLowerCase() : "";
    if (!VALID_VISIBILITIES.has(rawVis)) {
      return jsonResponse({ ok: false, status: 400, error: "visibility must be private, unlisted, or public." }, 400);
    }
    visibility = rawVis;
  }

  const rawClips = Array.isArray(body.clips)
    ? body.clips
    : Array.isArray(body.tracks)
      ? body.tracks
      : Array.isArray(body.items)
        ? body.items
        : Array.isArray(body.manifest?.clips)
          ? body.manifest.clips
          : Array.isArray(body.manifest?.tracks)
            ? body.manifest.tracks
            : null;
  if (!rawClips || rawClips.length === 0 || rawClips.length > 100) {
    return jsonResponse(
      { ok: false, status: 400, error: "Provide between 1 and 100 clips in the voiceover pack." },
      400,
    );
  }

  const packId = crypto.randomUUID();
  const preparedClips = [];
  let totalBytes = 0;

  // Phase 1: Validate all clips (magic bytes, sha256, per-clip & 16 MB pack limits) before any R2/D1 writes.
  for (let idx = 0; idx < rawClips.length; idx += 1) {
    const clip = rawClips[idx];
    if (!clip || typeof clip !== "object") {
      return jsonResponse({ ok: false, status: 400, error: `Invalid clip entry at index ${idx}.` }, 400);
    }
    const label = String(clip.targetLabel || clip.target_label || clip.label || clip.key || `clip-${idx + 1}`).trim().slice(0, 160);
    const clipHash = String(clip.clipHash || clip.clip_hash || "").trim().slice(0, 128);
    const textHash = String(clip.textHash || clip.text_hash || "").trim().slice(0, 128);
    const inlineB64 = clip.dataB64 ?? clip.audioBase64 ?? clip.audio_base64 ?? clip.base64 ?? clip.data;

    if (typeof inlineB64 === "string" && inlineB64.trim()) {
      const bytes = decodeBase64Audio(inlineB64);
      if (!bytes || bytes.byteLength === 0) {
        return jsonResponse({ ok: false, status: 422, code: "INVALID_AUDIO_BYTES", error: "Invalid base64 audio payload." }, 422);
      }
      if (bytes.byteLength > MAX_VOICEOVER_BYTES || totalBytes + bytes.byteLength > MAX_VOICEOVER_PACK_BYTES) {
        return jsonResponse(
          {
            ok: false,
            status: 413,
            code: "VOICEOVER_PACK_TOO_LARGE",
            error: bytes.byteLength > MAX_VOICEOVER_BYTES
              ? "Audio clip exceeds 5 MB per-clip limit."
              : "Voiceover pack exceeds 16 MB limit.",
          },
          413,
        );
      }
      const fmt = detectAudioFormat(bytes);
      if (!fmt) {
        return jsonResponse(
          { ok: false, status: 422, code: "INVALID_AUDIO_BYTES", error: "Audio clip failed Ogg/MP3/WAV/WebM/MP4 magic-byte check." },
          422,
        );
      }
      const sha256 = await computeSha256Hex(bytes);
      if (clip.sha256 && String(clip.sha256).trim().toLowerCase() !== sha256) {
        return jsonResponse({ ok: false, status: 422, code: "SHA256_MISMATCH", error: `Clip sha256 mismatch at index ${idx}.` }, 422);
      }
      const clipId = crypto.randomUUID();
      const objectKey = `sites/${siteRow.owner_user_id}/${siteRow.slug}/voiceovers/${clipId}.${fmt.ext}`;
      totalBytes += bytes.byteLength;
      preparedClips.push({
        kind: "inline",
        clipId,
        objectKey,
        bytes,
        fmt,
        sha256,
        label,
        clipHash,
        textHash,
        manifestEntry: {
          id: clipId,
          targetLabel: label,
          clipHash,
          textHash,
          mimeType: fmt.mimeType,
          byteSize: bytes.byteLength,
          sha256,
          objectKey,
          url: `/u/${encodeURIComponent(siteRow.owner_handle)}/${encodeURIComponent(siteRow.slug)}/voiceovers/${clipId}`,
        },
      });
    } else {
      const refVoId = String(clip.voiceoverId || clip.voiceover_id || clip.id || "").trim();
      const refMediaId = String(clip.mediaId || clip.media_id || "").trim();
      const refObjectKey = String(clip.objectKey || clip.object_key || clip.r2Key || clip.r2_key || "").trim();

      let mediaMatch = null;
      if (refVoId) {
        const voRow = await env.DB.prepare(
          "SELECT id, mime_type, byte_size, sha256, r2_key, clip_hash, text_hash, target_label FROM site_voiceovers WHERE id = ? AND owner_user_id = ? AND site_slug = ?",
        )
          .bind(refVoId, siteRow.owner_user_id, siteRow.slug)
          .first();
        if (voRow) {
          mediaMatch = {
            id: voRow.id,
            mimeType: voRow.mime_type,
            byteSize: Number(voRow.byte_size || 0),
            sha256: voRow.sha256,
            objectKey: voRow.r2_key,
            clipHash: voRow.clip_hash || clipHash,
            textHash: voRow.text_hash || textHash,
            targetLabel: voRow.target_label || label,
            url: `/u/${encodeURIComponent(siteRow.owner_handle)}/${encodeURIComponent(siteRow.slug)}/voiceovers/${voRow.id}`,
          };
        }
      }
      if (!mediaMatch && (refMediaId || refObjectKey)) {
        const smRow = refMediaId
          ? await env.DB.prepare("SELECT id, object_key, content_type, size_bytes, sha256 FROM site_media WHERE id = ? AND site_id = ?")
              .bind(refMediaId, siteRow.id)
              .first()
          : await env.DB.prepare("SELECT id, object_key, content_type, size_bytes, sha256 FROM site_media WHERE object_key = ? AND site_id = ?")
              .bind(refObjectKey, siteRow.id)
              .first();
        if (smRow) {
          if (!ALLOWED_AUDIO_MIMES.has(smRow.content_type)) {
            return jsonResponse({ ok: false, status: 422, code: "INVALID_AUDIO_BYTES", error: "Referenced media is not an allowed audio MIME type." }, 422);
          }
          mediaMatch = {
            id: smRow.id,
            mimeType: smRow.content_type,
            byteSize: Number(smRow.size_bytes || 0),
            sha256: smRow.sha256,
            objectKey: smRow.object_key,
            clipHash,
            textHash,
            targetLabel: label,
          };
        }
      }
      if (!mediaMatch) {
        return jsonResponse({ ok: false, status: 422, code: "MISSING_AUDIO_CLIP", error: `Referenced audio clip at index ${idx} not found on site.` }, 422);
      }
      if (clip.sha256 && String(clip.sha256).trim().toLowerCase() !== mediaMatch.sha256) {
        return jsonResponse({ ok: false, status: 422, code: "SHA256_MISMATCH", error: `Clip sha256 mismatch at index ${idx}.` }, 422);
      }
      if (totalBytes + mediaMatch.byteSize > MAX_VOICEOVER_PACK_BYTES) {
        return jsonResponse(
          { ok: false, status: 413, code: "VOICEOVER_PACK_TOO_LARGE", error: "Voiceover pack exceeds 16 MB limit." },
          413,
        );
      }
      totalBytes += mediaMatch.byteSize;
      preparedClips.push({ kind: "ref", manifestEntry: mediaMatch });
    }
  }

  // Phase 2: Atomic persistence (R2 uploads + transactional D1 batch with rollback on error).
  const uploadedKeys = [];
  const resolvedClips = preparedClips.map((c) => c.manifestEntry);
  const manifestJson = JSON.stringify({ clips: resolvedClips });

  try {
    if (env?.SITE_ASSETS && typeof env.SITE_ASSETS.put === "function") {
      for (const item of preparedClips) {
        if (item.kind !== "inline") continue;
        await env.SITE_ASSETS.put(item.objectKey, item.bytes, {
          httpMetadata: { contentType: item.fmt.mimeType, cacheControl: "public, max-age=31536000, immutable" },
          customMetadata: {
            voiceoverId: item.clipId,
            packId,
            ownerUserId: siteRow.owner_user_id,
            siteSlug: siteRow.slug,
            sha256: item.sha256,
          },
        });
        uploadedKeys.push(item.objectKey);
      }
    }

    const dbStmts = [];
    for (const item of preparedClips) {
      if (item.kind !== "inline") continue;
      dbStmts.push(
        env.DB.prepare(
          `INSERT INTO site_voiceovers (
            id, owner_user_id, site_slug, clip_hash, text_hash, target_label, mime_type, byte_size, sha256, r2_key
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          item.clipId,
          siteRow.owner_user_id,
          siteRow.slug,
          item.clipHash,
          item.textHash,
          item.label,
          item.fmt.mimeType,
          item.bytes.byteLength,
          item.sha256,
          item.objectKey,
        ),
      );
      dbStmts.push(
        env.DB.prepare(
          "INSERT INTO site_media (id, site_id, object_key, content_type, size_bytes, sha256) VALUES (?, ?, ?, ?, ?, ?)",
        ).bind(
          crypto.randomUUID(),
          siteRow.id,
          item.objectKey,
          item.fmt.mimeType,
          item.bytes.byteLength,
          item.sha256,
        ),
      );
    }
    dbStmts.push(
      env.DB.prepare(
        `INSERT INTO voiceover_packs (
          id, site_id, author_user_id, title, locale, visibility, manifest_json, total_bytes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(packId, siteRow.id, user.id, title, locale, visibility, manifestJson, totalBytes),
    );

    if (typeof env.DB.batch === "function") {
      await env.DB.batch(dbStmts);
    } else {
      for (const stmt of dbStmts) {
        await stmt.run();
      }
    }
  } catch (err) {
    if (uploadedKeys.length > 0 && env?.SITE_ASSETS && typeof env.SITE_ASSETS.delete === "function") {
      for (const k of uploadedKeys) {
        await env.SITE_ASSETS.delete(k).catch(() => {});
      }
    }
    throw err;
  }

  const createdRow = await env.DB.prepare(
    `SELECT p.*, u.handle AS author_handle
     FROM voiceover_packs p
     JOIN users u ON u.id = p.author_user_id
     WHERE p.id = ?`,
  )
    .bind(packId)
    .first();

  return jsonResponse(
    {
      ok: true,
      status: 201,
      pack: formatVoiceoverPackRow(createdRow),
    },
    201,
  );
}

const STATIC_EXT_ALLOWLIST = new Map([
  ["html", ["text/html"]],
  ["css", ["text/css"]],
  ["js", ["application/javascript", "text/javascript"]],
  ["mjs", ["application/javascript", "text/javascript"]],
  ["json", ["application/json"]],
  ["webmanifest", ["application/manifest+json", "application/json"]],
  ["map", ["application/json"]],
  ["xml", ["application/xml", "application/rss+xml", "application/atom+xml", "text/xml"]],
  ["txt", ["text/plain"]],
  ["svg", ["image/svg+xml"]],
  ["png", ["image/png"]],
  ["webp", ["image/webp"]],
  ["jpg", ["image/jpeg"]],
  ["jpeg", ["image/jpeg"]],
  ["gif", ["image/gif"]],
  ["ico", ["image/x-icon", "image/vnd.microsoft.icon"]],
  ["woff2", ["font/woff2"]],
  ["woff", ["font/woff"]],
  ["wasm", ["application/wasm"]],
  ["ogg", ["audio/ogg"]],
  ["mp3", ["audio/mpeg"]],
  ["mp4", ["video/mp4"]],
  ["wav", ["audio/wav"]],
]);

const STATIC_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function validateStaticRelativePath(rawPath) {
  const pathStr = String(rawPath ?? "").trim();
  if (!pathStr || pathStr.length > 240) return null;
  if (
    pathStr.startsWith("/") ||
    pathStr.endsWith("/") ||
    pathStr.includes("\\") ||
    pathStr.includes("\0") ||
    pathStr.includes("?") ||
    pathStr.includes("#") ||
    pathStr.includes(":")
  ) {
    return null;
  }
  const segments = pathStr.split("/");
  if (segments.length === 0 || segments.length > 12) return null;
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || !STATIC_SEGMENT_RE.test(seg)) {
      return null;
    }
  }
  const lastSeg = segments[segments.length - 1];
  const dotIdx = lastSeg.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === lastSeg.length - 1) return null;
  const ext = lastSeg.slice(dotIdx + 1).toLowerCase();
  if (!STATIC_EXT_ALLOWLIST.has(ext)) return null;
  return { relPath: segments.join("/"), ext };
}

function normalizeStaticMimeType(ext, rawContentType) {
  const allowedBaseMimes = STATIC_EXT_ALLOWLIST.get(ext);
  if (!allowedBaseMimes || allowedBaseMimes.length === 0) return null;
  const trimmed = String(rawContentType ?? "").trim();
  if (!trimmed) {
    const def = allowedBaseMimes[0];
    return def.startsWith("text/") || def === "application/json" || def === "application/javascript" || def === "application/manifest+json" || def === "application/xml"
      ? `${def}; charset=utf-8`
      : def;
  }
  const base = trimmed.split(";")[0].trim().toLowerCase();
  if (!allowedBaseMimes.includes(base)) return null;
  return trimmed;
}

export async function handleUploadSiteStatic(request, env, rawSlug) {
  const sameOriginErr = assertSameOrigin(request, env);
  if (sameOriginErr) return sameOriginErr;

  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }

  const decSlug = safeDecodeURIComponent(rawSlug);
  if (decSlug === null) {
    return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding." }, 400);
  }
  const slug = validateSlug(decSlug);
  if (!slug) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid site slug." }, 400);
  }

  const rl = await checkEdgeRateLimit(env, "RL_SITE", `static-upload:${user.id}`, 30, 60_000);
  if (!rl.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Static build upload rate limit exceeded." },
      429,
      { "Retry-After": String(rl.retryAfterSeconds || 60) },
    );
  }

  await ensureNormalizedSchema(env.DB);
  await ensureTrackBSchema(env.DB);
  await ensureTrackCSchema(env.DB);

  const owned = await findOwnedSiteOrError(env, user, slug);
  if (owned.errorResponse) {
    return owned.errorResponse;
  }

  if (!env?.SITE_ASSETS || typeof env.SITE_ASSETS.put !== "function") {
    return jsonResponse(
      { ok: false, status: 501, error: "R2 SITE_ASSETS bucket binding is required for static builds." },
      501,
    );
  }

  const maxJsonEnvelopeBytes = MAX_STATIC_TOTAL_BYTES + 11 * 1024 * 1024;
  const rawText = await readBoundedText(request, maxJsonEnvelopeBytes);
  if (rawText === null) {
    return jsonResponse(
      { ok: false, status: 413, code: "BUNDLE_TOO_LARGE", error: "Static upload payload exceeds limit." },
      413,
    );
  }

  let parsed = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return jsonResponse({ ok: false, status: 400, error: "Request body must be valid JSON." }, 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return jsonResponse({ ok: false, status: 400, error: "Request body must be a JSON object." }, 400);
  }
  const filesMap = parsed.files;
  if (!filesMap || typeof filesMap !== "object" || Array.isArray(filesMap)) {
    return jsonResponse({ ok: false, status: 400, error: "Missing files object in static build payload." }, 400);
  }

  const rawPaths = Object.keys(filesMap).filter((k) => !FORBIDDEN_PROP_KEYS.has(k));
  if (rawPaths.length === 0) {
    return jsonResponse({ ok: false, status: 400, error: "Static build must contain at least one file." }, 400);
  }
  if (rawPaths.length > MAX_STATIC_FILE_COUNT) {
    return jsonResponse(
      { ok: false, status: 400, error: `Static build exceeds ${MAX_STATIC_FILE_COUNT} file limit.` },
      400,
    );
  }

  const encoder = new TextEncoder();
  const staged = [];
  let totalBytes = 0;

  for (const rawPath of rawPaths) {
    const validatedPath = validateStaticRelativePath(rawPath);
    if (!validatedPath) {
      return jsonResponse(
        {
          ok: false,
          status: 400,
          code: "INVALID_STATIC_PATH",
          error: `Disallowed static file path or extension: ${String(rawPath).slice(0, 80)}`,
        },
        400,
      );
    }
    const entry = filesMap[rawPath];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return jsonResponse(
        { ok: false, status: 400, error: `Invalid file descriptor for ${validatedPath.relPath}` },
        400,
      );
    }
    const normalizedContentType = normalizeStaticMimeType(validatedPath.ext, entry.contentType);
    if (!normalizedContentType) {
      return jsonResponse(
        {
          ok: false,
          status: 400,
          code: "DISALLOWED_CONTENT_TYPE",
          error: `Disallowed Content-Type for ${validatedPath.relPath}`,
        },
        400,
      );
    }

    const encoding = String(entry.encoding || "utf8").trim().toLowerCase();
    let bytes;
    if (encoding === "base64") {
      if (typeof entry.content !== "string") {
        return jsonResponse(
          { ok: false, status: 400, error: `Base64 content must be string for ${validatedPath.relPath}` },
          400,
        );
      }
      bytes = entry.content.trim() === "" ? new Uint8Array(0) : decodeBase64Audio(entry.content);
      if (!bytes) {
        return jsonResponse(
          { ok: false, status: 400, error: `Invalid base64 encoding for ${validatedPath.relPath}` },
          400,
        );
      }
    } else if (encoding === "utf8" || encoding === "utf-8" || encoding === "") {
      if (typeof entry.content !== "string") {
        return jsonResponse(
          { ok: false, status: 400, error: `UTF-8 content must be string for ${validatedPath.relPath}` },
          400,
        );
      }
      bytes = encoder.encode(entry.content);
    } else {
      return jsonResponse(
        { ok: false, status: 400, error: `Unsupported content encoding '${encoding}' for ${validatedPath.relPath}` },
        400,
      );
    }

    if (bytes.byteLength > MAX_STATIC_FILE_BYTES) {
      return jsonResponse(
        {
          ok: false,
          status: 413,
          code: "FILE_TOO_LARGE",
          error: `Static file ${validatedPath.relPath} exceeds ${MAX_STATIC_FILE_BYTES} byte limit.`,
        },
        413,
      );
    }
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_STATIC_TOTAL_BYTES) {
      return jsonResponse(
        {
          ok: false,
          status: 413,
          code: "BUNDLE_TOO_LARGE",
          error: `Static build exceeds ${MAX_STATIC_TOTAL_BYTES} byte total limit.`,
        },
        413,
      );
    }

    const cspMode = String(entry.csp || "").trim().toLowerCase() === "self" ? "self" : "none";
    staged.push({
      relPath: validatedPath.relPath,
      contentType: normalizedContentType,
      bytes,
      csp: cspMode,
    });
  }

  const staticPrefix = `sites/${user.id}/${owned.site.slug}/static/`;
  const uploadedKeys = new Set();
  for (const item of staged) {
    const r2Key = `${staticPrefix}${item.relPath}`;
    uploadedKeys.add(r2Key);
    await env.SITE_ASSETS.put(r2Key, item.bytes, {
      httpMetadata: {
        contentType: item.contentType,
        cacheControl: owned.site.visibility === "public" && Number(owned.site.published) === 1
          ? "public, max-age=60"
          : "private, no-store",
      },
      customMetadata: {
        ownerUserId: user.id,
        siteSlug: owned.site.slug,
        relPath: item.relPath,
        csp: item.csp,
      },
    });
  }

  if (typeof env.SITE_ASSETS.list === "function" && typeof env.SITE_ASSETS.delete === "function") {
    let cursor;
    for (let page = 0; page < 10; page += 1) {
      const listed = await env.SITE_ASSETS.list({ prefix: staticPrefix, cursor });
      const objects = Array.isArray(listed?.objects) ? listed.objects : [];
      for (const obj of objects) {
        if (obj?.key && !uploadedKeys.has(obj.key)) {
          await env.SITE_ASSETS.delete(obj.key).catch(() => {});
        }
      }
      if (!listed?.truncated || !listed?.cursor) break;
      cursor = listed.cursor;
    }
  }

  const staticBuiltAt = new Date().toISOString();
  await env.DB.prepare(
    "UPDATE sites SET static_built_at = ?, updated_at = datetime('now') WHERE id = ?",
  )
    .bind(staticBuiltAt, owned.site.id)
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    slug: owned.site.slug,
    handle: user.handle,
    fileCount: staged.length,
    totalBytes,
    staticBuiltAt,
    files: staged.map((f) => f.relPath),
  });
}
