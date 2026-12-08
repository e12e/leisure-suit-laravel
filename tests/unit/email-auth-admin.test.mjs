import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import worker from "../../adapters/edge/cloudflare/src/worker.js";
import {
  computeEmailLookup,
  createSaltedEmailRecord,
  sendAuthEmail,
  verifySaltedEmailHash,
} from "../../adapters/edge/cloudflare/src/edge/email.js";
import { initAuthControls } from "../../adapters/browser/web/auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const SCHEMA_SQL = fs.readFileSync(
  path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"),
  "utf8",
);

const TEST_PEPPER = "lsl-email-test-pepper-000000000000000001";
const TEST_ORIGIN = "https://lsl.updraft.work";

function createSimpleD1(initialSql = SCHEMA_SQL) {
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
    },
  };
}

function createMemoryR2() {
  const map = new Map();
  return {
    _map: map,
    async put(key, val) {
      const bytes =
        val instanceof Uint8Array ? new Uint8Array(val) : new Uint8Array(await new Response(val).arrayBuffer());
      map.set(key, { key, bytes });
      return { key, size: bytes.byteLength };
    },
    async delete(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) map.delete(k);
    },
  };
}

function makeReq(urlPath, { method = "POST", body = null, cookie = "", headers = {} } = {}) {
  const initHeaders = new Headers({
    origin: TEST_ORIGIN,
    ...(cookie ? { cookie } : {}),
    ...(body !== null ? { "content-type": "application/json" } : {}),
    ...headers,
  });
  return new Request(`${TEST_ORIGIN}${urlPath}`, {
    method,
    headers: initHeaders,
    ...(body !== null ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
}

async function seedVerifiedUser(db, env, {
  userId = "u-1",
  handle = "alice_test",
  role = "user",
  email = "alice@example.org",
  sessionToken = "sess-tok-1",
} = {}) {
  const { emailLookup, emailSalt, emailHash } = await createSaltedEmailRecord(email, env);
  const tokenHash = crypto.createHash("sha256").update(sessionToken).digest("hex");
  const credId = `cred-${userId}`;
  const sessionId = `sess-${userId}`;
  await db
    .prepare(
      "INSERT INTO users (id, handle, display_name, passkey_user_id, role, email_lookup, email_salt, email_hash, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))",
    )
    .bind(userId, handle, handle, `pk-${userId}`, role, emailLookup, emailSalt, emailHash)
    .run();
  await db
    .prepare(
      "INSERT INTO passkey_credentials (id, user_id, passkey_user_id, credential_public_key, credential_device_type, rp_id) VALUES (?, ?, ?, ?, 'singleDevice', 'lsl.updraft.work')",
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
    cookie: `lsl_session=${sessionToken}`,
    emailLookup,
  };
}

async function seedAccountSecurityGrant(db, { userId, sessionId, credId, token = "grant-sec-1" }) {
  const grantHash = crypto.createHash("sha256").update(token).digest("hex");
  await db
    .prepare(
      "INSERT INTO step_up_grants (id, user_id, session_id, credential_id, scope, grant_hash, expires_at) VALUES (?, ?, ?, ?, 'account_security', ?, ?)",
    )
    .bind(crypto.randomUUID(), userId, sessionId, credId, grantHash, Date.now() + 120_000)
    .run();
  return token;
}

test("email.js hashes email with random per-record salt and keyed HMAC", async () => {
  const env = { EMAIL_HASH_PEPPER: TEST_PEPPER };
  const recA = await createSaltedEmailRecord("  Ada@Example.ORG ", env);
  const recB = await createSaltedEmailRecord("ada@example.org", env);

  assert.equal(recA.emailLookup, recB.emailLookup);
  assert.notEqual(recA.emailSalt, recB.emailSalt);
  assert.notEqual(recA.emailHash, recB.emailHash);
  assert.ok(await verifySaltedEmailHash("ADA@example.org", recA.emailSalt, recA.emailHash, env));
  assert.equal(await verifySaltedEmailHash("other@example.org", recA.emailSalt, recA.emailHash, env), false);
});

test("sendAuthEmail delivers via Resend and scrubs secret on failure", async () => {
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ error: "bad key resend_secret_123456" }), { status: 403 });
  };
  try {
    const res = await sendAuthEmail(
      {
        RESEND_API_KEY: "resend_secret_123456",
        EMAIL_FROM: "LSL <auth@lsl.updraft.work>",
      },
      {
        to: "user@example.org",
        purpose: "register",
        code: "123456",
        magicUrl: "https://lsl.updraft.work/?emailVerifyToken=abc",
        handle: "alice",
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.resend.com/emails");
    const parsedBody = JSON.parse(calls[0].init.body);
    assert.deepEqual(parsedBody.to, ["user@example.org"]);
    assert.match(parsedBody.text, /123456/);
    assert.equal(res.ok, false);
    assert.equal(res.error.includes("resend_secret_123456"), false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("registration requires verified email, enforces zero-plaintext D1 storage, and caps brute-force codes", async () => {
  const db = createSimpleD1();
  const env = {
    DB: db,
    WEBAUTHN_RP_ID: "lsl.updraft.work",
    WEBAUTHN_ORIGIN: TEST_ORIGIN,
    BYOK_MASTER_KEY: TEST_PEPPER,
    EMAIL_VERIFICATION_REQUIRED: "true",
    EMAIL_PROVIDER: "console",
    ALLOW_CONSOLE_EMAIL: "true",
    STATELESS_CHALLENGES: "true",
  };

  try {
    const unverifiedRes = await worker.fetch(
      makeReq("/api/auth/register/options", {
        body: { handle: "new_author", displayName: "New Author" },
      }),
      env,
    );
    assert.equal(unverifiedRes.status, 400);
    const unverifiedJson = await unverifiedRes.json();
    assert.equal(unverifiedJson.code, "EMAIL_VERIFICATION_REQUIRED");

    const plainEmail = "secret.author+test@example.org";
    const startRes = await worker.fetch(
      makeReq("/api/auth/email/register/start", {
        body: { handle: "new_author", email: plainEmail },
      }),
      env,
    );
    assert.equal(startRes.status, 200);
    const startJson = await startRes.json();
    assert.equal(startJson.sent, true);
    assert.match(startJson.devCode, /^\d{6}$/);

    // Verify D1 stores ZERO plaintext email anywhere
    const tokenRows = (await db.prepare("SELECT * FROM email_tokens").all()).results;
    assert.equal(tokenRows.length, 1);
    assert.equal(JSON.stringify(tokenRows).includes(plainEmail), false);
    assert.equal(JSON.stringify(tokenRows).includes("secret.author"), false);

    // Wrong codes lock out after 5 attempts
    for (let i = 0; i < 4; i += 1) {
      const badRes = await worker.fetch(
        makeReq("/api/auth/email/register/verify", {
          body: { handle: "new_author", email: plainEmail, code: "000000" },
        }),
        env,
      );
      assert.equal(badRes.status, 401);
    }
    const lockedRes = await worker.fetch(
      makeReq("/api/auth/email/register/verify", {
        body: { handle: "new_author", email: plainEmail, code: "000000" },
      }),
      env,
    );
    assert.equal(lockedRes.status, 429);
    assert.equal((await lockedRes.json()).code, "EMAIL_CODE_LOCKED");

    // Re-issue fresh code and verify via 6-digit code
    const restartRes = await worker.fetch(
      makeReq("/api/auth/email/register/start", {
        body: { handle: "new_author", email: plainEmail },
      }),
      env,
    );
    const restartJson = await restartRes.json();
    const verifyRes = await worker.fetch(
      makeReq("/api/auth/email/register/verify", {
        body: { handle: "new_author", email: plainEmail, code: restartJson.devCode },
      }),
      env,
    );
    assert.equal(verifyRes.status, 200);
    const verifyJson = await verifyRes.json();
    assert.equal(verifyJson.verified, true);
    assert.ok(verifyJson.emailVerificationToken.startsWith("ev1."));

    // Passkey registration options now succeed with handle-bound emailVerificationToken
    const optRes = await worker.fetch(
      makeReq("/api/auth/register/options", {
        body: {
          handle: "new_author",
          displayName: "New Author",
          emailVerificationToken: verifyJson.emailVerificationToken,
        },
      }),
      env,
    );
    assert.equal(optRes.status, 200);
    const optJson = await optRes.json();
    assert.ok(optJson.challengeId);
    assert.ok(optJson.options?.challenge);

    // Mismatched handle rejected
    const wrongHandleRes = await worker.fetch(
      makeReq("/api/auth/register/options", {
        body: {
          handle: "different_handle",
          displayName: "Diff",
          emailVerificationToken: verifyJson.emailVerificationToken,
        },
      }),
      env,
    );
    assert.equal(wrongHandleRes.status, 400);

    // Existing authenticated user adding a backup passkey (#2) skips email re-verification
    const existing = await seedVerifiedUser(db, env, {
      userId: "u-existing",
      handle: "backup_owner",
      email: "backup.owner@example.org",
      sessionToken: "sess-backup",
    });
    const backupOptRes = await worker.fetch(
      makeReq("/api/auth/register/options", {
        cookie: existing.cookie,
        body: { handle: "backup_owner", displayName: "Backup Owner" },
      }),
      env,
    );
    assert.equal(backupOptRes.status, 200);
  } finally {
    db._sqlite.close();
  }
});

test("email recovery prevents enumeration, validates salted email hash, and revokes old sessions", async () => {
  const db = createSimpleD1();
  const env = {
    DB: db,
    WEBAUTHN_RP_ID: "lsl.updraft.work",
    WEBAUTHN_ORIGIN: TEST_ORIGIN,
    BYOK_MASTER_KEY: TEST_PEPPER,
    EMAIL_PROVIDER: "console",
    ALLOW_CONSOLE_EMAIL: "true",
  };

  try {
    const user = await seedVerifiedUser(db, env, {
      userId: "u-rec",
      handle: "recover_me",
      email: "recover.me@example.org",
      sessionToken: "old-session-secret",
    });
    await db
      .prepare("INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope) VALUES ('mcp-1', ?, 'cli', 'hash-1', 'read-write')")
      .bind(user.userId)
      .run();

    // Unknown email returns identical 200 sent:true with no devCode (zero enumeration)
    const unknownRes = await worker.fetch(
      makeReq("/api/auth/recovery/email/start", { body: { email: "nobody@example.org" } }),
      env,
    );
    assert.equal(unknownRes.status, 200);
    const unknownJson = await unknownRes.json();
    assert.equal(unknownJson.sent, true);
    assert.equal(unknownJson.devCode, undefined);

    // Email alone (no handle) triggers recovery code + magic link
    const recStartRes = await worker.fetch(
      makeReq("/api/auth/recovery/email/start", { body: { email: "RECOVER.ME@example.org" } }),
      env,
    );
    assert.equal(recStartRes.status, 200);
    const recStartJson = await recStartRes.json();
    assert.equal(recStartJson.sent, true);
    assert.ok(recStartJson.devMagicUrl);

    const magicToken = new URL(recStartJson.devMagicUrl).searchParams.get("recoveryToken");
    assert.ok(magicToken);

    const recVerRes = await worker.fetch(
      makeReq("/api/auth/recovery/email/verify", { body: { magicToken } }),
      env,
    );
    assert.equal(recVerRes.status, 200);
    const recVerJson = await recVerRes.json();
    assert.equal(recVerJson.recovered, true);
    assert.equal(recVerJson.method, "email_magic_link");
    assert.equal(recVerJson.user.handle, "recover_me");

    const setCookie = recVerRes.headers.get("set-cookie") || "";
    assert.match(setCookie, /lsl_session=/);

    // Old session rejected; MCP token revoked
    const oldMeRes = await worker.fetch(
      makeReq("/api/auth/me", { method: "GET", cookie: user.cookie }),
      env,
    );
    assert.equal((await oldMeRes.json()).authenticated, false);

    const mcpRow = await db.prepare("SELECT revoked_at FROM mcp_tokens WHERE id = 'mcp-1'").first();
    assert.ok(mcpRow.revoked_at);
  } finally {
    db._sqlite.close();
  }
});

test("SUPER_ADMIN_EMAILS and SUPER_ADMIN_EMAIL_HASHES elevate role and guard /api/admin/* with step-up", async () => {
  const db = createSimpleD1();
  const r2 = createMemoryR2();
  const adminEmail = "root.operator@example.org";
  const adminHash = await computeEmailLookup(adminEmail, { EMAIL_HASH_PEPPER: TEST_PEPPER });

  const env = {
    DB: db,
    SITE_ASSETS: r2,
    WEBAUTHN_RP_ID: "lsl.updraft.work",
    WEBAUTHN_ORIGIN: TEST_ORIGIN,
    BYOK_MASTER_KEY: TEST_PEPPER,
    SUPER_ADMIN_EMAIL_HASHES: adminHash,
  };

  try {
    const superAdmin = await seedVerifiedUser(db, env, {
      userId: "u-sa",
      handle: "root_op",
      role: "user",
      email: adminEmail,
      sessionToken: "sa-sess",
    });
    const regularUser = await seedVerifiedUser(db, env, {
      userId: "u-reg",
      handle: "writer_one",
      role: "user",
      email: "writer@example.org",
      sessionToken: "reg-sess",
    });

    await db
      .prepare(
        "INSERT INTO sites (id, owner_user_id, slug, title, state_json, published) VALUES ('site-1', ?, 'my-wiki', 'My Wiki', '{}', 1)",
      )
      .bind(regularUser.userId)
      .run();
    await db
      .prepare(
        "INSERT INTO site_assets (id, owner_user_id, site_slug, asset_kind, mime_type, byte_size, sha256, r2_key) VALUES ('ast-1', ?, 'my-wiki', 'plate', 'image/png', 4, 'deadbeef', 'u/writer_one/my-wiki/plate.png')",
      )
      .bind(regularUser.userId)
      .run();
    await r2.put("u/writer_one/my-wiki/plate.png", new Uint8Array([1, 2, 3, 4]));

    // Role elevated dynamically from SUPER_ADMIN_EMAIL_HASHES
    const meSa = await (
      await worker.fetch(makeReq("/api/auth/me", { method: "GET", cookie: superAdmin.cookie }), env)
    ).json();
    assert.equal(meSa.user.role, "super_admin");
    assert.equal(meSa.user.emailVerified, true);

    // Regular user gets 403 on /api/admin/overview
    const regAdminRes = await worker.fetch(
      makeReq("/api/admin/overview", { method: "GET", cookie: regularUser.cookie }),
      env,
    );
    assert.equal(regAdminRes.status, 403);

    // Super admin reads overview & users without email hashes leaked
    const ovRes = await worker.fetch(
      makeReq("/api/admin/overview", { method: "GET", cookie: superAdmin.cookie }),
      env,
    );
    assert.equal(ovRes.status, 200);
    const ovJson = await ovRes.json();
    assert.equal(ovJson.overview.totalUsers, 2);
    assert.equal(ovJson.overview.publishedSites, 1);

    const usersRes = await worker.fetch(
      makeReq("/api/admin/users", { method: "GET", cookie: superAdmin.cookie }),
      env,
    );
    const usersJson = await usersRes.json();
    assert.equal(usersJson.users.length, 2);
    assert.equal(JSON.stringify(usersJson).includes("email_hash"), false);
    assert.equal(JSON.stringify(usersJson).includes("email_salt"), false);

    // Mutating admin route requires account_security step-up grant
    const noStepUp = await worker.fetch(
      makeReq(`/api/admin/users/${regularUser.userId}/role`, {
        method: "PATCH",
        cookie: superAdmin.cookie,
        body: { role: "admin" },
      }),
      env,
    );
    assert.equal(noStepUp.status, 403);
    assert.equal((await noStepUp.json()).code, "STEP_UP_REQUIRED");

    const g1 = await seedAccountSecurityGrant(db, {
      userId: superAdmin.userId,
      sessionId: superAdmin.sessionId,
      credId: superAdmin.credId,
      token: "sa-grant-1",
    });
    const roleRes = await worker.fetch(
      makeReq(`/api/admin/users/${regularUser.userId}/role`, {
        method: "PATCH",
        cookie: superAdmin.cookie,
        headers: { "x-lsl-stepup": g1 },
        body: { role: "admin" },
      }),
      env,
    );
    assert.equal(roleRes.status, 200);
    assert.equal((await roleRes.json()).user.storedRole, "admin");

    // Step-up grant is single-use: reusing g1 fails
    const reuseRes = await worker.fetch(
      makeReq("/api/admin/sites/site-1", {
        method: "DELETE",
        cookie: superAdmin.cookie,
        headers: { "x-lsl-stepup": g1 },
      }),
      env,
    );
    assert.equal(reuseRes.status, 403);

    const g2 = await seedAccountSecurityGrant(db, {
      userId: superAdmin.userId,
      sessionId: superAdmin.sessionId,
      credId: superAdmin.credId,
      token: "sa-grant-2",
    });
    const delRes = await worker.fetch(
      makeReq("/api/admin/sites/site-1", {
        method: "DELETE",
        cookie: superAdmin.cookie,
        headers: { "x-lsl-stepup": g2 },
      }),
      env,
    );
    assert.equal(delRes.status, 200);
    const delJson = await delRes.json();
    assert.equal(delJson.deleted, true);
    assert.equal(delJson.deletedAssets, 1);
    assert.equal(r2._map.size, 0);
  } finally {
    db._sqlite.close();
  }
});

test("browser auth controller exposes email verification and recovery flows", async () => {
  const calls = [];
  const jsonHeaders = { "content-type": "application/json" };
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init?.method || "GET" });
    if (url === "./api/auth/me") {
      return new Response(
        JSON.stringify({
          ok: true,
          authenticated: false,
          emailVerificationRequired: true,
          emailProviderConfigured: true,
          user: null,
        }),
        { status: 200, headers: jsonHeaders },
      );
    }
    if (url === "./api/auth/email/register/start") {
      return new Response(JSON.stringify({ ok: true, sent: true, mode: "console", devCode: "654321" }), {
        status: 200,
        headers: jsonHeaders,
      });
    }
    if (url === "./api/auth/email/register/verify") {
      return new Response(
        JSON.stringify({ ok: true, verified: true, handle: "ada", emailVerificationToken: "ev1.mock.sig" }),
        { status: 200, headers: jsonHeaders },
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: jsonHeaders });
  };

  const ctrl = initAuthControls(
    { announce() {}, getWorldId() { return "leftys-bar"; }, notifyAuthChanged() {} },
    {
      edgeUrl: TEST_ORIGIN,
      fetchImpl,
      locationObj: { protocol: "https:", hostname: "lsl.updraft.work", search: "", href: TEST_ORIGIN },
      navigatorObj: {},
    },
  );
  await ctrl.probeSession();
  const startOut = await ctrl.startEmailVerification({ handle: "ada", email: "ada@example.org" });
  assert.equal(startOut.ok, true);
  assert.equal(startOut.devCode, "654321");

  const verOut = await ctrl.verifyEmailRegistrationCode({
    handle: "ada",
    email: "ada@example.org",
    code: "654321",
  });
  assert.equal(verOut.ok, true);
  assert.equal(verOut.emailVerificationToken, "ev1.mock.sig");
  assert.ok(calls.some((c) => c.url === "./api/auth/email/register/start"));
  assert.ok(calls.some((c) => c.url === "./api/auth/email/register/verify"));
});

test("GAP-08 & GAP-09: non-local WEBAUTHN_ORIGIN fails closed on localhost proxy URLs and missing email pepper", async () => {
  const db = createSimpleD1();
  try {
    const prodEnv = {
      DB: db,
      WEBAUTHN_RP_ID: "lsl.updraft.work",
      WEBAUTHN_ORIGIN: TEST_ORIGIN,
      EMAIL_PROVIDER: "console",
      STATELESS_CHALLENGES: "true",
    };

    const proxyReq = new Request("http://localhost:8787/api/auth/email/register/start", {
      method: "POST",
      headers: {
        origin: TEST_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ handle: "alice_test", email: "alice@example.org" }),
    });
    const proxyRes = await worker.fetch(proxyReq, prodEnv);
    assert.equal(proxyRes.status, 503);
    const proxyJson = await proxyRes.json();
    assert.equal(proxyJson.ok, false);
    assert.equal(proxyJson.devCode, undefined);
    assert.equal(proxyJson.mode, undefined);

    await assert.rejects(
      () => computeEmailLookup("alice@example.org", { RESEND_API_KEY: "re_test_12345" }),
      /EMAIL_PEPPER_UNCONFIGURED/,
    );
    await assert.rejects(
      () => computeEmailLookup("alice@example.org", { WEBAUTHN_ORIGIN: TEST_ORIGIN }),
      /EMAIL_PEPPER_UNCONFIGURED/,
    );
  } finally {
    db._sqlite.close();
  }
});

test("GAP-17: email recovery and registration endpoints return structured 503 EMAIL_PEPPER_UNCONFIGURED instead of throwing", async () => {
  const db = createSimpleD1();
  try {
    const noPepperProdEnv = {
      DB: db,
      WEBAUTHN_RP_ID: "lsl.updraft.work",
      WEBAUTHN_ORIGIN: TEST_ORIGIN,
      RESEND_API_KEY: "re_test_12345",
    };

    const recStartRes = await worker.fetch(
      makeReq("/api/auth/recovery/email/start", {
        body: { email: "alice@example.org" },
      }),
      noPepperProdEnv,
    );
    assert.equal(recStartRes.status, 503);
    const recStartJson = await recStartRes.json();
    assert.equal(recStartJson.ok, false);
    assert.equal(recStartJson.code, "EMAIL_PEPPER_UNCONFIGURED");

    const recVerifyRes = await worker.fetch(
      makeReq("/api/auth/recovery/email/verify", {
        body: { email: "alice@example.org", code: "123456" },
      }),
      noPepperProdEnv,
    );
    assert.equal(recVerifyRes.status, 503);
    const recVerifyJson = await recVerifyRes.json();
    assert.equal(recVerifyJson.ok, false);
    assert.equal(recVerifyJson.code, "EMAIL_PEPPER_UNCONFIGURED");

    const noPepperLocalResendEnv = {
      DB: db,
      RESEND_API_KEY: "re_test_12345",
    };
    const localReq = (urlPath, body) =>
      new Request(`http://localhost:8787${urlPath}`, {
        method: "POST",
        headers: {
          origin: "http://localhost:8787",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

    const regStartRes = await worker.fetch(
      localReq("/api/auth/email/register/start", { handle: "alice_test", email: "alice@example.org" }),
      noPepperLocalResendEnv,
    );
    assert.equal(regStartRes.status, 503);
    assert.equal((await regStartRes.json()).code, "EMAIL_PEPPER_UNCONFIGURED");

    const regVerifyRes = await worker.fetch(
      localReq("/api/auth/email/register/verify", { handle: "alice_test", email: "alice@example.org", code: "123456" }),
      noPepperLocalResendEnv,
    );
    assert.equal(regVerifyRes.status, 503);
    assert.equal((await regVerifyRes.json()).code, "EMAIL_PEPPER_UNCONFIGURED");
  } finally {
    db._sqlite.close();
  }
});

test("GAP-20: GET /api/auth/me fails closed to role 'user' when SUPER_ADMIN_EMAILS is set without email pepper", async () => {
  const db = createSimpleD1();
  try {
    const alice = await seedVerifiedUser(
      db,
      { EMAIL_HASH_PEPPER: TEST_PEPPER, WEBAUTHN_ORIGIN: TEST_ORIGIN },
      {
        userId: "u-gap20",
        handle: "alice_gap20",
        role: "user",
        email: "alice@example.org",
        sessionToken: "sess-gap20",
      },
    );

    const noPepperSuperAdminEnv = {
      DB: db,
      WEBAUTHN_RP_ID: "lsl.updraft.work",
      WEBAUTHN_ORIGIN: TEST_ORIGIN,
      SUPER_ADMIN_EMAILS: "boss@example.com, alice@example.org",
    };

    const meRes = await worker.fetch(
      makeReq("/api/auth/me", { method: "GET", cookie: alice.cookie }),
      noPepperSuperAdminEnv,
    );
    assert.equal(meRes.status, 200);
    const meJson = await meRes.json();
    assert.equal(meJson.ok, true);
    assert.equal(meJson.authenticated, true);
    assert.equal(meJson.user?.role, "user");
  } finally {
    db._sqlite.close();
  }
});

test("auth dialog uses novalidate and clears stale status messages on input", async () => {
  const indexHtml = fs.readFileSync(path.join(REPO_ROOT, "adapters/browser/web/index.html"), "utf8");
  assert.match(indexHtml, /<form\s+id="auth-form"\s+class="auth-form"\s+novalidate>/);

  function makeMockElement(initial = {}) {
    const listeners = new Map();
    return {
      value: "",
      textContent: "",
      className: "",
      disabled: false,
      hidden: false,
      ...initial,
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      async dispatch(type, eventObj = {}) {
        const list = listeners.get(type) || [];
        let out;
        for (const fn of list) {
          out = await fn({ preventDefault() {}, ...eventObj });
        }
        return out;
      },
      replaceChildren() {},
    };
  }

  const elements = new Map([
    ["#auth-form", makeMockElement()],
    ["#auth-handle", makeMockElement()],
    ["#auth-display-name", makeMockElement()],
    ["#auth-email", makeMockElement()],
    ["#auth-email-code", makeMockElement()],
    ["#auth-recovery-email", makeMockElement()],
    ["#auth-recovery-handle", makeMockElement()],
    ["#auth-recovery-code", makeMockElement()],
    ["#auth-dialog-status", makeMockElement()],
  ]);
  const dialogEl = makeMockElement({
    querySelector(selector) {
      return elements.get(selector) || null;
    },
  });

  const ctrl = initAuthControls(
    { announce() {}, getWorldId() { return "leftys-bar"; }, notifyAuthChanged() {} },
    {
      edgeUrl: TEST_ORIGIN,
      dialogEl,
      fetchImpl: async (url) => {
        if (url === "./api/auth/me") {
          return new Response(
            JSON.stringify({
              ok: true,
              authenticated: false,
              emailVerificationRequired: true,
              emailProviderConfigured: true,
              user: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      locationObj: { protocol: "https:", hostname: "lsl.updraft.work", search: "", href: TEST_ORIGIN },
      navigatorObj: {},
    },
  );
  await ctrl.init();

  const formEl = elements.get("#auth-form");
  const handleEl = elements.get("#auth-handle");
  const emailEl = elements.get("#auth-email");
  const statusEl = elements.get("#auth-dialog-status");

  await formEl.dispatch("submit");
  assert.match(statusEl.textContent, /Handle must be 2–32 lowercase characters/);

  handleEl.value = "e12e";
  await handleEl.dispatch("input");
  assert.equal(statusEl.textContent, "");

  emailEl.value = "e12e";
  await formEl.dispatch("submit");
  assert.equal(statusEl.textContent, "Enter a valid email address for verification and recovery.");
});

test("edge worker sources avoid redirect: 'error' and reject 3xx redirects explicitly", async () => {
  const edgeSrcDir = path.join(REPO_ROOT, "adapters/edge/cloudflare/src");
  const stack = [edgeSrcDir];
  const jsFiles = [];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.endsWith(".js")) {
        jsFiles.push(full);
      }
    }
  }
  assert.ok(jsFiles.length > 0);
  for (const file of jsFiles) {
    const src = fs.readFileSync(file, "utf8");
    assert.equal(
      /redirect\s*:\s*["']error["']/.test(src),
      false,
      `${path.relative(REPO_ROOT, file)} must not use redirect: "error" (unsupported in workerd without fetch_redirect_error)`,
    );
  }

  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response("", {
      status: 302,
      headers: { location: "https://evil.example/steal" },
    });
  };
  try {
    const res = await sendAuthEmail(
      {
        RESEND_API_KEY: "resend_secret_123456",
        EMAIL_FROM: "LSL <auth@lsl.updraft.work>",
      },
      {
        to: "user@example.org",
        purpose: "register",
        code: "123456",
        magicUrl: "https://lsl.updraft.work/?emailVerifyToken=abc",
        handle: "alice",
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.redirect, "manual");
    assert.equal(res.ok, false);
    assert.equal(res.status, 502);
    assert.equal(res.code, "EMAIL_DELIVERY_FAILED");
    assert.match(res.error, /unexpected redirect \(302\)/i);
  } finally {
    globalThis.fetch = origFetch;
  }
});
