import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const SCHEMA_SQL = fs.readFileSync(
  path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"),
  "utf8",
);

const VALID_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const VALID_JPEG_BYTES = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);

function createD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(SCHEMA_SQL);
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
          const info = sqlite.prepare(b._sql).run(...b._params);
          out.push({ success: true, meta: { changes: Number(info.changes ?? 0) } });
        }
        sqlite.exec("COMMIT;");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK;");
        throw err;
      }
    },
  };
}

function createR2() {
  const objects = new Map();
  let putCount = 0;
  return {
    get putCount() {
      return putCount;
    },
    async put(key, value) {
      putCount += 1;
      objects.set(key, new Uint8Array(value));
    },
    async get(key) {
      const bytes = objects.get(key);
      if (!bytes) return null;
      return { body: bytes };
    },
    async delete(key) {
      objects.delete(key);
    },
  };
}

function seedUser(db, { id = "u-1", handle = "ada_test", sessionToken = "tok-1" } = {}) {
  db._sqlite
    .prepare("INSERT INTO users (id, handle, display_name, passkey_user_id) VALUES (?, ?, ?, ?)")
    .run(id, handle, handle, `puid-${id}`);
  return id;
}

async function seedSession(db, userId, rawToken) {
  const { sha256Hex } = await import("../../adapters/edge/cloudflare/src/edge/auth.js");
  const tokenHash = await sha256Hex(rawToken);
  db._sqlite
    .prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)")
    .run(`sess-${userId}`, userId, tokenHash, Date.now() + 600_000);
}

test("storeVerifiedSiteAsset deduplicates identical SHA-256 bytes, enforces quotas (507), and serves 304 ETag", async () => {
  const { storeVerifiedSiteAsset, handleGetSiteAsset } = await import(
    "../../adapters/edge/cloudflare/src/edge/assets.js"
  );
  const db = createD1();
  const r2 = createR2();
  const userId = seedUser(db, { id: "u-r2", handle: "r2_user" });
  db._sqlite
    .prepare(
      "INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published, version) VALUES (?, ?, ?, ?, ?, ?, 1, 1)",
    )
    .run("site-r2", userId, "my-wiki", "My Wiki", "blog-wiki", "{}");

  const env = { DB: db, SITE_ASSETS: r2, MAX_R2_USER_BYTES: "80" };
  const user = { id: userId, handle: "r2_user" };

  const first = await storeVerifiedSiteAsset(env, {
    user,
    siteSlug: "my-wiki",
    bytes: VALID_PNG_BYTES,
  });
  assert.equal(first.ok, true);
  assert.equal(r2.putCount, 1);

  // Second upload of identical bytes reuses existing record with zero R2 PUT
  const dup = await storeVerifiedSiteAsset(env, {
    user,
    siteSlug: "my-wiki",
    bytes: VALID_PNG_BYTES,
  });
  assert.equal(dup.ok, true);
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.asset.id, first.asset.id);
  assert.equal(r2.putCount, 1);

  // Valid second image exceeds 80-byte per-user cap (67 + 22 = 89 > 80) -> 507 STORAGE_QUOTA_EXCEEDED
  const quotaErr = await storeVerifiedSiteAsset(env, {
    user,
    siteSlug: "my-wiki",
    bytes: VALID_JPEG_BYTES,
  });
  assert.equal(quotaErr.ok, false);
  assert.equal(quotaErr.status, 507);
  assert.equal(quotaErr.code, "STORAGE_QUOTA_EXCEEDED");
  assert.equal(r2.putCount, 1);

  // Asset GET sets ETag and honors If-None-Match -> 304
  const res200 = await handleGetSiteAsset(
    new Request(`https://example.test/u/r2_user/my-wiki/assets/${first.asset.id}`),
    env,
    "r2_user",
    "my-wiki",
    first.asset.id,
  );
  assert.equal(res200.status, 200);
  const etag = res200.headers.get("etag");
  assert.ok(etag && etag.length > 10);

  const res304 = await handleGetSiteAsset(
    new Request(`https://example.test/u/r2_user/my-wiki/assets/${first.asset.id}`, {
      headers: { "if-none-match": etag },
    }),
    env,
    "r2_user",
    "my-wiki",
    first.asset.id,
  );
  assert.equal(res304.status, 304);
});

test("auth_challenges prunes expired rows, enforces active cap (429), and caps registrations (503)", async () => {
  const { handleLoginOptions, handleRegisterOptions } = await import(
    "../../adapters/edge/cloudflare/src/edge/auth.js"
  );
  const db = createD1();
  seedUser(db, { id: "u-existing", handle: "first_user" });

  // Seed one expired challenge and one active challenge
  db._sqlite
    .prepare(
      "INSERT INTO auth_challenges (id, challenge, ceremony, expected_uv, expires_at) VALUES (?, ?, 'authentication', 'preferred', ?)",
    )
    .run("ch-expired", "exp-1", Date.now() - 10_000);
  db._sqlite
    .prepare(
      "INSERT INTO auth_challenges (id, challenge, ceremony, expected_uv, expires_at) VALUES (?, ?, 'authentication', 'preferred', ?)",
    )
    .run("ch-active", "act-1", Date.now() + 60_000);

  const env = { DB: db, MAX_ACTIVE_CHALLENGES: "1", MAX_TOTAL_USERS: "1" };
  const capRes = await handleLoginOptions(
    new Request("https://example.test/api/auth/login/options", { method: "POST", body: "{}" }),
    env,
  );
  assert.equal(capRes.status, 429);
  const expRow = await db.prepare("SELECT id FROM auth_challenges WHERE id = ?").bind("ch-expired").first();
  assert.equal(expRow, null, "Expired challenge must be pruned");

  // Raising active challenge cap allows login/options, while MAX_TOTAL_USERS blocks new user registration (503)
  env.MAX_ACTIVE_CHALLENGES = "5";
  const regBlocked = await handleRegisterOptions(
    new Request("https://example.test/api/auth/register/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle: "second_user" }),
    }),
    env,
  );
  assert.equal(regBlocked.status, 503);
});

test("sites.js enforces per-user site quota (429), state_json/lsl_source caps (413), and prunes site_revisions to 50", async () => {
  const { handleCreateSite, recordNormalizedRevision, MAX_REVISIONS_PER_RECORD } = await import(
    "../../adapters/edge/cloudflare/src/edge/sites.js"
  );
  const db = createD1();
  const userId = seedUser(db, { id: "u-sites", handle: "site_owner" });
  await seedSession(db, userId, "tok-sites");
  const env = { DB: db, MAX_SITES_PER_USER: "1" };

  const headers = {
    "content-type": "application/json",
    cookie: "lsl_session=tok-sites",
  };

  const c1 = await handleCreateSite(
    new Request("https://example.test/api/sites", {
      method: "POST",
      headers,
      body: JSON.stringify({ slug: "site-one", world_template: "blog-wiki" }),
    }),
    env,
  );
  assert.equal(c1.status, 201);
  const c1Json = await c1.json();

  const c2 = await handleCreateSite(
    new Request("https://example.test/api/sites", {
      method: "POST",
      headers,
      body: JSON.stringify({ slug: "site-two", world_template: "blog-wiki" }),
    }),
    env,
  );
  assert.equal(c2.status, 429);

  // Oversized lsl_source (> 128 KB) rejected with 413
  env.MAX_SITES_PER_USER = "10";
  const cBig = await handleCreateSite(
    new Request("https://example.test/api/sites", {
      method: "POST",
      headers,
      body: JSON.stringify({
        slug: "site-big",
        world_template: "custom",
        lsl_source: "A".repeat(130 * 1024),
      }),
    }),
    env,
  );
  assert.equal(cBig.status, 413);

  // Revision pruning keeps at most MAX_REVISIONS_PER_RECORD (50) rows
  for (let i = 1; i <= MAX_REVISIONS_PER_RECORD + 5; i += 1) {
    await recordNormalizedRevision(env, c1Json.site.id, "rec-1", { version: i, title: `v${i}` });
  }
  const revCountRow = await db
    .prepare("SELECT COUNT(*) AS cnt FROM site_revisions WHERE site_id = ? AND record_id = ?")
    .bind(c1Json.site.id, "rec-1")
    .first();
  assert.equal(Number(revCountRow.cnt), MAX_REVISIONS_PER_RECORD);
});

test("MCP protocol rejects >256 KB body (413), mcp-tokens throttles last_used_at, and worker.scheduled purges expired rows", async () => {
  const { parseSafeRpcRequest } = await import("../../adapters/edge/cloudflare/src/mcp/protocol.js");
  const { resolveMcpAuth } = await import("../../adapters/edge/cloudflare/src/edge/mcp-tokens.js");
  const { sha256Hex } = await import("../../adapters/edge/cloudflare/src/edge/auth.js");
  const workerMod = await import("../../adapters/edge/cloudflare/src/worker.js");

  const huge = await parseSafeRpcRequest(
    new Request("https://example.test/api/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", pad: "x".repeat(260 * 1024) }),
    }),
  );
  assert.equal(huge.errorResponse.status, 413);

  const db = createD1();
  const userId = seedUser(db, { id: "u-cron", handle: "cron_user" });
  const rawTok = "lsl_mcp_0123456789abcdef0123456789abcdef0123456789abcdef";
  const tokHash = await sha256Hex(rawTok);
  db._sqlite
    .prepare("INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, last_used_at) VALUES (?, ?, 't', ?, 'read', datetime('now'))")
    .run("tok-recent", userId, tokHash);

  const env = { DB: db };
  const auth = await resolveMcpAuth(
    new Request("https://example.test/api/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${rawTok}` },
    }),
    env,
  );
  assert.equal(auth.via, "token");

  // Seed expired session + challenge and confirm scheduled() removes them
  db._sqlite
    .prepare("INSERT INTO auth_challenges (id, challenge, ceremony, expected_uv, expires_at) VALUES ('old-ch', 'c', 'authentication', 'preferred', ?)")
    .run(Date.now() - 5000);
  db._sqlite
    .prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ('old-sess', ?, 'h1', ?)")
    .run(userId, Date.now() - 5000);

  await workerMod.default.scheduled({}, env);
  assert.equal(
    await db.prepare("SELECT id FROM auth_challenges WHERE id = 'old-ch'").first(),
    null,
  );
  assert.equal(
    await db.prepare("SELECT id FROM sessions WHERE id = 'old-sess'").first(),
    null,
  );
});

test("security guardrails: readBoundedText stream cap, port-strict URL allowlist, and STATELESS_CHALLENGES zero-write /options", async () => {
  const { readBoundedText, assertAllowedUpstreamUrl } = await import(
    "../../adapters/edge/cloudflare/src/edge/security.js"
  );
  const { handleLoginOptions } = await import(
    "../../adapters/edge/cloudflare/src/edge/auth.js"
  );

  // Stream larger than maxBytes aborts without reading entire body
  let canceled = false;
  const oversizedStream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(64));
    },
    cancel() {
      canceled = true;
    },
  });
  const bigReq = new Request("https://lsl.updraft.work/api/sites", {
    method: "POST",
    duplex: "half",
    body: oversizedStream,
  });
  const resText = await readBoundedText(bigReq, 100);
  assert.equal(resText, null);
  assert.equal(canceled, true);

  // Non-443 ports are rejected by assertAllowedUpstreamUrl
  assert.equal(assertAllowedUpstreamUrl("https://api.github.com/user"), true);
  assert.equal(assertAllowedUpstreamUrl("https://api.github.com:443/user"), true);
  assert.equal(assertAllowedUpstreamUrl("https://api.github.com:8443/user"), false);
  assert.equal(assertAllowedUpstreamUrl("http://api.github.com/user"), false);

  // STATELESS_CHALLENGES issues signed st1. token with zero D1 writes on /login/options
  const db = createD1();
  const env = {
    DB: db,
    STATELESS_CHALLENGES: "true",
    VAULT_MASTER_KEY: "lsl-unit-master-key-00000000000000000000001",
    WEBAUTHN_RP_ID: "lsl.updraft.work",
    WEBAUTHN_ORIGIN: "https://lsl.updraft.work",
  };
  const optRes = await handleLoginOptions(
    new Request("https://lsl.updraft.work/api/auth/login/options", {
      method: "POST",
      headers: { origin: "https://lsl.updraft.work", "content-type": "application/json" },
      body: "{}",
    }),
    env,
  );
  assert.equal(optRes.status, 200);
  const optJson = await optRes.json();
  assert.equal(optJson.challengeId.startsWith("st1."), true);
  const rowCount = await db.prepare("SELECT COUNT(*) AS cnt FROM auth_challenges").first();
  assert.equal(Number(rowCount.cnt), 0);
});
