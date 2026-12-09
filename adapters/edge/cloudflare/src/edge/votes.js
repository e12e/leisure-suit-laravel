/**
 * Community Suggestion & Vote Board + Consolidation Digest API (/api/votes, /api/admin/votes/*).
 *
 * - Players walking through any world can submit change suggestions and toggle upvotes.
 * - Top-voted and prioritized suggestions sort to the top.
 * - Admins (and the hourly Cloudflare Cron Trigger) consolidate duplicate suggestions into
 *   digests, merge duplicates (combining unique votes), and prioritize / implement / ignore items.
 */

import { assertSameOrigin, ensureTrackCSchema, getSessionUser } from "./auth.js";
import { checkEdgeRateLimit, jsonResponse, readJsonBody } from "./security.js";

const VALID_STATUSES = new Set(["open", "prioritized", "implemented", "ignored", "merged"]);
const VALID_CADENCES = new Set(["hourly", "twice-daily", "manual"]);
const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "to",
  "of",
  "in",
  "on",
  "for",
  "and",
  "or",
  "with",
  "be",
  "is",
  "it",
  "this",
  "that",
  "we",
  "should",
  "could",
  "would",
  "make",
  "add",
  "please",
]);

const ensuredVoteDbs = new WeakSet();

const VOTE_SCHEMA_SQLS = [
  `CREATE TABLE IF NOT EXISTS suggestions (
    id TEXT PRIMARY KEY,
    world_id TEXT NOT NULL DEFAULT '',
    room_id TEXT NOT NULL DEFAULT '',
    room_name TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    author_handle TEXT NOT NULL DEFAULT 'guest',
    author_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'prioritized', 'implemented', 'ignored', 'merged')),
    priority INTEGER NOT NULL DEFAULT 0,
    merged_into_id TEXT,
    votes_count INTEGER NOT NULL DEFAULT 1,
    admin_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS suggestion_votes (
    suggestion_id TEXT NOT NULL REFERENCES suggestions(id) ON DELETE CASCADE,
    voter_key TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (suggestion_id, voter_key)
  )`,
  `CREATE TABLE IF NOT EXISTS suggestion_digests (
    id TEXT PRIMARY KEY,
    cadence TEXT NOT NULL DEFAULT 'hourly' CHECK (cadence IN ('hourly', 'twice-daily', 'manual')),
    summary_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_suggestions_rank ON suggestions(status, priority DESC, votes_count DESC, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_suggestions_world ON suggestions(world_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_suggestion_digests_created ON suggestion_digests(created_at DESC)`,
];

export async function ensureVoteSchema(db) {
  if (!db || typeof db.prepare !== "function" || ensuredVoteDbs.has(db)) {
    return;
  }
  await ensureTrackCSchema(db);
  for (const sql of VOTE_SCHEMA_SQLS) {
    await db.prepare(sql).run();
  }
  ensuredVoteDbs.add(db);
}

function mapSuggestionRow(row) {
  if (!row) return null;
  return {
    id: String(row.id || ""),
    worldId: String(row.world_id || ""),
    roomId: String(row.room_id || ""),
    roomName: String(row.room_name || ""),
    title: String(row.title || ""),
    details: String(row.details || ""),
    authorHandle: String(row.author_handle || "guest"),
    authorUserId: row.author_user_id ? String(row.author_user_id) : null,
    status: String(row.status || "open"),
    priority: Number(row.priority || 0),
    mergedIntoId: row.merged_into_id ? String(row.merged_into_id) : null,
    votesCount: Number(row.votes_count || 0),
    adminNote: String(row.admin_note || ""),
    createdAt: String(row.created_at || ""),
    updatedAt: String(row.updated_at || ""),
  };
}

function tokenizeTitle(title) {
  const words = String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
  return Array.from(new Set(words));
}

function titleSimilarity(aTokens, bTokens, aNorm, bNorm) {
  if (aNorm && bNorm && aNorm === bNorm) return 1;
  if (aTokens.length === 0 || bTokens.length === 0) return 0;
  const setA = new Set(aTokens);
  let shared = 0;
  for (const tok of bTokens) {
    if (setA.has(tok)) shared += 1;
  }
  if (shared < 2) return 0;
  const union = new Set([...aTokens, ...bTokens]).size;
  return union > 0 ? shared / union : 0;
}

/**
 * Group open/prioritized suggestions into duplicate consolidation clusters.
 */
export function clusterSimilarSuggestions(items = []) {
  const sorted = [...(Array.isArray(items) ? items : [])]
    .map((it) => (it && typeof it.votes_count === "number" ? mapSuggestionRow(it) : it))
    .filter((it) => it && it.id && (it.status === "open" || it.status === "prioritized"))
    .sort((a, b) => {
      if ((b.priority || 0) !== (a.priority || 0)) return (b.priority || 0) - (a.priority || 0);
      if ((b.votesCount || 0) !== (a.votesCount || 0)) return (b.votesCount || 0) - (a.votesCount || 0);
      return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
    });

  const meta = sorted.map((item) => ({
    item,
    norm: String(item.title || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    tokens: tokenizeTitle(item.title),
  }));

  const assigned = new Set();
  const clusters = [];

  for (let i = 0; i < meta.length; i += 1) {
    const seed = meta[i];
    if (assigned.has(seed.item.id)) continue;
    const members = [seed.item];
    for (let j = i + 1; j < meta.length; j += 1) {
      const cand = meta[j];
      if (assigned.has(cand.item.id)) continue;
      if (titleSimilarity(seed.tokens, cand.tokens, seed.norm, cand.norm) >= 0.45) {
        members.push(cand.item);
      }
    }
    if (members.length >= 2) {
      for (const m of members) assigned.add(m.id);
      const totalVotes = members.reduce((sum, m) => sum + Number(m.votesCount || 0), 0);
      clusters.push({
        canonicalId: seed.item.id,
        canonicalTitle: seed.item.title,
        totalVotes,
        memberCount: members.length,
        duplicateIds: members.slice(1).map((m) => m.id),
        members,
      });
    }
  }

  return clusters;
}

async function resolveVoterKey(request, user, clientVoterId = "") {
  if (user?.id) {
    return `user:${String(user.id).trim()}`;
  }
  const ip =
    String(
      request.headers.get("cf-connecting-ip") ||
        request.headers.get("x-forwarded-for") ||
        "anon",
    )
      .split(",")[0]
      .trim() || "anon";
  const cleanClient = String(clientVoterId || "").trim().slice(0, 128);
  const ua = String(request.headers.get("user-agent") || "").slice(0, 120);
  const raw = cleanClient ? `client:${cleanClient}|ip:${ip}` : `ip:${ip}|ua:${ua}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  const hex = Array.from(new Uint8Array(digest))
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `anon:${hex}`;
}

async function requireVoteAdmin(request, env) {
  await ensureVoteSchema(env.DB);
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
        { ok: false, status: 403, code: "FORBIDDEN", error: "Admin access required." },
        403,
      ),
    };
  }
  return { user, errorResponse: null };
}

export async function handleListVotes(request, env) {
  if (!env?.DB) {
    return jsonResponse({ ok: false, status: 503, error: "D1 database not configured." }, 503);
  }
  await ensureVoteSchema(env.DB);

  const user = await getSessionUser(request, env);
  const url = new URL(request.url);
  const rawStatus = String(url.searchParams.get("status") || "active").trim().toLowerCase();
  const worldFilter = String(url.searchParams.get("world") || "").trim().slice(0, 80);
  const voterIdParam = String(url.searchParams.get("voterId") || "").trim().slice(0, 128);
  const limitRaw = Number.parseInt(url.searchParams.get("limit") || "50", 10);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 50;

  const where = [];
  const binds = [];
  if (rawStatus === "active") {
    where.push("status IN ('open', 'prioritized')");
  } else if (rawStatus !== "all" && VALID_STATUSES.has(rawStatus)) {
    where.push("status = ?");
    binds.push(rawStatus);
  }
  if (worldFilter) {
    where.push("world_id = ?");
    binds.push(worldFilter);
  }

  const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const listSql = `SELECT id, world_id, room_id, room_name, title, details, author_handle, author_user_id,
                          status, priority, merged_into_id, votes_count, admin_note, created_at, updated_at
                   FROM suggestions ${whereClause}
                   ORDER BY priority DESC, votes_count DESC, created_at DESC
                   LIMIT ?`;
  const rowsRes = await env.DB.prepare(listSql).bind(...binds, limit).all();
  const suggestions = (rowsRes?.results || []).map(mapSuggestionRow).filter(Boolean);

  const countRes = await env.DB.prepare(
    "SELECT status, COUNT(*) AS cnt FROM suggestions GROUP BY status",
  ).all();
  const counts = { open: 0, prioritized: 0, implemented: 0, ignored: 0, merged: 0, total: 0 };
  for (const r of countRes?.results || []) {
    const st = String(r.status || "");
    const c = Number(r.cnt || 0);
    if (Object.prototype.hasOwnProperty.call(counts, st)) {
      counts[st] = c;
    }
    counts.total += c;
  }

  const voterKey = await resolveVoterKey(request, user, voterIdParam);
  const votedRes = await env.DB.prepare(
    "SELECT suggestion_id FROM suggestion_votes WHERE voter_key = ?",
  )
    .bind(voterKey)
    .all();
  const votedIds = (votedRes?.results || []).map((r) => String(r.suggestion_id));

  const digestRow = await env.DB.prepare(
    "SELECT id, cadence, summary_json, created_at FROM suggestion_digests ORDER BY created_at DESC LIMIT 1",
  ).first();
  let latestDigest = null;
  if (digestRow?.summary_json) {
    try {
      latestDigest = {
        id: String(digestRow.id),
        cadence: String(digestRow.cadence),
        createdAt: String(digestRow.created_at),
        ...JSON.parse(digestRow.summary_json),
      };
    } catch {
      latestDigest = null;
    }
  }

  return jsonResponse({
    ok: true,
    status: 200,
    suggestions,
    votedIds,
    counts,
    latestDigest,
  });
}

export async function handleCreateVote(request, env) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  if (!env?.DB) {
    return jsonResponse({ ok: false, status: 503, error: "D1 database not configured." }, 503);
  }
  await ensureVoteSchema(env.DB);

  const user = await getSessionUser(request, env);
  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const title = typeof body.title === "string" ? body.title.trim().replace(/\s+/g, " ") : "";
  if (title.length < 3 || title.length > 140) {
    return jsonResponse(
      { ok: false, status: 400, error: "Suggestion title must be 3 to 140 characters." },
      400,
    );
  }
  const details = typeof body.details === "string" ? body.details.trim().slice(0, 1500) : "";
  const worldId = typeof body.worldId === "string" ? body.worldId.trim().slice(0, 80) : "";
  const roomId = typeof body.roomId === "string" ? body.roomId.trim().slice(0, 80) : "";
  const roomName = typeof body.roomName === "string" ? body.roomName.trim().slice(0, 120) : "";
  const clientVoterId = typeof body.voterId === "string" ? body.voterId.trim().slice(0, 128) : "";

  const voterKey = await resolveVoterKey(request, user, clientVoterId);
  const rate = await checkEdgeRateLimit(env, "RL_VOTES", `vote-create:${voterKey}`, 20, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Suggestion submission rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }

  const id = `sug_${crypto.randomUUID()}`;
  const authorHandle = user?.handle ? String(user.handle) : "guest";
  const authorUserId = user?.id ? String(user.id) : null;

  await env.DB.prepare(
    `INSERT INTO suggestions (id, world_id, room_id, room_name, title, details, author_handle, author_user_id, status, priority, votes_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', 0, 1)`,
  )
    .bind(id, worldId, roomId, roomName, title, details, authorHandle, authorUserId)
    .run();

  await env.DB.prepare(
    "INSERT OR IGNORE INTO suggestion_votes (suggestion_id, voter_key) VALUES (?, ?)",
  )
    .bind(id, voterKey)
    .run();

  const row = await env.DB.prepare(
    `SELECT id, world_id, room_id, room_name, title, details, author_handle, author_user_id,
            status, priority, merged_into_id, votes_count, admin_note, created_at, updated_at
     FROM suggestions WHERE id = ?`,
  )
    .bind(id)
    .first();

  return jsonResponse(
    {
      ok: true,
      status: 201,
      voted: true,
      suggestion: mapSuggestionRow(row),
    },
    201,
  );
}

export async function handleUpvoteSuggestion(request, env, rawId) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  if (!env?.DB) {
    return jsonResponse({ ok: false, status: 503, error: "D1 database not configured." }, 503);
  }
  await ensureVoteSchema(env.DB);

  const user = await getSessionUser(request, env);
  const body = (await readJsonBody(request)) || {};
  const clientVoterId = typeof body.voterId === "string" ? body.voterId.trim().slice(0, 128) : "";
  const voterKey = await resolveVoterKey(request, user, clientVoterId);

  const rate = await checkEdgeRateLimit(env, "RL_VOTES", `vote-up:${voterKey}`, 60, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Vote toggle rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }

  let targetId = String(rawId || "").trim();
  let sug = await env.DB.prepare("SELECT id, status, merged_into_id FROM suggestions WHERE id = ?")
    .bind(targetId)
    .first();
  if (!sug) {
    return jsonResponse({ ok: false, status: 404, error: "Suggestion not found." }, 404);
  }
  if (sug.status === "merged" && sug.merged_into_id) {
    targetId = String(sug.merged_into_id);
    sug = await env.DB.prepare("SELECT id, status FROM suggestions WHERE id = ?").bind(targetId).first();
    if (!sug) {
      return jsonResponse({ ok: false, status: 404, error: "Canonical suggestion not found." }, 404);
    }
  }

  const existingVote = await env.DB.prepare(
    "SELECT 1 AS ok FROM suggestion_votes WHERE suggestion_id = ? AND voter_key = ?",
  )
    .bind(targetId, voterKey)
    .first();

  let voted;
  if (existingVote) {
    await env.DB.prepare(
      "DELETE FROM suggestion_votes WHERE suggestion_id = ? AND voter_key = ?",
    )
      .bind(targetId, voterKey)
      .run();
    voted = false;
  } else {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO suggestion_votes (suggestion_id, voter_key) VALUES (?, ?)",
    )
      .bind(targetId, voterKey)
      .run();
    voted = true;
  }

  const countRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM suggestion_votes WHERE suggestion_id = ?",
  )
    .bind(targetId)
    .first();
  const nextCount = Number(countRow?.cnt || 0);
  await env.DB.prepare(
    "UPDATE suggestions SET votes_count = ?, updated_at = datetime('now') WHERE id = ?",
  )
    .bind(nextCount, targetId)
    .run();

  const updated = await env.DB.prepare(
    `SELECT id, world_id, room_id, room_name, title, details, author_handle, author_user_id,
            status, priority, merged_into_id, votes_count, admin_note, created_at, updated_at
     FROM suggestions WHERE id = ?`,
  )
    .bind(targetId)
    .first();

  return jsonResponse({
    ok: true,
    status: 200,
    voted,
    suggestion: mapSuggestionRow(updated),
  });
}

export async function handleAdminUpdateVote(request, env, rawId) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const { errorResponse } = await requireVoteAdmin(request, env);
  if (errorResponse) return errorResponse;

  const suggestionId = String(rawId || "").trim();
  const existing = await env.DB.prepare(
    `SELECT id, world_id, room_id, room_name, title, details, author_handle, author_user_id,
            status, priority, merged_into_id, votes_count, admin_note, created_at, updated_at
     FROM suggestions WHERE id = ?`,
  )
    .bind(suggestionId)
    .first();
  if (!existing) {
    return jsonResponse({ ok: false, status: 404, error: "Suggestion not found." }, 404);
  }

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const mergedIntoId =
    typeof body.mergedIntoId === "string" ? body.mergedIntoId.trim() : "";

  if (mergedIntoId) {
    if (mergedIntoId === suggestionId) {
      return jsonResponse({ ok: false, status: 400, error: "Cannot merge a suggestion into itself." }, 400);
    }
    const targetRow = await env.DB.prepare("SELECT id, status FROM suggestions WHERE id = ?")
      .bind(mergedIntoId)
      .first();
    if (!targetRow) {
      return jsonResponse({ ok: false, status: 404, error: "Target suggestion not found." }, 404);
    }
    await env.DB.prepare(
      `INSERT OR IGNORE INTO suggestion_votes (suggestion_id, voter_key, created_at)
       SELECT ?, voter_key, created_at FROM suggestion_votes WHERE suggestion_id = ?`,
    )
      .bind(mergedIntoId, suggestionId)
      .run();

    const targetVotesRow = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM suggestion_votes WHERE suggestion_id = ?",
    )
      .bind(mergedIntoId)
      .first();
    const targetCount = Number(targetVotesRow?.cnt || 0);
    await env.DB.prepare(
      "UPDATE suggestions SET votes_count = ?, updated_at = datetime('now') WHERE id = ?",
    )
      .bind(targetCount, mergedIntoId)
      .run();

    const noteText =
      typeof body.adminNote === "string"
        ? body.adminNote.trim().slice(0, 500)
        : existing.admin_note || `Consolidated into ${mergedIntoId}`;
    await env.DB.prepare(
      `UPDATE suggestions
       SET status = 'merged', merged_into_id = ?, admin_note = ?, updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(mergedIntoId, noteText, suggestionId)
      .run();

    const updatedSource = await env.DB.prepare(
      `SELECT id, world_id, room_id, room_name, title, details, author_handle, author_user_id,
              status, priority, merged_into_id, votes_count, admin_note, created_at, updated_at
       FROM suggestions WHERE id = ?`,
    )
      .bind(suggestionId)
      .first();
    const updatedTarget = await env.DB.prepare(
      `SELECT id, world_id, room_id, room_name, title, details, author_handle, author_user_id,
              status, priority, merged_into_id, votes_count, admin_note, created_at, updated_at
       FROM suggestions WHERE id = ?`,
    )
      .bind(mergedIntoId)
      .first();

    return jsonResponse({
      ok: true,
      status: 200,
      suggestion: mapSuggestionRow(updatedSource),
      mergedInto: mapSuggestionRow(updatedTarget),
    });
  }

  let nextStatus = String(existing.status);
  if (typeof body.status === "string" && body.status.trim()) {
    const candidate = body.status.trim().toLowerCase();
    if (!VALID_STATUSES.has(candidate) || candidate === "merged") {
      return jsonResponse({ ok: false, status: 400, error: "Invalid suggestion status." }, 400);
    }
    nextStatus = candidate;
  }

  let nextPriority = Number(existing.priority || 0);
  if (body.priority !== undefined) {
    const parsedPrio = Number(body.priority);
    if (!Number.isFinite(parsedPrio)) {
      return jsonResponse({ ok: false, status: 400, error: "Invalid priority value." }, 400);
    }
    nextPriority = Math.max(0, Math.min(100, Math.round(parsedPrio)));
  } else if (nextStatus === "prioritized" && nextPriority < 10) {
    nextPriority = 10;
  }

  const nextNote =
    typeof body.adminNote === "string"
      ? body.adminNote.trim().slice(0, 500)
      : String(existing.admin_note || "");

  await env.DB.prepare(
    `UPDATE suggestions
     SET status = ?, priority = ?, admin_note = ?, updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(nextStatus, nextPriority, nextNote, suggestionId)
    .run();

  const updated = await env.DB.prepare(
    `SELECT id, world_id, room_id, room_name, title, details, author_handle, author_user_id,
            status, priority, merged_into_id, votes_count, admin_note, created_at, updated_at
     FROM suggestions WHERE id = ?`,
  )
    .bind(suggestionId)
    .first();

  return jsonResponse({
    ok: true,
    status: 200,
    suggestion: mapSuggestionRow(updated),
  });
}

export async function buildAndStoreVoteDigest(env, cadence = "manual") {
  await ensureVoteSchema(env.DB);
  const safeCadence = VALID_CADENCES.has(cadence) ? cadence : "manual";

  const activeRes = await env.DB.prepare(
    `SELECT id, world_id, room_id, room_name, title, details, author_handle, author_user_id,
            status, priority, merged_into_id, votes_count, admin_note, created_at, updated_at
     FROM suggestions
     WHERE status IN ('open', 'prioritized')
     ORDER BY priority DESC, votes_count DESC, created_at DESC`,
  ).all();
  const activeItems = (activeRes?.results || []).map(mapSuggestionRow).filter(Boolean);
  const clusters = clusterSimilarSuggestions(activeItems);

  const countRes = await env.DB.prepare(
    "SELECT status, COUNT(*) AS cnt FROM suggestions GROUP BY status",
  ).all();
  const countsByStatus = { open: 0, prioritized: 0, implemented: 0, ignored: 0, merged: 0 };
  for (const r of countRes?.results || []) {
    const st = String(r.status || "");
    if (Object.prototype.hasOwnProperty.call(countsByStatus, st)) {
      countsByStatus[st] = Number(r.cnt || 0);
    }
  }

  const byWorld = {};
  for (const item of activeItems) {
    const wid = item.worldId || "global";
    byWorld[wid] = (byWorld[wid] || 0) + 1;
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    activeCount: activeItems.length,
    countsByStatus,
    byWorld,
    duplicateClusterCount: clusters.length,
    clusters: clusters.map((c) => ({
      canonicalId: c.canonicalId,
      canonicalTitle: c.canonicalTitle,
      totalVotes: c.totalVotes,
      memberCount: c.memberCount,
      duplicateIds: c.duplicateIds,
    })),
    topSuggestions: activeItems.slice(0, 15).map((s) => ({
      id: s.id,
      title: s.title,
      worldId: s.worldId,
      roomName: s.roomName,
      status: s.status,
      priority: s.priority,
      votesCount: s.votesCount,
    })),
  };

  const digestId = `dig_${crypto.randomUUID()}`;
  await env.DB.prepare(
    "INSERT INTO suggestion_digests (id, cadence, summary_json) VALUES (?, ?, ?)",
  )
    .bind(digestId, safeCadence, JSON.stringify(summary))
    .run();

  const row = await env.DB.prepare(
    "SELECT id, cadence, created_at FROM suggestion_digests WHERE id = ?",
  )
    .bind(digestId)
    .first();

  return {
    id: String(row?.id || digestId),
    cadence: String(row?.cadence || safeCadence),
    createdAt: String(row?.created_at || summary.generatedAt),
    ...summary,
  };
}

export async function handleAdminConsolidateVotes(request, env) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const { errorResponse } = await requireVoteAdmin(request, env);
  if (errorResponse) return errorResponse;

  const body = (await readJsonBody(request)) || {};
  const cadence = typeof body.cadence === "string" && VALID_CADENCES.has(body.cadence)
    ? body.cadence
    : "manual";
  const digest = await buildAndStoreVoteDigest(env, cadence);
  return jsonResponse({
    ok: true,
    status: 200,
    digest,
  });
}

export async function handleAdminListVoteDigests(request, env) {
  const { errorResponse } = await requireVoteAdmin(request, env);
  if (errorResponse) return errorResponse;

  const res = await env.DB.prepare(
    "SELECT id, cadence, summary_json, created_at FROM suggestion_digests ORDER BY created_at DESC LIMIT 20",
  ).all();
  const digests = [];
  for (const r of res?.results || []) {
    try {
      digests.push({
        id: String(r.id),
        cadence: String(r.cadence),
        createdAt: String(r.created_at),
        ...JSON.parse(r.summary_json),
      });
    } catch {
      // Skip malformed row
    }
  }
  return jsonResponse({
    ok: true,
    status: 200,
    digests,
  });
}

export async function runScheduledVoteDigest(env, cadence = "hourly") {
  if (!env?.DB) return null;
  await ensureVoteSchema(env.DB);
  const activeRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt, MAX(updated_at) AS latest_update FROM suggestions WHERE status IN ('open', 'prioritized')",
  ).first();
  const activeCount = Number(activeRow?.cnt || 0);
  if (activeCount === 0) {
    return null;
  }
  const latestDigest = await env.DB.prepare(
    "SELECT created_at FROM suggestion_digests ORDER BY created_at DESC LIMIT 1",
  ).first();
  if (!latestDigest?.created_at) {
    return buildAndStoreVoteDigest(env, cadence);
  }
  const latestSug = String(activeRow?.latest_update || "");
  if (latestSug && latestSug > String(latestDigest.created_at)) {
    return buildAndStoreVoteDigest(env, cadence);
  }
  return null;
}
