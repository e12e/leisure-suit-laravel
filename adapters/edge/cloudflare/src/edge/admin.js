/**
 * Global Super-Admin Endpoints (/api/admin/*).
 * Strict role ("super_admin") + account_security step-up enforcement for mutations.
 * Never exposes salted email hashes, salts, or secrets.
 */

import {
  assertSameOrigin,
  consumeStepUpGrant,
  ensureTrackBSchema,
  ensureTrackCSchema,
  getSessionUser,
  requireStepUp,
  resolveEffectiveRoleWithEmail,
} from "./auth.js";
import { deleteR2KeysIfUnreferenced } from "./assets.js";
import { isEmailProviderConfigured, isEmailVerificationRequired } from "./email.js";
import {
  WAF_VALID_MODES,
  approveEdgeWafShape,
  exportEdgeWafPolicy,
  getEdgeWafState,
  jsonResponse,
  normalizeWafMode,
  readJsonBody,
} from "./security.js";

const VALID_ROLES = new Set(["user", "admin", "super_admin"]);

async function requireSuperAdmin(request, env) {
  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);
  const user = await getSessionUser(request, env);
  if (!user) {
    return {
      user: null,
      errorResponse: jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401),
    };
  }
  if (user.role !== "super_admin") {
    return {
      user: null,
      errorResponse: jsonResponse(
        { ok: false, status: 403, code: "FORBIDDEN", error: "Super-admin access required." },
        403,
      ),
    };
  }
  return { user, errorResponse: null };
}

export async function requireAdminOrSuperAdmin(request, env) {
  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);
  const user = await getSessionUser(request, env);
  if (!user) {
    return {
      user: null,
      errorResponse: jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401),
    };
  }
  if (user.role !== "admin" && user.role !== "super_admin") {
    return {
      user: null,
      errorResponse: jsonResponse(
        { ok: false, status: 403, code: "FORBIDDEN", error: "Admin or super-admin access required." },
        403,
      ),
    };
  }
  return { user, errorResponse: null };
}

export async function handleAdminOverview(request, env) {
  const { errorResponse } = await requireSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const userStats = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total_users,
       SUM(CASE WHEN email_verified_at IS NOT NULL THEN 1 ELSE 0 END) AS verified_users,
       SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS admins,
       SUM(CASE WHEN role = 'super_admin' THEN 1 ELSE 0 END) AS super_admins
     FROM users`,
  ).first();

  const siteStats = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total_sites,
       SUM(CASE WHEN published = 1 THEN 1 ELSE 0 END) AS published_sites
     FROM sites`,
  ).first();

  const assetStats = await env.DB.prepare(
    "SELECT COUNT(*) AS total_assets, COALESCE(SUM(byte_size), 0) AS total_asset_bytes FROM site_assets",
  ).first();

  return jsonResponse({
    ok: true,
    status: 200,
    overview: {
      totalUsers: Number(userStats?.total_users || 0),
      verifiedUsers: Number(userStats?.verified_users || 0),
      admins: Number(userStats?.admins || 0),
      superAdmins: Number(userStats?.super_admins || 0),
      totalSites: Number(siteStats?.total_sites || 0),
      publishedSites: Number(siteStats?.published_sites || 0),
      totalAssets: Number(assetStats?.total_assets || 0),
      totalAssetBytes: Number(assetStats?.total_asset_bytes || 0),
      emailProviderConfigured: isEmailProviderConfigured(env, request.url),
      emailVerificationRequired: isEmailVerificationRequired(env, request.url),
    },
  });
}

export async function handleAdminListUsers(request, env) {
  const { errorResponse } = await requireSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const url = new URL(request.url);
  const query = String(url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 64);
  const limitRaw = Number.parseInt(url.searchParams.get("limit") || "100", 10);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 100;

  const sql = query
    ? `SELECT u.id, u.handle, u.display_name, u.role, u.trust_tier, u.email_lookup, u.email_verified_at, u.created_at,
              (SELECT COUNT(*) FROM sites s WHERE s.owner_user_id = u.id) AS site_count,
              (SELECT COUNT(*) FROM passkey_credentials c WHERE c.user_id = u.id) AS passkey_count
       FROM users u
       WHERE LOWER(u.handle) LIKE ? OR LOWER(u.display_name) LIKE ?
       ORDER BY u.created_at DESC
       LIMIT ?`
    : `SELECT u.id, u.handle, u.display_name, u.role, u.trust_tier, u.email_lookup, u.email_verified_at, u.created_at,
              (SELECT COUNT(*) FROM sites s WHERE s.owner_user_id = u.id) AS site_count,
              (SELECT COUNT(*) FROM passkey_credentials c WHERE c.user_id = u.id) AS passkey_count
       FROM users u
       ORDER BY u.created_at DESC
       LIMIT ?`;

  const pattern = `%${query}%`;
  const res = query
    ? await env.DB.prepare(sql).bind(pattern, pattern, limit).all()
    : await env.DB.prepare(sql).bind(limit).all();

  const users = [];
  for (const row of res?.results || []) {
    users.push({
      id: row.id,
      handle: row.handle,
      displayName: row.display_name,
      storedRole: row.role || "user",
      effectiveRole: await resolveEffectiveRoleWithEmail(row.handle, row.role, env, row.email_lookup),
      emailVerified: Boolean(row.email_verified_at),
      trustTier: Number(row.trust_tier ?? 1),
      siteCount: Number(row.site_count || 0),
      passkeyCount: Number(row.passkey_count || 0),
      createdAt: row.created_at,
    });
  }

  return jsonResponse({ ok: true, status: 200, users });
}

export async function handleAdminUpdateUserRole(request, env, targetUserId) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const { user: sessionUser, errorResponse } = await requireSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const stepUp = await requireStepUp(request, env, sessionUser, "account_security");
  if (!stepUp.ok) return stepUp.errorResponse;
  const consumed = await consumeStepUpGrant(env, stepUp.grant.id, "account_security");
  if (!consumed.ok) return consumed.errorResponse;

  const body = await readJsonBody(request);
  if (!body || typeof body.role !== "string") {
    return jsonResponse({ ok: false, status: 400, error: "Valid role is required." }, 400);
  }
  const nextRole = body.role.trim().toLowerCase();
  if (!VALID_ROLES.has(nextRole)) {
    return jsonResponse(
      { ok: false, status: 400, error: "Role must be one of user, admin, or super_admin." },
      400,
    );
  }
  if (targetUserId === sessionUser.id && nextRole !== "super_admin") {
    return jsonResponse(
      { ok: false, status: 400, error: "Cannot demote your own super_admin role." },
      400,
    );
  }

  const targetRow = await env.DB.prepare(
    "SELECT id, handle, display_name, role, email_lookup, email_verified_at FROM users WHERE id = ?",
  )
    .bind(targetUserId)
    .first();
  if (!targetRow) {
    return jsonResponse({ ok: false, status: 404, error: "User not found." }, 404);
  }

  await env.DB.prepare("UPDATE users SET role = ? WHERE id = ?").bind(nextRole, targetUserId).run();

  return jsonResponse({
    ok: true,
    status: 200,
    user: {
      id: targetRow.id,
      handle: targetRow.handle,
      displayName: targetRow.display_name,
      storedRole: nextRole,
      effectiveRole: await resolveEffectiveRoleWithEmail(
        targetRow.handle,
        nextRole,
        env,
        targetRow.email_lookup,
      ),
      emailVerified: Boolean(targetRow.email_verified_at),
    },
  });
}

export async function handleAdminListSites(request, env) {
  const { errorResponse } = await requireSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const url = new URL(request.url);
  const query = String(url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 64);
  const limitRaw = Number.parseInt(url.searchParams.get("limit") || "100", 10);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 100;

  const sql = query
    ? `SELECT s.id, s.owner_user_id, u.handle AS owner_handle, s.slug, s.title, s.world_template, s.published, s.version, s.created_at, s.updated_at
       FROM sites s
       JOIN users u ON u.id = s.owner_user_id
       WHERE LOWER(s.slug) LIKE ? OR LOWER(s.title) LIKE ? OR LOWER(u.handle) LIKE ?
       ORDER BY s.updated_at DESC
       LIMIT ?`
    : `SELECT s.id, s.owner_user_id, u.handle AS owner_handle, s.slug, s.title, s.world_template, s.published, s.version, s.created_at, s.updated_at
       FROM sites s
       JOIN users u ON u.id = s.owner_user_id
       ORDER BY s.updated_at DESC
       LIMIT ?`;

  const pattern = `%${query}%`;
  const res = query
    ? await env.DB.prepare(sql).bind(pattern, pattern, pattern, limit).all()
    : await env.DB.prepare(sql).bind(limit).all();

  const sites = (res?.results || []).map((row) => ({
    id: row.id,
    ownerUserId: row.owner_user_id,
    ownerHandle: row.owner_handle,
    slug: row.slug,
    title: row.title,
    worldTemplate: row.world_template,
    published: Number(row.published || 0) === 1,
    version: Number(row.version || 1),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));

  return jsonResponse({ ok: true, status: 200, sites });
}

export async function handleAdminUpdateSite(request, env, siteId) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const { user: sessionUser, errorResponse } = await requireSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const stepUp = await requireStepUp(request, env, sessionUser, "account_security");
  if (!stepUp.ok) return stepUp.errorResponse;
  const consumed = await consumeStepUpGrant(env, stepUp.grant.id, "account_security");
  if (!consumed.ok) return consumed.errorResponse;

  const body = await readJsonBody(request);
  if (!body || (typeof body.published !== "boolean" && typeof body.title !== "string")) {
    return jsonResponse({ ok: false, status: 400, error: "Provide published (boolean) or title (string)." }, 400);
  }

  const existing = await env.DB.prepare(
    `SELECT s.id, s.owner_user_id, u.handle AS owner_handle, s.slug, s.title, s.world_template, s.published, s.version, s.updated_at
     FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE s.id = ?`,
  )
    .bind(siteId)
    .first();
  if (!existing) {
    return jsonResponse({ ok: false, status: 404, error: "Site not found." }, 404);
  }

  const nextPublished = typeof body.published === "boolean" ? (body.published ? 1 : 0) : Number(existing.published || 0);
  const nextTitle = typeof body.title === "string" ? body.title.trim().slice(0, 120) || existing.title : existing.title;

  await env.DB.prepare(
    "UPDATE sites SET published = ?, title = ?, updated_at = datetime('now') WHERE id = ?",
  )
    .bind(nextPublished, nextTitle, siteId)
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    site: {
      id: existing.id,
      ownerUserId: existing.owner_user_id,
      ownerHandle: existing.owner_handle,
      slug: existing.slug,
      title: nextTitle,
      worldTemplate: existing.world_template,
      published: nextPublished === 1,
      version: Number(existing.version || 1),
    },
  });
}

export async function handleAdminDeleteSite(request, env, siteId) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const { user: sessionUser, errorResponse } = await requireSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const stepUp = await requireStepUp(request, env, sessionUser, "account_security");
  if (!stepUp.ok) return stepUp.errorResponse;
  const consumed = await consumeStepUpGrant(env, stepUp.grant.id, "account_security");
  if (!consumed.ok) return consumed.errorResponse;

  const existing = await env.DB.prepare(
    "SELECT id, owner_user_id, slug, title FROM sites WHERE id = ?",
  )
    .bind(siteId)
    .first();
  if (!existing) {
    return jsonResponse({ ok: false, status: 404, error: "Site not found." }, 404);
  }

  const assetsRes = await env.DB.prepare(
    "SELECT r2_key FROM site_assets WHERE owner_user_id = ? AND site_slug = ?",
  )
    .bind(existing.owner_user_id, existing.slug)
    .all();
  const voiceoversRes = await env.DB.prepare(
    "SELECT r2_key FROM site_voiceovers WHERE owner_user_id = ? AND site_slug = ?",
  )
    .bind(existing.owner_user_id, existing.slug)
    .all()
    .catch(() => ({ results: [] }));
  const mediaRes = await env.DB.prepare(
    "SELECT object_key FROM site_media WHERE site_id = ?",
  )
    .bind(existing.id)
    .all()
    .catch(() => ({ results: [] }));
  const r2Keys = Array.from(
    new Set([
      ...(assetsRes?.results || []).map((r) => r.r2_key).filter(Boolean),
      ...(voiceoversRes?.results || []).map((r) => r.r2_key).filter(Boolean),
      ...(mediaRes?.results || []).map((r) => r.object_key).filter(Boolean),
    ]),
  );

  await env.DB.batch([
    env.DB.prepare("DELETE FROM site_media WHERE site_id = ?").bind(existing.id),
    env.DB.prepare("DELETE FROM site_snapshots WHERE site_id = ?").bind(existing.id),
    env.DB.prepare("DELETE FROM voiceover_packs WHERE site_id = ?").bind(existing.id),
    env.DB.prepare("DELETE FROM site_assets WHERE owner_user_id = ? AND site_slug = ?").bind(
      existing.owner_user_id,
      existing.slug,
    ),
    env.DB.prepare("DELETE FROM site_voiceovers WHERE owner_user_id = ? AND site_slug = ?").bind(
      existing.owner_user_id,
      existing.slug,
    ),
    env.DB.prepare("DELETE FROM site_deployments WHERE owner_user_id = ? AND site_slug = ?").bind(
      existing.owner_user_id,
      existing.slug,
    ),
    env.DB.prepare("DELETE FROM sites WHERE id = ?").bind(existing.id),
  ]);

  const deletedAssets = await deleteR2KeysIfUnreferenced(env, r2Keys);

  return jsonResponse({
    ok: true,
    status: 200,
    deleted: true,
    siteId: existing.id,
    slug: existing.slug,
    deletedAssets,
  });
}

// ---------------------------------------------------------------------------
// Super-Admin WAF Review, Mode Switching, Training Promotion & Export
// ---------------------------------------------------------------------------

export async function handleAdminWafStatus(request, env) {
  const { errorResponse } = await requireSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const url = new URL(request.url);
  const limitRaw = Number.parseInt(url.searchParams.get("limit") || "50", 10);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50;
  const state = getEdgeWafState(env);

  const deniedGroups = Array.from(state.deniedGroups.values()).sort((a, b) => (b.count || 0) - (a.count || 0));
  const learnedShapes = Array.from(state.learnedShapes.values()).sort((a, b) => (b.hits || 0) - (a.hits || 0));

  return jsonResponse({
    ok: true,
    status: 200,
    worldTitle: state.worldTitle,
    mode: state.mode,
    validModes: [...WAF_VALID_MODES],
    allowedScripts: [...state.allowedScripts],
    routeCount: 7 + state.allowedCustomRoutes.size,
    learnedRuleCount: state.learnedRules.length,
    counts: { ...state.counts },
    deniedGroups,
    recentEvents: state.recentEvents.slice(0, limit),
    learnedShapes,
  });
}

export async function handleAdminWafMode(request, env) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const { errorResponse } = await requireSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const body = await readJsonBody(request);
  const rawMode = typeof body?.mode === "string" ? body.mode.trim().toLowerCase() : "";
  if (!WAF_VALID_MODES.includes(rawMode)) {
    return jsonResponse(
      { ok: false, status: 400, error: "Invalid WAF mode. Expected one of: off, shadow, learn, enforce." },
      400,
    );
  }
  const state = getEdgeWafState(env);
  state.mode = normalizeWafMode(rawMode, state.mode);
  return jsonResponse({ ok: true, status: 200, mode: state.mode });
}

export async function handleAdminWafApprove(request, env) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const { errorResponse } = await requireSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "JSON body is required." }, 400);
  }
  const result = approveEdgeWafShape(env, body);
  if (!result.ok) {
    return jsonResponse({ ok: false, status: 400, error: result.error }, 400);
  }
  return jsonResponse({ ok: true, status: 200, ...result });
}

export async function handleAdminWafDismiss(request, env) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const { errorResponse } = await requireSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const body = await readJsonBody(request);
  const fp = typeof body?.fingerprint === "string" ? body.fingerprint.trim() : "";
  if (!fp) {
    return jsonResponse({ ok: false, status: 400, error: "Missing fingerprint to dismiss." }, 400);
  }
  const state = getEdgeWafState(env);
  state.deniedGroups.delete(fp);
  state.learnedShapes.delete(fp);
  state.dismissedFingerprints.add(fp);
  return jsonResponse({ ok: true, status: 200, dismissed: true, fingerprint: fp });
}

export async function handleAdminWafExport(request, env) {
  const { errorResponse } = await requireSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const url = new URL(request.url);
  const fmt = url.searchParams.get("format") || "json";
  return jsonResponse(exportEdgeWafPolicy(env, fmt));
}
