import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import {
  classifyRouteGroup,
  createMemoryTelemetryStore,
  handleAdminLogs,
  handleAdminMetrics,
  recordEdgeRequestTelemetry,
  sanitizeTelemetryPath,
  scrubTelemetryMessage,
} from "../../adapters/edge/cloudflare/src/edge/telemetry.js";
import { renderAdminObservabilityPanel } from "../../adapters/browser/web/admin-observability.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const EDGE_SCHEMA_SQL = fs.readFileSync(
  path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"),
  "utf8",
);
const PG_SCHEMA_SQL = fs.readFileSync(
  path.join(REPO_ROOT, "docs/sql/postgres-telemetry-schema.sql"),
  "utf8",
);

function createSimpleD1(initialSql = EDGE_SCHEMA_SQL) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  if (initialSql) sqlite.exec(initialSql);
  function makeBound(sql, params = []) {
    const stmt = sqlite.prepare(sql);
    return {
      _sql: sql,
      _params: params,
      bind(...args) {
        return makeBound(sql, args);
      },
      async first() {
        const row = stmt.get(...params);
        return row === undefined ? null : { ...row };
      },
      async all() {
        return { results: stmt.all(...params).map((r) => ({ ...r })), success: true };
      },
      async run() {
        const info = stmt.run(...params);
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    };
  }
  return {
    prepare(sql) {
      return makeBound(sql, []);
    },
    async exec(sql) {
      sqlite.exec(sql);
    },
  };
}

async function seedSessionUser(db, { userId, handle, role, sessionToken }) {
  const now = Date.now();
  const tokenHash = crypto.createHash("sha256").update(sessionToken).digest("hex");
  await db
    .prepare(
      "INSERT INTO users (id, handle, display_name, passkey_user_id, role, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(userId, handle, handle, `pk-${userId}`, role, now)
    .run();
  await db
    .prepare(
      "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(`sess-${userId}`, userId, tokenHash, now + 3_600_000, now)
    .run();
  return `lsl_session=${sessionToken}`;
}

function createMockDocument() {
  class MockElement {
    constructor(tagName, namespaceURI = null) {
      this.tagName = tagName;
      this.namespaceURI = namespaceURI;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.className = "";
      this.value = "";
      this.selected = false;
      this._textContent = "";
    }
    get firstChild() {
      return this.children[0] || null;
    }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent).join("");
    }
    set textContent(val) {
      this.children = [];
      this._textContent = String(val ?? "");
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }
    setAttribute(k, v) {
      this.attributes.set(String(k), String(v));
      if (k === "value") this.value = String(v);
      if (k === "class") this.className = String(v);
    }
    getAttribute(k) {
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(evt) {
      const list = this.listeners.get(evt?.type) || [];
      for (const fn of list) fn(evt);
    }
    querySelectorAll(predicateFn) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (predicateFn(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  return {
    createElement(tag) {
      return new MockElement(String(tag).toLowerCase(), null);
    },
    createElementNS(ns, tag) {
      return new MockElement(String(tag).toLowerCase(), ns);
    },
  };
}

test("sanitizeTelemetryPath and scrubTelemetryMessage redact secret query params, tokens, headers, and emails", () => {
  const dirtyUrl =
    "https://user:pass@lsl.example.com/api/auth/verify?token=topsecret123&key=k999&secret=s1&code=123456&auth=a1&password=pw1&window=24h&q=hello";
  const cleanPath = sanitizeTelemetryPath(dirtyUrl);

  assert.ok(cleanPath.startsWith("/api/auth/verify?"));
  assert.equal(cleanPath.includes("topsecret123"), false);
  assert.equal(cleanPath.includes("k999"), false);
  assert.equal(cleanPath.includes("123456"), false);
  assert.equal(cleanPath.includes("pw1"), false);
  assert.equal(cleanPath.includes("user:pass"), false);
  assert.ok(cleanPath.includes("token=[REDACTED]"));
  assert.ok(cleanPath.includes("key=[REDACTED]"));
  assert.ok(cleanPath.includes("secret=[REDACTED]"));
  assert.ok(cleanPath.includes("code=[REDACTED]"));
  assert.ok(cleanPath.includes("auth=[REDACTED]"));
  assert.ok(cleanPath.includes("password=[REDACTED]"));
  assert.ok(cleanPath.includes("window=24h"));
  assert.ok(cleanPath.includes("q=hello"));

  const synthBearer = `Bearer ${["tok", "0123456789abcdef012345"].join("")}`;
  const synthAiza = ["AI", "za", "TestKey01234567890123456789012345678"].join("");
  const synthSkOr = ["sk", "or", "v1", "test0123456789abcdef0123"].join("-");
  const dirtyMsg =
    `Upstream failed for alice@example.com with ${synthBearer}, x-goog-api-key: ${synthAiza}, key=${synthSkOr}, Cookie: lsl_session=secretcookie999`;

  const scrubbed = scrubTelemetryMessage(dirtyMsg);
  assert.equal(scrubbed.includes("alice@example.com"), false);
  assert.equal(scrubbed.includes("0123456789abcdef"), false);
  assert.equal(scrubbed.includes(synthAiza), false);
  assert.equal(scrubbed.includes(synthSkOr), false);
  assert.equal(scrubbed.includes("secretcookie999"), false);
  assert.ok(scrubbed.includes("[REDACTED_EMAIL]"));
  assert.ok(scrubbed.includes("[REDACTED]"));

  assert.equal(classifyRouteGroup("/api/admin/metrics"), "admin");
  assert.equal(classifyRouteGroup("/api/auth/login/options"), "auth");
  assert.equal(classifyRouteGroup("/api/vault/keys"), "vault");
  assert.equal(classifyRouteGroup("/api/ai/generate"), "ai");
  assert.equal(classifyRouteGroup("/api/mcp"), "mcp");
  assert.equal(classifyRouteGroup("/api/action"), "world_api");
  assert.equal(classifyRouteGroup("/u/alice/my-site"), "published_site");
  assert.equal(classifyRouteGroup("/app.js"), "static");
});

test("memory ring buffer handles fail-open metrics, log filtering, and bounded eviction without Postgres", async () => {
  const db = createSimpleD1();
  const superCookie = await seedSessionUser(db, {
    userId: "u-super",
    handle: "op_super",
    role: "super_admin",
    sessionToken: "super-sess-1",
  });

  const store = createMemoryTelemetryStore(3);
  const nowMs = Date.UTC(2026, 11, 8, 18, 0, 0);
  const env = { DB: db, telemetryStore: store, nowMs };

  await recordEdgeRequestTelemetry(
    new Request("https://lsl.example.com/api/action?token=secret1&q=ok", {
      method: "POST",
      headers: {
        cookie: "lsl_session=secret-cookie",
        authorization: ["Bearer", "should-never-be-logged"].join(" "),
        "cf-connecting-ip": "203.0.113.42",
      },
    }),
    env,
    { statusCode: 200, durationMs: 12, createdAtMs: nowMs - 60_000 },
  );

  await recordEdgeRequestTelemetry(
    new Request("https://lsl.example.com/api/auth/login/verify", { method: "POST" }),
    env,
    {
      statusCode: 401,
      durationMs: 25,
      errorMessage: "Failed for bob@example.org",
      createdAtMs: nowMs - 40_000,
    },
  );

  await recordEdgeRequestTelemetry(
    new Request("https://lsl.example.com/api/ai/generate", { method: "POST" }),
    env,
    {
      statusCode: 502,
      durationMs: 140,
      errorMessage: `Provider error x-goog-api-key=${["AI", "za", "TestKey01234567890123456789012345678"].join("")}`,
      createdAtMs: nowMs - 20_000,
    },
  );

  await recordEdgeRequestTelemetry(
    new Request("https://lsl.example.com/api/mcp", { method: "POST" }),
    env,
    { statusCode: 200, durationMs: 40, createdAtMs: nowMs - 10_000 },
  );

  // Bounded capacity = 3 evicted oldest entry (/api/action)
  assert.equal(store.size(), 3);

  const metricsRes = await handleAdminMetrics(
    new Request("https://lsl.example.com/api/admin/metrics?window=1h", {
      method: "GET",
      headers: { cookie: superCookie },
    }),
    env,
  );
  assert.equal(metricsRes.status, 200);
  const metricsJson = await metricsRes.json();
  assert.equal(metricsJson.ok, true);
  assert.equal(metricsJson.backend, "memory");
  assert.equal(metricsJson.window, "1h");
  assert.equal(metricsJson.totals.requests, 3);
  assert.equal(metricsJson.totals.errors4xx, 1);
  assert.equal(metricsJson.totals.errors5xx, 1);
  assert.equal(metricsJson.totals.errorRatePct, 66.67);
  assert.equal(metricsJson.series.length, 12);
  assert.ok(metricsJson.topRoutes.some((r) => r.routeGroup === "ai"));

  const logsRes = await handleAdminLogs(
    new Request("https://lsl.example.com/api/admin/logs?window=1h&status=errors&routeGroup=ai&limit=10", {
      method: "GET",
      headers: { cookie: superCookie },
    }),
    env,
  );
  assert.equal(logsRes.status, 200);
  const logsJson = await logsRes.json();
  assert.equal(logsJson.ok, true);
  assert.equal(logsJson.backend, "memory");
  assert.equal(logsJson.total, 1);
  assert.equal(logsJson.logs.length, 1);
  assert.equal(logsJson.logs[0].routeGroup, "ai");
  assert.equal(logsJson.logs[0].statusCode, 502);
  assert.equal(logsJson.logs[0].errorMessage.includes("TestKey"), false);
  assert.equal(JSON.stringify(logsJson).includes("203.0.113.42"), false);
  assert.equal(JSON.stringify(logsJson).includes("secret-cookie"), false);
});

test("handleAdminMetrics and handleAdminLogs enforce 401/403 super_admin authorization", async () => {
  const db = createSimpleD1();
  const userCookie = await seedSessionUser(db, {
    userId: "u-reg",
    handle: "regular_user",
    role: "user",
    sessionToken: "reg-sess-1",
  });
  const env = { DB: db, telemetryStore: createMemoryTelemetryStore(10) };

  const m401 = await handleAdminMetrics(
    new Request("https://lsl.example.com/api/admin/metrics", { method: "GET" }),
    env,
  );
  assert.equal(m401.status, 401);

  const l401 = await handleAdminLogs(
    new Request("https://lsl.example.com/api/admin/logs", { method: "GET" }),
    env,
  );
  assert.equal(l401.status, 401);

  const m403 = await handleAdminMetrics(
    new Request("https://lsl.example.com/api/admin/metrics", {
      method: "GET",
      headers: { cookie: userCookie },
    }),
    env,
  );
  assert.equal(m403.status, 403);

  const l403 = await handleAdminLogs(
    new Request("https://lsl.example.com/api/admin/logs", {
      method: "GET",
      headers: { cookie: userCookie },
    }),
    env,
  );
  assert.equal(l403.status, 403);
});

test("PostgREST Postgres mode uses redirect: manual and fails open to memory-fallback when unreachable", async () => {
  const db = createSimpleD1();
  const superCookie = await seedSessionUser(db, {
    userId: "u-pg",
    handle: "pg_super",
    role: "super_admin",
    sessionToken: "pg-sess-1",
  });

  const nowMs = Date.UTC(2026, 11, 8, 18, 0, 0);
  const capturedCalls = [];
  const pgRows = [
    {
      id: 101,
      created_at: new Date(nowMs - 30_000).toISOString(),
      runtime: "edge",
      method: "GET",
      route_group: "world_api",
      path: "/api/scene?token=leak999",
      status_code: 200,
      duration_ms: 15.5,
      user_role: "guest",
      error_code: null,
      error_message: null,
      request_id: "req-1",
    },
    {
      id: 102,
      created_at: new Date(nowMs - 10_000).toISOString(),
      runtime: "edge",
      method: "POST",
      route_group: "auth",
      path: "/api/auth/verify",
      status_code: 500,
      duration_ms: 82.5,
      user_role: "guest",
      error_code: "ERR_AUTH",
      error_message: "Error for admin@example.org",
      request_id: "req-2",
    },
  ];

  const envPg = {
    DB: db,
    telemetryStore: createMemoryTelemetryStore(50),
    nowMs,
    LSL_TELEMETRY_PG_REST_URL: "https://pg-bridge.example.com/rest/v1",
    LSL_TELEMETRY_PG_API_KEY: "pg-test-api-key",
    async TELEMETRY_FETCH(url, init) {
      capturedCalls.push({ url, init });
      if (init.method === "POST") {
        return new Response(null, { status: 201 });
      }
      return new Response(JSON.stringify(pgRows), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  };

  const recRes = await recordEdgeRequestTelemetry(
    new Request("https://lsl.example.com/api/scene?key=secret-key", { method: "GET" }),
    envPg,
    { statusCode: 200, durationMs: 9, createdAtMs: nowMs - 5_000 },
  );
  assert.equal(recRes.ok, true);
  assert.equal(recRes.backend, "postgres");
  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0].init.redirect, "manual");
  assert.equal(capturedCalls[0].url, "https://pg-bridge.example.com/rest/v1/lsl_access_logs");
  assert.equal(capturedCalls[0].init.headers.apikey, "pg-test-api-key");
  assert.equal(capturedCalls[0].init.body.includes("secret-key"), false);

  const pgMetricsRes = await handleAdminMetrics(
    new Request("https://lsl.example.com/api/admin/metrics?window=24h", {
      method: "GET",
      headers: { cookie: superCookie },
    }),
    envPg,
  );
  const pgMetrics = await pgMetricsRes.json();
  assert.equal(pgMetrics.backend, "postgres");
  assert.equal(pgMetrics.totals.requests, 2);
  assert.equal(pgMetrics.totals.errors5xx, 1);
  assert.equal(capturedCalls[1].init.redirect, "manual");

  const pgLogsRes = await handleAdminLogs(
    new Request("https://lsl.example.com/api/admin/logs?window=24h", {
      method: "GET",
      headers: { cookie: superCookie },
    }),
    envPg,
  );
  const pgLogs = await pgLogsRes.json();
  assert.equal(pgLogs.backend, "postgres");
  assert.equal(pgLogs.logs.length, 2);
  assert.equal(pgLogs.logs[0].errorMessage.includes("admin@example.org"), false);
  assert.equal(pgLogs.logs[1].path.includes("leak999"), false);

  // Outage simulation: throwing fetch must fail open to memory-fallback
  const envOutage = {
    ...envPg,
    async TELEMETRY_FETCH() {
      throw new Error("Connection refused");
    },
  };
  const outageRec = await recordEdgeRequestTelemetry(
    new Request("https://lsl.example.com/api/action", { method: "POST" }),
    envOutage,
    { statusCode: 503, durationMs: 5, errorMessage: "Service down", createdAtMs: nowMs - 1_000 },
  );
  assert.equal(outageRec.ok, true);
  assert.equal(outageRec.backend, "memory-fallback");

  const fallbackMetricsRes = await handleAdminMetrics(
    new Request("https://lsl.example.com/api/admin/metrics?window=24h", {
      method: "GET",
      headers: { cookie: superCookie },
    }),
    envOutage,
  );
  const fallbackMetrics = await fallbackMetricsRes.json();
  assert.equal(fallbackMetrics.backend, "memory-fallback");
  assert.equal(fallbackMetrics.totals.requests, 2);

  // Unsafe non-loopback HTTP URL is ignored (fails open to memory)
  const envUnsafeUrl = {
    ...envPg,
    LSL_TELEMETRY_PG_REST_URL: "http://remote-insecure.example.com/rest",
  };
  const unsafeMetricsRes = await handleAdminMetrics(
    new Request("https://lsl.example.com/api/admin/metrics?window=24h", {
      method: "GET",
      headers: { cookie: superCookie },
    }),
    envUnsafeUrl,
  );
  const unsafeMetrics = await unsafeMetricsRes.json();
  assert.equal(unsafeMetrics.backend, "memory");
});

test("admin-observability.js renders KPI cards, inline SVG charts, and filterable log table without innerHTML", async () => {
  const src = fs.readFileSync(
    path.join(REPO_ROOT, "adapters/browser/web/admin-observability.js"),
    "utf8",
  );
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML/i.test(src), false);
  assert.equal(/["'`]\/api\//.test(src), false);

  const doc = createMockDocument();
  const containerEl = doc.createElement("div");
  const requestedUrls = [];

  const mockMetrics = {
    ok: true,
    status: 200,
    backend: "postgres",
    window: "24h",
    totals: {
      requests: 42,
      errors4xx: 3,
      errors5xx: 1,
      errorRatePct: 9.52,
      avgLatencyMs: 18.4,
      p95LatencyMs: 65.0,
    },
    series: [
      { label: "16:00", requests: 20, errors: 1, avgLatencyMs: 12 },
      { label: "17:00", requests: 22, errors: 3, avgLatencyMs: 24 },
    ],
    topRoutes: [
      { routeGroup: "world_api", requests: 30, errors: 1, avgLatencyMs: 15 },
      { routeGroup: "auth", requests: 12, errors: 3, avgLatencyMs: 25 },
    ],
  };

  const mockLogsAll = [
    {
      id: 1,
      createdAt: "2026-12-08T17:55:00.000Z",
      runtime: "edge",
      method: "POST",
      routeGroup: "auth",
      path: "/api/auth/verify?code=[REDACTED]",
      statusCode: 401,
      durationMs: 25,
      errorMessage: "Invalid code for [REDACTED_EMAIL]",
    },
    {
      id: 2,
      createdAt: "2026-12-08T17:50:00.000Z",
      runtime: "edge",
      method: "GET",
      routeGroup: "world_api",
      path: "/api/scene",
      statusCode: 200,
      durationMs: 12,
      errorMessage: "",
    },
  ];

  async function mockFetch(url) {
    requestedUrls.push(url);
    if (url.startsWith("./api/admin/metrics")) {
      return new Response(JSON.stringify(mockMetrics), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.startsWith("./api/admin/logs")) {
      const parsed = new URL(url, "https://app.invalid");
      const statusParam = parsed.searchParams.get("status");
      const filtered =
        statusParam === "errors"
          ? mockLogsAll.filter((r) => r.statusCode >= 400)
          : mockLogsAll;
      return new Response(
        JSON.stringify({
          ok: true,
          status: 200,
          backend: "postgres",
          total: filtered.length,
          logs: filtered,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ ok: false, error: "Not found" }), { status: 404 });
  }

  const panel = renderAdminObservabilityPanel({
    containerEl,
    fetchImpl: mockFetch,
    doc,
    initialWindow: "24h",
  });
  await panel.ready;

  assert.ok(requestedUrls.some((u) => u === "./api/admin/metrics?window=24h"));
  assert.ok(requestedUrls.some((u) => u.startsWith("./api/admin/logs?window=24h")));

  const svgs = containerEl.querySelectorAll(
    (el) => el.tagName === "svg" && el.namespaceURI === "http://www.w3.org/2000/svg",
  );
  assert.equal(svgs.length, 2);

  const rects = containerEl.querySelectorAll((el) => el.tagName === "rect");
  assert.ok(rects.length >= 4);

  const kpis = containerEl.querySelectorAll((el) => el.getAttribute("data-kpi") !== null);
  assert.equal(kpis.length, 5);
  assert.ok(kpis.some((k) => k.textContent.includes("42")));
  assert.ok(kpis.some((k) => k.textContent.includes("postgres")));

  const initialRows = containerEl.querySelectorAll((el) => el.tagName === "tr");
  // 1 header row + 2 data rows
  assert.equal(initialRows.length, 3);

  // Filter logs to errors only
  await panel.setStatusFilter("errors");
  const filteredRows = containerEl.querySelectorAll((el) => el.tagName === "tr");
  assert.equal(filteredRows.length, 2);
  assert.ok(filteredRows[1].textContent.includes("401"));
  assert.ok(filteredRows[1].textContent.includes("[REDACTED]"));

  // Switch window to 7d
  await panel.setWindow("7d");
  assert.ok(requestedUrls.some((u) => u === "./api/admin/metrics?window=7d"));
});

test("postgres-telemetry-schema.sql defines idempotent tables and indexes", () => {
  assert.ok(/CREATE TABLE IF NOT EXISTS lsl_access_logs/i.test(PG_SCHEMA_SQL));
  assert.ok(/CREATE TABLE IF NOT EXISTS lsl_metric_rollups/i.test(PG_SCHEMA_SQL));
  assert.ok(/PRIMARY KEY \(bucket_start, bucket_granularity, route_group\)/i.test(PG_SCHEMA_SQL));
  assert.ok(/CREATE INDEX IF NOT EXISTS[\s\S]*\(created_at DESC\)/i.test(PG_SCHEMA_SQL));
  assert.ok(/CREATE INDEX IF NOT EXISTS[\s\S]*\(status_code, created_at DESC\)/i.test(PG_SCHEMA_SQL));
  assert.ok(/CREATE INDEX IF NOT EXISTS[\s\S]*\(route_group, created_at DESC\)/i.test(PG_SCHEMA_SQL));
});
