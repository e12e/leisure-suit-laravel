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
import {
  EMAIL_TOKEN_TTL_MS,
  MAX_EMAIL_TOKEN_ATTEMPTS,
  computeEmailLookup,
  createSaltedEmailRecord,
  generateMagicToken,
  generateSixDigitCode,
  isEmailPepperConfigured,
  isEmailProviderConfigured,
  isEmailVerificationRequired,
  matchSuperAdminEmailLookup,
  normalizeEmail,
  sendAuthEmail,
  timingSafeEqualHex,
  verifySaltedEmailHash,
} from "./email.js";

const RP_NAME = "Leisure Suit Laravel";
const SUPPORTED_ALGORITHMS = [COSEALG.ES256, COSEALG.EdDSA, COSEALG.RS256];
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_SECONDS = 604800;
const SESSION_COOKIE_NAME = "lsl_session";
const STEP_UP_TTL_MS = 120 * 1000;
const STEP_UP_TTL_SECONDS = 120;
const STEP_UP_COOKIE_NAME = "lsl_stepup";
export const STEP_UP_SCOPES = new Set(["vault_write", "deploy", "ai_generate", "account_security"]);
export const DEFAULT_MAX_TOTAL_USERS = 200;
export const DEFAULT_MAX_ACTIVE_CHALLENGES = 1000;
export const DEFAULT_MAX_PASSKEYS_PER_USER = 10;
export const DEFAULT_MAX_SESSIONS_PER_USER = 20;
const RECOVERY_CODE_COUNT = 8;
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function getChallengeSigningSecret(env) {
  const raw =
    env?.CHALLENGE_SIGNING_SECRET ||
    env?.VAULT_MASTER_KEY ||
    env?.BYOK_MASTER_KEY ||
    env?.EMAIL_HASH_PEPPER ||
    "";
  return typeof raw === "string" ? raw.trim() : "";
}

function isLocalHostname(rawOriginOrUrl = "") {
  const s = String(rawOriginOrUrl || "").trim();
  if (!s) return false;
  try {
    const host = new URL(s).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

function isLocalOrigin(requestUrl = "", env = null) {
  const configuredOrigin = String(env?.WEBAUTHN_ORIGIN || "").trim();
  if (configuredOrigin) {
    if (!isLocalHostname(configuredOrigin)) return false;
    return requestUrl ? isLocalHostname(requestUrl) : true;
  }
  return isLocalHostname(requestUrl);
}

function getEmailTokenSigningSecret(env, requestUrl = "") {
  const secret = getChallengeSigningSecret(env);
  if (secret) return secret;
  if (isLocalOrigin(requestUrl, env)) {
    return "lsl-dev-email-token-local-only";
  }
  return "";
}

function isStatelessChallengeEnabled(env) {
  return (
    String(env?.STATELESS_CHALLENGES || "").trim().toLowerCase() === "true" &&
    getChallengeSigningSecret(env).length > 0
  );
}

async function importChallengeHmacKey(secret) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`lsl-challenge-hmac-v1:${secret}`),
  );
  return crypto.subtle.importKey(
    "raw",
    digest,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function signChallengeToken(payload, secret) {
  const payloadB64 = isoBase64URL.fromBuffer(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importChallengeHmacKey(secret);
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`st1.${payloadB64}`)),
  );
  return `st1.${payloadB64}.${isoBase64URL.fromBuffer(sig)}`;
}

async function verifyStatelessChallengeToken(token, secret, { ceremony, userId = null, clientChallenge = null }) {
  if (typeof token !== "string" || !token.startsWith("st1.") || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1] || !parts[2]) return null;
  try {
    const key = await importChallengeHmacKey(secret);
    const sigBytes = isoBase64URL.toBuffer(parts[2]);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      sigBytes,
      new TextEncoder().encode(`st1.${parts[1]}`),
    );
    if (!valid) return null;
    const payload = JSON.parse(isoBase64URL.toUTF8String(parts[1]));
    if (!payload || typeof payload !== "object") return null;
    if (payload.ceremony !== ceremony) return null;
    if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) <= Date.now()) return null;
    if (userId && payload.userId && payload.userId !== userId) return null;
    if (clientChallenge && payload.challenge !== clientChallenge) return null;
    if (typeof payload.cid !== "string" || !payload.cid || typeof payload.challenge !== "string" || !payload.challenge) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function resolveAdminHandleSet(env) {
  const raw = String(env?.ADMIN_HANDLES || "");
  const out = new Set();
  for (const part of raw.split(",")) {
    const clean = part.trim().toLowerCase();
    if (clean) out.add(clean);
  }
  return out;
}

function resolveSuperAdminHandleSet(env) {
  const raw = String(env?.SUPER_ADMIN_HANDLES || "");
  const out = new Set();
  for (const part of raw.split(",")) {
    const clean = part.trim().toLowerCase();
    if (clean) out.add(clean);
  }
  return out;
}

export function resolveEffectiveRole(handle, storedRole, env, emailLookup = "") {
  const normalizedRole = String(storedRole || "").trim().toLowerCase();
  const normalizedHandle = String(handle || "").trim().toLowerCase();
  if (normalizedRole === "super_admin") {
    return "super_admin";
  }
  if (normalizedHandle && resolveSuperAdminHandleSet(env).has(normalizedHandle)) {
    return "super_admin";
  }
  const cleanLookup = String(emailLookup || "").trim().toLowerCase();
  if (cleanLookup) {
    const rawHashes = String(env?.SUPER_ADMIN_EMAIL_HASHES || "");
    for (const part of rawHashes.split(",")) {
      const candidate = part.trim().toLowerCase();
      if (candidate && timingSafeEqualHex(candidate, cleanLookup)) {
        return "super_admin";
      }
    }
  }
  if (normalizedRole === "admin") {
    return "admin";
  }
  if (normalizedHandle && resolveAdminHandleSet(env).has(normalizedHandle)) {
    return "admin";
  }
  return "user";
}

export async function resolveEffectiveRoleWithEmail(handle, storedRole, env, emailLookup = "") {
  const baseRole = resolveEffectiveRole(handle, storedRole, env, emailLookup);
  if (baseRole === "super_admin") {
    return "super_admin";
  }
  if (emailLookup && (await matchSuperAdminEmailLookup(emailLookup, env))) {
    return "super_admin";
  }
  return baseRole;
}

async function importEmailTokenHmacKey(secret) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`lsl-email-token-hmac-v1:${secret}`),
  );
  return crypto.subtle.importKey(
    "raw",
    digest,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function signEmailVerificationToken(payload, env, requestUrl = "") {
  const secret = getEmailTokenSigningSecret(env, requestUrl);
  if (!secret) {
    throw new Error("EMAIL_SIGNING_SECRET_UNCONFIGURED");
  }
  const payloadB64 = isoBase64URL.fromBuffer(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importEmailTokenHmacKey(secret);
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`ev1.${payloadB64}`)),
  );
  return `ev1.${payloadB64}.${isoBase64URL.fromBuffer(sig)}`;
}

async function verifyEmailVerificationToken(token, env, { handle, requestUrl = "" } = {}) {
  const secret = getEmailTokenSigningSecret(env, requestUrl);
  if (!secret) return null;
  if (typeof token !== "string" || !token.startsWith("ev1.")) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1] || !parts[2]) return null;
  try {
    const key = await importEmailTokenHmacKey(secret);
    const sigBytes = isoBase64URL.toBuffer(parts[2]);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      sigBytes,
      new TextEncoder().encode(`ev1.${parts[1]}`),
    );
    if (!valid) return null;
    const payload = JSON.parse(isoBase64URL.toUTF8String(parts[1]));
    if (!payload || typeof payload !== "object") return null;
    if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) <= Date.now()) return null;
    if (handle && String(payload.handle || "").toLowerCase() !== String(handle).toLowerCase()) {
      return null;
    }
    if (!payload.emailLookup || !payload.emailSalt || !payload.emailHash) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function generateRecoveryCodePlaintext() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let chars = "";
  for (let i = 0; i < 12; i += 1) {
    chars += RECOVERY_ALPHABET[bytes[i] & 31];
  }
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

function normalizeRecoveryCode(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

async function generateRecoveryCodeBatch(userId) {
  const plaintext = [];
  const entries = [];
  for (let i = 0; i < RECOVERY_CODE_COUNT; i += 1) {
    const code = generateRecoveryCodePlaintext();
    const codeHash = await sha256Hex(normalizeRecoveryCode(code));
    plaintext.push(code);
    entries.push({ id: crypto.randomUUID(), userId, codeHash });
  }
  return { plaintext, entries };
}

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
const ensuredTrackBDbs = new WeakSet();

async function runDbStatements(db, statements) {
  if (typeof db.batch === "function") {
    await db.batch(statements);
    return;
  }
  for (const stmt of statements) {
    await stmt.run();
  }
}

export async function ensureTrackBSchema(dbOrEnv) {
  const db = dbOrEnv?.DB && typeof dbOrEnv.DB.prepare === "function" ? dbOrEnv.DB : dbOrEnv;
  if (!db || typeof db.prepare !== "function" || ensuredTrackBDbs.has(db)) {
    return;
  }

  try {
    const userColsRes = await db.prepare("PRAGMA table_info(users)").all();
    const userColNames = new Set((userColsRes?.results || []).map((c) => c.name));
    if (userColNames.size > 0 && !userColNames.has("trust_tier")) {
      await db.prepare("ALTER TABLE users ADD COLUMN trust_tier INTEGER NOT NULL DEFAULT 1").run();
    }
  } catch {
    // Column already present or PRAGMA unsupported
  }

  try {
    const siteColsRes = await db.prepare("PRAGMA table_info(sites)").all();
    const siteColNames = new Set((siteColsRes?.results || []).map((c) => c.name));
    if (siteColNames.size > 0) {
      if (!siteColNames.has("parent_site_id")) {
        await db.prepare("ALTER TABLE sites ADD COLUMN parent_site_id TEXT REFERENCES sites(id) ON DELETE SET NULL").run();
      }
      if (!siteColNames.has("parent_version")) {
        await db.prepare("ALTER TABLE sites ADD COLUMN parent_version INTEGER").run();
      }
      if (!siteColNames.has("upstream_kind")) {
        await db.prepare("ALTER TABLE sites ADD COLUMN upstream_kind TEXT NOT NULL DEFAULT 'none'").run();
      }
      if (!siteColNames.has("visibility")) {
        await db.prepare("ALTER TABLE sites ADD COLUMN visibility TEXT NOT NULL DEFAULT 'unlisted'").run();
      }
      if (!siteColNames.has("published_revision_id")) {
        await db.prepare("ALTER TABLE sites ADD COLUMN published_revision_id TEXT").run();
      }
      if (!siteColNames.has("quarantined_at")) {
        await db.prepare("ALTER TABLE sites ADD COLUMN quarantined_at TEXT").run();
      }
      if (!siteColNames.has("quarantine_reason")) {
        await db.prepare("ALTER TABLE sites ADD COLUMN quarantine_reason TEXT").run();
      }
    }
  } catch {
    // Columns already present or PRAGMA unsupported
  }

  const trackBTables = [
    `CREATE TABLE IF NOT EXISTS site_snapshots (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      lsl_source TEXT NOT NULL DEFAULT '',
      state_json TEXT NOT NULL,
      content_sha256 TEXT NOT NULL,
      merged_patch_id TEXT,
      created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (site_id, version)
    )`,
    `CREATE TABLE IF NOT EXISTS site_media (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      object_key TEXT NOT NULL,
      content_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS voiceover_packs (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      author_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      locale TEXT NOT NULL DEFAULT 'en-GB',
      visibility TEXT NOT NULL DEFAULT 'public',
      manifest_json TEXT NOT NULL,
      total_bytes INTEGER NOT NULL DEFAULT 0,
      quarantined_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS site_patches (
      id TEXT PRIMARY KEY,
      target_site_id TEXT REFERENCES sites(id) ON DELETE CASCADE,
      target_world_id TEXT,
      source_site_id TEXT REFERENCES sites(id) ON DELETE SET NULL,
      author_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      patch_kind TEXT NOT NULL CHECK (patch_kind IN ('lsl_diff', 'record_upsert', 'voiceover_pack', 'poster_override', 'template_patch')),
      base_snapshot_id TEXT NOT NULL DEFAULT '',
      base_version INTEGER NOT NULL DEFAULT 1,
      source_snapshot_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL DEFAULT '{}',
      diff_json TEXT NOT NULL DEFAULT '{}',
      lsl_patch_source TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'merged', 'rejected', 'rolled_back')),
      gate_checks_json TEXT NOT NULL DEFAULT '{}',
      merged_snapshot_id TEXT,
      rollback_snapshot_id TEXT,
      pr_export_json TEXT,
      reviewed_by_user_id TEXT,
      reviewed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK (target_site_id IS NOT NULL OR target_world_id IS NOT NULL)
    )`,
    `CREATE TABLE IF NOT EXISTS moderation_reports (
      id TEXT PRIMARY KEY,
      target_type TEXT NOT NULL CHECK (target_type IN ('site', 'patch', 'voiceover_pack', 'user')),
      target_id TEXT NOT NULL,
      reporter_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      reason TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'actioned', 'dismissed')),
      resolved_by_user_id TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS moderation_audit_log (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT NOT NULL REFERENCES users(id),
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  ];

  const trackBIndexes = [
    "CREATE INDEX IF NOT EXISTS idx_sites_public_listing ON sites(published, visibility, quarantined_at)",
    "CREATE INDEX IF NOT EXISTS idx_sites_parent ON sites(parent_site_id)",
    "CREATE INDEX IF NOT EXISTS idx_site_snapshots_site ON site_snapshots(site_id, version)",
    "CREATE INDEX IF NOT EXISTS idx_site_media_site ON site_media(site_id)",
    "CREATE INDEX IF NOT EXISTS idx_site_media_key ON site_media(object_key)",
    "CREATE INDEX IF NOT EXISTS idx_site_media_sha256 ON site_media(sha256)",
    "CREATE INDEX IF NOT EXISTS idx_voiceover_packs_site ON voiceover_packs(site_id)",
    "CREATE INDEX IF NOT EXISTS idx_site_patches_target ON site_patches(target_site_id, status)",
    "CREATE INDEX IF NOT EXISTS idx_site_patches_world ON site_patches(target_world_id, status)",
    "CREATE INDEX IF NOT EXISTS idx_moderation_reports_target ON moderation_reports(target_type, target_id, status)",
    "CREATE INDEX IF NOT EXISTS idx_moderation_audit_actor ON moderation_audit_log(actor_user_id, created_at DESC)",
  ];

  try {
    await runDbStatements(db, trackBTables.map((sql) => db.prepare(sql)));
    await runDbStatements(db, trackBIndexes.map((sql) => db.prepare(sql)));
  } catch {
    for (const sql of [...trackBTables, ...trackBIndexes]) {
      try {
        await db.prepare(sql).run();
      } catch {
        // Already exists or mock DB skipped
      }
    }
  }

  ensuredTrackBDbs.add(db);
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
      scope TEXT NOT NULL CHECK (scope IN ('vault_write', 'deploy', 'ai_generate', 'account_security')),
      grant_hash TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL,
      consumed_at INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS user_recovery_codes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL UNIQUE,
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
    `CREATE TABLE IF NOT EXISTS site_voiceovers (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      site_slug TEXT NOT NULL,
      clip_hash TEXT NOT NULL DEFAULT '',
      text_hash TEXT NOT NULL DEFAULT '',
      target_label TEXT NOT NULL DEFAULT '',
      mime_type TEXT NOT NULL CHECK (mime_type IN ('audio/ogg', 'audio/webm', 'audio/mpeg', 'audio/mp4', 'audio/wav')),
      byte_size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      r2_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS email_tokens (
      id TEXT PRIMARY KEY,
      purpose TEXT NOT NULL CHECK (purpose IN ('register', 'recovery')),
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      handle TEXT NOT NULL DEFAULT '',
      email_lookup TEXT NOT NULL,
      email_salt TEXT NOT NULL,
      email_hash TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      magic_hash TEXT NOT NULL UNIQUE,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      expires_at INTEGER NOT NULL,
      consumed_at INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  ];

  const indexDdls = [
    "CREATE INDEX IF NOT EXISTS idx_user_secrets_user ON user_secrets(user_id)",
    "CREATE INDEX IF NOT EXISTS idx_user_recovery_codes_user ON user_recovery_codes(user_id)",
    "CREATE INDEX IF NOT EXISTS idx_step_up_grants_expires ON step_up_grants(expires_at)",
    "CREATE INDEX IF NOT EXISTS idx_site_assets_owner_slug ON site_assets(owner_user_id, site_slug)",
    "CREATE INDEX IF NOT EXISTS idx_site_deployments_owner_slug ON site_deployments(owner_user_id, site_slug)",
    "CREATE INDEX IF NOT EXISTS idx_site_voiceovers_owner_slug ON site_voiceovers(owner_user_id, site_slug)",
    "CREATE INDEX IF NOT EXISTS idx_site_voiceovers_owner_sha ON site_voiceovers(owner_user_id, site_slug, sha256)",
    "CREATE INDEX IF NOT EXISTS idx_email_tokens_expires ON email_tokens(expires_at)",
    "CREATE INDEX IF NOT EXISTS idx_email_tokens_lookup ON email_tokens(email_lookup, purpose)",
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

  let grantsRow = null;
  try {
    grantsRow = await db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'step_up_grants'")
      .first();
  } catch {
    grantsRow = null;
  }
  if (grantsRow && typeof grantsRow.sql === "string" && !grantsRow.sql.includes("'account_security'")) {
    const grantMigrationSqls = [
      "DROP TABLE IF EXISTS step_up_grants__sec_mig",
      `CREATE TABLE step_up_grants__sec_mig (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        credential_id TEXT NOT NULL REFERENCES passkey_credentials(id) ON DELETE CASCADE,
        scope TEXT NOT NULL CHECK (scope IN ('vault_write', 'deploy', 'ai_generate', 'account_security')),
        grant_hash TEXT NOT NULL UNIQUE,
        expires_at INTEGER NOT NULL,
        consumed_at INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `INSERT INTO step_up_grants__sec_mig (
        id, user_id, session_id, credential_id, scope, grant_hash, expires_at, consumed_at, created_at
      )
      SELECT id, user_id, session_id, credential_id, scope, grant_hash, expires_at, consumed_at, created_at
      FROM step_up_grants`,
      "DROP TABLE step_up_grants",
      "ALTER TABLE step_up_grants__sec_mig RENAME TO step_up_grants",
      "CREATE INDEX IF NOT EXISTS idx_step_up_grants_expires ON step_up_grants(expires_at)",
    ];
    for (const sql of grantMigrationSqls) {
      await db.prepare(sql).run();
    }
  }

  try {
    const userColsRes = await db.prepare("PRAGMA table_info(users)").all();
    const userColNames = new Set((userColsRes?.results || []).map((c) => c.name));
    if (userColNames.size > 0 && !userColNames.has("role")) {
      await db.prepare("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'").run();
    }
    if (userColNames.size > 0 && !userColNames.has("email_lookup")) {
      await db.prepare("ALTER TABLE users ADD COLUMN email_lookup TEXT").run();
    }
    if (userColNames.size > 0 && !userColNames.has("email_salt")) {
      await db.prepare("ALTER TABLE users ADD COLUMN email_salt TEXT").run();
    }
    if (userColNames.size > 0 && !userColNames.has("email_hash")) {
      await db.prepare("ALTER TABLE users ADD COLUMN email_hash TEXT").run();
    }
    if (userColNames.size > 0 && !userColNames.has("email_verified_at")) {
      await db.prepare("ALTER TABLE users ADD COLUMN email_verified_at TEXT").run();
    }
  } catch {
    // Columns already present or PRAGMA unsupported
  }

  try {
    await db
      .prepare(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lookup ON users(email_lookup) WHERE email_lookup IS NOT NULL",
      )
      .run();
  } catch {
    // Index already present or skipped
  }

  let usersRow = null;
  try {
    usersRow = await db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
      .first();
  } catch {
    usersRow = null;
  }
  if (usersRow && typeof usersRow.sql === "string" && !usersRow.sql.includes("'super_admin'")) {
    const userMigrationSqls = [
      "DROP TABLE IF EXISTS users__sa_mig",
      `CREATE TABLE users__sa_mig (
        id TEXT PRIMARY KEY,
        handle TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        passkey_user_id TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'super_admin')),
        email_lookup TEXT,
        email_salt TEXT,
        email_hash TEXT,
        email_verified_at TEXT,
        trust_tier INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `INSERT INTO users__sa_mig (
        id, handle, display_name, passkey_user_id, role, email_lookup, email_salt, email_hash, email_verified_at, trust_tier, created_at
      )
      SELECT id, handle, display_name, passkey_user_id,
             CASE WHEN role IN ('user', 'admin', 'super_admin') THEN role ELSE 'user' END,
             email_lookup, email_salt, email_hash, email_verified_at, 1, created_at
      FROM users`,
      "DROP TABLE users",
      "ALTER TABLE users__sa_mig RENAME TO users",
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lookup ON users(email_lookup) WHERE email_lookup IS NOT NULL",
    ];
    try {
      if (typeof db.batch === "function") {
        await db.batch([
          db.prepare("PRAGMA defer_foreign_keys = ON"),
          ...userMigrationSqls.map((sql) => db.prepare(sql)),
        ]);
      } else {
        let fkEnabled = false;
        try {
          const fkRow = await db.prepare("PRAGMA foreign_keys").first();
          fkEnabled = Boolean(fkRow && (fkRow.foreign_keys === 1 || fkRow.foreign_keys === true));
          if (fkEnabled) {
            await db.prepare("PRAGMA foreign_keys = OFF").run();
          }
        } catch {
          fkEnabled = false;
        }
        try {
          for (const sql of userMigrationSqls) {
            await db.prepare(sql).run();
          }
        } finally {
          if (fkEnabled) {
            try {
              await db.prepare("PRAGMA foreign_keys = ON").run();
            } catch {
              // Ignore restore failure
            }
          }
        }
      }
    } catch {
      // Dynamic SUPER_ADMIN_EMAILS / SUPER_ADMIN_HANDLES still elevates roles even if rebuild is blocked
    }
  }

  try {
    const chColsRes = await db.prepare("PRAGMA table_info(auth_challenges)").all();
    const chColNames = new Set((chColsRes?.results || []).map((c) => c.name));
    if (chColNames.size > 0 && !chColNames.has("email_meta_json")) {
      await db.prepare("ALTER TABLE auth_challenges ADD COLUMN email_meta_json TEXT").run();
    }
  } catch {
    // Column already present or PRAGMA unsupported
  }

  try {
    const credColsRes = await db.prepare("PRAGMA table_info(passkey_credentials)").all();
    const credColNames = new Set((credColsRes?.results || []).map((c) => c.name));
    if (credColNames.size > 0 && !credColNames.has("rp_id")) {
      await db.prepare("ALTER TABLE passkey_credentials ADD COLUMN rp_id TEXT NOT NULL DEFAULT ''").run();
    }
    if (credColNames.size > 0 && !credColNames.has("label")) {
      await db.prepare("ALTER TABLE passkey_credentials ADD COLUMN label TEXT NOT NULL DEFAULT ''").run();
    }
  } catch {
    // Columns already present or PRAGMA unsupported
  }

  ensuredTrackCDbs.add(db);
  await ensureTrackBSchema(db);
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
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (typeof secFetchSite === "string" && secFetchSite.trim().toLowerCase() === "cross-site") {
    return jsonResponse(
      { ok: false, status: 403, error: "Forbidden: cross-site request rejected." },
      403,
    );
  }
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
  const now = Date.now();
  const maxSessions = positiveLimit(env?.MAX_SESSIONS_PER_USER, DEFAULT_MAX_SESSIONS_PER_USER);
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?")
    .bind(userId, now)
    .run();
  await env.DB.prepare(
    `DELETE FROM sessions WHERE user_id = ? AND id NOT IN (
       SELECT id FROM sessions WHERE user_id = ? ORDER BY expires_at DESC LIMIT ?
     )`,
  )
    .bind(userId, userId, Math.max(0, maxSessions - 1))
    .run();

  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = isoBase64URL.fromBuffer(tokenBytes);
  const tokenHash = await sha256Hex(token);
  const sessionId = crypto.randomUUID();
  const expiresAt = now + SESSION_TTL_SECONDS * 1000;

  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
  )
    .bind(sessionId, userId, tokenHash, expiresAt)
    .run();

  return { token, expiresAt };
}

export async function getSessionUser(request, env) {
  await ensureTrackCSchema(env.DB);
  const token = readCookie(request, SESSION_COOKIE_NAME);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const row = await env.DB.prepare(
    "SELECT u.id, u.handle, u.display_name, u.passkey_user_id, u.role, u.email_lookup, u.email_verified_at, u.trust_tier, s.id AS session_id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
  )
    .bind(tokenHash, now)
    .first();
  if (!row) return null;
  const trustTier = Number(row.trust_tier ?? 1);
  return {
    ...row,
    trust_tier: trustTier,
    trustTier,
    role: await resolveEffectiveRoleWithEmail(row.handle, row.role, env, row.email_lookup),
  };
}

async function findPendingChallenge(env, { challengeId, clientChallenge, ceremony }) {
  if (typeof challengeId === "string" && challengeId.trim().startsWith("st1.")) {
    const secret = getChallengeSigningSecret(env);
    const payload = await verifyStatelessChallengeToken(challengeId.trim(), secret, { ceremony });
    return payload ? { id: payload.cid, user_id: payload.userId || null } : null;
  }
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
  if (typeof challengeId === "string" && challengeId.trim().startsWith("st1.")) {
    const secret = getChallengeSigningSecret(env);
    const payload = await verifyStatelessChallengeToken(challengeId.trim(), secret, {
      ceremony,
      userId,
      clientChallenge,
    });
    if (!payload) return null;
    const ins = await env.DB.prepare(
      "INSERT OR IGNORE INTO auth_challenges (id, challenge, ceremony, user_id, handle, display_name, passkey_user_id, expected_uv, expires_at, consumed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(
        payload.cid,
        payload.challenge,
        payload.ceremony,
        payload.userId || null,
        payload.handle || null,
        payload.displayName || null,
        payload.passkeyUserId || null,
        payload.expectedUv || "preferred",
        Number(payload.exp),
        now,
      )
      .run();
    if (Number(ins?.meta?.changes ?? 0) !== 1) {
      return null;
    }
    return {
      id: payload.cid,
      challenge: payload.challenge,
      ceremony: payload.ceremony,
      user_id: payload.userId || null,
      handle: payload.handle || null,
      display_name: payload.displayName || null,
      passkey_user_id: payload.passkeyUserId || null,
      expected_uv: payload.expectedUv || "preferred",
      email_meta_json: payload.emailMetaJson || null,
      expires_at: Number(payload.exp),
      consumed_at: now,
    };
  }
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
  if (typeof challengeId === "string" && challengeId.trim().startsWith("st1.")) {
    const secret = getChallengeSigningSecret(env);
    const payload = await verifyStatelessChallengeToken(challengeId.trim(), secret, { ceremony, userId });
    if (!payload) return;
    await env.DB.prepare(
      "INSERT OR IGNORE INTO auth_challenges (id, challenge, ceremony, user_id, handle, display_name, passkey_user_id, expected_uv, expires_at, consumed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(
        payload.cid,
        payload.challenge,
        payload.ceremony,
        payload.userId || null,
        payload.handle || null,
        payload.displayName || null,
        payload.passkeyUserId || null,
        payload.expectedUv || "preferred",
        Number(payload.exp),
        now,
      )
      .run()
      .catch(() => {});
    return;
  }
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
  await ensureTrackCSchema(env.DB);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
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

  const stateless = isStatelessChallengeEnabled(env);
  if (!stateless) {
    const challengeErr = await pruneAndCheckChallengeQuota(env);
    if (challengeErr) return challengeErr;
  }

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
    const existingCreds = credsResult?.results || [];
    const maxPasskeys = positiveLimit(env?.MAX_PASSKEYS_PER_USER, DEFAULT_MAX_PASSKEYS_PER_USER);
    if (existingCreds.length >= maxPasskeys) {
      return jsonResponse(
        {
          ok: false,
          status: 409,
          code: "PASSKEY_QUOTA_REACHED",
          error: `Account passkey limit (${maxPasskeys}) reached.`,
        },
        409,
      );
    }
    excludeCredentials = existingCreds.map((row) => ({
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

  const cid = crypto.randomUUID();
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;
  let emailMetaJson = null;
  if (!existingUser) {
    const emailRequired = isEmailVerificationRequired(env, request.url);
    const rawEvToken = typeof body.emailVerificationToken === "string" ? body.emailVerificationToken.trim() : "";
    if (emailRequired || rawEvToken) {
      if (!getEmailTokenSigningSecret(env, request.url)) {
        return jsonResponse(
          {
            ok: false,
            status: 503,
            code: "EMAIL_SIGNING_SECRET_UNCONFIGURED",
            error: "Email verification signing secret is not configured on this server.",
          },
          503,
        );
      }
      const evPayload = await verifyEmailVerificationToken(rawEvToken, env, {
        handle,
        requestUrl: request.url,
      });
      if (!evPayload) {
        return jsonResponse(
          {
            ok: false,
            status: 400,
            code: "EMAIL_VERIFICATION_REQUIRED",
            error: "Verify your email address before registering a passkey.",
          },
          400,
        );
      }
      const dupEmail = await env.DB.prepare("SELECT id FROM users WHERE email_lookup = ?")
        .bind(evPayload.emailLookup)
        .first();
      if (dupEmail) {
        return jsonResponse(
          {
            ok: false,
            status: 409,
            code: "EMAIL_ALREADY_REGISTERED",
            error: "That email address is already linked to an account.",
          },
          409,
        );
      }
      emailMetaJson = JSON.stringify({
        emailLookup: evPayload.emailLookup,
        emailSalt: evPayload.emailSalt,
        emailHash: evPayload.emailHash,
      });
    }
  }
  let challengeId = cid;
  if (stateless) {
    challengeId = await signChallengeToken(
      {
        cid,
        challenge: options.challenge,
        ceremony: "registration",
        userId: existingUser ? existingUser.id : null,
        handle,
        displayName,
        passkeyUserId,
        expectedUv: "preferred",
        emailMetaJson,
        exp: expiresAt,
      },
      getChallengeSigningSecret(env),
    );
  } else {
    await env.DB.prepare(
      "INSERT INTO auth_challenges (id, challenge, ceremony, user_id, handle, display_name, passkey_user_id, expected_uv, email_meta_json, expires_at) VALUES (?, ?, 'registration', ?, ?, ?, ?, 'preferred', ?, ?)",
    )
      .bind(
        challengeId,
        options.challenge,
        existingUser ? existingUser.id : null,
        handle,
        displayName,
        passkeyUserId,
        emailMetaJson,
        expiresAt,
      )
      .run();
  }

  return jsonResponse({
    ok: true,
    status: 200,
    rpId: rpID,
    challengeId,
    options,
  });
}

export async function handleRegisterVerify(request, env) {
  await ensureTrackCSchema(env.DB);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const rate = await checkEdgeRateLimit(env, "RL_AUTH", `reg_ver:${clientIp(request)}`, 60, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Too many registration verification requests." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }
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
    "SELECT id, handle, display_name, passkey_user_id, role, email_lookup, email_verified_at, trust_tier FROM users WHERE handle = ?",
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
  const credLabel = typeof body.label === "string" ? body.label.trim().slice(0, 64) : "";

  let userId;
  let displayName;
  let effectiveRole;
  let emailVerified = false;
  let trustTier = 1;
  let recoveryCodes = null;

  if (!ch.user_id) {
    if (existingUser) {
      return jsonResponse({ ok: false, status: 409, error: "Handle is already registered." }, 409);
    }
    let emailMeta = null;
    if (typeof ch.email_meta_json === "string" && ch.email_meta_json.trim()) {
      try {
        const parsedMeta = JSON.parse(ch.email_meta_json);
        if (parsedMeta?.emailLookup && parsedMeta?.emailSalt && parsedMeta?.emailHash) {
          emailMeta = parsedMeta;
        }
      } catch {
        emailMeta = null;
      }
    }
    if (isEmailVerificationRequired(env, request.url) && !emailMeta) {
      return jsonResponse(
        {
          ok: false,
          status: 400,
          code: "EMAIL_VERIFICATION_REQUIRED",
          error: "Verify your email address before completing registration.",
        },
        400,
      );
    }
    if (emailMeta) {
      const dupEmail = await env.DB.prepare("SELECT id FROM users WHERE email_lookup = ?")
        .bind(emailMeta.emailLookup)
        .first();
      if (dupEmail) {
        return jsonResponse(
          {
            ok: false,
            status: 409,
            code: "EMAIL_ALREADY_REGISTERED",
            error: "That email address is already linked to an account.",
          },
          409,
        );
      }
    }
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
    userId = crypto.randomUUID();
    displayName = ch.display_name || ch.handle;
    effectiveRole = await resolveEffectiveRoleWithEmail(
      ch.handle,
      "user",
      env,
      emailMeta?.emailLookup || "",
    );
    emailVerified = Boolean(emailMeta);
    trustTier = emailVerified ? 2 : 1;
    const codeBatch = await generateRecoveryCodeBatch(userId);
    recoveryCodes = codeBatch.plaintext;
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO users (id, handle, display_name, passkey_user_id, role, email_lookup, email_salt, email_hash, email_verified_at, trust_tier) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).bind(
          userId,
          ch.handle,
          displayName,
          ch.passkey_user_id,
          effectiveRole,
          emailMeta ? emailMeta.emailLookup : null,
          emailMeta ? emailMeta.emailSalt : null,
          emailMeta ? emailMeta.emailHash : null,
          emailMeta ? new Date().toISOString() : null,
          trustTier,
        ),
        env.DB.prepare(
          "INSERT INTO passkey_credentials (id, user_id, passkey_user_id, credential_public_key, credential_device_type, credential_backed_up, aaguid, transports, counter, rp_id, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
          rpID,
          credLabel,
        ),
        ...codeBatch.entries.map((entry) =>
          env.DB.prepare(
            "INSERT INTO user_recovery_codes (id, user_id, code_hash) VALUES (?, ?, ?)",
          ).bind(entry.id, entry.userId, entry.codeHash),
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
    const credCountRow = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM passkey_credentials WHERE user_id = ?",
    )
      .bind(existingUser.id)
      .first();
    const maxPasskeys = positiveLimit(env?.MAX_PASSKEYS_PER_USER, DEFAULT_MAX_PASSKEYS_PER_USER);
    if (Number(credCountRow?.cnt || 0) >= maxPasskeys) {
      return jsonResponse(
        {
          ok: false,
          status: 409,
          code: "PASSKEY_QUOTA_REACHED",
          error: `Account passkey limit (${maxPasskeys}) reached.`,
        },
        409,
      );
    }
    userId = existingUser.id;
    displayName = existingUser.display_name;
    effectiveRole = await resolveEffectiveRoleWithEmail(
      ch.handle,
      existingUser.role,
      env,
      existingUser.email_lookup,
    );
    emailVerified = Boolean(existingUser.email_verified_at);
    trustTier = Number(existingUser.trust_tier ?? (emailVerified ? 2 : 1));
    try {
      await env.DB.prepare(
        "INSERT INTO passkey_credentials (id, user_id, passkey_user_id, credential_public_key, credential_device_type, credential_backed_up, aaguid, transports, counter, rp_id, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
          rpID,
          credLabel,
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
      rpId: rpID,
      user: { id: userId, handle: ch.handle, displayName, role: effectiveRole, emailVerified, trustTier },
      credentialId: regInfo.credential.id,
      ...(recoveryCodes ? { recoveryCodes } : {}),
    },
    200,
    { "Set-Cookie": buildSessionCookie(session.token) },
  );
}

export async function handleLoginOptions(request, env) {
  await ensureTrackCSchema(env.DB);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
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
  const stateless = isStatelessChallengeEnabled(env);
  if (!stateless) {
    const challengeErr = await pruneAndCheckChallengeQuota(env);
    if (challengeErr) return challengeErr;
  }

  const { rpID } = getRpContext(request, env);
  const options = await generateAuthenticationOptions({
    rpID,
    allowCredentials: [],
    userVerification: "preferred",
  });

  const cid = crypto.randomUUID();
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;
  let challengeId = cid;
  if (stateless) {
    challengeId = await signChallengeToken(
      {
        cid,
        challenge: options.challenge,
        ceremony: "authentication",
        userId: null,
        expectedUv: "preferred",
        exp: expiresAt,
      },
      getChallengeSigningSecret(env),
    );
  } else {
    await env.DB.prepare(
      "INSERT INTO auth_challenges (id, challenge, ceremony, expected_uv, expires_at) VALUES (?, ?, 'authentication', 'preferred', ?)",
    )
      .bind(challengeId, options.challenge, expiresAt)
      .run();
  }

  return jsonResponse({ ok: true, status: 200, rpId: rpID, challengeId, options });
}

export async function handleLoginVerify(request, env) {
  await ensureTrackCSchema(env.DB);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const rate = await checkEdgeRateLimit(env, "RL_AUTH", `login_ver:${clientIp(request)}`, 60, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Too many authentication verification requests." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }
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
    "SELECT c.id, c.user_id, c.passkey_user_id, c.credential_public_key, c.transports, c.counter, c.rp_id, u.handle, u.display_name, u.role, u.email_lookup, u.email_verified_at, u.trust_tier FROM passkey_credentials c JOIN users u ON u.id = c.user_id WHERE c.id = ?",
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
    "UPDATE passkey_credentials SET counter = ?, rp_id = CASE WHEN rp_id = '' THEN ? ELSE rp_id END, last_used_at = datetime('now') WHERE id = ?",
  )
    .bind(newCounter, rpID, credRow.id)
    .run();

  const effectiveRole = await resolveEffectiveRoleWithEmail(
    credRow.handle,
    credRow.role,
    env,
    credRow.email_lookup,
  );
  const session = await createSession(env, credRow.user_id);
  return jsonResponse(
    {
      ok: true,
      status: 200,
      verified: true,
      rpId: rpID,
      user: {
        id: credRow.user_id,
        handle: credRow.handle,
        displayName: credRow.display_name,
        role: effectiveRole,
        emailVerified: Boolean(credRow.email_verified_at),
        trustTier: Number(credRow.trust_tier ?? 1),
      },
      credentialId: credRow.id,
    },
    200,
    { "Set-Cookie": buildSessionCookie(session.token) },
  );
}

export async function handleLogout(request, env) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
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

export async function handleLogoutAll(request, env) {
  await ensureTrackCSchema(env.DB);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM step_up_grants WHERE user_id = ?").bind(user.id),
    env.DB.prepare("UPDATE mcp_tokens SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL").bind(user.id),
  ]);
  const headers = new Headers();
  headers.append("Set-Cookie", buildSessionCookie("", 0));
  headers.append("Set-Cookie", buildStepUpCookie("", 0));
  return jsonResponse(
    { ok: true, status: 200, authenticated: false, loggedOutAll: true, user: null },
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
    emailVerificationRequired: isEmailVerificationRequired(env, request.url),
    emailProviderConfigured: isEmailProviderConfigured(env, request.url),
    user: user
      ? {
          id: user.id,
          handle: user.handle,
          displayName: user.display_name,
          role: user.role,
          emailVerified: Boolean(user.email_verified_at),
          trustTier: Number(user.trust_tier ?? 1),
        }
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
  const stateless = isStatelessChallengeEnabled(env);
  if (!stateless) {
    const challengeErr = await pruneAndCheckChallengeQuota(env);
    if (challengeErr) return challengeErr;
  }

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }
  const scope = typeof body.scope === "string" ? body.scope.trim() : "";
  if (!STEP_UP_SCOPES.has(scope)) {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        error: "Invalid step-up scope. Expected vault_write, deploy, ai_generate, or account_security.",
      },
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

  const cid = crypto.randomUUID();
  const expiresAt = Date.now() + STEP_UP_TTL_MS;
  let challengeId = cid;
  if (isStatelessChallengeEnabled(env)) {
    challengeId = await signChallengeToken(
      {
        cid,
        challenge: options.challenge,
        ceremony: "step_up",
        userId: sessionUser.id,
        handle: sessionUser.handle,
        displayName: scope,
        passkeyUserId: sessionUser.passkey_user_id,
        expectedUv: "required",
        exp: expiresAt,
      },
      getChallengeSigningSecret(env),
    );
  } else {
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
  }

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

export async function consumeStepUpGrant(env, grantId, requiredScope = "account_security") {
  const now = Date.now();
  const res = await env.DB.prepare(
    "UPDATE step_up_grants SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND expires_at > ?",
  )
    .bind(now, grantId, now)
    .run();
  if (Number(res?.meta?.changes ?? 0) !== 1) {
    return {
      ok: false,
      errorResponse: jsonResponse(
        {
          ok: false,
          status: 403,
          code: "STEP_UP_REQUIRED",
          scope: requiredScope,
          error: "Step-up grant has expired or already been used.",
        },
        403,
      ),
    };
  }
  return { ok: true };
}

export async function handleListPasskeys(request, env) {
  await ensureTrackCSchema(env.DB);
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const { rpID } = getRpContext(request, env);
  const credsRes = await env.DB.prepare(
    `SELECT c.id, c.rp_id, c.label, c.aaguid, c.credential_device_type, c.credential_backed_up,
            c.registered_at, c.last_used_at,
            (SELECT COUNT(*) FROM user_secrets s WHERE s.bound_credential_id = c.id AND s.user_id = c.user_id) AS bound_secrets_count
     FROM passkey_credentials c
     WHERE c.user_id = ?
     ORDER BY c.registered_at ASC`,
  )
    .bind(user.id)
    .all();
  const remRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM user_recovery_codes WHERE user_id = ? AND consumed_at IS NULL",
  )
    .bind(user.id)
    .first();

  const passkeys = (credsRes?.results || []).map((row) => ({
    id: row.id,
    rpId: row.rp_id || "",
    label: row.label || "",
    aaguid: row.aaguid || "00000000-0000-0000-0000-000000000000",
    deviceType: row.credential_device_type || "singleDevice",
    backedUp: Boolean(row.credential_backed_up),
    registeredAt: row.registered_at || null,
    lastUsedAt: row.last_used_at || null,
    boundSecretsCount: Number(row.bound_secrets_count || 0),
    rpMismatch: Boolean(row.rp_id && row.rp_id !== rpID),
  }));

  return jsonResponse({
    ok: true,
    status: 200,
    rpId: rpID,
    passkeys,
    remainingRecoveryCodes: Number(remRow?.cnt || 0),
  });
}

export async function handleDeletePasskey(request, env, rawCredentialId) {
  await ensureTrackCSchema(env.DB);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const stepUp = await requireStepUp(request, env, user, "account_security");
  if (!stepUp.ok) return stepUp.errorResponse;

  const credentialId = String(rawCredentialId || "").trim();
  if (!credentialId) {
    return jsonResponse({ ok: false, status: 400, error: "Missing credential ID." }, 400);
  }

  const credRow = await env.DB.prepare(
    "SELECT id, user_id FROM passkey_credentials WHERE id = ?",
  )
    .bind(credentialId)
    .first();
  if (!credRow) {
    return jsonResponse({ ok: false, status: 404, error: "Passkey credential not found." }, 404);
  }
  if (credRow.user_id !== user.id) {
    return jsonResponse({ ok: false, status: 403, error: "Forbidden: credential belongs to another user." }, 403);
  }

  const countRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM passkey_credentials WHERE user_id = ?",
  )
    .bind(user.id)
    .first();
  if (Number(countRow?.cnt || 0) <= 1) {
    return jsonResponse(
      {
        ok: false,
        status: 409,
        code: "LAST_PASSKEY",
        error: "Cannot revoke your last remaining passkey. Add a backup passkey first.",
      },
      409,
    );
  }

  const secretsRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM user_secrets WHERE user_id = ? AND bound_credential_id = ?",
  )
    .bind(user.id, credentialId)
    .first();
  const boundSecretsCount = Number(secretsRow?.cnt || 0);
  const confirm = new URL(request.url).searchParams.get("confirm") === "true";
  if (boundSecretsCount > 0 && !confirm) {
    return jsonResponse(
      {
        ok: false,
        status: 409,
        code: "BOUND_SECRETS_EXIST",
        boundSecretsCount,
        error: `This passkey binds ${boundSecretsCount} vaulted secret(s). Pass ?confirm=true to revoke it and delete those bound secrets.`,
      },
      409,
    );
  }

  const consumedGrant = await consumeStepUpGrant(env, stepUp.grant.id, "account_security");
  if (!consumedGrant.ok) return consumedGrant.errorResponse;

  await env.DB.prepare(
    "DELETE FROM passkey_credentials WHERE id = ? AND user_id = ?",
  )
    .bind(credentialId, user.id)
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    deleted: true,
    id: credentialId,
  });
}

export async function handleRegenerateRecoveryCodes(request, env) {
  await ensureTrackCSchema(env.DB);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const stepUp = await requireStepUp(request, env, user, "account_security");
  if (!stepUp.ok) return stepUp.errorResponse;

  const consumedGrant = await consumeStepUpGrant(env, stepUp.grant.id, "account_security");
  if (!consumedGrant.ok) return consumedGrant.errorResponse;

  const codeBatch = await generateRecoveryCodeBatch(user.id);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM user_recovery_codes WHERE user_id = ?").bind(user.id),
    ...codeBatch.entries.map((entry) =>
      env.DB.prepare(
        "INSERT INTO user_recovery_codes (id, user_id, code_hash) VALUES (?, ?, ?)",
      ).bind(entry.id, entry.userId, entry.codeHash),
    ),
  ]);

  return jsonResponse({
    ok: true,
    status: 200,
    recoveryCodes: codeBatch.plaintext,
  });
}

export async function handleRecoveryVerify(request, env) {
  await ensureTrackCSchema(env.DB);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const ip = clientIp(request);
  const ipRate = await checkEdgeRateLimit(env, "RL_AUTH", `rec_ip:${ip}`, 20, 60_000);
  if (!ipRate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Too many recovery attempts." },
      429,
      { "Retry-After": String(ipRate.retryAfterSeconds || 60) },
    );
  }

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const handle = String(body.handle ?? "").trim().toLowerCase();
  const normalizedCode = normalizeRecoveryCode(body.code ?? "");
  if (!HANDLE_RE.test(handle) || normalizedCode.length < 8) {
    return jsonResponse(
      { ok: false, status: 400, error: "Valid handle and recovery code are required." },
      400,
    );
  }

  const acctRate = await checkEdgeRateLimit(env, "RL_AUTH", `rec_h:${ip}:${handle}`, 10, 60_000);
  if (!acctRate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Too many recovery attempts for this account." },
      429,
      { "Retry-After": String(acctRate.retryAfterSeconds || 60) },
    );
  }

  const userRow = await env.DB.prepare(
    "SELECT id, handle, display_name, passkey_user_id, role, email_lookup, email_verified_at, trust_tier FROM users WHERE handle = ?",
  )
    .bind(handle)
    .first();
  if (!userRow) {
    await sha256Hex(normalizedCode);
    return jsonResponse(
      { ok: false, status: 401, code: "INVALID_RECOVERY_CODE", error: "Invalid handle or recovery code." },
      401,
    );
  }

  const codeHash = await sha256Hex(normalizedCode);
  const now = Date.now();
  const consumed = await env.DB.prepare(
    "UPDATE user_recovery_codes SET consumed_at = ? WHERE user_id = ? AND code_hash = ? AND consumed_at IS NULL RETURNING id",
  )
    .bind(now, userRow.id, codeHash)
    .first();

  if (!consumed) {
    return jsonResponse(
      { ok: false, status: 401, code: "INVALID_RECOVERY_CODE", error: "Invalid handle or recovery code." },
      401,
    );
  }

  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userRow.id),
    env.DB.prepare("DELETE FROM step_up_grants WHERE user_id = ?").bind(userRow.id),
    env.DB.prepare("UPDATE mcp_tokens SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL").bind(userRow.id),
  ]);

  const session = await createSession(env, userRow.id);
  const remRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM user_recovery_codes WHERE user_id = ? AND consumed_at IS NULL",
  )
    .bind(userRow.id)
    .first();
  const effectiveRole = await resolveEffectiveRoleWithEmail(
    userRow.handle,
    userRow.role,
    env,
    userRow.email_lookup,
  );

  return jsonResponse(
    {
      ok: true,
      status: 200,
      verified: true,
      recovered: true,
      remainingRecoveryCodes: Number(remRow?.cnt || 0),
      user: {
        id: userRow.id,
        handle: userRow.handle,
        displayName: userRow.display_name,
        role: effectiveRole,
        emailVerified: Boolean(userRow.email_verified_at),
        trustTier: Number(userRow.trust_tier ?? 1),
      },
    },
    200,
    { "Set-Cookie": buildSessionCookie(session.token) },
  );
}

export async function handleEmailRegisterStart(request, env) {
  await ensureTrackCSchema(env.DB);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const ip = clientIp(request);
  const ipRate = await checkEdgeRateLimit(env, "RL_AUTH", `email_reg_ip:${ip}`, 20, 60_000);
  if (!ipRate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Too many email verification requests." },
      429,
      { "Retry-After": String(ipRate.retryAfterSeconds || 60) },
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
  const normalizedEmail = normalizeEmail(body.email);
  if (!normalizedEmail) {
    return jsonResponse(
      { ok: false, status: 400, code: "INVALID_EMAIL", error: "Enter a valid email address." },
      400,
    );
  }

  if (!isEmailProviderConfigured(env, request.url)) {
    return jsonResponse(
      {
        ok: false,
        status: 503,
        code: "EMAIL_PROVIDER_UNCONFIGURED",
        error: "Outbound email verification is not configured on this server.",
      },
      503,
    );
  }
  if (!getEmailTokenSigningSecret(env, request.url)) {
    return jsonResponse(
      {
        ok: false,
        status: 503,
        code: "EMAIL_SIGNING_SECRET_UNCONFIGURED",
        error: "Email verification signing secret is not configured on this server.",
      },
      503,
    );
  }
  if (!isEmailPepperConfigured(env)) {
    return jsonResponse(
      {
        ok: false,
        status: 503,
        code: "EMAIL_PEPPER_UNCONFIGURED",
        error: "Email hashing pepper is not configured on this server.",
      },
      503,
    );
  }

  const existingHandle = await env.DB.prepare("SELECT id FROM users WHERE handle = ?")
    .bind(handle)
    .first();
  if (existingHandle) {
    return jsonResponse({ ok: false, status: 409, error: "Handle is already registered." }, 409);
  }

  const emailLookup = await computeEmailLookup(normalizedEmail, env);
  const emailRate = await checkEdgeRateLimit(env, "RL_AUTH", `email_reg_addr:${emailLookup}`, 5, 300_000);
  if (!emailRate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Too many verification emails requested for this address." },
      429,
      { "Retry-After": String(emailRate.retryAfterSeconds || 60) },
    );
  }

  const existingByEmail = await env.DB.prepare("SELECT id FROM users WHERE email_lookup = ?")
    .bind(emailLookup)
    .first();
  if (existingByEmail) {
    return jsonResponse({
      ok: true,
      status: 200,
      sent: true,
      handle,
      expiresInSeconds: Math.floor(EMAIL_TOKEN_TTL_MS / 1000),
      message: "If that address is available, a 6-digit verification code and magic link have been sent.",
    });
  }

  const { emailSalt, emailHash } = await createSaltedEmailRecord(normalizedEmail, env);
  const code = generateSixDigitCode();
  const magicToken = generateMagicToken();
  const codeHash = await sha256Hex(code);
  const magicHash = await sha256Hex(magicToken);
  const tokenId = crypto.randomUUID();
  const expiresAt = Date.now() + EMAIL_TOKEN_TTL_MS;

  await env.DB.prepare(
    "DELETE FROM email_tokens WHERE purpose = 'register' AND (email_lookup = ? OR expires_at <= ?)",
  )
    .bind(emailLookup, Date.now())
    .run();

  await env.DB.prepare(
    "INSERT INTO email_tokens (id, purpose, handle, email_lookup, email_salt, email_hash, code_hash, magic_hash, max_attempts, expires_at) VALUES (?, 'register', ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      tokenId,
      handle,
      emailLookup,
      emailSalt,
      emailHash,
      codeHash,
      magicHash,
      MAX_EMAIL_TOKEN_ATTEMPTS,
      expiresAt,
    )
    .run();

  const { expectedOrigin } = getRpContext(request, env);
  const magicUrl = `${expectedOrigin}/?emailVerifyToken=${encodeURIComponent(magicToken)}&handle=${encodeURIComponent(handle)}#auth`;
  const mailRes = await sendAuthEmail(env, {
    to: normalizedEmail,
    purpose: "register",
    code,
    magicUrl,
    handle,
    requestUrl: request.url,
  });
  if (!mailRes.ok) {
    await env.DB.prepare("DELETE FROM email_tokens WHERE id = ?").bind(tokenId).run().catch(() => {});
    return jsonResponse(
      {
        ok: false,
        status: mailRes.status || 502,
        code: mailRes.code || "EMAIL_DELIVERY_FAILED",
        error: mailRes.error || "Failed to send verification email.",
      },
      mailRes.status || 502,
    );
  }

  return jsonResponse({
    ok: true,
    status: 200,
    sent: true,
    mode: mailRes.mode,
    handle,
    expiresInSeconds: Math.floor(EMAIL_TOKEN_TTL_MS / 1000),
    ...(mailRes.devCode ? { devCode: mailRes.devCode, devMagicUrl: mailRes.devMagicUrl } : {}),
    message: "Verification code and magic link sent.",
  });
}

export async function handleEmailRegisterVerify(request, env) {
  await ensureTrackCSchema(env.DB);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const ip = clientIp(request);
  const ipRate = await checkEdgeRateLimit(env, "RL_AUTH", `email_regv_ip:${ip}`, 30, 60_000);
  if (!ipRate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Too many email verification attempts." },
      429,
      { "Retry-After": String(ipRate.retryAfterSeconds || 60) },
    );
  }

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }
  if (!getEmailTokenSigningSecret(env, request.url)) {
    return jsonResponse(
      {
        ok: false,
        status: 503,
        code: "EMAIL_SIGNING_SECRET_UNCONFIGURED",
        error: "Email verification signing secret is not configured on this server.",
      },
      503,
    );
  }
  if (!isEmailPepperConfigured(env)) {
    return jsonResponse(
      {
        ok: false,
        status: 503,
        code: "EMAIL_PEPPER_UNCONFIGURED",
        error: "Email hashing pepper is not configured on this server.",
      },
      503,
    );
  }

  const now = Date.now();
  const magicToken = typeof body.magicToken === "string" ? body.magicToken.trim() : "";
  let tokenRow = null;

  if (magicToken) {
    const magicHash = await sha256Hex(magicToken);
    tokenRow = await env.DB.prepare(
      "SELECT * FROM email_tokens WHERE purpose = 'register' AND magic_hash = ? AND consumed_at IS NULL AND expires_at > ? LIMIT 1",
    )
      .bind(magicHash, now)
      .first();
    if (!tokenRow) {
      return jsonResponse(
        { ok: false, status: 400, code: "INVALID_VERIFICATION_TOKEN", error: "Verification link is invalid or expired." },
        400,
      );
    }
  } else {
    const handle = String(body.handle ?? "").trim().toLowerCase();
    const normalizedEmail = normalizeEmail(body.email);
    const cleanCode = String(body.code ?? "").replace(/\D/g, "");
    if (!HANDLE_RE.test(handle) || !normalizedEmail || !/^\d{6}$/.test(cleanCode)) {
      return jsonResponse(
        { ok: false, status: 400, error: "Valid handle, email address, and 6-digit code are required." },
        400,
      );
    }
    const emailLookup = await computeEmailLookup(normalizedEmail, env);
    tokenRow = await env.DB.prepare(
      "SELECT * FROM email_tokens WHERE purpose = 'register' AND handle = ? AND email_lookup = ? AND consumed_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
    )
      .bind(handle, emailLookup, now)
      .first();
    if (!tokenRow) {
      return jsonResponse(
        { ok: false, status: 401, code: "EMAIL_CODE_INVALID", error: "Invalid or expired verification code." },
        401,
      );
    }
    if (Number(tokenRow.attempts || 0) >= Number(tokenRow.max_attempts || MAX_EMAIL_TOKEN_ATTEMPTS)) {
      return jsonResponse(
        {
          ok: false,
          status: 429,
          code: "EMAIL_CODE_LOCKED",
          error: "Too many failed verification code attempts. Request a new code.",
        },
        429,
      );
    }
    const submittedHash = await sha256Hex(cleanCode);
    const hashValid = timingSafeEqualHex(submittedHash, tokenRow.code_hash);
    const saltedOk = await verifySaltedEmailHash(normalizedEmail, tokenRow.email_salt, tokenRow.email_hash, env);
    if (!hashValid || !saltedOk) {
      const nextAttempts = Number(tokenRow.attempts || 0) + 1;
      await env.DB.prepare("UPDATE email_tokens SET attempts = attempts + 1 WHERE id = ?")
        .bind(tokenRow.id)
        .run();
      if (nextAttempts >= Number(tokenRow.max_attempts || MAX_EMAIL_TOKEN_ATTEMPTS)) {
        return jsonResponse(
          {
            ok: false,
            status: 429,
            code: "EMAIL_CODE_LOCKED",
            error: "Too many failed verification code attempts. Request a new code.",
          },
          429,
        );
      }
      return jsonResponse(
        { ok: false, status: 401, code: "EMAIL_CODE_INVALID", error: "Invalid verification code." },
        401,
      );
    }
  }

  const consumed = await env.DB.prepare(
    "UPDATE email_tokens SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL RETURNING id",
  )
    .bind(now, tokenRow.id)
    .first();
  if (!consumed) {
    return jsonResponse(
      { ok: false, status: 400, code: "INVALID_VERIFICATION_TOKEN", error: "Verification token was already used." },
      400,
    );
  }

  const existingByEmail = await env.DB.prepare("SELECT id FROM users WHERE email_lookup = ?")
    .bind(tokenRow.email_lookup)
    .first();
  if (existingByEmail) {
    return jsonResponse(
      {
        ok: false,
        status: 409,
        code: "EMAIL_ALREADY_REGISTERED",
        error: "That email address is already linked to an account. Use Passkey Recovery instead.",
      },
      409,
    );
  }

  const expiresAt = now + EMAIL_TOKEN_TTL_MS;
  const emailVerificationToken = await signEmailVerificationToken(
    {
      cid: tokenRow.id,
      handle: tokenRow.handle,
      emailLookup: tokenRow.email_lookup,
      emailSalt: tokenRow.email_salt,
      emailHash: tokenRow.email_hash,
      exp: expiresAt,
    },
    env,
    request.url,
  );

  return jsonResponse({
    ok: true,
    status: 200,
    verified: true,
    handle: tokenRow.handle,
    emailVerificationToken,
    expiresAt,
  });
}

export async function handleEmailRecoveryStart(request, env) {
  await ensureTrackCSchema(env.DB);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const ip = clientIp(request);
  const ipRate = await checkEdgeRateLimit(env, "RL_AUTH", `email_rec_ip:${ip}`, 20, 60_000);
  if (!ipRate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Too many recovery requests." },
      429,
      { "Retry-After": String(ipRate.retryAfterSeconds || 60) },
    );
  }

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }
  const normalizedEmail = normalizeEmail(body.email);
  if (!normalizedEmail) {
    return jsonResponse(
      { ok: false, status: 400, code: "INVALID_EMAIL", error: "Enter a valid email address." },
      400,
    );
  }
  const rawHandle = typeof body.handle === "string" ? body.handle.trim().toLowerCase() : "";
  if (rawHandle && !HANDLE_RE.test(rawHandle)) {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        error: "Invalid handle. Use 2-32 lowercase letters, digits, '-' or '_', starting with alphanumeric.",
      },
      400,
    );
  }

  if (!isEmailProviderConfigured(env, request.url)) {
    return jsonResponse(
      {
        ok: false,
        status: 503,
        code: "EMAIL_PROVIDER_UNCONFIGURED",
        error: "Outbound email recovery is not configured on this server.",
      },
      503,
    );
  }
  if (!isEmailPepperConfigured(env)) {
    return jsonResponse(
      {
        ok: false,
        status: 503,
        code: "EMAIL_PEPPER_UNCONFIGURED",
        error: "Email hashing pepper is not configured on this server.",
      },
      503,
    );
  }

  const emailLookup = await computeEmailLookup(normalizedEmail, env);
  const addrRate = await checkEdgeRateLimit(env, "RL_AUTH", `email_rec_addr:${ip}:${emailLookup}`, 5, 300_000);
  if (!addrRate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Too many recovery requests for this address." },
      429,
      { "Retry-After": String(addrRate.retryAfterSeconds || 60) },
    );
  }

  const userRow = rawHandle
    ? await env.DB.prepare(
        "SELECT id, handle, email_lookup, email_salt, email_hash FROM users WHERE handle = ? AND email_lookup = ?",
      )
        .bind(rawHandle, emailLookup)
        .first()
    : await env.DB.prepare(
        "SELECT id, handle, email_lookup, email_salt, email_hash FROM users WHERE email_lookup = ?",
      )
        .bind(emailLookup)
        .first();

  let devFields = {};
  if (
    userRow &&
    userRow.email_salt &&
    userRow.email_hash &&
    (await verifySaltedEmailHash(normalizedEmail, userRow.email_salt, userRow.email_hash, env))
  ) {
    const code = generateSixDigitCode();
    const magicToken = generateMagicToken();
    const codeHash = await sha256Hex(code);
    const magicHash = await sha256Hex(magicToken);
    const tokenId = crypto.randomUUID();
    const expiresAt = Date.now() + EMAIL_TOKEN_TTL_MS;

    await env.DB.prepare(
      "DELETE FROM email_tokens WHERE purpose = 'recovery' AND (user_id = ? OR expires_at <= ?)",
    )
      .bind(userRow.id, Date.now())
      .run();

    await env.DB.prepare(
      "INSERT INTO email_tokens (id, purpose, user_id, handle, email_lookup, email_salt, email_hash, code_hash, magic_hash, max_attempts, expires_at) VALUES (?, 'recovery', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(
        tokenId,
        userRow.id,
        userRow.handle,
        userRow.email_lookup,
        userRow.email_salt,
        userRow.email_hash,
        codeHash,
        magicHash,
        MAX_EMAIL_TOKEN_ATTEMPTS,
        expiresAt,
      )
      .run();

    const { expectedOrigin } = getRpContext(request, env);
    const magicUrl = `${expectedOrigin}/?recoveryToken=${encodeURIComponent(magicToken)}#auth`;
    const mailRes = await sendAuthEmail(env, {
      to: normalizedEmail,
      purpose: "recovery",
      code,
      magicUrl,
      handle: userRow.handle,
      requestUrl: request.url,
    });
    if (!mailRes.ok) {
      await env.DB.prepare("DELETE FROM email_tokens WHERE id = ?").bind(tokenId).run().catch(() => {});
    } else if (mailRes.devCode) {
      devFields = { devCode: mailRes.devCode, devMagicUrl: mailRes.devMagicUrl };
    }
  }

  return jsonResponse({
    ok: true,
    status: 200,
    sent: true,
    expiresInSeconds: Math.floor(EMAIL_TOKEN_TTL_MS / 1000),
    ...devFields,
    message: "If an account matches those details, a 6-digit recovery code and magic link have been sent.",
  });
}

export async function handleEmailRecoveryVerify(request, env) {
  await ensureTrackCSchema(env.DB);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const ip = clientIp(request);
  const ipRate = await checkEdgeRateLimit(env, "RL_AUTH", `email_recv_ip:${ip}`, 20, 60_000);
  if (!ipRate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Too many recovery attempts." },
      429,
      { "Retry-After": String(ipRate.retryAfterSeconds || 60) },
    );
  }

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }
  if (!isEmailPepperConfigured(env)) {
    return jsonResponse(
      {
        ok: false,
        status: 503,
        code: "EMAIL_PEPPER_UNCONFIGURED",
        error: "Email hashing pepper is not configured on this server.",
      },
      503,
    );
  }

  const now = Date.now();
  const magicToken = typeof body.magicToken === "string" ? body.magicToken.trim() : "";
  let tokenRow = null;

  if (magicToken) {
    const magicHash = await sha256Hex(magicToken);
    tokenRow = await env.DB.prepare(
      "SELECT * FROM email_tokens WHERE purpose = 'recovery' AND magic_hash = ? AND consumed_at IS NULL AND expires_at > ? LIMIT 1",
    )
      .bind(magicHash, now)
      .first();
    if (!tokenRow) {
      return jsonResponse(
        { ok: false, status: 401, code: "INVALID_RECOVERY_TOKEN", error: "Invalid or expired recovery link." },
        401,
      );
    }
  } else {
    const normalizedEmail = normalizeEmail(body.email);
    const rawHandle = typeof body.handle === "string" ? body.handle.trim().toLowerCase() : "";
    const cleanCode = String(body.code ?? "").replace(/\D/g, "");
    if (!normalizedEmail || !/^\d{6}$/.test(cleanCode) || (rawHandle && !HANDLE_RE.test(rawHandle))) {
      return jsonResponse(
        { ok: false, status: 400, error: "Valid email address and 6-digit recovery code are required." },
        400,
      );
    }
    const emailLookup = await computeEmailLookup(normalizedEmail, env);
    tokenRow = rawHandle
      ? await env.DB.prepare(
          "SELECT * FROM email_tokens WHERE purpose = 'recovery' AND handle = ? AND email_lookup = ? AND consumed_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
        )
          .bind(rawHandle, emailLookup, now)
          .first()
      : await env.DB.prepare(
          "SELECT * FROM email_tokens WHERE purpose = 'recovery' AND email_lookup = ? AND consumed_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
        )
          .bind(emailLookup, now)
          .first();
    if (!tokenRow) {
      return jsonResponse(
        { ok: false, status: 401, code: "INVALID_RECOVERY_CODE", error: "Invalid or expired recovery code." },
        401,
      );
    }
    if (Number(tokenRow.attempts || 0) >= Number(tokenRow.max_attempts || MAX_EMAIL_TOKEN_ATTEMPTS)) {
      return jsonResponse(
        {
          ok: false,
          status: 429,
          code: "EMAIL_CODE_LOCKED",
          error: "Too many failed recovery code attempts. Request a new recovery email.",
        },
        429,
      );
    }
    const submittedHash = await sha256Hex(cleanCode);
    const hashValid = timingSafeEqualHex(submittedHash, tokenRow.code_hash);
    const saltedOk = await verifySaltedEmailHash(normalizedEmail, tokenRow.email_salt, tokenRow.email_hash, env);
    if (!hashValid || !saltedOk) {
      const nextAttempts = Number(tokenRow.attempts || 0) + 1;
      await env.DB.prepare("UPDATE email_tokens SET attempts = attempts + 1 WHERE id = ?")
        .bind(tokenRow.id)
        .run();
      if (nextAttempts >= Number(tokenRow.max_attempts || MAX_EMAIL_TOKEN_ATTEMPTS)) {
        return jsonResponse(
          {
            ok: false,
            status: 429,
            code: "EMAIL_CODE_LOCKED",
            error: "Too many failed recovery code attempts. Request a new recovery email.",
          },
          429,
        );
      }
      return jsonResponse(
        { ok: false, status: 401, code: "INVALID_RECOVERY_CODE", error: "Invalid recovery code." },
        401,
      );
    }
  }

  const consumed = await env.DB.prepare(
    "UPDATE email_tokens SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL RETURNING id",
  )
    .bind(now, tokenRow.id)
    .first();
  if (!consumed) {
    return jsonResponse(
      { ok: false, status: 401, code: "INVALID_RECOVERY_TOKEN", error: "Recovery token was already used." },
      401,
    );
  }

  const userRow = await env.DB.prepare(
    "SELECT id, handle, display_name, passkey_user_id, role, email_lookup, email_verified_at, trust_tier FROM users WHERE id = ?",
  )
    .bind(tokenRow.user_id)
    .first();
  if (!userRow) {
    return jsonResponse({ ok: false, status: 404, error: "Account not found." }, 404);
  }

  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userRow.id),
    env.DB.prepare("DELETE FROM step_up_grants WHERE user_id = ?").bind(userRow.id),
    env.DB.prepare("UPDATE mcp_tokens SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL").bind(userRow.id),
    env.DB.prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, datetime('now')), trust_tier = CASE WHEN trust_tier < 2 THEN 2 ELSE trust_tier END WHERE id = ?").bind(userRow.id),
  ]);

  const session = await createSession(env, userRow.id);
  const effectiveRole = await resolveEffectiveRoleWithEmail(
    userRow.handle,
    userRow.role,
    env,
    userRow.email_lookup,
  );
  const nextTrustTier = Math.max(Number(userRow.trust_tier ?? 1), 2);

  return jsonResponse(
    {
      ok: true,
      status: 200,
      verified: true,
      recovered: true,
      method: magicToken ? "email_magic_link" : "email_code",
      user: {
        id: userRow.id,
        handle: userRow.handle,
        displayName: userRow.display_name,
        role: effectiveRole,
        emailVerified: true,
        trustTier: nextTrustTier,
      },
    },
    200,
    { "Set-Cookie": buildSessionCookie(session.token) },
  );
}
