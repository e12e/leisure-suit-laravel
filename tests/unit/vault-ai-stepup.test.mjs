import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

const TEST_MASTER_KEY = "lsl-unit-master-key-00000000000000000000001"; // 43 base64url chars -> 32 bytes
const TEST_KEY_GEMINI = "lsl-test-gemini-secret-0000000000009x2a";
const TEST_KEY_OPENROUTER = "lsl-test-openrouter-secret-000000008888";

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

const VALID_WEBP_BYTES = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  0x0e, 0x00, 0x00, 0x00, 0x30, 0x01, 0x00, 0x9d,
  0x01, 0x2a, 0x01, 0x00, 0x01, 0x00, 0x00, 0x34,
  0x25, 0xa4,
]);

const VALID_JPEG_BYTES = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);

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

function createMemoryR2() {
  const map = new Map();
  return {
    _map: map,
    async put(key, val, opts = {}) {
      const bytes = val instanceof Uint8Array ? new Uint8Array(val) : new Uint8Array(await new Response(val).arrayBuffer());
      map.set(key, { key, bytes, httpMetadata: opts.httpMetadata || {}, customMetadata: opts.customMetadata || {} });
      return { key, size: bytes.byteLength };
    },
    async get(key) {
      const entry = map.get(key);
      if (!entry) return null;
      return {
        key: entry.key,
        size: entry.bytes.byteLength,
        httpMetadata: entry.httpMetadata,
        body: new ReadableStream({
          start(c) {
            c.enqueue(entry.bytes);
            c.close();
          },
        }),
      };
    },
    async delete(key) {
      map.delete(key);
    },
  };
}

async function seedAuthUserAndSession(db, {
  userId = "u-1",
  handle = "ada_lovelace",
  credId = "cred-1",
  sessionId = "sess-1",
  sessionToken = "tok-sess-1",
} = {}) {
  const tokenHash = crypto.createHash("sha256").update(sessionToken).digest("hex");
  await db.prepare("INSERT INTO users (id, handle, display_name, passkey_user_id) VALUES (?, ?, ?, ?)").bind(userId, handle, handle, `pk-${userId}`).run();
  await db.prepare("INSERT INTO passkey_credentials (id, user_id, passkey_user_id, credential_public_key, credential_device_type) VALUES (?, ?, ?, ?, 'singleDevice')").bind(credId, userId, `pk-${userId}`, new Uint8Array([1, 2, 3])).run();
  await db.prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").bind(sessionId, userId, tokenHash, Date.now() + 3600_000).run();
  return { userId, handle, credId, sessionId, sessionToken, cookie: `lsl_session=${sessionToken}` };
}

async function seedGrant(db, { userId, sessionId, credId, scope = "vault_write", token = "grant-tok-1", expiresAt = Date.now() + 120_000 } = {}) {
  const grantHash = crypto.createHash("sha256").update(token).digest("hex");
  await db.prepare("INSERT INTO step_up_grants (id, user_id, session_id, credential_id, scope, grant_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), userId, sessionId, credId, scope, grantHash, expiresAt).run();
  return token;
}

test("wrangler.toml configures R2 SITE_ASSETS (lsl-site-assets)", () => {
  const wrangler = fs.readFileSync(path.join(REPO_ROOT, "adapters/edge/cloudflare/wrangler.toml"), "utf8");
  assert.match(wrangler, /\[\[r2_buckets\]\]/);
  assert.match(wrangler, /binding\s*=\s*"SITE_ASSETS"/);
  assert.match(wrangler, /bucket_name\s*=\s*"lsl-site-assets"/);
});

test("schema.sql is idempotent and defines Track C tables, indexes, and step_up CHECK", async () => {
  const schemaSql = fs.readFileSync(path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"), "utf8");
  assert.ok(schemaSql.includes("'step_up'"));
  for (const tbl of ["user_secrets", "step_up_grants", "site_assets", "site_deployments"]) {
    assert.ok(schemaSql.includes(tbl), `Missing table ${tbl}`);
  }
  for (const idx of ["idx_user_secrets_user", "idx_step_up_grants_expires", "idx_site_assets_owner_slug", "idx_site_deployments_owner_slug"]) {
    assert.ok(schemaSql.includes(idx), `Missing index ${idx}`);
  }
  const db = createSimpleD1(schemaSql);
  await db.exec(schemaSql); // second exec must be idempotent
  await db.prepare("INSERT INTO auth_challenges (id, challenge, ceremony, expected_uv, expires_at) VALUES ('c1', 'ch1', 'step_up', 'required', ?)").bind(Date.now() + 120_000).run();
  db._sqlite.close();
});

test("ensureTrackCSchema lazily migrates pre-M5 auth_challenges table missing 'step_up'", async () => {
  const auth = await import("../../adapters/edge/cloudflare/src/edge/auth.js");
  assert.equal(typeof auth.ensureTrackCSchema, "function");

  const preM5Sql = `
    CREATE TABLE users (id TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, passkey_user_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE passkey_credentials (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, passkey_user_id TEXT NOT NULL, credential_public_key BLOB NOT NULL, credential_device_type TEXT NOT NULL, credential_backed_up INTEGER NOT NULL DEFAULT 0, aaguid TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000', transports TEXT NOT NULL DEFAULT '[]', counter INTEGER NOT NULL DEFAULT 0, registered_at TEXT NOT NULL DEFAULT (datetime('now')), last_used_at TEXT);
    CREATE TABLE auth_challenges (id TEXT PRIMARY KEY, challenge TEXT NOT NULL UNIQUE, ceremony TEXT NOT NULL CHECK (ceremony IN ('registration', 'authentication')), user_id TEXT, handle TEXT, display_name TEXT, passkey_user_id TEXT, expected_uv TEXT NOT NULL DEFAULT 'preferred' CHECK (expected_uv IN ('required', 'preferred', 'discouraged')), expires_at INTEGER NOT NULL, consumed_at INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX idx_auth_challenges_expires ON auth_challenges(expires_at);
    INSERT INTO auth_challenges (id, challenge, ceremony, expected_uv, expires_at) VALUES ('old-1', 'old-ch', 'authentication', 'preferred', 9999999999999);
  `;
  const db = createSimpleD1(preM5Sql);
  await auth.ensureTrackCSchema(db);
  await db.prepare("INSERT INTO auth_challenges (id, challenge, ceremony, expected_uv, expires_at) VALUES ('new-1', 'new-ch', 'step_up', 'required', ?)").bind(Date.now() + 120_000).run();
  const kept = await db.prepare("SELECT id FROM auth_challenges WHERE id = 'old-1'").first();
  assert.equal(kept?.id, "old-1");
  const tables = db._sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  for (const tbl of ["user_secrets", "step_up_grants", "site_assets", "site_deployments"]) {
    assert.ok(tables.includes(tbl), `ensureTrackCSchema failed to create ${tbl}`);
  }
  db._sqlite.close();
});

test("security helpers scrub secrets, reject SSRF endpoint overrides, and allowlist upstream URLs", async () => {
  const sec = await import("../../adapters/edge/cloudflare/src/edge/security.js");
  assert.equal(typeof sec.scrubSecrets, "function");
  assert.equal(typeof sec.hasForbiddenEndpointOverride, "function");
  assert.equal(typeof sec.assertAllowedUpstreamUrl, "function");

  const scrubbed = sec.scrubSecrets(`Failed using ${TEST_KEY_GEMINI} and ${"Bearer " + "tok_1234567890123456789012"}`, [TEST_KEY_GEMINI]);
  assert.equal(scrubbed.includes(TEST_KEY_GEMINI), false);
  assert.equal(scrubbed.includes("tok_1234567890123456789012"), false);

  assert.equal(sec.hasForbiddenEndpointOverride({ baseUrl: "https://169.254.169.254/" }), true);
  assert.equal(sec.hasForbiddenEndpointOverride({ endpoint: "https://evil.example" }), true);
  assert.equal(sec.hasForbiddenEndpointOverride({ apiUrl: "https://evil.example" }), true);
  assert.equal(sec.hasForbiddenEndpointOverride({ prompt: "hello" }), false);

  assert.equal(sec.assertAllowedUpstreamUrl("https://generativelanguage.googleapis.com/v1beta/interactions"), true);
  assert.equal(sec.assertAllowedUpstreamUrl("https://openrouter.ai/api/v1/chat/completions"), true);
  assert.equal(sec.assertAllowedUpstreamUrl("http://generativelanguage.googleapis.com/v1beta/interactions"), false);
  assert.equal(sec.assertAllowedUpstreamUrl("https://169.254.169.254/latest/meta-data/"), false);
});

test("BYOK vault crypto fails closed on invalid/short master key, binds AAD, rotates key_version, and supports prf-only", async () => {
  const vault = await import("../../adapters/edge/cloudflare/src/edge/vault.js");
  assert.equal(vault.isMasterKeyConfigured({}), false);
  assert.equal(vault.isMasterKeyConfigured({ BYOK_MASTER_KEY: "" }), false);
  assert.equal(vault.isMasterKeyConfigured({ BYOK_MASTER_KEY: "dG9vLXNob3J0" }), false);
  assert.equal(vault.isMasterKeyConfigured({ BYOK_MASTER_KEY: TEST_MASTER_KEY }), true);

  const env = { BYOK_MASTER_KEY: TEST_MASTER_KEY };
  const userAda = { id: "u-ada", passkey_user_id: "pk-ada" };
  const userBob = { id: "u-bob", passkey_user_id: "pk-bob" };

  const enc1 = await vault.encryptSecretForUser(env, {
    user: userAda,
    provider: "gemini",
    boundCredentialId: "cred-ada",
    keyVersion: 1,
    plaintext: TEST_KEY_GEMINI,
  });
  const enc2 = await vault.encryptSecretForUser(env, {
    user: userAda,
    provider: "gemini",
    boundCredentialId: "cred-ada",
    keyVersion: 1,
    plaintext: TEST_KEY_GEMINI,
  });
  assert.equal(Buffer.from(enc1.ivB64, "base64").length, 12);
  assert.notEqual(enc1.ivB64, enc2.ivB64);
  assert.notEqual(enc1.ciphertextB64, enc2.ciphertextB64);

  const ok = await vault.decryptSecretForUser(env, {
    user: userAda,
    row: { provider: "gemini", scheme: "worker-hkdf-v1", bound_credential_id: "cred-ada", key_version: 1, iv_b64: enc1.ivB64, ciphertext_b64: enc1.ciphertextB64 },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.apiKey, TEST_KEY_GEMINI);

  // Tamper user
  const badUser = await vault.decryptSecretForUser(env, {
    user: userBob,
    row: { provider: "gemini", scheme: "worker-hkdf-v1", bound_credential_id: "cred-ada", key_version: 1, iv_b64: enc1.ivB64, ciphertext_b64: enc1.ciphertextB64 },
  });
  assert.equal(badUser.ok, false);

  // Tamper provider
  const badProv = await vault.decryptSecretForUser(env, {
    user: userAda,
    row: { provider: "openrouter", scheme: "worker-hkdf-v1", bound_credential_id: "cred-ada", key_version: 1, iv_b64: enc1.ivB64, ciphertext_b64: enc1.ciphertextB64 },
  });
  assert.equal(badProv.ok, false);

  // Tamper bit-flip
  const flipped = Buffer.from(enc1.ciphertextB64, "base64");
  flipped[0] ^= 0x01;
  const badTag = await vault.decryptSecretForUser(env, {
    user: userAda,
    row: { provider: "gemini", scheme: "worker-hkdf-v1", bound_credential_id: "cred-ada", key_version: 1, iv_b64: enc1.ivB64, ciphertext_b64: flipped.toString("base64") },
  });
  assert.equal(badTag.ok, false);

  // Rotation via HTTP handlers + prf-only
  const schemaSql = fs.readFileSync(path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"), "utf8");
  const db = createSimpleD1(schemaSql);
  const ada = await seedAuthUserAndSession(db);
  const grantTok = await seedGrant(db, { userId: ada.userId, sessionId: ada.sessionId, credId: ada.credId, scope: "vault_write" });

  // 503 when master key missing/short
  const shortEnv = { DB: db, BYOK_MASTER_KEY: "dG9vLXNob3J0" };
  const put503 = await vault.handlePutVaultKey(
    new Request("https://example.test/api/vault/keys/gemini", {
      method: "PUT",
      headers: { cookie: ada.cookie, "x-lsl-stepup": grantTok, "content-type": "application/json" },
      body: JSON.stringify({ apiKey: TEST_KEY_GEMINI }),
    }),
    shortEnv,
    "gemini",
  );
  assert.equal(put503.status, 503);

  const fullEnv = { DB: db, BYOK_MASTER_KEY: TEST_MASTER_KEY };
  const put1 = await vault.handlePutVaultKey(
    new Request("https://example.test/api/vault/keys/gemini", {
      method: "PUT",
      headers: { cookie: ada.cookie, "x-lsl-stepup": grantTok, "content-type": "application/json" },
      body: JSON.stringify({ apiKey: TEST_KEY_GEMINI }),
    }),
    fullEnv,
    "gemini",
  );
  assert.equal(put1.status, 200);

  // Rotate same key -> key_version becomes 2 and resolveProviderSecret still decrypts
  const put2 = await vault.handlePutVaultKey(
    new Request("https://example.test/api/vault/keys/gemini", {
      method: "PUT",
      headers: { cookie: ada.cookie, "x-lsl-stepup": grantTok, "content-type": "application/json" },
      body: JSON.stringify({ apiKey: TEST_KEY_OPENROUTER }),
    }),
    fullEnv,
    "gemini",
  );
  assert.equal(put2.status, 200);
  const rotatedRow = await db.prepare("SELECT key_version FROM user_secrets WHERE user_id = ? AND provider = 'gemini'").bind(ada.userId).first();
  assert.equal(Number(rotatedRow.key_version), 2);
  const resolved = await vault.resolveProviderSecret(fullEnv, { id: ada.userId, passkey_user_id: `pk-${ada.userId}` }, "gemini");
  assert.equal(resolved.ok, true);
  assert.equal(resolved.apiKey, TEST_KEY_OPENROUTER);

  // prf-only write
  const prfRes = await vault.handlePutVaultKey(
    new Request("https://example.test/api/vault/keys/openrouter", {
      method: "PUT",
      headers: { cookie: ada.cookie, "x-lsl-stepup": grantTok, "content-type": "application/json" },
      body: JSON.stringify({
        scheme: "webauthn-prf-v1",
        prfWrapped: {
          scheme: "webauthn-prf-v1",
          ivB64: Buffer.from(crypto.randomBytes(12)).toString("base64"),
          ciphertextB64: Buffer.from("wrapped-payload").toString("base64"),
        },
      }),
    }),
    fullEnv,
    "openrouter",
  );
  assert.equal(prfRes.status, 200);
  const resolvedPrf = await vault.resolveProviderSecret(fullEnv, { id: ada.userId, passkey_user_id: `pk-${ada.userId}` }, "openrouter");
  assert.equal(resolvedPrf.ok, false);
  assert.equal(resolvedPrf.status, 422);

  const listRes = await vault.handleListVaultKeys(new Request("https://example.test/api/vault/keys", { headers: { cookie: ada.cookie } }), fullEnv);
  const listText = await listRes.text();
  assert.equal(listRes.status, 200);
  assert.equal(listText.includes(TEST_KEY_OPENROUTER), false);
  assert.equal(listText.includes("ciphertext_b64"), false);
  assert.equal(listText.includes("iv_b64"), false);

  // Master key decoding: 32-byte hex/UTF-8, 33..42 char passphrases, 45-char passphrases, and padded 32B base64 succeed;
  // short/31B UTF-8 and 31B padded base64 fail closed
  const hexKey32 = "0123456789abcdef0123456789abcdef";
  assert.equal(vault.isMasterKeyConfigured({ BYOK_MASTER_KEY: hexKey32 }), true);
  assert.equal(vault.isMasterKeyConfigured({ BYOK_MASTER_KEY: "my-33-byte-master-key-passphrase1" }), true);
  assert.equal(vault.isMasterKeyConfigured({ BYOK_MASTER_KEY: "a".repeat(45) }), true);
  assert.equal(vault.isMasterKeyConfigured({ BYOK_MASTER_KEY: crypto.randomBytes(32).toString("base64") }), true);
  assert.equal(vault.isMasterKeyConfigured({ BYOK_MASTER_KEY: "a".repeat(31) }), false);
  assert.equal(vault.isMasterKeyConfigured({ BYOK_MASTER_KEY: crypto.randomBytes(31).toString("base64") }), false);

  const hexEnv = { DB: db, BYOK_MASTER_KEY: hexKey32 };
  const hexEnc = await vault.encryptSecretForUser(hexEnv, {
    user: userAda,
    provider: "gemini",
    boundCredentialId: "cred-ada",
    keyVersion: 1,
    plaintext: TEST_KEY_GEMINI,
  });
  const hexDec = await vault.decryptSecretForUser(hexEnv, {
    user: userAda,
    row: { provider: "gemini", scheme: "worker-hkdf-v1", bound_credential_id: "cred-ada", key_version: 1, iv_b64: hexEnc.ivB64, ciphertext_b64: hexEnc.ciphertextB64 },
  });
  assert.equal(hexDec.ok, true);
  assert.equal(hexDec.apiKey, TEST_KEY_GEMINI);

  // Recursive metadata secret stripping (nested objects, arrays, compound keys)
  const metaRes = await vault.handlePutVaultKey(
    new Request("https://example.test/api/vault/keys/github_pages", {
      method: "PUT",
      headers: { cookie: ada.cookie, "x-lsl-stepup": grantTok, "content-type": "application/json" },
      body: JSON.stringify({
        apiKey: "lsl-gh-pages-secret-00001234",
        metadata: {
          owner: "ada",
          nested: {
            apiKey: "nested-secret-leak",
            github_token: "nested-gh-tok",
            branch: "gh-pages",
          },
          entries: [{ secretValue: "arr-secret", label: "keep-me" }],
        },
      }),
    }),
    fullEnv,
    "github_pages",
  );
  assert.equal(metaRes.status, 200);
  const metaJson = await metaRes.json();
  assert.equal(metaJson.key.metadata.owner, "ada");
  assert.equal(metaJson.key.metadata.nested.branch, "gh-pages");
  assert.equal(metaJson.key.metadata.nested.apiKey, undefined);
  assert.equal(metaJson.key.metadata.nested.github_token, undefined);
  assert.equal(metaJson.key.metadata.entries[0].label, "keep-me");
  assert.equal(metaJson.key.metadata.entries[0].secretValue, undefined);
  db._sqlite.close();
});

test("assets.js validates PNG/WebP/JPEG magic bytes, rejects forged SVG (422) and >2MB (413), and serves R2 assets", async () => {
  const assets = await import("../../adapters/edge/cloudflare/src/edge/assets.js");
  assert.equal(assets.detectImageFormat(VALID_PNG_BYTES)?.mimeType, "image/png");
  assert.equal(assets.detectImageFormat(VALID_WEBP_BYTES)?.mimeType, "image/webp");
  assert.equal(assets.detectImageFormat(VALID_JPEG_BYTES)?.mimeType, "image/jpeg");
  assert.equal(assets.detectImageFormat(new TextEncoder().encode("<svg><script>alert(1)</script></svg>")), null);

  // Structural raster validation: reject polyglots, trailing bytes, and header-only stubs
  const pngPlusSvg = Uint8Array.from([...VALID_PNG_BYTES.slice(0, 8), ...new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>")]);
  const pngTrailingSvg = Uint8Array.from([...VALID_PNG_BYTES, ...new TextEncoder().encode("<svg></svg>")]);
  const jpegPlusHtml = Uint8Array.from([0xff, 0xd8, 0xff, ...new TextEncoder().encode("<html><body><script>alert(1)</script></body></html>")]);
  const jpegTrailingHtml = Uint8Array.from([...VALID_JPEG_BYTES, ...new TextEncoder().encode("<html></html>")]);
  const webpPlusSvg = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x20, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, ...new TextEncoder().encode("<svg><script>alert(1)</script></svg>")]);
  const webpTrailingSvg = Uint8Array.from([...VALID_WEBP_BYTES, ...new TextEncoder().encode("<svg></svg>")]);
  const pngStub = VALID_PNG_BYTES.slice(0, 8);
  const jpegStub = VALID_JPEG_BYTES.slice(0, 3);
  const webpStub = VALID_WEBP_BYTES.slice(0, 12);
  const jpegEmptyStub = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);

  // Helper to build PNG chunks with valid length + type + payload + 4B placeholder CRC
  const makePngChunk = (type, dataBytes) => {
    const out = new Uint8Array(12 + dataBytes.length);
    new DataView(out.buffer).setUint32(0, dataBytes.length, false);
    for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
    out.set(dataBytes, 8);
    return out;
  };
  const pngSigAndIhdr = VALID_PNG_BYTES.slice(0, 33);
  const pngIdat = VALID_PNG_BYTES.slice(33, 55);
  const pngIend = VALID_PNG_BYTES.slice(55);

  const pngIhdrIendOnly = Uint8Array.from([...pngSigAndIhdr, ...pngIend]); // 45B without IDAT
  const pngSvgTextNoIdat = Uint8Array.from([
    ...pngSigAndIhdr,
    ...makePngChunk("tEXt", new TextEncoder().encode("Comment\0<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>")),
    ...pngIend,
  ]);
  const pngSvgTextWithIdat = Uint8Array.from([
    ...pngSigAndIhdr,
    ...makePngChunk("tEXt", new TextEncoder().encode("Comment\0<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>")),
    ...pngIdat,
    ...pngIend,
  ]);
  const pngUpperSvgItxt = Uint8Array.from([
    ...pngSigAndIhdr,
    ...makePngChunk("iTXt", new TextEncoder().encode("XML:com.adobe.xmp\0\0\0\0\0<SVG><SCRIPT>alert(1)</SCRIPT></SVG>")),
    ...pngIdat,
    ...pngIend,
  ]);
  const pngDoctypeZtxt = Uint8Array.from([
    ...pngSigAndIhdr,
    ...makePngChunk("zTXt", new TextEncoder().encode("Raw\0\0<!doctype html><iframe></iframe>")),
    ...pngIdat,
    ...pngIend,
  ]);

  const makeWebp = (subchunks) => {
    const bodyLen = subchunks.reduce((sum, c) => sum + c.length, 0);
    const out = new Uint8Array(12 + bodyLen);
    out.set([0x52, 0x49, 0x46, 0x46], 0);
    new DataView(out.buffer).setUint32(4, 4 + bodyLen, true);
    out.set([0x57, 0x45, 0x42, 0x50], 8);
    let off = 12;
    for (const c of subchunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  };
  const makeWebpSubchunk = (fourcc, payload, { pad = true } = {}) => {
    const padLen = pad ? payload.length & 1 : 0;
    const out = new Uint8Array(8 + payload.length + padLen);
    for (let i = 0; i < 4; i += 1) out[i] = fourcc.charCodeAt(i);
    new DataView(out.buffer).setUint32(4, payload.length, true);
    out.set(payload, 8);
    return out;
  };

  const vp8lOddPayload = Uint8Array.from([0x2f, 0x00, 0x00, 0x00, 0x00]); // 5B odd VP8L
  const webpOddNoPad = makeWebp([makeWebpSubchunk("VP8L", vp8lOddPayload, { pad: false })]);
  const webpOddPadded = makeWebp([makeWebpSubchunk("VP8L", vp8lOddPayload, { pad: true })]);
  const webpXmpSvg = makeWebp([
    makeWebpSubchunk("VP8L", Uint8Array.from([0x2f, 0x00, 0x00, 0x00, 0x00, 0x00])),
    makeWebpSubchunk("XMP ", new TextEncoder().encode("<svg><script>alert(1)</script></svg>")),
  ]);

  const makeJpegSeg = (markerByte, payload) => {
    const segLen = payload.length + 2;
    const out = new Uint8Array(2 + segLen);
    out[0] = 0xff;
    out[1] = markerByte;
    out[2] = (segLen >> 8) & 0xff;
    out[3] = segLen & 0xff;
    out.set(payload, 4);
    return out;
  };
  const jpegComSvg = Uint8Array.from([
    0xff, 0xd8,
    ...makeJpegSeg(0xfe, new TextEncoder().encode("<svg><script>alert(1)</script></svg>")),
    0xff, 0xd9,
  ]);
  const jpegApp1Script = Uint8Array.from([
    0xff, 0xd8,
    ...makeJpegSeg(0xe1, new TextEncoder().encode("<script>alert(1)</script>")),
    0xff, 0xd9,
  ]);
  const jpegSosSvg = Uint8Array.from([
    0xff, 0xd8,
    0xff, 0xda, 0x00, 0x04, 0x00, 0x00,
    ...new TextEncoder().encode("<svg><script>alert(1)</script></svg>"),
    0xff, 0xd9,
  ]);

  for (const [label, sample] of [
    ["pngPlusSvg", pngPlusSvg],
    ["pngTrailingSvg", pngTrailingSvg],
    ["jpegPlusHtml", jpegPlusHtml],
    ["jpegTrailingHtml", jpegTrailingHtml],
    ["webpPlusSvg", webpPlusSvg],
    ["webpTrailingSvg", webpTrailingSvg],
    ["pngStub", pngStub],
    ["jpegStub", jpegStub],
    ["webpStub", webpStub],
    ["jpegEmptyStub", jpegEmptyStub],
    ["pngIhdrIendOnly", pngIhdrIendOnly],
    ["pngSvgTextNoIdat", pngSvgTextNoIdat],
    ["pngSvgTextWithIdat", pngSvgTextWithIdat],
    ["pngUpperSvgItxt", pngUpperSvgItxt],
    ["pngDoctypeZtxt", pngDoctypeZtxt],
    ["webpOddNoPad", webpOddNoPad],
    ["webpXmpSvg", webpXmpSvg],
    ["jpegComSvg", jpegComSvg],
    ["jpegApp1Script", jpegApp1Script],
    ["jpegSosSvg", jpegSosSvg],
  ]) {
    assert.equal(assets.detectImageFormat(sample), null, `Expected null for ${label}`);
  }

  // Clean multi-chunk PNG and properly padded odd-length VP8L WebP must remain valid
  const pngCleanMultiChunk = Uint8Array.from([
    ...pngSigAndIhdr,
    ...makePngChunk("tEXt", new TextEncoder().encode("Title\0Clean Scene")),
    ...pngIdat,
    ...pngIend,
  ]);
  assert.equal(assets.detectImageFormat(pngCleanMultiChunk)?.mimeType, "image/png");
  assert.equal(assets.detectImageFormat(webpOddPadded)?.mimeType, "image/webp");

  // Real SOS JPEG with FF DA scan + FF 00 byte stuffing + FF D9 EOI must still pass
  const sosJpeg = Uint8Array.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x12, 0xff, 0x00, 0x34,
    0xff, 0xd9,
  ]);
  assert.equal(assets.detectImageFormat(sosJpeg)?.mimeType, "image/jpeg");

  const schemaSql = fs.readFileSync(path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"), "utf8");
  const db = createSimpleD1(schemaSql);
  const r2 = createMemoryR2();
  const ada = await seedAuthUserAndSession(db);
  await db.prepare("INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published) VALUES ('site-1', ?, 'my-site', 'My Site', 'custom', '{}', 1)").bind(ada.userId).run();
  const env = { DB: db, SITE_ASSETS: r2 };

  const svgFail = await assets.storeVerifiedSiteAsset(env, {
    user: { id: ada.userId, handle: ada.handle },
    siteSlug: "my-site",
    bytes: new TextEncoder().encode("<svg></svg>"),
  });
  assert.equal(svgFail.ok, false);
  assert.equal(svgFail.status, 422);
  assert.equal(r2._map.size, 0);

  const over = new Uint8Array(2 * 1024 * 1024 + 1);
  over.set(VALID_PNG_BYTES, 0);
  const bigFail = await assets.storeVerifiedSiteAsset(env, {
    user: { id: ada.userId, handle: ada.handle },
    siteSlug: "my-site",
    bytes: over,
  });
  assert.equal(bigFail.ok, false);
  assert.equal(bigFail.status, 413);
  assert.equal(r2._map.size, 0);

  const stored = await assets.storeVerifiedSiteAsset(env, {
    user: { id: ada.userId, handle: ada.handle },
    siteSlug: "my-site",
    bytes: VALID_WEBP_BYTES,
    model: "gemini-3.1-flash-image",
  });
  assert.equal(stored.ok, true);
  assert.equal(stored.asset.mimeType, "image/webp");

  const served = await assets.handleGetSiteAsset(
    new Request(`https://example.test/u/${ada.handle}/my-site/assets/${stored.asset.id}`),
    env,
    ada.handle,
    "my-site",
    stored.asset.id,
  );
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("content-type"), "image/webp");
  assert.equal(served.headers.get("x-content-type-options"), "nosniff");
  assert.match(served.headers.get("cache-control") || "", /immutable/i);

  const crossSite = await assets.handleGetSiteAsset(
    new Request(`https://example.test/u/${ada.handle}/other-site/assets/${stored.asset.id}`),
    env,
    ada.handle,
    "other-site",
    stored.asset.id,
  );
  assert.equal(crossSite.status, 404);

  // Unpublished site asset must emit Cache-Control: private, no-store to owner and 404 to public
  await db.prepare("INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published) VALUES ('site-priv', ?, 'priv-site', 'Private Site', 'custom', '{}', 0)").bind(ada.userId).run();
  const privStored = await assets.storeVerifiedSiteAsset(env, {
    user: { id: ada.userId, handle: ada.handle },
    siteSlug: "priv-site",
    bytes: VALID_PNG_BYTES,
    model: "gemini-3.1-flash-image",
  });
  assert.equal(privStored.ok, true);
  const privOwnerGet = await assets.handleGetSiteAsset(
    new Request(`https://example.test/u/${ada.handle}/priv-site/assets/${privStored.asset.id}`, { headers: { cookie: ada.cookie } }),
    env,
    ada.handle,
    "priv-site",
    privStored.asset.id,
  );
  assert.equal(privOwnerGet.status, 200);
  assert.equal(privOwnerGet.headers.get("cache-control"), "private, no-store");
  db._sqlite.close();
});

test("ai.js + worker.js enforce allowlists, SSRF blocking, secret scrubbing, and omit generate-audio", async () => {
  const { default: worker } = await import("../../adapters/edge/cloudflare/src/worker.js");
  const vault = await import("../../adapters/edge/cloudflare/src/edge/vault.js");
  const schemaSql = fs.readFileSync(path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"), "utf8");
  const db = createSimpleD1(schemaSql);
  const r2 = createMemoryR2();
  const ada = await seedAuthUserAndSession(db);
  await db.prepare("INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published) VALUES ('site-1', ?, 'ai-site', 'AI Site', 'custom', '{}', 1)").bind(ada.userId).run();
  const grantTok = await seedGrant(db, { userId: ada.userId, sessionId: ada.sessionId, credId: ada.credId, scope: "vault_write" });

  const env = { DB: db, SITE_ASSETS: r2, BYOK_MASTER_KEY: TEST_MASTER_KEY };
  await vault.handlePutVaultKey(
    new Request("https://example.test/api/vault/keys/gemini", {
      method: "PUT",
      headers: { cookie: ada.cookie, "x-lsl-stepup": grantTok, "content-type": "application/json" },
      body: JSON.stringify({ apiKey: TEST_KEY_GEMINI }),
    }),
    env,
    "gemini",
  );

  // /api/ai/generate-audio -> 404
  const audioRes = await worker.fetch(
    new Request("https://example.test/api/ai/generate-audio", {
      method: "POST",
      headers: { cookie: ada.cookie, "content-type": "application/json" },
      body: JSON.stringify({ siteSlug: "ai-site", model: "lyria-3.5", prompt: "test" }),
    }),
    env,
  );
  assert.equal(audioRes.status, 404);

  // SSRF override -> 400
  const ssrfRes = await worker.fetch(
    new Request("https://example.test/api/ai/generate-image", {
      method: "POST",
      headers: { cookie: ada.cookie, "content-type": "application/json" },
      body: JSON.stringify({ siteSlug: "ai-site", model: "gemini-3.1-flash-image", prompt: "test", baseUrl: "https://169.254.169.254/" }),
    }),
    env,
  );
  assert.equal(ssrfRes.status, 400);

  // Unallowlisted / legacy models -> 400
  for (const badModel of ["lyria-3.5", "imagen-3.0-generate-001", "unknown-model"]) {
    const res = await worker.fetch(
      new Request("https://example.test/api/ai/generate-image", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ siteSlug: "ai-site", model: badModel, prompt: "test" }),
      }),
      env,
    );
    assert.equal(res.status, 400, `Expected 400 for ${badModel}`);
  }

  // Upstream error secret scrubbing (including boundary truncation & truncated secret prefix)
  const customOrKey = "or-custom-probe-secret-without-sk-prefix-9999";
  await vault.handlePutVaultKey(
    new Request("https://example.test/api/vault/keys/openrouter", {
      method: "PUT",
      headers: { cookie: ada.cookie, "x-lsl-stepup": grantTok, "content-type": "application/json" },
      body: JSON.stringify({ apiKey: customOrKey }),
    }),
    env,
    "openrouter",
  );

  // R2 unconfigured check must fail 503 BEFORE upstream fetch()
  let fetchCalledWithoutR2 = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalledWithoutR2 += 1;
    return new Response("{}", { status: 200 });
  };
  try {
    const noR2Res = await worker.fetch(
      new Request("https://example.test/api/ai/generate-image", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ siteSlug: "ai-site", model: "gemini-3.1-flash-image", prompt: "Desk" }),
      }),
      { DB: db, BYOK_MASTER_KEY: TEST_MASTER_KEY },
    );
    assert.equal(noR2Res.status, 503);
    assert.equal(fetchCalledWithoutR2, 0);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Same-origin enforcement on AI and deploy routes
  for (const [route, payload] of [
    ["/api/ai/generate-image", { siteSlug: "ai-site", model: "gemini-3.1-flash-image", prompt: "Desk" }],
    ["/api/ai/generate-draft", { provider: "gemini", model: "gemini-4-hydrogen", prompt: "Draft" }],
  ]) {
    const xoRes = await worker.fetch(
      new Request(`https://example.test${route}`, {
        method: "POST",
        headers: { cookie: ada.cookie, origin: "https://evil.example", "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
      env,
    );
    assert.equal(xoRes.status, 403, `Expected 403 cross-origin on ${route}`);
  }
  const deployGrant = await seedGrant(db, { userId: ada.userId, sessionId: ada.sessionId, credId: ada.credId, scope: "deploy", token: "grant-deploy-1" });
  const xoDeploy = await worker.fetch(
    new Request("https://example.test/api/sites/ai-site/deploy/neocities", {
      method: "POST",
      headers: { cookie: ada.cookie, "x-lsl-stepup": deployGrant, origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({}),
    }),
    env,
  );
  assert.equal(xoDeploy.status, 403, "Expected 403 cross-origin on deploy");

  let errMode = "gemini";
  globalThis.fetch = async () => {
    if (errMode === "boundary") {
      return new Response("x".repeat(485) + customOrKey, { status: 500 });
    }
    if (errMode === "truncated-prefix") {
      return new Response("x".repeat(485) + customOrKey.slice(0, 15), { status: 500 });
    }
    if (errMode === "json-wrapped-truncated-prefix") {
      return new Response(
        JSON.stringify({ error: "x".repeat(460) + customOrKey.slice(0, 15) }),
        { status: 500, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ error: { message: `Bad key: ${TEST_KEY_GEMINI}` } }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const errRes = await worker.fetch(
      new Request("https://example.test/api/ai/generate-draft", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ provider: "gemini", model: "gemini-4-hydrogen", prompt: "Draft" }),
      }),
      env,
    );
    assert.ok(errRes.status >= 400);
    const errText = await errRes.text();
    assert.equal(errText.includes(TEST_KEY_GEMINI), false);

    errMode = "boundary";
    const boundaryRes = await worker.fetch(
      new Request("https://example.test/api/ai/generate-draft", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ provider: "openrouter", model: "anthropic/claude-3.5-sonnet", prompt: "Draft" }),
      }),
      env,
    );
    assert.equal(boundaryRes.status, 502);
    const boundaryText = await boundaryRes.text();
    assert.equal(boundaryText.includes("or-custom-probe"), false);

    errMode = "truncated-prefix";
    const truncRes = await worker.fetch(
      new Request("https://example.test/api/ai/generate-draft", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ provider: "openrouter", model: "anthropic/claude-3.5-sonnet", prompt: "Draft" }),
      }),
      env,
    );
    assert.equal(truncRes.status, 502);
    const truncText = await truncRes.text();
    assert.equal(truncText.includes("or-custom-probe"), false);

    errMode = "json-wrapped-truncated-prefix";
    const jsonTruncRes = await worker.fetch(
      new Request("https://example.test/api/ai/generate-draft", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ provider: "openrouter", model: "anthropic/claude-3.5-sonnet", prompt: "Draft" }),
      }),
      env,
    );
    assert.equal(jsonTruncRes.status, 502);
    const jsonTruncText = await jsonTruncRes.text();
    assert.equal(jsonTruncText.includes("or-custom-probe"), false);

    // GAP-04: mid-JSON truncated secret prefix followed by additional JSON fields
    errMode = "mid-json-truncated-prefix";
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          error: {
            message: `Invalid key prefix: ${TEST_KEY_GEMINI.slice(0, 12)}`,
            code: 400,
          },
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    const midJsonRes = await worker.fetch(
      new Request("https://example.test/api/ai/generate-draft", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ provider: "gemini", model: "gemini-4-hydrogen", prompt: "Draft" }),
      }),
      env,
    );
    assert.equal(midJsonRes.status, 502);
    const midJsonPayload = await midJsonRes.json();
    assert.equal(midJsonPayload.error.includes(TEST_KEY_GEMINI.slice(0, 12)), false);
    assert.equal(midJsonPayload.error.includes("[REDACTED]"), true);
  } finally {
    globalThis.fetch = origFetch;
  }

  db._sqlite.close();
});
