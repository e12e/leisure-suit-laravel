/**
 * Scoped MCP Bearer Token Authentication & CRUD Handlers.
 */

import {
  assertSameOrigin,
  ensureTrackCSchema,
  getSessionUser,
  resolveEffectiveRoleWithEmail,
  sha256Hex,
} from "./auth.js";
import { SLUG_RE, jsonResponse, readJsonBody } from "./security.js";

export const MAX_MCP_TOKENS_PER_USER = 25;

export async function resolveMcpAuth(request, env) {
  await ensureTrackCSchema(env.DB);
  const authHeader = request.headers.get("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (match && match[1]) {
    const rawToken = match[1].trim();
    if (rawToken.startsWith("lsl_mcp_")) {
      const tokenHash = await sha256Hex(rawToken);
      const row = await env.DB.prepare(
        "SELECT t.id AS token_id, t.site_slug, t.scope, u.id, u.handle, u.display_name, u.passkey_user_id, u.role, u.email_lookup, u.email_verified_at FROM mcp_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND t.revoked_at IS NULL",
      )
        .bind(tokenHash)
        .first();
      if (row) {
        await env.DB.prepare(
          "UPDATE mcp_tokens SET last_used_at = datetime('now') WHERE id = ? AND (last_used_at IS NULL OR last_used_at < datetime('now', '-1 hour'))",
        )
          .bind(row.token_id)
          .run();
        return {
          via: "token",
          tokenId: row.token_id,
          siteSlug: row.site_slug || null,
          scope: row.scope || "read-write",
          user: {
            id: row.id,
            handle: row.handle,
            display_name: row.display_name,
            passkey_user_id: row.passkey_user_id,
            email_verified_at: row.email_verified_at || null,
            role: await resolveEffectiveRoleWithEmail(row.handle, row.role, env, row.email_lookup),
          },
        };
      }
      return { via: "invalid-token", user: null, scope: null, siteSlug: null };
    }
  }
  const sessionUser = await getSessionUser(request, env);
  if (sessionUser) {
    return {
      via: "session",
      tokenId: null,
      siteSlug: null,
      scope: "read-write",
      user: sessionUser,
    };
  }
  return { via: "anonymous", tokenId: null, siteSlug: null, scope: null, user: null };
}

export async function handleListMcpTokens(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const rows = await env.DB.prepare(
    "SELECT id, site_slug, label, scope, revoked_at, created_at, last_used_at FROM mcp_tokens WHERE user_id = ? ORDER BY created_at DESC",
  )
    .bind(user.id)
    .all();
  const tokens = (rows?.results || []).map((r) => ({
    id: r.id,
    siteSlug: r.site_slug || null,
    label: r.label,
    scope: r.scope,
    revoked: Boolean(r.revoked_at),
    revokedAt: r.revoked_at || null,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at || null,
  }));
  return jsonResponse({ ok: true, status: 200, tokens });
}

export async function handleCreateMcpToken(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const tokCountRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM mcp_tokens WHERE user_id = ? AND revoked_at IS NULL",
  )
    .bind(user.id)
    .first();
  if (Number(tokCountRow?.cnt || 0) >= MAX_MCP_TOKENS_PER_USER) {
    return jsonResponse(
      { ok: false, status: 429, error: "Active MCP token quota exceeded." },
      429,
    );
  }
  const body = await readJsonBody(request, { optional: true });
  if (body === null) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }
  const label =
    typeof body.label === "string" && body.label.trim()
      ? body.label.trim().slice(0, 64)
      : "MCP Client Token";
  const scope = body.scope === "read" ? "read" : "read-write";
  let siteSlug = null;
  if (typeof body.site_slug === "string" && body.site_slug.trim()) {
    siteSlug = body.site_slug.trim().toLowerCase();
  } else if (typeof body.siteSlug === "string" && body.siteSlug.trim()) {
    siteSlug = body.siteSlug.trim().toLowerCase();
  }
  if (siteSlug && !SLUG_RE.test(siteSlug)) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid site_slug." }, 400);
  }

  const randBytes = crypto.getRandomValues(new Uint8Array(24));
  const rawHex = Array.from(randBytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const plaintextToken = `lsl_mcp_${rawHex}`;
  const tokenHash = await sha256Hex(plaintextToken);
  const id = crypto.randomUUID();

  await env.DB.prepare(
    "INSERT INTO mcp_tokens (id, user_id, site_slug, label, token_hash, scope) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, user.id, siteSlug, label, tokenHash, scope)
    .run();

  return jsonResponse(
    {
      ok: true,
      status: 201,
      token: plaintextToken,
      tokenMeta: { id, siteSlug, label, scope, revoked: false },
    },
    201,
  );
}

export async function handleRevokeMcpToken(request, env, tokenId) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const existing = await env.DB.prepare("SELECT id, user_id FROM mcp_tokens WHERE id = ?")
    .bind(tokenId)
    .first();
  if (!existing) {
    return jsonResponse({ ok: false, status: 404, error: "MCP token not found." }, 404);
  }
  if (existing.user_id !== user.id) {
    return jsonResponse({ ok: false, status: 403, error: "Forbidden: token belongs to another user." }, 403);
  }
  await env.DB.prepare("UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND user_id = ?")
    .bind(Math.floor(Date.now() / 1000), tokenId, user.id)
    .run();
  return jsonResponse({ ok: true, status: 200, revoked: true, id: tokenId });
}
