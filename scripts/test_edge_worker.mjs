import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const requireFromEdge = createRequire(
  new URL("../adapters/edge/cloudflare/package.json", import.meta.url),
);
const { isoBase64URL, isoCBOR } = requireFromEdge("@simplewebauthn/server/helpers");
const { default: worker } = await import("../adapters/edge/cloudflare/src/worker.js");
const { parseFeedDocument } = await import("../adapters/edge/cloudflare/src/edge/rss.js");

function normalizeD1Value(value) {
  if (value instanceof Uint8Array) {
    return Array.from(value);
  }
  return value;
}

function normalizeD1Row(row) {
  if (!row || typeof row !== "object") {
    return null;
  }
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = normalizeD1Value(v);
  }
  return out;
}

function validateBindParams(params) {
  for (let i = 0; i < params.length; i += 1) {
    if (params[i] === undefined) {
      throw new TypeError(`D1_TYPE_ERROR: Type 'undefined' not supported for bind parameter ${i + 1}`);
    }
  }
}

function createD1Shim(schemaSql) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(schemaSql);

  function createBoundStatement(sql, boundParams = []) {
    const stmt = sqlite.prepare(sql);
    return {
      _sql: sql,
      _params: boundParams,
      bind(...args) {
        validateBindParams(args);
        return createBoundStatement(sql, args);
      },
      async first(columnName) {
        const row = stmt.get(...boundParams);
        if (row === undefined) {
          return null;
        }
        const normalized = normalizeD1Row(row);
        if (typeof columnName === "string") {
          return Object.hasOwn(normalized, columnName) ? normalized[columnName] : null;
        }
        return normalized;
      },
      async all() {
        const rows = stmt.all(...boundParams).map(normalizeD1Row);
        return {
          results: rows,
          success: true,
          meta: { duration: 0, changes: 0, last_row_id: 0 },
        };
      },
      async run() {
        const info = stmt.run(...boundParams);
        return {
          results: [],
          success: true,
          meta: {
            duration: 0,
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
        };
      },
      async raw(options = {}) {
        const rows = stmt.all(...boundParams).map(normalizeD1Row);
        const cols = stmt.columns().map((c) => c.name);
        const dataRows = rows.map((r) => cols.map((c) => r[c]));
        if (options?.columnNames) {
          return [cols, ...dataRows];
        }
        return dataRows;
      },
    };
  }

  return {
    _sqlite: sqlite,
    prepare(sql) {
      return createBoundStatement(sql, []);
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE;");
      try {
        const results = [];
        for (const bound of statements) {
          const stmt = sqlite.prepare(bound._sql);
          const hasCols = stmt.columns().length > 0;
          if (hasCols) {
            const rows = stmt.all(...bound._params).map(normalizeD1Row);
            results.push({
              results: rows,
              success: true,
              meta: { duration: 0, changes: 0, last_row_id: 0 },
            });
          } else {
            const info = stmt.run(...bound._params);
            results.push({
              results: [],
              success: true,
              meta: {
                duration: 0,
                changes: Number(info.changes ?? 0),
                last_row_id: Number(info.lastInsertRowid ?? 0),
              },
            });
          }
        }
        sqlite.exec("COMMIT;");
        return results;
      } catch (err) {
        sqlite.exec("ROLLBACK;");
        throw err;
      }
    },
    async exec(sql) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
  };
}

function concatBytes(...chunks) {
  const total = chunks.reduce((sum, item) => sum + item.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function uint32BE(value) {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, value, false);
  return buf;
}

function uint16BE(value) {
  const buf = new Uint8Array(2);
  new DataView(buf.buffer).setUint16(0, value, false);
  return buf;
}

function sha256Bytes(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  return new Uint8Array(crypto.createHash("sha256").update(bytes).digest());
}

function createVirtualAuthenticator(initialCounter = 0) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const jwk = publicKey.export({ format: "jwk" });
  const xBytes = isoBase64URL.toBuffer(jwk.x);
  const yBytes = isoBase64URL.toBuffer(jwk.y);
  const cosePublicKey = isoCBOR.encode(
    new Map([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, xBytes],
      [-3, yBytes],
    ]),
  );

  const credentialIdBytes = crypto.randomBytes(32);
  const credentialId = isoBase64URL.fromBuffer(credentialIdBytes);
  const aaguid = new Uint8Array(16);
  let counter = initialCounter;
  let storedUserHandle = null;

  return {
    credentialId,
    get counter() {
      return counter;
    },
    createRegistrationResponse(options, { origin, rpId, uv = true, up = true } = {}) {
      storedUserHandle = options.user.id;
      const effectiveRpId = rpId || options.rp.id;
      const rpIdHash = sha256Bytes(effectiveRpId);
      const flags =
        (up ? 0x01 : 0x00) |
        (uv ? 0x04 : 0x00) |
        0x08 |
        0x10 |
        0x40;
      const authData = concatBytes(
        rpIdHash,
        new Uint8Array([flags]),
        uint32BE(counter),
        aaguid,
        uint16BE(credentialIdBytes.length),
        credentialIdBytes,
        cosePublicKey,
      );
      const attestationObject = isoCBOR.encode(
        new Map([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", authData],
        ]),
      );
      const clientDataBytes = new TextEncoder().encode(
        JSON.stringify({
          type: "webauthn.create",
          challenge: options.challenge,
          origin,
          crossOrigin: false,
        }),
      );
      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        authenticatorAttachment: "platform",
        response: {
          clientDataJSON: isoBase64URL.fromBuffer(clientDataBytes),
          attestationObject: isoBase64URL.fromBuffer(attestationObject),
          transports: ["internal", "hybrid"],
        },
        clientExtensionResults: { credProps: { rk: true } },
      };
    },
    createAuthenticationResponse(
      options,
      {
        origin,
        rpId,
        uv = true,
        up = true,
        nextCounter,
        tamperSignature = false,
        overrideCredentialId = null,
      } = {},
    ) {
      if (typeof nextCounter === "number") {
        counter = nextCounter;
      } else {
        counter += 1;
      }
      const effectiveRpId = rpId || options.rpId;
      const rpIdHash = sha256Bytes(effectiveRpId);
      const flags = (up ? 0x01 : 0x00) | (uv ? 0x04 : 0x00) | 0x08 | 0x10;
      const authData = concatBytes(rpIdHash, new Uint8Array([flags]), uint32BE(counter));
      const clientDataBytes = new TextEncoder().encode(
        JSON.stringify({
          type: "webauthn.get",
          challenge: options.challenge,
          origin,
          crossOrigin: false,
        }),
      );
      const sigBase = concatBytes(authData, sha256Bytes(clientDataBytes));
      const signature = new Uint8Array(crypto.sign("sha256", sigBase, privateKey));
      if (tamperSignature) {
        signature[signature.length - 1] ^= 0xff;
      }
      const usedId = overrideCredentialId || credentialId;
      return {
        id: usedId,
        rawId: usedId,
        type: "public-key",
        authenticatorAttachment: "platform",
        response: {
          clientDataJSON: isoBase64URL.fromBuffer(clientDataBytes),
          authenticatorData: isoBase64URL.fromBuffer(authData),
          signature: isoBase64URL.fromBuffer(signature),
          userHandle: storedUserHandle || undefined,
        },
        clientExtensionResults: {},
      };
    },
  };
}

function extractSessionCookie(setCookieHeader) {
  assert.ok(setCookieHeader, "Expected Set-Cookie header");
  assert.match(setCookieHeader, /lsl_session=[^;]+/);
  assert.match(setCookieHeader, /\bHttpOnly\b/i);
  assert.match(setCookieHeader, /\bSecure\b/i);
  assert.match(setCookieHeader, /\bSameSite=Lax\b/i);
  assert.match(setCookieHeader, /\bPath=\/(?:;|$)/i);
  assert.match(setCookieHeader, /\bMax-Age=604800\b/i);
  return setCookieHeader.split(";")[0];
}

async function callJson(env, origin, pathname, { method = "GET", body, cookie, headers = {} } = {}) {
  const reqHeaders = new Headers(headers);
  if (cookie) {
    reqHeaders.set("cookie", cookie);
  }
  if (body !== undefined) {
    reqHeaders.set("content-type", "application/json");
  }
  const request = new Request(`${origin}${pathname}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const response = await worker.fetch(request, env);
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { response, status: response.status, json, text };
}

async function main() {
  const schemaPath = path.join(REPO_ROOT, "adapters", "edge", "cloudflare", "schema.sql");
  const schemaSql = fs.readFileSync(schemaPath, "utf8");
  const db = createD1Shim(schemaSql);
  // Verify schema.sql is idempotent when applied repeatedly
  await db.exec(schemaSql);
  const assetHits = [];
  const env = {
    DB: db,
    ASSETS: {
      async fetch(req) {
        assetHits.push(new URL(req.url).pathname);
        return new Response(`STATIC:${new URL(req.url).pathname}`, {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      },
    },
  };
  const ORIGIN = "https://lsl-edge.example.workers.dev";
  const RP_ID = "lsl-edge.example.workers.dev";

  // 1. D1 shim parity checks (undefined bind, .first() -> null, BLOB -> number[], batch rollback)
  await assert.rejects(
    async () => db.prepare("SELECT ?").bind(undefined).first(),
    /D1_TYPE_ERROR/,
  );
  assert.equal(await db.prepare("SELECT id FROM users WHERE handle = ?").bind("nobody").first(), null);
  await assert.rejects(
    async () =>
      db.batch([
        db.prepare("INSERT INTO users (id, handle, display_name, passkey_user_id) VALUES (?, ?, ?, ?)").bind(
          "tx-u1",
          "tx_user",
          "TX User",
          "tx-puid-1",
        ),
        db.prepare("INSERT INTO users (id, handle, display_name, passkey_user_id) VALUES (?, ?, ?, ?)").bind(
          "tx-u2",
          "tx_user",
          "Duplicate",
          "tx-puid-2",
        ),
      ]),
    /UNIQUE/,
  );
  assert.equal(await db.prepare("SELECT id FROM users WHERE id = ?").bind("tx-u1").first(), null);

  // 2. Registration options validation & defaults
  const badHandle = await callJson(env, ORIGIN, "/api/auth/register/options", {
    method: "POST",
    body: { handle: "!", displayName: "Bad" },
  });
  assert.equal(badHandle.status, 400);

  const regOpts = await callJson(env, ORIGIN, "/api/auth/register/options", {
    method: "POST",
    body: { handle: "Ada_Lovelace", displayName: "Ada Lovelace" },
  });
  assert.equal(regOpts.status, 200);
  assert.equal(regOpts.json.rpId, RP_ID);
  assert.equal(regOpts.json.options.rp.id, RP_ID);
  assert.equal(regOpts.json.options.user.name, "ada_lovelace");
  assert.equal(regOpts.json.options.authenticatorSelection.residentKey, "required");
  assert.equal(regOpts.json.options.authenticatorSelection.requireResidentKey, true);
  assert.equal(regOpts.json.options.authenticatorSelection.userVerification, "preferred");
  const algIds = regOpts.json.options.pubKeyCredParams.map((p) => p.alg);
  assert.ok(algIds.includes(-7) && algIds.includes(-8) && algIds.includes(-257));

  // 3. Real ECDSA P-256 registration verify + HttpOnly Secure SameSite=Lax cookie
  const adaAuth = createVirtualAuthenticator(0);
  const regAttestation = adaAuth.createRegistrationResponse(regOpts.json.options, {
    origin: ORIGIN,
    uv: true,
  });
  const regVerify = await callJson(env, ORIGIN, "/api/auth/register/verify", {
    method: "POST",
    body: { challengeId: regOpts.json.challengeId, response: regAttestation },
  });
  assert.equal(regVerify.status, 200);
  assert.equal(regVerify.json.verified, true);
  assert.equal(regVerify.json.user.handle, "ada_lovelace");
  assert.equal(regVerify.json.credentialId, adaAuth.credentialId);
  const adaCookie = extractSessionCookie(regVerify.response.headers.get("set-cookie"));

  // Check D1 BLOB parity (number[]) and hashed session token storage
  const storedCred = await db
    .prepare("SELECT credential_public_key, counter FROM passkey_credentials WHERE id = ?")
    .bind(adaAuth.credentialId)
    .first();
  assert.ok(Array.isArray(storedCred.credential_public_key), "D1 BLOB must serialize as number[]");
  assert.equal(storedCred.counter, 0);
  const rawToken = adaCookie.split("=")[1];
  const storedSessionByRaw = await db
    .prepare("SELECT id FROM sessions WHERE token_hash = ?")
    .bind(rawToken)
    .first();
  assert.equal(storedSessionByRaw, null, "Session table must store SHA-256 hash, not raw token");

  // 4. Single-use challenge replay, taken handle 409, expired challenge, tampered origin, UV policy
  const replayReg = await callJson(env, ORIGIN, "/api/auth/register/verify", {
    method: "POST",
    body: { challengeId: regOpts.json.challengeId, response: regAttestation },
  });
  assert.equal(replayReg.status, 400);

  const takenHandle = await callJson(env, ORIGIN, "/api/auth/register/options", {
    method: "POST",
    body: { handle: "ada_lovelace", displayName: "Imposter" },
  });
  assert.equal(takenHandle.status, 409);

  // Expired challenge rejection
  const expRegOpts = await callJson(env, ORIGIN, "/api/auth/register/options", {
    method: "POST",
    body: { handle: "expired_user", displayName: "Expired" },
  });
  await db
    .prepare("UPDATE auth_challenges SET expires_at = ? WHERE id = ?")
    .bind(Date.now() - 10_000, expRegOpts.json.challengeId)
    .run();
  const expAuth = createVirtualAuthenticator(0);
  const expVerify = await callJson(env, ORIGIN, "/api/auth/register/verify", {
    method: "POST",
    body: {
      challengeId: expRegOpts.json.challengeId,
      response: expAuth.createRegistrationResponse(expRegOpts.json.options, { origin: ORIGIN }),
    },
  });
  assert.equal(expVerify.status, 400);

  // Wrong origin rejection
  const wrongOrigOpts = await callJson(env, ORIGIN, "/api/auth/register/options", {
    method: "POST",
    body: { handle: "wrong_origin", displayName: "Wrong Origin" },
  });
  const wrongOrigAuth = createVirtualAuthenticator(0);
  const wrongOrigVerify = await callJson(env, ORIGIN, "/api/auth/register/verify", {
    method: "POST",
    body: {
      challengeId: wrongOrigOpts.json.challengeId,
      response: wrongOrigAuth.createRegistrationResponse(wrongOrigOpts.json.options, {
        origin: "https://evil.example",
      }),
    },
  });
  assert.equal(wrongOrigVerify.status, 400);

  // UP=1, UV=0 succeeds with expected_uv='preferred' (Bob)
  const bobOpts = await callJson(env, ORIGIN, "/api/auth/register/options", {
    method: "POST",
    body: { handle: "bob", displayName: "Bob Builder" },
  });
  const bobAuth = createVirtualAuthenticator(0);
  const bobVerify = await callJson(env, ORIGIN, "/api/auth/register/verify", {
    method: "POST",
    body: {
      challengeId: bobOpts.json.challengeId,
      response: bobAuth.createRegistrationResponse(bobOpts.json.options, {
        origin: ORIGIN,
        uv: false,
      }),
    },
  });
  assert.equal(bobVerify.status, 200);
  const bobCookie = extractSessionCookie(bobVerify.response.headers.get("set-cookie"));

  // UV=0 rejected when expected_uv='required'
  const uvReqOpts = await callJson(env, ORIGIN, "/api/auth/register/options", {
    method: "POST",
    body: { handle: "uv_strict", displayName: "UV Strict" },
  });
  await db
    .prepare("UPDATE auth_challenges SET expected_uv = 'required' WHERE id = ?")
    .bind(uvReqOpts.json.challengeId)
    .run();
  const uvStrictAuth = createVirtualAuthenticator(0);
  const uvStrictFail = await callJson(env, ORIGIN, "/api/auth/register/verify", {
    method: "POST",
    body: {
      challengeId: uvReqOpts.json.challengeId,
      response: uvStrictAuth.createRegistrationResponse(uvReqOpts.json.options, {
        origin: ORIGIN,
        uv: false,
      }),
    },
  });
  assert.equal(uvStrictFail.status, 400);

  // 5. Login options (allowCredentials: []), unknown credential 404, real assertion, counter replay
  const loginOpts1 = await callJson(env, ORIGIN, "/api/auth/login/options", {
    method: "POST",
    body: {},
  });
  assert.equal(loginOpts1.status, 200);
  assert.equal(loginOpts1.json.rpId, RP_ID);
  assert.deepEqual(loginOpts1.json.options.allowCredentials, []);
  assert.equal(loginOpts1.json.options.userVerification, "preferred");

  const unknownCredResp = adaAuth.createAuthenticationResponse(loginOpts1.json.options, {
    origin: ORIGIN,
    overrideCredentialId: "nonexistent-credential-id-xyz",
  });
  const unknownVerify = await callJson(env, ORIGIN, "/api/auth/login/verify", {
    method: "POST",
    body: { challengeId: loginOpts1.json.challengeId, response: unknownCredResp },
  });
  assert.equal(unknownVerify.status, 404);
  assert.equal(unknownVerify.json.code, "UNKNOWN_CREDENTIAL");

  // Replaying challenge consumed during 404 must fail with 400
  const replayUnknownChallenge = await callJson(env, ORIGIN, "/api/auth/login/verify", {
    method: "POST",
    body: {
      challengeId: loginOpts1.json.challengeId,
      response: adaAuth.createAuthenticationResponse(loginOpts1.json.options, { origin: ORIGIN }),
    },
  });
  assert.equal(replayUnknownChallenge.status, 400);

  // Tampered signature must fail with 400
  const loginOptsBadSig = await callJson(env, ORIGIN, "/api/auth/login/options", { method: "POST" });
  const badSigVerify = await callJson(env, ORIGIN, "/api/auth/login/verify", {
    method: "POST",
    body: {
      challengeId: loginOptsBadSig.json.challengeId,
      response: adaAuth.createAuthenticationResponse(loginOptsBadSig.json.options, {
        origin: ORIGIN,
        tamperSignature: true,
        nextCounter: 1,
      }),
    },
  });
  assert.equal(badSigVerify.status, 400);

  // Valid login with counter = 1 (without challengeId to also exercise clientDataJSON challenge lookup)
  const loginOpts2 = await callJson(env, ORIGIN, "/api/auth/login/options", { method: "POST" });
  const loginOk = await callJson(env, ORIGIN, "/api/auth/login/verify", {
    method: "POST",
    body: {
      response: adaAuth.createAuthenticationResponse(loginOpts2.json.options, {
        origin: ORIGIN,
        nextCounter: 1,
      }),
    },
  });
  assert.equal(loginOk.status, 200);
  assert.equal(loginOk.json.verified, true);
  assert.equal(loginOk.json.user.handle, "ada_lovelace");
  const adaLoginCookie = extractSessionCookie(loginOk.response.headers.get("set-cookie"));

  const updatedCred = await db
    .prepare("SELECT counter, last_used_at FROM passkey_credentials WHERE id = ?")
    .bind(adaAuth.credentialId)
    .first();
  assert.equal(updatedCred.counter, 1);
  assert.ok(updatedCred.last_used_at, "last_used_at should be recorded");

  // Counter replay (counter = 1 again) must fail
  const loginOptsReplayCounter = await callJson(env, ORIGIN, "/api/auth/login/options", {
    method: "POST",
  });
  const counterReplay = await callJson(env, ORIGIN, "/api/auth/login/verify", {
    method: "POST",
    body: {
      challengeId: loginOptsReplayCounter.json.challengeId,
      response: adaAuth.createAuthenticationResponse(loginOptsReplayCounter.json.options, {
        origin: ORIGIN,
        nextCounter: 1,
      }),
    },
  });
  assert.equal(counterReplay.status, 400);

  // Counter increment (counter = 2) succeeds and persists
  const loginOptsInc = await callJson(env, ORIGIN, "/api/auth/login/options", { method: "POST" });
  const loginIncOk = await callJson(env, ORIGIN, "/api/auth/login/verify", {
    method: "POST",
    body: {
      challengeId: loginOptsInc.json.challengeId,
      response: adaAuth.createAuthenticationResponse(loginOptsInc.json.options, {
        origin: ORIGIN,
        nextCounter: 2,
      }),
    },
  });
  assert.equal(loginIncOk.status, 200);
  const incCred = await db
    .prepare("SELECT counter FROM passkey_credentials WHERE id = ?")
    .bind(adaAuth.credentialId)
    .first();
  assert.equal(incCred.counter, 2);

  // Authenticated user can register an additional passkey (excludeCredentials populated)
  const adaSecondOpts = await callJson(env, ORIGIN, "/api/auth/register/options", {
    method: "POST",
    cookie: adaLoginCookie,
    body: { handle: "ada_lovelace", displayName: "Ada Lovelace" },
  });
  assert.equal(adaSecondOpts.status, 200);
  assert.ok(
    adaSecondOpts.json.options.excludeCredentials.some((c) => c.id === adaAuth.credentialId),
  );
  const adaSecondAuth = createVirtualAuthenticator(0);
  const adaSecondVerify = await callJson(env, ORIGIN, "/api/auth/register/verify", {
    method: "POST",
    cookie: adaLoginCookie,
    body: {
      challengeId: adaSecondOpts.json.challengeId,
      response: adaSecondAuth.createRegistrationResponse(adaSecondOpts.json.options, {
        origin: ORIGIN,
      }),
    },
  });
  assert.equal(adaSecondVerify.status, 200);

  // Zero-counter synced passkey (0 -> 0) succeeds for Bob
  const bobLoginOpts = await callJson(env, ORIGIN, "/api/auth/login/options", { method: "POST" });
  const bobZeroLogin = await callJson(env, ORIGIN, "/api/auth/login/verify", {
    method: "POST",
    body: {
      challengeId: bobLoginOpts.json.challengeId,
      response: bobAuth.createAuthenticationResponse(bobLoginOpts.json.options, {
        origin: ORIGIN,
        uv: false,
        nextCounter: 0,
      }),
    },
  });
  assert.equal(bobZeroLogin.status, 200);

  // 6. /api/auth/me and /api/auth/logout
  const meOk = await callJson(env, ORIGIN, "/api/auth/me", { cookie: adaLoginCookie });
  assert.equal(meOk.status, 200);
  assert.equal(meOk.json.authenticated, true);
  assert.equal(meOk.json.user.handle, "ada_lovelace");

  const logoutOk = await callJson(env, ORIGIN, "/api/auth/logout", {
    method: "POST",
    cookie: adaLoginCookie,
  });
  assert.equal(logoutOk.status, 200);
  assert.match(logoutOk.response.headers.get("set-cookie"), /Max-Age=0/i);

  const meAfterLogout = await callJson(env, ORIGIN, "/api/auth/me", { cookie: adaLoginCookie });
  assert.equal(meAfterLogout.status, 200);
  assert.equal(meAfterLogout.json.authenticated, false);
  assert.equal(meAfterLogout.json.user, null);

  // 7. Multi-tenant /api/sites 401/403/404 isolation & PUT /api/sites/:slug/action
  assert.equal((await callJson(env, ORIGIN, "/api/sites")).status, 401);
  assert.equal(
    (await callJson(env, ORIGIN, "/api/sites", { method: "POST", body: { slug: "unauth" } })).status,
    401,
  );
  assert.equal((await callJson(env, ORIGIN, "/api/sites/ada-wiki")).status, 401);
  assert.equal(
    (await callJson(env, ORIGIN, "/api/sites/ada-wiki/action", { method: "PUT", body: {} })).status,
    401,
  );

  // Use original adaCookie (still valid in sessions) to create and edit ada-wiki
  const createSite = await callJson(env, ORIGIN, "/api/sites", {
    method: "POST",
    cookie: adaCookie,
    body: {
      slug: "ada-wiki",
      title: "Ada's <Notebook> & Wiki",
      world_template: "blog-wiki",
      published: false,
    },
  });
  assert.equal(createSite.status, 201);
  assert.equal(createSite.json.site.slug, "ada-wiki");
  assert.equal(createSite.json.site.worldTemplate, "blog-wiki");
  assert.equal(createSite.json.site.published, false);

  const listAdaSites = await callJson(env, ORIGIN, "/api/sites", { cookie: adaCookie });
  assert.equal(listAdaSites.status, 200);
  assert.equal(listAdaSites.json.sites.length, 1);

  // Structured create + update actions
  const actionCreate = await callJson(env, ORIGIN, "/api/sites/ada-wiki/action", {
    method: "PUT",
    cookie: adaCookie,
    body: {
      verb: "create",
      payload: {
        id: "post-hello",
        kind: "post",
        name: "Hello <script>alert(1)</script>",
        description: "First post on <b>Edge</b>.",
      },
    },
  });
  assert.equal(actionCreate.status, 200);
  assert.equal(actionCreate.json.state.things.length, 1);

  const actionUpdate = await callJson(env, ORIGIN, "/api/sites/ada-wiki/action", {
    method: "PUT",
    cookie: adaCookie,
    body: {
      verb: "update",
      direct: "post-hello",
      payload: {
        summary: "Updated via D1 action",
      },
    },
  });
  assert.equal(actionUpdate.status, 200);
  assert.equal(actionUpdate.json.state.things[0].properties.summary, "Updated via D1 action");

  const actionTravel = await callJson(env, ORIGIN, "/api/sites/ada-wiki/action", {
    method: "PUT",
    cookie: adaCookie,
    body: { verb: "travel", direct: "wiki-desk" },
  });
  assert.equal(actionTravel.status, 200);
  assert.equal(actionTravel.json.state.currentRoom, "wiki-desk");

  const adaReadOwn = await callJson(env, ORIGIN, "/api/sites/ada-wiki", { cookie: adaCookie });
  assert.equal(adaReadOwn.status, 200);
  assert.equal(adaReadOwn.json.site.state.currentRoom, "wiki-desk");

  // Multi-tenant isolation: Bob cannot read or mutate Ada's slug -> 403; nonexistent slug -> 404
  const bobReadAda = await callJson(env, ORIGIN, "/api/sites/ada-wiki", { cookie: bobCookie });
  assert.equal(bobReadAda.status, 403);
  const bobMutateAda = await callJson(env, ORIGIN, "/api/sites/ada-wiki/action", {
    method: "PUT",
    cookie: bobCookie,
    body: { verb: "delete", direct: "post-hello" },
  });
  assert.equal(bobMutateAda.status, 403);
  const adaMissing = await callJson(env, ORIGIN, "/api/sites/does-not-exist", { cookie: adaCookie });
  assert.equal(adaMissing.status, 404);

  // 8. Public /u/:handle/:slug unpublished 404 -> publish -> 200 JSON & XSS-escaped HTML
  const unpubJson = await callJson(env, ORIGIN, "/u/ada_lovelace/ada-wiki?format=json");
  assert.equal(unpubJson.status, 404);

  const publishSite = await callJson(env, ORIGIN, "/api/sites/ada-wiki/action", {
    method: "PUT",
    cookie: adaCookie,
    body: {
      published: true,
      state: actionUpdate.json.state,
    },
  });
  assert.equal(publishSite.status, 200);
  assert.equal(publishSite.json.site.published, true);

  const pubJson = await callJson(env, ORIGIN, "/u/ada_lovelace/ada-wiki?format=json");
  assert.equal(pubJson.status, 200);
  assert.equal(pubJson.json.handle, "ada_lovelace");
  assert.equal(pubJson.json.worldTemplate, "blog-wiki");
  assert.equal(pubJson.json.state.things.length, 1);

  const pubJsonAccept = await callJson(env, ORIGIN, "/u/ada_lovelace/ada-wiki", {
    headers: { accept: "application/json" },
  });
  assert.equal(pubJsonAccept.status, 200);
  assert.equal(pubJsonAccept.json.slug, "ada-wiki");

  const pubHtml = await callJson(env, ORIGIN, "/u/ada_lovelace/ada-wiki", {
    headers: { accept: "text/html,application/xhtml+xml" },
  });
  assert.equal(pubHtml.status, 200);
  assert.match(pubHtml.response.headers.get("content-type"), /text\/html/);
  assert.ok(!pubHtml.text.includes("<script>alert(1)</script>"), "Raw script tag must be escaped");
  assert.ok(pubHtml.text.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(pubHtml.text.includes("Ada&#39;s &lt;Notebook&gt; &amp; Wiki"));
  assert.ok(pubHtml.text.includes("../../?world=blog-wiki#world=blog-wiki"));

  // 9. Security & edge-case regression tests
  // 9a. Concurrent/pre-fetched TOCTOU registration race must reject second verifier with 409
  const attackerPreOpts = await callJson(env, ORIGIN, "/api/auth/register/options", {
    method: "POST",
    body: { handle: "race_victim", displayName: "Attacker Pre" },
  });
  assert.equal(attackerPreOpts.status, 200);
  const victimOpts = await callJson(env, ORIGIN, "/api/auth/register/options", {
    method: "POST",
    body: { handle: "race_victim", displayName: "Victim Real" },
  });
  assert.equal(victimOpts.status, 200);

  const victimAuth = createVirtualAuthenticator(0);
  const victimVerify = await callJson(env, ORIGIN, "/api/auth/register/verify", {
    method: "POST",
    body: {
      challengeId: victimOpts.json.challengeId,
      response: victimAuth.createRegistrationResponse(victimOpts.json.options, { origin: ORIGIN }),
    },
  });
  assert.equal(victimVerify.status, 200);

  const attackerRaceAuth = createVirtualAuthenticator(0);
  const attackerRaceVerify = await callJson(env, ORIGIN, "/api/auth/register/verify", {
    method: "POST",
    body: {
      challengeId: attackerPreOpts.json.challengeId,
      response: attackerRaceAuth.createRegistrationResponse(attackerPreOpts.json.options, {
        origin: ORIGIN,
      }),
    },
  });
  assert.equal(attackerRaceVerify.status, 409);
  assert.equal(attackerRaceVerify.response.headers.get("set-cookie"), null);
  const raceUser = await db.prepare("SELECT id FROM users WHERE handle = ?").bind("race_victim").first();
  const raceCreds = await db
    .prepare("SELECT id FROM passkey_credentials WHERE user_id = ?")
    .bind(raceUser.id)
    .all();
  assert.equal(raceCreds.results.length, 1);
  assert.equal(raceCreds.results[0].id, victimAuth.credentialId);

  // Duplicate credential ID during new-user registration must return 409 and leave zero orphan user rows
  const dupCredOpts = await callJson(env, ORIGIN, "/api/auth/register/options", {
    method: "POST",
    body: { handle: "orphan_check", displayName: "Orphan Check" },
  });
  assert.equal(dupCredOpts.status, 200);
  const dupCredVerify = await callJson(env, ORIGIN, "/api/auth/register/verify", {
    method: "POST",
    body: {
      challengeId: dupCredOpts.json.challengeId,
      response: victimAuth.createRegistrationResponse(dupCredOpts.json.options, { origin: ORIGIN }),
    },
  });
  assert.equal(dupCredVerify.status, 409);
  assert.equal(
    await db.prepare("SELECT id FROM users WHERE handle = ?").bind("orphan_check").first(),
    null,
    "Failed credential registration must not leave an uncredentialed users row",
  );

  // 9b. Authenticated add-passkey challenge requires matching active session (401 unauth, 403 wrong user)
  const adaAddOptsUnauth = await callJson(env, ORIGIN, "/api/auth/register/options", {
    method: "POST",
    cookie: adaCookie,
    body: { handle: "ada_lovelace", displayName: "Ada Lovelace" },
  });
  assert.equal(adaAddOptsUnauth.status, 200);
  const stolenAddAuth = createVirtualAuthenticator(0);
  const unauthAddVerify = await callJson(env, ORIGIN, "/api/auth/register/verify", {
    method: "POST",
    body: {
      challengeId: adaAddOptsUnauth.json.challengeId,
      response: stolenAddAuth.createRegistrationResponse(adaAddOptsUnauth.json.options, {
        origin: ORIGIN,
      }),
    },
  });
  assert.equal(unauthAddVerify.status, 401);
  assert.equal(
    await db.prepare("SELECT id FROM passkey_credentials WHERE id = ?").bind(stolenAddAuth.credentialId).first(),
    null,
  );

  const adaAddOptsWrongUser = await callJson(env, ORIGIN, "/api/auth/register/options", {
    method: "POST",
    cookie: adaCookie,
    body: { handle: "ada_lovelace", displayName: "Ada Lovelace" },
  });
  assert.equal(adaAddOptsWrongUser.status, 200);
  const bobStealAuth = createVirtualAuthenticator(0);
  const wrongUserAddVerify = await callJson(env, ORIGIN, "/api/auth/register/verify", {
    method: "POST",
    cookie: bobCookie,
    body: {
      challengeId: adaAddOptsWrongUser.json.challengeId,
      response: bobStealAuth.createRegistrationResponse(adaAddOptsWrongUser.json.options, {
        origin: ORIGIN,
      }),
    },
  });
  assert.equal(wrongUserAddVerify.status, 403);
  assert.equal(
    await db.prepare("SELECT id FROM passkey_credentials WHERE id = ?").bind(bobStealAuth.credentialId).first(),
    null,
  );

  // 9c. Malformed percent-encoding routes return 400 JSON without throwing URIError
  for (const malformedReq of [
    { pathname: "/api/sites/%E0%A4%A", method: "GET" },
    { pathname: "/api/sites/%ZZ/action", method: "PUT", body: { verb: "look" } },
    { pathname: "/u/%ZZ/ada-wiki", method: "GET" },
    { pathname: "/u/ada_lovelace/%ZZ", method: "GET" },
  ]) {
    const res = await callJson(env, ORIGIN, malformedReq.pathname, {
      method: malformedReq.method,
      cookie: adaCookie,
      body: malformedReq.body,
    });
    assert.equal(res.status, 400, `Expected 400 for malformed route ${malformedReq.pathname}`);
    assert.equal(res.json?.ok, false);
    assert.equal(res.json?.status, 400);
  }

  // 9d. Trailing-slash /u/:handle/:slug/ playHref resolves to "/"
  const pubHtmlSlash = await callJson(env, ORIGIN, "/u/ada_lovelace/ada-wiki/", {
    headers: { accept: "text/html,application/xhtml+xml" },
  });
  assert.equal(pubHtmlSlash.status, 200);
  const hrefMatch = pubHtmlSlash.text.match(/<a href="([^"]+)">Open World in Adventure Sandbox<\/a>/);
  assert.ok(hrefMatch, "Expected Open World link in public HTML");
  const resolvedSlashUrl = new URL(hrefMatch[1], `${ORIGIN}/u/ada_lovelace/ada-wiki/`);
  assert.equal(resolvedSlashUrl.pathname, "/");
  assert.equal(resolvedSlashUrl.search, "?world=blog-wiki");
  assert.equal(resolvedSlashUrl.hash, "#world=blog-wiki");

  // 9e. Prototype keys (__proto__, constructor, prototype) in action payloads do not pollute or copy
  const protoCreateResp = await worker.fetch(
    new Request(`${ORIGIN}/api/sites/ada-wiki/action`, {
      method: "PUT",
      headers: {
        cookie: adaCookie,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        verb: "create",
        payload: JSON.parse(
          '{"id":"proto-item","name":"Safe Item","safe":"ok","__proto__":{"polluted":true},"constructor":{"polluted":true},"prototype":{"polluted":true},"properties":{"nested":"yes","__proto__":{"polluted":true},"constructor":{"polluted":true},"prototype":{"polluted":true}}}',
        ),
      }),
    }),
    env,
  );
  assert.equal(protoCreateResp.status, 200);
  const protoCreateJson = await protoCreateResp.json();
  assert.equal(({}).polluted, undefined);
  const createdProtoItem = protoCreateJson.state.things.find((t) => t.id === "proto-item");
  assert.equal(createdProtoItem.properties.safe, "ok");
  assert.equal(createdProtoItem.properties.nested, "yes");
  assert.ok(!Object.getOwnPropertyNames(createdProtoItem.properties).includes("__proto__"));
  assert.ok(!Object.getOwnPropertyNames(createdProtoItem.properties).includes("constructor"));
  assert.ok(!Object.getOwnPropertyNames(createdProtoItem.properties).includes("prototype"));

  const protoUpdateResp = await worker.fetch(
    new Request(`${ORIGIN}/api/sites/ada-wiki/action`, {
      method: "PUT",
      headers: {
        cookie: adaCookie,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        verb: "update",
        direct: "proto-item",
        payload: JSON.parse(
          '{"extra":"updated","__proto__":{"polluted":true},"constructor":{"polluted":true},"prototype":{"polluted":true},"properties":{"__proto__":{"polluted":true},"constructor":{"polluted":true},"prototype":{"polluted":true}}}',
        ),
      }),
    }),
    env,
  );
  assert.equal(protoUpdateResp.status, 200);
  const protoUpdateJson = await protoUpdateResp.json();
  assert.equal(({}).polluted, undefined);
  const updatedProtoItem = protoUpdateJson.state.things.find((t) => t.id === "proto-item");
  assert.equal(updatedProtoItem.properties.extra, "updated");
  assert.ok(!Object.getOwnPropertyNames(updatedProtoItem.properties).includes("__proto__"));
  assert.ok(!Object.getOwnPropertyNames(updatedProtoItem.properties).includes("constructor"));
  assert.ok(!Object.getOwnPropertyNames(updatedProtoItem.properties).includes("prototype"));

  // 9f. Invalid non-boolean published ("false", 2) must not silently store published = 1
  const badPublishedCreate = await callJson(env, ORIGIN, "/api/sites", {
    method: "POST",
    cookie: adaCookie,
    body: {
      slug: "bad-published-str",
      title: "Should Fail",
      world_template: "blog-wiki",
      published: "false",
    },
  });
  assert.equal(badPublishedCreate.status, 400);
  assert.equal(
    await db
      .prepare("SELECT id FROM sites WHERE owner_user_id = ? AND slug = ?")
      .bind(regVerify.json.user.id, "bad-published-str")
      .first(),
    null,
  );
  const badPublishedNum = await callJson(env, ORIGIN, "/api/sites", {
    method: "POST",
    cookie: adaCookie,
    body: {
      slug: "bad-published-num",
      published: 2,
    },
  });
  assert.equal(badPublishedNum.status, 400);
  const badPublishedUpdate = await callJson(env, ORIGIN, "/api/sites/ada-wiki/action", {
    method: "PUT",
    cookie: adaCookie,
    body: { published: "false" },
  });
  assert.equal(badPublishedUpdate.status, 400);

  // 10. Static env.ASSETS fallback
  const staticResp = await worker.fetch(new Request(`${ORIGIN}/index.html`), env);
  assert.equal(staticResp.status, 200);
  assert.equal(await staticResp.text(), "STATIC:/index.html");
  assert.deepEqual(assetHits, ["/index.html"]);

  const noAssetsResp = await worker.fetch(new Request(`${ORIGIN}/index.html`), { DB: db });
  assert.equal(noAssetsResp.status, 404);

  // 11. Wave C: Custom #lang lsl sites via site_specs, 422 validation, and live execution
  const customBadCompile = await callJson(env, ORIGIN, "/api/sites", {
    method: "POST",
    cookie: adaCookie,
    body: {
      slug: "broken-diner",
      world_template: "custom",
      lsl_source: 'Title is "Unfinished',
    },
  });
  assert.equal(customBadCompile.status, 422);
  assert.equal(customBadCompile.json?.ok, false);
  assert.ok(Array.isArray(customBadCompile.json?.errors) && customBadCompile.json.errors.length > 0);

  const customDinerSource = [
    'Title is "Night Owl Edge Diner".',
    'Intro is "Late shift CRUD diner on Cloudflare Edge.". ',
    "A review is a kind of thing.",
    "A review has a required text called name and a required email called author-email and a slug called permalink and a url called website and a date called visited-on and a markdown called notes.",
    'The neon counter is a room at "/counter".',
    'The motif of the neon counter is "diner".',
    'The description of the neon counter is "Buzzing coffee urn and vinyl booths.". ',
    "The player starts in the neon counter.",
    'Before deleting a review when the player is not owner:',
    '  refuse 403 with "Only the author can delete this review.". ',
  ].join("\n");

  const customCreate = await callJson(env, ORIGIN, "/api/sites", {
    method: "POST",
    cookie: adaCookie,
    body: {
      slug: "night-owl",
      world_template: "custom",
      lsl_source: customDinerSource,
      published: true,
    },
  });
  assert.equal(customCreate.status, 201);
  assert.equal(customCreate.json.site.worldTemplate, "custom");
  assert.equal(customCreate.json.site.title, "Night Owl Edge Diner");
  const specRow = await db
    .prepare("SELECT lsl_source FROM site_specs WHERE site_id = ?")
    .bind(customCreate.json.site.id)
    .first();
  assert.ok(specRow && specRow.lsl_source.includes("Night Owl Edge Diner"));

  const customBadField = await callJson(env, ORIGIN, "/api/sites/night-owl/action", {
    method: "PUT",
    cookie: adaCookie,
    body: {
      verb: "create",
      direct: "review",
      payload: {
        name: "Blue Plate Special",
        "author-email": "not-an-email",
      },
    },
  });
  assert.equal(customBadField.status, 422);
  assert.match(customBadField.json?.error || "", /email/i);

  const customGoodField = await callJson(env, ORIGIN, "/api/sites/night-owl/action", {
    method: "PUT",
    cookie: adaCookie,
    body: {
      verb: "create",
      direct: "review",
      payload: {
        id: "review-midnight",
        name: "Blue Plate Special",
        "author-email": "ada@example.org",
        permalink: "blue-plate-special",
        website: "https://example.org/diner",
        "visited-on": "2026-12-05",
        notes: "## Late shift\nStrong coffee.",
      },
    },
  });
  assert.equal(customGoodField.status, 200);
  const createdReview = customGoodField.json.state.things.find((t) => t.id === "review-midnight");
  assert.ok(createdReview);
  assert.equal(createdReview.properties.permalink, "blue-plate-special");
  assert.ok(createdReview.ownerId, "Authenticated Passkey session should stamp ownerId");

  const customPubJson = await callJson(env, ORIGIN, "/u/ada_lovelace/night-owl?format=json");
  assert.equal(customPubJson.status, 200);
  assert.equal(customPubJson.json.worldTemplate, "custom");
  assert.ok(Array.isArray(customPubJson.json.sitemap?.rooms) && customPubJson.json.sitemap.rooms.length === 1);
  assert.equal(customPubJson.json.sitemap.rooms[0].route, "/counter");

  const customPubHtml = await callJson(env, ORIGIN, "/u/ada_lovelace/night-owl", {
    headers: { accept: "text/html" },
  });
  assert.equal(customPubHtml.status, 200);
  assert.ok(customPubHtml.text.includes("Night Owl Edge Diner"));
  assert.ok(customPubHtml.text.includes("/counter"));
  assert.ok(customPubHtml.text.includes("Blue Plate Special"));

  // 12. Wave D: MCP JSON-RPC 2.0 (main + per-site), scoped tokens, & accessible public audio bar
  assert.ok(customPubHtml.text.includes('id="pub-read-btn"'));
  assert.ok(customPubHtml.text.includes('id="pub-describe-btn"'));
  assert.ok(customPubHtml.text.includes('id="pub-voice-btn"'));
  assert.ok(customPubHtml.text.includes('aria-live="polite"'));
  assert.ok(customPubHtml.text.includes('rel="mcp"'));

  // Main /api/mcp discovery + initialize + public read tools
  const mcpDisc = await callJson(env, ORIGIN, "/api/mcp");
  assert.equal(mcpDisc.status, 200);
  assert.equal(mcpDisc.json.protocol, "mcp");
  assert.ok(mcpDisc.json.tools.includes("compile_lsl_spec"));

  const mcpInit = await callJson(env, ORIGIN, "/api/mcp", {
    method: "POST",
    body: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
  });
  assert.equal(mcpInit.status, 200);
  assert.equal(mcpInit.json.result.protocolVersion, "2024-11-05");

  const mcpWorlds = await callJson(env, ORIGIN, "/api/mcp", {
    method: "POST",
    body: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_worlds", arguments: {} } },
  });
  assert.equal(mcpWorlds.json.result.structuredContent.worlds.length, 11);

  const mcpAnonWrite = await callJson(env, ORIGIN, "/api/mcp", {
    method: "POST",
    body: {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "save_site_spec", arguments: { slug: "unauth-site" } },
    },
  });
  assert.equal(mcpAnonWrite.json.error?.code, -32001);

  // Token lifecycle: unauth 401 -> create -> list -> revoke
  assert.equal((await callJson(env, ORIGIN, "/api/mcp/tokens")).status, 401);
  const createNightOwlToken = await callJson(env, ORIGIN, "/api/mcp/tokens", {
    method: "POST",
    cookie: adaCookie,
    body: { label: "Agent Night Owl", scope: "read-write", site_slug: "night-owl" },
  });
  assert.equal(createNightOwlToken.status, 201);
  assert.ok(createNightOwlToken.json.token.startsWith("lsl_mcp_"));
  const adaToken = createNightOwlToken.json.token;
  const adaTokenId = createNightOwlToken.json.tokenMeta.id;

  const listTokens = await callJson(env, ORIGIN, "/api/mcp/tokens", { cookie: adaCookie });
  assert.equal(listTokens.status, 200);
  assert.ok(listTokens.json.tokens.some((t) => t.id === adaTokenId && t.siteSlug === "night-owl"));

  // Scoped Bearer token allowed on /u/ada_lovelace/night-owl/mcp, rejected on /u/ada_lovelace/ada-wiki/mcp
  const siteMcpDisc = await callJson(env, ORIGIN, "/u/ada_lovelace/night-owl/mcp");
  assert.equal(siteMcpDisc.status, 200);
  assert.equal(siteMcpDisc.json.scope, "site");

  const siteReadRecords = await callJson(env, ORIGIN, "/u/ada_lovelace/night-owl/mcp", {
    method: "POST",
    body: { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "list_records", arguments: {} } },
  });
  assert.equal(siteReadRecords.json.result.structuredContent.count, 1);

  const siteBadEmailCreate = await callJson(env, ORIGIN, "/u/ada_lovelace/night-owl/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${adaToken}` },
    body: {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "create_record",
        arguments: { kind: "review", payload: { name: "Bad Email", "author-email": "bad" } },
      },
    },
  });
  assert.equal(siteBadEmailCreate.json.result.isError, true);
  assert.equal(siteBadEmailCreate.json.result.structuredContent.status, 422);

  const siteGoodCreate = await callJson(env, ORIGIN, "/u/ada_lovelace/night-owl/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${adaToken}` },
    body: {
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: {
        name: "create_record",
        arguments: {
          kind: "review",
          payload: { id: "review-mcp-1", name: "MCP Late Pie", "author-email": "mcp@example.org" },
        },
      },
    },
  });
  assert.equal(siteGoodCreate.json.result.isError, undefined);
  assert.equal(siteGoodCreate.json.result.structuredContent.status, 201);

  const wrongScopeWiki = await callJson(env, ORIGIN, "/u/ada_lovelace/ada-wiki/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${adaToken}` },
    body: {
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: { name: "delete_record", arguments: { id: "post-hello" } },
    },
  });
  assert.equal(wrongScopeWiki.json.error?.code, -32003);

  // Revoke token -> subsequent Bearer call rejected
  const revokeRes = await callJson(env, ORIGIN, `/api/mcp/tokens/${adaTokenId}`, {
    method: "DELETE",
    cookie: adaCookie,
  });
  assert.equal(revokeRes.status, 200);
  const revokedUse = await callJson(env, ORIGIN, "/u/ada_lovelace/night-owl/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${adaToken}` },
    body: {
      jsonrpc: "2.0",
      id: 14,
      method: "tools/call",
      params: { name: "delete_record", arguments: { id: "review-mcp-1" } },
    },
  });
  assert.equal(revokedUse.json.error?.code, -32001);

  // 13. Wave 5: Normalized D1 tables, lazy legacy migration, optimistic version 409,
  // interactive published routes, /p/:record-slug articles, CSP, MCP revisions/backlinks, XSS/proto hardening
  {
    const recRowCount = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM site_records",
    ).first();
    assert.ok(Number(recRowCount?.cnt || 0) >= 1, "Normalized site_records should be populated");

    const wikiLsl = [
      "#lang lsl",
      'Title is "Ada Knowledge Base".',
      "A WikiPage is a kind of content.",
      "A WikiPage has a text called title and a unique slug called slug and a markdown called body and a boolean called published.",
      'Archive is a room at "/wiki".',
      'Badge is a thing in Archive.',
      'Rulebook Reference is a WikiPage in Archive with title "Rulebook Lifecycle Reference" and slug "rulebook-lifecycle" and body "Initial overview." and published true.',
      'Routing Guide is a WikiPage in Archive with title "Filesystem Routing Guide" and slug "routing-guide" and body "Routes map rooms to endpoints." and published true.',
      "The player starts in Archive.",
      "The player starts not authenticated.",
      'Before updating a WikiPage when the player is not authenticated: refuse 401 with "Badge required.".',
      'Instead of using Badge: set authenticated to true and say "Unlocked.".',
      'Carry out updating a WikiPage: record revision and say "Saved revision.".',
    ].join("\n");

    const createManual = await callJson(env, ORIGIN, "/api/sites", {
      method: "POST",
      cookie: adaCookie,
      body: {
        slug: "ada-manual",
        world_template: "custom",
        lsl_source: wikiLsl,
        published: true,
      },
    });
    assert.equal(createManual.status, 201);
    assert.equal(typeof createManual.json.site.version, "number");

    const staleVersion = createManual.json.site.version - 1;
    const conflictRes = await callJson(env, ORIGIN, "/api/sites/ada-manual/action", {
      method: "PUT",
      cookie: adaCookie,
      body: { verb: "look", expectedVersion: staleVersion },
    });
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.json.code, "VERSION_CONFLICT");
    assert.equal(conflictRes.json.version, createManual.json.site.version);
    assert.ok(conflictRes.json.site && conflictRes.json.site.state);

    const manifestRes = await callJson(env, ORIGIN, "/u/ada_lovelace/ada-manual/manifest.webmanifest");
    assert.equal(manifestRes.status, 200);
    assert.ok((manifestRes.response.headers.get("content-type") || "").includes("application/manifest+json"));
    assert.equal(manifestRes.json.display, "standalone");
    const manifestStart = new URL(manifestRes.json.start_url, ORIGIN);
    assert.equal(manifestStart.searchParams.get("site"), "@ada_lovelace/ada-manual");
    assert.equal(manifestStart.searchParams.get("mode"), "browse");
    assert.ok(Array.isArray(manifestRes.json.icons) && manifestRes.json.icons.length >= 2);

    const missingManifest = await callJson(env, ORIGIN, "/u/ada_lovelace/nonexistent-site/manifest.webmanifest");
    assert.equal(missingManifest.status, 404);

    await callJson(env, ORIGIN, "/api/sites/ada-manual/action", {
      method: "PUT",
      cookie: adaCookie,
      body: { verb: "use", direct: "badge" },
    });
    const updWiki = await callJson(env, ORIGIN, "/api/sites/ada-manual/action", {
      method: "PUT",
      cookie: adaCookie,
      body: {
        verb: "update",
        direct: "rulebook-reference",
        payload: { body: "## Updated Wiki\n\nSee [[routing-guide|Filesystem Routing Guide]]." },
      },
    });
    assert.equal(updWiki.status, 200);
    assert.ok(updWiki.json.site.version > createManual.json.site.version);

    const revCountRow = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM site_revisions WHERE site_id = ? AND record_id = ?",
    )
      .bind(createManual.json.site.id, "rulebook-reference")
      .first();
    assert.ok(Number(revCountRow?.cnt || 0) >= 1, "Normalized site_revisions should record update snapshots");

    const pubWikiHtml = await callJson(env, ORIGIN, "/u/ada_lovelace/ada-manual", {
      headers: { accept: "text/html" },
    });
    assert.equal(pubWikiHtml.status, 200);
    const pubCsp = pubWikiHtml.response.headers.get("content-security-policy") || "";
    assert.ok(pubCsp.includes("default-src 'self'"));
    assert.ok(pubCsp.includes("worker-src 'self'"));
    assert.ok(pubCsp.includes("manifest-src 'self'"));
    assert.ok(pubWikiHtml.text.includes('href="/u/ada_lovelace/ada-manual/manifest.webmanifest"'));
    assert.ok(pubWikiHtml.text.includes('name="theme-color"'));
    assert.ok(pubWikiHtml.text.includes("viewport-fit=cover"));
    const advLinkMatch = pubWikiHtml.text.match(/<a href="([^"]+)">Play in Game<\/a>/);
    const readLinkMatch = pubWikiHtml.text.match(/<a href="([^"]+)">Open Interactive Reader App<\/a>/);
    assert.ok(advLinkMatch && readLinkMatch, "Expected Play in Game and Open Interactive Reader links");
    const advUrl = new URL(advLinkMatch[1].replace(/&amp;/g, "&"), ORIGIN);
    const readUrl = new URL(readLinkMatch[1].replace(/&amp;/g, "&"), ORIGIN);
    assert.equal(advUrl.searchParams.get("site"), "@ada_lovelace/ada-manual");
    assert.equal(advUrl.searchParams.get("mode"), "adventure");
    assert.equal(readUrl.searchParams.get("site"), "@ada_lovelace/ada-manual");
    assert.equal(readUrl.searchParams.get("mode"), "browse");
    assert.ok(pubWikiHtml.text.includes("/u/ada_lovelace/ada-manual/p/rulebook-lifecycle"));

    // Feature #18: instant search, room tabs, prose-only cards, clean header, collapsed drawers, external pub-wiki.js
    assert.match(pubWikiHtml.text, /<input[^>]+type="search"[^>]+id="pub-search-input"/i);
    assert.match(pubWikiHtml.text, /<script[^>]+src="\/pub-wiki\.js"[^>]+defer/i);
    assert.match(pubWikiHtml.text, /<(button|a)[^>]+data-filter="all"[^>]*>[\s\S]*?All/i);
    assert.equal(/<details\b[^>]*\bopen\b/i.test(pubWikiHtml.text), false);
    const manualHeaderMatch = pubWikiHtml.text.match(/<header\b[^>]*>([\s\S]*?)<\/header>/i);
    assert.ok(manualHeaderMatch);
    assert.equal(manualHeaderMatch[1].includes("View JSON Snapshot"), false);
    assert.equal(manualHeaderMatch[1].includes("MCP Endpoint"), false);
    assert.equal(manualHeaderMatch[1].includes("Open World in Adventure Sandbox"), false);
    const manualGridStart = pubWikiHtml.text.indexOf('id="pub-records-grid"');
    assert.ok(manualGridStart !== -1);
    const manualGridSlice = pubWikiHtml.text.slice(manualGridStart, pubWikiHtml.text.indexOf("</section>", manualGridStart));
    assert.equal(manualGridSlice.includes("<strong>slug:</strong>"), false);
    assert.equal(manualGridSlice.includes("<strong>published:</strong>"), false);
    assert.equal(manualGridSlice.includes("## Updated Wiki"), false);

    // Feature #18: bundled template manifest defaultMode (leftys-bar -> adventure, blog-wiki -> browse)
    const createBar = await callJson(env, ORIGIN, "/api/sites", {
      method: "POST",
      cookie: adaCookie,
      body: { slug: "ada-bar-bundled", world_template: "leftys-bar", published: true },
    });
    assert.equal(createBar.status, 201);
    const barManifestRes = await callJson(env, ORIGIN, "/u/ada_lovelace/ada-bar-bundled/manifest.webmanifest");
    assert.equal(barManifestRes.status, 200);
    assert.equal(new URL(barManifestRes.json.start_url, ORIGIN).searchParams.get("mode"), "adventure");

    const rulebookArticleHtml = await callJson(env, ORIGIN, "/u/ada_lovelace/ada-manual/p/rulebook-lifecycle", {
      headers: { accept: "text/html" },
    });
    assert.equal(rulebookArticleHtml.status, 200);
    assert.match(rulebookArticleHtml.text, /(?:max-width|max-inline-size)\s*:\s*65ch/i);
    assert.ok(rulebookArticleHtml.text.includes("On This Page (1)"));
    assert.ok(rulebookArticleHtml.text.includes('href="#updated-wiki"'));

    const articleHtml = await callJson(env, ORIGIN, "/u/ada_lovelace/ada-manual/p/routing-guide", {
      headers: { accept: "text/html" },
    });
    assert.equal(articleHtml.status, 200);
    assert.ok((articleHtml.response.headers.get("content-security-policy") || "").includes("script-src 'self'"));
    assert.ok(articleHtml.text.includes("Filesystem Routing Guide"));
    assert.ok(articleHtml.text.includes("Rulebook Lifecycle Reference"));

    const publicJsonApi = await callJson(env, ORIGIN, "/api/sites/public/ada_lovelace/ada-manual");
    assert.equal(publicJsonApi.status, 200);
    assert.equal(publicJsonApi.json.site.slug, "ada-manual");

    const mcpRevs = await callJson(env, ORIGIN, "/u/ada_lovelace/ada-manual/mcp", {
      method: "POST",
      body: {
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "get_record_revisions", arguments: { id: "rulebook-reference" } },
      },
    });
    assert.ok(mcpRevs.json.result.structuredContent.revisions.length >= 1);

    const mcpBacklinks = await callJson(env, ORIGIN, "/u/ada_lovelace/ada-manual/mcp", {
      method: "POST",
      body: {
        jsonrpc: "2.0",
        id: 22,
        method: "tools/call",
        params: { name: "list_backlinks", arguments: { id: "routing-guide" } },
      },
    });
    assert.ok(
      mcpBacklinks.json.result.structuredContent.backlinks.some((b) => b.id === "rulebook-reference"),
    );

    // Legacy row lazy migration when site_records was never populated
    const legacyStateJson = JSON.stringify(updWiki.json.site.state);
    const adaUser = await env.DB.prepare("SELECT id FROM users WHERE handle = ?").bind("ada_lovelace").first();
    await env.DB.prepare(
      "INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published, version) VALUES (?, ?, ?, ?, ?, ?, 1, 1)",
    )
      .bind("legacy-site-2", adaUser.id, "legacy-wiki", "<script>alert(1)</script> Legacy", "blog-wiki", legacyStateJson)
      .run();
    const legacyRendered = await callJson(env, ORIGIN, "/u/ada_lovelace/legacy-wiki", {
      headers: { accept: "text/html" },
    });
    assert.equal(legacyRendered.status, 200);
    assert.equal(legacyRendered.text.includes("<script>alert(1)</script>"), false);
    const migratedRec = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM site_records WHERE site_id = ?",
    )
      .bind("legacy-site-2")
      .first();
    assert.ok(Number(migratedRec?.cnt || 0) >= 1, "Legacy site row must lazily populate site_records");

    // 6. Track C1-C2: Step-up WebAuthn, BYOK Vault, AI Proxy, R2 SITE_ASSETS, and pre-M5 lazy migration
    {
      const createTestR2 = () => {
        const objects = new Map();
        return {
          _objects: objects,
          async put(key, value, opts = {}) {
            const bytes =
              value instanceof Uint8Array
                ? new Uint8Array(value)
                : new Uint8Array(await new Response(value).arrayBuffer());
            objects.set(key, {
              key,
              bytes,
              httpMetadata: opts.httpMetadata || {},
              customMetadata: opts.customMetadata || {},
            });
            return { key, size: bytes.byteLength };
          },
          async get(key) {
            const entry = objects.get(key);
            if (!entry) return null;
            return {
              key: entry.key,
              size: entry.bytes.byteLength,
              httpMetadata: entry.httpMetadata,
              body: new ReadableStream({
                start(controller) {
                  controller.enqueue(entry.bytes);
                  controller.close();
                },
              }),
            };
          },
          async delete(key) {
            objects.delete(key);
          },
        };
      };

      const r2 = createTestR2();
      const MASTER_KEY = "lsl-edge-master-key-00000000000000000000001";
      const GEMINI_KEY = "lsl-test-gemini-secret-0000000000009x2a";
      const OPENROUTER_KEY = "lsl-test-openrouter-secret-000000008888";

      const envWithVault = { ...env, SITE_ASSETS: r2, BYOK_MASTER_KEY: MASTER_KEY };
      const envNoMaster = { ...env, SITE_ASSETS: r2 };
      const envShortMaster = { ...env, SITE_ASSETS: r2, BYOK_MASTER_KEY: "dG9vLXNob3J0" };

      // 6a. Step-up options requires session (401) and valid scope (400)
      const unauthStepUp = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/options", {
        method: "POST",
        body: { scope: "vault_write" },
        headers: { origin: ORIGIN },
      });
      assert.equal(unauthStepUp.status, 401);

      const badScopeStepUp = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/options", {
        method: "POST",
        cookie: adaCookie,
        body: { scope: "admin" },
        headers: { origin: ORIGIN },
      });
      assert.equal(badScopeStepUp.status, 400);

      // 6b. Step-up uv: false rejected with 400 and writes zero grants
      const stepUpOptsUvFalse = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/options", {
        method: "POST",
        cookie: adaCookie,
        body: { scope: "vault_write" },
        headers: { origin: ORIGIN },
      });
      assert.equal(stepUpOptsUvFalse.status, 200);
      assert.equal(stepUpOptsUvFalse.json.options.userVerification, "required");
      const uvFalseResp = adaAuth.createAuthenticationResponse(stepUpOptsUvFalse.json.options, {
        origin: ORIGIN,
        rpId: RP_ID,
        uv: false,
      });
      const uvFalseVerify = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/verify", {
        method: "POST",
        cookie: adaCookie,
        body: {
          challengeId: stepUpOptsUvFalse.json.challengeId,
          scope: "vault_write",
          response: uvFalseResp,
        },
        headers: { origin: ORIGIN },
      });
      assert.equal(uvFalseVerify.status, 400);

      // 6c. Cross-origin step-up rejected (400/403)
      const stepUpOptsXo = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/options", {
        method: "POST",
        cookie: adaCookie,
        body: { scope: "vault_write" },
        headers: { origin: ORIGIN },
      });
      assert.equal(stepUpOptsXo.status, 200);
      const xoResp = adaAuth.createAuthenticationResponse(stepUpOptsXo.json.options, {
        origin: "https://evil.example",
        rpId: RP_ID,
        uv: true,
      });
      const xoVerify = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/verify", {
        method: "POST",
        cookie: adaCookie,
        body: {
          challengeId: stepUpOptsXo.json.challengeId,
          scope: "vault_write",
          response: xoResp,
        },
        headers: { origin: "https://evil.example" },
      });
      assert.ok(xoVerify.status === 400 || xoVerify.status === 403);

      // 6d. Valid step-up increments counter, hashes grant, sets lsl_stepup cookie + X-LSL-StepUp header
      const beforeCred = await db
        .prepare("SELECT counter FROM passkey_credentials WHERE id = ?")
        .bind(adaAuth.credentialId)
        .first();
      const stepUpOpts = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/options", {
        method: "POST",
        cookie: adaCookie,
        body: { scope: "vault_write" },
        headers: { origin: ORIGIN },
      });
      assert.equal(stepUpOpts.status, 200);

      // Cross-user probe with Ada's challengeId + Bob's credential must NOT consume Ada's challenge
      const bobStealStepUpAssertion = bobAuth.createAuthenticationResponse(stepUpOpts.json.options, {
        origin: ORIGIN,
        rpId: RP_ID,
        uv: true,
      });
      const bobStealStepUpRes = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/verify", {
        method: "POST",
        cookie: bobCookie,
        body: {
          challengeId: stepUpOpts.json.challengeId,
          scope: "vault_write",
          response: bobStealStepUpAssertion,
        },
        headers: { origin: ORIGIN },
      });
      assert.equal(bobStealStepUpRes.status, 403);

      // Cross-user probe with unknown credential ID + Ada's challengeId must also NOT consume Ada's challenge
      const bobUnknownCredProbe = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/verify", {
        method: "POST",
        cookie: bobCookie,
        body: {
          challengeId: stepUpOpts.json.challengeId,
          scope: "vault_write",
          response: { ...bobStealStepUpAssertion, id: "unknown-cred-probe-id" },
        },
        headers: { origin: ORIGIN },
      });
      assert.ok(bobUnknownCredProbe.status === 403 || bobUnknownCredProbe.status === 404);

      const stepUpAssertion = adaAuth.createAuthenticationResponse(stepUpOpts.json.options, {
        origin: ORIGIN,
        rpId: RP_ID,
        uv: true,
      });
      const stepUpVerify = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/verify", {
        method: "POST",
        cookie: adaCookie,
        body: {
          challengeId: stepUpOpts.json.challengeId,
          scope: "vault_write",
          response: stepUpAssertion,
        },
        headers: { origin: ORIGIN },
      });
      assert.equal(stepUpVerify.status, 200);
      assert.equal(stepUpVerify.json.verified, true);
      assert.equal(stepUpVerify.json.scope, "vault_write");
      const grantToken = stepUpVerify.json.grantToken || stepUpVerify.response.headers.get("x-lsl-stepup");
      assert.ok(grantToken, "Expected grantToken on step-up verify");
      const setStepCookie = stepUpVerify.response.headers.get("set-cookie") || "";
      assert.match(setStepCookie, /lsl_stepup=[^;]+/);
      assert.match(setStepCookie, /\bMax-Age=120\b/i);
      const afterCred = await db
        .prepare("SELECT counter FROM passkey_credentials WHERE id = ?")
        .bind(adaAuth.credentialId)
        .first();
      assert.ok(Number(afterCred.counter) > Number(beforeCred.counter));

      // Replay of same step-up challenge must fail with 400
      const replayStepUp = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/verify", {
        method: "POST",
        cookie: adaCookie,
        body: {
          challengeId: stepUpOpts.json.challengeId,
          scope: "vault_write",
          response: stepUpAssertion,
        },
        headers: { origin: ORIGIN },
      });
      assert.equal(replayStepUp.status, 400);

      // 6e. Passive lsl_session without grant -> 403 STEP_UP_REQUIRED on vault write & deploy
      const passiveVault = await callJson(envWithVault, ORIGIN, "/api/vault/keys/gemini", {
        method: "PUT",
        cookie: adaCookie,
        body: { apiKey: GEMINI_KEY },
      });
      assert.equal(passiveVault.status, 403);
      assert.equal(passiveVault.json.code, "STEP_UP_REQUIRED");

      const passiveDeploy = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/neocities", {
        method: "POST",
        cookie: adaCookie,
        body: { sitename: "adamanual" },
      });
      assert.equal(passiveDeploy.status, 403);
      assert.equal(passiveDeploy.json.code, "STEP_UP_REQUIRED");

      // Wrong-scope grant (vault_write used on deploy) -> 403 STEP_UP_REQUIRED
      const wrongScopeDeploy = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/neocities", {
        method: "POST",
        cookie: adaCookie,
        headers: { "x-lsl-stepup": grantToken },
        body: { sitename: "adamanual" },
      });
      assert.equal(wrongScopeDeploy.status, 403);
      assert.equal(wrongScopeDeploy.json.code, "STEP_UP_REQUIRED");

      // 6f. Fail-closed 503 when BYOK_MASTER_KEY is unset or < 32 bytes
      const listNoMaster = await callJson(envNoMaster, ORIGIN, "/api/vault/keys", { cookie: adaCookie });
      assert.equal(listNoMaster.status, 200);
      assert.equal(listNoMaster.json.masterConfigured, false);

      const putNoMaster = await callJson(envNoMaster, ORIGIN, "/api/vault/keys/gemini", {
        method: "PUT",
        cookie: adaCookie,
        headers: { "x-lsl-stepup": grantToken },
        body: { apiKey: GEMINI_KEY },
      });
      assert.equal(putNoMaster.status, 503);

      const putShortMaster = await callJson(envShortMaster, ORIGIN, "/api/vault/keys/gemini", {
        method: "PUT",
        cookie: adaCookie,
        headers: { "x-lsl-stepup": grantToken },
        body: { apiKey: GEMINI_KEY },
      });
      assert.equal(putShortMaster.status, 503);

      // 6g. Store Gemini & OpenRouter keys in BYOK vault, verify write-only masking & rotation
      const putGem = await callJson(envWithVault, ORIGIN, "/api/vault/keys/gemini", {
        method: "PUT",
        cookie: adaCookie,
        headers: { "x-lsl-stepup": grantToken },
        body: { apiKey: GEMINI_KEY },
      });
      assert.equal(putGem.status, 200);
      assert.equal(putGem.text.includes(GEMINI_KEY), false);

      const putOr = await callJson(envWithVault, ORIGIN, "/api/vault/keys/openrouter", {
        method: "PUT",
        cookie: adaCookie,
        headers: { "x-lsl-stepup": grantToken },
        body: { apiKey: OPENROUTER_KEY },
      });
      assert.equal(putOr.status, 200);

      const listKeys = await callJson(envWithVault, ORIGIN, "/api/vault/keys", { cookie: adaCookie });
      assert.equal(listKeys.status, 200);
      assert.equal(listKeys.json.masterConfigured, true);
      assert.equal(listKeys.json.keys.length, 2);
      assert.equal(listKeys.text.includes(GEMINI_KEY), false);
      assert.equal(listKeys.text.includes(OPENROUTER_KEY), false);

      // 6h. AI Proxy (Gemini image & draft, OpenRouter draft, SSRF/model/SVG/size/scrubbing, R2 serving)
      const VALID_PNG = Uint8Array.from([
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

      const ssrfImg = await callJson(envWithVault, ORIGIN, "/api/ai/generate-image", {
        method: "POST",
        cookie: adaCookie,
        body: { siteSlug: "ada-manual", model: "gemini-3.1-flash-image", prompt: "Desk", baseUrl: "https://169.254.169.254/" },
      });
      assert.equal(ssrfImg.status, 400);

      const lyriaImg = await callJson(envWithVault, ORIGIN, "/api/ai/generate-image", {
        method: "POST",
        cookie: adaCookie,
        body: { siteSlug: "ada-manual", model: "lyria-3.5", prompt: "Music" },
      });
      assert.equal(lyriaImg.status, 400);

      const audioRoute = await callJson(envWithVault, ORIGIN, "/api/ai/generate-audio", {
        method: "POST",
        cookie: adaCookie,
        body: { siteSlug: "ada-manual", model: "lyria-3.5", prompt: "Music" },
      });
      assert.equal(audioRoute.status, 404);

      // Cross-origin rejected on AI & deploy routes
      const xoDraft = await callJson(envWithVault, ORIGIN, "/api/ai/generate-draft", {
        method: "POST",
        cookie: adaCookie,
        headers: { origin: "https://evil.example" },
        body: { provider: "gemini", model: "gemini-4-hydrogen", prompt: "Hi" },
      });
      assert.equal(xoDraft.status, 403);

      const xoDeployRoute = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/neocities", {
        method: "POST",
        cookie: adaCookie,
        headers: { origin: "https://evil.example" },
        body: { sitename: "adamanual" },
      });
      assert.equal(xoDeployRoute.status, 403);

      const origFetch = globalThis.fetch;
      let fetchMode = "png";
      let polyglotPayload = null;
      globalThis.fetch = async (input) => {
        const reqUrl = new URL(typeof input === "string" ? input : input.url);
        if (fetchMode === "png" && reqUrl.hostname === "generativelanguage.googleapis.com") {
          return new Response(
            JSON.stringify({
              id: "int-1",
              status: "completed",
              outputs: [{ type: "image", mime_type: "image/png", data: Buffer.from(VALID_PNG).toString("base64") }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (fetchMode === "svg") {
          return new Response(
            JSON.stringify({
              id: "int-2",
              status: "completed",
              outputs: [
                {
                  type: "image",
                  mime_type: "image/png",
                  data: Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64"),
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (fetchMode === "polyglot" && polyglotPayload) {
          return new Response(
            JSON.stringify({
              id: "int-poly",
              status: "completed",
              outputs: [
                {
                  type: "image",
                  mime_type: "image/png",
                  data: Buffer.from(polyglotPayload).toString("base64"),
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (fetchMode === "draft-or" && reqUrl.hostname === "openrouter.ai") {
          return new Response(
            JSON.stringify({
              id: "cmpl-1",
              model: "anthropic/claude-3.5-sonnet",
              choices: [{ index: 0, message: { role: "assistant", content: "## OpenRouter Draft" } }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (fetchMode === "draft-or-json-prefix" && reqUrl.hostname === "openrouter.ai") {
          return new Response(
            JSON.stringify({
              error: "x".repeat(460) + OPENROUTER_KEY.slice(0, 15),
            }),
            { status: 500, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      };

      try {
        const imgOk = await callJson(envWithVault, ORIGIN, "/api/ai/generate-image", {
          method: "POST",
          cookie: adaCookie,
          body: { siteSlug: "ada-manual", roomId: "editorial-desk", model: "gemini-3.1-flash-image", prompt: "Desk" },
        });
        assert.equal(imgOk.status, 200);
        assert.equal(imgOk.json.asset.mimeType, "image/png");
        assert.equal(r2._objects.size, 1);

        const assetRes = await worker.fetch(new Request(`${ORIGIN}${imgOk.json.asset.url}`), envWithVault);
        assert.equal(assetRes.status, 200);
        assert.equal(assetRes.headers.get("content-type"), "image/png");
        assert.equal(assetRes.headers.get("x-content-type-options"), "nosniff");
        assert.match(assetRes.headers.get("cache-control") || "", /immutable/i);

        const crossAsset = await worker.fetch(
          new Request(`${ORIGIN}/u/ada_lovelace/ada-bar-bundled/assets/${imgOk.json.asset.id}`),
          envWithVault,
        );
        assert.equal(crossAsset.status, 404);

        fetchMode = "svg";
        const svgRejected = await callJson(envWithVault, ORIGIN, "/api/ai/generate-image", {
          method: "POST",
          cookie: adaCookie,
          body: { siteSlug: "ada-manual", model: "gemini-3.1-flash-image", prompt: "SVG" },
        });
        assert.equal(svgRejected.status, 422);

        fetchMode = "polyglot";
        const pngTextPayload = Buffer.from("Comment\0<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>");
        const pngTextChunk = new Uint8Array(12 + pngTextPayload.length);
        new DataView(pngTextChunk.buffer).setUint32(0, pngTextPayload.length, false);
        pngTextChunk.set(Buffer.from("tEXt"), 4);
        pngTextChunk.set(pngTextPayload, 8);
        const pngTextWithIdat = Uint8Array.from([
          ...VALID_PNG.slice(0, 33),
          ...pngTextChunk,
          ...VALID_PNG.slice(33),
        ]);
        const pngNoIdat = Uint8Array.from([...VALID_PNG.slice(0, 33), ...VALID_PNG.slice(55)]);
        const webpXmpSvg = Uint8Array.from([
          0x52, 0x49, 0x46, 0x46, 0x3e, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
          0x56, 0x50, 0x38, 0x4c, 0x06, 0x00, 0x00, 0x00, 0x2f, 0, 0, 0, 0, 0,
          0x58, 0x4d, 0x50, 0x20, 0x24, 0x00, 0x00, 0x00,
          ...Buffer.from("<svg><script>alert(1)</script></svg>"),
        ]);
        const webpOddNoPad = Uint8Array.from([
          0x52, 0x49, 0x46, 0x46, 0x11, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
          0x56, 0x50, 0x38, 0x4c, 0x05, 0x00, 0x00, 0x00, 0x2f, 0, 0, 0, 0,
        ]);
        const jpegComSvg = Uint8Array.from([
          0xff, 0xd8, 0xff, 0xfe, 0x00, 0x26,
          ...Buffer.from("<svg><script>alert(1)</script></svg>"),
          0xff, 0xd9,
        ]);
        const jpegSosSvg = Uint8Array.from([
          0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x00, 0x00,
          ...Buffer.from("<svg><script>alert(1)</script></svg>"),
          0xff, 0xd9,
        ]);
        for (const badBytes of [
          Uint8Array.from([...VALID_PNG.slice(0, 8), ...Buffer.from("<svg><script>alert(1)</script></svg>")]),
          Uint8Array.from([0xff, 0xd8, 0xff, ...Buffer.from("<html><script>alert(1)</script></html>")]),
          Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x20, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, ...Buffer.from("<svg></svg>")]),
          VALID_PNG.slice(0, 8),
          pngTextWithIdat,
          pngNoIdat,
          webpXmpSvg,
          webpOddNoPad,
          jpegComSvg,
          jpegSosSvg,
        ]) {
          polyglotPayload = badBytes;
          const polyRes = await callJson(envWithVault, ORIGIN, "/api/ai/generate-image", {
            method: "POST",
            cookie: adaCookie,
            body: { siteSlug: "ada-manual", model: "gemini-3.1-flash-image", prompt: "Polyglot" },
          });
          assert.equal(polyRes.status, 422);
          assert.equal(r2._objects.size, 1);
        }

        fetchMode = "draft-or";
        const draftOr = await callJson(envWithVault, ORIGIN, "/api/ai/generate-draft", {
          method: "POST",
          cookie: adaCookie,
          body: { provider: "openrouter", model: "anthropic/claude-3.5-sonnet", prompt: "Write draft" },
        });
        assert.equal(draftOr.status, 200);
        assert.ok(draftOr.json.content.includes("OpenRouter Draft"));

        fetchMode = "draft-or-json-prefix";
        const draftOrJsonPrefix = await callJson(envWithVault, ORIGIN, "/api/ai/generate-draft", {
          method: "POST",
          cookie: adaCookie,
          body: { provider: "openrouter", model: "anthropic/claude-3.5-sonnet", prompt: "Write draft" },
        });
        assert.equal(draftOrJsonPrefix.status, 502);
        assert.equal(draftOrJsonPrefix.text.includes("lsl-test-openr"), false);
      } finally {
        globalThis.fetch = origFetch;
      }

      // 6i. Pre-M5 D1 lazy migration test (auth_challenges missing 'step_up' & Track C tables absent)
      const cutIdx = schemaSql.indexOf("CREATE TABLE IF NOT EXISTS user_secrets");
      const baseSchemaSql = cutIdx === -1 ? schemaSql : schemaSql.slice(0, cutIdx);
      const preM5SchemaSql = baseSchemaSql.replace(
        "CHECK (ceremony IN ('registration', 'authentication', 'step_up'))",
        "CHECK (ceremony IN ('registration', 'authentication'))",
      );
      const legacyDb = createD1Shim(preM5SchemaSql);
      const legacyEnv = { ...envWithVault, DB: legacyDb };
      const legRegOpts = await callJson(legacyEnv, ORIGIN, "/api/auth/register/options", {
        method: "POST",
        body: { handle: "legacy_ada" },
      });
      assert.equal(legRegOpts.status, 200);
      const legAuth = createVirtualAuthenticator(0);
      const legRegVer = await callJson(legacyEnv, ORIGIN, "/api/auth/register/verify", {
        method: "POST",
        body: {
          challengeId: legRegOpts.json.challengeId,
          response: legAuth.createRegistrationResponse(legRegOpts.json.options, { origin: ORIGIN, rpId: RP_ID }),
        },
      });
      assert.equal(legRegVer.status, 200);
      const legCookie = legRegVer.response.headers.get("set-cookie").split(";")[0];
      const legStepOpts = await callJson(legacyEnv, ORIGIN, "/api/auth/step-up/options", {
        method: "POST",
        cookie: legCookie,
        body: { scope: "vault_write" },
        headers: { origin: ORIGIN },
      });
      assert.equal(legStepOpts.status, 200, "Pre-M5 DB must lazily migrate auth_challenges for step_up");
      const legacyTables = legacyDb._sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((r) => r.name);
      assert.ok(legacyTables.includes("step_up_grants"));
      assert.ok(legacyTables.includes("user_secrets"));
      assert.ok(legacyTables.includes("site_assets"));
      assert.ok(legacyTables.includes("site_deployments"));

      // 6j. Track C3: Permanent Deployers (GitHub Pages, Cloudflare Pages, Neocities) + GET /deployments + F24-T2-01 + F24-T2-03
      {
        const GH_PAGES_KEY = "ghp_test_pages_token_0000000000001111";
        const CF_PAGES_KEY = "lsl-cf-pages-token-0000000000002222";
        const NEO_KEY = "lsl-neocities-api-key-00000000003333";

        const mintGrant = async (scope) => {
          const opts = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/options", {
            method: "POST",
            cookie: adaCookie,
            body: { scope },
            headers: { origin: ORIGIN },
          });
          assert.equal(opts.status, 200);
          const assertion = adaAuth.createAuthenticationResponse(opts.json.options, {
            origin: ORIGIN,
            rpId: RP_ID,
            uv: true,
          });
          const ver = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/verify", {
            method: "POST",
            cookie: adaCookie,
            body: { challengeId: opts.json.challengeId, scope, response: assertion },
            headers: { origin: ORIGIN },
          });
          assert.equal(ver.status, 200);
          return ver.json.grantToken;
        };

        // F24-T2-01: Invalid owner/repo/accountId/projectName/sitename rejected 400 BEFORE vault lookup & 0 outbound fetches
        let outboundDuringInvalid = 0;
        const origFetchPre = globalThis.fetch;
        globalThis.fetch = async () => {
          outboundDuringInvalid += 1;
          return new Response("{}", { status: 200 });
        };
        try {
          const dg = await mintGrant("deploy");
          for (const [ep, payload] of [
            ["/api/sites/ada-manual/deploy/github-pages", { owner: "ada", repo: "../evil" }],
            ["/api/sites/ada-manual/deploy/github-pages", { owner: "../evil", repo: "gazette" }],
            ["/api/sites/ada-manual/deploy/cloudflare-pages", { accountId: "../evil", projectName: "p1" }],
            ["/api/sites/ada-manual/deploy/cloudflare-pages", { accountId: "acc1", projectName: "../evil" }],
            ["/api/sites/ada-manual/deploy/neocities", { sitename: "../evil" }],
          ]) {
            const badParam = await callJson(envWithVault, ORIGIN, ep, {
              method: "POST",
              cookie: adaCookie,
              headers: { "x-lsl-stepup": dg, origin: ORIGIN },
              body: payload,
            });
            assert.equal(badParam.status, 400, `Expected 400 pre-vault for ${ep} ${JSON.stringify(payload)}`);
          }
          assert.equal(outboundDuringInvalid, 0);

          // 503 MASTER_KEY_UNCONFIGURED & 412 VAULT_KEY_MISSING
          const noMasterDeploy = await callJson(envNoMaster, ORIGIN, "/api/sites/ada-manual/deploy/neocities", {
            method: "POST",
            cookie: adaCookie,
            headers: { "x-lsl-stepup": dg, origin: ORIGIN },
            body: { sitename: "adagazette" },
          });
          assert.equal(noMasterDeploy.status, 503);

          const missingKeyDeploy = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/neocities", {
            method: "POST",
            cookie: adaCookie,
            headers: { "x-lsl-stepup": dg, origin: ORIGIN },
            body: { sitename: "adagazette" },
          });
          assert.equal(missingKeyDeploy.status, 412);
          assert.equal(missingKeyDeploy.json.code, "VAULT_KEY_MISSING");
        } finally {
          globalThis.fetch = origFetchPre;
        }

        // Vault deploy keys
        const vg = await mintGrant("vault_write");
        for (const [prov, key, meta] of [
          ["github_pages", GH_PAGES_KEY, { owner: "ada", repo: "gazette", branch: "main" }],
          ["cloudflare_pages", CF_PAGES_KEY, { accountId: "cf-acct-1", projectName: "ada-gazette" }],
          ["neocities", NEO_KEY, { sitename: "adagazette" }],
        ]) {
          const putRes = await callJson(envWithVault, ORIGIN, `/api/vault/keys/${prov}`, {
            method: "PUT",
            cookie: adaCookie,
            headers: { "x-lsl-stepup": vg, origin: ORIGIN },
            body: { apiKey: key, metadata: meta },
          });
          assert.equal(putRes.status, 200);
        }

        // Deploy success for GitHub Pages (Git Data API + workflows + R2 asset), Cloudflare Pages (FormData), Neocities (FormData without workflows)
        const deployGrant = await mintGrant("deploy");
        const ghBlobs = new Map();
        const ghCommittedPaths = new Map();
        let cfFormHasIndex = false;
        let cfFormHasAsset = false;
        let neoFormHasIndex = false;
        let neoFormHasWorkflow = false;
        let forceNeoFail = false;

        globalThis.fetch = async (input, init = {}) => {
          const reqUrl = new URL(typeof input === "string" ? input : input.url);
          const reqMethod = (init.method || "GET").toUpperCase();
          if (reqUrl.hostname === "api.github.com") {
            const authHdr = init.headers?.authorization || init.headers?.Authorization || "";
            assert.equal(authHdr, `Bearer ${GH_PAGES_KEY}`);
            if (reqUrl.pathname.endsWith("/git/ref/heads/main") && reqMethod === "GET") {
              return new Response(JSON.stringify({ object: { sha: "basecommit001" } }), { status: 200 });
            }
            if (reqUrl.pathname.endsWith("/git/commits/basecommit001") && reqMethod === "GET") {
              return new Response(JSON.stringify({ sha: "basecommit001", tree: { sha: "basetree001" } }), { status: 200 });
            }
            if (reqUrl.pathname.endsWith("/git/blobs") && reqMethod === "POST") {
              const payload = JSON.parse(init.body);
              const sha = `blob_${ghBlobs.size + 1}`;
              ghBlobs.set(sha, payload);
              return new Response(JSON.stringify({ sha }), { status: 201 });
            }
            if (reqUrl.pathname.endsWith("/git/trees") && reqMethod === "POST") {
              const payload = JSON.parse(init.body);
              for (const item of payload.tree || []) {
                const blob = ghBlobs.get(item.sha);
                const text = blob?.encoding === "base64"
                  ? Buffer.from(blob.content, "base64")
                  : String(blob?.content || item.content || "");
                ghCommittedPaths.set(item.path, text);
              }
              return new Response(JSON.stringify({ sha: "newtree001" }), { status: 201 });
            }
            if (reqUrl.pathname.endsWith("/git/commits") && reqMethod === "POST") {
              return new Response(JSON.stringify({ sha: "newcommit001" }), { status: 201 });
            }
            if (reqUrl.pathname.includes("/git/refs/heads/") && reqMethod === "PATCH") {
              return new Response(JSON.stringify({ object: { sha: "newcommit001" } }), { status: 200 });
            }
            if (reqUrl.pathname.endsWith("/pages") && reqMethod === "POST") {
              return new Response(JSON.stringify({ html_url: "https://ada.github.io/gazette/" }), { status: 201 });
            }
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          }
          if (reqUrl.hostname === "api.cloudflare.com") {
            assert.match(reqUrl.pathname, /\/accounts\/cf-acct-1\/pages\/projects\/ada-gazette\/deployments$/);
            const fd = init.body;
            assert.ok(fd instanceof FormData, "Cloudflare Pages deploy must send FormData");
            const manifestRaw = fd.get("manifest");
            assert.ok(typeof manifestRaw === "string");
            const manifestMap = JSON.parse(manifestRaw);
            cfFormHasIndex = Object.hasOwn(manifestMap, "/index.html");
            cfFormHasAsset = Object.keys(manifestMap).some((k) => k.startsWith("/assets/generated-"));
            return new Response(
              JSON.stringify({ success: true, result: { id: "cf-dep-99", url: "https://ada-gazette.pages.dev" } }),
              { status: 200 },
            );
          }
          if (reqUrl.hostname === "neocities.org") {
            if (forceNeoFail) {
              return new Response(
                JSON.stringify({ result: "error", message: `Invalid key ${NEO_KEY} prefix=${NEO_KEY.slice(0, 12)}` }),
                { status: 500, headers: { "content-type": "application/json" } },
              );
            }
            const fd = init.body;
            assert.ok(fd instanceof FormData, "Neocities deploy must send FormData");
            neoFormHasIndex = fd.has("index.html");
            neoFormHasWorkflow = fd.has(".github/workflows/pages.yml");
            return new Response(JSON.stringify({ result: "success", message: "uploaded" }), { status: 200 });
          }
          return new Response("not found", { status: 404 });
        };

        try {
          const ghDeploy = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/github-pages", {
            method: "POST",
            cookie: adaCookie,
            headers: { "x-lsl-stepup": deployGrant, origin: ORIGIN },
            body: { includeCloudflareWorkflow: true, cloudflareProjectName: "ada-gazette" },
          });
          assert.equal(ghDeploy.status, 200, `GH deploy failed: ${ghDeploy.text}`);
          assert.equal(ghDeploy.json.deployment.destinationUrl, "https://ada.github.io/gazette/");
          assert.equal(ghDeploy.json.deployment.status, "succeeded");
          assert.ok(ghCommittedPaths.has("index.html"));
          assert.ok(ghCommittedPaths.has(".github/workflows/pages.yml"));
          assert.ok(ghCommittedPaths.has(".github/workflows/deploy-cloudflare.yml"));
          assert.ok(
            [...ghCommittedPaths.keys()].some((k) => k.startsWith("assets/generated-") && k.endsWith(".png")),
            "Expected R2 generated asset bundled into GitHub Pages deployment",
          );

          const cfDeploy = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/cloudflare-pages", {
            method: "POST",
            cookie: adaCookie,
            headers: { "x-lsl-stepup": deployGrant, origin: ORIGIN },
            body: {},
          });
          assert.equal(cfDeploy.status, 200, `CF deploy failed: ${cfDeploy.text}`);
          assert.equal(cfDeploy.json.deployment.destinationUrl, "https://ada-gazette.pages.dev");
          assert.equal(cfFormHasIndex, true);
          assert.equal(cfFormHasAsset, true);

          const neoDeploy = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/neocities", {
            method: "POST",
            cookie: adaCookie,
            headers: { "x-lsl-stepup": deployGrant, origin: ORIGIN },
            body: {},
          });
          assert.equal(neoDeploy.status, 200, `Neocities deploy failed: ${neoDeploy.text}`);
          assert.equal(neoDeploy.json.deployment.destinationUrl, "https://adagazette.neocities.org");
          assert.equal(neoFormHasIndex, true);
          assert.equal(neoFormHasWorkflow, false, "Neocities bundle must omit GitHub workflows");

          // Verify last_used_at updated
          const usedRow = await envWithVault.DB.prepare(
            "SELECT last_used_at FROM user_secrets WHERE provider = 'neocities'",
          ).first();
          assert.ok(usedRow?.last_used_at, "Expected user_secrets.last_used_at updated after deploy");

          // F24-T2-03: Upstream failure records status='failed' with secret scrubbed from HTTP response & DB detail
          forceNeoFail = true;
          const failNeo = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/neocities", {
            method: "POST",
            cookie: adaCookie,
            headers: { "x-lsl-stepup": deployGrant, origin: ORIGIN },
            body: {},
          });
          assert.equal(failNeo.status, 502);
          assert.equal(failNeo.text.includes(NEO_KEY), false);
          assert.equal(failNeo.text.includes(NEO_KEY.slice(0, 12)), false);

          // GET /api/sites/:slug/deployments (401, 403, 200 ordered list)
          const unauthHist = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deployments");
          assert.equal(unauthHist.status, 401);
          const bobHist = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deployments", {
            cookie: bobCookie,
          });
          assert.equal(bobHist.status, 403);
          const adaHist = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deployments", {
            cookie: adaCookie,
          });
          assert.equal(adaHist.status, 200);
          assert.ok(Array.isArray(adaHist.json.deployments));
          assert.equal(adaHist.json.deployments.length, 4);
          assert.equal(adaHist.json.deployments[0].status, "failed");
          assert.equal(adaHist.json.deployments[0].detail.includes(NEO_KEY), false);

          // SCRUB-02: Non-trailing >= 8-char secret prefix inside JSON + 500-char boundary scrubbing
          const CF_ENCODED_KEY = "lsl-cf+enc/test=token0000000000004444";
          const putEncodedCf = await callJson(envWithVault, ORIGIN, "/api/vault/keys/cloudflare_pages", {
            method: "PUT",
            cookie: adaCookie,
            headers: { "x-lsl-stepup": vg, origin: ORIGIN },
            body: { apiKey: CF_ENCODED_KEY, metadata: { accountId: "cf-acct-1", projectName: "ada-gazette" } },
          });
          assert.equal(putEncodedCf.status, 200);

          const rawPrefix = CF_ENCODED_KEY.slice(0, 10);
          const encPrefix = encodeURIComponent(CF_ENCODED_KEY).slice(0, 10);
          let cfFailVariant = "non-trailing";
          globalThis.fetch = async (input) => {
            const reqUrl = new URL(typeof input === "string" ? input : input.url);
            if (reqUrl.hostname === "api.cloudflare.com") {
              if (cfFailVariant === "non-trailing") {
                return new Response(
                  JSON.stringify({
                    success: false,
                    errors: [{ message: `${"x".repeat(380)}${rawPrefix}`, code: 1000 }],
                  }),
                  { status: 500, headers: { "content-type": "application/json" } },
                );
              }
              return new Response(
                `${"y".repeat(492)}${encPrefix}TAIL`,
                { status: 500, headers: { "content-type": "text/plain" } },
              );
            }
            if (reqUrl.hostname === "api.github.com") {
              if (reqUrl.pathname.endsWith("/git/ref/heads/main")) {
                return new Response(JSON.stringify({ object: { sha: "basecommit001" } }), { status: 200 });
              }
              if (reqUrl.pathname.endsWith("/git/commits/basecommit001")) {
                return new Response(JSON.stringify({ sha: "basecommit001", tree: { sha: "basetree001" } }), { status: 200 });
              }
              if (reqUrl.pathname.endsWith("/git/blobs")) {
                return new Response(JSON.stringify({ sha: "blob_dotted" }), { status: 201 });
              }
              if (reqUrl.pathname.endsWith("/git/trees")) {
                return new Response(JSON.stringify({ sha: "newtree002" }), { status: 201 });
              }
              if (reqUrl.pathname.endsWith("/git/commits")) {
                return new Response(JSON.stringify({ sha: "newcommit002" }), { status: 201 });
              }
              if (reqUrl.pathname.includes("/git/refs/heads/")) {
                return new Response(JSON.stringify({ object: { sha: "newcommit002" } }), { status: 200 });
              }
              if (reqUrl.pathname.endsWith("/pages")) {
                return new Response(JSON.stringify({ html_url: "https://ada.github.io/" }), { status: 201 });
              }
              return new Response(JSON.stringify({ ok: true }), { status: 200 });
            }
            return new Response("not found", { status: 404 });
          };

          const cfFailNonTrailing = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/cloudflare-pages", {
            method: "POST",
            cookie: adaCookie,
            headers: { "x-lsl-stepup": deployGrant, origin: ORIGIN },
            body: {},
          });
          assert.equal(cfFailNonTrailing.status, 502);
          assert.equal(cfFailNonTrailing.text.includes(rawPrefix), false, "Non-trailing secret prefix leaked in HTTP 502");
          assert.equal(
            cfFailNonTrailing.json.deployment.detail.includes(rawPrefix),
            false,
            "Non-trailing secret prefix leaked in site_deployments.detail",
          );

          cfFailVariant = "boundary";
          const cfFailBoundary = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/cloudflare-pages", {
            method: "POST",
            cookie: adaCookie,
            headers: { "x-lsl-stepup": deployGrant, origin: ORIGIN },
            body: {},
          });
          assert.equal(cfFailBoundary.status, 502);
          assert.equal(cfFailBoundary.text.includes(encPrefix), false, "Encoded secret prefix leaked at 500-char boundary");
          assert.equal(
            cfFailBoundary.json.deployment.detail.includes(encPrefix),
            false,
            "Encoded secret prefix leaked in site_deployments.detail at 500-char boundary",
          );

          // Reviewer Minor #1: github-pages with dotted repo (ada.github.io) and includeCloudflareWorkflow: false must succeed (200)
          const dottedRepoDeploy = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/github-pages", {
            method: "POST",
            cookie: adaCookie,
            headers: { "x-lsl-stepup": deployGrant, origin: ORIGIN },
            body: { owner: "ada", repo: "ada.github.io", includeCloudflareWorkflow: false },
          });
          assert.equal(
            dottedRepoDeploy.status,
            200,
            `Expected 200 for dotted github.io repo with includeCloudflareWorkflow=false, got ${dottedRepoDeploy.status}: ${dottedRepoDeploy.text}`,
          );
          assert.equal(dottedRepoDeploy.json.deployment.status, "succeeded");
        } finally {
          globalThis.fetch = origFetchPre;
        }

        // SCRUB-03: Secret with first URL-encodable char at index >= 8 sharing 8-char anchor between raw and encodeURIComponent forms
        {
          const SCRUB03_KEY = "abcdefgh+XYZ9876543210UVWXYZ1234567890";
          const putScrub03 = await callJson(envWithVault, ORIGIN, "/api/vault/keys/cloudflare_pages", {
            method: "PUT",
            cookie: adaCookie,
            headers: { "x-lsl-stepup": vg, origin: ORIGIN },
            body: { apiKey: SCRUB03_KEY, metadata: { accountId: "cf-acct-1", projectName: "ada-gazette" } },
          });
          assert.equal(putScrub03.status, 200);

          let scrub03Variant = "json";
          globalThis.fetch = async (input) => {
            const reqUrl = new URL(typeof input === "string" ? input : input.url);
            if (reqUrl.hostname === "api.cloudflare.com") {
              if (scrub03Variant === "json") {
                return new Response(
                  JSON.stringify({
                    errors: [{ message: "bad token abcdefgh%2BXYZ9876543210UVWXYZ123456789" }],
                  }),
                  { status: 500, headers: { "content-type": "application/json" } },
                );
              }
              return new Response(
                `${"z".repeat(490)}abcdefgh%2BXYZ9876543210UVWXYZ123456789`,
                { status: 500, headers: { "content-type": "text/plain" } },
              );
            }
            return new Response("not found", { status: 404 });
          };

          try {
            const resJson = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/cloudflare-pages", {
              method: "POST",
              cookie: adaCookie,
              headers: { "x-lsl-stepup": deployGrant, origin: ORIGIN },
              body: {},
            });
            assert.equal(resJson.status, 502);
            assert.equal(resJson.text.includes("%2BXYZ"), false, "SCRUB-03: %2BXYZ leaked in HTTP 502 response");
            assert.equal(resJson.text.includes("XYZ9876543210"), false, "SCRUB-03: XYZ9876543210 leaked in HTTP 502 response");
            assert.equal(
              resJson.json.deployment.detail.includes("%2BXYZ"),
              false,
              "SCRUB-03: %2BXYZ leaked in site_deployments.detail",
            );
            assert.equal(
              resJson.json.deployment.detail.includes("XYZ9876543210"),
              false,
              "SCRUB-03: XYZ9876543210 leaked in site_deployments.detail",
            );

            scrub03Variant = "boundary500";
            const resBoundary = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/cloudflare-pages", {
              method: "POST",
              cookie: adaCookie,
              headers: { "x-lsl-stepup": deployGrant, origin: ORIGIN },
              body: {},
            });
            assert.equal(resBoundary.status, 502);
            assert.equal(
              resBoundary.text.includes("%2BXYZ"),
              false,
              "SCRUB-03: %2BXYZ leaked across 500-char boundary in HTTP 502 response",
            );
            assert.equal(
              resBoundary.text.includes("XYZ9876543210"),
              false,
              "SCRUB-03: XYZ9876543210 leaked across 500-char boundary in HTTP 502 response",
            );
            assert.equal(
              resBoundary.json.deployment.detail.includes("%2BXYZ"),
              false,
              "SCRUB-03: %2BXYZ leaked across 500-char boundary in site_deployments.detail",
            );
            assert.equal(
              resBoundary.json.deployment.detail.includes("XYZ9876543210"),
              false,
              "SCRUB-03: XYZ9876543210 leaked across 500-char boundary in site_deployments.detail",
            );
            const dbScrubRows = await envWithVault.DB.prepare(
              "SELECT detail FROM site_deployments WHERE id IN (?, ?)",
            )
              .bind(resJson.json.deployment.id, resBoundary.json.deployment.id)
              .all();
            for (const row of dbScrubRows?.results || []) {
              assert.equal(String(row.detail || "").includes("%2BXYZ"), false);
              assert.equal(String(row.detail || "").includes("XYZ9876543210"), false);
            }
          } finally {
            globalThis.fetch = origFetchPre;
          }
        }

        // SCRUB-04-OVERLAP-LT8: Self-overlapping < 8-char anchor must not skip subsequent true prefix start
        {
          const SCRUB04_KEY = "aaaaaaaa+XYZ9876543210UVWXYZ1234567890";
          const putScrub04 = await callJson(envWithVault, ORIGIN, "/api/vault/keys/cloudflare_pages", {
            method: "PUT",
            cookie: adaCookie,
            headers: { "x-lsl-stepup": vg, origin: ORIGIN },
            body: { apiKey: SCRUB04_KEY, metadata: { accountId: "cf-acct-1", projectName: "ada-gazette" } },
          });
          assert.equal(putScrub04.status, 200);

          let scrub04Variant = "raw";
          globalThis.fetch = async (input) => {
            const reqUrl = new URL(typeof input === "string" ? input : input.url);
            if (reqUrl.hostname === "api.cloudflare.com") {
              if (scrub04Variant === "raw") {
                return new Response(
                  "bad token aaaaaaaaaa+XYZ9876543210UVWXYZ",
                  { status: 500, headers: { "content-type": "text/plain" } },
                );
              }
              return new Response(
                "bad token aaaaaaaaaa%2BXYZ9876543210UVWXYZ",
                { status: 500, headers: { "content-type": "text/plain" } },
              );
            }
            return new Response("not found", { status: 404 });
          };

          try {
            const resRaw = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/cloudflare-pages", {
              method: "POST",
              cookie: adaCookie,
              headers: { "x-lsl-stepup": deployGrant, origin: ORIGIN },
              body: {},
            });
            assert.equal(resRaw.status, 502);
            assert.equal(
              resRaw.text.includes("XYZ9876543210"),
              false,
              "SCRUB-04-OVERLAP-LT8: XYZ9876543210 leaked in HTTP 502 response (raw)",
            );
            assert.equal(
              resRaw.json.deployment.detail.includes("XYZ9876543210"),
              false,
              "SCRUB-04-OVERLAP-LT8: XYZ9876543210 leaked in site_deployments.detail (raw)",
            );

            scrub04Variant = "encoded";
            const resEnc = await callJson(envWithVault, ORIGIN, "/api/sites/ada-manual/deploy/cloudflare-pages", {
              method: "POST",
              cookie: adaCookie,
              headers: { "x-lsl-stepup": deployGrant, origin: ORIGIN },
              body: {},
            });
            assert.equal(resEnc.status, 502);
            assert.equal(
              resEnc.text.includes("XYZ9876543210"),
              false,
              "SCRUB-04-OVERLAP-LT8: XYZ9876543210 leaked in HTTP 502 response (encoded)",
            );
            assert.equal(
              resEnc.text.includes("%2BXYZ"),
              false,
              "SCRUB-04-OVERLAP-LT8: %2BXYZ leaked in HTTP 502 response (encoded)",
            );
            assert.equal(
              resEnc.json.deployment.detail.includes("XYZ9876543210"),
              false,
              "SCRUB-04-OVERLAP-LT8: XYZ9876543210 leaked in site_deployments.detail (encoded)",
            );

            const dbScrub04Rows = await envWithVault.DB.prepare(
              "SELECT detail FROM site_deployments WHERE id IN (?, ?)",
            )
              .bind(resRaw.json.deployment.id, resEnc.json.deployment.id)
              .all();
            for (const row of dbScrub04Rows?.results || []) {
              assert.equal(String(row.detail || "").includes("XYZ9876543210"), false);
              assert.equal(String(row.detail || "").includes("%2BXYZ"), false);
            }
          } finally {
            globalThis.fetch = origFetchPre;
          }
        }

        // SCRUB-R4-BEARER-PATTERN-ORDER: scrubSecretPrefixes must run BEFORE scrubSecrets so generic SCRUB_PATTERNS (Bearer, sk-, AIza) do not destroy the 8-char anchor before prefix matching
        {
          const mintUserGrant = async (cookie, auth, scope) => {
            const opts = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/options", {
              method: "POST",
              cookie,
              body: { scope },
              headers: { origin: ORIGIN },
            });
            assert.equal(opts.status, 200);
            const assertion = auth.createAuthenticationResponse(opts.json.options, {
              origin: ORIGIN,
              rpId: RP_ID,
              uv: true,
            });
            const ver = await callJson(envWithVault, ORIGIN, "/api/auth/step-up/verify", {
              method: "POST",
              cookie,
              body: { challengeId: opts.json.challengeId, scope, response: assertion },
              headers: { origin: ORIGIN },
            });
            assert.equal(ver.status, 200);
            return ver.json.grantToken;
          };

          const bobSiteRes = await callJson(envWithVault, ORIGIN, "/api/sites", {
            method: "POST",
            cookie: bobCookie,
            headers: { origin: ORIGIN },
            body: { slug: "bob-scrub-r4", title: "Bob Scrub R4", world_template: "blog-wiki" },
          });
          assert.equal(bobSiteRes.status, 201);

          const bobVaultGrant = await mintUserGrant(bobCookie, bobAuth, "vault_write");
          const bobDeployGrant = await mintUserGrant(bobCookie, bobAuth, "deploy");

          const cases = [
            {
              label: "bearer-colon",
              secret: "aaaaaaaa:XYZ9876543210SecretSuffix999",
              upstreamBody: "Authorization header Bearer aaaaaaaa:XYZ9876543210",
            },
            {
              label: "sk-plus",
              secret: "sk-1234567890ab+XYZ9876543210Suffix999",
              upstreamBody: "bad token sk-1234567890ab+XYZ9876543210",
            },
            {
              label: "aiza-encoded-plus",
              secret: "AIzaSy12345678+XYZ9876543210Suffix999",
              upstreamBody: "bad token AIzaSy12345678%2BXYZ9876543210",
            },
          ];

          for (const testCase of cases) {
            const putKeyRes = await callJson(envWithVault, ORIGIN, "/api/vault/keys/cloudflare_pages", {
              method: "PUT",
              cookie: bobCookie,
              headers: { "x-lsl-stepup": bobVaultGrant, origin: ORIGIN },
              body: {
                apiKey: testCase.secret,
                metadata: { accountId: "cf-acct-r4", projectName: "bob-scrub-r4" },
              },
            });
            assert.equal(putKeyRes.status, 200);

            globalThis.fetch = async (input) => {
              const reqUrl = new URL(typeof input === "string" ? input : input.url);
              if (reqUrl.hostname === "api.cloudflare.com") {
                return new Response(testCase.upstreamBody, {
                  status: 500,
                  headers: { "content-type": "text/plain" },
                });
              }
              return new Response("not found", { status: 404 });
            };

            try {
              const depRes = await callJson(envWithVault, ORIGIN, "/api/sites/bob-scrub-r4/deploy/cloudflare-pages", {
                method: "POST",
                cookie: bobCookie,
                headers: { "x-lsl-stepup": bobDeployGrant, origin: ORIGIN },
                body: {},
              });
              assert.equal(depRes.status, 502, `SCRUB-R4 (${testCase.label}) expected 502, got ${depRes.status}: ${depRes.text}`);
              assert.equal(
                depRes.text.includes("XYZ9876543210"),
                false,
                `SCRUB-R4 (${testCase.label}): XYZ9876543210 leaked in HTTP 502 response: ${depRes.text}`,
              );
              assert.equal(
                String(depRes.json?.deployment?.detail || "").includes("XYZ9876543210"),
                false,
                `SCRUB-R4 (${testCase.label}): XYZ9876543210 leaked in deployment.detail`,
              );
              const dbRow = await envWithVault.DB.prepare("SELECT detail FROM site_deployments WHERE id = ?")
                .bind(depRes.json.deployment.id)
                .first();
              assert.equal(
                String(dbRow?.detail || "").includes("XYZ9876543210"),
                false,
                `SCRUB-R4 (${testCase.label}): XYZ9876543210 leaked in D1 site_deployments.detail`,
              );
            } finally {
              globalThis.fetch = origFetchPre;
            }
          }
        }
      }
    }
  }

  // 7. Track Auth Baseline Review: recovery codes, passkey lifecycle, ADMIN_HANDLES role, logout-all, and Sec-Fetch-Site CSRF
  {
    const secDb = createD1Shim(schemaSql);
    const SEC_ORIGIN = "https://lsl.updraft.work";
    const SEC_RP_ID = "lsl.updraft.work";
    const secMasterB64 = crypto.randomBytes(32).toString("base64");
    const secEnv = {
      DB: secDb,
      WEBAUTHN_RP_ID: SEC_RP_ID,
      WEBAUTHN_ORIGIN: SEC_ORIGIN,
      ADMIN_HANDLES: "e12e",
      BYOK_MASTER_KEY: secMasterB64,
    };

    // Sec-Fetch-Site: cross-site and mismatched Origin rejected on auth + site mutations
    const crossSiteReg = await callJson(secEnv, SEC_ORIGIN, "/api/auth/register/options", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site" },
      body: { handle: "e12e" },
    });
    assert.equal(crossSiteReg.status, 403);

    const badOriginLogin = await callJson(secEnv, SEC_ORIGIN, "/api/auth/login/options", {
      method: "POST",
      headers: { origin: "https://evil.example" },
      body: {},
    });
    assert.equal(badOriginLogin.status, 403);

    // First user registration returns 8 recovery codes, rpId, and ADMIN_HANDLES -> role: "admin"
    const rOpts1 = await callJson(secEnv, SEC_ORIGIN, "/api/auth/register/options", {
      method: "POST",
      headers: { origin: SEC_ORIGIN, "sec-fetch-site": "same-origin" },
      body: { handle: "e12e", displayName: "Admin User" },
    });
    assert.equal(rOpts1.status, 200);
    assert.equal(rOpts1.json.rpId, SEC_RP_ID);
    const auth1 = createVirtualAuthenticator(0);
    const rVer1 = await callJson(secEnv, SEC_ORIGIN, "/api/auth/register/verify", {
      method: "POST",
      headers: { origin: SEC_ORIGIN, "sec-fetch-site": "same-origin" },
      body: {
        challengeId: rOpts1.json.challengeId,
        label: "MacBook Touch ID",
        response: auth1.createRegistrationResponse(rOpts1.json.options, {
          origin: SEC_ORIGIN,
          rpId: SEC_RP_ID,
        }),
      },
    });
    assert.equal(rVer1.status, 200);
    assert.equal(rVer1.json.user.role, "admin");
    assert.equal(rVer1.json.rpId, SEC_RP_ID);
    assert.equal(Array.isArray(rVer1.json.recoveryCodes), true);
    assert.equal(rVer1.json.recoveryCodes.length, 8);
    const cookie1 = rVer1.response.headers.get("set-cookie").split(";")[0];

    const meAdmin = await callJson(secEnv, SEC_ORIGIN, "/api/auth/me", { method: "GET", cookie: cookie1 });
    assert.equal(meAdmin.status, 200);
    assert.equal(meAdmin.json.user.role, "admin");

    // Cross-site POST /api/sites blocked 403
    const crossSiteCreate = await callJson(secEnv, SEC_ORIGIN, "/api/sites", {
      method: "POST",
      cookie: cookie1,
      headers: { "sec-fetch-site": "cross-site" },
      body: { slug: "sec-blocked", title: "Blocked", world_template: "blog-wiki" },
    });
    assert.equal(crossSiteCreate.status, 403);

    // List passkeys shows initial passkey + 8 recovery codes remaining, and deleting last passkey refuses 409 LAST_PASSKEY
    const list1 = await callJson(secEnv, SEC_ORIGIN, "/api/auth/passkeys", { method: "GET", cookie: cookie1 });
    assert.equal(list1.status, 200);
    assert.equal(list1.json.passkeys.length, 1);
    assert.equal(list1.json.passkeys[0].rpId, SEC_RP_ID);
    assert.equal(list1.json.passkeys[0].label, "MacBook Touch ID");
    assert.equal(list1.json.passkeys[0].rpMismatch, false);
    assert.equal(list1.json.remainingRecoveryCodes, 8);

    const mintSecStepUp = async (cookie, auth, scope = "account_security") => {
      const sOpts = await callJson(secEnv, SEC_ORIGIN, "/api/auth/step-up/options", {
        method: "POST",
        cookie,
        headers: { origin: SEC_ORIGIN },
        body: { scope },
      });
      assert.equal(sOpts.status, 200);
      const sVer = await callJson(secEnv, SEC_ORIGIN, "/api/auth/step-up/verify", {
        method: "POST",
        cookie,
        headers: { origin: SEC_ORIGIN },
        body: {
          challengeId: sOpts.json.challengeId,
          scope,
          response: auth.createAuthenticationResponse(sOpts.json.options, {
            origin: SEC_ORIGIN,
            rpId: SEC_RP_ID,
            uv: true,
          }),
        },
      });
      assert.equal(sVer.status, 200);
      return sVer.json.grantToken;
    };

    const grant1 = await mintSecStepUp(cookie1, auth1);
    const delLast = await callJson(
      secEnv,
      SEC_ORIGIN,
      `/api/auth/passkeys/${encodeURIComponent(list1.json.passkeys[0].id)}`,
      {
        method: "DELETE",
        cookie: cookie1,
        headers: { origin: SEC_ORIGIN, "x-lsl-stepup": grant1 },
      },
    );
    assert.equal(delLast.status, 409);
    assert.equal(delLast.json.code, "LAST_PASSKEY");

    // Add a backup passkey
    const rOptsBackup = await callJson(secEnv, SEC_ORIGIN, "/api/auth/register/options", {
      method: "POST",
      cookie: cookie1,
      headers: { origin: SEC_ORIGIN },
      body: { handle: "e12e", displayName: "Admin User" },
    });
    assert.equal(rOptsBackup.status, 200);
    const authBackup = createVirtualAuthenticator(0);
    const rVerBackup = await callJson(secEnv, SEC_ORIGIN, "/api/auth/register/verify", {
      method: "POST",
      cookie: cookie1,
      headers: { origin: SEC_ORIGIN },
      body: {
        challengeId: rOptsBackup.json.challengeId,
        label: "YubiKey Backup",
        response: authBackup.createRegistrationResponse(rOptsBackup.json.options, {
          origin: SEC_ORIGIN,
          rpId: SEC_RP_ID,
        }),
      },
    });
    assert.equal(rVerBackup.status, 200);
    assert.equal(rVerBackup.json.recoveryCodes, undefined);

    // Bind a vault secret to passkey #1 to verify BOUND_SECRETS_EXIST guard on delete
    const vaultGrant1 = await mintSecStepUp(cookie1, auth1, "vault_write");
    const putVault1 = await callJson(secEnv, SEC_ORIGIN, "/api/vault/keys/neocities", {
      method: "PUT",
      cookie: cookie1,
      headers: { origin: SEC_ORIGIN, "x-lsl-stepup": vaultGrant1 },
      body: { apiKey: "neocities-test-secret-0001", metadata: { sitename: "testsite" } },
    });
    assert.equal(putVault1.status, 200);

    const list2 = await callJson(secEnv, SEC_ORIGIN, "/api/auth/passkeys", { method: "GET", cookie: cookie1 });
    assert.equal(list2.status, 200);
    assert.equal(list2.json.passkeys.length, 2);
    assert.equal(list2.json.passkeys.find((p) => p.id === rVer1.json.credentialId).boundSecretsCount, 1);

    // Recover using single-use recovery code -> rotates prior sessions, refuses replay
    const recRes = await callJson(secEnv, SEC_ORIGIN, "/api/auth/recovery/verify", {
      method: "POST",
      headers: { origin: SEC_ORIGIN },
      body: { handle: "e12e", code: rVer1.json.recoveryCodes[0].toLowerCase() },
    });
    assert.equal(recRes.status, 200);
    assert.equal(recRes.json.recovered, true);
    assert.equal(recRes.json.remainingRecoveryCodes, 7);
    assert.equal(recRes.json.user.role, "admin");
    const recCookie = recRes.response.headers.get("set-cookie").split(";")[0];

    const oldSessionAfterRecovery = await callJson(secEnv, SEC_ORIGIN, "/api/auth/me", {
      method: "GET",
      cookie: cookie1,
    });
    assert.equal(oldSessionAfterRecovery.json.authenticated, false);

    const recReplay = await callJson(secEnv, SEC_ORIGIN, "/api/auth/recovery/verify", {
      method: "POST",
      headers: { origin: SEC_ORIGIN },
      body: { handle: "e12e", code: rVer1.json.recoveryCodes[0] },
    });
    assert.equal(recReplay.status, 401);

    // Regenerate recovery codes with step-up scope account_security
    const grantRec = await mintSecStepUp(recCookie, authBackup);
    const regenRes = await callJson(secEnv, SEC_ORIGIN, "/api/auth/recovery-codes/regenerate", {
      method: "POST",
      cookie: recCookie,
      headers: { origin: SEC_ORIGIN, "x-lsl-stepup": grantRec },
      body: {},
    });
    assert.equal(regenRes.status, 200);
    assert.equal(regenRes.json.recoveryCodes.length, 8);

    // Deleting passkey #1 without ?confirm=true rejects 409 BOUND_SECRETS_EXIST; ?confirm=true succeeds
    const grantDel1 = await mintSecStepUp(recCookie, authBackup);
    const delUnconfirmed = await callJson(
      secEnv,
      SEC_ORIGIN,
      `/api/auth/passkeys/${encodeURIComponent(rVer1.json.credentialId)}`,
      {
        method: "DELETE",
        cookie: recCookie,
        headers: { origin: SEC_ORIGIN, "x-lsl-stepup": grantDel1 },
      },
    );
    assert.equal(delUnconfirmed.status, 409);
    assert.equal(delUnconfirmed.json.code, "BOUND_SECRETS_EXIST");

    const delFirst = await callJson(
      secEnv,
      SEC_ORIGIN,
      `/api/auth/passkeys/${encodeURIComponent(rVer1.json.credentialId)}?confirm=true`,
      {
        method: "DELETE",
        cookie: recCookie,
        headers: { origin: SEC_ORIGIN, "x-lsl-stepup": grantDel1 },
      },
    );
    assert.equal(delFirst.status, 200);
    assert.equal(delFirst.json.deleted, true);

    // Logout all invalidates recovered session
    const logoutAllRes = await callJson(secEnv, SEC_ORIGIN, "/api/auth/logout-all", {
      method: "POST",
      cookie: recCookie,
      headers: { origin: SEC_ORIGIN },
      body: {},
    });
    assert.equal(logoutAllRes.status, 200);
    assert.equal(logoutAllRes.json.loggedOutAll, true);
    const afterLogoutAll = await callJson(secEnv, SEC_ORIGIN, "/api/auth/me", {
      method: "GET",
      cookie: recCookie,
    });
    assert.equal(afterLogoutAll.json.authenticated, false);
  }

  // 10. Beta Polish Worker Routes: POST /api/ai/chat-turn, DELETE /api/sites/:slug(+assets), GET /api/admin/{metrics,logs}
  {
    const betaMasterKey = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    const envWithBetaVault = { ...env, BYOK_MASTER_KEY: betaMasterKey };
    const chatUnauth = await callJson(env, ORIGIN, "/api/ai/chat-turn", {
      method: "POST",
      headers: { origin: ORIGIN },
      body: { provider: "gemini", userText: "look around" },
    });
    assert.equal(chatUnauth.status, 401);

    const chatMissingKey = await callJson(envWithBetaVault, ORIGIN, "/api/ai/chat-turn", {
      method: "POST",
      cookie: bobCookie,
      headers: { origin: ORIGIN },
      body: { provider: "gemini", userText: "look around" },
    });
    assert.equal(chatMissingKey.status, 422);

    const delSiteForbidden = await callJson(envWithBetaVault, ORIGIN, "/api/sites/ada-wiki", {
      method: "DELETE",
      cookie: bobCookie,
      headers: { origin: ORIGIN },
    });
    assert.equal(delSiteForbidden.status, 403);

    const bobTmp = await callJson(envWithBetaVault, ORIGIN, "/api/sites", {
      method: "POST",
      cookie: bobCookie,
      headers: { origin: ORIGIN },
      body: { slug: "bob-delete-me", title: "Bob Delete Me", world_template: "blog-wiki" },
    });
    assert.equal(bobTmp.status, 201);
    const delOwned = await callJson(envWithBetaVault, ORIGIN, "/api/sites/bob-delete-me", {
      method: "DELETE",
      cookie: bobCookie,
      headers: { origin: ORIGIN },
    });
    assert.equal(delOwned.status, 200);
    assert.equal(delOwned.json.deletedSlug, "bob-delete-me");

    const getDeleted = await callJson(envWithBetaVault, ORIGIN, "/api/sites/bob-delete-me", {
      method: "GET",
      cookie: bobCookie,
    });
    assert.equal(getDeleted.status, 404);

    // Interactive workshop site: public /feed.xml + rate-limited public POST /comment
    const { initWorld, exportState } = await import("../dist/js-entry.js");
    const workshopSeedState = exportState(initWorld("webapp-tutorial"));
    const bobWorkshop = await callJson(envWithBetaVault, ORIGIN, "/api/sites", {
      method: "POST",
      cookie: bobCookie,
      headers: { origin: ORIGIN },
      body: {
        slug: "bob-workshop",
        title: "Bob Workshop",
        world_template: "webapp-tutorial",
        published: true,
        state: workshopSeedState,
      },
    });
    assert.equal(bobWorkshop.status, 201);
    const bobHandle = "bob";

    const feedRes = await worker.fetch(
      new Request(`${ORIGIN}/u/${bobHandle}/bob-workshop/feed.xml`, { method: "GET" }),
      envWithBetaVault,
    );
    assert.equal(feedRes.status, 200);
    assert.ok((feedRes.headers.get("content-type") || "").includes("application/rss+xml"));
    const feedXml = await feedRes.text();
    assert.ok(feedXml.includes('<rss version="2.0"'));
    assert.ok(feedXml.includes("Building a Blog, Wiki &amp; RSS Feed"));
    assert.ok(!feedXml.includes("Welcome to the thread."));
    const parsedFeed = parseFeedDocument(
      feedXml,
      `${ORIGIN}/u/${bobHandle}/bob-workshop/feed.xml`,
      feedRes.headers.get("content-type") || "application/rss+xml; charset=utf-8",
    );
    assert.ok(parsedFeed.items.length >= 1);
    assert.ok(parsedFeed.items.some((it) => it.title.includes("Building a Blog, Wiki & RSS Feed")));

    const postComment = await callJson(envWithBetaVault, ORIGIN, `/api/sites/public/${bobHandle}/bob-workshop/comment`, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: {
        author: "EdgeTester",
        targetSlug: "hello-workshop",
        body: "Live comment works with <tag>escaped</tag> HTML.",
      },
    });
    assert.equal(postComment.status, 201);

    const pubArticleRes = await worker.fetch(
      new Request(`${ORIGIN}/u/${bobHandle}/bob-workshop/p/hello-workshop`, { method: "GET" }),
      envWithBetaVault,
    );
    assert.equal(pubArticleRes.status, 200);
    const pubArticleHtml = await pubArticleRes.text();
    assert.ok(pubArticleHtml.includes('type="application/rss+xml"'));
    assert.ok(pubArticleHtml.includes("EdgeTester"));
    assert.ok(pubArticleHtml.includes("Live comment works with &lt;tag&gt;escaped&lt;/tag&gt; HTML."));

    const metricsGuest = await callJson(env, ORIGIN, "/api/admin/metrics", { method: "GET" });
    assert.equal(metricsGuest.status, 401);
    const metricsNonSuper = await callJson(env, ORIGIN, "/api/admin/metrics", {
      method: "GET",
      cookie: bobCookie,
    });
    assert.equal(metricsNonSuper.status, 403);

    const adaId = regVerify.json.user.id;
    await env.DB.prepare("UPDATE users SET role = 'super_admin' WHERE id = ?")
      .bind(adaId)
      .run();
    const metricsOk = await callJson(env, ORIGIN, "/api/admin/metrics?window=24h", {
      method: "GET",
      cookie: adaCookie,
    });
    assert.equal(metricsOk.status, 200);
    assert.ok(metricsOk.json.totals && typeof metricsOk.json.totals.requests === "number");

    const logsOk = await callJson(env, ORIGIN, "/api/admin/logs?window=24h&limit=20", {
      method: "GET",
      cookie: adaCookie,
    });
    assert.equal(logsOk.status, 200);
    assert.ok(Array.isArray(logsOk.json.logs));

    // Direct user image upload & human voiceover endpoints (Zero AI)
    const mediaObjects = new Map();
    const envWithMediaR2 = {
      ...envWithBetaVault,
      SITE_ASSETS: {
        async put(key, value, opts = {}) {
          const bytes =
            value instanceof Uint8Array
              ? new Uint8Array(value)
              : new Uint8Array(await new Response(value).arrayBuffer());
          mediaObjects.set(key, { bytes, httpMetadata: opts.httpMetadata || {} });
          return { key, size: bytes.byteLength };
        },
        async get(key) {
          const entry = mediaObjects.get(key);
          if (!entry) return null;
          return {
            key,
            size: entry.bytes.byteLength,
            httpMetadata: entry.httpMetadata,
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(entry.bytes);
                controller.close();
              },
            }),
          };
        },
        async delete(key) {
          mediaObjects.delete(key);
        },
      },
    };

    const samplePng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    const pngForm = new FormData();
    pngForm.append("file", new Blob([samplePng], { type: "image/png" }), "headshot.png");
    pngForm.append("assetKind", "attachment");
    pngForm.append("source", "webcam");
    const upImgRes = await worker.fetch(
      new Request(`${ORIGIN}/api/sites/bob-workshop/assets`, {
        method: "POST",
        headers: { origin: ORIGIN, cookie: bobCookie },
        body: pngForm,
      }),
      envWithMediaR2,
    );
    assert.equal(upImgRes.status, 201);
    const upImgJson = await upImgRes.json();
    assert.equal(upImgJson.ok, true);
    assert.equal(upImgJson.asset.provider, "webcam");
    assert.equal(upImgJson.asset.mimeType, "image/png");

    const servedImgRes = await worker.fetch(
      new Request(`${ORIGIN}${upImgJson.asset.url}`, { method: "GET" }),
      envWithMediaR2,
    );
    assert.equal(servedImgRes.status, 200);
    assert.equal(servedImgRes.headers.get("content-type"), "image/png");
    assert.equal(servedImgRes.headers.get("x-content-type-options"), "nosniff");

    const badSvgForm = new FormData();
    badSvgForm.append(
      "file",
      new Blob([Buffer.from("<svg onload=alert(1)>", "utf8")], { type: "image/png" }),
      "fake.png",
    );
    const badImgRes = await worker.fetch(
      new Request(`${ORIGIN}/api/sites/bob-workshop/assets`, {
        method: "POST",
        headers: { origin: ORIGIN, cookie: bobCookie },
        body: badSvgForm,
      }),
      envWithMediaR2,
    );
    assert.equal(badImgRes.status, 422);

    // Valid 44-byte RIFF/WAVE human voiceover upload, list, serve, delete
    const wavHeader = Buffer.alloc(52);
    wavHeader.write("RIFF", 0, "ascii");
    wavHeader.writeUInt32LE(44, 4);
    wavHeader.write("WAVE", 8, "ascii");
    wavHeader.write("fmt ", 12, "ascii");
    wavHeader.writeUInt32LE(16, 16);
    wavHeader.writeUInt16LE(1, 20);
    wavHeader.writeUInt16LE(1, 22);
    wavHeader.writeUInt32LE(24000, 24);
    wavHeader.writeUInt32LE(48000, 28);
    wavHeader.writeUInt16LE(2, 32);
    wavHeader.writeUInt16LE(16, 34);
    wavHeader.write("data", 36, "ascii");
    wavHeader.writeUInt32LE(8, 40);

    const voForm = new FormData();
    voForm.append("file", new Blob([wavHeader], { type: "audio/wav" }), "intro.wav");
    voForm.append("clipHash", "b".repeat(64));
    voForm.append("textHash", "c".repeat(64));
    voForm.append("targetLabel", "Site Intro");
    const upVoRes = await worker.fetch(
      new Request(`${ORIGIN}/api/sites/bob-workshop/voiceovers`, {
        method: "POST",
        headers: { origin: ORIGIN, cookie: bobCookie },
        body: voForm,
      }),
      envWithMediaR2,
    );
    assert.equal(upVoRes.status, 201);
    const upVoJson = await upVoRes.json();
    assert.equal(upVoJson.ok, true);
    assert.equal(upVoJson.voiceover.mimeType, "audio/wav");

    const badVoForm = new FormData();
    badVoForm.append(
      "file",
      new Blob([Buffer.from("<script>alert(1)</script>", "utf8")], { type: "audio/wav" }),
      "fake.wav",
    );
    const badVoRes = await worker.fetch(
      new Request(`${ORIGIN}/api/sites/bob-workshop/voiceovers`, {
        method: "POST",
        headers: { origin: ORIGIN, cookie: bobCookie },
        body: badVoForm,
      }),
      envWithMediaR2,
    );
    assert.equal(badVoRes.status, 422);

    const listVoRes = await callJson(envWithMediaR2, ORIGIN, "/api/sites/bob-workshop/voiceovers", {
      method: "GET",
      cookie: bobCookie,
    });
    assert.equal(listVoRes.status, 200);
    assert.equal(listVoRes.json.voiceovers.length, 1);

    const serveVoRes = await worker.fetch(
      new Request(`${ORIGIN}${upVoJson.voiceover.url}`, { method: "GET" }),
      envWithMediaR2,
    );
    assert.equal(serveVoRes.status, 200);
    assert.equal(serveVoRes.headers.get("content-type"), "audio/wav");

    const delVoRes = await callJson(
      envWithMediaR2,
      ORIGIN,
      `/api/sites/bob-workshop/voiceovers/${upVoJson.voiceover.id}`,
      {
        method: "DELETE",
        cookie: bobCookie,
        headers: { origin: ORIGIN },
      },
    );
    assert.equal(delVoRes.status, 200);
    assert.equal(delVoRes.json.deletedVoiceoverId, upVoJson.voiceover.id);

    await env.DB.prepare("UPDATE users SET role = 'user' WHERE id = ?")
      .bind(adaId)
      .run();
  }

  // /assets/voice/* R2 CDN route & traversal validation
  {
    const retiredTtsRes = await worker.fetch(new Request(`${ORIGIN}/api/ai/tts`, { method: "POST" }), env);
    assert.equal(retiredTtsRes.status, 404, "POST /api/ai/tts must be retired (404)");
  }

  // -------------------------------------------------------------------------
  // Track 6: Trust-Tiers, CoW Forks, Xanadu Transclusion, Stage-Path,
  // Patch Inbox & 5-Part Merge Gate, Voiceover Packs, & Moderation
  // -------------------------------------------------------------------------
  {
    const track6Media = new Map();
    const track6R2 = {
      async put(key, value, opts = {}) {
        const bytes =
          value instanceof Uint8Array
            ? new Uint8Array(value)
            : new Uint8Array(await new Response(value).arrayBuffer());
        track6Media.set(key, { bytes, httpMetadata: opts.httpMetadata || {} });
        return { key, size: bytes.byteLength };
      },
      async get(key) {
        const entry = track6Media.get(key);
        if (!entry) return null;
        return {
          key,
          size: entry.bytes.byteLength,
          httpMetadata: entry.httpMetadata,
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(entry.bytes);
              controller.close();
            },
          }),
        };
      },
      async delete(key) {
        track6Media.delete(key);
      },
    };

    const track6Env = {
      DB: createD1Shim(schemaSql),
      SITE_ASSETS: track6R2,
      WEBAUTHN_ORIGIN: ORIGIN,
      WEBAUTHN_RP_ID: RP_ID,
      ADMIN_HANDLES: "t6_admin",
      EMAIL_PROVIDER: "console",
      ALLOW_CONSOLE_EMAIL: "true",
      EMAIL_HASH_PEPPER: "lsl-t6-pepper-0000000000000001",
      BYOK_MASTER_KEY: "lsl-t6-master-00000000000000001",
      EMAIL_VERIFICATION_REQUIRED: "false",
    };

    async function registerTrack6User(handle, displayName, email = null) {
      const auth = createVirtualAuthenticator(0);
      let emailVerificationToken;
      if (email) {
        const startRes = await callJson(track6Env, ORIGIN, "/api/auth/email/register/start", {
          method: "POST",
          body: { handle, email },
        });
        assert.equal(startRes.status, 200, `email start ${handle}: ${JSON.stringify(startRes.json)}`);
        const devCode = startRes.json.devCode;
        assert.ok(devCode, "devCode expected in console email provider test mode");
        const verRes = await callJson(track6Env, ORIGIN, "/api/auth/email/register/verify", {
          method: "POST",
          body: { handle, email, code: devCode },
        });
        assert.equal(verRes.status, 200);
        emailVerificationToken = verRes.json.emailVerificationToken;
        assert.ok(emailVerificationToken);
      }

      const optsRes = await callJson(track6Env, ORIGIN, "/api/auth/register/options", {
        method: "POST",
        body: { handle, displayName, emailVerificationToken },
      });
      assert.equal(optsRes.status, 200, `reg options ${handle}`);
      const attestation = auth.createRegistrationResponse(optsRes.json.options, { origin: ORIGIN });
      const verifyRes = await callJson(track6Env, ORIGIN, "/api/auth/register/verify", {
        method: "POST",
        body: { challengeId: optsRes.json.challengeId, response: attestation },
      });
      assert.equal(verifyRes.status, 200, `reg verify ${handle}`);
      const cookie = extractSessionCookie(verifyRes.response.headers.get("set-cookie"));
      return { auth, cookie, user: verifyRes.json.user };
    }

    async function getStepUpGrant(userCtx, scope = "account_security") {
      const opts = await callJson(track6Env, ORIGIN, "/api/auth/step-up/options", {
        method: "POST",
        cookie: userCtx.cookie,
        body: { scope },
      });
      assert.equal(opts.status, 200);
      const assertion = userCtx.auth.createAuthenticationResponse(opts.json.options, { origin: ORIGIN });
      const verify = await callJson(track6Env, ORIGIN, "/api/auth/step-up/verify", {
        method: "POST",
        cookie: userCtx.cookie,
        body: { challengeId: opts.json.challengeId, response: assertion },
      });
      assert.equal(verify.status, 200);
      return verify.json.grantToken;
    }

    // 1. Trust Tiers: open passkey signup -> Tier 1 (cannot publish public), email-verified -> Tier 2 (can publish public)
    const t1User = await registerTrack6User("tier1_ada", "Tier1 Ada");
    assert.equal(t1User.user.trustTier, 1);
    assert.equal(t1User.user.emailVerified, false);

    const t2User = await registerTrack6User("tier2_grace", "Tier2 Grace", "grace-t6@example.test");
    assert.equal(t2User.user.trustTier, 2);
    assert.equal(t2User.user.emailVerified, true);

    const adminUser = await registerTrack6User("t6_admin", "Mod Admin", "mod-t6@example.test");
    assert.equal(adminUser.user.role, "admin");

    const thirdParty = await registerTrack6User("t6_carol", "Carol Reviewer", "carol-t6@example.test");

    const baseSafeLsl = [
      '#lang lsl',
      'Title is "Xanadu Garden".',
      'A Note is a kind of thing.',
      'A Note has a text called slug and a text called title and a text called body and a boolean called published.',
      'Studio is a room at "/studio".',
      'The description of Studio is "A quiet digital garden.".',
      'GuideNote is a Note in Studio with slug "guide" and title "Garden Guide" and body "Initial **Xanadu** passage v1." and published true.',
      'GuardGate is a thing in Studio.',
      'The player starts in Studio.',
      'The player starts not authenticated.',
      'Before examining GuardGate when the player is not authenticated: refuse 401 with "Locked gate.".',
    ].join("\n");

    // Tier 1 requesting public -> 403 TRUST_TIER_REQUIRED
    const t1PubTry = await callJson(track6Env, ORIGIN, "/api/sites", {
      method: "POST",
      cookie: t1User.cookie,
      body: {
        slug: "t1-public-try",
        title: "T1 Public Try",
        world_template: "custom",
        lsl_source: baseSafeLsl,
        published: true,
        visibility: "public",
      },
    });
    assert.equal(t1PubTry.status, 403);
    assert.equal(t1PubTry.json.code, "TRUST_TIER_REQUIRED");

    // Tier 1 defaulting to unlisted -> 201, excluded from /api/sites/public
    const t1Unlisted = await callJson(track6Env, ORIGIN, "/api/sites", {
      method: "POST",
      cookie: t1User.cookie,
      body: {
        slug: "t1-unlisted",
        title: "T1 Unlisted World",
        world_template: "custom",
        lsl_source: baseSafeLsl,
        published: true,
      },
    });
    assert.equal(t1Unlisted.status, 201);
    assert.equal(t1Unlisted.json.site.visibility, "unlisted");

    // Tier 2 publishing public -> 201, appears in /api/sites/public
    const t2Public = await callJson(track6Env, ORIGIN, "/api/sites", {
      method: "POST",
      cookie: t2User.cookie,
      body: {
        slug: "grace-garden",
        title: "Grace Xanadu Garden",
        world_template: "custom",
        lsl_source: baseSafeLsl,
        published: true,
        visibility: "public",
      },
    });
    assert.equal(t2Public.status, 201);
    assert.equal(t2Public.json.site.visibility, "public");

    const publicDir = await callJson(track6Env, ORIGIN, "/api/sites/public", { method: "GET" });
    assert.equal(publicDir.status, 200);
    assert.ok(publicDir.json.sites.some((s) => s.slug === "grace-garden"));
    assert.equal(publicDir.json.sites.some((s) => s.slug === "t1-unlisted"), false);

    // 2. CoW Fork & dynamic R2 refcount preservation across parent/fork DELETE
    const samplePng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    const parentImgForm = new FormData();
    parentImgForm.append("file", new Blob([samplePng], { type: "image/png" }), "cover.png");
    parentImgForm.append("assetKind", "cover");
    const parentImgRes = await worker.fetch(
      new Request(`${ORIGIN}/api/sites/grace-garden/assets`, {
        method: "POST",
        headers: { origin: ORIGIN, cookie: t2User.cookie },
        body: parentImgForm,
      }),
      track6Env,
    );
    assert.equal(parentImgRes.status, 201);
    const parentImgJson = await parentImgRes.json();
    assert.ok(parentImgJson.asset?.id);
    const sharedObjectKey = Array.from(track6Media.keys()).find((k) => k.includes("/grace-garden/"));
    assert.ok(sharedObjectKey && track6Media.has(sharedObjectKey), "Uploaded R2 object should exist before fork");

    // Fork user site (Tier 1 requesting public fork -> 403)
    const t1ForkPubTry = await callJson(track6Env, ORIGIN, `/api/sites/${t2Public.json.site.id}/fork`, {
      method: "POST",
      cookie: t1User.cookie,
      body: { slug: "ada-pub-fork", visibility: "public" },
    });
    assert.equal(t1ForkPubTry.status, 403);
    assert.equal(t1ForkPubTry.json.code, "TRUST_TIER_REQUIRED");

    // Valid fork of user site (by site id) into unlisted CoW fork
    const userForkRes = await callJson(track6Env, ORIGIN, `/api/sites/${t2Public.json.site.id}/fork`, {
      method: "POST",
      cookie: t2User.cookie,
      body: { slug: "grace-garden-cow", visibility: "unlisted" },
    });
    assert.equal(userForkRes.status, 201);
    assert.equal(userForkRes.json.site.parentSiteId, t2Public.json.site.id);
    assert.equal(userForkRes.json.site.upstreamKind, "site");

    // Fork canonical world ("leftys-bar")
    const canonForkRes = await callJson(track6Env, ORIGIN, "/api/sites/leftys-bar/fork", {
      method: "POST",
      cookie: t2User.cookie,
      body: { slug: "grace-bar-remix", visibility: "public" },
    });
    assert.equal(canonForkRes.status, 201);
    assert.equal(canonForkRes.json.site.upstreamKind, "canonical");
    assert.equal(canonForkRes.json.site.worldTemplate, "leftys-bar");

    // Verify CoW media cloning and R2 refcount preservation on parent/fork delete
    const parentToDelete = await callJson(track6Env, ORIGIN, "/api/sites", {
      method: "POST",
      cookie: t2User.cookie,
      body: {
        slug: "cow-parent",
        title: "CoW Parent",
        world_template: "custom",
        lsl_source: baseSafeLsl,
        published: true,
        visibility: "unlisted",
      },
    });
    assert.equal(parentToDelete.status, 201);
    const cowForm = new FormData();
    cowForm.append("file", new Blob([samplePng], { type: "image/png" }), "shared.png");
    const cowUpload = await worker.fetch(
      new Request(`${ORIGIN}/api/sites/cow-parent/assets`, {
        method: "POST",
        headers: { origin: ORIGIN, cookie: t2User.cookie },
        body: cowForm,
      }),
      track6Env,
    );
    assert.equal(cowUpload.status, 201);
    const cowUploadJson = await cowUpload.json();
    assert.ok(cowUploadJson.asset?.id);
    const cowR2Key = Array.from(track6Media.keys()).find((k) => k.includes("/cow-parent/"));
    assert.ok(cowR2Key && track6Media.has(cowR2Key));

    const cowFork = await callJson(track6Env, ORIGIN, `/api/sites/${parentToDelete.json.site.id}/fork`, {
      method: "POST",
      cookie: t1User.cookie,
      body: { slug: "cow-child-fork" },
    });
    assert.equal(cowFork.status, 201);

    // Delete parent: R2 object MUST survive because cow-child-fork references it in site_media
    const delParent = await callJson(track6Env, ORIGIN, "/api/sites/cow-parent", {
      method: "DELETE",
      cookie: t2User.cookie,
    });
    assert.equal(delParent.status, 200);
    assert.equal(delParent.json.deletedAssetsCount, 0);
    assert.ok(track6Media.has(cowR2Key), "R2 blob must be preserved while CoW fork still references it");

    // Delete fork: refcount hits 0 -> R2 blob is now deleted
    const delFork = await callJson(track6Env, ORIGIN, "/api/sites/cow-child-fork", {
      method: "DELETE",
      cookie: t1User.cookie,
    });
    assert.equal(delFork.status, 200);
    assert.ok(delFork.json.deletedAssetsCount >= 1);
    assert.equal(track6Media.has(cowR2Key), false, "R2 blob should be deleted after last CoW consumer is deleted");

    // 3. Patch Inbox (5 patch_kinds + 5-part merge gate pass/reject + rollback + Git PR export)
    const v2SafeLsl = [
      '#lang lsl',
      'Title is "Xanadu Garden".',
      'A Note is a kind of thing.',
      'A Note has a text called slug and a text called title and a text called body and a boolean called published.',
      'Studio is a room at "/studio".',
      'The description of Studio is "A quiet digital garden v2.".',
      'GuideNote is a Note in Studio with slug "guide" and title "Garden Guide" and body "Updated Xanadu passage v2." and published true.',
      'GuardGate is a thing in Studio.',
      'The player starts in Studio.',
      'The player starts not authenticated.',
      'Before examining GuardGate when the player is not authenticated: refuse 401 with "Locked gate.".',
    ].join("\n");

    // Submit valid lsl_diff patch from t1User against grace-garden
    const pLslGood = await callJson(track6Env, ORIGIN, "/api/sites/grace-garden/patches", {
      method: "POST",
      cookie: t1User.cookie,
      body: {
        patch_kind: "lsl_diff",
        title: "Update guide to v2",
        summary: "Adds v2 wording",
        base_version: 1,
        lsl_patch_source: v2SafeLsl,
      },
    });
    assert.equal(pLslGood.status, 201);
    assert.equal(pLslGood.json.patch.patchKind, "lsl_diff");

    // Author can list own patch; unrelated thirdParty gets 403; owner can export & list ?format=git-pr
    const authorInbox = await callJson(track6Env, ORIGIN, "/api/sites/grace-garden/patches", {
      method: "GET",
      cookie: t1User.cookie,
    });
    assert.equal(authorInbox.status, 200);
    assert.equal(authorInbox.json.patches.length, 1);

    const thirdPartyInbox = await callJson(track6Env, ORIGIN, "/api/sites/grace-garden/patches", {
      method: "GET",
      cookie: thirdParty.cookie,
    });
    assert.equal(thirdPartyInbox.status, 403);

    const ownerGitPrList = await callJson(track6Env, ORIGIN, "/api/sites/grace-garden/patches?format=git-pr", {
      method: "GET",
      cookie: t2User.cookie,
    });
    assert.equal(ownerGitPrList.status, 200);
    assert.ok(ownerGitPrList.json.patches[0].prExport.unified_diff.includes("-GuideNote is a Note"));
    assert.ok(ownerGitPrList.json.patches[0].prExport.unified_diff.includes("+GuideNote is a Note"));

    // Oversized patch payload (> 256 KB) -> 413
    const oversizedPatch = await callJson(track6Env, ORIGIN, "/api/sites/grace-garden/patches", {
      method: "POST",
      cookie: t1User.cookie,
      body: {
        patch_kind: "lsl_diff",
        title: "Oversized",
        lsl_patch_source: `${baseSafeLsl}\n# ${"x".repeat(265 * 1024)}`,
      },
    });
    assert.equal(oversizedPatch.status, 413);

    // Other 4 valid patch_kind creations on grace-garden
    const wavPatchHeader = Buffer.alloc(52);
    wavPatchHeader.write("RIFF", 0, "ascii");
    wavPatchHeader.writeUInt32LE(44, 4);
    wavPatchHeader.write("WAVE", 8, "ascii");
    wavPatchHeader.write("fmt ", 12, "ascii");
    wavPatchHeader.writeUInt32LE(16, 16);
    wavPatchHeader.writeUInt16LE(1, 20);
    wavPatchHeader.writeUInt16LE(1, 22);
    wavPatchHeader.writeUInt32LE(24000, 24);
    wavPatchHeader.writeUInt32LE(48000, 28);
    wavPatchHeader.writeUInt16LE(2, 32);
    wavPatchHeader.writeUInt16LE(16, 34);
    wavPatchHeader.write("data", 36, "ascii");
    wavPatchHeader.writeUInt32LE(8, 40);

    for (const [kind, payload] of [
      ["record_upsert", { record: { id: "new-note", name: "New Note", kind: "page", properties: { slug: "new-note", title: "New Note", body: "Fresh page.", published: true } } }],
      ["voiceover_pack", { clips: [{ targetLabel: "Intro", dataB64: wavPatchHeader.toString("base64") }] }],
      ["poster_override", { imageBase64: samplePng.toString("base64") }],
      ["template_patch", { customTemplateHtml: "<main><h1>Clean Template</h1></main>" }],
    ]) {
      const pRes = await callJson(track6Env, ORIGIN, "/api/sites/grace-garden/patches", {
        method: "POST",
        cookie: t1User.cookie,
        body: { patch_kind: kind, title: `Patch ${kind}`, payload },
      });
      assert.equal(pRes.status, 201, `create ${kind}: ${JSON.stringify(pRes.json)}`);
      assert.equal(pRes.json.patch.patchKind, kind);
    }

    // 5-part merge gate rejections:
    // (a) XSS in LSL source
    const pXss = await callJson(track6Env, ORIGIN, "/api/sites/grace-garden/patches", {
      method: "POST",
      cookie: t1User.cookie,
      body: {
        patch_kind: "lsl_diff",
        title: "XSS attack",
        lsl_patch_source: `${baseSafeLsl}\n# <script>alert(1)</script>`,
      },
    });
    assert.equal(pXss.status, 201);
    const mergeXss = await callJson(track6Env, ORIGIN, `/api/sites/grace-garden/patches/${pXss.json.patch.id}/merge`, {
      method: "POST",
      cookie: t2User.cookie,
    });
    assert.equal(mergeXss.status, 422);
    assert.equal(mergeXss.json.checks.compile_and_budget.ok, false);

    // (b) <script>/SVG payload in poster_override
    const pBadSvg = await callJson(track6Env, ORIGIN, "/api/sites/grace-garden/patches", {
      method: "POST",
      cookie: t1User.cookie,
      body: {
        patch_kind: "poster_override",
        title: "SVG injection",
        payload: { svg: "<svg onload=alert(1)>", imageBase64: Buffer.from("<svg></svg>").toString("base64") },
      },
    });
    assert.equal(pBadSvg.status, 201);
    const mergeBadSvg = await callJson(track6Env, ORIGIN, `/api/sites/grace-garden/patches/${pBadSvg.json.patch.id}/merge`, {
      method: "POST",
      cookie: t2User.cookie,
    });
    assert.equal(mergeBadSvg.status, 422);
    assert.equal(mergeBadSvg.json.checks.media_integrity.ok, false);

    // (c) Guard relaxation (removes Before/Check refuse guard)
    const pGuardRelax = await callJson(track6Env, ORIGIN, "/api/sites/grace-garden/patches", {
      method: "POST",
      cookie: t1User.cookie,
      body: {
        patch_kind: "lsl_diff",
        title: "Relax guard",
        lsl_patch_source: [
          '#lang lsl',
          'Title is "Xanadu Garden".',
          'A Note is a kind of thing.',
          'A Note has a text called slug and a text called title and a text called body and a boolean called published.',
          'Studio is a room at "/studio".',
          'GuideNote is a Note in Studio with slug "guide" and title "Garden Guide" and body "Guard removed." and published true.',
          'GuardGate is a thing in Studio.',
          'The player starts in Studio.',
        ].join("\n"),
      },
    });
    assert.equal(pGuardRelax.status, 201);
    const mergeGuardRelax = await callJson(track6Env, ORIGIN, `/api/sites/grace-garden/patches/${pGuardRelax.json.patch.id}/merge`, {
      method: "POST",
      cookie: t2User.cookie,
    });
    assert.equal(mergeGuardRelax.status, 422);
    assert.equal(mergeGuardRelax.json.checks.static_policy_diff.ok, false);

    // (d) Invalid LSL syntax
    const pBadLsl = await callJson(track6Env, ORIGIN, "/api/sites/grace-garden/patches", {
      method: "POST",
      cookie: t1User.cookie,
      body: {
        patch_kind: "lsl_diff",
        title: "Broken syntax",
        lsl_patch_source: "#lang lsl\nThis is completely invalid syntax without punctuation",
      },
    });
    assert.equal(pBadLsl.status, 201);
    const mergeBadLsl = await callJson(track6Env, ORIGIN, `/api/sites/grace-garden/patches/${pBadLsl.json.patch.id}/merge`, {
      method: "POST",
      cookie: t2User.cookie,
    });
    assert.equal(mergeBadLsl.status, 422);
    assert.equal(mergeBadLsl.json.checks.compile_and_budget.ok, false);

    // Merge good lsl_diff patch (creates v2 snapshot!)
    const nonOwnerMerge = await callJson(track6Env, ORIGIN, `/api/sites/grace-garden/patches/${pLslGood.json.patch.id}/merge`, {
      method: "POST",
      cookie: t1User.cookie,
    });
    assert.equal(nonOwnerMerge.status, 403);

    const mergeGood = await callJson(track6Env, ORIGIN, `/api/sites/grace-garden/patches/${pLslGood.json.patch.id}/merge`, {
      method: "POST",
      cookie: t2User.cookie,
    });
    assert.equal(mergeGood.status, 200, `merge good: ${JSON.stringify(mergeGood.json)}`);
    assert.equal(mergeGood.json.patch.status, "merged");
    assert.equal(mergeGood.json.snapshot.version, 2);
    assert.equal(mergeGood.json.checks.compile_and_budget.ok, true);
    assert.equal(mergeGood.json.checks.waf_route_diff.usedCoreCompiler, true);

    // Canonical world patch + admin approval -> returns canonical Git PR export payload
    const pCanon = await callJson(track6Env, ORIGIN, "/api/sites/leftys-bar/patches", {
      method: "POST",
      cookie: t2User.cookie,
      body: {
        patch_kind: "record_upsert",
        title: "Fix bar menu typo",
        base_version: 1,
        payload: { record: { id: "bar-menu-note", name: "Bar Menu Note", kind: "page", properties: { slug: "bar-menu-note", title: "Bar Menu Note", body: "Menu note.", published: true } } },
      },
    });
    assert.equal(pCanon.status, 201);
    const approveCanon = await callJson(track6Env, ORIGIN, `/api/sites/leftys-bar/patches/${pCanon.json.patch.id}/merge`, {
      method: "POST",
      cookie: adminUser.cookie,
    });
    assert.equal(approveCanon.status, 200, `canon merge: ${JSON.stringify(approveCanon.json)}`);
    assert.equal(approveCanon.json.patch.status, "approved");
    assert.equal(approveCanon.json.pr_export.target_repo, "e12e/leisure-suit-laravel");
    assert.match(approveCanon.json.pr_export.target_file, /^examples\/[a-z0-9-]+\.lsl$/);
    assert.ok(approveCanon.json.pr_export.branch_suggestion);

    // 4. Xanadu Version-Pinned Transclusion (@v1, update_available, sha256 409) & Stage-Path before/after rollback & quarantine
    const trV1 = await callJson(
      track6Env,
      ORIGIN,
      "/api/sites/public/tier2_grace/grace-garden/transclude/guide?version=1",
      { method: "GET" },
    );
    assert.equal(trV1.status, 200);
    assert.equal(trV1.json.pinned_version, 1);
    assert.equal(trV1.json.latest_version, 2);
    assert.equal(trV1.json.update_available, true);
    assert.ok(trV1.json.content_markdown.includes("v1"));
    assert.match(trV1.json.sha256, /^[0-9a-f]{64}$/);

    const trBadHash = await callJson(
      track6Env,
      ORIGIN,
      `/api/sites/public/tier2_grace/grace-garden/transclude/guide?version=1&sha256=${"0".repeat(64)}`,
      { method: "GET" },
    );
    assert.equal(trBadHash.status, 409);

    const stageRes = await callJson(
      track6Env,
      ORIGIN,
      "/api/sites/public/tier2_grace/grace-garden/stage?room=%2Fstudio",
      { method: "GET" },
    );
    assert.equal(stageRes.status, 200);
    assert.equal(stageRes.json.requested_room, "/studio");
    assert.equal(stageRes.json.version, 2);

    // 1-click rollback restores v1 into v3 snapshot
    const rollbackRes = await callJson(
      track6Env,
      ORIGIN,
      `/api/sites/grace-garden/patches/${pLslGood.json.patch.id}/rollback`,
      { method: "POST", cookie: t2User.cookie },
    );
    assert.equal(rollbackRes.status, 200);
    assert.equal(rollbackRes.json.patch.status, "rolled_back");
    assert.equal(rollbackRes.json.snapshot.version, 3);
    const trLatestAfterRb = await callJson(
      track6Env,
      ORIGIN,
      "/api/sites/public/tier2_grace/grace-garden/transclude/guide",
      { method: "GET" },
    );
    assert.equal(trLatestAfterRb.status, 200);
    assert.equal(trLatestAfterRb.json.pinned_version, 3);
    assert.ok(trLatestAfterRb.json.content_markdown.includes("v1"));

    // 5. Voiceover Packs (Ogg, MP3, WAV, WebM magic bytes + >16 MB cap)
    const oggBytes = Buffer.from("OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00", "latin1");
    const mp3Bytes = Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00", "latin1");
    const webmBytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01]);

    // Tier 1 non-owner contributor rejected on voiceover packs (requires trust_tier >= 2)
    const t1VoTry = await callJson(track6Env, ORIGIN, "/api/sites/grace-garden/voiceover-packs", {
      method: "POST",
      cookie: t1User.cookie,
      body: {
        title: "T1 Blocked Pack",
        locale: "en-GB",
        clips: [{ targetLabel: "Ogg clip", dataB64: oggBytes.toString("base64") }],
      },
    });
    assert.equal(t1VoTry.status, 403);
    assert.match(t1VoTry.json.error, /Tier 2/i);

    const voPackRes = await callJson(track6Env, ORIGIN, "/api/sites/grace-garden/voiceover-packs", {
      method: "POST",
      cookie: t2User.cookie,
      body: {
        title: "Multi-Format Community Narration",
        locale: "en-GB",
        visibility: "public",
        clips: [
          { targetLabel: "Studio Intro Ogg", dataB64: oggBytes.toString("base64") },
          { targetLabel: "Guide Note MP3", dataB64: mp3Bytes.toString("base64") },
          { targetLabel: "Gate WAV", dataB64: wavPatchHeader.toString("base64") },
          { targetLabel: "Epilogue WebM", dataB64: webmBytes.toString("base64") },
        ],
      },
    });
    assert.equal(voPackRes.status, 201, `vopack create: ${JSON.stringify(voPackRes.json)}`);
    assert.equal(voPackRes.json.pack.manifest.clips.length, 4);
    assert.deepEqual(
      voPackRes.json.pack.manifest.clips.map((c) => c.mimeType),
      ["audio/ogg", "audio/mpeg", "audio/wav", "audio/webm"],
    );

    // > 16 MB voiceover pack total rejected with 413
    const hugeOgg = Buffer.alloc(16 * 1024 * 1024 + 64, 0);
    Buffer.from("OggS", "ascii").copy(hugeOgg, 0);
    const voTooBig = await callJson(track6Env, ORIGIN, "/api/sites/grace-garden/voiceover-packs", {
      method: "POST",
      cookie: t2User.cookie,
      body: {
        title: "Oversized Pack",
        clips: [{ targetLabel: "Huge Clip", dataB64: hugeOgg.toString("base64") }],
      },
    });
    assert.equal(voTooBig.status, 413);
    assert.equal(voTooBig.json.code, "VOICEOVER_PACK_TOO_LARGE");

    // 6. Moderation Reports + Admin Step-Up Quarantine (451 tombstone) & Trust-Tier Promotion
    const reportRes = await callJson(track6Env, ORIGIN, "/api/reports", {
      method: "POST",
      cookie: t1User.cookie,
      body: {
        target_type: "site",
        target_id: t2Public.json.site.id,
        reason: "spam",
        details: "Automated QA quarantine check",
      },
    });
    assert.equal(reportRes.status, 201);
    assert.equal(reportRes.json.report.status, "open");

    // Non-admin quarantine -> 403
    const nonAdminQuar = await callJson(track6Env, ORIGIN, "/api/admin/quarantine", {
      method: "POST",
      cookie: t2User.cookie,
      body: { target_type: "site", target_id: t2Public.json.site.id, quarantined: true, reason: "test" },
    });
    assert.equal(nonAdminQuar.status, 403);

    // Admin without step-up -> 403 STEP_UP_REQUIRED
    const adminNoStep = await callJson(track6Env, ORIGIN, "/api/admin/quarantine", {
      method: "POST",
      cookie: adminUser.cookie,
      body: { target_type: "site", target_id: t2Public.json.site.id, quarantined: true, reason: "test" },
    });
    assert.equal(adminNoStep.status, 403);
    assert.equal(adminNoStep.json.code, "STEP_UP_REQUIRED");

    // Admin with step-up -> 200 quarantined + transclude/stage return 451 tombstone
    const grantQuar = await getStepUpGrant(adminUser, "account_security");
    const adminQuarOk = await callJson(track6Env, ORIGIN, "/api/admin/quarantine", {
      method: "POST",
      cookie: adminUser.cookie,
      headers: { "x-lsl-stepup": grantQuar },
      body: { target_type: "site", target_id: t2Public.json.site.id, quarantined: true, reason: "Policy violation" },
    });
    assert.equal(adminQuarOk.status, 200);
    assert.equal(adminQuarOk.json.quarantined, true);

    const trQuar = await callJson(
      track6Env,
      ORIGIN,
      "/api/sites/public/tier2_grace/grace-garden/transclude/guide",
      { method: "GET" },
    );
    assert.equal(trQuar.status, 451);
    assert.equal(trQuar.json.quarantined, true);

    const stageQuar = await callJson(
      track6Env,
      ORIGIN,
      "/api/sites/public/tier2_grace/grace-garden/stage",
      { method: "GET" },
    );
    assert.equal(stageQuar.status, 451);
    assert.equal(stageQuar.json.quarantined, true);

    // Admin promotes t1User to Tier 2 with step-up -> t1User can now publish public
    const grantTier = await getStepUpGrant(adminUser, "account_security");
    const promoteRes = await callJson(track6Env, ORIGIN, `/api/admin/users/${t1User.user.id}/trust-tier`, {
      method: "POST",
      cookie: adminUser.cookie,
      headers: { "x-lsl-stepup": grantTier },
      body: { trust_tier: 2, reason: "Verified contributor" },
    });
    assert.equal(promoteRes.status, 200);
    assert.equal(promoteRes.json.user.trustTier, 2);
  }

  // 13. Zero-JS Edge Storefront (/shop/*) SSR, PRG Cart/Checkout, Cookies & WAF
  {
    const { NO_JS_CSP_HEADER } = await import("../adapters/edge/cloudflare/src/edge/security.js");
    const shopDb = createD1Shim(schemaSql);
    const shopEnv = {
      DB: shopDb,
      SESSION_SECRET: "edge-shop-test-session-secret-0001",
      ASSETS: env.ASSETS,
    };

    const jar = new Map();
    const applySetCookies = (response) => {
      const list =
        typeof response.headers.getSetCookie === "function"
          ? response.headers.getSetCookie()
          : response.headers.get("set-cookie")
            ? [response.headers.get("set-cookie")]
            : [];
      for (const raw of list) {
        const firstSemi = raw.indexOf(";");
        const kv = firstSemi >= 0 ? raw.slice(0, firstSemi) : raw;
        const eqIdx = kv.indexOf("=");
        if (eqIdx <= 0) continue;
        const name = kv.slice(0, eqIdx).trim();
        const val = kv.slice(eqIdx + 1).trim();
        if (/max-age=0\b/i.test(raw) || val === "") {
          jar.delete(name);
        } else {
          jar.set(name, val);
        }
      }
      return list;
    };
    const jarHeader = () =>
      Array.from(jar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");

    const shopFetch = async (pathname, { method = "GET", form = null, headers = {}, useJar = true } = {}) => {
      const reqHeaders = new Headers(headers);
      if (useJar && jar.size > 0 && !reqHeaders.has("cookie")) {
        reqHeaders.set("cookie", jarHeader());
      }
      let body;
      if (form !== null) {
        reqHeaders.set("content-type", "application/x-www-form-urlencoded");
        body = new URLSearchParams(form).toString();
      }
      const res = await worker.fetch(
        new Request(`${ORIGIN}${pathname}`, { method, headers: reqHeaders, body }),
        shopEnv,
      );
      const setCookies = useJar ? applySetCookies(res) : [];
      const text = await res.text();
      return { res, status: res.status, text, setCookies };
    };

    const assertZeroJsHtml = (resObj, label) => {
      assert.match(resObj.res.headers.get("content-type") || "", /text\/html/i, `${label}: content-type`);
      assert.equal(resObj.res.headers.get("content-security-policy"), NO_JS_CSP_HEADER, `${label}: NO_JS_CSP_HEADER`);
      assert.match(NO_JS_CSP_HEADER, /script-src 'none'/, `${label}: script-src none`);
      assert.doesNotMatch(resObj.text, /<script\b/i, `${label}: 0 script tags`);
      assert.doesNotMatch(resObj.text, /<[^>]*\son[a-z]+\s*=/i, `${label}: 0 inline handlers`);
      assert.doesNotMatch(resObj.text, /\b(?:tal|metal):[a-z-]+/i, `${label}: no unrendered TAL/METAL`);
    };

    // GET routes return 200 HTML with 0 <script> tags and NO_JS_CSP_HEADER
    for (const [route, needle] of [
      ["/shop", "Canvas Zipper Tool Bag"],
      ["/shop/", "1024 SKUs"],
      ["/shop/catalog", "Drawing Accessories"],
      ["/shop/products/drawing-accessories", "Canvas Zipper Tool Bag"],
      ["/shop/products/drawing-accessories/canvas-zipper-tool-bag", "Related Parts"],
      ["/shop/products/camera-bags/professional-makeup-artist-case", "Professional Makeup Artist Case"],
      ["/shop/search?q=zipper", "Canvas Zipper Tool Bag"],
      ["/shop/order", "Your workgroup requisition cart is empty"],
      ["/shop/order-history", "No purchase orders recorded"],
      ["/shop/wishlist", "No parts saved"],
      ["/shop/account", "Save Workgroup Defaults"],
      ["/shop/analytics", "NSFW-LSL (d457e73, br)"],
      ["/shop/architecture", "Remix 3 (Node 24, PAGE_CACHE=0)"],
    ]) {
      const pageRes = await shopFetch(route);
      assert.equal(pageRes.status, 200, `GET ${route} expected 200, got ${pageRes.status}`);
      assertZeroJsHtml(pageRes, `GET ${route}`);
      assert.ok(pageRes.text.includes(needle), `GET ${route} missing '${needle}'`);
    }

    // Verify 4-store benchmark table & /assets/nsfw/img/*.webp thumbnails
    const homeRes = await shopFetch("/shop");
    assert.ok(homeRes.text.includes("/assets/nsfw/img/d725b9120eb2e3145cc954a2087a66e1.webp"));
    assert.ok(homeRes.text.includes('class="wfw-brand-mark"'));
    assert.ok(homeRes.text.includes('class="wfw-panel wfw-splash"'));
    assert.ok(homeRes.text.includes("Dismiss Intro"));
    assert.equal(homeRes.text.includes("Reset Intro"), false);

    const benchRes = await shopFetch("/shop/analytics");
    for (const storeName of [
      "NSFW-LSL (d457e73, br)",
      "datastar-js (Bun + Hono)",
      "data-faster-go (Go 1.25 + templ)",
      "Remix 3 (Node 24, PAGE_CACHE=0)",
    ]) {
      assert.ok(benchRes.text.includes(storeName), `Missing benchmark row: ${storeName}`);
    }

    // 404 HTML on unknown category/SKU
    const missingCat = await shopFetch("/shop/products/nonexistent-cat-999");
    assert.equal(missingCat.status, 404);
    assertZeroJsHtml(missingCat, "404 unknown category");
    const missingSku = await shopFetch("/shop/products/drawing-accessories/nonexistent-sku-999");
    assert.equal(missingSku.status, 404);
    assertZeroJsHtml(missingSku, "404 unknown SKU");

    // Splash dismiss & reset cookie flow
    const dismissRes = await shopFetch("/shop/splash/dismiss", {
      method: "POST",
      headers: { origin: ORIGIN },
      form: { returnTo: "/shop" },
    });
    assert.equal(dismissRes.status, 303);
    assert.equal(dismissRes.res.headers.get("location"), "/shop");
    assert.equal(jar.get("lsl_shop_splash_seen"), "1");
    assert.ok(dismissRes.setCookies.some((c) => /HttpOnly/i.test(c) && /Path=\/shop/i.test(c) && /SameSite=Lax/i.test(c)));

    const afterDismiss = await shopFetch("/shop");
    assert.equal(afterDismiss.status, 200);
    assert.equal(afterDismiss.text.includes('class="wfw-panel wfw-splash"'), false);
    assert.ok(afterDismiss.text.includes("Reset Intro"));

    const resetRes = await shopFetch("/shop/splash/reset", {
      method: "POST",
      headers: { origin: ORIGIN },
      form: { returnTo: "/shop" },
    });
    assert.equal(resetRes.status, 303);
    assert.equal(jar.has("lsl_shop_splash_seen"), false);

    const afterReset = await shopFetch("/shop");
    assert.ok(afterReset.text.includes('class="wfw-panel wfw-splash"'));

    // Theme toggle cookie
    const themeRes = await shopFetch("/shop/theme", {
      method: "POST",
      headers: { origin: ORIGIN },
      form: { theme: "contrast", returnTo: "/shop" },
    });
    assert.equal(themeRes.status, 303);
    const contrastHome = await shopFetch("/shop");
    assert.ok(contrastHome.text.includes('data-theme="contrast"'));

    // Cart PRG flow -> Checkout -> Order Ledger
    const addRes = await shopFetch("/shop/cart/add/canvas-zipper-tool-bag", {
      method: "POST",
      headers: { origin: ORIGIN },
      form: { qty: "2", returnTo: "/shop/order" },
    });
    assert.equal(addRes.status, 303);
    assert.equal(addRes.res.headers.get("location"), "/shop/order");

    const orderCart1 = await shopFetch("/shop/order");
    assert.equal(orderCart1.status, 200);
    assertZeroJsHtml(orderCart1, "GET /shop/order");
    assert.ok(orderCart1.text.includes("Canvas Zipper Tool Bag"));
    assert.ok(orderCart1.text.includes("$29.98"));

    const incRes = await shopFetch("/shop/cart/increase/canvas-zipper-tool-bag", {
      method: "POST",
      headers: { origin: ORIGIN },
      form: { returnTo: "/shop/order" },
    });
    assert.equal(incRes.status, 303);
    assert.ok((await shopFetch("/shop/order")).text.includes("$44.97"));

    const decRes = await shopFetch("/shop/cart/decrease/canvas-zipper-tool-bag", {
      method: "POST",
      headers: { origin: ORIGIN },
      form: { returnTo: "/shop/order" },
    });
    assert.equal(decRes.status, 303);
    assert.ok((await shopFetch("/shop/order")).text.includes("$29.98"));

    const updRes = await shopFetch("/shop/cart/update/canvas-zipper-tool-bag", {
      method: "POST",
      headers: { origin: ORIGIN },
      form: { qty: "3", returnTo: "/shop/order" },
    });
    assert.equal(updRes.status, 303);
    assert.ok((await shopFetch("/shop/order")).text.includes("$44.97"));

    const checkoutRes = await shopFetch("/shop/checkout", {
      method: "POST",
      headers: { origin: ORIGIN },
      form: { costCenter: "ENG-42", note: "Edge test" },
    });
    assert.equal(checkoutRes.status, 303);
    assert.equal(checkoutRes.res.headers.get("location"), "/shop/order-history");
    assert.equal(jar.has("lsl_shop_cart"), false);

    const historyRes = await shopFetch("/shop/order-history");
    assert.equal(historyRes.status, 200);
    assertZeroJsHtml(historyRes, "GET /shop/order-history");
    assert.match(historyRes.text, /PO-\d{14}-[A-F0-9]{6}/);
    assert.ok(historyRes.text.includes("ENG-42"));
    assert.ok(historyRes.text.includes("$44.97"));

    // Wishlist & Account update PRG (both :slug and slugless /shop/wishlist/toggle)
    const wishToggle = await shopFetch("/shop/wishlist/toggle/canvas-zipper-tool-bag", {
      method: "POST",
      headers: { origin: ORIGIN },
      form: { returnTo: "/shop/wishlist" },
    });
    assert.equal(wishToggle.status, 303);
    const wishPage = await shopFetch("/shop/wishlist");
    assertZeroJsHtml(wishPage, "GET /shop/wishlist after toggle/:slug");
    assert.ok(wishPage.text.includes("Canvas Zipper Tool Bag"));

    const wishSluglessAdd = await shopFetch("/shop/wishlist/toggle", {
      method: "POST",
      headers: { origin: ORIGIN },
      form: { slug: ".professional-makeup-artist-case", returnTo: "/shop/wishlist" },
    });
    assert.equal(wishSluglessAdd.status, 303);
    assert.equal(wishSluglessAdd.res.headers.get("location"), "/shop/wishlist");
    const wishPageAfterSlugless = await shopFetch("/shop/wishlist");
    assertZeroJsHtml(wishPageAfterSlugless, "GET /shop/wishlist after slugless toggle");
    assert.ok(wishPageAfterSlugless.text.includes("Professional Makeup Artist Case"));

    const acctUpd = await shopFetch("/shop/account/update", {
      method: "POST",
      headers: { origin: ORIGIN },
      form: { displayName: "Ada", costCenter: "LAB-07", returnTo: "/shop/account" },
    });
    assert.equal(acctUpd.status, 303);
    const acctPage = await shopFetch("/shop/account");
    assertZeroJsHtml(acctPage, "GET /shop/account");
    assert.ok(acctPage.text.includes('value="Ada"'));
    assert.ok(acctPage.text.includes('value="LAB-07"'));

    // Tampered signed cookie fails closed
    const tamperedCookie = `lsl_shop_cart=${jar.get("lsl_shop_orders") || "v1.bad.sig"}`;
    const tamperedOrderView = await shopFetch("/shop/order", {
      useJar: false,
      headers: { cookie: `${tamperedCookie}; lsl_shop_orders=v1.eyJhIjoxfQ.invalidsig` },
    });
    assert.equal(tamperedOrderView.status, 200);
    assert.ok(tamperedOrderView.text.includes("Your workgroup requisition cart is empty"));
    assert.ok(tamperedOrderView.text.includes("Requisition (0)"));

    // Open redirect returnTo rejected -> falls back to /shop
    const openRedirRes = await shopFetch("/shop/splash/dismiss", {
      method: "POST",
      headers: { origin: ORIGIN },
      form: { returnTo: "https://evil.example/phish" },
      useJar: false,
    });
    assert.equal(openRedirRes.status, 303);
    assert.equal(openRedirRes.res.headers.get("location"), "/shop");

    const protoRelRedir = await shopFetch("/shop/splash/dismiss", {
      method: "POST",
      headers: { origin: ORIGIN },
      form: { returnTo: "//evil.example/phish" },
      useJar: false,
    });
    assert.equal(protoRelRedir.status, 303);
    assert.equal(protoRelRedir.res.headers.get("location"), "/shop");

    // Cross-site POST rejected with 403
    const crossOriginPost = await shopFetch("/shop/cart/add/canvas-zipper-tool-bag", {
      method: "POST",
      headers: { origin: "https://evil.example" },
      form: { qty: "1" },
      useJar: false,
    });
    assert.equal(crossOriginPost.status, 403);

    const crossSitePost = await shopFetch("/shop/cart/add/canvas-zipper-tool-bag", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site" },
      form: { qty: "1" },
      useJar: false,
    });
    assert.equal(crossSitePost.status, 403);

    // Authenticated D1 checkout with lazy schema creation (no pre-existing shop_orders table)
    const legacyShopSql = schemaSql.slice(0, schemaSql.indexOf("CREATE TABLE IF NOT EXISTS shop_orders"));
    const lazyShopDb = createD1Shim(legacyShopSql);
    const lazyUserId = crypto.randomUUID();
    const lazySessToken = "shop-lazy-session-token-0001";
    const lazySessHash = Array.from(sha256Bytes(lazySessToken), (b) => b.toString(16).padStart(2, "0")).join("");
    await lazyShopDb.prepare("INSERT INTO users (id, handle, display_name, passkey_user_id) VALUES (?, ?, ?, ?)").bind(
      lazyUserId,
      "shop_ada",
      "Shop Ada",
      "puid-shop-ada",
    ).run();
    await lazyShopDb.prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").bind(
      crypto.randomUUID(),
      lazyUserId,
      lazySessHash,
      Date.now() + 600_000,
    ).run();

    const lazyEnv = { DB: lazyShopDb, SESSION_SECRET: "edge-shop-test-session-secret-0001", ASSETS: env.ASSETS };
    const authAdd = await worker.fetch(
      new Request(`${ORIGIN}/shop/cart/add/professional-makeup-artist-case`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          cookie: `lsl_session=${lazySessToken}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "qty=2",
      }),
      lazyEnv,
    );
    assert.equal(authAdd.status, 303);
    const authCartCookie = authAdd.headers.getSetCookie().find((c) => c.startsWith("lsl_shop_cart=")).split(";")[0];

    const authCheckout = await worker.fetch(
      new Request(`${ORIGIN}/shop/checkout`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          cookie: `lsl_session=${lazySessToken}; ${authCartCookie}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "costCenter=AUTH-D1",
      }),
      lazyEnv,
    );
    assert.equal(authCheckout.status, 303);
    assert.equal(authCheckout.headers.get("location"), "/shop/order-history");

    const d1OrderRow = await lazyShopDb
      .prepare("SELECT order_number, total_cents FROM shop_orders WHERE user_id = ?")
      .bind(lazyUserId)
      .first();
    assert.ok(d1OrderRow);
    assert.match(d1OrderRow.order_number, /^PO-/);
    assert.equal(d1OrderRow.total_cents, 4260);

    // Order history reads from D1 even without lsl_shop_orders cookie
    const authHistory = await worker.fetch(
      new Request(`${ORIGIN}/shop/order-history`, {
        headers: { cookie: `lsl_session=${lazySessToken}` },
      }),
      lazyEnv,
    );
    assert.equal(authHistory.status, 200);
    const authHistoryText = await authHistory.text();
    assert.ok(authHistoryText.includes(d1OrderRow.order_number));
    assert.ok(authHistoryText.includes("AUTH-D1"));
    assert.ok(authHistoryText.includes("$42.60"));

    // Authenticated /shop/account renders Sign Out form -> POST /shop/account/signout clears cookies & D1 session
    const authAcct = await worker.fetch(
      new Request(`${ORIGIN}/shop/account`, {
        headers: { cookie: `lsl_session=${lazySessToken}` },
      }),
      lazyEnv,
    );
    assert.equal(authAcct.status, 200);
    const authAcctText = await authAcct.text();
    assertZeroJsHtml({ res: authAcct, text: authAcctText }, "GET /shop/account authenticated");
    assert.ok(authAcctText.includes('action="/shop/account/signout"'));

    const signOutRes = await worker.fetch(
      new Request(`${ORIGIN}/shop/account/signout`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          cookie: `lsl_session=${lazySessToken}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "",
      }),
      lazyEnv,
    );
    assert.equal(signOutRes.status, 303);
    assert.equal(signOutRes.headers.get("location"), "/shop/account");
    const signOutCookies = signOutRes.headers.getSetCookie();
    assert.ok(signOutCookies.some((c) => /^lsl_session=;.*Max-Age=0/i.test(c)));
    assert.ok(signOutCookies.some((c) => /^lsl_shop_account=;.*Max-Age=0/i.test(c)));
    assert.equal(
      await lazyShopDb.prepare("SELECT id FROM sessions WHERE token_hash = ?").bind(lazySessHash).first(),
      null,
    );

    // WAF still blocks /.env with 403
    const wafProbeRes = await shopFetch("/.env", { useJar: false });
    assert.equal(wafProbeRes.status, 403);
  }

  console.log("[ok] edge worker WebAuthn, D1 shim, normalized records/revisions, interactive wiki routes, MCP tools, and security tests passed");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
