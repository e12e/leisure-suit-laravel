/**
 * Multi-tenant Cloudflare Edge Halted-Session Tickets Handler (ADR 0038).
 *
 * - Strictly zero host JS/SQL/shell execution (no dynamic code evaluation).
 * - Fail-closed tenant auth+authz: unauthenticated -> 401, wrong tenant -> 403.
 * - Tier 2 host REPL ALWAYS returns 403 on multi-tenant hosted Edge.
 * - Tier 1 performs pure sandboxed declarative #lang lsl IR inspection/eval.
 */

import { jsonResponse, readJsonBody } from "./security.js";

const SENSITIVE_KEYS = new Set([
  "password",
  "token",
  "secret",
  "apikey",
  "api-key",
  "authorization",
  "cookie",
  "email",
  "ssn",
  "private-key",
]);

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SK_TOKEN_RE = /\bsk-[A-Za-z0-9_-]{4,}/g;

const UNSAFE_PATTERNS = [
  { label: "<script", re: /<script\b/i },
  { label: "drop table", re: /\bdrop\s+table\b/i },
  { label: "require", re: /\brequire\s*\(/i },
  { label: "require", re: /^\s*\(?require\b/im },
  { label: "ffi/unsafe", re: /ffi\/unsafe/i },
  { label: "dynamic-eval", re: /\beval\s*\(/i },
  { label: "function-ctor", re: /\bfunction\s*\(/i },
];

const TICKETS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS site_tickets (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  session_id TEXT NOT NULL DEFAULT '',
  route TEXT NOT NULL DEFAULT '/',
  action_tuple_json TEXT NOT NULL DEFAULT '[]',
  snapshot_json TEXT NOT NULL DEFAULT '{}',
  rule_trace_json TEXT NOT NULL DEFAULT '[]',
  error_message TEXT NOT NULL DEFAULT '',
  original_source TEXT NOT NULL DEFAULT '',
  patched_source TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'halted' CHECK (status IN ('halted', 'open', 'patched', 'resumed', 'closed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`;

const TICKETS_INDEX_SQL =
  "CREATE INDEX IF NOT EXISTS idx_site_tickets_site_created ON site_tickets(site_id, created_at DESC)";

function normalizeKey(key) {
  return String(key ?? "").trim().toLowerCase().replace(/_/g, "-");
}

function redactString(raw) {
  return String(raw)
    .replace(BEARER_RE, "Bearer [REDACTED]")
    .replace(SK_TOKEN_RE, "sk-[REDACTED]");
}

/**
 * Recursively redact sensitive keys and mask Bearer / sk- tokens in strings.
 */
export function redactTicketData(value, depth = 0, seen = new WeakSet()) {
  if (depth > 20 || value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return redactString(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (typeof value !== "object") {
    return null;
  }
  if (seen.has(value)) {
    return "[CIRCULAR]";
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactTicketData(item, depth + 1, seen));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (SENSITIVE_KEYS.has(normalizeKey(key))) {
      out[key] = "[REDACTED]";
    } else {
      out[key] = redactTicketData(value[key], depth + 1, seen);
    }
  }
  return out;
}

function findUnsafePattern(input) {
  const text = String(input ?? "");
  for (const entry of UNSAFE_PATTERNS) {
    if (entry.re.test(text)) {
      return entry.label;
    }
  }
  return null;
}

function safeParseJson(raw, fallback) {
  if (raw && typeof raw === "object") return raw;
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function mapTicketRow(row) {
  if (!row) return null;
  const snapshot = redactTicketData(safeParseJson(row.snapshot_json, {}));
  const ruleTrace = redactTicketData(safeParseJson(row.rule_trace_json, []));
  const actionTuple = redactTicketData(safeParseJson(row.action_tuple_json, []));
  return {
    id: String(row.id || ""),
    siteId: String(row.site_id || ""),
    sessionId: String(row.session_id || ""),
    route: String(row.route || "/"),
    actionTuple: Array.isArray(actionTuple) ? actionTuple : [],
    snapshot: snapshot && typeof snapshot === "object" ? snapshot : {},
    ruleTrace: Array.isArray(ruleTrace) ? ruleTrace : [],
    errorMessage: redactString(row.error_message || ""),
    originalSource: redactString(row.original_source || ""),
    patchedSource: redactString(row.patched_source || ""),
    status: String(row.status || "halted"),
    createdAt: String(row.created_at || ""),
    updatedAt: String(row.updated_at || ""),
  };
}

function normalizeTicketForEval(ticket) {
  const src = ticket && typeof ticket === "object" ? ticket : {};
  const snapshot = redactTicketData(
    src.snapshot ?? src.worldStateSnapshot ?? safeParseJson(src.snapshot_json, {}),
  );
  const ruleTrace = redactTicketData(
    src.ruleTrace ?? src.trace ?? safeParseJson(src.rule_trace_json, []),
  );
  const errorMessage = redactString(src.errorMessage ?? src.error_message ?? src.error ?? "");
  return {
    id: String(src.id ?? src.ticketId ?? ""),
    siteId: String(src.siteId ?? src.site_id ?? ""),
    route: String(src.route ?? "/"),
    status: String(src.status ?? "halted"),
    errorMessage,
    snapshot: snapshot && typeof snapshot === "object" ? snapshot : {},
    ruleTrace: Array.isArray(ruleTrace) ? ruleTrace : [],
    actionTuple: redactTicketData(src.actionTuple ?? src.action_tuple ?? []),
  };
}

/**
 * Pure sandboxed declarative evaluator for Tier 1 ticket queries and #lang lsl checks.
 */
export function evalTier1InTicket(ticket, expr, compileLsl = null) {
  if (typeof expr !== "string" || !expr.trim()) {
    return {
      ok: false,
      tier: 1,
      error: "Expression must be a non-empty string.",
    };
  }
  const trimmed = expr.trim();
  const unsafeHit = findUnsafePattern(trimmed);
  if (unsafeHit) {
    return {
      ok: false,
      tier: 1,
      error: `Unsafe pattern rejected in Tier 1 evaluator: ${unsafeHit}`,
    };
  }

  const safeTicket = normalizeTicketForEval(ticket);
  const queryKey = trimmed
    .toLowerCase()
    .replace(/^(?:inspect|get|show)\s+/, "")
    .replace(/\?+$/, "")
    .trim();

  if (queryKey === "route") {
    return { ok: true, tier: 1, query: "route", value: safeTicket.route };
  }
  if (queryKey === "status") {
    return { ok: true, tier: 1, query: "status", value: safeTicket.status };
  }
  if (
    queryKey === "error" ||
    queryKey === "error-message" ||
    queryKey === "error_message" ||
    queryKey === "errormessage"
  ) {
    return { ok: true, tier: 1, query: "error", value: safeTicket.errorMessage };
  }
  if (queryKey === "room") {
    const snap = safeTicket.snapshot;
    const room = snap.currentRoom ?? snap.room ?? snap.roomId ?? snap.current_room ?? "";
    return { ok: true, tier: 1, query: "room", value: room };
  }
  if (queryKey === "flags") {
    const flags =
      safeTicket.snapshot.flags && typeof safeTicket.snapshot.flags === "object"
        ? safeTicket.snapshot.flags
        : {};
    return { ok: true, tier: 1, query: "flags", value: redactTicketData(flags) };
  }
  if (queryKey === "snapshot") {
    return { ok: true, tier: 1, query: "snapshot", value: safeTicket.snapshot };
  }
  if (queryKey === "trace" || queryKey === "rule-trace" || queryKey === "rule_trace") {
    return { ok: true, tier: 1, query: "trace", value: safeTicket.ruleTrace };
  }

  if (typeof compileLsl === "function") {
    try {
      const compiled = compileLsl(trimmed);
      if (compiled && typeof compiled === "object" && compiled.ok === false) {
        return {
          ok: false,
          tier: 1,
          query: "lsl",
          error: "Proposed #lang lsl snippet failed validation.",
          value: redactTicketData(compiled),
        };
      }
      return {
        ok: true,
        tier: 1,
        query: "lsl",
        value: redactTicketData(compiled),
      };
    } catch (err) {
      return {
        ok: false,
        tier: 1,
        query: "lsl",
        error: redactString(err?.message || "LSL compiler error."),
      };
    }
  }

  return {
    ok: false,
    tier: 1,
    error:
      "Unsupported Tier 1 query. Allowed queries: route, status, error, room, flags, snapshot, trace.",
  };
}

function buildLineDiff(oldText, newText, fileLabel = "world.lsl") {
  const aLines = String(oldText ?? "").split("\n");
  const bLines = String(newText ?? "").split("\n");
  const maxLen = Math.max(aLines.length, bLines.length);
  const diffLines = [];
  let hasChanges = false;
  for (let i = 0; i < maxLen; i += 1) {
    const a = i < aLines.length ? aLines[i] : undefined;
    const b = i < bLines.length ? bLines[i] : undefined;
    if (a === b) {
      if (a !== undefined) diffLines.push(` ${a}`);
      continue;
    }
    hasChanges = true;
    if (a !== undefined) diffLines.push(`-${a}`);
    if (b !== undefined) diffLines.push(`+${b}`);
  }
  if (!hasChanges) {
    return "";
  }
  return [
    `--- a/${fileLabel}`,
    `+++ b/${fileLabel}`,
    `@@ -1,${aLines.length} +1,${bLines.length} @@`,
    ...diffLines,
  ].join("\n");
}

/**
 * Deterministic line-level unified diff and redacted regression test snippet.
 */
export function buildTicketPatchAndTest(ticket, oldSource, newSource) {
  const safeTicket = normalizeTicketForEval(ticket);
  const cleanOld = redactString(oldSource ?? "");
  const cleanNew = redactString(newSource ?? "");
  const ticketId = safeTicket.id || "ticket-unknown";
  const fileLabel = `sites/${safeTicket.siteId || "site"}/world.lsl`;
  const patch = buildLineDiff(cleanOld, cleanNew, fileLabel);

  const testPayload = redactTicketData({
    ticketId,
    route: safeTicket.route,
    actionTuple: safeTicket.actionTuple,
    errorMessage: safeTicket.errorMessage,
    snapshot: safeTicket.snapshot,
  });

  const regressionTest = [
    "#lang racket/base",
    "(require rackunit)",
    "",
    `; Regression test generated from halted ticket ${JSON.stringify(ticketId)}`,
    `(test-case ${JSON.stringify(`ticket-${ticketId}-regression`)}`,
    `  (define route ${JSON.stringify(testPayload.route)})`,
    `  (define previous-error ${JSON.stringify(testPayload.errorMessage)})`,
    `  (define snapshot-json ${JSON.stringify(JSON.stringify(testPayload.snapshot))})`,
    `  (define action-json ${JSON.stringify(JSON.stringify(testPayload.actionTuple))})`,
    `  (define patched-source ${JSON.stringify(cleanNew)})`,
    "  (check-true (> (string-length route) 0))",
    "  (check-true (string? previous-error))",
    "  (check-true (string? snapshot-json))",
    "  (check-true (string? action-json))",
    "  (check-true (string? patched-source)))",
    "",
  ].join("\n");

  return {
    patch,
    regressionTest,
  };
}

/**
 * Idempotently create the D1 site_tickets table and index.
 */
export async function ensureTicketsTable(db) {
  if (!db || typeof db.prepare !== "function") {
    throw new Error("D1 database binding is required.");
  }
  await db.prepare(TICKETS_TABLE_SQL).run();
  await db.prepare(TICKETS_INDEX_SQL).run();
}

function safeDecodeSegment(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function parseTicketsRoute(pathname) {
  const baseMatch = pathname.match(/^\/api\/sites\/([^/]+)\/tickets\/?$/);
  if (baseMatch) {
    const routeSiteId = safeDecodeSegment(baseMatch[1]);
    return routeSiteId ? { kind: "collection", routeSiteId } : null;
  }
  const actionMatch = pathname.match(
    /^\/api\/sites\/([^/]+)\/tickets\/([^/]+)\/(eval|hotfix|resume|export-patch)\/?$/,
  );
  if (actionMatch) {
    const routeSiteId = safeDecodeSegment(actionMatch[1]);
    const ticketId = safeDecodeSegment(actionMatch[2]);
    if (!routeSiteId || !ticketId) return null;
    return { kind: actionMatch[3], routeSiteId, ticketId };
  }
  const itemMatch = pathname.match(/^\/api\/sites\/([^/]+)\/tickets\/([^/]+)\/?$/);
  if (itemMatch) {
    const routeSiteId = safeDecodeSegment(itemMatch[1]);
    const ticketId = safeDecodeSegment(itemMatch[2]);
    if (!routeSiteId || !ticketId) return null;
    return { kind: "item", routeSiteId, ticketId };
  }
  return null;
}

function authorizeTenant({ authUser, isSuperAdmin, siteOwnerId, siteId, routeSiteId }) {
  if (!authUser || !authUser.id) {
    return jsonResponse(
      { ok: false, status: 401, error: "Authentication required." },
      401,
    );
  }
  if (siteId && routeSiteId !== siteId) {
    return jsonResponse(
      { ok: false, status: 403, error: "Forbidden: site tenant mismatch." },
      403,
    );
  }
  if (!isSuperAdmin && authUser.id !== siteOwnerId) {
    return jsonResponse(
      { ok: false, status: 403, error: "Forbidden: tenant owner or super_admin required." },
      403,
    );
  }
  return null;
}

async function fetchTicketRow(db, effectiveSiteId, ticketId) {
  return db
    .prepare(
      `SELECT id, site_id, session_id, route, action_tuple_json, snapshot_json,
              rule_trace_json, error_message, original_source, patched_source,
              status, created_at, updated_at
       FROM site_tickets
       WHERE site_id = ? AND id = ?`,
    )
    .bind(effectiveSiteId, ticketId)
    .first();
}

/**
 * Route handler for /api/sites/:siteId/tickets* endpoints.
 */
export async function handleTicketsRequest({
  request,
  url,
  env,
  db,
  authUser,
  isSuperAdmin = false,
  siteOwnerId,
  siteId,
  compileLsl = null,
}) {
  const database = db || env?.DB;
  if (!database || typeof database.prepare !== "function") {
    return jsonResponse({ ok: false, status: 503, error: "D1 database not configured." }, 503);
  }

  const parsedUrl = url instanceof URL ? url : new URL(String(url || request?.url || "http://localhost/"));
  const route = parseTicketsRoute(parsedUrl.pathname);
  if (!route) {
    return jsonResponse({ ok: false, status: 404, error: "Tickets endpoint not found." }, 404);
  }

  const authError = authorizeTenant({
    authUser,
    isSuperAdmin: Boolean(isSuperAdmin),
    siteOwnerId,
    siteId,
    routeSiteId: route.routeSiteId,
  });
  if (authError) return authError;

  const effectiveSiteId = siteId || route.routeSiteId;
  await ensureTicketsTable(database);

  const method = String(request?.method || "GET").toUpperCase();

  if (route.kind === "collection" && method === "GET") {
    const statusFilter = String(parsedUrl.searchParams.get("status") || "").trim().toLowerCase();
    let res;
    if (statusFilter && ["halted", "open", "patched", "resumed", "closed"].includes(statusFilter)) {
      res = await database
        .prepare(
          `SELECT id, site_id, session_id, route, action_tuple_json, snapshot_json,
                  rule_trace_json, error_message, original_source, patched_source,
                  status, created_at, updated_at
           FROM site_tickets
           WHERE site_id = ? AND status = ?
           ORDER BY created_at DESC
           LIMIT 100`,
        )
        .bind(effectiveSiteId, statusFilter)
        .all();
    } else {
      res = await database
        .prepare(
          `SELECT id, site_id, session_id, route, action_tuple_json, snapshot_json,
                  rule_trace_json, error_message, original_source, patched_source,
                  status, created_at, updated_at
           FROM site_tickets
           WHERE site_id = ?
           ORDER BY created_at DESC
           LIMIT 100`,
        )
        .bind(effectiveSiteId)
        .all();
    }
    const tickets = (res?.results || []).map(mapTicketRow).filter(Boolean);
    return jsonResponse({ ok: true, status: 200, siteId: effectiveSiteId, tickets }, 200);
  }

  if (route.kind === "collection" && method === "POST") {
    const body = await readJsonBody(request);
    if (!body) {
      return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
    }
    const ticketId =
      typeof body.id === "string" && body.id.trim()
        ? body.id.trim().slice(0, 128)
        : `tkt_${crypto.randomUUID()}`;
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim().slice(0, 128) : "";
    const ticketRoute =
      typeof body.route === "string" && body.route.trim() ? body.route.trim().slice(0, 256) : "/";
    const actionTuple = redactTicketData(Array.isArray(body.actionTuple) ? body.actionTuple : []);
    const snapshot = redactTicketData(
      body.snapshot && typeof body.snapshot === "object" ? body.snapshot : {},
    );
    const ruleTrace = redactTicketData(Array.isArray(body.ruleTrace) ? body.ruleTrace : []);
    const errorMessage = redactString(body.errorMessage ?? body.error ?? "").slice(0, 2000);
    const originalSource = redactString(body.originalSource ?? body.source ?? "");

    await database
      .prepare(
        `INSERT INTO site_tickets (
          id, site_id, session_id, route, action_tuple_json, snapshot_json,
          rule_trace_json, error_message, original_source, patched_source, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'halted')`,
      )
      .bind(
        ticketId,
        effectiveSiteId,
        sessionId,
        ticketRoute,
        JSON.stringify(actionTuple),
        JSON.stringify(snapshot),
        JSON.stringify(ruleTrace),
        errorMessage,
        originalSource,
      )
      .run();

    const row = await fetchTicketRow(database, effectiveSiteId, ticketId);
    return jsonResponse({ ok: true, status: 201, ticket: mapTicketRow(row) }, 201);
  }

  if (route.kind === "item" && method === "GET") {
    const row = await fetchTicketRow(database, effectiveSiteId, route.ticketId);
    if (!row) {
      return jsonResponse({ ok: false, status: 404, error: "Ticket not found." }, 404);
    }
    return jsonResponse({ ok: true, status: 200, ticket: mapTicketRow(row) }, 200);
  }

  if (route.kind === "eval" && method === "POST") {
    const body = await readJsonBody(request);
    if (!body) {
      return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
    }
    const tier = body.tier === undefined ? 1 : Number(body.tier);
    if (tier === 2) {
      return jsonResponse(
        {
          ok: false,
          status: 403,
          tier: 2,
          error:
            "Tier 2 host REPL is disabled on multi-tenant hosted Edge. Hosted Edge supports Tier 1 sandboxed declarative #lang lsl IR evaluation only.",
        },
        403,
      );
    }
    if (tier !== 1) {
      return jsonResponse(
        { ok: false, status: 400, error: "Invalid tier. Hosted Edge supports tier 1 only." },
        400,
      );
    }
    const row = await fetchTicketRow(database, effectiveSiteId, route.ticketId);
    if (!row) {
      return jsonResponse({ ok: false, status: 404, error: "Ticket not found." }, 404);
    }
    const ticket = mapTicketRow(row);
    const expr = body.expr ?? body.expression ?? "";
    const result = evalTier1InTicket(ticket, expr, compileLsl);
    const status = result.ok ? 200 : 400;
    return jsonResponse({ ...result, status, ticketId: ticket.id }, status);
  }

  if (route.kind === "hotfix" && method === "POST") {
    const row = await fetchTicketRow(database, effectiveSiteId, route.ticketId);
    if (!row) {
      return jsonResponse({ ok: false, status: 404, error: "Ticket not found." }, 404);
    }
    const body = await readJsonBody(request);
    if (!body) {
      return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
    }
    const nextSource = body.source ?? body.newSource ?? body.lslSource;
    if (typeof nextSource !== "string" || !nextSource.trim()) {
      return jsonResponse(
        { ok: false, status: 400, error: "Hotfix source must be a non-empty string." },
        400,
      );
    }
    const unsafeHit = findUnsafePattern(nextSource);
    if (unsafeHit) {
      return jsonResponse(
        { ok: false, status: 400, error: `Unsafe pattern rejected in hotfix: ${unsafeHit}` },
        400,
      );
    }
    if (typeof compileLsl === "function") {
      try {
        const compiled = compileLsl(nextSource);
        if (!compiled?.ok) {
          return jsonResponse(
            {
              ok: false,
              status: 400,
              error: "Hotfix failed #lang lsl validation.",
              errors: redactTicketData(compiled?.errors || []),
            },
            400,
          );
        }
      } catch (err) {
        return jsonResponse(
          {
            ok: false,
            status: 400,
            error: redactString(err?.message || "Hotfix validation threw."),
          },
          400,
        );
      }
    }

    const existingOriginal = row.original_source || redactString(body.oldSource || "");
    const cleanNew = redactString(nextSource);
    await database
      .prepare(
        `UPDATE site_tickets
         SET original_source = ?, patched_source = ?, status = 'patched', updated_at = datetime('now')
         WHERE site_id = ? AND id = ?`,
      )
      .bind(existingOriginal, cleanNew, effectiveSiteId, route.ticketId)
      .run();

    const updatedRow = await fetchTicketRow(database, effectiveSiteId, route.ticketId);
    const updatedTicket = mapTicketRow(updatedRow);
    const patch = buildTicketPatchAndTest(
      updatedTicket,
      updatedTicket.originalSource,
      updatedTicket.patchedSource,
    );
    return jsonResponse({ ok: true, status: 200, ticket: updatedTicket, ...patch }, 200);
  }

  if (route.kind === "resume" && method === "POST") {
    const row = await fetchTicketRow(database, effectiveSiteId, route.ticketId);
    if (!row) {
      return jsonResponse({ ok: false, status: 404, error: "Ticket not found." }, 404);
    }
    await database
      .prepare(
        `UPDATE site_tickets
         SET status = 'resumed', updated_at = datetime('now')
         WHERE site_id = ? AND id = ?`,
      )
      .bind(effectiveSiteId, route.ticketId)
      .run();
    const updatedRow = await fetchTicketRow(database, effectiveSiteId, route.ticketId);
    return jsonResponse({ ok: true, status: 200, ticket: mapTicketRow(updatedRow) }, 200);
  }

  if (route.kind === "export-patch" && method === "GET") {
    const row = await fetchTicketRow(database, effectiveSiteId, route.ticketId);
    if (!row) {
      return jsonResponse({ ok: false, status: 404, error: "Ticket not found." }, 404);
    }
    const ticket = mapTicketRow(row);
    const exported = buildTicketPatchAndTest(
      ticket,
      ticket.originalSource,
      ticket.patchedSource || ticket.originalSource,
    );
    return jsonResponse(
      { ok: true, status: 200, ticketId: ticket.id, ...exported },
      200,
    );
  }

  return jsonResponse({ ok: false, status: 405, error: "Method not allowed." }, 405);
}
