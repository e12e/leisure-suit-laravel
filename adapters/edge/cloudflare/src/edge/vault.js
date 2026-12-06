/**
 * Encrypted Write-Only BYOK Vault (AES-256-GCM + HKDF-SHA256 + opportunistic WebAuthn PRF).
 */

import { assertSameOrigin, ensureTrackCSchema, getSessionUser, requireStepUp } from "./auth.js";
import { jsonResponse, readJsonBody, sanitizePlainObject } from "./security.js";

export const VAULT_PROVIDERS = new Set([
  "gemini",
  "openrouter",
  "cloudflare_pages",
  "github_pages",
  "neocities",
]);

const SECRET_META_KEY_RE = /(?:api[_-]?key|secret|token|password|passphrase|credential|private[_-]?key)/i;

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(raw) {
  const clean = String(raw ?? "").trim().replace(/-/g, "+").replace(/_/g, "/");
  if (!clean) {
    throw new Error("Empty base64 input");
  }
  const padLen = (4 - (clean.length % 4)) % 4;
  const padded = clean + "=".repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Decode BYOK_MASTER_KEY bytes from base64/base64url (>= 32 decoded bytes) or raw UTF-8 (>= 32 bytes).
 * Padded base64 strings ending with "=" are strictly decoded as base64 (>= 32 decoded bytes required).
 * Unpadded base64/base64url strings decoding to >= 32 bytes (e.g. 43+ char 256-bit keys) use decoded bytes;
 * otherwise strings of >= 32 UTF-8 bytes (e.g. 32-char hex or >= 32-byte passphrases) use UTF-8 bytes.
 * Strings shorter than 32 UTF-8 bytes (e.g. "dG9vLXNob3J0") and padded base64 < 32 bytes return null.
 */
export function decodeMasterKeyBytes(env) {
  const raw = typeof env?.BYOK_MASTER_KEY === "string" ? env.BYOK_MASTER_KEY.trim() : "";
  if (!raw) return null;

  if (raw.endsWith("=")) {
    if (!/^[A-Za-z0-9+/_-]+={1,2}$/.test(raw) || raw.length % 4 !== 0) {
      return null;
    }
    try {
      const decoded = base64ToBytes(raw);
      return decoded.byteLength >= 32 ? decoded : null;
    } catch {
      return null;
    }
  }

  if (/^[A-Za-z0-9+/_-]+$/.test(raw) && raw.length % 4 !== 1) {
    try {
      const decoded = base64ToBytes(raw);
      if (decoded.byteLength >= 32) {
        return decoded;
      }
    } catch {
      // Fall through to UTF-8 check
    }
  }

  const utf8Bytes = new TextEncoder().encode(raw);
  return utf8Bytes.byteLength >= 32 ? utf8Bytes : null;
}

export function isMasterKeyConfigured(env) {
  return decodeMasterKeyBytes(env) !== null;
}

function buildAad(userId, provider, boundCredentialId, keyVersion = 1) {
  return new TextEncoder().encode(
    `${String(userId)}|${String(provider)}|${String(boundCredentialId)}|v${Number(keyVersion || 1)}`,
  );
}

async function deriveUserAesKey(masterKeyBytes, user, keyVersion, usages) {
  const baseKey = await crypto.subtle.importKey("raw", masterKeyBytes, "HKDF", false, ["deriveKey"]);
  const salt = new TextEncoder().encode(`${String(user.id)}:${String(user.passkey_user_id)}`);
  const info = new TextEncoder().encode(`lsl-byok-vault-v${Number(keyVersion || 1)}`);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

export async function encryptSecretForUser(
  env,
  { user, provider, boundCredentialId, keyVersion = 1, plaintext },
) {
  const masterKeyBytes = decodeMasterKeyBytes(env);
  if (!masterKeyBytes) {
    throw new Error("BYOK_MASTER_KEY is unconfigured or shorter than 32 bytes.");
  }
  const aesKey = await deriveUserAesKey(masterKeyBytes, user, keyVersion, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = buildAad(user.id, provider, boundCredentialId, keyVersion);
  const ptBytes = new TextEncoder().encode(String(plaintext));
  const ctBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    aesKey,
    ptBytes,
  );
  return {
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(new Uint8Array(ctBuf)),
  };
}

export async function decryptSecretForUser(env, { user, row }) {
  const masterKeyBytes = decodeMasterKeyBytes(env);
  if (!masterKeyBytes) {
    return {
      ok: false,
      status: 503,
      code: "MASTER_KEY_UNCONFIGURED",
      error: "BYOK vault master key is not configured.",
    };
  }
  if (!row) {
    return {
      ok: false,
      status: 412,
      code: "VAULT_KEY_MISSING",
      error: "No vaulted secret found for provider.",
    };
  }
  if (row.scheme === "webauthn-prf-v1") {
    return {
      ok: false,
      status: 422,
      code: "PRF_UNWRAP_REQUIRED",
      error: "Secret uses WebAuthn PRF wrapping and requires client passkey unwrap.",
    };
  }

  try {
    const keyVersion = Number(row.key_version || 1);
    const aesKey = await deriveUserAesKey(masterKeyBytes, user, keyVersion, ["decrypt"]);
    const iv = base64ToBytes(row.iv_b64);
    const ciphertext = base64ToBytes(row.ciphertext_b64);
    const aad = buildAad(user.id, row.provider, row.bound_credential_id, keyVersion);
    const ptBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: aad },
      aesKey,
      ciphertext,
    );
    const apiKey = new TextDecoder().decode(ptBuf);
    let metadata = {};
    try {
      const parsed = JSON.parse(row.metadata_json || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        metadata = parsed;
      }
    } catch {
      metadata = {};
    }
    return { ok: true, apiKey, scheme: row.scheme, metadata, keyVersion };
  } catch {
    return {
      ok: false,
      status: 422,
      code: "VAULT_DECRYPT_FAILED",
      error: "Vaulted secret integrity check failed.",
    };
  }
}

export async function resolveProviderSecret(env, user, provider) {
  if (!isMasterKeyConfigured(env)) {
    return {
      ok: false,
      status: 503,
      code: "MASTER_KEY_UNCONFIGURED",
      error: "BYOK vault master key is not configured.",
    };
  }
  await ensureTrackCSchema(env.DB);
  const row = await env.DB.prepare(
    "SELECT * FROM user_secrets WHERE user_id = ? AND provider = ?",
  )
    .bind(user.id, provider)
    .first();
  if (!row) {
    return {
      ok: false,
      status: 412,
      code: "VAULT_KEY_MISSING",
      error: `No vaulted key configured for ${provider}.`,
    };
  }
  return decryptSecretForUser(env, { user, row });
}

function stripSecretMetaValue(value, depth = 0) {
  if (depth > 24) return null;
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "boolean" || t === "number" || t === "string") return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripSecretMetaValue(item, depth + 1));
  }
  if (t === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_META_KEY_RE.test(k)) continue;
      out[k] = stripSecretMetaValue(v, depth + 1);
    }
    return out;
  }
  return null;
}

function sanitizeVaultMetadata(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const cleaned = sanitizePlainObject(raw);
  if (!cleaned || typeof cleaned !== "object" || Array.isArray(cleaned)) {
    return {};
  }
  return stripSecretMetaValue(cleaned) || {};
}

export async function handleListVaultKeys(request, env) {
  await ensureTrackCSchema(env.DB);
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }

  const rowsResult = await env.DB.prepare(
    "SELECT provider, scheme, bound_credential_id, key_version, key_hint, metadata_json, created_at, updated_at, last_used_at FROM user_secrets WHERE user_id = ? ORDER BY provider ASC",
  )
    .bind(user.id)
    .all();

  const keys = (rowsResult?.results || []).map((row) => {
    let metadata = {};
    try {
      metadata = JSON.parse(row.metadata_json || "{}");
    } catch {
      metadata = {};
    }
    return {
      provider: row.provider,
      scheme: row.scheme,
      boundCredentialId: row.bound_credential_id,
      keyVersion: Number(row.key_version || 1),
      keyHint: row.key_hint,
      metadata,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastUsedAt: row.last_used_at ?? null,
    };
  });

  return jsonResponse({
    ok: true,
    status: 200,
    masterConfigured: isMasterKeyConfigured(env),
    keys,
  });
}

export async function handlePutVaultKey(request, env, rawProvider) {
  await ensureTrackCSchema(env.DB);
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const stepUp = await requireStepUp(request, env, user, "vault_write");
  if (!stepUp.ok) return stepUp.errorResponse;

  const provider = String(rawProvider || "").trim().toLowerCase();
  if (!VAULT_PROVIDERS.has(provider)) {
    return jsonResponse({ ok: false, status: 400, error: "Unsupported vault provider." }, 400);
  }

  if (!isMasterKeyConfigured(env)) {
    return jsonResponse(
      {
        ok: false,
        status: 503,
        code: "MASTER_KEY_UNCONFIGURED",
        error: "BYOK vault master key is not configured.",
      },
      503,
    );
  }

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const rawApiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  const prfWrapped =
    body.prfWrapped && typeof body.prfWrapped === "object" && !Array.isArray(body.prfWrapped)
      ? body.prfWrapped
      : null;

  const existing = await env.DB.prepare(
    "SELECT id, key_version FROM user_secrets WHERE user_id = ? AND provider = ?",
  )
    .bind(user.id, provider)
    .first();
  const nextVersion = existing ? Number(existing.key_version || 1) + 1 : 1;
  const boundCredentialId = stepUp.grant.credential_id;

  let scheme;
  let ivB64;
  let ciphertextB64;
  let keyHint;

  if (rawApiKey.length > 0) {
    if (rawApiKey.length > 4096) {
      return jsonResponse({ ok: false, status: 413, error: "apiKey exceeds 4096 character limit." }, 413);
    }
    scheme = "worker-hkdf-v1";
    const enc = await encryptSecretForUser(env, {
      user,
      provider,
      boundCredentialId,
      keyVersion: nextVersion,
      plaintext: rawApiKey,
    });
    ivB64 = enc.ivB64;
    ciphertextB64 = enc.ciphertextB64;
    keyHint = rawApiKey.length > 6 ? `....${rawApiKey.slice(-4)}` : "....";
  } else if (prfWrapped) {
    const rawIv = typeof prfWrapped.ivB64 === "string" ? prfWrapped.ivB64.trim() : "";
    const rawCt = typeof prfWrapped.ciphertextB64 === "string" ? prfWrapped.ciphertextB64.trim() : "";
    if (!rawIv || !rawCt) {
      return jsonResponse(
        { ok: false, status: 400, error: "Missing prfWrapped ivB64 or ciphertextB64." },
        400,
      );
    }
    if (rawCt.length > 8192) {
      return jsonResponse(
        { ok: false, status: 413, error: "prfWrapped payload exceeds maximum length." },
        413,
      );
    }
    let ivBytes;
    try {
      ivBytes = base64ToBytes(rawIv);
      base64ToBytes(rawCt);
    } catch {
      return jsonResponse({ ok: false, status: 400, error: "Invalid base64 in prfWrapped." }, 400);
    }
    if (ivBytes.byteLength !== 12) {
      return jsonResponse(
        { ok: false, status: 400, error: "prfWrapped ivB64 must decode to 12 bytes." },
        400,
      );
    }
    scheme = "webauthn-prf-v1";
    ivB64 = rawIv;
    ciphertextB64 = rawCt;
    keyHint = "....prf1";
  } else {
    return jsonResponse(
      { ok: false, status: 400, error: "apiKey must be a non-empty string." },
      400,
    );
  }

  const metadata = sanitizeVaultMetadata(body.metadata);
  const metadataJson = JSON.stringify(metadata);
  if (metadataJson.length > 4096) {
    return jsonResponse({ ok: false, status: 413, error: "metadata exceeds 4096 byte limit." }, 413);
  }
  const secretId = existing?.id || crypto.randomUUID();

  await env.DB.prepare(
    `INSERT INTO user_secrets (
      id, user_id, provider, scheme, bound_credential_id, key_version, iv_b64, ciphertext_b64, key_hint, metadata_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    ON CONFLICT(user_id, provider) DO UPDATE SET
      scheme = excluded.scheme,
      bound_credential_id = excluded.bound_credential_id,
      key_version = excluded.key_version,
      iv_b64 = excluded.iv_b64,
      ciphertext_b64 = excluded.ciphertext_b64,
      key_hint = excluded.key_hint,
      metadata_json = excluded.metadata_json,
      updated_at = datetime('now')`,
  )
    .bind(
      secretId,
      user.id,
      provider,
      scheme,
      boundCredentialId,
      nextVersion,
      ivB64,
      ciphertextB64,
      keyHint,
      metadataJson,
    )
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    key: {
      provider,
      scheme,
      boundCredentialId,
      keyVersion: nextVersion,
      keyHint,
      metadata,
    },
  });
}

export async function handleDeleteVaultKey(request, env, rawProvider) {
  await ensureTrackCSchema(env.DB);
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const stepUp = await requireStepUp(request, env, user, "vault_write");
  if (!stepUp.ok) return stepUp.errorResponse;

  const provider = String(rawProvider || "").trim().toLowerCase();
  if (!VAULT_PROVIDERS.has(provider)) {
    return jsonResponse({ ok: false, status: 400, error: "Unsupported vault provider." }, 400);
  }

  await env.DB.prepare("DELETE FROM user_secrets WHERE user_id = ? AND provider = ?")
    .bind(user.id, provider)
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    deleted: true,
    provider,
  });
}
