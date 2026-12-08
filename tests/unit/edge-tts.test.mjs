import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

const TEST_MASTER_KEY = "lsl-unit-master-key-00000000000000000000001";
const TEST_KEY_GEMINI = "lsl-test-gemini-tts-secret-000000009x2a";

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

async function seedAuthUserAndSession(db, {
  userId = "u-tts-1",
  handle = "tts_tester",
  credId = "cred-tts-1",
  sessionId = "sess-tts-1",
  sessionToken = "tok-tts-sess-1",
} = {}) {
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
  return { userId, handle, credId, sessionId, sessionToken, cookie: `lsl_session=${sessionToken}` };
}

async function seedGrant(db, {
  userId,
  sessionId,
  credId,
  scope = "vault_write",
  token = "grant-tts-tok-1",
  expiresAt = Date.now() + 120_000,
} = {}) {
  const grantHash = crypto.createHash("sha256").update(token).digest("hex");
  await db
    .prepare(
      "INSERT INTO step_up_grants (id, user_id, session_id, credential_id, scope, grant_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(crypto.randomUUID(), userId, sessionId, credId, scope, grantHash, expiresAt)
    .run();
  return token;
}

test("POST /api/ai/tts enforces auth, CSRF, vault, SSRF, allowlists, rate limits, secret scrubbing, and WAV output", async () => {
  const { default: worker } = await import("../../adapters/edge/cloudflare/src/worker.js");
  const vault = await import("../../adapters/edge/cloudflare/src/edge/vault.js");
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

  // 0. /api/ai/generate-audio MUST remain 404
  const legacyAudioRes = await worker.fetch(
    new Request("https://example.test/api/ai/generate-audio", {
      method: "POST",
      headers: { cookie: ada.cookie, "content-type": "application/json" },
      body: JSON.stringify({ text: "Hello", model: "lyria-3.5" }),
    }),
    env,
  );
  assert.equal(legacyAudioRes.status, 404);

  // 1. Unauthenticated -> 401
  const unauthRes = await worker.fetch(
    new Request("https://example.test/api/ai/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Hello" }),
    }),
    env,
  );
  assert.equal(unauthRes.status, 401);

  // 2. Cross-origin / CSRF -> 403
  const xoRes = await worker.fetch(
    new Request("https://example.test/api/ai/tts", {
      method: "POST",
      headers: {
        cookie: ada.cookie,
        origin: "https://evil.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: "Hello" }),
    }),
    env,
  );
  assert.equal(xoRes.status, 403);

  // 3. Missing master key -> 503
  const noMasterRes = await worker.fetch(
    new Request("https://example.test/api/ai/tts", {
      method: "POST",
      headers: { cookie: ada.cookie, "content-type": "application/json" },
      body: JSON.stringify({ text: "Hello" }),
    }),
    { DB: db },
  );
  assert.equal(noMasterRes.status, 503);

  // 4. Missing vaulted gemini key -> 412
  const noKeyRes = await worker.fetch(
    new Request("https://example.test/api/ai/tts", {
      method: "POST",
      headers: { cookie: ada.cookie, "content-type": "application/json" },
      body: JSON.stringify({ text: "Hello" }),
    }),
    env,
  );
  assert.equal(noKeyRes.status, 412);

  // Store vaulted gemini key for remaining checks
  const putRes = await vault.handlePutVaultKey(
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
  assert.equal(putRes.status, 200);

  // 5. SSRF endpoint override -> 400
  for (const ssrfBody of [
    { text: "Hello", baseUrl: "https://169.254.169.254/" },
    { text: "Hello", config: { endpoint: "https://evil.example/tts" } },
  ]) {
    const res = await worker.fetch(
      new Request("https://example.test/api/ai/tts", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify(ssrfBody),
      }),
      env,
    );
    assert.equal(res.status, 400);
    const payload = await res.json();
    assert.equal(payload.code, "SSRF_FORBIDDEN");
  }

  // 6. Disallowed model -> 400
  for (const badModel of ["gemini-4-hydrogen", "lyria-3.5", "tts-1-hd"]) {
    const res = await worker.fetch(
      new Request("https://example.test/api/ai/tts", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ text: "Hello", model: badModel }),
      }),
      env,
    );
    assert.equal(res.status, 400);
    const payload = await res.json();
    assert.equal(payload.code, "DISALLOWED_MODEL");
  }

  // 7. Empty, oversized text, bad voice (including raw CR/LF/NUL), oversized style -> 400
  for (const badPayload of [
    { text: "" },
    { text: "   \n  " },
    { text: "a".repeat(4001) },
    { text: "Hello", voice: "Kore; --evil" },
    { text: "Hello", voice: "Kore\r" },
    { text: "Hello", voice: "Kore\n" },
    { text: "Hello", voice: "\r" },
    { text: "Hello", voice: "Kore\0" },
    { text: "Hello", voice: 123 },
    { text: "Hello", style: "s".repeat(201) },
  ]) {
    const res = await worker.fetch(
      new Request("https://example.test/api/ai/tts", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify(badPayload),
      }),
      env,
    );
    assert.equal(res.status, 400);
  }

  // 8. Rate-limit exhaustion -> 429 with Retry-After
  const limitedEnv = {
    ...env,
    RL_AI: {
      async limit() {
        return { success: false };
      },
    },
  };
  const rlRes = await worker.fetch(
    new Request("https://example.test/api/ai/tts", {
      method: "POST",
      headers: { cookie: ada.cookie, "content-type": "application/json" },
      body: JSON.stringify({ text: "Hello" }),
    }),
    limitedEnv,
  );
  assert.equal(rlRes.status, 429);
  assert.ok(Number(rlRes.headers.get("retry-after")) > 0);

  // 9. Secret scrubbing on upstream HTTP error and thrown network error
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          error: {
            message: `Invalid key ${TEST_KEY_GEMINI} and prefix ${TEST_KEY_GEMINI.slice(0, 14)}`,
          },
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      );

    const errRes = await worker.fetch(
      new Request("https://example.test/api/ai/tts", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ text: "Show some ID." }),
      }),
      env,
    );
    assert.equal(errRes.status, 502);
    const errText = await errRes.text();
    assert.equal(errText.includes(TEST_KEY_GEMINI), false);
    assert.equal(errText.includes(TEST_KEY_GEMINI.slice(0, 14)), false);
    assert.equal(errText.includes("[REDACTED]"), true);

    globalThis.fetch = async () => {
      throw new Error(`Socket failed with key=${TEST_KEY_GEMINI}`);
    };
    const throwRes = await worker.fetch(
      new Request("https://example.test/api/ai/tts", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ text: "Show some ID." }),
      }),
      env,
    );
    assert.equal(throwRes.status, 502);
    const throwText = await throwRes.text();
    assert.equal(throwText.includes(TEST_KEY_GEMINI), false);
    assert.equal(throwText.includes("[REDACTED]"), true);

    // 10. Valid Gemini 3.8 Interactions TTS call -> WAV output, headers, and last_used_at
    const fakeWav = Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00data\x00\x00\x00\x00", "latin1");
    const recordedCalls = [];
    globalThis.fetch = async (url, init) => {
      recordedCalls.push({ url, init, parsedBody: JSON.parse(init.body) });
      return new Response(
        JSON.stringify({
          steps: [
            {
              type: "model_output",
              content: [
                {
                  type: "audio",
                  mime_type: "audio/wav",
                  data: fakeWav.toString("base64"),
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const ok38Res = await worker.fetch(
      new Request("https://example.test/api/ai/tts", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({
          text: "Welcome to Lefty's.",
          model: "gemini-3.8-flash-tts",
          voice: "Zephyr",
          style: "dry noir",
        }),
      }),
      env,
    );
    assert.equal(ok38Res.status, 200);
    assert.equal(ok38Res.headers.get("cache-control"), "no-store");
    assert.equal(ok38Res.headers.get("x-content-type-options"), "nosniff");
    const ok38Json = await ok38Res.json();
    assert.equal(ok38Json.ok, true);
    assert.equal(ok38Json.model, "gemini-3.8-flash-tts");
    assert.equal(ok38Json.voice, "Zephyr");
    assert.equal(ok38Json.mimeType, "audio/wav");
    assert.equal(ok38Json.audioBase64, fakeWav.toString("base64"));

    assert.equal(recordedCalls.length, 1);
    assert.equal(
      recordedCalls[0].url,
      "https://generativelanguage.googleapis.com/v1beta/interactions",
    );
    assert.equal(recordedCalls[0].init.redirect, "manual");
    assert.equal(recordedCalls[0].init.headers["x-goog-api-key"], TEST_KEY_GEMINI);
    assert.equal(
      recordedCalls[0].parsedBody.input[0].content[0].annotations[0].style,
      "dry noir",
    );
    assert.equal(recordedCalls[0].parsedBody.generation_config.speech_config[0].voice, "Zephyr");

    const secretRow = await db
      .prepare("SELECT last_used_at FROM user_secrets WHERE user_id = ? AND provider = 'gemini'")
      .bind(ada.userId)
      .first();
    assert.ok(secretRow?.last_used_at, "last_used_at must be updated on successful TTS");

    // 11. Valid Gemini 2.5 GenerateContent TTS call returning raw audio/L16 PCM -> RIFF/WAV header wrapping
    const rawPcm = Uint8Array.from([0x01, 0x00, 0xfe, 0xff, 0x10, 0x00, 0xf0, 0xff]);
    globalThis.fetch = async (url, init) => {
      recordedCalls.push({ url, init, parsedBody: JSON.parse(init.body) });
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "audio/L16;codec=pcm;rate=24000",
                      data: Buffer.from(rawPcm).toString("base64"),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const ok25Res = await worker.fetch(
      new Request("https://example.test/api/ai/tts", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({
          text: "Show some ID.",
          model: "gemini-2.5-flash-preview-tts",
        }),
      }),
      env,
    );
    assert.equal(ok25Res.status, 200);
    const ok25Json = await ok25Res.json();
    assert.equal(ok25Json.ok, true);
    assert.equal(ok25Json.model, "gemini-2.5-flash-preview-tts");
    assert.equal(ok25Json.voice, "Kore");
    assert.equal(ok25Json.mimeType, "audio/wav");

    const wavBytes = Buffer.from(ok25Json.audioBase64, "base64");
    assert.equal(wavBytes.length, 44 + rawPcm.length);
    assert.equal(wavBytes.subarray(0, 4).toString("ascii"), "RIFF");
    assert.equal(wavBytes.readUInt32LE(4), 36 + rawPcm.length);
    assert.equal(wavBytes.subarray(8, 12).toString("ascii"), "WAVE");
    assert.equal(wavBytes.subarray(12, 16).toString("ascii"), "fmt ");
    assert.equal(wavBytes.readUInt32LE(16), 16);
    assert.equal(wavBytes.readUInt16LE(20), 1); // PCM
    assert.equal(wavBytes.readUInt16LE(22), 1); // mono
    assert.equal(wavBytes.readUInt32LE(24), 24000);
    assert.equal(wavBytes.readUInt16LE(34), 16);
    assert.equal(wavBytes.subarray(36, 40).toString("ascii"), "data");
    assert.equal(wavBytes.readUInt32LE(40), rawPcm.length);
    assert.deepEqual(new Uint8Array(wavBytes.subarray(44)), rawPcm);

    assert.equal(
      recordedCalls[1].url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent",
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  db._sqlite.close();
});
