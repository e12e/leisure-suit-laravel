/**
 * R2 SITE_ASSETS Magic-Byte Validation, Persistence, and Public Asset Serving.
 */

import { ensureTrackCSchema, getSessionUser } from "./auth.js";
import { jsonResponse, safeDecodeURIComponent, validateHandle, validateSlug } from "./security.js";

export const MAX_ASSET_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_GLOBAL_ASSET_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB hard cutoff (< 10 GB R2 free tier)
export const DEFAULT_MAX_USER_ASSET_BYTES = 25 * 1024 * 1024; // 25 MB per user
export const DEFAULT_MAX_SITE_ASSET_BYTES = 15 * 1024 * 1024; // 15 MB per site
export const DEFAULT_MAX_USER_ASSET_COUNT = 50; // 50 assets per user
export const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/webp", "image/jpeg"]);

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
      error: "Generated image exceeds 2 MB size cap.",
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
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const sha256 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");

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
  const maxGlobalBytes = positiveQuota(env?.MAX_R2_GLOBAL_BYTES, DEFAULT_MAX_GLOBAL_ASSET_BYTES);
  const maxUserBytes = positiveQuota(env?.MAX_R2_USER_BYTES, DEFAULT_MAX_USER_ASSET_BYTES);
  const maxSiteBytes = positiveQuota(env?.MAX_R2_SITE_BYTES, DEFAULT_MAX_SITE_ASSET_BYTES);
  const maxUserAssets = positiveQuota(env?.MAX_R2_USER_ASSETS, DEFAULT_MAX_USER_ASSET_COUNT);
  const usage = await env.DB.prepare(
    `SELECT
       COALESCE(SUM(byte_size), 0) AS global_bytes,
       COALESCE(SUM(CASE WHEN owner_user_id = ? THEN byte_size ELSE 0 END), 0) AS user_bytes,
       COALESCE(SUM(CASE WHEN owner_user_id = ? AND site_slug = ? THEN byte_size ELSE 0 END), 0) AS site_bytes,
       COALESCE(SUM(CASE WHEN owner_user_id = ? THEN 1 ELSE 0 END), 0) AS user_count
     FROM site_assets`,
  )
    .bind(user.id, user.id, siteSlug, user.id)
    .first();
  if (
    Number(usage?.global_bytes || 0) + bytes.byteLength > maxGlobalBytes ||
    Number(usage?.user_bytes || 0) + bytes.byteLength > maxUserBytes ||
    Number(usage?.site_bytes || 0) + bytes.byteLength > maxSiteBytes ||
    Number(usage?.user_count || 0) + 1 > maxUserAssets
  ) {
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

export async function handleGetSiteAsset(request, env, rawHandle, rawSlug, rawAssetId, ctx = null) {
  const decHandle = safeDecodeURIComponent(rawHandle);
  const decSlug = safeDecodeURIComponent(rawSlug);
  const decAssetId = safeDecodeURIComponent(rawAssetId);
  if (decHandle === null || decSlug === null || decAssetId === null) {
    return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding." }, 400);
  }

  const handle = validateHandle(decHandle);
  const slug = validateSlug(decSlug);
  const assetId = decAssetId.trim();
  if (!handle || !slug || !ASSET_ID_RE.test(assetId)) {
    return jsonResponse({ ok: false, status: 404, error: "Asset not found." }, 404);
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
     FROM site_assets a
     JOIN users u ON u.id = a.owner_user_id
     JOIN sites s ON s.owner_user_id = a.owner_user_id AND s.slug = a.site_slug
     WHERE u.handle = ? AND a.site_slug = ? AND a.id = ?`,
  )
    .bind(handle, slug, assetId)
    .first();

  if (!row) {
    return jsonResponse({ ok: false, status: 404, error: "Asset not found." }, 404);
  }

  if (!row.published) {
    const sessionUser = await getSessionUser(request, env);
    if (!sessionUser || sessionUser.id !== row.owner_user_id) {
      return jsonResponse({ ok: false, status: 404, error: "Asset not found." }, 404);
    }
  }

  if (!ALLOWED_IMAGE_MIMES.has(row.mime_type)) {
    return jsonResponse({ ok: false, status: 404, error: "Asset not found." }, 404);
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
    return jsonResponse({ ok: false, status: 404, error: "Asset not found." }, 404);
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
