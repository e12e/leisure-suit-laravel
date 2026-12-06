/**
 * WebAuthn Passkey Registration, Authentication, Sessions & Cookie Helpers.
 */

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { COSEALG, isoBase64URL } from "@simplewebauthn/server/helpers";
import {
  HANDLE_RE,
  checkEdgeRateLimit,
  clientIp,
  jsonResponse,
  readJsonBody,
} from "./security.js";

const RP_NAME = "Leisure Suit Laravel";
const SUPPORTED_ALGORITHMS = [COSEALG.ES256, COSEALG.EdDSA, COSEALG.RS256];
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_SECONDS = 604800;
const SESSION_COOKIE_NAME = "lsl_session";
const STEP_UP_TTL_MS = 120 * 1000;
const STEP_UP_TTL_SECONDS = 120;
const STEP_UP_COOKIE_NAME = "lsl_stepup";
export const STEP_UP_SCOPES = new Set(["vault_write", "deploy", "ai_generate"]);
export const DEFAULT_MAX_TOTAL_USERS = 200;
export const DEFAULT_MAX_ACTIVE_CHALLENGES = 1000;

function positiveLimit(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export async function pruneAndCheckChallengeQuota(env) {
  const now = Date.now();
  const maxActive = positiveLimit(env?.MAX_ACTIVE_CHALLENGES, DEFAULT_MAX_ACTIVE_CHALLENGES);
  await env.DB.prepare(
    "DELETE FROM auth_challenges WHERE id IN (SELECT id FROM auth_challenges WHERE expires_at <= ? LIMIT 100)",
  )
    .bind(now)
    .run();
  const activeRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM auth_challenges WHERE consumed_at IS NULL AND expires_at > ?",
  )
    .bind(now)
    .first();
  if (Number(activeRow?.cnt || 0) >= maxActive) {
    return jsonResponse(
      { ok: false, status: 429, code: "CHALLENGE_QUOTA_EXCEEDED", error: "Too many active auth challenges." },
      429,
      { "Retry-After": "60" },
    );
  }
  return null;
}

const ensuredTrackCDbs = new WeakSet();

async function runDbStatements(db, statements) {
  if (typeof db.batch === "function") {
    await db.batch(statements);
    return;
  }
  for (const stmt of statements) {
    await stmt.run();
  }
}

export async function ensureTrackCSchema(db) {
  if (!db || typeof db.prepare !== "function" || ensuredTrackCDbs.has(db)) {
    return;
  }

  let challengesRow = null;
  try {
    challengesRow = await db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'auth_challenges'")
      .first();
  } catch {
    challengesRow = null;
  }

  if (challengesRow && typeof challengesRow.sql === "string" && !challengesRow.sql.includes("'step_up'")) {
    const migrationSqls = [
      "DROP TABLE IF EXISTS auth_challenges__trackc_mig",
      `CREATE TABLE auth_challenges__trackc_mig (
        id TEXT PRIMARY KEY,
        challenge TEXT NOT NULL UNIQUE,
        ceremony TEXT NOT NULL CHECK (ceremony IN ('registration', 'authentication', 'step_up')),
        user_id TEXT,
        handle TEXT,
        display_name TEXT,
        passkey_user_id TEXT,
        expected_uv TEXT NOT NULL DEFAULT 'preferred' CHECK (expected_uv IN ('required', 'preferred', 'discouraged')),
        expires_at INTEGER NOT NULL,
        consumed_at INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `INSERT INTO auth_challenges__trackc_mig (
        id, challenge, ceremony, user_id, handle, display_name, passkey_user_id, expected_uv, expires_at, consumed_at, created_at
      )
      SELECT id, challenge, ceremony, user_id, handle, display_name, passkey_user_id, expected_uv, expires_at, consumed_at, created_at
      FROM auth_challenges`,
      "DROP TABLE auth_challenges",
      "ALTER TABLE auth_challenges__trackc_mig RENAME TO auth_challenges",
      "CREATE INDEX IF NOT EXISTS idx_auth_challenges_expires ON auth_challenges(expires_at)",
    ];
    for (const sql of migrationSqls) {
      await db.prepare(sql).run();
    }
  }

  const tableDdls = [
    `CREATE TABLE IF NOT EXISTS user_secrets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL CHECK (provider IN (
        'gemini',
        'openrouter',
        'cloudflare_pages',
        'github_pages',
        'neocities'
      )),
      scheme TEXT NOT NULL DEFAULT 'worker-hkdf-v1' CHECK (scheme IN ('worker-hkdf-v1', 'webauthn-prf-v1')),
      bound_credential_id TEXT NOT NULL REFERENCES passkey_credentials(id) ON DELETE CASCADE,
      key_version INTEGER NOT NULL DEFAULT 1,
      iv_b64 TEXT NOT NULL,
      ciphertext_b64 TEXT NOT NULL,
      key_hint TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT,
      UNIQUE (user_id, provider)
    )`,
    `CREATE TABLE IF NOT EXISTS step_up_grants (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      credential_id TEXT NOT NULL REFERENCES passkey_credentials(id) ON DELETE CASCADE,
      scope TEXT NOT NULL CHECK (scope IN ('vault_write', 'deploy', 'ai_generate')),
      grant_hash TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL,
      consumed_at INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS site_assets (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      site_slug TEXT NOT NULL,
      room_id TEXT NOT NULL DEFAULT '',
      asset_kind TEXT NOT NULL CHECK (asset_kind IN ('plate', 'sprite', 'attachment')),
      mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/webp', 'image/jpeg')),
      byte_size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      r2_key TEXT NOT NULL UNIQUE,
      prompt_summary TEXT NOT NULL DEFAULT '',
      provider TEXT NOT NULL DEFAULT 'gemini',
      model TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS site_deployments (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      site_slug TEXT NOT NULL,
      target TEXT NOT NULL CHECK (target IN ('github_pages', 'cloudflare_pages', 'neocities')),
      destination_url TEXT NOT NULL DEFAULT '',
      external_ref TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  ];

  const indexDdls = [
    "CREATE INDEX IF NOT EXISTS idx_user_secrets_user ON user_secrets(user_id)",
    "CREATE INDEX IF NOT EXISTS idx_step_up_grants_expires ON step_up_grants(expires_at)",
    "CREATE INDEX IF NOT EXISTS idx_site_assets_owner_slug ON site_assets(owner_user_id, site_slug)",
    "CREATE INDEX IF NOT EXISTS idx_site_deployments_owner_slug ON site_deployments(owner_user_id, site_slug)",
  ];

  try {
    await runDbStatements(
      db,
      tableDdls.map((sql) => db.prepare(sql)),
    );
    await runDbStatements(
      db,
      indexDdls.map((sql) => db.prepare(sql)),
    );
  } catch {
    for (const sql of [...tableDdls, ...indexDdls]) {
      try {
        await db.prepare(sql).run();
      } catch {
        // Already exists or mock DB skipped
      }
    }
  }

  ensuredTrackCDbs.add(db);
}

function getRpContext(request, env) {
  const url = new URL(request.url);
  const rpID = String(env?.WEBAUTHN_RP_ID || url.hostname).trim();
  const expectedOrigin = String(env?.WEBAUTHN_ORIGIN || url.origin).replace(/\/+$/, "");
  return { url, rpID, expectedOrigin };
}

function buildSessionCookie(token, maxAgeSeconds = SESSION_TTL_SECONDS) {
  return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}

function buildStepUpCookie(token, maxAgeSeconds = STEP_UP_TTL_SECONDS) {
  return `${STEP_UP_COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}

export function assertSameOrigin(request, env) {
  const rawOrigin = request.headers.get("origin");
  if (!rawOrigin) return null;
  const normalizedOrigin = rawOrigin.trim().replace(/\/+$/, "");
  const { expectedOrigin } = getRpContext(request, env);
  if (normalizedOrigin !== expectedOrigin) {
    return jsonResponse(
      { ok: false, status: 403, error: "Forbidden: cross-origin request rejected." },
      403,
    );
  }
  return null;
}

function readCookie(request, name) {
  const rawCookie = request.headers.get("cookie");
  if (!rawCookie) return null;
  for (const part of rawCookie.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function parseTransports(raw) {
  if (Array.isArray(raw)) {
    return raw.filter((item) => typeof item === "string");
  }
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function extractChallengeFromResponse(response) {
  try {
    const clientDataB64 = response?.response?.clientDataJSON;
    if (typeof clientDataB64 !== "string" || !clientDataB64) return null;
    const parsed = JSON.parse(isoBase64URL.toUTF8String(clientDataB64));
    return typeof parsed?.challenge === "string" && parsed.challenge ? parsed.challenge : null;
  } catch {
    return null;
  }
}

async function createSession(env, userId) {
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = isoBase64URL.fromBuffer(tokenBytes);
  const tokenHash = await sha256Hex(token);
  const sessionId = crypto.randomUUID();
  const expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;

  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
  )
    .bind(sessionId, userId, tokenHash, expiresAt)
    .run();

  return { token, expiresAt };
}

export async function getSessionUser(request, env) {
  const token = readCookie(request, SESSION_COOKIE_NAME);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const row = await env.DB.prepare(
    "SELECT u.id, u.handle, u.display_name, u.passkey_user_id, s.id AS session_id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
  )
    .bind(tokenHash, now)
    .first();
  return row || null;
}

async function findPendingChallenge(env, { challengeId, clientChallenge, ceremony }) {
  if (typeof challengeId === "string" && challengeId.trim()) {
    const row = await env.DB.prepare(
      "SELECT id, user_id FROM auth_challenges WHERE id = ? AND ceremony = ? AND consumed_at IS NULL",
    )
      .bind(challengeId.trim(), ceremony)
      .first();
    return row || null;
  }
  if (typeof clientChallenge === "string" && clientChallenge.trim()) {
    const row = await env.DB.prepare(
      "SELECT id, user_id FROM auth_challenges WHERE challenge = ? AND ceremony = ? AND consumed_at IS NULL",
    )
      .bind(clientChallenge.trim(), ceremony)
      .first();
    return row || null;
  }
  return null;
}

async function consumeChallenge(env, { challengeId, clientChallenge, ceremony, userId = null }) {
  const now = Date.now();
  const userClause = userId ? " AND (user_id IS NULL OR user_id = ?)" : "";
  if (typeof challengeId === "string" && challengeId.trim()) {
    const args = userId
      ? [now, challengeId.trim(), ceremony, now, userId]
      : [now, challengeId.trim(), ceremony, now];
    const row = await env.DB.prepare(
      `UPDATE auth_challenges SET consumed_at = ? WHERE id = ? AND ceremony = ? AND consumed_at IS NULL AND expires_at > ?${userClause} RETURNING *`,
    )
      .bind(...args)
      .first();
    return row || null;
  }
  if (typeof clientChallenge === "string" && clientChallenge.trim()) {
    const args = userId
      ? [now, clientChallenge.trim(), ceremony, now, userId]
      : [now, clientChallenge.trim(), ceremony, now];
    const row = await env.DB.prepare(
      `UPDATE auth_challenges SET consumed_at = ? WHERE challenge = ? AND ceremony = ? AND consumed_at IS NULL AND expires_at > ?${userClause} RETURNING *`,
    )
      .bind(...args)
      .first();
    return row || null;
  }
  return null;
}

async function consumeChallengeBestEffort(env, { challengeId, clientChallenge, ceremony, userId = null }) {
  const now = Date.now();
  const userClause = userId ? " AND (user_id IS NULL OR user_id = ?)" : "";
  if (typeof challengeId === "string" && challengeId.trim()) {
    const args = userId
      ? [now, challengeId.trim(), ceremony, userId]
      : [now, challengeId.trim(), ceremony];
    await env.DB.prepare(
      `UPDATE auth_challenges SET consumed_at = ? WHERE id = ? AND ceremony = ? AND consumed_at IS NULL${userClause}`,
    )
      .bind(...args)
      .run();
    return;
  }
  if (typeof clientChallenge === "string" && clientChallenge.trim()) {
    const args = userId
      ? [now, clientChallenge.trim(), ceremony, userId]
      : [now, clientChallenge.trim(), ceremony];
    await env.DB.prepare(
      `UPDATE auth_challenges SET consumed_at = ? WHERE challenge = ? AND ceremony = ? AND consumed_at IS NULL${userClause}`,
    )
      .bind(...args)
      .run();
  }
}

export async function handleRegisterOptions(request, env) {
  const rate = await checkEdgeRateLimit(env, "RL_AUTH", `reg:${clientIp(request)}`, 60, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Too many registration requests." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }
  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }
  const handle = String(body.handle ?? "").trim().toLowerCase();
  if (!HANDLE_RE.test(handle)) {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        error: "Invalid handle. Use 2-32 lowercase letters, digits, '-' or '_', starting with alphanumeric.",
      },
      400,
    );
  }
  const rawDisplay = typeof body.displayName === "string" ? body.displayName.trim() : "";
  if (rawDisplay.length > 64) {
    return jsonResponse({ ok: false, status: 400, error: "displayName exceeds 64 characters." }, 400);
  }
  const displayName = rawDisplay || handle;

  const challengeErr = await pruneAndCheckChallengeQuota(env);
  if (challengeErr) return challengeErr;

  const sessionUser = await getSessionUser(request, env);
  const existingUser = await env.DB.prepare(
    "SELECT id, handle, display_name, passkey_user_id FROM users WHERE handle = ?",
  )
    .bind(handle)
    .first();

  let excludeCredentials = [];
  if (existingUser) {
    if (!sessionUser || sessionUser.id !== existingUser.id) {
      return jsonResponse({ ok: false, status: 409, error: "Handle is already registered." }, 409);
    }
    const credsResult = await env.DB.prepare(
      "SELECT id, transports FROM passkey_credentials WHERE user_id = ?",
    )
      .bind(existingUser.id)
      .all();
    excludeCredentials = (credsResult?.results || []).map((row) => ({
      id: row.id,
      transports: parseTransports(row.transports),
    }));
  } else {
    const maxUsers = positiveLimit(env?.MAX_TOTAL_USERS, DEFAULT_MAX_TOTAL_USERS);
    const userCountRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM users").first();
    if (Number(userCountRow?.cnt || 0) >= maxUsers) {
      return jsonResponse(
        {
          ok: false,
          status: 503,
          code: "REGISTRATION_QUOTA_REACHED",
          error: "Public registration capacity has been reached.",
        },
        503,
      );
    }
  }

  const userIDBytes = existingUser
    ? isoBase64URL.toBuffer(existingUser.passkey_user_id)
    : crypto.getRandomValues(new Uint8Array(32));
  const passkeyUserId = existingUser
    ? existingUser.passkey_user_id
    : isoBase64URL.fromBuffer(userIDBytes);

  const { rpID } = getRpContext(request, env);
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userName: handle,
    userDisplayName: displayName,
    userID: userIDBytes,
    attestationType: "none",
    excludeCredentials,
    authenticatorSelection: {
      residentKey: "required",
      requireResidentKey: true,
      userVerification: "preferred",
    },
    supportedAlgorithmIDs: SUPPORTED_ALGORITHMS,
  });

  const challengeId = crypto.randomUUID();
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;
  await env.DB.prepare(
    "INSERT INTO auth_challenges (id, challenge, ceremony, user_id, handle, display_name, passkey_user_id, expected_uv, expires_at) VALUES (?, ?, 'registration', ?, ?, ?, ?, 'preferred', ?)",
  )
    .bind(
      challengeId,
      options.challenge,
      existingUser ? existingUser.id : null,
      handle,
      displayName,
      passkeyUserId,
      expiresAt,
    )
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    rpId: rpID,
    challengeId,
    options,
  });
}

export async function handleRegisterVerify(request, env) {
  const body = await readJsonBody(request);
  if (!body || !body.response || typeof body.response !== "object") {
    return jsonResponse({ ok: false, status: 400, error: "Missing WebAuthn registration response." }, 400);
  }

  const clientChallenge = extractChallengeFromResponse(body.response);
  const ch = await consumeChallenge(env, {
    challengeId: body.challengeId,
    clientChallenge,
    ceremony: "registration",
  });
  if (!ch) {
    return jsonResponse(
      { ok: false, status: 400, error: "Invalid, expired, or already used registration challenge." },
      400,
    );
  }

  if (ch.user_id) {
    const sessionUser = await getSessionUser(request, env);
    if (!sessionUser) {
      return jsonResponse(
        { ok: false, status: 401, error: "Authentication required to add a passkey." },
        401,
      );
    }
    if (sessionUser.id !== ch.user_id) {
      return jsonResponse(
        { ok: false, status: 403, error: "Forbidden: registration challenge belongs to another user." },
        403,
      );
    }
  }

  const { rpID, expectedOrigin } = getRpContext(request, env);
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: body.response,
      expectedChallenge: ch.challenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserPresence: true,
      requireUserVerification: ch.expected_uv === "required",
      supportedAlgorithmIDs: SUPPORTED_ALGORITHMS,
    });
  } catch (err) {
    return jsonResponse(
      { ok: false, status: 400, error: err?.message || "Passkey registration verification failed." },
      400,
    );
  }

  if (!verification?.verified || !verification.registrationInfo) {
    return jsonResponse({ ok: false, status: 400, error: "Passkey registration could not be verified." }, 400);
  }

  const regInfo = verification.registrationInfo;
  const existingCred = await env.DB.prepare("SELECT id FROM passkey_credentials WHERE id = ?")
    .bind(regInfo.credential.id)
    .first();
  if (existingCred) {
    return jsonResponse({ ok: false, status: 409, error: "Credential ID is already registered." }, 409);
  }

  const existingUser = await env.DB.prepare(
    "SELECT id, handle, display_name, passkey_user_id FROM users WHERE handle = ?",
  )
    .bind(ch.handle)
    .first();

  const transports = parseTransports(
    regInfo.credential.transports || body.response?.response?.transports || [],
  );
  const credentialPublicKey = new Uint8Array(regInfo.credential.publicKey);
  const deviceType = regInfo.credentialDeviceType || "singleDevice";
  const backedUp = regInfo.credentialBackedUp ? 1 : 0;
  const aaguid = regInfo.aaguid || "00000000-0000-0000-0000-000000000000";
  const transportsJson = JSON.stringify(transports);
  const counter = Number(regInfo.credential.counter || 0);

  let userId;
  let displayName;

  if (!ch.user_id) {
    if (existingUser) {
      return jsonResponse({ ok: false, status: 409, error: "Handle is already registered." }, 409);
    }
    userId = crypto.randomUUID();
    displayName = ch.display_name || ch.handle;
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO users (id, handle, display_name, passkey_user_id) VALUES (?, ?, ?, ?)",
        ).bind(userId, ch.handle, displayName, ch.passkey_user_id),
        env.DB.prepare(
          "INSERT INTO passkey_credentials (id, user_id, passkey_user_id, credential_public_key, credential_device_type, credential_backed_up, aaguid, transports, counter) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).bind(
          regInfo.credential.id,
          userId,
          ch.passkey_user_id,
          credentialPublicKey,
          deviceType,
          backedUp,
          aaguid,
          transportsJson,
          counter,
        ),
      ]);
    } catch (err) {
      const msg = String(err?.message || "");
      if (/unique|constraint/i.test(msg)) {
        return jsonResponse(
          { ok: false, status: 409, error: "Handle or credential is already registered." },
          409,
        );
      }
      throw err;
    }
  } else {
    if (
      !existingUser ||
      existingUser.id !== ch.user_id ||
      existingUser.passkey_user_id !== ch.passkey_user_id
    ) {
      return jsonResponse(
        { ok: false, status: 403, error: "Forbidden: registration challenge account mismatch." },
        403,
      );
    }
    userId = existingUser.id;
    displayName = existingUser.display_name;
    try {
      await env.DB.prepare(
        "INSERT INTO passkey_credentials (id, user_id, passkey_user_id, credential_public_key, credential_device_type, credential_backed_up, aaguid, transports, counter) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
        .bind(
          regInfo.credential.id,
          existingUser.id,
          existingUser.passkey_user_id,
          credentialPublicKey,
          deviceType,
          backedUp,
          aaguid,
          transportsJson,
          counter,
        )
        .run();
    } catch (err) {
      const msg = String(err?.message || "");
      if (/unique|constraint/i.test(msg)) {
        return jsonResponse({ ok: false, status: 409, error: "Credential ID is already registered." }, 409);
      }
      throw err;
    }
  }

  const session = await createSession(env, userId);
  return jsonResponse(
    {
      ok: true,
      status: 200,
      verified: true,
      user: { id: userId, handle: ch.handle, displayName },
      credentialId: regInfo.credential.id,
    },
    200,
    { "Set-Cookie": buildSessionCookie(session.token) },
  );
}

export async function handleLoginOptions(request, env) {
  const rate = await checkEdgeRateLimit(env, "RL_AUTH", `login:${clientIp(request)}`, 60, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Too many authentication requests." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }
  const body = await readJsonBody(request, { optional: true });
  if (body === null) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }
  const challengeErr = await pruneAndCheckChallengeQuota(env);
  if (challengeErr) return challengeErr;

  const { rpID } = getRpContext(request, env);
  const options = await generateAuthenticationOptions({
    rpID,
    allowCredentials: [],
    userVerification: "preferred",
  });

  const challengeId = crypto.randomUUID();
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;
  await env.DB.prepare(
    "INSERT INTO auth_challenges (id, challenge, ceremony, expected_uv, expires_at) VALUES (?, ?, 'authentication', 'preferred', ?)",
  )
    .bind(challengeId, options.challenge, expiresAt)
    .run();

  return jsonResponse({ ok: true, status: 200, rpId: rpID, challengeId, options });
}

export async function handleLoginVerify(request, env) {
  const body = await readJsonBody(request);
  if (!body || !body.response || typeof body.response !== "object") {
    return jsonResponse({ ok: false, status: 400, error: "Missing WebAuthn authentication response." }, 400);
  }

  const credentialId = typeof body.response.id === "string" ? body.response.id.trim() : "";
  if (!credentialId) {
    return jsonResponse({ ok: false, status: 400, error: "Missing credential id in response." }, 400);
  }

  const clientChallenge = extractChallengeFromResponse(body.response);
  const credRow = await env.DB.prepare(
    "SELECT c.id, c.user_id, c.passkey_user_id, c.credential_public_key, c.transports, c.counter, u.handle, u.display_name FROM passkey_credentials c JOIN users u ON u.id = c.user_id WHERE c.id = ?",
  )
    .bind(credentialId)
    .first();

  if (!credRow) {
    await consumeChallengeBestEffort(env, {
      challengeId: body.challengeId,
      clientChallenge,
      ceremony: "authentication",
    });
    return jsonResponse(
      { ok: false, status: 404, code: "UNKNOWN_CREDENTIAL", error: "Unknown passkey credential." },
      404,
    );
  }

  const ch = await consumeChallenge(env, {
    challengeId: body.challengeId,
    clientChallenge,
    ceremony: "authentication",
  });
  if (!ch) {
    return jsonResponse(
      { ok: false, status: 400, error: "Invalid, expired, or already used authentication challenge." },
      400,
    );
  }

  const { rpID, expectedOrigin } = getRpContext(request, env);
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: body.response,
      expectedChallenge: ch.challenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserVerification: ch.expected_uv === "required",
      credential: {
        id: credRow.id,
        publicKey: new Uint8Array(credRow.credential_public_key),
        counter: Number(credRow.counter),
        transports: parseTransports(credRow.transports),
      },
    });
  } catch (err) {
    return jsonResponse(
      { ok: false, status: 400, error: err?.message || "Passkey assertion verification failed." },
      400,
    );
  }

  if (!verification?.verified || !verification.authenticationInfo) {
    return jsonResponse({ ok: false, status: 400, error: "Passkey assertion could not be verified." }, 400);
  }

  const newCounter = Number(verification.authenticationInfo.newCounter ?? credRow.counter);
  await env.DB.prepare(
    "UPDATE passkey_credentials SET counter = ?, last_used_at = datetime('now') WHERE id = ?",
  )
    .bind(newCounter, credRow.id)
    .run();

  const session = await createSession(env, credRow.user_id);
  return jsonResponse(
    {
      ok: true,
      status: 200,
      verified: true,
      user: { id: credRow.user_id, handle: credRow.handle, displayName: credRow.display_name },
      credentialId: credRow.id,
    },
    200,
    { "Set-Cookie": buildSessionCookie(session.token) },
  );
}

export async function handleLogout(request, env) {
  const token = readCookie(request, SESSION_COOKIE_NAME);
  if (token) {
    const tokenHash = await sha256Hex(token);
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
  }
  const headers = new Headers();
  headers.append("Set-Cookie", buildSessionCookie("", 0));
  headers.append("Set-Cookie", buildStepUpCookie("", 0));
  return jsonResponse(
    { ok: true, status: 200, authenticated: false, user: null },
    200,
    headers,
  );
}

export async function handleMe(request, env) {
  const user = await getSessionUser(request, env);
  return jsonResponse({
    ok: true,
    status: 200,
    authenticated: Boolean(user),
    user: user
      ? { id: user.id, handle: user.handle, displayName: user.display_name }
      : null,
  });
}

export async function handleStepUpOptions(request, env) {
  await ensureTrackCSchema(env.DB);
  const sessionUser = await getSessionUser(request, env);
  if (!sessionUser) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const rate = await checkEdgeRateLimit(env, "RL_AUTH", `stepup:${sessionUser.id}`, 30, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Too many step-up requests." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }
  const challengeErr = await pruneAndCheckChallengeQuota(env);
  if (challengeErr) return challengeErr;

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }
  const scope = typeof body.scope === "string" ? body.scope.trim() : "";
  if (!STEP_UP_SCOPES.has(scope)) {
    return jsonResponse(
      { ok: false, status: 400, error: "Invalid step-up scope. Expected vault_write, deploy, or ai_generate." },
      400,
    );
  }

  const credsResult = await env.DB.prepare(
    "SELECT id, transports FROM passkey_credentials WHERE user_id = ?",
  )
    .bind(sessionUser.id)
    .all();
  const allowCredentials = (credsResult?.results || []).map((row) => ({
    id: row.id,
    transports: parseTransports(row.transports),
  }));
  if (allowCredentials.length === 0) {
    return jsonResponse({ ok: false, status: 400, error: "No registered passkeys found for account." }, 400);
  }

  const prfSaltDigest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`lsl-byok-prf-v1:${sessionUser.passkey_user_id}`),
  );
  const prfSaltB64 = isoBase64URL.fromBuffer(new Uint8Array(prfSaltDigest));

  const { rpID } = getRpContext(request, env);
  const options = await generateAuthenticationOptions({
    rpID,
    allowCredentials,
    userVerification: "required",
    timeout: STEP_UP_TTL_MS,
    extensions: {
      prf: {
        eval: {
          first: prfSaltB64,
        },
      },
    },
  });

  const challengeId = crypto.randomUUID();
  const expiresAt = Date.now() + STEP_UP_TTL_MS;
  await env.DB.prepare(
    "INSERT INTO auth_challenges (id, challenge, ceremony, user_id, handle, display_name, passkey_user_id, expected_uv, expires_at) VALUES (?, ?, 'step_up', ?, ?, ?, ?, 'required', ?)",
  )
    .bind(
      challengeId,
      options.challenge,
      sessionUser.id,
      sessionUser.handle,
      scope,
      sessionUser.passkey_user_id,
      expiresAt,
    )
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    rpId: rpID,
    challengeId,
    scope,
    options,
  });
}

export async function handleStepUpVerify(request, env) {
  await ensureTrackCSchema(env.DB);
  const sessionUser = await getSessionUser(request, env);
  if (!sessionUser) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const body = await readJsonBody(request);
  if (!body || !body.response || typeof body.response !== "object") {
    return jsonResponse({ ok: false, status: 400, error: "Missing WebAuthn step-up response." }, 400);
  }

  const credentialId = typeof body.response.id === "string" ? body.response.id.trim() : "";
  if (!credentialId) {
    return jsonResponse({ ok: false, status: 400, error: "Missing credential id in response." }, 400);
  }

  const clientChallenge = extractChallengeFromResponse(body.response);
  const pendingCh = await findPendingChallenge(env, {
    challengeId: body.challengeId,
    clientChallenge,
    ceremony: "step_up",
  });
  if (pendingCh && pendingCh.user_id && pendingCh.user_id !== sessionUser.id) {
    return jsonResponse(
      { ok: false, status: 403, error: "Forbidden: step-up challenge belongs to another user." },
      403,
    );
  }

  const credRow = await env.DB.prepare(
    "SELECT id, user_id, passkey_user_id, credential_public_key, transports, counter FROM passkey_credentials WHERE id = ?",
  )
    .bind(credentialId)
    .first();

  if (!credRow) {
    await consumeChallengeBestEffort(env, {
      challengeId: body.challengeId,
      clientChallenge,
      ceremony: "step_up",
      userId: sessionUser.id,
    });
    return jsonResponse(
      { ok: false, status: 404, code: "UNKNOWN_CREDENTIAL", error: "Unknown passkey credential." },
      404,
    );
  }

  if (credRow.user_id !== sessionUser.id) {
    await consumeChallengeBestEffort(env, {
      challengeId: body.challengeId,
      clientChallenge,
      ceremony: "step_up",
      userId: sessionUser.id,
    });
    return jsonResponse(
      { ok: false, status: 403, error: "Forbidden: passkey credential belongs to another user." },
      403,
    );
  }

  const ch = await consumeChallenge(env, {
    challengeId: body.challengeId,
    clientChallenge,
    ceremony: "step_up",
    userId: sessionUser.id,
  });
  if (!ch) {
    return jsonResponse(
      { ok: false, status: 400, error: "Invalid, expired, or already used step-up challenge." },
      400,
    );
  }

  if (ch.user_id && ch.user_id !== sessionUser.id) {
    return jsonResponse(
      { ok: false, status: 403, error: "Forbidden: step-up challenge belongs to another user." },
      403,
    );
  }

  const requestedScope = typeof body.scope === "string" ? body.scope.trim() : "";
  const scope = requestedScope || String(ch.display_name || "").trim();
  if (!STEP_UP_SCOPES.has(scope) || (ch.display_name && ch.display_name !== scope)) {
    return jsonResponse(
      { ok: false, status: 400, error: "Invalid or mismatched step-up scope." },
      400,
    );
  }

  const { rpID, expectedOrigin } = getRpContext(request, env);
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: body.response,
      expectedChallenge: ch.challenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: credRow.id,
        publicKey: new Uint8Array(credRow.credential_public_key),
        counter: Number(credRow.counter),
        transports: parseTransports(credRow.transports),
      },
    });
  } catch (err) {
    return jsonResponse(
      { ok: false, status: 400, error: err?.message || "Step-up assertion verification failed." },
      400,
    );
  }

  if (
    !verification?.verified ||
    !verification.authenticationInfo ||
    !verification.authenticationInfo.userVerified
  ) {
    return jsonResponse(
      { ok: false, status: 400, error: "Step-up assertion lacked required user verification." },
      400,
    );
  }

  const newCounter = Number(verification.authenticationInfo.newCounter ?? credRow.counter);
  await env.DB.prepare(
    "UPDATE passkey_credentials SET counter = ?, last_used_at = datetime('now') WHERE id = ?",
  )
    .bind(newCounter, credRow.id)
    .run();

  const grantToken = isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(32)));
  const grantHash = await sha256Hex(grantToken);
  const grantId = crypto.randomUUID();
  const expiresAt = Date.now() + STEP_UP_TTL_MS;

  await env.DB.prepare(
    "INSERT INTO step_up_grants (id, user_id, session_id, credential_id, scope, grant_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(grantId, sessionUser.id, sessionUser.session_id, credRow.id, scope, grantHash, expiresAt)
    .run();

  const headers = new Headers();
  headers.append("Set-Cookie", buildStepUpCookie(grantToken));
  headers.set("X-LSL-StepUp", grantToken);

  return jsonResponse(
    {
      ok: true,
      status: 200,
      verified: true,
      scope,
      expiresAt,
      grantToken,
      credentialId: credRow.id,
    },
    200,
    headers,
  );
}

export async function requireStepUp(request, env, sessionUser, requiredScope) {
  await ensureTrackCSchema(env.DB);
  const candidates = [];
  const headerToken = request.headers.get("x-lsl-stepup");
  if (typeof headerToken === "string" && headerToken.trim()) {
    candidates.push(headerToken.trim());
  }
  const cookieToken = readCookie(request, STEP_UP_COOKIE_NAME);
  if (typeof cookieToken === "string" && cookieToken.trim() && !candidates.includes(cookieToken.trim())) {
    candidates.push(cookieToken.trim());
  }

  const now = Date.now();
  for (const token of candidates) {
    const grantHash = await sha256Hex(token);
    const grant = await env.DB.prepare(
      "SELECT id, user_id, session_id, credential_id, scope, expires_at FROM step_up_grants WHERE grant_hash = ? AND user_id = ? AND session_id = ? AND scope = ? AND consumed_at IS NULL AND expires_at > ?",
    )
      .bind(grantHash, sessionUser.id, sessionUser.session_id, requiredScope, now)
      .first();
    if (grant) {
      return { ok: true, grant };
    }
  }

  return {
    ok: false,
    grant: null,
    errorResponse: jsonResponse(
      {
        ok: false,
        status: 403,
        code: "STEP_UP_REQUIRED",
        scope: requiredScope,
        error: "Step-up passkey verification required.",
      },
      403,
    ),
  };
}
