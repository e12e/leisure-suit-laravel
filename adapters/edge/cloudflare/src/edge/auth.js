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
import { HANDLE_RE, jsonResponse, readJsonBody } from "./security.js";

const RP_NAME = "Leisure Suit Laravel";
const SUPPORTED_ALGORITHMS = [COSEALG.ES256, COSEALG.EdDSA, COSEALG.RS256];
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_SECONDS = 604800;
const SESSION_COOKIE_NAME = "lsl_session";

function getRpContext(request, env) {
  const url = new URL(request.url);
  const rpID = String(env?.WEBAUTHN_RP_ID || url.hostname).trim();
  const expectedOrigin = String(env?.WEBAUTHN_ORIGIN || url.origin).replace(/\/+$/, "");
  return { url, rpID, expectedOrigin };
}

function buildSessionCookie(token, maxAgeSeconds = SESSION_TTL_SECONDS) {
  return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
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

async function consumeChallenge(env, { challengeId, clientChallenge, ceremony }) {
  const now = Date.now();
  if (typeof challengeId === "string" && challengeId.trim()) {
    const row = await env.DB.prepare(
      "UPDATE auth_challenges SET consumed_at = ? WHERE id = ? AND ceremony = ? AND consumed_at IS NULL AND expires_at > ? RETURNING *",
    )
      .bind(now, challengeId.trim(), ceremony, now)
      .first();
    return row || null;
  }
  if (typeof clientChallenge === "string" && clientChallenge.trim()) {
    const row = await env.DB.prepare(
      "UPDATE auth_challenges SET consumed_at = ? WHERE challenge = ? AND ceremony = ? AND consumed_at IS NULL AND expires_at > ? RETURNING *",
    )
      .bind(now, clientChallenge.trim(), ceremony, now)
      .first();
    return row || null;
  }
  return null;
}

async function consumeChallengeBestEffort(env, { challengeId, clientChallenge, ceremony }) {
  const now = Date.now();
  if (typeof challengeId === "string" && challengeId.trim()) {
    await env.DB.prepare(
      "UPDATE auth_challenges SET consumed_at = ? WHERE id = ? AND ceremony = ? AND consumed_at IS NULL",
    )
      .bind(now, challengeId.trim(), ceremony)
      .run();
    return;
  }
  if (typeof clientChallenge === "string" && clientChallenge.trim()) {
    await env.DB.prepare(
      "UPDATE auth_challenges SET consumed_at = ? WHERE challenge = ? AND ceremony = ? AND consumed_at IS NULL",
    )
      .bind(now, clientChallenge.trim(), ceremony)
      .run();
  }
}

export async function handleRegisterOptions(request, env) {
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
  const body = await readJsonBody(request, { optional: true });
  if (body === null) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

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
  return jsonResponse(
    { ok: true, status: 200, authenticated: false, user: null },
    200,
    { "Set-Cookie": buildSessionCookie("", 0) },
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
