/**
 * Zero-Plaintext Salted Email Hashing, Pluggable Outbound Mailer,
 * and Pre-Registered Super-Admin Email Matching.
 */

import { assertAllowedUpstreamUrl, escapeHtml, scrubSecrets } from "./security.js";

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const EMAIL_TOKEN_TTL_MS = 15 * 60 * 1000;
export const MAX_EMAIL_TOKEN_ATTEMPTS = 5;

const LOCAL_DEV_EMAIL_PEPPER = "lsl-dev-email-pepper-local-only";

export function normalizeEmail(rawEmail) {
  const clean = String(rawEmail ?? "").trim().toLowerCase();
  if (!clean || clean.length > 254 || !EMAIL_RE.test(clean)) {
    return "";
  }
  return clean;
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64Url(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function timingSafeEqualHex(aHex, bHex) {
  const a = String(aHex || "").toLowerCase();
  const b = String(bHex || "").toLowerCase();
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function resolveEmailProvider(env) {
  const explicit = String(env?.EMAIL_PROVIDER || "").trim().toLowerCase();
  if (explicit) {
    return explicit;
  }
  if (typeof env?.RESEND_API_KEY === "string" && env.RESEND_API_KEY.trim()) return "resend";
  if (typeof env?.POSTMARK_SERVER_TOKEN === "string" && env.POSTMARK_SERVER_TOKEN.trim()) return "postmark";
  if (typeof env?.MAILGUN_API_KEY === "string" && env.MAILGUN_API_KEY.trim()) return "mailgun";
  if (typeof env?.BREVO_API_KEY === "string" && env.BREVO_API_KEY.trim()) return "brevo";
  if (typeof env?.EMAIL_WEBHOOK_URL === "string" && env.EMAIL_WEBHOOK_URL.trim()) return "webhook";
  return null;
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

function isConsoleAllowed(env, requestUrl = "") {
  if (String(env?.ALLOW_CONSOLE_EMAIL || "").trim().toLowerCase() === "true") {
    return true;
  }
  const configuredOrigin = String(env?.WEBAUTHN_ORIGIN || "").trim();
  if (configuredOrigin) {
    if (!isLocalHostname(configuredOrigin)) return false;
    return requestUrl ? isLocalHostname(requestUrl) : true;
  }
  return isLocalHostname(requestUrl);
}

export function isEmailProviderConfigured(env, requestUrl = "") {
  const provider = resolveEmailProvider(env);
  if (!provider) return false;
  if (provider === "resend") {
    return Boolean(typeof env?.RESEND_API_KEY === "string" && env.RESEND_API_KEY.trim());
  }
  if (provider === "postmark") {
    return Boolean(typeof env?.POSTMARK_SERVER_TOKEN === "string" && env.POSTMARK_SERVER_TOKEN.trim());
  }
  if (provider === "mailgun") {
    return Boolean(
      typeof env?.MAILGUN_API_KEY === "string" &&
        env.MAILGUN_API_KEY.trim() &&
        typeof env?.MAILGUN_DOMAIN === "string" &&
        env.MAILGUN_DOMAIN.trim(),
    );
  }
  if (provider === "brevo") {
    return Boolean(typeof env?.BREVO_API_KEY === "string" && env.BREVO_API_KEY.trim());
  }
  if (provider === "webhook") {
    return Boolean(typeof env?.EMAIL_WEBHOOK_URL === "string" && env.EMAIL_WEBHOOK_URL.trim());
  }
  if (provider === "console") {
    return isConsoleAllowed(env, requestUrl);
  }
  return false;
}

export function isEmailVerificationRequired(env, requestUrl = "") {
  const explicit = String(env?.EMAIL_VERIFICATION_REQUIRED || "").trim().toLowerCase();
  if (explicit === "false") return false;
  if (explicit === "true") return true;
  return isEmailProviderConfigured(env, requestUrl);
}

function resolveEmailPepper(env) {
  const raw =
    env?.EMAIL_HASH_PEPPER ||
    env?.BYOK_MASTER_KEY ||
    env?.VAULT_MASTER_KEY ||
    env?.CHALLENGE_SIGNING_SECRET ||
    "";
  const clean = typeof raw === "string" ? raw.trim() : "";
  if (clean) return clean;
  const provider = resolveEmailProvider(env);
  const nonConsoleProvider = Boolean(provider && provider !== "console");
  const configuredOrigin = String(env?.WEBAUTHN_ORIGIN || "").trim();
  const nonLocalOrigin = Boolean(configuredOrigin && !isLocalHostname(configuredOrigin));
  if (isEmailVerificationRequired(env) || nonConsoleProvider || nonLocalOrigin) {
    throw new Error("EMAIL_PEPPER_UNCONFIGURED: configure EMAIL_HASH_PEPPER or BYOK_MASTER_KEY.");
  }
  return LOCAL_DEV_EMAIL_PEPPER;
}

export function isEmailPepperConfigured(env) {
  try {
    return Boolean(resolveEmailPepper(env));
  } catch {
    return false;
  }
}

async function importEmailHmacKey(env) {
  const pepper = resolveEmailPepper(env);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`lsl-email-hmac-key-v1:${pepper}`),
  );
  return crypto.subtle.importKey(
    "raw",
    digest,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

async function hmacSha256Hex(key, text) {
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return bytesToHex(new Uint8Array(mac));
}

export async function computeEmailLookup(rawEmail, env) {
  const normalized = normalizeEmail(rawEmail);
  if (!normalized) return "";
  const key = await importEmailHmacKey(env);
  return hmacSha256Hex(key, `lsl-email-lookup-v1:${normalized}`);
}

export async function createSaltedEmailRecord(rawEmail, env) {
  const normalized = normalizeEmail(rawEmail);
  if (!normalized) {
    throw new Error("Invalid email address.");
  }
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const emailSalt = bytesToBase64Url(saltBytes);
  const key = await importEmailHmacKey(env);
  const emailLookup = await hmacSha256Hex(key, `lsl-email-lookup-v1:${normalized}`);
  const emailHash = await hmacSha256Hex(key, `lsl-email-verify-v1:${emailSalt}:${normalized}`);
  return { emailLookup, emailSalt, emailHash };
}

export async function verifySaltedEmailHash(rawEmail, emailSalt, expectedHash, env) {
  const normalized = normalizeEmail(rawEmail);
  if (!normalized || !emailSalt || !expectedHash) return false;
  const key = await importEmailHmacKey(env);
  const actualHash = await hmacSha256Hex(key, `lsl-email-verify-v1:${emailSalt}:${normalized}`);
  return timingSafeEqualHex(actualHash, expectedHash);
}

export function generateSixDigitCode() {
  const limit = 1_000_000;
  const ceiling = Math.floor(0x1_0000_0000 / limit) * limit;
  while (true) {
    const buf = crypto.getRandomValues(new Uint32Array(1));
    if (buf[0] < ceiling) {
      return String(buf[0] % limit).padStart(6, "0");
    }
  }
}

export function generateMagicToken() {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function buildEmailContent({ purpose, code, magicUrl, handle }) {
  const isRecovery = purpose === "recovery";
  const subject = isRecovery
    ? "Leisure Suit Laravel — Account Recovery Code & Magic Link"
    : "Leisure Suit Laravel — Verify Your Email Address";
  const actionLabel = isRecovery ? "Recover Account & Sign In" : "Verify Email & Continue Registration";
  const introLine = isRecovery
    ? "A passkey recovery request was started for your Leisure Suit Laravel account."
    : `Verify your email address to complete passkey registration${handle ? ` for @${handle}` : ""}.`;
  const safeCode = escapeHtml(code);
  const safeUrl = escapeHtml(magicUrl);
  const text = [
    introLine,
    "",
    `Single-use 6-digit code (expires in 15 minutes): ${code}`,
    "",
    `Or open this single-use magic link in your browser:`,
    magicUrl,
    "",
    "Your email address is not stored in plaintext; only a salted cryptographic hash is kept for verification and recovery.",
    "If you did not request this, you can safely ignore this message.",
  ].join("\n");
  const html = `<!doctype html>
<html lang="en">
<body style="font-family: system-ui, -apple-system, sans-serif; background:#f8f7f3; color:#1b1e23; padding:24px; margin:0;">
  <div style="max-width:540px; margin:0 auto; background:#ffffff; border:1px solid #d8d4c8; border-radius:8px; padding:24px;">
    <h1 style="font-family:Georgia, serif; font-size:20px; margin:0 0 12px;">Leisure Suit Laravel</h1>
    <p style="line-height:1.55; margin:0 0 16px;">${escapeHtml(introLine)}</p>
    <p style="margin:0 0 6px; font-size:13px; color:#525866;">Single-use 6-digit code (expires in 15 minutes):</p>
    <p style="font-family:ui-monospace, monospace; font-size:26px; font-weight:700; letter-spacing:4px; background:#f1efe9; border:1px solid #d8d4c8; border-radius:6px; padding:12px 16px; margin:0 0 18px; text-align:center;">${safeCode}</p>
    <p style="margin:0 0 18px;"><a href="${safeUrl}" style="display:inline-block; background:#1456b8; color:#ffffff; text-decoration:none; padding:10px 16px; border-radius:6px; font-weight:600;">${actionLabel}</a></p>
    <p style="font-size:12px; color:#525866; line-height:1.5; margin:0;">Only a salted cryptographic hash of your email is retained for future recovery. If you did not request this, ignore this email.</p>
  </div>
</body>
</html>`;
  return { subject, text, html };
}

function isAllowedWebhookUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol === "https:") return !u.username && !u.password;
    if (u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost")) {
      return !u.username && !u.password;
    }
    return false;
  } catch {
    return false;
  }
}

export async function sendAuthEmail(env, { to, purpose, code, magicUrl, handle = "", requestUrl = "" }) {
  const normalized = normalizeEmail(to);
  if (!normalized) {
    return { ok: false, status: 400, code: "INVALID_EMAIL", error: "Valid email address is required." };
  }
  const provider = resolveEmailProvider(env);
  if (!provider || !isEmailProviderConfigured(env, requestUrl)) {
    return {
      ok: false,
      status: 503,
      code: "EMAIL_PROVIDER_UNCONFIGURED",
      error: "Outbound email provider is not configured on this server.",
    };
  }
  const from = String(env?.EMAIL_FROM || "Leisure Suit Laravel <auth@lsl.updraft.work>").trim();
  const { subject, text, html } = buildEmailContent({ purpose, code, magicUrl, handle });

  if (provider === "console") {
    console.log(`[LSL-MAIL console] toHash=${await computeEmailLookup(normalized, env)} purpose=${purpose} code=${code} url=${magicUrl}`);
    return { ok: true, mode: "console", devCode: code, devMagicUrl: magicUrl };
  }

  let url;
  let reqInit;
  let secretToScrub = "";

  if (provider === "resend") {
    url = "https://api.resend.com/emails";
    secretToScrub = String(env.RESEND_API_KEY).trim();
    if (!assertAllowedUpstreamUrl(url)) {
      return { ok: false, status: 500, error: "Disallowed Resend endpoint." };
    }
    reqInit = {
      method: "POST",
      redirect: "manual",
      ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(15_000) } : {}),
      headers: {
        authorization: `Bearer ${secretToScrub}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ from, to: [normalized], subject, text, html }),
    };
  } else if (provider === "postmark") {
    url = "https://api.postmarkapp.com/email";
    secretToScrub = String(env.POSTMARK_SERVER_TOKEN).trim();
    if (!assertAllowedUpstreamUrl(url)) {
      return { ok: false, status: 500, error: "Disallowed Postmark endpoint." };
    }
    reqInit = {
      method: "POST",
      redirect: "manual",
      ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(15_000) } : {}),
      headers: {
        "x-postmark-server-token": secretToScrub,
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ From: from, To: normalized, Subject: subject, TextBody: text, HtmlBody: html }),
    };
  } else if (provider === "mailgun") {
    const region = String(env?.MAILGUN_REGION || "").trim().toLowerCase() === "eu" ? "api.eu.mailgun.net" : "api.mailgun.net";
    const domain = String(env.MAILGUN_DOMAIN || "").trim();
    url = `https://${region}/v3/${encodeURIComponent(domain)}/messages`;
    secretToScrub = String(env.MAILGUN_API_KEY).trim();
    if (!assertAllowedUpstreamUrl(url)) {
      return { ok: false, status: 500, error: "Disallowed Mailgun endpoint." };
    }
    const form = new URLSearchParams({ from, to: normalized, subject, text, html });
    const basic = btoa(`api:${secretToScrub}`);
    reqInit = {
      method: "POST",
      redirect: "manual",
      ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(15_000) } : {}),
      headers: {
        authorization: `Basic ${basic}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    };
  } else if (provider === "brevo") {
    url = "https://api.brevo.com/v3/smtp/email";
    secretToScrub = String(env.BREVO_API_KEY).trim();
    if (!assertAllowedUpstreamUrl(url)) {
      return { ok: false, status: 500, error: "Disallowed Brevo endpoint." };
    }
    const senderMatch = from.match(/^(.*?)<([^>]+)>$/);
    const sender = senderMatch
      ? { name: senderMatch[1].trim() || "Leisure Suit Laravel", email: senderMatch[2].trim() }
      : { name: "Leisure Suit Laravel", email: from };
    reqInit = {
      method: "POST",
      redirect: "manual",
      ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(15_000) } : {}),
      headers: {
        "api-key": secretToScrub,
        "content-type": "application/json",
      },
      body: JSON.stringify({ sender, to: [{ email: normalized }], subject, textContent: text, htmlContent: html }),
    };
  } else if (provider === "webhook") {
    url = String(env.EMAIL_WEBHOOK_URL || "").trim();
    secretToScrub = String(env?.EMAIL_WEBHOOK_TOKEN || "").trim();
    if (!isAllowedWebhookUrl(url)) {
      return { ok: false, status: 400, error: "Disallowed email webhook URL." };
    }
    reqInit = {
      method: "POST",
      redirect: "manual",
      ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(15_000) } : {}),
      headers: {
        "content-type": "application/json",
        ...(secretToScrub ? { authorization: `Bearer ${secretToScrub}` } : {}),
      },
      body: JSON.stringify({ from, to: normalized, purpose, subject, text, html, code, magicUrl }),
    };
  } else {
    return {
      ok: false,
      status: 503,
      code: "EMAIL_PROVIDER_UNCONFIGURED",
      error: `Unsupported EMAIL_PROVIDER '${provider}'.`,
    };
  }

  try {
    const res = await fetch(url, reqInit);
    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        status: 502,
        code: "EMAIL_DELIVERY_FAILED",
        error: `Email provider returned unexpected redirect (${res.status}).`,
      };
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      return {
        ok: false,
        status: 502,
        code: "EMAIL_DELIVERY_FAILED",
        error: `Email delivery failed (${res.status}): ${scrubSecrets(detail.slice(0, 300), [secretToScrub])}`,
      };
    }
    return { ok: true, mode: provider };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: "EMAIL_DELIVERY_FAILED",
      error: scrubSecrets(err?.message || "Email delivery failed.", [secretToScrub]),
    };
  }
}

export async function matchSuperAdminEmailLookup(emailLookup, env) {
  if (!emailLookup) return false;
  const rawHashes = String(env?.SUPER_ADMIN_EMAIL_HASHES || "");
  for (const part of rawHashes.split(",")) {
    const clean = part.trim().toLowerCase();
    if (clean && timingSafeEqualHex(clean, emailLookup)) {
      return true;
    }
  }
  if (!isEmailPepperConfigured(env)) return false;
  const rawEmails = String(env?.SUPER_ADMIN_EMAILS || "");
  for (const part of rawEmails.split(",")) {
    const cleanEmail = normalizeEmail(part);
    if (!cleanEmail) continue;
    const h = await computeEmailLookup(cleanEmail, env);
    if (h && timingSafeEqualHex(h, emailLookup)) {
      return true;
    }
  }
  return false;
}
