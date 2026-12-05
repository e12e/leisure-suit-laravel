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
  assert.equal(mcpWorlds.json.result.structuredContent.worlds.length, 5);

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
    const advLinkMatch = pubWikiHtml.text.match(/<a href="([^"]+)">Play in Adventure<\/a>/);
    const readLinkMatch = pubWikiHtml.text.match(/<a href="([^"]+)">Open Interactive Reader App<\/a>/);
    assert.ok(advLinkMatch && readLinkMatch, "Expected Play in Adventure and Open Interactive Reader links");
    const advUrl = new URL(advLinkMatch[1].replace(/&amp;/g, "&"), ORIGIN);
    const readUrl = new URL(readLinkMatch[1].replace(/&amp;/g, "&"), ORIGIN);
    assert.equal(advUrl.searchParams.get("site"), "@ada_lovelace/ada-manual");
    assert.equal(advUrl.searchParams.get("mode"), "adventure");
    assert.equal(readUrl.searchParams.get("site"), "@ada_lovelace/ada-manual");
    assert.equal(readUrl.searchParams.get("mode"), "browse");
    assert.ok(pubWikiHtml.text.includes("/u/ada_lovelace/ada-manual/p/rulebook-lifecycle"));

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
  }

  console.log("[ok] edge worker WebAuthn, D1 shim, normalized records/revisions, interactive wiki routes, MCP tools, and security tests passed");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
