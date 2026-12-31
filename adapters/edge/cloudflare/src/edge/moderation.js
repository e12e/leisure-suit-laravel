/**
 * Community Moderation Reports, Quarantine Controls, & Trust-Tier Promotion.
 */

import {
  assertSameOrigin,
  consumeStepUpGrant,
  ensureTrackBSchema,
  ensureTrackCSchema,
  getSessionUser,
  requireStepUp,
} from "./auth.js";
import { requireAdminOrSuperAdmin } from "./admin.js";
import {
  checkEdgeRateLimit,
  jsonResponse,
  readJsonBody,
  safeDecodeURIComponent,
} from "./security.js";

const VALID_REPORT_TARGET_TYPES = new Set(["site", "patch", "voiceover_pack", "user"]);
const VALID_QUARANTINE_TARGET_TYPES = new Set(["site", "voiceover_pack"]);
const VALID_TRUST_TIERS = new Set([1, 2, 3]);

export async function handleCreateModerationReport(request, env) {
  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);

  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const rate = await checkEdgeRateLimit(env, "RL_SITE", `mod_report:${user.id}`, 20, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Moderation report rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const targetType = String(body.target_type ?? body.targetType ?? "").trim().toLowerCase();
  if (!VALID_REPORT_TARGET_TYPES.has(targetType)) {
    return jsonResponse(
      { ok: false, status: 400, error: "target_type must be site, patch, voiceover_pack, or user." },
      400,
    );
  }

  const targetId = String(body.target_id ?? body.targetId ?? "").trim().slice(0, 128);
  if (!targetId) {
    return jsonResponse({ ok: false, status: 400, error: "target_id is required." }, 400);
  }

  const reason = String(body.reason ?? "").trim().slice(0, 200);
  if (!reason) {
    return jsonResponse({ ok: false, status: 400, error: "reason is required." }, 400);
  }
  const details = String(body.details ?? "").trim().slice(0, 2000);

  const reportId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO moderation_reports (
      id, target_type, target_id, reporter_user_id, reason, details, status
    ) VALUES (?, ?, ?, ?, ?, ?, 'open')`,
  )
    .bind(reportId, targetType, targetId, user.id, reason, details)
    .run();

  const row = await env.DB.prepare("SELECT * FROM moderation_reports WHERE id = ?")
    .bind(reportId)
    .first();

  return jsonResponse(
    {
      ok: true,
      status: 201,
      report: {
        id: row.id,
        targetType: row.target_type,
        targetId: row.target_id,
        reporterUserId: row.reporter_user_id,
        reason: row.reason,
        details: row.details,
        status: row.status,
        createdAt: row.created_at,
      },
    },
    201,
  );
}

export async function handleAdminQuarantine(request, env) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const { user: sessionUser, errorResponse } = await requireAdminOrSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const stepUp = await requireStepUp(request, env, sessionUser, "account_security");
  if (!stepUp.ok) return stepUp.errorResponse;
  const consumed = await consumeStepUpGrant(env, stepUp.grant.id, "account_security");
  if (!consumed.ok) return consumed.errorResponse;

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const targetType = String(body.target_type ?? body.targetType ?? "site").trim().toLowerCase();
  if (!VALID_QUARANTINE_TARGET_TYPES.has(targetType)) {
    return jsonResponse(
      { ok: false, status: 400, error: "target_type must be site or voiceover_pack." },
      400,
    );
  }

  const rawTargetId = String(body.target_id ?? body.targetId ?? "").trim();
  if (!rawTargetId) {
    return jsonResponse({ ok: false, status: 400, error: "target_id is required." }, 400);
  }

  const quarantined = body.quarantined !== undefined ? Boolean(body.quarantined) : true;
  const reason = String(body.reason ?? "").trim().slice(0, 500);

  let resolvedTargetId = rawTargetId;
  if (targetType === "site") {
    const siteRow = await env.DB.prepare("SELECT id FROM sites WHERE id = ?")
      .bind(rawTargetId)
      .first();
    if (!siteRow) {
      return jsonResponse({ ok: false, status: 404, error: "Site not found." }, 404);
    }
    resolvedTargetId = siteRow.id;
    if (quarantined) {
      await env.DB.prepare(
        "UPDATE sites SET quarantined_at = datetime('now'), quarantine_reason = ?, updated_at = datetime('now') WHERE id = ?",
      )
        .bind(reason || "Quarantined by moderation.", resolvedTargetId)
        .run();
    } else {
      await env.DB.prepare(
        "UPDATE sites SET quarantined_at = NULL, quarantine_reason = NULL, updated_at = datetime('now') WHERE id = ?",
      )
        .bind(resolvedTargetId)
        .run();
    }
  } else {
    const packRow = await env.DB.prepare("SELECT id FROM voiceover_packs WHERE id = ?")
      .bind(rawTargetId)
      .first();
    if (!packRow) {
      return jsonResponse({ ok: false, status: 404, error: "Voiceover pack not found." }, 404);
    }
    resolvedTargetId = packRow.id;
    if (quarantined) {
      await env.DB.prepare(
        "UPDATE voiceover_packs SET quarantined_at = datetime('now'), updated_at = datetime('now') WHERE id = ?",
      )
        .bind(resolvedTargetId)
        .run();
    } else {
      await env.DB.prepare(
        "UPDATE voiceover_packs SET quarantined_at = NULL, updated_at = datetime('now') WHERE id = ?",
      )
        .bind(resolvedTargetId)
        .run();
    }
  }

  if (quarantined) {
    await env.DB.prepare(
      `UPDATE moderation_reports
       SET status = 'actioned', resolved_by_user_id = ?, resolved_at = datetime('now')
       WHERE target_type = ? AND target_id = ? AND status = 'open'`,
    )
      .bind(sessionUser.id, targetType, resolvedTargetId)
      .run()
      .catch(() => {});
  }

  await env.DB.prepare(
    `INSERT INTO moderation_audit_log (
      id, actor_user_id, action, target_type, target_id, reason, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      sessionUser.id,
      quarantined ? "quarantine" : "unquarantine",
      targetType,
      resolvedTargetId,
      reason,
      JSON.stringify({ quarantined }),
    )
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    target_type: targetType,
    target_id: resolvedTargetId,
    quarantined,
    quarantine_reason: quarantined ? reason || "Quarantined by moderation." : null,
  });
}

export async function handleAdminSetTrustTier(request, env, rawTargetUserId) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const { user: sessionUser, errorResponse } = await requireAdminOrSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const stepUp = await requireStepUp(request, env, sessionUser, "account_security");
  if (!stepUp.ok) return stepUp.errorResponse;
  const consumed = await consumeStepUpGrant(env, stepUp.grant.id, "account_security");
  if (!consumed.ok) return consumed.errorResponse;

  const decodedId = safeDecodeURIComponent(rawTargetUserId);
  if (decodedId === null || !decodedId.trim()) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid user id." }, 400);
  }
  const targetUserId = decodedId.trim();

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const nextTier = Number(body.trust_tier ?? body.trustTier);
  if (!Number.isInteger(nextTier) || !VALID_TRUST_TIERS.has(nextTier)) {
    return jsonResponse(
      { ok: false, status: 400, error: "trust_tier must be 1, 2, or 3." },
      400,
    );
  }
  const reason = String(body.reason ?? "").trim().slice(0, 500);

  const targetRow = await env.DB.prepare(
    "SELECT id, handle, display_name, trust_tier FROM users WHERE id = ?",
  )
    .bind(targetUserId)
    .first();
  if (!targetRow) {
    return jsonResponse({ ok: false, status: 404, error: "User not found." }, 404);
  }

  await env.DB.prepare("UPDATE users SET trust_tier = ? WHERE id = ?")
    .bind(nextTier, targetUserId)
    .run();

  await env.DB.prepare(
    `INSERT INTO moderation_audit_log (
      id, actor_user_id, action, target_type, target_id, reason, metadata_json
    ) VALUES (?, ?, 'set_trust_tier', 'user', ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      sessionUser.id,
      targetUserId,
      reason,
      JSON.stringify({ previous_tier: Number(targetRow.trust_tier ?? 1), next_tier: nextTier }),
    )
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    user: {
      id: targetRow.id,
      handle: targetRow.handle,
      displayName: targetRow.display_name,
      trustTier: nextTier,
    },
  });
}
