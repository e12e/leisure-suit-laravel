/**
 * Self-Service Owned Site & Asset Deletion Handlers.
 * Enforces session authentication, same-origin checks, rate limits,
 * ownership/super-admin authorization, optional optimistic locking,
 * R2 asset cleanup, and normalized D1 row deletion.
 */

import { assertSameOrigin, ensureTrackBSchema, ensureTrackCSchema, getSessionUser } from "./auth.js";
import { deleteR2KeysIfUnreferenced } from "./assets.js";
import {
  SLUG_RE,
  checkEdgeRateLimit,
  jsonResponse,
  readJsonBody,
  safeDecodeURIComponent,
} from "./security.js";

const ASSET_ID_RE = /^[a-z0-9][a-z0-9_-]{0,127}$/i;

function resolveExpectedVersion(request, body) {
  const url = new URL(request.url);
  if (url.searchParams.has("expectedVersion")) {
    return url.searchParams.get("expectedVersion");
  }
  if (body && body.expectedVersion !== undefined) {
    return body.expectedVersion;
  }
  return undefined;
}

function checkVersionConflict(siteRow, rawExpectedVersion) {
  if (rawExpectedVersion === undefined || rawExpectedVersion === null) {
    return null;
  }
  if (typeof rawExpectedVersion === "string" && rawExpectedVersion.trim() === "") {
    return null;
  }
  const currentVersion = Number(siteRow.version ?? 1);
  const expectedVersion = Number(rawExpectedVersion);
  if (!Number.isFinite(expectedVersion) || expectedVersion !== currentVersion) {
    return jsonResponse(
      {
        ok: false,
        status: 409,
        code: "VERSION_CONFLICT",
        error: "Version conflict: site was updated concurrently.",
        version: currentVersion,
      },
      409,
    );
  }
  return null;
}

async function resolveDeletableSite(env, user, slug) {
  const owned = await env.DB.prepare(
    "SELECT id, owner_user_id, slug, version FROM sites WHERE owner_user_id = ? AND slug = ?",
  )
    .bind(user.id, slug)
    .first();
  if (owned) {
    return { site: owned };
  }

  const other = await env.DB.prepare(
    "SELECT id, owner_user_id, slug, version FROM sites WHERE slug = ? ORDER BY updated_at DESC LIMIT 1",
  )
    .bind(slug)
    .first();
  if (!other) {
    return { errorResponse: jsonResponse({ ok: false, status: 404, error: "Site not found." }, 404) };
  }

  if (other.owner_user_id === user.id || user.role === "super_admin") {
    return { site: other };
  }

  return {
    errorResponse: jsonResponse(
      { ok: false, status: 403, code: "FORBIDDEN", error: "Forbidden: site is owned by another user." },
      403,
    ),
  };
}

async function authenticateDeleteRequest(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return { errorResponse: jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401) };
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) {
    return { errorResponse: originErr };
  }
  const rate = await checkEdgeRateLimit(env, "RL_SITE", `site_delete:${user.id}`, 60, 60_000);
  if (!rate.ok) {
    return {
      errorResponse: jsonResponse(
        { ok: false, status: 429, error: "Site deletion rate limit exceeded." },
        429,
        { "Retry-After": String(rate.retryAfterSeconds || 60) },
      ),
    };
  }
  return { user };
}

/**
 * DELETE /api/sites/:slug
 * Deletes an owned site (or any site for super_admin), its normalized D1 rows, and its R2 assets.
 */
export async function handleDeleteOwnedSite(request, env, rawSlug) {
  const auth = await authenticateDeleteRequest(request, env);
  if (auth.errorResponse) return auth.errorResponse;

  const decodedSlug = safeDecodeURIComponent(rawSlug);
  if (decodedSlug === null) {
    return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding." }, 400);
  }
  const slug = decodedSlug.trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid site slug." }, 400);
  }

  const body = await readJsonBody(request, { optional: true });
  if (body === null) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const lookup = await resolveDeletableSite(env, auth.user, slug);
  if (lookup.errorResponse) return lookup.errorResponse;
  const siteRow = lookup.site;

  const rawExpectedVersion = resolveExpectedVersion(request, body);
  const conflictErr = checkVersionConflict(siteRow, rawExpectedVersion);
  if (conflictErr) return conflictErr;

  const assetsRes = await env.DB.prepare(
    "SELECT r2_key FROM site_assets WHERE owner_user_id = ? AND site_slug = ?",
  )
    .bind(siteRow.owner_user_id, siteRow.slug)
    .all()
    .catch(() => ({ results: [] }));
  const voiceoversRes = await env.DB.prepare(
    "SELECT r2_key FROM site_voiceovers WHERE owner_user_id = ? AND site_slug = ?",
  )
    .bind(siteRow.owner_user_id, siteRow.slug)
    .all()
    .catch(() => ({ results: [] }));
  const mediaRes = await env.DB.prepare(
    "SELECT object_key FROM site_media WHERE site_id = ?",
  )
    .bind(siteRow.id)
    .all()
    .catch(() => ({ results: [] }));
  const r2Keys = Array.from(
    new Set([
      ...(assetsRes?.results || []).map((row) => row?.r2_key).filter(Boolean),
      ...(voiceoversRes?.results || []).map((row) => row?.r2_key).filter(Boolean),
      ...(mediaRes?.results || []).map((row) => row?.object_key).filter(Boolean),
    ]),
  );

  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);

  const childDeletes = [
    ["DELETE FROM site_specs WHERE site_id = ?", [siteRow.id]],
    ["DELETE FROM site_records WHERE site_id = ?", [siteRow.id]],
    ["DELETE FROM site_relations WHERE site_id = ?", [siteRow.id]],
    ["DELETE FROM site_revisions WHERE site_id = ?", [siteRow.id]],
    ["DELETE FROM site_snapshots WHERE site_id = ?", [siteRow.id]],
    ["DELETE FROM site_media WHERE site_id = ?", [siteRow.id]],
    ["DELETE FROM voiceover_packs WHERE site_id = ?", [siteRow.id]],
    ["DELETE FROM site_patches WHERE target_site_id = ?", [siteRow.id]],
    [
      "DELETE FROM site_assets WHERE owner_user_id = ? AND site_slug = ?",
      [siteRow.owner_user_id, siteRow.slug],
    ],
    [
      "DELETE FROM site_voiceovers WHERE owner_user_id = ? AND site_slug = ?",
      [siteRow.owner_user_id, siteRow.slug],
    ],
    [
      "DELETE FROM site_deployments WHERE owner_user_id = ? AND site_slug = ?",
      [siteRow.owner_user_id, siteRow.slug],
    ],
  ];
  for (const [sql, params] of childDeletes) {
    await env.DB.prepare(sql)
      .bind(...params)
      .run()
      .catch(() => {});
  }

  if (
    rawExpectedVersion !== undefined &&
    rawExpectedVersion !== null &&
    String(rawExpectedVersion).trim() !== ""
  ) {
    const delRes = await env.DB.prepare("DELETE FROM sites WHERE id = ? AND version = ?")
      .bind(siteRow.id, Number(rawExpectedVersion))
      .run();
    if (Number(delRes?.meta?.changes ?? 1) === 0) {
      const latest = await env.DB.prepare("SELECT version FROM sites WHERE id = ?")
        .bind(siteRow.id)
        .first()
        .catch(() => null);
      return jsonResponse(
        {
          ok: false,
          status: 409,
          code: "VERSION_CONFLICT",
          error: "Version conflict: site was updated concurrently.",
          version: Number(latest?.version ?? siteRow.version ?? 1),
        },
        409,
      );
    }
  } else {
    await env.DB.prepare("DELETE FROM sites WHERE id = ?").bind(siteRow.id).run();
  }

  const deletedAssetsCount = await deleteR2KeysIfUnreferenced(env, r2Keys);

  return jsonResponse(
    {
      ok: true,
      status: 200,
      deletedSlug: siteRow.slug,
      deletedAssetsCount,
    },
    200,
  );
}

/**
 * DELETE /api/sites/:slug/assets/:id
 * Deletes a single asset belonging to an owned site from R2 and D1.
 */
export async function handleDeleteSiteAsset(request, env, rawSlug, rawAssetId) {
  const auth = await authenticateDeleteRequest(request, env);
  if (auth.errorResponse) return auth.errorResponse;

  const decodedSlug = safeDecodeURIComponent(rawSlug);
  const decodedAssetId = safeDecodeURIComponent(rawAssetId);
  if (decodedSlug === null || decodedAssetId === null) {
    return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding." }, 400);
  }
  const slug = decodedSlug.trim().toLowerCase();
  const assetId = decodedAssetId.trim();
  if (!SLUG_RE.test(slug)) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid site slug." }, 400);
  }
  if (!assetId || !ASSET_ID_RE.test(assetId)) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid asset id." }, 400);
  }

  const body = await readJsonBody(request, { optional: true });
  if (body === null) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const lookup = await resolveDeletableSite(env, auth.user, slug);
  if (lookup.errorResponse) return lookup.errorResponse;
  const siteRow = lookup.site;

  const conflictErr = checkVersionConflict(siteRow, resolveExpectedVersion(request, body));
  if (conflictErr) return conflictErr;

  const assetRow = await env.DB.prepare(
    "SELECT id, owner_user_id, site_slug, r2_key FROM site_assets WHERE id = ? AND owner_user_id = ? AND site_slug = ?",
  )
    .bind(assetId, siteRow.owner_user_id, siteRow.slug)
    .first();
  if (!assetRow) {
    return jsonResponse({ ok: false, status: 404, error: "Asset not found." }, 404);
  }

  await env.DB.prepare(
    "DELETE FROM site_assets WHERE id = ? AND owner_user_id = ? AND site_slug = ?",
  )
    .bind(assetRow.id, siteRow.owner_user_id, siteRow.slug)
    .run();
  await env.DB.prepare(
    "DELETE FROM site_media WHERE site_id = ? AND object_key = ?",
  )
    .bind(siteRow.id, assetRow.r2_key)
    .run()
    .catch(() => {});

  if (assetRow.r2_key) {
    await deleteR2KeysIfUnreferenced(env, [assetRow.r2_key]);
  }

  return jsonResponse(
    {
      ok: true,
      status: 200,
      deletedAssetId: assetRow.id,
      siteSlug: siteRow.slug,
    },
    200,
  );
}
