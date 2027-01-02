import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import {
  buildTicketPatchAndTest,
  ensureTicketsTable,
  evalTier1InTicket,
  handleTicketsRequest,
  redactTicketData,
} from "../../adapters/edge/cloudflare/src/edge/tickets.js";
import { renderTicketsPanel } from "../../adapters/browser/web/tickets-panel.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

function createMockD1() {
  const sqlite = new DatabaseSync(":memory:");
  function makeBound(sql, params = []) {
    return {
      bind(...args) {
        return makeBound(sql, args);
      },
      async first() {
        const stmt = sqlite.prepare(sql);
        const row = stmt.get(...params);
        return row === undefined ? null : { ...row };
      },
      async all() {
        const stmt = sqlite.prepare(sql);
        return { results: stmt.all(...params).map((r) => ({ ...r })), success: true };
      },
      async run() {
        const stmt = sqlite.prepare(sql);
        const info = stmt.run(...params);
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    };
  }
  return {
    _sqlite: sqlite,
    prepare(sql) {
      return makeBound(sql, []);
    },
  };
}

function makeRequest(method, urlStr, body = undefined) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return new Request(urlStr, init);
}

function createMockDocument() {
  function createNode(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const node = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      children,
      textContent: "",
      value: "",
      parentNode: null,
      get firstChild() {
        return children[0] || null;
      },
      setAttribute(name, val) {
        attrs.set(name, String(val));
      },
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null;
      },
      appendChild(child) {
        child.parentNode = node;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) {
          children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      replaceChildren(...next) {
        children.length = 0;
        for (const c of next) {
          if (c) node.appendChild(c);
        }
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      async dispatch(type) {
        for (const fn of listeners.get(type) || []) {
          await fn({ target: node });
        }
      },
      queryAll(pred, out = []) {
        if (pred(node)) out.push(node);
        for (const c of children) {
          if (c && typeof c.queryAll === "function") c.queryAll(pred, out);
        }
        return out;
      },
    };
    return node;
  }
  return {
    createElement: createNode,
  };
}

test("tickets.js and tickets-panel.js contain zero unsafe DOM or dynamic eval sinks", () => {
  const files = [
    "adapters/edge/cloudflare/src/edge/tickets.js",
    "adapters/browser/web/tickets-panel.js",
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    assert.equal(/\beval\s*\(/.test(src), false, `${rel} must not call eval(`);
    assert.equal(/\bnew\s+Function\b/.test(src), false, `${rel} must not use new Function`);
    assert.equal(/innerHTML/.test(src), false, `${rel} must not use innerHTML`);
    assert.equal(/outerHTML/.test(src), false, `${rel} must not use outerHTML`);
    assert.equal(/insertAdjacentHTML/.test(src), false, `${rel} must not use insertAdjacentHTML`);
  }
});

test("redactTicketData recursively redacts sensitive keys and masks Bearer and sk- tokens", () => {
  const raw = {
    room: "lobby",
    password: "hunter2",
    token: "tok_123",
    secret: "shhh",
    apikey: "k1",
    "api-key": "k2",
    api_key: "k3",
    authorization: `${"Bea" + "rer"} eyJhbGciOiJIUzI1NiJ9.abc`,
    cookie: "sid=xyz",
    email: "user@example.com",
    ssn: "123-45-6789",
    "private-key": `${"-----BEGIN " + "PRIVATE KEY-----"}`,
    nested: {
      note: "Auth header Bearer secret.token.value and key sk-proj-1234567890",
      ok: true,
    },
    list: ["Bearer abcd1234", { secret: "nope", count: 2 }],
  };
  const out = redactTicketData(raw);
  assert.equal(out.room, "lobby");
  assert.equal(out.password, "[REDACTED]");
  assert.equal(out.token, "[REDACTED]");
  assert.equal(out.secret, "[REDACTED]");
  assert.equal(out.apikey, "[REDACTED]");
  assert.equal(out["api-key"], "[REDACTED]");
  assert.equal(out.api_key, "[REDACTED]");
  assert.equal(out.authorization, "[REDACTED]");
  assert.equal(out.cookie, "[REDACTED]");
  assert.equal(out.email, "[REDACTED]");
  assert.equal(out.ssn, "[REDACTED]");
  assert.equal(out["private-key"], "[REDACTED]");
  assert.equal(out.nested.ok, true);
  assert.equal(out.nested.note.includes("secret.token.value"), false);
  assert.equal(out.nested.note.includes("Bearer [REDACTED]"), true);
  assert.equal(out.nested.note.includes("sk-[REDACTED]"), true);
  assert.equal(out.list[0], "Bearer [REDACTED]");
  assert.equal(out.list[1].secret, "[REDACTED]");
  assert.equal(out.list[1].count, 2);
});

test("evalTier1InTicket answers declarative queries and rejects unsafe input", () => {
  const ticket = {
    id: "tkt_1",
    siteId: "site-a",
    route: "/lobby",
    status: "halted",
    errorMessage: "Refused with Bearer tok999",
    snapshot: {
      currentRoom: "lobby",
      flags: { doorOpen: false, api_key: "topsecret" },
    },
    ruleTrace: [{ rule: "check-door", outcome: "error" }],
  };

  const rRoute = evalTier1InTicket(ticket, "route");
  assert.equal(rRoute.ok, true);
  assert.equal(rRoute.value, "/lobby");

  const rRoom = evalTier1InTicket(ticket, "room");
  assert.equal(rRoom.ok, true);
  assert.equal(rRoom.value, "lobby");

  const rFlags = evalTier1InTicket(ticket, "flags");
  assert.equal(rFlags.ok, true);
  assert.equal(rFlags.value.doorOpen, false);
  assert.equal(rFlags.value.api_key, "[REDACTED]");

  const rErr = evalTier1InTicket(ticket, "error");
  assert.equal(rErr.ok, true);
  assert.equal(rErr.value, "Refused with Bearer [REDACTED]");

  const rTrace = evalTier1InTicket(ticket, "trace");
  assert.equal(rTrace.ok, true);
  assert.equal(rTrace.value.length, 1);

  const rSnap = evalTier1InTicket(ticket, "snapshot");
  assert.equal(rSnap.ok, true);
  assert.equal(rSnap.value.currentRoom, "lobby");

  for (const bad of [
    "<script>alert(1)</script>",
    "DROP TABLE site_tickets",
    "require('fs')",
    "(require ffi/unsafe)",
    "ev" + "al('1+1')",
    "fun" + "ction() { return 1; }",
  ]) {
    const res = evalTier1InTicket(ticket, bad);
    assert.equal(res.ok, false, `Expected rejection for: ${bad}`);
  }

  const lslRes = evalTier1InTicket(ticket, "#lang lsl\n(room lobby)", (src) => ({
    ok: src.includes("#lang lsl"),
    rooms: ["lobby"],
  }));
  assert.equal(lslRes.ok, true);
  assert.equal(lslRes.query, "lsl");
});

test("buildTicketPatchAndTest produces redacted unified diff and regression test", () => {
  const ticket = {
    id: "tkt_42",
    siteId: "demo",
    route: "/bar",
    errorMessage: "boom Bearer secret123",
    actionTuple: ["take", "glass", null],
    snapshot: { currentRoom: "bar", password: "pw" },
  };
  const oldSrc = "#lang lsl\n(room bar)\n; old sk-abcd123456";
  const newSrc = "#lang lsl\n(room bar)\n; fixed";
  const out = buildTicketPatchAndTest(ticket, oldSrc, newSrc);

  assert.match(out.patch, /--- a\/sites\/demo\/world\.lsl/);
  assert.match(out.patch, /\+\+\+ b\/sites\/demo\/world\.lsl/);
  assert.match(out.patch, /-; old sk-\[REDACTED\]/);
  assert.match(out.patch, /\+; fixed/);
  assert.equal(out.patch.includes("sk-abcd123456"), false);

  assert.match(out.regressionTest, /#lang racket\/base/);
  assert.match(out.regressionTest, /rackunit/);
  assert.equal(out.regressionTest.includes("secret123"), false);
  assert.equal(out.regressionTest.includes('"pw"'), false);
  assert.equal(out.regressionTest.includes("[REDACTED]"), true);
});

test("handleTicketsRequest enforces fail-closed 401/403 authz, blocks tier 2, and runs full lifecycle", async () => {
  const db = createMockD1();
  await ensureTicketsTable(db);
  await ensureTicketsTable(db); // idempotent

  const base = "https://example.test";
  const owner = { id: "user-owner" };
  const other = { id: "user-other" };
  const admin = { id: "user-admin" };
  const siteId = "site-1";
  const siteOwnerId = owner.id;
  const compileLsl = (src) =>
    src.includes("BROKEN") ? { ok: false, errors: ["syntax error"] } : { ok: true };

  // Unauthenticated -> 401 on GET list and POST eval
  const unauthList = await handleTicketsRequest({
    request: makeRequest("GET", `${base}/api/sites/${siteId}/tickets`),
    db,
    authUser: null,
    isSuperAdmin: false,
    siteOwnerId,
    siteId,
    compileLsl,
  });
  assert.equal(unauthList.status, 401);

  const unauthEval = await handleTicketsRequest({
    request: makeRequest("POST", `${base}/api/sites/${siteId}/tickets/tkt_1/eval`, {
      tier: 1,
      expr: "route",
    }),
    db,
    authUser: null,
    isSuperAdmin: false,
    siteOwnerId,
    siteId,
    compileLsl,
  });
  assert.equal(unauthEval.status, 401);

  // Cross-tenant user -> 403
  const crossList = await handleTicketsRequest({
    request: makeRequest("GET", `${base}/api/sites/${siteId}/tickets`),
    db,
    authUser: other,
    isSuperAdmin: false,
    siteOwnerId,
    siteId,
    compileLsl,
  });
  assert.equal(crossList.status, 403);

  // Route site mismatch -> 403 even for owner
  const mismatch = await handleTicketsRequest({
    request: makeRequest("GET", `${base}/api/sites/site-other/tickets`),
    db,
    authUser: owner,
    isSuperAdmin: false,
    siteOwnerId,
    siteId,
    compileLsl,
  });
  assert.equal(mismatch.status, 403);

  // Owner creates ticket (POST) with sensitive fields
  const createRes = await handleTicketsRequest({
    request: makeRequest("POST", `${base}/api/sites/${siteId}/tickets`, {
      id: "tkt_1",
      sessionId: "sess_1",
      route: "/lounge",
      actionTuple: ["use", "key", "door"],
      snapshot: { currentRoom: "lounge", flags: { locked: true }, secret: "hide-me" },
      ruleTrace: [{ rule: "door-rule", token: "tok-hide" }],
      errorMessage: "Halted with Bearer mysecretjwt",
      originalSource: "#lang lsl\n(room lounge)\n(broken)",
    }),
    db,
    authUser: owner,
    isSuperAdmin: false,
    siteOwnerId,
    siteId,
    compileLsl,
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.ticket.snapshot.secret, "[REDACTED]");
  assert.equal(created.ticket.ruleTrace[0].token, "[REDACTED]");
  assert.equal(created.ticket.errorMessage, "Halted with Bearer [REDACTED]");

  // Owner lists tickets -> 200
  const listRes = await handleTicketsRequest({
    request: makeRequest("GET", `${base}/api/sites/${siteId}/tickets`),
    db,
    authUser: owner,
    isSuperAdmin: false,
    siteOwnerId,
    siteId,
    compileLsl,
  });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.tickets.length, 1);

  // Super admin inspects ticket -> 200
  const inspectRes = await handleTicketsRequest({
    request: makeRequest("GET", `${base}/api/sites/${siteId}/tickets/tkt_1`),
    db,
    authUser: admin,
    isSuperAdmin: true,
    siteOwnerId,
    siteId,
    compileLsl,
  });
  assert.equal(inspectRes.status, 200);
  const inspectBody = await inspectRes.json();
  assert.equal(inspectBody.ticket.id, "tkt_1");

  // Tier 2 ALWAYS returns 403 even for super_admin
  const tier2Res = await handleTicketsRequest({
    request: makeRequest("POST", `${base}/api/sites/${siteId}/tickets/tkt_1/eval`, {
      tier: 2,
      expr: "(+ 1 2)",
    }),
    db,
    authUser: admin,
    isSuperAdmin: true,
    siteOwnerId,
    siteId,
    compileLsl,
  });
  assert.equal(tier2Res.status, 403);
  const tier2Body = await tier2Res.json();
  assert.match(tier2Body.error, /Tier 1/i);

  // Tier 1 eval succeeds -> 200
  const tier1Res = await handleTicketsRequest({
    request: makeRequest("POST", `${base}/api/sites/${siteId}/tickets/tkt_1/eval`, {
      tier: 1,
      expr: "flags",
    }),
    db,
    authUser: owner,
    isSuperAdmin: false,
    siteOwnerId,
    siteId,
    compileLsl,
  });
  assert.equal(tier1Res.status, 200);
  const tier1Body = await tier1Res.json();
  assert.equal(tier1Body.value.locked, true);

  // Hotfix rejected if compileLsl fails -> 400
  const badHotfix = await handleTicketsRequest({
    request: makeRequest("POST", `${base}/api/sites/${siteId}/tickets/tkt_1/hotfix`, {
      source: "#lang lsl\nBROKEN",
    }),
    db,
    authUser: owner,
    isSuperAdmin: false,
    siteOwnerId,
    siteId,
    compileLsl,
  });
  assert.equal(badHotfix.status, 400);

  // Valid hotfix -> 200, status becomes 'patched'
  const hotfixRes = await handleTicketsRequest({
    request: makeRequest("POST", `${base}/api/sites/${siteId}/tickets/tkt_1/hotfix`, {
      source: "#lang lsl\n(room lounge)\n(fixed)",
    }),
    db,
    authUser: owner,
    isSuperAdmin: false,
    siteOwnerId,
    siteId,
    compileLsl,
  });
  assert.equal(hotfixRes.status, 200);
  const hotfixBody = await hotfixRes.json();
  assert.equal(hotfixBody.ticket.status, "patched");
  assert.match(hotfixBody.patch, /\+\(fixed\)/);

  // Resume -> 200, status becomes 'resumed'
  const resumeRes = await handleTicketsRequest({
    request: makeRequest("POST", `${base}/api/sites/${siteId}/tickets/tkt_1/resume`),
    db,
    authUser: admin,
    isSuperAdmin: true,
    siteOwnerId,
    siteId,
    compileLsl,
  });
  assert.equal(resumeRes.status, 200);
  const resumeBody = await resumeRes.json();
  assert.equal(resumeBody.ticket.status, "resumed");

  // Export patch -> 200
  const exportRes = await handleTicketsRequest({
    request: makeRequest("GET", `${base}/api/sites/${siteId}/tickets/tkt_1/export-patch`),
    db,
    authUser: owner,
    isSuperAdmin: false,
    siteOwnerId,
    siteId,
    compileLsl,
  });
  assert.equal(exportRes.status, 200);
  const exportBody = await exportRes.json();
  assert.match(exportBody.patch, /-\(broken\)/);
  assert.match(exportBody.regressionTest, /rackunit/);
});

test("renderTicketsPanel builds accessible UI without unsafe HTML sinks and wires callbacks", async () => {
  const doc = createMockDocument();
  const container = doc.createElement("div");
  const events = [];
  const tickets = [
    {
      id: "tkt_ui_1",
      route: "/lobby",
      status: "halted",
      errorMessage: "Door stuck",
      snapshot: { currentRoom: "lobby", flags: { stuck: true } },
      ruleTrace: [{ rule: "open-door" }],
      originalSource: "#lang lsl\n(room lobby)",
    },
  ];

  const panel = renderTicketsPanel(container, {
    doc,
    tickets,
    onRefresh: async () => events.push(["refresh"]),
    onInspect: async (id) => {
      events.push(["inspect", id]);
      return tickets[0];
    },
    onEvalTier1: async (id, expr) => {
      events.push(["eval", id, expr]);
      return { ok: true, value: "/lobby" };
    },
    onHotfix: async (id, src) => {
      events.push(["hotfix", id, src]);
      return { ticket: { ...tickets[0], status: "patched" }, patch: "+fixed" };
    },
    onResume: async (id) => {
      events.push(["resume", id]);
      return { ticket: { ...tickets[0], status: "resumed" } };
    },
    onExportPatch: async (id) => {
      events.push(["export", id]);
      return { patch: "--- a/w\n+++ b/w" };
    },
    onAnnounce: (msg) => events.push(["announce", msg]),
  });

  assert.equal(panel.statusRegion.getAttribute("role"), "status");
  assert.equal(panel.statusRegion.getAttribute("aria-live"), "polite");

  const input = container.queryAll((n) => n.tagName === "INPUT")[0];
  input.value = "route";
  const buttons = container.queryAll((n) => n.tagName === "BUTTON");
  const findBtn = (label) => buttons.find((b) => b.textContent === label);

  await findBtn("Run Tier 1 Eval").dispatch("click");
  await findBtn("Validate & Apply Hotfix").dispatch("click");
  await findBtn("Resume Session").dispatch("click");
  await findBtn("Export Git Patch").dispatch("click");
  await findBtn("Refresh Tickets").dispatch("click");

  assert.equal(events.some((e) => e[0] === "eval" && e[2] === "route"), true);
  assert.equal(events.some((e) => e[0] === "hotfix"), true);
  assert.equal(events.some((e) => e[0] === "resume"), true);
  assert.equal(events.some((e) => e[0] === "export"), true);
  assert.equal(events.some((e) => e[0] === "refresh"), true);
  assert.equal(panel.getActiveTicket().status, "resumed");
});
