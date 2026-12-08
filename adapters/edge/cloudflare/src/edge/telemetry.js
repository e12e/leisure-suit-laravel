/**
 * Edge Request Telemetry, Metrics Aggregation & Scrubbed Log Viewer (/api/admin/metrics, /api/admin/logs).
 * - Always fails open: telemetry outages or unconfigured Postgres never break responses.
 * - Strictly scrubs secret query parameters, credentials, API keys, emails, cookies, and raw IPs.
 * - Preserves ADR 0017: zero hardcoded showcase worldIds, room IDs, or entity IDs.
 */

import { ensureTrackCSchema, getSessionUser } from "./auth.js";
import { jsonResponse, scrubSecrets } from "./security.js";

const MAX_RING_ENTRIES = 500;
const MAX_PATH_LENGTH = 512;
const MAX_ERROR_MESSAGE_LENGTH = 500;

const SECRET_QUERY_KEY_RE =
  /^(?:token|key|secret|code|auth|password|pass|passwd|api_?key|access_?token|refresh_?token|magic_?token|session|session_?token|client_?secret|sig|signature)$/i;
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const HEADER_SECRET_RE = /\b(authorization|cookie|set-cookie|x-api-key)\s*[:=]\s*[^\r\n;]+/gi;
const EMBEDDED_QUERY_SECRET_RE =
  /([?&](?:token|key|secret|code|auth|password|pass|passwd|api_?key|access_?token|refresh_?token|magic_?token|session|sig|signature)=)[^&#\s]+/gi;
const EXTRA_SK_RE = new RegExp("(?<![A-Za-z0-9_-])" + "sk" + "-(?:or|proj)?-?[0-9A-Za-z_-]{6,}", "g");
const EXTRA_AIZA_RE = new RegExp("(?<![A-Za-z0-9_])" + "AI" + "za[0-9A-Za-z_-]{6,}", "g");
const X_GOOG_KEY_RE = /x-goog-api-key\s*[:=]\s*[^\s,;"']+/gi;

const WINDOW_SPECS = {
  "1h": { windowMs: 60 * 60 * 1000, bucketMs: 5 * 60 * 1000, bucketCount: 12, labelMode: "time" },
  "24h": { windowMs: 24 * 60 * 60 * 1000, bucketMs: 60 * 60 * 1000, bucketCount: 24, labelMode: "time" },
  "7d": { windowMs: 7 * 24 * 60 * 60 * 1000, bucketMs: 24 * 60 * 60 * 1000, bucketCount: 7, labelMode: "date" },
};

function isSecretQueryParam(key) {
  const clean = String(key || "").trim();
  if (!clean) return false;
  if (SECRET_QUERY_KEY_RE.test(clean)) return true;
  return /(?:^|_)(?:token|key|secret|code|auth|password)$/i.test(clean);
}

function scrubInlineTokens(text) {
  return String(text ?? "")
    .replace(HEADER_SECRET_RE, (_m, hdr) => `${hdr}: [REDACTED]`)
    .replace(X_GOOG_KEY_RE, "x-goog-api-key=[REDACTED]")
    .replace(EXTRA_AIZA_RE, "[REDACTED]")
    .replace(EXTRA_SK_RE, "[REDACTED]")
    .replace(EMAIL_RE, "[REDACTED_EMAIL]")
    .replace(EMBEDDED_QUERY_SECRET_RE, "$1[REDACTED]");
}

export function sanitizeTelemetryPath(rawUrlOrPath) {
  const raw = String(rawUrlOrPath ?? "").trim();
  if (!raw) return "/";
  let pathname = "/";
  let rawSearch = "";
  try {
    const parsed = raw.startsWith("http://") || raw.startsWith("https://")
      ? new URL(raw)
      : new URL(raw.startsWith("/") ? raw : `/${raw}`, "https://telemetry.invalid");
    pathname = parsed.pathname || "/";
    rawSearch = parsed.search || "";
  } catch {
    const qIdx = raw.indexOf("?");
    const hashIdx = raw.indexOf("#");
    const endPath = qIdx >= 0 ? qIdx : hashIdx >= 0 ? hashIdx : raw.length;
    pathname = raw.slice(0, endPath) || "/";
    if (qIdx >= 0) {
      rawSearch = hashIdx > qIdx ? raw.slice(qIdx, hashIdx) : raw.slice(qIdx);
    }
  }

  const scrubbedPath = scrubInlineTokens(scrubSecrets(pathname));
  if (!rawSearch || rawSearch === "?") {
    return scrubbedPath.slice(0, MAX_PATH_LENGTH);
  }

  const queryBody = rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch;
  const pairs = queryBody.split("&").filter(Boolean);
  const safePairs = [];
  for (const pair of pairs) {
    const eqIdx = pair.indexOf("=");
    const rawKey = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair;
    const rawVal = eqIdx >= 0 ? pair.slice(eqIdx + 1) : "";
    let decodedKey = rawKey;
    try {
      decodedKey = decodeURIComponent(rawKey.replace(/\+/g, " "));
    } catch {
      decodedKey = rawKey;
    }
    if (isSecretQueryParam(decodedKey)) {
      safePairs.push(`${encodeURIComponent(decodedKey)}=[REDACTED]`);
    } else {
      let decodedVal = rawVal;
      try {
        decodedVal = decodeURIComponent(rawVal.replace(/\+/g, " "));
      } catch {
        decodedVal = rawVal;
      }
      const cleanVal = scrubInlineTokens(scrubSecrets(decodedVal));
      safePairs.push(
        eqIdx >= 0
          ? `${encodeURIComponent(decodedKey)}=${cleanVal === "[REDACTED]" || cleanVal === "[REDACTED_EMAIL]" ? cleanVal : encodeURIComponent(cleanVal)}`
          : encodeURIComponent(decodedKey),
      );
    }
  }

  const joined = safePairs.length > 0 ? `${scrubbedPath}?${safePairs.join("&")}` : scrubbedPath;
  return joined.slice(0, MAX_PATH_LENGTH);
}

export function scrubTelemetryMessage(rawMessage, knownSecrets = []) {
  const input = String(rawMessage ?? "");
  if (!input) return "";
  const pass1 = scrubInlineTokens(scrubSecrets(input, knownSecrets));
  const bounded = pass1.slice(0, MAX_ERROR_MESSAGE_LENGTH);
  return scrubInlineTokens(scrubSecrets(bounded, knownSecrets));
}

export function classifyRouteGroup(rawPath) {
  const clean = sanitizeTelemetryPath(rawPath);
  const qIdx = clean.indexOf("?");
  const pathname = (qIdx >= 0 ? clean.slice(0, qIdx) : clean).toLowerCase();

  if (pathname.startsWith("/api/admin")) return "admin";
  if (pathname.startsWith("/api/auth")) return "auth";
  if (pathname.startsWith("/api/vault")) return "vault";
  if (
    pathname.startsWith("/api/ai") ||
    pathname === "/api/intent" ||
    pathname === "/api/voice" ||
    pathname === "/api/tts"
  ) {
    return "ai";
  }
  if (pathname === "/api/mcp" || pathname.startsWith("/api/mcp/")) return "mcp";
  if (pathname.startsWith("/api/sites")) return "sites";
  if (
    pathname.startsWith("/api/world") ||
    pathname === "/api/scene" ||
    pathname === "/api/action" ||
    pathname === "/api/search" ||
    pathname === "/api/reset"
  ) {
    return "world_api";
  }
  if (pathname.startsWith("/api/")) return "api";
  if (pathname.startsWith("/u/")) return "published_site";
  if (
    pathname.startsWith("/assets/") ||
    /\.(?:js|mjs|css|svg|png|jpg|jpeg|webp|ico|webmanifest|json|woff2?)$/.test(pathname)
  ) {
    return "static";
  }
  return "app";
}

function normalizeWindow(rawWindow) {
  const key = String(rawWindow || "24h").trim().toLowerCase();
  return Object.hasOwn(WINDOW_SPECS, key) ? key : "24h";
}

function normalizeStatusFilter(rawStatus) {
  const s = String(rawStatus || "all").trim().toLowerCase();
  if (s === "errors" || s === "4xx" || s === "5xx") return s;
  return "all";
}

function normalizeLimit(rawLimit, fallback = 100) {
  const n = Number.parseInt(String(rawLimit ?? fallback), 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, MAX_RING_ENTRIES);
}

function formatBucketLabel(ms, mode) {
  const d = new Date(ms);
  if (mode === "date") {
    const month = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${month}-${day}`;
  }
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function round2(val) {
  return Number(Number(val || 0).toFixed(2));
}

function computePercentile95(sortedValues) {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil(sortedValues.length * 0.95) - 1),
  );
  return round2(sortedValues[idx]);
}

function normalizeEntry(raw = {}, fallbackId = 1) {
  const createdAtMs = Number.isFinite(Number(raw.createdAtMs))
    ? Number(raw.createdAtMs)
    : raw.createdAt
      ? Date.parse(raw.createdAt) || Date.now()
      : Date.now();
  const statusCodeRaw = Number.parseInt(String(raw.statusCode ?? 200), 10);
  const statusCode = Number.isFinite(statusCodeRaw) ? statusCodeRaw : 200;
  const durationRaw = Number(raw.durationMs ?? 0);
  const durationMs = Number.isFinite(durationRaw) && durationRaw >= 0 ? round2(durationRaw) : 0;
  const path = sanitizeTelemetryPath(raw.path || "/");
  const routeGroup = String(raw.routeGroup || "").trim() || classifyRouteGroup(path);
  const method = String(raw.method || "GET").trim().toUpperCase().slice(0, 12) || "GET";
  const runtime = String(raw.runtime || "edge").trim().toLowerCase().slice(0, 24) || "edge";
  const userRole = String(raw.userRole || "guest").trim().toLowerCase().slice(0, 24) || "guest";
  const errorCode = raw.errorCode ? String(raw.errorCode).trim().slice(0, 64) : null;
  const errorMessage = scrubTelemetryMessage(raw.errorMessage || "");
  const requestId = raw.requestId ? String(raw.requestId).trim().slice(0, 64) : null;

  return {
    id: raw.id ?? fallbackId,
    createdAtMs,
    createdAt: new Date(createdAtMs).toISOString(),
    runtime,
    method,
    routeGroup,
    path,
    statusCode,
    durationMs,
    userRole,
    errorCode,
    errorMessage,
    requestId,
  };
}

function aggregateMetrics(entries, rawWindow = "24h", nowMs = Date.now()) {
  const window = normalizeWindow(rawWindow);
  const spec = WINDOW_SPECS[window];
  const windowEndMs = Math.floor(nowMs / spec.bucketMs) * spec.bucketMs + spec.bucketMs;
  const windowStartMs = windowEndMs - spec.windowMs;
  const cutoffMs = nowMs - spec.windowMs;

  const filtered = entries.filter(
    (entry) => entry.createdAtMs >= cutoffMs && entry.createdAtMs <= nowMs + 60_000,
  );

  let errors4xx = 0;
  let errors5xx = 0;
  let totalDurationMs = 0;
  const durations = [];

  const buckets = [];
  for (let i = 0; i < spec.bucketCount; i += 1) {
    const startMs = windowStartMs + i * spec.bucketMs;
    buckets.push({
      startMs,
      label: formatBucketLabel(startMs, spec.labelMode),
      requests: 0,
      errors: 0,
      totalDurationMs: 0,
    });
  }

  const routeMap = new Map();

  for (const entry of filtered) {
    const code = entry.statusCode;
    const is4xx = code >= 400 && code < 500;
    const is5xx = code >= 500;
    const isErr = is4xx || is5xx;
    if (is4xx) errors4xx += 1;
    if (is5xx) errors5xx += 1;
    totalDurationMs += entry.durationMs;
    durations.push(entry.durationMs);

    const bIdx = Math.min(
      spec.bucketCount - 1,
      Math.max(0, Math.floor((entry.createdAtMs - windowStartMs) / spec.bucketMs)),
    );
    const bucket = buckets[bIdx];
    if (bucket) {
      bucket.requests += 1;
      if (isErr) bucket.errors += 1;
      bucket.totalDurationMs += entry.durationMs;
    }

    const rg = entry.routeGroup || "app";
    let routeStat = routeMap.get(rg);
    if (!routeStat) {
      routeStat = { routeGroup: rg, requests: 0, errors: 0, totalDurationMs: 0 };
      routeMap.set(rg, routeStat);
    }
    routeStat.requests += 1;
    if (isErr) routeStat.errors += 1;
    routeStat.totalDurationMs += entry.durationMs;
  }

  durations.sort((a, b) => a - b);
  const requests = filtered.length;
  const totalErrors = errors4xx + errors5xx;
  const errorRatePct = requests > 0 ? round2((totalErrors / requests) * 100) : 0;
  const avgLatencyMs = requests > 0 ? round2(totalDurationMs / requests) : 0;
  const p95LatencyMs = computePercentile95(durations);

  const series = buckets.map((b) => ({
    label: b.label,
    requests: b.requests,
    errors: b.errors,
    avgLatencyMs: b.requests > 0 ? round2(b.totalDurationMs / b.requests) : 0,
  }));

  const topRoutes = Array.from(routeMap.values())
    .sort((a, b) => b.requests - a.requests || a.routeGroup.localeCompare(b.routeGroup))
    .slice(0, 12)
    .map((r) => ({
      routeGroup: r.routeGroup,
      requests: r.requests,
      errors: r.errors,
      avgLatencyMs: r.requests > 0 ? round2(r.totalDurationMs / r.requests) : 0,
    }));

  return {
    window,
    totals: {
      requests,
      errors4xx,
      errors5xx,
      errorRatePct,
      avgLatencyMs,
      p95LatencyMs,
    },
    series,
    topRoutes,
  };
}

function filterLogs(entries, { window = "24h", status = "all", routeGroup = "", limit = 100, nowMs = Date.now() } = {}) {
  const normWindow = normalizeWindow(window);
  const normStatus = normalizeStatusFilter(status);
  const normRouteGroup = String(routeGroup || "").trim().toLowerCase();
  const normLimit = normalizeLimit(limit, 100);
  const cutoffMs = nowMs - WINDOW_SPECS[normWindow].windowMs;

  const matching = [];
  for (const entry of entries) {
    if (entry.createdAtMs < cutoffMs) continue;
    if (normStatus === "errors" && entry.statusCode < 400) continue;
    if (normStatus === "4xx" && (entry.statusCode < 400 || entry.statusCode >= 500)) continue;
    if (normStatus === "5xx" && entry.statusCode < 500) continue;
    if (normRouteGroup && normRouteGroup !== "all" && entry.routeGroup.toLowerCase() !== normRouteGroup) {
      continue;
    }
    matching.push(entry);
  }

  matching.sort((a, b) => b.createdAtMs - a.createdAtMs || Number(b.id) - Number(a.id));

  return {
    total: matching.length,
    logs: matching.slice(0, normLimit).map((entry) => ({
      id: entry.id,
      createdAt: entry.createdAt,
      runtime: entry.runtime,
      method: entry.method,
      routeGroup: entry.routeGroup,
      path: entry.path,
      statusCode: entry.statusCode,
      durationMs: entry.durationMs,
      errorMessage: entry.errorMessage,
    })),
  };
}

export function createMemoryTelemetryStore(maxEntries = MAX_RING_ENTRIES) {
  const capacity = Number.isFinite(Number(maxEntries)) && Number(maxEntries) > 0
    ? Math.floor(Number(maxEntries))
    : MAX_RING_ENTRIES;
  const entries = [];
  let nextId = 1;

  return {
    capacity,
    record(rawEntry) {
      const normalized = normalizeEntry(rawEntry, nextId);
      nextId += 1;
      entries.push(normalized);
      while (entries.length > capacity) {
        entries.shift();
      }
      return normalized;
    },
    queryMetrics(opts = {}) {
      return aggregateMetrics(entries, opts.window, opts.nowMs);
    },
    queryLogs(opts = {}) {
      return filterLogs(entries, opts);
    },
    size() {
      return entries.length;
    },
    clear() {
      entries.length = 0;
    },
  };
}

const defaultMemoryStore = createMemoryTelemetryStore(MAX_RING_ENTRIES);

function getMemoryStore(env) {
  if (env && env.telemetryStore && typeof env.telemetryStore.record === "function") {
    return env.telemetryStore;
  }
  return defaultMemoryStore;
}

function resolvePgRestConfig(env) {
  const rawUrl = String(env?.LSL_TELEMETRY_PG_REST_URL || "").trim();
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
      return null;
    }
    const baseUrl = rawUrl.replace(/\/+$/, "");
    const apiKey = String(env?.LSL_TELEMETRY_PG_API_KEY || "").trim();
    const fetchImpl =
      typeof env?.TELEMETRY_FETCH === "function"
        ? env.TELEMETRY_FETCH
        : typeof env?.fetch === "function"
          ? env.fetch
          : globalThis.fetch;
    if (typeof fetchImpl !== "function") return null;
    return { baseUrl, apiKey, fetchImpl };
  } catch {
    return null;
  }
}

function buildPgHeaders(apiKey, extra = {}) {
  const headers = { ...extra };
  if (apiKey) {
    headers.apikey = apiKey;
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function persistEntryToPgRest(pgConfig, entry) {
  try {
    const res = await pgConfig.fetchImpl(`${pgConfig.baseUrl}/lsl_access_logs`, {
      method: "POST",
      redirect: "manual",
      headers: buildPgHeaders(pgConfig.apiKey, {
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      }),
      body: JSON.stringify({
        created_at: entry.createdAt,
        runtime: entry.runtime,
        method: entry.method,
        route_group: entry.routeGroup,
        path: entry.path,
        status_code: entry.statusCode,
        duration_ms: entry.durationMs,
        user_role: entry.userRole,
        error_code: entry.errorCode,
        error_message: entry.errorMessage || null,
        request_id: entry.requestId,
      }),
    });
    return Boolean(res && res.ok);
  } catch {
    return false;
  }
}

export async function recordEdgeRequestTelemetry(request, env, meta = {}) {
  try {
    const store = getMemoryStore(env);
    const requestUrl = typeof request === "string" ? request : request?.url || meta.path || "/";
    const requestMethod =
      meta.method || (typeof request === "object" && request?.method ? request.method : "GET");
    const knownSecrets = Array.isArray(meta.knownSecrets) ? meta.knownSecrets : [];

    const entry = store.record({
      createdAtMs: meta.createdAtMs ?? Date.now(),
      createdAt: meta.createdAt,
      runtime: meta.runtime || "edge",
      method: requestMethod,
      routeGroup: meta.routeGroup || classifyRouteGroup(requestUrl),
      path: sanitizeTelemetryPath(requestUrl),
      statusCode: meta.statusCode ?? 200,
      durationMs: meta.durationMs ?? 0,
      userRole: meta.userRole || "guest",
      errorCode: meta.errorCode || null,
      errorMessage: scrubTelemetryMessage(meta.errorMessage || "", knownSecrets),
      requestId: meta.requestId || null,
    });

    const pgConfig = resolvePgRestConfig(env);
    if (!pgConfig) {
      return { ok: true, backend: "memory", entry };
    }

    const persistPromise = persistEntryToPgRest(pgConfig, entry);
    if (typeof meta.ctx?.waitUntil === "function") {
      meta.ctx.waitUntil(persistPromise);
      return { ok: true, backend: "postgres", entry };
    }
    if (typeof env?.ctx?.waitUntil === "function") {
      env.ctx.waitUntil(persistPromise);
      return { ok: true, backend: "postgres", entry };
    }

    const persisted = await persistPromise;
    return {
      ok: true,
      backend: persisted ? "postgres" : "memory-fallback",
      entry,
    };
  } catch {
    return { ok: true, backend: "memory-fallback", entry: null };
  }
}

async function requireSuperAdmin(request, env) {
  if (!env?.DB) {
    return {
      user: null,
      errorResponse: jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401),
    };
  }
  await ensureTrackCSchema(env.DB);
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

function mapPgRowToEntry(row, fallbackIdx = 1) {
  const createdAt = row?.created_at || row?.createdAt || new Date().toISOString();
  return normalizeEntry(
    {
      id: row?.id ?? fallbackIdx,
      createdAt,
      createdAtMs: Date.parse(createdAt) || Date.now(),
      runtime: row?.runtime || "edge",
      method: row?.method || "GET",
      routeGroup: row?.route_group || row?.routeGroup || "",
      path: row?.path || "/",
      statusCode: row?.status_code ?? row?.statusCode ?? 200,
      durationMs: row?.duration_ms ?? row?.durationMs ?? 0,
      userRole: row?.user_role || row?.userRole || "guest",
      errorCode: row?.error_code || row?.errorCode || null,
      errorMessage: row?.error_message ?? row?.errorMessage ?? "",
      requestId: row?.request_id || row?.requestId || null,
    },
    fallbackIdx,
  );
}

async function fetchPgAccessLogs(pgConfig, { window = "24h", limit = 500, nowMs = Date.now() } = {}) {
  const normWindow = normalizeWindow(window);
  const cutoffIso = new Date(nowMs - WINDOW_SPECS[normWindow].windowMs).toISOString();
  const params = new URLSearchParams({
    select: "id,created_at,runtime,method,route_group,path,status_code,duration_ms,user_role,error_code,error_message,request_id",
    order: "created_at.desc",
    limit: String(limit),
  });
  params.append("created_at", `gte.${cutoffIso}`);

  const res = await pgConfig.fetchImpl(`${pgConfig.baseUrl}/lsl_access_logs?${params.toString()}`, {
    method: "GET",
    redirect: "manual",
    headers: buildPgHeaders(pgConfig.apiKey, { Accept: "application/json" }),
  });
  if (!res || !res.ok) {
    return null;
  }
  const rows = await res.json();
  if (!Array.isArray(rows)) {
    return null;
  }
  return rows.map((row, idx) => mapPgRowToEntry(row, idx + 1));
}

export async function handleAdminMetrics(request, env) {
  const { errorResponse } = await requireSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const url = new URL(request.url);
  const window = normalizeWindow(url.searchParams.get("window"));
  const nowMs = Number.isFinite(Number(env?.nowMs)) ? Number(env.nowMs) : Date.now();
  const pgConfig = resolvePgRestConfig(env);

  if (pgConfig) {
    try {
      const pgEntries = await fetchPgAccessLogs(pgConfig, { window, limit: 2000, nowMs });
      if (pgEntries !== null) {
        const metrics = aggregateMetrics(pgEntries, window, nowMs);
        return jsonResponse({
          ok: true,
          status: 200,
          backend: "postgres",
          ...metrics,
        });
      }
    } catch {
      // Fail open to in-memory ring buffer
    }
    const fallbackMetrics = getMemoryStore(env).queryMetrics({ window, nowMs });
    return jsonResponse({
      ok: true,
      status: 200,
      backend: "memory-fallback",
      ...fallbackMetrics,
    });
  }

  const metrics = getMemoryStore(env).queryMetrics({ window, nowMs });
  return jsonResponse({
    ok: true,
    status: 200,
    backend: "memory",
    ...metrics,
  });
}

export async function handleAdminLogs(request, env) {
  const { errorResponse } = await requireSuperAdmin(request, env);
  if (errorResponse) return errorResponse;

  const url = new URL(request.url);
  const window = normalizeWindow(url.searchParams.get("window"));
  const status = normalizeStatusFilter(url.searchParams.get("status"));
  const routeGroup = String(url.searchParams.get("routeGroup") || "").trim();
  const limit = normalizeLimit(url.searchParams.get("limit"), 100);
  const nowMs = Number.isFinite(Number(env?.nowMs)) ? Number(env.nowMs) : Date.now();
  const pgConfig = resolvePgRestConfig(env);

  if (pgConfig) {
    try {
      const pgEntries = await fetchPgAccessLogs(pgConfig, { window, limit: 500, nowMs });
      if (pgEntries !== null) {
        const result = filterLogs(pgEntries, { window, status, routeGroup, limit, nowMs });
        return jsonResponse({
          ok: true,
          status: 200,
          backend: "postgres",
          ...result,
        });
      }
    } catch {
      // Fail open to in-memory ring buffer
    }
    const fallbackResult = getMemoryStore(env).queryLogs({ window, status, routeGroup, limit, nowMs });
    return jsonResponse({
      ok: true,
      status: 200,
      backend: "memory-fallback",
      ...fallbackResult,
    });
  }

  const result = getMemoryStore(env).queryLogs({ window, status, routeGroup, limit, nowMs });
  return jsonResponse({
    ok: true,
    status: 200,
    backend: "memory",
    ...result,
  });
}
