import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import {
  checkWafUnicodeText,
  createEdgeWafState,
  evaluateEdgeWafRequest,
  exportEdgeWafPolicy,
  redactWafHeaders,
  redactWafQuery,
} from "../../adapters/edge/cloudflare/src/edge/security.js";
import * as wafCore from "../../adapters/edge/cloudflare/src/edge/generated/waf-core.js";
import {
  handleAdminWafApprove,
  handleAdminWafDismiss,
  handleAdminWafExport,
  handleAdminWafMode,
  handleAdminWafStatus,
} from "../../adapters/edge/cloudflare/src/edge/admin.js";
import {
  formatNarrowRulePreview,
  renderAdminObservabilityPanel,
  renderAdminWafPanel,
} from "../../adapters/browser/web/admin-observability.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const EDGE_SCHEMA_SQL = fs.readFileSync(
  path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"),
  "utf8",
);

function createSimpleD1(initialSql = EDGE_SCHEMA_SQL) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  if (initialSql) sqlite.exec(initialSql);
  function makeBound(sql, params = []) {
    const stmt = sqlite.prepare(sql);
    return {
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

async function seedUser(db, { userId, handle, role, sessionToken }) {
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
      this.checked = false;
      this.disabled = false;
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
    click() {
      this.dispatchEvent({ type: "click" });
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

test("Edge WAF enforces locked sensible Unicode (Latin+Common default, opt-in scripts, controls/bidi/Zalgo)", () => {
  const norwegian = checkWafUnicodeText("Blåbær Øl — ÆØÅ €14 Café e\u0301");
  assert.equal(norwegian.ok, true);

  assert.equal(checkWafUnicodeText("bad\u0000nul").ruleId, "waf-unicode-nul");
  assert.equal(checkWafUnicodeText("bad\u0007bell").ruleId, "waf-unicode-control");
  assert.equal(checkWafUnicodeText("bad\u0085c1").ruleId, "waf-unicode-control");
  assert.equal(checkWafUnicodeText("spoof\u202Etxt").ruleId, "waf-unicode-bidi");
  assert.equal(checkWafUnicodeText("spoof\u2066txt").ruleId, "waf-unicode-bidi");
  assert.equal(checkWafUnicodeText("spoof\u200Etxt").ruleId, "waf-unicode-bidi");
  assert.equal(checkWafUnicodeText("bad\uFDD0nc").ruleId, "waf-unicode-nonchar");
  assert.equal(checkWafUnicodeText("bad\uFFFFnc").ruleId, "waf-unicode-nonchar");
  assert.equal(checkWafUnicodeText("a\u0300\u0301\u0302\u0303").ruleId, "waf-unicode-zalgo");
  assert.equal(
    checkWafUnicodeText('{"text":"hi \\u202e evil"}', { decodeJsonEscapes: true }).ruleId,
    "waf-unicode-bidi",
  );

  // Non-Latin rejected by default, allowed when opted in
  assert.equal(checkWafUnicodeText("Привет мир").ruleId, "waf-unicode-script");
  assert.equal(checkWafUnicodeText("مرحبا").ruleId, "waf-unicode-script");
  assert.equal(checkWafUnicodeText("Αθήνα").ruleId, "waf-unicode-script");
  assert.equal(checkWafUnicodeText("東京").ruleId, "waf-unicode-script");

  assert.equal(
    checkWafUnicodeText("Привет مرحبا Αθήνα 東京", {
      allowedScripts: ["Latin", "Common", "Arabic", "Greek", "Cyrillic", "CJK"],
    }).ok,
    true,
  );
});

test("Edge WAF blocks probes, traversal, double-encoding, disallowed verbs, and smuggling while redacting secrets", () => {
  const wafState = createEdgeWafState({ mode: "enforce" });
  const env = { wafState };

  const okRes = evaluateEdgeWafRequest(new Request("https://lsl.example.com/api/votes?q=Bl%C3%A5b%C3%A6r"), env);
  assert.equal(okRes.allow, true);

  const probeRes = evaluateEdgeWafRequest(
    new Request("https://lsl.example.com/.env?token=secret-q-tok", {
      headers: {
        cookie: "lsl_session=secret-cookie-val",
        authorization: ["Bea", "rer secret-auth-val"].join(""),
        "x-admin-token": "secret-adm-val",
        "user-agent": "LSL-Probe/1.0",
      },
    }),
    env,
  );
  assert.equal(probeRes.allow, false);
  assert.equal(probeRes.status, 403);
  assert.equal(probeRes.ruleId, "waf-probe-path");

  const evJson = JSON.stringify(probeRes.event);
  assert.equal(evJson.includes("secret-cookie-val"), false);
  assert.equal(evJson.includes("secret-auth-val"), false);
  assert.equal(evJson.includes("secret-adm-val"), false);
  assert.equal(evJson.includes("secret-q-tok"), false);
  assert.equal(probeRes.event.headersRedacted["user-agent"], "LSL-Probe/1.0");
  assert.equal(probeRes.event.queryRedacted.token, "[REDACTED]");

  const travRes = evaluateEdgeWafRequest(
    { url: "https://lsl.example.com/%2e%2e/etc/passwd", method: "GET", headers: new Headers() },
    env,
  );
  assert.equal(travRes.allow, false);
  assert.equal(travRes.status, 403);
  assert.equal(travRes.ruleId, "waf-path-traversal");

  const dblRes = evaluateEdgeWafRequest(new Request("https://lsl.example.com/api/votes?q=%2520x"), env);
  assert.equal(dblRes.allow, false);
  assert.equal(dblRes.status, 400);
  assert.equal(dblRes.ruleId, "waf-double-encoding");

  const verbRes = evaluateEdgeWafRequest(
    new Request("https://lsl.example.com/", { method: "PROPFIND" }),
    env,
  );
  assert.equal(verbRes.allow, false);
  assert.equal(verbRes.status, 405);
  assert.equal(verbRes.ruleId, "waf-method-not-allowed");

  const smuggleRes = evaluateEdgeWafRequest(
    new Request("https://lsl.example.com/api/votes", { method: "POST" }),
    env,
    {
      rawHeaders: [
        ["Transfer-Encoding", "chunked"],
        ["Content-Length", "12"],
      ],
    },
  );
  assert.equal(smuggleRes.allow, false);
  assert.equal(smuggleRes.status, 400);
  assert.equal(smuggleRes.ruleId, "waf-smuggling");

  const dupClRes = evaluateEdgeWafRequest(
    new Request("https://lsl.example.com/api/votes", { method: "POST" }),
    env,
    {
      rawHeaders: [
        ["Content-Length", "10"],
        ["Content-Length", "20"],
      ],
    },
  );
  assert.equal(dupClRes.allow, false);
  assert.equal(dupClRes.ruleId, "waf-smuggling");

  // Direct redaction helpers
  const redHdrs = redactWafHeaders({ Cookie: "a=1", Authorization: "x", "X-Admin-Token": "y", Accept: "application/json" });
  assert.deepEqual(Object.keys(redHdrs), ["accept"]);
  const redQ = redactWafQuery({ password: "pw", q: "hello" });
  assert.equal(redQ.password, "[REDACTED]");
  assert.equal(redQ.q, "hello");
});

test("Edge /api/admin/waf/* endpoints enforce super_admin auth, mode switching, approval, dismissal, and exports", async () => {
  const db = createSimpleD1();
  const superCookie = await seedUser(db, {
    userId: "u-super",
    handle: "waf_super",
    role: "super_admin",
    sessionToken: "super-waf-tok",
  });
  const userCookie = await seedUser(db, {
    userId: "u-normal",
    handle: "waf_user",
    role: "user",
    sessionToken: "user-waf-tok",
  });

  const wafState = createEdgeWafState({ mode: "enforce" });
  const env = { DB: db, wafState };

  // Record a promotable script violation and a non-promotable probe violation
  evaluateEdgeWafRequest(new Request("https://lsl.example.com/.env"), env);
  const greekRes = evaluateEdgeWafRequest(
    new Request("https://lsl.example.com/api/votes", {
      method: "POST",
      headers: { "content-type": "application/json" },
    }),
    env,
    { bodyText: '{"title":"Αθήνα"}', bodyBytes: 22, bodyKeys: ["title"] },
  );
  assert.equal(greekRes.allow, false);
  assert.equal(greekRes.ruleId, "waf-unicode-script");

  // Unauthenticated -> 401; non-super-admin -> 403
  const rUnauth = await handleAdminWafStatus(new Request("https://lsl.example.com/api/admin/waf/status"), env);
  assert.equal(rUnauth.status, 401);
  const rUser = await handleAdminWafStatus(
    new Request("https://lsl.example.com/api/admin/waf/status", { headers: { cookie: userCookie } }),
    env,
  );
  assert.equal(rUser.status, 403);

  // Super admin reads status
  const rStatus = await handleAdminWafStatus(
    new Request("https://lsl.example.com/api/admin/waf/status", { headers: { cookie: superCookie } }),
    env,
  );
  assert.equal(rStatus.status, 200);
  const statusJson = await rStatus.json();
  assert.equal(statusJson.mode, "enforce");
  assert.equal(statusJson.counts.denied, 2);

  // Approve Greek script shape -> promotes Greek script
  const rApprove = await handleAdminWafApprove(
    new Request("https://lsl.example.com/api/admin/waf/approve", {
      method: "POST",
      headers: {
        cookie: superCookie,
        origin: "https://lsl.example.com",
        "content-type": "application/json",
      },
      body: JSON.stringify({ fingerprint: greekRes.event.fingerprint }),
    }),
    env,
  );
  assert.equal(rApprove.status, 200);
  const approveJson = await rApprove.json();
  assert.equal(approveJson.approved, true);
  assert.ok(approveJson.allowedScripts.includes("Greek"));

  // Re-evaluating Greek body now passes!
  const greekNow = evaluateEdgeWafRequest(
    new Request("https://lsl.example.com/api/votes", {
      method: "POST",
      headers: { "content-type": "application/json" },
    }),
    env,
    { bodyText: '{"title":"Αθήνα"}', bodyBytes: 22, bodyKeys: ["title"] },
  );
  assert.equal(greekNow.allow, true);

  // Approving /.env probe is refused with 400
  const envGroup = statusJson.deniedGroups.find((g) => g.ruleId === "waf-probe-path");
  const rBadApprove = await handleAdminWafApprove(
    new Request("https://lsl.example.com/api/admin/waf/approve", {
      method: "POST",
      headers: {
        cookie: superCookie,
        origin: "https://lsl.example.com",
        "content-type": "application/json",
      },
      body: JSON.stringify({ fingerprint: envGroup.fingerprint }),
    }),
    env,
  );
  assert.equal(rBadApprove.status, 400);

  // Dismiss /.env probe
  const rDismiss = await handleAdminWafDismiss(
    new Request("https://lsl.example.com/api/admin/waf/dismiss", {
      method: "POST",
      headers: {
        cookie: superCookie,
        origin: "https://lsl.example.com",
        "content-type": "application/json",
      },
      body: JSON.stringify({ fingerprint: envGroup.fingerprint }),
    }),
    env,
  );
  assert.equal(rDismiss.status, 200);

  // Switch to learn mode & export json / caddy / cf
  const rMode = await handleAdminWafMode(
    new Request("https://lsl.example.com/api/admin/waf/mode", {
      method: "POST",
      headers: {
        cookie: superCookie,
        origin: "https://lsl.example.com",
        "content-type": "application/json",
      },
      body: JSON.stringify({ mode: "learn" }),
    }),
    env,
  );
  assert.equal(rMode.status, 200);
  assert.equal((await rMode.json()).mode, "learn");

  const rExpCaddy = await handleAdminWafExport(
    new Request("https://lsl.example.com/api/admin/waf/export?format=caddy", {
      headers: { cookie: superCookie },
    }),
    env,
  );
  assert.equal(rExpCaddy.status, 200);
  const caddyJson = await rExpCaddy.json();
  assert.ok(caddyJson.snippet.includes("(lsl_waf) {"));

  const cfExport = exportEdgeWafPolicy(env, "cf");
  assert.equal(cfExport.ruleset.phase, "http_request_firewall_custom");
});

test("Admin WAF Review & Training UI wires mode switcher, 1-click triage, learn promotion, and exports", async () => {
  const doc = createMockDocument();
  const container = doc.createElement("div");

  let currentMode = "enforce";
  let deniedGroups = [
    {
      fingerprint: "GET:/api/search?extrakey,q",
      count: 4,
      ruleId: "waf-query-key-disallowed",
      reason: "Query parameter 'extrakey' is not allowlisted.",
      promotable: true,
      method: "GET",
      routeTemplate: "/api/search",
      queryKeys: ["extrakey", "q"],
      formKeys: [],
      observedScripts: ["Latin"],
      shape: {
        method: "GET",
        routeTemplate: "/api/search",
        queryKeys: ["extrakey", "q"],
        formKeys: [],
        observedScripts: ["Latin"],
      },
    },
    {
      fingerprint: "GET:/.env",
      count: 9,
      ruleId: "waf-probe-path",
      reason: "Known scanner or probe path rejected.",
      promotable: false,
      method: "GET",
      routeTemplate: "/.env",
      queryKeys: [],
      formKeys: [],
      observedScripts: [],
      shape: { method: "GET", routeTemplate: "/.env", queryKeys: [], formKeys: [], observedScripts: [] },
    },
  ];
  let learnedShapes = [
    {
      fingerprint: "POST:/api/custom-hook?source|event,tag",
      hits: 3,
      wouldBlock: true,
      promotable: true,
      shape: {
        method: "POST",
        routeTemplate: "/api/custom-hook",
        queryKeys: ["source"],
        formKeys: ["event", "tag"],
        observedScripts: ["Latin"],
      },
    },
  ];
  const calls = [];

  const mockFetch = async (url, opts = {}) => {
    const method = (opts.method || "GET").toUpperCase();
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ method, url, body });

    if (url.startsWith("./api/admin/waf/status")) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            mode: currentMode,
            routeCount: 24,
            learnedRuleCount: 1,
            allowedScripts: ["Common", "Latin"],
            counts: { allowed: 120, denied: 13, shadow: 2, learned: 3 },
            deniedGroups,
            learnedShapes,
          };
        },
      };
    }
    if (url === "./api/admin/waf/mode" && method === "POST") {
      currentMode = body.mode;
      return { ok: true, status: 200, async json() { return { ok: true, mode: currentMode }; } };
    }
    if (url === "./api/admin/waf/approve" && method === "POST") {
      deniedGroups = deniedGroups.filter((g) => g.fingerprint !== body.fingerprint);
      learnedShapes = learnedShapes.filter((s) => s.fingerprint !== body.fingerprint);
      return { ok: true, status: 200, async json() { return { ok: true, approved: true, fingerprint: body.fingerprint }; } };
    }
    if (url === "./api/admin/waf/dismiss" && method === "POST") {
      deniedGroups = deniedGroups.filter((g) => g.fingerprint !== body.fingerprint);
      return { ok: true, status: 200, async json() { return { ok: true, dismissed: true, fingerprint: body.fingerprint }; } };
    }
    if (url.startsWith("./api/admin/waf/export")) {
      if (url.includes("format=caddy")) {
        return { ok: true, status: 200, async json() { return { ok: true, format: "caddy", snippet: "(lsl_waf) { respond 403 }" }; } };
      }
      if (url.includes("format=cf")) {
        return { ok: true, status: 200, async json() { return { ok: true, format: "cf", ruleset: { phase: "http_request_firewall_custom", rules: [] } }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true, format: "json", policy: { mode: currentMode, routes: [] } }; } };
    }
    return { ok: false, status: 404, async json() { return { ok: false, error: "Not found" }; } };
  };

  // Preview helper check
  assert.equal(
    formatNarrowRulePreview(deniedGroups[0]),
    "Allow GET /api/search query:[extrakey, q]",
  );

  const panel = renderAdminWafPanel({ containerEl: container, fetchImpl: mockFetch, doc });
  await panel.ready;

  // Verify KPI cards and non-promotable vs promotable actions
  assert.equal(panel.getState().mode, "enforce");
  const approveBtns = panel.root.querySelectorAll((el) => el.getAttribute("data-action") === "approve");
  const dismissBtns = panel.root.querySelectorAll((el) => el.getAttribute("data-action") === "dismiss");
  assert.equal(approveBtns.length, 1); // Only promotable shape gets Allow This Shape
  assert.equal(dismissBtns.length, 2); // Both get Dismiss

  // Switch mode to learn
  await panel.setMode("learn");
  assert.equal(panel.getState().mode, "learn");

  // Approve denied promotable shape & dismiss probe shape
  await panel.approveFingerprint("GET:/api/search?extrakey,q");
  await panel.dismissFingerprint("GET:/.env");
  assert.equal(panel.getState().deniedGroups.length, 0);

  // Promote selected learned shape
  const promoRes = await panel.promoteSelectedShapes(["POST:/api/custom-hook?source|event,tag"]);
  assert.equal(promoRes.ok, true);
  assert.equal(promoRes.promoted, 1);
  assert.equal(panel.getState().learnedShapes.length, 0);

  // Export Caddy, CF, and JSON
  const caddyExp = await panel.exportPolicy("caddy");
  assert.ok(caddyExp.output.includes("(lsl_waf)"));
  const cfExp = await panel.exportPolicy("cf");
  assert.ok(cfExp.output.includes("http_request_firewall_custom"));
  const jsonExp = await panel.exportPolicy("json");
  assert.ok(jsonExp.output.includes('"mode": "learn"'));

  // Verify embedded mount in renderAdminObservabilityPanel works cleanly
  const obsContainer = doc.createElement("div");
  const obsPanel = renderAdminObservabilityPanel({
    containerEl: obsContainer,
    doc,
    fetchImpl: async (url, opts) => {
      if (url.startsWith("./api/admin/metrics")) {
        return { ok: true, status: 200, async json() { return { ok: true, backend: "memory", totals: {}, series: [], topRoutes: [] }; } };
      }
      if (url.startsWith("./api/admin/logs")) {
        return { ok: true, status: 200, async json() { return { ok: true, backend: "memory", total: 0, logs: [] }; } };
      }
      return mockFetch(url, opts);
    },
  });
  await obsPanel.ready;
  assert.ok(obsPanel.wafPanel);
  assert.ok(obsPanel.root.querySelectorAll((el) => el.getAttribute("data-testid") === "admin-waf-panel").length === 1);
});

test("Edge WAF matches shared declarative WAF parity vectors (tests/fixtures/waf-parity-vectors.json)", async () => {
  const vectors = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "tests/fixtures/waf-parity-vectors.json"), "utf8"),
  );

  for (const v of vectors.unicodeText) {
    const res = checkWafUnicodeText(v.text, { allowedScripts: v.scripts });
    assert.equal(res.ok, v.allow, `Unicode parity mismatch on ${v.id}: got ${JSON.stringify(res)}`);
  }

  const state = createEdgeWafState({ mode: "enforce" });
  for (const r of vectors.requests) {
    const urlStr = `https://lsl.example${r.path}`;
    const headers = new Headers(r.headers || {});
    const req = { method: r.method, url: urlStr, headers };
    const decision = await evaluateEdgeWafRequest(req, new URL(urlStr), state, {
      bodyText: r.method === "POST" ? "{}" : "",
    });
    assert.equal(decision.allow, r.allow, `Request parity allow mismatch on ${r.id}`);
    if (!r.allow && r.status) {
      assert.equal(decision.status, r.status, `Request parity status mismatch on ${r.id}`);
    }
  }
});

test("RacketScript-compiled waf-core.js exposes single-source core/waf.rkt bridge APIs", () => {
  const pol = wafCore.compileDefaultEdgeWafPolicy("enforce", ["Latin", "Common"], "Edge Test");
  assert.equal(pol.worldTitle, "Edge Test");
  assert.equal(pol.mode, "enforce");
  assert.ok(Array.isArray(pol.routes) && pol.routes.length >= 7);

  // Positional allowedScripts array support
  assert.equal(wafCore.checkWafUnicodeText("Привет мир", ["Latin", "Common"]).ok, false);
  assert.equal(wafCore.checkWafUnicodeText("Привет мир", ["Latin", "Common", "Cyrillic"]).ok, true);

  // Strict route allowlist enforcement when enforceRoutes is true (default)
  const deniedRoute = wafCore.evaluateWafRequest(pol, { method: "GET", rawPath: "/unlisted-route" });
  assert.equal(deniedRoute.allow, false);
  assert.equal(deniedRoute.status, 403);
  assert.equal(deniedRoute.ruleId, "waf-route-disallowed");

  const allowedRoute = wafCore.evaluateWafRequest(pol, { method: "GET", rawPath: "/api/admin/waf/status?limit=10" });
  assert.equal(allowedRoute.allow, true);

  // Caddy, Cloudflare, and JSON exports directly from core/waf.rkt
  assert.ok(wafCore.exportWafPolicy(pol, "caddy").snippet.includes("(lsl_waf) {"));
  assert.equal(wafCore.exportWafPolicy(pol, "cf").ruleset.phase, "http_request_firewall_custom");
  assert.equal(wafCore.exportWafPolicy(pol, "json").policy.worldTitle, "Edge Test");
});
