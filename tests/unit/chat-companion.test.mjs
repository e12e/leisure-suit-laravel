import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import {
  buildCompanionContext,
  createChatCompanionController,
  isAllowedOllamaUrl,
  parseCompanionModelOutput,
  validateProposedAction,
} from "../../adapters/browser/web/chat-companion.js";
import { handleAiChatTurn } from "../../adapters/edge/cloudflare/src/edge/chat-turn.js";
import * as vault from "../../adapters/edge/cloudflare/src/edge/vault.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

const TEST_MASTER_KEY = "lsl-unit-master-key-00000000000000000000001";
const TEST_KEY_GEMINI = "lsl-test-gemini-chat-secret-00000009x2a";
const TEST_KEY_OPENROUTER = "lsl-test-openrouter-chat-secret-000008888";

function createSimpleD1(initialSql = "") {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  if (initialSql) sqlite.exec(initialSql);
  function makeBound(sql, params = []) {
    const stmt = sqlite.prepare(sql);
    return {
      _sql: sql,
      _params: params,
      bind(...args) {
        for (const a of args) {
          if (a === undefined) throw new TypeError("D1_TYPE_ERROR: undefined");
        }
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
    _sqlite: sqlite,
    prepare(sql) {
      return makeBound(sql, []);
    },
    async batch(stmts) {
      sqlite.exec("BEGIN IMMEDIATE;");
      try {
        const out = [];
        for (const b of stmts) {
          const stmt = sqlite.prepare(b._sql);
          if (stmt.columns().length > 0) {
            out.push({ results: stmt.all(...b._params).map((r) => ({ ...r })), success: true });
          } else {
            const info = stmt.run(...b._params);
            out.push({ results: [], success: true, meta: { changes: Number(info.changes ?? 0) } });
          }
        }
        sqlite.exec("COMMIT;");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK;");
        throw err;
      }
    },
    async exec(sql) {
      sqlite.exec(sql);
      return { count: 1 };
    },
  };
}

async function seedAuthUserAndSession(
  db,
  {
    userId = "u-chat-1",
    handle = "chat_tester",
    credId = "cred-chat-1",
    sessionId = "sess-chat-1",
    sessionToken = "tok-chat-sess-1",
  } = {},
) {
  const tokenHash = crypto.createHash("sha256").update(sessionToken).digest("hex");
  await db
    .prepare("INSERT INTO users (id, handle, display_name, passkey_user_id) VALUES (?, ?, ?, ?)")
    .bind(userId, handle, handle, `pk-${userId}`)
    .run();
  await db
    .prepare(
      "INSERT INTO passkey_credentials (id, user_id, passkey_user_id, credential_public_key, credential_device_type) VALUES (?, ?, ?, ?, 'singleDevice')",
    )
    .bind(credId, userId, `pk-${userId}`, new Uint8Array([1, 2, 3]))
    .run();
  await db
    .prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)")
    .bind(sessionId, userId, tokenHash, Date.now() + 3600_000)
    .run();
  return {
    userId,
    handle,
    credId,
    sessionId,
    sessionToken,
    cookie: `lsl_session=${sessionToken}`,
  };
}

async function seedGrant(
  db,
  {
    userId,
    sessionId,
    credId,
    scope = "vault_write",
    token = "grant-chat-tok-1",
    expiresAt = Date.now() + 120_000,
  } = {},
) {
  const grantHash = crypto.createHash("sha256").update(token).digest("hex");
  await db
    .prepare(
      "INSERT INTO step_up_grants (id, user_id, session_id, credential_id, scope, grant_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(crypto.randomUUID(), userId, sessionId, credId, scope, grantHash, expiresAt)
    .run();
  return token;
}

function createMockDocument() {
  class MockElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDocument;
      this.id = "";
      this.className = "";
      this.type = "";
      this.name = "";
      this.value = "";
      this.placeholder = "";
      this.checked = false;
      this.disabled = false;
      this.selected = false;
      this.htmlFor = "";
      this.rows = 0;
      this.maxLength = 0;
      this.open = false;
      this.returnValue = "";
      this.attributes = {};
      this.children = [];
      this.listeners = new Map();
      this._textContent = "";
    }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent).join("");
    }
    set textContent(val) {
      this._textContent = String(val ?? "");
      this.children = [];
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    }
    getAttribute(k) {
      return this.attributes[k] ?? null;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n) this.children.push(n);
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this._textContent = "";
      this.append(...nodes);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    async dispatchEvent(ev) {
      const event = ev || { type: "click" };
      if (!event.preventDefault) event.preventDefault = () => {};
      if (!event.target) event.target = this;
      const fns = this.listeners.get(event.type) || [];
      for (const fn of fns) {
        await fn(event);
      }
    }
    showModal() {
      this.open = true;
    }
    close(reason = "") {
      this.open = false;
      this.returnValue = reason;
    }
    find(predicate) {
      if (predicate(this)) return this;
      for (const ch of this.children) {
        const hit = ch.find(predicate);
        if (hit) return hit;
      }
      return null;
    }
    findAll(predicate, acc = []) {
      if (predicate(this)) acc.push(this);
      for (const ch of this.children) {
        ch.findAll(predicate, acc);
      }
      return acc;
    }
  }

  const doc = {
    createElement(tag) {
      return new MockElement(tag, doc);
    },
  };
  return doc;
}

test("pure companion helpers bound context, validate actions, parse fenced JSON, and guard Ollama loopback hosts", () => {
  const longText = "x".repeat(1500);
  const longPrompt = "p".repeat(1500);
  const ctx = buildCompanionContext({
    scene: {
      title: "Night Owl Diner",
      room: { id: "diner-floor", name: "The Diner Floor", description: "Rain on glass." },
      companionPrompt: longPrompt,
    },
    vocabulary: {
      verbs: ["look", "examine", "use"],
      visibleThings: [["counter-key", "Counter Key", "thing"]],
      inventory: [],
      exits: [["north", "kitchen", "The Kitchen"]],
      kinds: ["dish"],
    },
    userText: longText,
    history: Array.from({ length: 15 }, (_, idx) => ({
      role: idx % 2 === 0 ? "user" : "assistant",
      text: `turn-${idx}-${"a".repeat(700)}`,
    })),
  });

  assert.equal(ctx.userText.length, 1200);
  assert.equal(ctx.companionPrompt.length, 1200);
  assert.equal(ctx.history.length, 10);
  assert.equal(ctx.history[0].text.startsWith("turn-5-"), true);
  assert.equal(ctx.history[0].text.length, 600);

  const valid = validateProposedAction(
    { verb: "examine", direct: "counter-key", indirect: null, commandText: "examine counter-key" },
    ctx.vocabulary,
  );
  assert.deepEqual(valid, {
    verb: "examine",
    direct: "counter-key",
    indirect: null,
    commandText: "examine counter-key",
  });

  // Command text with mismatched verb is rewritten safely to match validated verb
  const fixedCmd = validateProposedAction(
    { verb: "use", direct: "counter-key", indirect: null, commandText: "delete counter-key" },
    ctx.vocabulary,
  );
  assert.equal(fixedCmd.commandText, "use counter-key");

  // Disallowed / SQL-like verbs are rejected
  assert.equal(validateProposedAction({ verb: "delete", direct: "counter-key" }, ctx.vocabulary), null);
  assert.equal(validateProposedAction({ verb: "DROP TABLE users;" }, ctx.vocabulary), null);
  assert.equal(validateProposedAction({ verb: "eval_js" }, ctx.vocabulary), null);

  // Fenced JSON extraction + invalid verb stripping
  const parsedValid = parseCompanionModelOutput(
    '```json\n{"reply":"Look at the brass key.","proposedAction":{"verb":"examine","direct":"counter-key","indirect":null,"commandText":"examine counter-key"},"confidence":0.92}\n```',
    ctx.vocabulary,
  );
  assert.equal(parsedValid.reply, "Look at the brass key.");
  assert.equal(parsedValid.proposedAction?.verb, "examine");
  assert.equal(parsedValid.confidence, 0.92);

  const parsedBadVerb = parseCompanionModelOutput(
    '{"reply":"Try dropping it.","proposedAction":{"verb":"sql_drop","direct":"users"},"confidence":0.5}',
    ctx.vocabulary,
  );
  assert.equal(parsedBadVerb.reply, "Try dropping it.");
  assert.equal(parsedBadVerb.proposedAction, null);

  const parsedPlain = parseCompanionModelOutput("You are in the Diner Floor.", ctx.vocabulary);
  assert.equal(parsedPlain.reply, "You are in the Diner Floor.");
  assert.equal(parsedPlain.proposedAction, null);

  // Ollama loopback allowlist
  assert.equal(isAllowedOllamaUrl("http://127.0.0.1:11434/api/chat"), true);
  assert.equal(isAllowedOllamaUrl("http://localhost:11434/api/chat"), true);
  assert.equal(isAllowedOllamaUrl("http://[::1]:11434/api/chat"), true);
  assert.equal(isAllowedOllamaUrl("https://evil.example/api/chat"), false);
  assert.equal(isAllowedOllamaUrl("http://169.254.169.254/latest/meta-data"), false);
  assert.equal(isAllowedOllamaUrl("http://user:pass@127.0.0.1:11434/api/chat"), false);
  assert.equal(isAllowedOllamaUrl("file:///etc/passwd"), false);
});

test("Edge handleAiChatTurn enforces auth, CSRF, SSRF, bounds, vault, redirect:manual, verb validation, and secret scrubbing", async () => {
  const schemaSql = fs.readFileSync(
    path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"),
    "utf8",
  );
  const db = createSimpleD1(schemaSql);
  const ada = await seedAuthUserAndSession(db);
  const grantTok = await seedGrant(db, {
    userId: ada.userId,
    sessionId: ada.sessionId,
    credId: ada.credId,
    scope: "vault_write",
  });

  const env = { DB: db, BYOK_MASTER_KEY: TEST_MASTER_KEY };

  // 1. Guest -> 401
  const guestRes = await handleAiChatTurn(
    new Request("https://example.test/api/ai/chat-turn", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "gemini", userText: "look around" }),
    }),
    env,
  );
  assert.equal(guestRes.status, 401);

  // 2. Cross-origin -> 403
  const xoRes = await handleAiChatTurn(
    new Request("https://example.test/api/ai/chat-turn", {
      method: "POST",
      headers: {
        cookie: ada.cookie,
        origin: "https://evil.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ provider: "gemini", userText: "look around" }),
    }),
    env,
  );
  assert.equal(xoRes.status, 403);

  // 3. Missing master key -> 503
  const noMasterRes = await handleAiChatTurn(
    new Request("https://example.test/api/ai/chat-turn", {
      method: "POST",
      headers: { cookie: ada.cookie, "content-type": "application/json" },
      body: JSON.stringify({ provider: "gemini", userText: "look around" }),
    }),
    { DB: db },
  );
  assert.equal(noMasterRes.status, 503);

  // 4. SSRF endpoint override -> 400
  const ssrfRes = await handleAiChatTurn(
    new Request("https://example.test/api/ai/chat-turn", {
      method: "POST",
      headers: { cookie: ada.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        provider: "gemini",
        userText: "look around",
        baseUrl: "https://evil.example/steal",
      }),
    }),
    env,
  );
  assert.equal(ssrfRes.status, 400);
  const ssrfPayload = await ssrfRes.json();
  assert.equal(ssrfPayload.code, "SSRF_FORBIDDEN");

  // 5. Over-limit userText -> 400
  const longTextRes = await handleAiChatTurn(
    new Request("https://example.test/api/ai/chat-turn", {
      method: "POST",
      headers: { cookie: ada.cookie, "content-type": "application/json" },
      body: JSON.stringify({ provider: "gemini", userText: "a".repeat(1201) }),
    }),
    env,
  );
  assert.equal(longTextRes.status, 400);

  // 6. Missing vaulted key -> 422 without secret/stack leak
  const missingKeyRes = await handleAiChatTurn(
    new Request("https://example.test/api/ai/chat-turn", {
      method: "POST",
      headers: { cookie: ada.cookie, "content-type": "application/json" },
      body: JSON.stringify({ provider: "gemini", userText: "look around" }),
    }),
    env,
  );
  assert.equal(missingKeyRes.status, 422);
  const missingKeyJson = await missingKeyRes.json();
  assert.equal(missingKeyJson.ok, false);
  assert.equal(missingKeyJson.code, "VAULT_KEY_MISSING");
  assert.equal(JSON.stringify(missingKeyJson).includes("Error:"), false);

  // Store both Gemini & OpenRouter keys in BYOK vault
  const putGemini = await vault.handlePutVaultKey(
    new Request("https://example.test/api/vault/keys/gemini", {
      method: "PUT",
      headers: {
        cookie: ada.cookie,
        "x-lsl-stepup": grantTok,
        "content-type": "application/json",
      },
      body: JSON.stringify({ apiKey: TEST_KEY_GEMINI }),
    }),
    env,
    "gemini",
  );
  assert.equal(putGemini.status, 200);

  const grantTok2 = await seedGrant(db, {
    userId: ada.userId,
    sessionId: ada.sessionId,
    credId: ada.credId,
    scope: "vault_write",
    token: "grant-chat-tok-2",
  });
  const putOpenRouter = await vault.handlePutVaultKey(
    new Request("https://example.test/api/vault/keys/openrouter", {
      method: "PUT",
      headers: {
        cookie: ada.cookie,
        "x-lsl-stepup": grantTok2,
        "content-type": "application/json",
      },
      body: JSON.stringify({ apiKey: TEST_KEY_OPENROUTER }),
    }),
    env,
    "openrouter",
  );
  assert.equal(putOpenRouter.status, 200);

  const origFetch = globalThis.fetch;
  try {
    // 7. Mocked Gemini valid proposedAction
    globalThis.fetch = async (url, init) => {
      assert.equal(
        String(url).startsWith("https://generativelanguage.googleapis.com/v1beta/models/"),
        true,
      );
      assert.equal(init.redirect, "manual");
      assert.equal(init.headers["x-goog-api-key"], TEST_KEY_GEMINI);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      reply: "Try using the counter key on the service latch.",
                      proposedAction: {
                        verb: "use",
                        direct: "counter-key",
                        indirect: null,
                        commandText: "use counter-key",
                      },
                      confidence: 0.95,
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const gemOkRes = await handleAiChatTurn(
      new Request("https://example.test/api/ai/chat-turn", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({
          provider: "gemini",
          userText: "how do I open the kitchen",
          worldTitle: "Night Owl Diner",
          roomName: "Diner Floor",
          companionPrompt: "Help visitors explore the diner.",
          vocabulary: { verbs: ["look", "examine", "use"], visibleThings: [["counter-key", "Counter Key", "thing"]] },
          history: [{ role: "user", text: "hi" }],
        }),
      }),
      env,
    );
    assert.equal(gemOkRes.status, 200);
    const gemOkJson = await gemOkRes.json();
    assert.equal(gemOkJson.ok, true);
    assert.equal(gemOkJson.provider, "gemini");
    assert.equal(gemOkJson.reply, "Try using the counter key on the service latch.");
    assert.deepEqual(gemOkJson.proposedAction, {
      verb: "use",
      direct: "counter-key",
      indirect: null,
      commandText: "use counter-key",
    });

    // 8. Mocked OpenRouter returning invalid verb -> proposedAction stripped to null
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), "https://openrouter.ai/api/v1/chat/completions");
      assert.equal(init.redirect, "manual");
      assert.equal(init.headers.authorization, `Bearer ${TEST_KEY_OPENROUTER}`);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  reply: `I tried ${TEST_KEY_OPENROUTER} and suggest dropping tables.`,
                  proposedAction: {
                    verb: "drop_table",
                    direct: "users",
                    commandText: "DROP TABLE users",
                  },
                  confidence: 0.3,
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const orInvalidVerbRes = await handleAiChatTurn(
      new Request("https://example.test/api/ai/chat-turn", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({
          provider: "openrouter",
          userText: "delete everything",
          vocabulary: { verbs: ["look", "examine"] },
        }),
      }),
      env,
    );
    assert.equal(orInvalidVerbRes.status, 200);
    const orJson = await orInvalidVerbRes.json();
    assert.equal(orJson.ok, true);
    assert.equal(orJson.provider, "openrouter");
    assert.equal(orJson.proposedAction, null);
    assert.equal(orJson.reply.includes(TEST_KEY_OPENROUTER), false);
    assert.equal(orJson.reply.includes("[REDACTED]"), true);

    // 9. Upstream 302 redirect is rejected with 502 (redirect: "manual")
    globalThis.fetch = async () =>
      new Response("", { status: 302, headers: { location: "https://evil.example" } });
    const redirRes = await handleAiChatTurn(
      new Request("https://example.test/api/ai/chat-turn", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ provider: "gemini", userText: "look" }),
      }),
      env,
    );
    assert.equal(redirRes.status, 502);

    // 10. Upstream error containing secret is scrubbed
    globalThis.fetch = async () =>
      new Response(`Bad API key: ${TEST_KEY_GEMINI}`, { status: 401 });
    const scrubErrRes = await handleAiChatTurn(
      new Request("https://example.test/api/ai/chat-turn", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ provider: "gemini", userText: "look" }),
      }),
      env,
    );
    assert.equal(scrubErrRes.status, 502);
    const scrubErrJson = await scrubErrRes.json();
    assert.equal(scrubErrJson.error.includes(TEST_KEY_GEMINI), false);

    // 11. Rate limiting -> 429
    const rlRes = await handleAiChatTurn(
      new Request("https://example.test/api/ai/chat-turn", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ provider: "gemini", userText: "look" }),
      }),
      {
        ...env,
        RL_AI: { limit: async () => ({ success: false }) },
      },
    );
    assert.equal(rlRes.status, 429);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Browser createChatCompanionController supports Edge, Gemini Nano, and Ollama with deterministic execution", async () => {
  const doc = createMockDocument();
  const dialogEl = doc.createElement("dialog");
  const titleEl = doc.createElement("h2");
  const bodyEl = doc.createElement("div");
  const closeBtnEl = doc.createElement("button");

  const executedActions = [];
  const spokenReplies = [];
  const edgeFetchCalls = [];

  const controller = createChatCompanionController({
    dialogEl,
    titleEl,
    bodyEl,
    closeBtnEl,
    doc,
    edgeAvailable: true,
    getScene: () => ({
      title: "Night Owl Diner",
      companionPrompt: "Ask me about the diner booths or kitchen latch.",
      room: { id: "diner-floor", name: "The Diner Floor", description: "Neon sign outside." },
      things: [{ id: "counter-key", name: "Counter Key", kind: "thing" }],
    }),
    getVocabulary: () => ({
      verbs: ["look", "examine", "use"],
      visibleThings: [["counter-key", "Counter Key", "thing"]],
      inventory: [],
      exits: [],
      kinds: ["dish"],
    }),
    onExecuteAction: async (verb, direct, indirect, payload, commandText) => {
      executedActions.push({ verb, direct, indirect, payload, commandText });
      return { ok: true, messages: [`Ran ${commandText}`] };
    },
    onSpeakReply: async (text) => {
      spokenReplies.push(text);
    },
    fetchImpl: async (url, init) => {
      edgeFetchCalls.push({ url, init });
      return new Response(
        JSON.stringify({
          ok: true,
          status: 200,
          provider: "gemini",
          reply: "Look closely at the counter key.",
          proposedAction: {
            verb: "examine",
            direct: "counter-key",
            indirect: null,
            commandText: "examine counter-key",
          },
          confidence: 0.9,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
    globalObj: {},
  });

  controller.open();
  assert.equal(dialogEl.open, true);

  // Persona summary rendered via textContent
  const personaEl = bodyEl.find((el) => el.className.includes("companion-persona-summary"));
  assert.ok(personaEl);
  assert.equal(personaEl.textContent, "Ask me about the diner booths or kitchen latch.");

  // 1. Edge provider turn -> confirm chip -> click executes deterministically
  const edgeTurn = await controller.sendMessage("what is on the counter");
  assert.equal(edgeTurn.ok, true);
  assert.equal(edgeFetchCalls.length, 1);
  assert.equal(edgeFetchCalls[0].url, "./api/ai/chat-turn");

  const runChip = bodyEl.find((el) => el.className.includes("companion-run-chip"));
  assert.ok(runChip);
  assert.equal(runChip.textContent, "Run: examine counter-key");
  assert.equal(executedActions.length, 0);

  await runChip.dispatchEvent({ type: "click" });
  assert.equal(executedActions.length, 1);
  assert.equal(executedActions[0].verb, "examine");
  assert.equal(executedActions[0].direct, "counter-key");

  // Voice reply button invokes onSpeakReply
  const speakBtn = bodyEl.find((el) => el.className.includes("companion-speak-btn"));
  assert.ok(speakBtn);
  await speakBtn.dispatchEvent({ type: "click" });
  assert.deepEqual(spokenReplies, ["Look closely at the counter key."]);

  // 2. Gemini Nano missing -> clear unavailability message
  controller.setProvider("gemini-nano");
  const missingNanoTurn = await controller.sendMessage("hello");
  assert.equal(missingNanoTurn.ok, false);
  assert.equal(controller.getState().statusText.includes("unavailable"), true);

  // 3. Mocked LanguageModel + autoRun -> deterministic execution automatically
  const nanoPrompts = [];
  const nanoController = createChatCompanionController({
    dialogEl: doc.createElement("dialog"),
    titleEl: doc.createElement("h2"),
    bodyEl: doc.createElement("div"),
    doc,
    edgeAvailable: false,
    defaultProvider: "gemini-nano",
    getScene: () => ({ title: "Custom Studio", companionPrompt: "" }),
    getVocabulary: () => ({ verbs: ["look", "search"] }),
    onExecuteAction: async (verb, direct, indirect, payload, commandText) => {
      executedActions.push({ verb, direct, indirect, payload, commandText });
      return { ok: true, messages: ["Searched."] };
    },
    globalObj: {
      LanguageModel: {
        availability: async () => "available",
        create: async () => ({
          prompt: async (text) => {
            nanoPrompts.push(text);
            return JSON.stringify({
              reply: "Searching the studio.",
              proposedAction: {
                verb: "search",
                direct: "notes",
                indirect: null,
                commandText: "search notes",
              },
              confidence: 0.88,
            });
          },
          destroy() {},
        }),
      },
    },
  });

  nanoController.setAutoRun(true);
  const nanoTurn = await nanoController.sendMessage("find notes");
  assert.equal(nanoTurn.ok, true);
  assert.equal(nanoPrompts.length, 1);
  assert.equal(executedActions.length, 2);
  assert.equal(executedActions[1].verb, "search");
  assert.equal(executedActions[1].direct, "notes");

  // 4. Ollama loopback enforcement & success
  let ollamaFetchCount = 0;
  const ollamaController = createChatCompanionController({
    dialogEl: doc.createElement("dialog"),
    titleEl: doc.createElement("h2"),
    bodyEl: doc.createElement("div"),
    doc,
    defaultProvider: "ollama",
    ollamaUrl: "https://evil.example/api/chat",
    getScene: () => ({ title: "Local Test" }),
    getVocabulary: () => ({ verbs: ["look"] }),
    fetchImpl: async () => {
      ollamaFetchCount += 1;
      return new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              reply: "Looking around.",
              proposedAction: { verb: "look", direct: null, indirect: null, commandText: "look" },
              confidence: 0.9,
            }),
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  const blockedOllama = await ollamaController.sendMessage("look");
  assert.equal(blockedOllama.ok, false);
  assert.equal(ollamaFetchCount, 0);
  assert.equal(blockedOllama.error.includes("loopback"), true);

  const okOllamaController = createChatCompanionController({
    dialogEl: doc.createElement("dialog"),
    titleEl: doc.createElement("h2"),
    bodyEl: doc.createElement("div"),
    doc,
    defaultProvider: "ollama",
    getScene: () => ({ title: "Local Test" }),
    getVocabulary: () => ({ verbs: ["look"] }),
    fetchImpl: async (url) => {
      assert.equal(url, "http://127.0.0.1:11434/api/chat");
      ollamaFetchCount += 1;
      return new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              reply: "Looking around.",
              proposedAction: { verb: "look", direct: null, indirect: null, commandText: "look" },
              confidence: 0.9,
            }),
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const okOllama = await okOllamaController.sendMessage("look");
  assert.equal(okOllama.ok, true);
  assert.equal(ollamaFetchCount, 1);
  assert.equal(okOllama.message.proposedAction?.verb, "look");
});

test("chat-companion.js and chat-turn.js preserve zero innerHTML, zero root-absolute paths, and ADR 0017", () => {
  const browserSrc = fs.readFileSync(
    path.join(REPO_ROOT, "adapters/browser/web/chat-companion.js"),
    "utf8",
  );
  const edgeSrc = fs.readFileSync(
    path.join(REPO_ROOT, "adapters/edge/cloudflare/src/edge/chat-turn.js"),
    "utf8",
  );

  assert.equal(/\b(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/.test(browserSrc), false);
  assert.equal(/["'`]\/(?:api|assets|styles|modes|auth)\//.test(browserSrc), false);

  const showcaseRe =
    /["'`](?:leftys-bar|blog-wiki|tiny-linkedin|oregon-trail|where-is-larry|rss-reader|chirper)["'`]/;
  assert.equal(showcaseRe.test(browserSrc), false);
  assert.equal(showcaseRe.test(edgeSrc), false);
});
