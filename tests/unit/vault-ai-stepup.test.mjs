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

test("cloudflare.config.ts configures R2 SITE_ASSETS (lsl-site-assets)", () => {
  const cfConfig = fs.readFileSync(path.join(REPO_ROOT, "adapters/edge/cloudflare/cloudflare.config.ts"), "utf8");
  assert.match(cfConfig, /SITE_ASSETS\s*:\s*bindings\.r2\s*\(/);
  assert.match(cfConfig, /name\s*:\s*"lsl-site-assets"/);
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

  // Invalid non-empty siteSlug -> 400
  const badSlugRes = await worker.fetch(
    new Request("https://example.test/api/ai/generate-image", {
      method: "POST",
      headers: { cookie: ada.cookie, "content-type": "application/json" },
      body: JSON.stringify({ siteSlug: "../bad", assetKind: "poster", model: "gemini-3.1-flash-image", prompt: "Poster" }),
    }),
    env,
  );
  assert.equal(badSlugRes.status, 400);

  // R2 unconfigured check must fail 503 BEFORE upstream fetch() when siteSlug is supplied;
  // omitted siteSlug (local poster/photo mode) returns ephemeral verified dataUrl without requiring R2.
  let fetchCalledWithoutR2 = 0;
  let localGenMode = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    if (localGenMode) {
      let bin = "";
      for (const b of VALID_PNG_BYTES) bin += String.fromCharCode(b);
      return new Response(
        JSON.stringify({
          outputs: [{ type: "image", mime_type: "image/png", data: btoa(bin) }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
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

    localGenMode = true;
    const localPosterRes = await worker.fetch(
      new Request("https://example.test/api/ai/generate-image", {
        method: "POST",
        headers: { cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ assetKind: "poster", model: "gemini-3.1-flash-image", prompt: "Retro Sharpie cardboard poster" }),
      }),
      { DB: db, BYOK_MASTER_KEY: TEST_MASTER_KEY },
    );
    assert.equal(localPosterRes.status, 200);
    const localPosterJson = await localPosterRes.json();
    assert.equal(localPosterJson.ok, true);
    assert.equal(localPosterJson.asset.ephemeral, true);
    assert.equal(localPosterJson.asset.assetKind, "poster");
    assert.equal(localPosterJson.asset.mimeType, "image/png");
    assert.match(localPosterJson.asset.dataUrl, /^data:image\/png;base64,/);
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

test("GAP-02: non-localhost email verification rejects hardcoded fallback secret and returns 503 when signing secret is unconfigured", async () => {
  const { default: worker } = await import("../../adapters/edge/cloudflare/src/worker.js");
  const schemaSql = fs.readFileSync(path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"), "utf8");
  const db = createSimpleD1(schemaSql);

  const forgeEvToken = async (secret, payload) => {
    const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const digest = crypto.createHash("sha256").update(`lsl-email-token-hmac-v1:${secret}`).digest();
    const sig = crypto.createHmac("sha256", digest).update(`ev1.${payloadB64}`).digest("base64url");
    return `ev1.${payloadB64}.${sig}`;
  };

  try {
    const forgedToken = await forgeEvToken("lsl-dev-email-token-local-only", {
      cid: "forged-1",
      handle: "attacker",
      emailLookup: "00".repeat(32),
      emailSalt: "aa".repeat(16),
      emailHash: "bb".repeat(32),
      exp: Date.now() + 600_000,
    });

    const envNoSecrets = { DB: db, RESEND_API_KEY: "re_test_dummy" };
    const regOptRes = await worker.fetch(
      new Request("https://lsl.example/api/auth/register/options", {
        method: "POST",
        headers: { origin: "https://lsl.example", "content-type": "application/json" },
        body: JSON.stringify({
          handle: "attacker",
          displayName: "Attacker",
          emailVerificationToken: forgedToken,
        }),
      }),
      envNoSecrets,
    );
    assert.equal(regOptRes.status, 503);
    const regOptJson = await regOptRes.json();
    assert.equal(regOptJson.ok, false);
    assert.equal(regOptJson.code, "EMAIL_SIGNING_SECRET_UNCONFIGURED");
    assert.equal(regOptJson.challengeId, undefined);

    const startRes = await worker.fetch(
      new Request("https://lsl.example/api/auth/email/register/start", {
        method: "POST",
        headers: { origin: "https://lsl.example", "content-type": "application/json" },
        body: JSON.stringify({ handle: "attacker", email: "attacker@example.org" }),
      }),
      envNoSecrets,
    );
    assert.equal(startRes.status, 503);
    assert.equal((await startRes.json()).code, "EMAIL_SIGNING_SECRET_UNCONFIGURED");

    // Localhost dev origin retains local-only dev fallback when no secret is set
    const localOptRes = await worker.fetch(
      new Request("http://localhost:8787/api/auth/register/options", {
        method: "POST",
        headers: { origin: "http://localhost:8787", "content-type": "application/json" },
        body: JSON.stringify({
          handle: "attacker",
          displayName: "Local Dev",
          emailVerificationToken: forgedToken,
        }),
      }),
      { DB: db, EMAIL_PROVIDER: "console" },
    );
    assert.equal(localOptRes.status, 200);
    assert.ok((await localOptRes.json()).challengeId);
  } finally {
    db._sqlite.close();
  }
});

test("GAP-03: Edge MCP endpoints forward super_admin and owner roles to hydrateSiteState", async () => {
  const { default: worker } = await import("../../adapters/edge/cloudflare/src/worker.js");
  const { initCustomWorld, exportState } = await import("../../dist/js-entry.js");
  const schemaSql = fs.readFileSync(path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"), "utf8");
  const db = createSimpleD1(schemaSql);

  try {
    const boss = await seedAuthUserAndSession(db, {
      userId: "u-boss",
      handle: "boss",
      credId: "cred-boss",
      sessionId: "sess-boss",
      sessionToken: "tok-boss",
    });
    await db.prepare("UPDATE users SET role = 'super_admin' WHERE id = ?").bind(boss.userId).run();

    const writer = await seedAuthUserAndSession(db, {
      userId: "u-writer",
      handle: "writer",
      credId: "cred-writer",
      sessionId: "sess-writer",
      sessionToken: "tok-writer",
    });

    const superLsl = [
      "#lang lsl",
      'Title is "Vault Admin".',
      'Include "auth".',
      "A VaultEntry is a kind of content.",
      "A VaultEntry has a text called title.",
      'Desk is a room at "/desk".',
      'E1 is a VaultEntry in Desk with title "Initial".',
      "The player starts in Desk.",
      "Allow anyone to read VaultEntry.",
      "Allow super-admins to update VaultEntry.",
    ].join("\n");
    const superState = exportState(initCustomWorld(superLsl, "custom"));
    await db
      .prepare("INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published) VALUES ('site-sa', ?, 'vault', 'Vault Admin', 'custom', ?, 1)")
      .bind(boss.userId, JSON.stringify(superState))
      .run();
    await db
      .prepare("INSERT INTO site_specs (site_id, lsl_source) VALUES ('site-sa', ?)")
      .bind(superLsl)
      .run();

    const ownerLsl = [
      "#lang lsl",
      'Title is "Owner Notes".',
      'Include "auth".',
      "A VaultEntry is a kind of content.",
      "A VaultEntry has a text called title.",
      'Desk is a room at "/desk".',
      'E1 is a VaultEntry in Desk with title "Initial".',
      "The player starts in Desk.",
      "Allow anyone to read VaultEntry.",
      "Allow owners to update VaultEntry.",
    ].join("\n");
    const ownerState = exportState(initCustomWorld(ownerLsl, "custom"));
    await db
      .prepare("INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published) VALUES ('site-own', ?, 'notes', 'Owner Notes', 'custom', ?, 1)")
      .bind(writer.userId, JSON.stringify(ownerState))
      .run();
    await db
      .prepare("INSERT INTO site_specs (site_id, lsl_source) VALUES ('site-own', ?)")
      .bind(ownerLsl)
      .run();

    const env = { DB: db };
    const siteMcpSuper = await worker.fetch(
      new Request("https://example.test/u/boss/vault/mcp", {
        method: "POST",
        headers: { cookie: boss.cookie, origin: "https://example.test", "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "update_record", arguments: { id: "e1", payload: { title: "Site Updated" } } },
        }),
      }),
      env,
    );
    assert.equal(siteMcpSuper.status, 200);
    const siteSuperJson = await siteMcpSuper.json();
    assert.equal(siteSuperJson.result?.structuredContent?.ok, true);
    assert.equal(siteSuperJson.result?.structuredContent?.status, 200);

    const mainMcpSuper = await worker.fetch(
      new Request("https://example.test/api/mcp", {
        method: "POST",
        headers: { cookie: boss.cookie, origin: "https://example.test", "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "run_site_action", arguments: { slug: "vault", verb: "update", direct: "e1", payload: { title: "Main Updated" } } },
        }),
      }),
      env,
    );
    assert.equal(mainMcpSuper.status, 200);
    const mainSuperJson = await mainMcpSuper.json();
    assert.equal(mainSuperJson.result?.structuredContent?.ok, true);
    assert.equal(mainSuperJson.result?.structuredContent?.status, 200);

    // Regular "user" owner must still satisfy Allow owners to update ... via MCP
    const siteMcpOwner = await worker.fetch(
      new Request("https://example.test/u/writer/notes/mcp", {
        method: "POST",
        headers: { cookie: writer.cookie, origin: "https://example.test", "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "update_record", arguments: { id: "e1", payload: { title: "Owner Updated" } } },
        }),
      }),
      env,
    );
    assert.equal((await siteMcpOwner.json()).result?.structuredContent?.status, 200);

    const mainMcpOwner = await worker.fetch(
      new Request("https://example.test/api/mcp", {
        method: "POST",
        headers: { cookie: writer.cookie, origin: "https://example.test", "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "run_site_action", arguments: { slug: "notes", verb: "update", direct: "e1", payload: { title: "Owner Main" } } },
        }),
      }),
      env,
    );
    assert.equal((await mainMcpOwner.json()).result?.structuredContent?.status, 200);
  } finally {
    db._sqlite.close();
  }
});

test("GAP-04: Edge MCP, Public Site JSON, and SSR hide unpublished drafts and locked-room entities from guests", async () => {
  const { default: worker } = await import("../../adapters/edge/cloudflare/src/worker.js");
  const { initWorld, exportState } = await import("../../dist/js-entry.js");
  const schemaSql = fs.readFileSync(path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"), "utf8");
  const db = createSimpleD1(schemaSql);

  try {
    const alice = await seedAuthUserAndSession(db, {
      userId: "u-alice",
      handle: "alice",
      credId: "cred-alice",
      sessionId: "sess-alice",
      sessionToken: "tok-alice",
    });

    const blogState = exportState(initWorld("blog-wiki"));
    await db
      .prepare("INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published) VALUES ('site-blog', ?, 'my-blog', 'Blog & Wiki', 'blog-wiki', ?, 1)")
      .bind(alice.userId, JSON.stringify(blogState))
      .run();

    const barState = exportState(initWorld("leftys-bar"));
    const barLslSource = fs.readFileSync(path.join(REPO_ROOT, "examples/leftys-crud-bar.lsl"), "utf8");
    await db
      .prepare("INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published) VALUES ('site-bar', ?, 'leftys', 'Leftys Bar', 'leftys-bar', ?, 1)")
      .bind(alice.userId, JSON.stringify(barState))
      .run();
    await db
      .prepare("INSERT INTO site_specs (site_id, lsl_source) VALUES ('site-bar', ?)")
      .bind(barLslSource)
      .run();

    const r2Objects = new Map();
    const r2 = {
      async put(key, val, opts = {}) {
        const bytes = val instanceof Uint8Array ? new Uint8Array(val) : new TextEncoder().encode(String(val ?? ""));
        r2Objects.set(key, { key, bytes, httpMetadata: opts.httpMetadata || {}, customMetadata: opts.customMetadata || {} });
      },
      async get(key) {
        const e = r2Objects.get(key);
        if (!e) return null;
        return { key: e.key, size: e.bytes.byteLength, httpMetadata: e.httpMetadata, customMetadata: e.customMetadata, body: new ReadableStream({ start(c) { c.enqueue(e.bytes); c.close(); } }) };
      },
      async list({ prefix = "" } = {}) {
        return { objects: [...r2Objects.values()].filter((o) => o.key.startsWith(prefix)).map((o) => ({ key: o.key, size: o.bytes.byteLength })), truncated: false };
      },
      async delete(key) { r2Objects.delete(key); },
    };
    const env = { DB: db, SITE_ASSETS: r2, WEBAUTHN_ORIGIN: "https://example.test" };

    // Guest site MCP list_records + scene + backlinks + revisions + search hide wasm-roadmap-draft
    const listRecRes = await worker.fetch(
      new Request("https://example.test/u/alice/my-blog/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_records", arguments: {} } }),
      }),
      env,
    );
    const listRecIds = (await listRecRes.json()).result.structuredContent.records.map((r) => r.id);
    assert.equal(listRecIds.includes("wasm-roadmap-draft"), false);
    assert.equal(listRecIds.includes("compiler-notes"), true);

    const sceneRes = await worker.fetch(
      new Request("https://example.test/u/alice/my-blog/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "lsl://site/alice/my-blog/scene" } }),
      }),
      env,
    );
    const sceneJson = JSON.parse((await sceneRes.json()).result.contents[0].text);
    assert.equal(sceneJson.allThings.some((t) => t.id === "wasm-roadmap-draft"), false);

    const backlinksRes = await worker.fetch(
      new Request("https://example.test/u/alice/my-blog/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_backlinks", arguments: { id: "compiler-notes" } } }),
      }),
      env,
    );
    const backlinkIds = (await backlinksRes.json()).result.structuredContent.backlinks.map((b) => b.id);
    assert.equal(backlinkIds.includes("wasm-roadmap-draft"), false);

    const vipRecRes = await worker.fetch(
      new Request("https://example.test/u/alice/leftys/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "list_records", arguments: { roomId: "vip-lounge" } } }),
      }),
      env,
    );
    assert.equal((await vipRecRes.json()).result.structuredContent.count, 0);

    // Public JSON + public SSR HTML + public article + main MCP site resource exclude draft
    const pubJsonRes = await worker.fetch(new Request("https://example.test/api/sites/public/alice/my-blog"), env);
    assert.equal(pubJsonRes.status, 200);
    const pubJson = await pubJsonRes.json();
    assert.equal(pubJson.site.state.things.some((t) => t.id === "wasm-roadmap-draft"), false);

    const pubArticleDraft = await worker.fetch(new Request("https://example.test/u/alice/my-blog/p/wasm-bundle-roadmap"), env);
    assert.equal(pubArticleDraft.status, 404);

    const mainSiteRes = await worker.fetch(
      new Request("https://example.test/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "resources/read", params: { uri: "lsl://sites/alice/my-blog" } }),
      }),
      env,
    );
    const mainSitePayload = JSON.parse((await mainSiteRes.json()).result.contents[0].text);
    assert.equal(mainSitePayload.state.things.some((t) => t.id === "wasm-roadmap-draft"), false);

    // Authenticated owner still sees wasm-roadmap-draft via site MCP
    const ownerListRes = await worker.fetch(
      new Request("https://example.test/u/alice/my-blog/mcp", {
        method: "POST",
        headers: { cookie: alice.cookie, origin: "https://example.test", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "list_records", arguments: {} } }),
      }),
      env,
    );
    const ownerIds = (await ownerListRes.json()).result.structuredContent.records.map((r) => r.id);
    assert.equal(ownerIds.includes("wasm-roadmap-draft"), true);

    // Once published: true is set on wasm-roadmap-draft (Allow anyone to read Post), public article returns 200
    const pubAct = await worker.fetch(
      new Request("https://example.test/api/sites/my-blog/action", {
        method: "PUT",
        headers: { cookie: alice.cookie, origin: "https://example.test", "content-type": "application/json" },
        body: JSON.stringify({ verb: "update", direct: "wasm-roadmap-draft", payload: { published: true } }),
      }),
      env,
    );
    assert.equal(pubAct.status, 200);
    const uploadStaticRes = await worker.fetch(
      new Request("https://example.test/api/sites/my-blog/static", {
        method: "PUT",
        headers: { cookie: alice.cookie, origin: "https://example.test", "content-type": "application/json" },
        body: JSON.stringify({
          files: {
            "index.html": { content: "<!doctype html><html><body><h1>Blog &amp; Wiki</h1></body></html>", contentType: "text/html" },
            "p/wasm-bundle-roadmap.html": { content: "<!doctype html><html><body><h1>WASM Bundle Roadmap</h1></body></html>", contentType: "text/html" },
          },
        }),
      }),
      env,
    );
    assert.equal(uploadStaticRes.status, 200);
    const pubArticleLive = await worker.fetch(new Request("https://example.test/u/alice/my-blog/p/wasm-bundle-roadmap"), env);
    assert.equal(pubArticleLive.status, 200);
  } finally {
    db._sqlite.close();
  }
});

test("GAP-07: Edge static deploy excludes unpublished drafts and locked-room records from uploaded bundle", async () => {
  const { default: worker } = await import("../../adapters/edge/cloudflare/src/worker.js");
  const { buildStaticBundle } = await import("../../adapters/browser/web/static-bundle.js");
  const { filterPublicSiteData } = await import("../../adapters/edge/cloudflare/src/edge/sites.js");
  const {
    initWorld,
    exportState,
    getBlueprint,
    getScene,
    getSitemap,
    buildTalMetalContext,
    renderSiteWithTalMetal,
  } = await import("../../dist/js-entry.js");
  const schemaSql = fs.readFileSync(path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"), "utf8");
  const db = createSimpleD1(schemaSql);

  const origFetch = globalThis.fetch;
  const uploadedFiles = new Map();
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("https://neocities.org/api/upload")) {
      const form = init?.body;
      if (form && typeof form.entries === "function") {
        for (const [k, v] of form.entries()) {
          if (v && typeof v.text === "function") {
            uploadedFiles.set(k, await v.text());
          } else {
            uploadedFiles.set(k, String(v));
          }
        }
      }
      return new Response(JSON.stringify({ result: "success", message: "uploaded" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch in GAP-07 deploy test: ${u}`);
  };

  try {
    const alice = await seedAuthUserAndSession(db, {
      userId: "u-alice-dep",
      handle: "alice_dep",
      credId: "cred-alice-dep",
      sessionId: "sess-alice-dep",
      sessionToken: "tok-alice-dep",
    });

    const blogWrapped = initWorld("blog-wiki");
    const blogState = exportState(blogWrapped);
    await db
      .prepare("INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published) VALUES ('site-blog-dep', ?, 'ada-blog', 'Ada Blog', 'blog-wiki', ?, 1)")
      .bind(alice.userId, JSON.stringify(blogState))
      .run();

    const r2Objects = new Map();
    const r2 = {
      async put(key, val, opts = {}) {
        const bytes = val instanceof Uint8Array ? new Uint8Array(val) : new TextEncoder().encode(String(val ?? ""));
        r2Objects.set(key, { key, bytes, httpMetadata: opts.httpMetadata || {}, customMetadata: opts.customMetadata || {} });
      },
      async get(key) {
        const e = r2Objects.get(key);
        if (!e) return null;
        return { key: e.key, size: e.bytes.byteLength, httpMetadata: e.httpMetadata, customMetadata: e.customMetadata, body: new ReadableStream({ start(c) { c.enqueue(e.bytes); c.close(); } }) };
      },
      async list({ prefix = "" } = {}) {
        return { objects: [...r2Objects.values()].filter((o) => o.key.startsWith(prefix)).map((o) => ({ key: o.key, size: o.bytes.byteLength })), truncated: false };
      },
      async delete(key) { r2Objects.delete(key); },
    };

    const env = {
      DB: db,
      SITE_ASSETS: r2,
      WEBAUTHN_ORIGIN: "https://example.test",
      BYOK_MASTER_KEY: TEST_MASTER_KEY,
    };

    const publicFiltered = filterPublicSiteData({
      state: blogState,
      scene: getScene(blogWrapped),
      sitemap: getSitemap(blogWrapped),
    });
    const bundle = buildStaticBundle({
      worldId: "blog-wiki",
      title: "Ada Blog",
      slug: "ada-blog",
      blueprint: getBlueprint("blog-wiki"),
      scene: publicFiltered.scene,
      snapshot: publicFiltered.state,
      sitemap: getSitemap(blogWrapped),
      publicOnly: true,
    });
    assert.equal(Object.hasOwn(bundle.files, "world.lsl"), false);
    const homeCtx = buildTalMetalContext({
      title: "Ada Blog",
      staticMode: true,
      isHome: true,
      things: publicFiltered.scene.allThings,
      allThings: publicFiltered.scene.allThings,
      routes: getSitemap(blogWrapped)?.rooms || [],
    });
    const indexHtml = renderSiteWithTalMetal({
      designKey: "corporate-wiki",
      templateName: "wiki-handbook",
      layoutName: homeCtx.layoutName,
      context: homeCtx.context,
    });
    const helloRec = publicFiltered.scene.allThings.find(
      (t) => t?.properties?.slug === "hello-racket-world",
    );
    assert.ok(helloRec, "Expected public hello-racket-world record");
    const helloCtx = buildTalMetalContext({
      title: "Ada Blog",
      staticMode: true,
      isHome: false,
      things: publicFiltered.scene.allThings,
      allThings: publicFiltered.scene.allThings,
      routes: getSitemap(blogWrapped)?.rooms || [],
      record: helloRec,
    });
    const helloHtml = renderSiteWithTalMetal({
      designKey: "corporate-wiki",
      templateName: "wiki-handbook",
      layoutName: helloCtx.layoutName,
      context: helloCtx.context,
    });
    const staticPayloadFiles = {
      "index.html": { content: indexHtml, contentType: "text/html" },
      "p/hello-racket-world.html": { content: helloHtml, contentType: "text/html" },
    };
    for (const [relPath, val] of Object.entries(bundle.files)) {
      if (relPath.startsWith(".github/") || relPath === ".nojekyll") continue;
      if (typeof val === "string") {
        const ct = relPath.endsWith(".html")
          ? "text/html"
          : relPath.endsWith(".json") || relPath.endsWith(".webmanifest")
            ? "application/json"
            : relPath.endsWith(".svg")
              ? "image/svg+xml"
              : relPath.endsWith(".xml")
                ? "application/xml"
                : "application/javascript";
        staticPayloadFiles[relPath] = { content: val, contentType: ct };
      }
    }
    const uploadStaticRes = await worker.fetch(
      new Request("https://example.test/api/sites/ada-blog/static", {
        method: "PUT",
        headers: { cookie: alice.cookie, origin: "https://example.test", "content-type": "application/json" },
        body: JSON.stringify({ files: staticPayloadFiles }),
      }),
      env,
    );
    assert.equal(uploadStaticRes.status, 200);

    const vaultGrant = await seedGrant(db, {
      userId: alice.userId,
      sessionId: alice.sessionId,
      credId: alice.credId,
      scope: "vault_write",
      token: "grant-vault-gap07",
    });
    const putVault = await worker.fetch(
      new Request("https://example.test/api/vault/keys/neocities", {
        method: "PUT",
        headers: {
          cookie: alice.cookie,
          origin: "https://example.test",
          "x-lsl-stepup": vaultGrant,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          apiKey: "neocities-test-key-000000001",
          metadata: { sitename: "adablog" },
        }),
      }),
      env,
    );
    assert.equal(putVault.status, 200);

    const deployGrant = await seedGrant(db, {
      userId: alice.userId,
      sessionId: alice.sessionId,
      credId: alice.credId,
      scope: "deploy",
      token: "grant-deploy-gap07",
    });
    const deployRes = await worker.fetch(
      new Request("https://example.test/api/sites/ada-blog/deploy/neocities", {
        method: "POST",
        headers: {
          cookie: alice.cookie,
          origin: "https://example.test",
          "x-lsl-stepup": deployGrant,
          "content-type": "application/json",
        },
        body: JSON.stringify({ sitename: "adablog" }),
      }),
      env,
    );
    assert.equal(deployRes.status, 200);

    assert.equal(uploadedFiles.has("index.html"), true);
    assert.equal(uploadedFiles.has("p/hello-racket-world.html"), true);
    assert.equal(uploadedFiles.has("p/wasm-bundle-roadmap.html"), false);
    assert.equal(uploadedFiles.has("world.lsl"), false);
    assert.equal(uploadedFiles.get("index.html").includes("WASM Bundle Roadmap"), false);
    const snap = JSON.parse(uploadedFiles.get("snapshot.json"));
    assert.equal(snap.things.some((t) => t.id === "wasm-roadmap-draft"), false);
    assert.deepEqual(snap.log, []);

    // GAP-13: Creating a published:false draft must not leak its title via public SSR HTML or public JSON log
    const createDraftRes = await worker.fetch(
      new Request("https://example.test/api/sites/ada-blog/action", {
        method: "PUT",
        headers: {
          cookie: alice.cookie,
          origin: "https://example.test",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          verb: "create",
          direct: "post",
          payload: {
            title: "Top Secret M5 Draft",
            slug: "top-secret-m5-draft",
            body: "Hidden draft prose.",
            published: false,
          },
        }),
      }),
      env,
    );
    assert.equal(createDraftRes.status, 200);

    const pubHtmlRes = await worker.fetch(new Request("https://example.test/u/alice_dep/ada-blog"), env);
    assert.equal(pubHtmlRes.status, 200);
    const pubHtml = await pubHtmlRes.text();
    assert.equal(pubHtml.includes("Top Secret M5 Draft"), false);

    const pubJsonRes = await worker.fetch(new Request("https://example.test/api/sites/public/alice_dep/ada-blog"), env);
    assert.equal(pubJsonRes.status, 200);
    const pubJson = await pubJsonRes.json();
    assert.deepEqual(pubJson.site.state.log, []);
    assert.equal(JSON.stringify(pubJson).includes("Top Secret M5 Draft"), false);
  } finally {
    globalThis.fetch = origFetch;
    db._sqlite.close();
  }
});

test("GAP-18: Edge site MCP get_room_scene filters unpublished drafts from vocabulary for guests", async () => {
  const { default: worker } = await import("../../adapters/edge/cloudflare/src/worker.js");
  const { initWorld, exportState } = await import("../../dist/js-entry.js");
  const schemaSql = fs.readFileSync(path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"), "utf8");
  const db = createSimpleD1(schemaSql);

  try {
    const alice = await seedAuthUserAndSession(db, {
      userId: "u-alice-gap18",
      handle: "alice_gap18",
      credId: "cred-alice-gap18",
      sessionId: "sess-alice-gap18",
      sessionToken: "tok-alice-gap18",
    });

    const blogState = exportState(initWorld("blog-wiki"));
    await db
      .prepare("INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published) VALUES ('site-gap18', ?, 'alice-blog', 'Alice Blog', 'blog-wiki', ?, 1)")
      .bind(alice.userId, JSON.stringify(blogState))
      .run();

    const env = { DB: db };

    // Owner creates an unpublished draft in the starting room (Editorial Desk)
    const createRes = await worker.fetch(
      new Request("https://example.test/api/sites/alice-blog/action", {
        method: "PUT",
        headers: {
          cookie: alice.cookie,
          origin: "https://example.test",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          verb: "create",
          direct: "post",
          payload: {
            title: "Secret Desk Draft",
            slug: "secret-desk-draft",
            body: "Hidden unpublished draft in starting room.",
            published: false,
          },
        }),
      }),
      env,
    );
    assert.equal(createRes.status, 200);
    const createdJson = await createRes.json();
    const createdId = createdJson.diffs?.find((d) => d?.type === "create")?.id;
    assert.ok(createdId, "Expected created draft ID");

    // Guest POST /u/alice_gap18/alice-blog/mcp get_room_scene omits unpublished drafts from both scene and vocabulary
    const guestSceneRes = await worker.fetch(
      new Request("https://example.test/u/alice_gap18/alice-blog/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_room_scene", arguments: {} },
        }),
      }),
      env,
    );
    assert.equal(guestSceneRes.status, 200);
    const guestPayload = (await guestSceneRes.json()).result?.structuredContent;
    const guestSceneIds = (guestPayload?.scene?.things || []).map((t) => t.id);
    const guestAllIds = (guestPayload?.scene?.allThings || []).map((t) => t.id);
    const guestVocabIds = (guestPayload?.vocabulary?.["visible-things"] || []).map((e) => e[0]);

    assert.equal(guestSceneIds.includes(createdId), false);
    assert.equal(guestAllIds.includes(createdId), false);
    assert.equal(guestVocabIds.includes(createdId), false);
    assert.equal(guestVocabIds.includes("wasm-roadmap-draft"), false);
    assert.equal(guestVocabIds.includes("compiler-notes"), true);

    // Owner still receives the draft in both scene and vocabulary
    const ownerSceneRes = await worker.fetch(
      new Request("https://example.test/u/alice_gap18/alice-blog/mcp", {
        method: "POST",
        headers: {
          cookie: alice.cookie,
          origin: "https://example.test",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "get_room_scene", arguments: {} },
        }),
      }),
      env,
    );
    assert.equal(ownerSceneRes.status, 200);
    const ownerPayload = (await ownerSceneRes.json()).result?.structuredContent;
    const ownerSceneIds = (ownerPayload?.scene?.things || []).map((t) => t.id);
    const ownerVocabIds = (ownerPayload?.vocabulary?.["visible-things"] || []).map((e) => e[0]);
    assert.equal(ownerSceneIds.includes(createdId), true);
    assert.equal(ownerVocabIds.includes(createdId), true);
  } finally {
    db._sqlite.close();
  }
});
