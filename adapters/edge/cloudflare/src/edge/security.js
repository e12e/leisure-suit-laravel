/**
 * Edge Security Helpers:
 * - Strict handle/slug validation
 * - Recursive prototype-pollution stripping on parsed JSON objects
 * - Strict CSP and hardening HTTP headers
 * - HTML escaping and safe JSON response helpers
 */

export const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const FORBIDDEN_PROP_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function normalizeEmail(raw) {
  const clean = String(raw ?? "").trim().toLowerCase();
  if (!clean || clean.length > 254 || !EMAIL_RE.test(clean)) return "";
  return clean;
}
export const MAX_JSON_BODY_BYTES = 256 * 1024;
export const MAX_SANITIZE_NODES = 10_000;

export const CSP_HEADER =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; manifest-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' https: data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function validateHandle(raw) {
  const clean = String(raw ?? "").trim().toLowerCase();
  return HANDLE_RE.test(clean) ? clean : null;
}

export function validateSlug(raw) {
  const clean = String(raw ?? "").trim().toLowerCase();
  return SLUG_RE.test(clean) ? clean : null;
}

export function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function sanitizePlainObject(value, depth = 0, budget = { count: 0 }) {
  if (depth > 24 || budget.count > MAX_SANITIZE_NODES) return null;
  if (value === null || value === undefined) return value;
  budget.count += 1;
  const t = typeof value;
  if (t === "boolean" || t === "number" || t === "string") return value;
  if (Array.isArray(value)) {
    const arr = [];
    for (const item of value) {
      if (budget.count > MAX_SANITIZE_NODES) break;
      arr.push(sanitizePlainObject(item, depth + 1, budget));
    }
    return arr;
  }
  if (t === "object") {
    const out = {};
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_PROP_KEYS.has(key)) continue;
      if (budget.count > MAX_SANITIZE_NODES) break;
      out[key] = sanitizePlainObject(value[key], depth + 1, budget);
    }
    return out;
  }
  return null;
}

export function copySafeProperties(target, source) {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return target;
  }
  for (const key of Object.keys(source)) {
    if (!FORBIDDEN_PROP_KEYS.has(key)) {
      target[key] = sanitizePlainObject(source[key]);
    }
  }
  return target;
}

export function withSecurityHeaders(response) {
  const nextHeaders = new Headers(response.headers);
  nextHeaders.set("Content-Security-Policy", CSP_HEADER);
  nextHeaders.set("Permissions-Policy", "camera=(self), microphone=(self), geolocation=(), payment=(), usb=()");
  nextHeaders.set("X-Content-Type-Options", "nosniff");
  nextHeaders.set("Referrer-Policy", "no-referrer");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: nextHeaders,
  });
}

export function jsonResponse(payload, status = 200, headers = {}) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "application/json; charset=utf-8");
  responseHeaders.set("Cache-Control", "no-store");
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify(payload), {
    status,
    headers: responseHeaders,
  });
}

export function htmlResponse(html, status = 200, headers = {}) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "text/html; charset=utf-8");
  responseHeaders.set("Cache-Control", "no-store");
  return withSecurityHeaders(
    new Response(html, {
      status,
      headers: responseHeaders,
    }),
  );
}

export async function readBoundedText(request, maxBytes = MAX_JSON_BODY_BYTES) {
  const clHeader = request.headers?.get?.("content-length");
  if (clHeader !== null && clHeader !== undefined && clHeader !== "") {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > maxBytes) {
      return null;
    }
  }
  const body = request?.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const bytes = value instanceof Uint8Array ? value : new Uint8Array(value || 0);
        totalBytes += bytes.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(bytes);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore lock release failures on aborted streams
      }
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
  }
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > maxBytes) {
    return null;
  }
  return raw;
}

export async function readJsonBody(request, { optional = false, maxBytes = MAX_JSON_BODY_BYTES } = {}) {
  const raw = await readBoundedText(request, maxBytes);
  if (raw === null) {
    return null;
  }
  if (!raw || !raw.trim()) {
    return optional ? {} : null;
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? sanitizePlainObject(parsed)
      : null;
  } catch {
    return null;
  }
}

export function parsePublishedFlag(rawValue, fallbackValue) {
  if (rawValue === undefined) {
    return { ok: true, value: fallbackValue };
  }
  if (typeof rawValue === "boolean") {
    return { ok: true, value: rawValue ? 1 : 0 };
  }
  if (rawValue === 0 || rawValue === 1) {
    return { ok: true, value: rawValue };
  }
  return { ok: false, value: fallbackValue };
}

export const ALLOWED_UPSTREAM_HOSTS = new Set([
  "generativelanguage.googleapis.com",
  "openrouter.ai",
  "api.cloudflare.com",
  "api.github.com",
  "neocities.org",
  "api.resend.com",
  "api.postmarkapp.com",
  "api.mailgun.net",
  "api.eu.mailgun.net",
  "api.brevo.com",
]);

export const FORBIDDEN_ENDPOINT_OVERRIDE_KEYS = [
  "baseUrl",
  "base_url",
  "endpoint",
  "apiUrl",
  "api_url",
  "upstreamUrl",
  "upstream_url",
  "targetUrl",
  "target_url",
  "url",
  "host",
  "origin",
];

export function hasForbiddenEndpointOverride(body, depth = 0) {
  if (!body || typeof body !== "object" || depth > 4) return false;
  if (Array.isArray(body)) {
    return body.some((item) => hasForbiddenEndpointOverride(item, depth + 1));
  }
  for (const key of FORBIDDEN_ENDPOINT_OVERRIDE_KEYS) {
    if (Object.hasOwn(body, key)) {
      const val = body[key];
      if (val !== undefined && val !== null && String(val).trim() !== "") {
        return true;
      }
    }
  }
  for (const nestedKey of ["config", "options", "upstream"]) {
    if (Object.hasOwn(body, nestedKey) && hasForbiddenEndpointOverride(body[nestedKey], depth + 1)) {
      return true;
    }
  }
  return false;
}

export function assertAllowedUpstreamUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ""));
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port !== "" && parsed.port !== "443") return false;
    return ALLOWED_UPSTREAM_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

const SCRUB_PATTERNS = [
  new RegExp("\\bBearer\\s+[A-Za-z0-9._\\-+/=]{8,}", "gi"),
  new RegExp("\\bBasic\\s+[A-Za-z0-9._\\-+/=]{8,}", "gi"),
  new RegExp("x-goog-api-key\\s*[:=]\\s*[^\\s,;\"']+", "gi"),
  new RegExp("(?<![A-Za-z0-9_])" + "AI" + "za[0-9A-Za-z_-]{10,}", "g"),
  new RegExp("(?<![A-Za-z0-9_-])" + "sk-[0-9A-Za-z_-]{12,}", "g"),
  new RegExp("(?<![A-Za-z0-9_])" + "(?:ghp|gho|ghu|ghs|github_pat)_[0-9A-Za-z_]{12,}", "g"),
];

export function scrubSecrets(text, knownSecrets = []) {
  let out = String(text ?? "");
  if (!out) return out;
  const secrets = Array.isArray(knownSecrets) ? knownSecrets : [knownSecrets];
  for (const raw of secrets) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (trimmed.length < 4) continue;
    out = out.split(trimmed).join("[REDACTED]");
    try {
      const encoded = encodeURIComponent(trimmed);
      if (encoded && encoded !== trimmed) {
        out = out.split(encoded).join("[REDACTED]");
      }
    } catch {
      // Ignore encoding edge cases
    }
  }
  for (const re of SCRUB_PATTERNS) {
    out = out.replace(re, (match) => {
      if (/^bearer\s+/i.test(match)) return "Bearer [REDACTED]";
      if (/^basic\s+/i.test(match)) return "Basic [REDACTED]";
      if (/^x-goog-api-key/i.test(match)) return "x-goog-api-key=[REDACTED]";
      return "[REDACTED]";
    });
  }
  return out;
}

export function scrubSecretPrefixes(text, secretsToScrub) {
  const out = String(text ?? "");
  if (!out) return out;
  const secrets = Array.isArray(secretsToScrub) ? secretsToScrub : [secretsToScrub];
  const anchorMap = new Map();
  const addCandidate = (candidate) => {
    if (typeof candidate !== "string" || candidate.length < 8) return;
    const anchor = candidate.slice(0, 8);
    const group = anchorMap.get(anchor);
    if (group) {
      if (!group.includes(candidate)) group.push(candidate);
    } else {
      anchorMap.set(anchor, [candidate]);
    }
  };
  for (const raw of secrets) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    addCandidate(trimmed);
    try {
      const encoded = encodeURIComponent(trimmed);
      if (encoded && encoded !== trimmed) {
        addCandidate(encoded);
      }
    } catch {
      // Ignore encoding edge cases
    }
  }
  if (anchorMap.size === 0) return out;
  const intervals = [];
  for (const [anchor, group] of anchorMap.entries()) {
    let searchFrom = 0;
    while (searchFrom <= out.length - 8) {
      const idx = out.indexOf(anchor, searchFrom);
      if (idx === -1) break;
      let maxMatchLen = 8;
      for (const candidate of group) {
        let len = 8;
        while (
          len < candidate.length &&
          idx + len < out.length &&
          out[idx + len] === candidate[len]
        ) {
          len += 1;
        }
        if (len > maxMatchLen) maxMatchLen = len;
      }
      intervals.push([idx, idx + maxMatchLen]);
      searchFrom = idx + 1;
    }
  }
  if (intervals.length === 0) return out;
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [[intervals[0][0], intervals[0][1]]];
  for (let i = 1; i < intervals.length; i += 1) {
    const [start, end] = intervals[i];
    const last = merged[merged.length - 1];
    if (start <= last[1]) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  const chunks = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) chunks.push(out.slice(cursor, start));
    chunks.push("[REDACTED]");
    cursor = end;
  }
  if (cursor < out.length) chunks.push(out.slice(cursor));
  return chunks.join("");
}

export function scrubBoundedDetail(text, secretsToScrub, maxLen = 500) {
  const pass1 = scrubSecrets(scrubSecretPrefixes(text, secretsToScrub), secretsToScrub);
  const sliced = pass1.slice(0, maxLen);
  return scrubSecrets(scrubSecretPrefixes(sliced, secretsToScrub), secretsToScrub);
}

const rateLimitBuckets = new Map();

export function checkRateLimit(key, maxRequests = 30, windowMs = 60_000) {
  const now = Date.now();
  if (rateLimitBuckets.size >= 5000) {
    for (const [k, entry] of rateLimitBuckets.entries()) {
      if (entry.resetAt <= now) {
        rateLimitBuckets.delete(k);
      }
    }
    while (rateLimitBuckets.size >= 5000) {
      const oldestKey = rateLimitBuckets.keys().next().value;
      if (oldestKey === undefined) break;
      rateLimitBuckets.delete(oldestKey);
    }
  }
  const existing = rateLimitBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, remaining: Math.max(0, maxRequests - 1) };
  }
  if (existing.count >= maxRequests) {
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { ok: false, remaining: 0, retryAfterSeconds };
  }
  existing.count += 1;
  return { ok: true, remaining: Math.max(0, maxRequests - existing.count) };
}

export function clientIp(request) {
  return request?.headers?.get?.("cf-connecting-ip") || "local";
}

export async function checkEdgeRateLimit(env, bindingName, key, maxRequests = 30, windowMs = 60_000) {
  const limiter = env?.[bindingName];
  if (limiter && typeof limiter.limit === "function") {
    const res = await limiter.limit({ key: String(key) });
    return res?.success ? { ok: true } : { ok: false, retryAfterSeconds: 60 };
  }
  return checkRateLimit(`${bindingName}:${key}`, maxRequests, windowMs);
}

// ---------------------------------------------------------------------------
// Edge Positive-Security WAF Engine (Parity with core/waf.rkt, ADR 0029)
// ---------------------------------------------------------------------------

export const WAF_VALID_MODES = ["off", "shadow", "learn", "enforce"];
export const WAF_DEFAULT_SCRIPTS = ["Common", "Latin"];
export const WAF_EXTRA_SCRIPTS = ["Arabic", "Greek", "Cyrillic", "CJK"];
export const WAF_STANDARD_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

const WAF_PROBE_SEGMENTS = new Set([
  ".env",
  ".git",
  ".svn",
  ".hg",
  ".htaccess",
  ".htpasswd",
  "wp-admin",
  "wp-login.php",
  "wp-content",
  "wp-includes",
  "phpmyadmin",
  "pma",
  "xmlrpc.php",
  "cgi-bin",
  "actuator",
  "config.php",
  "server-status",
  "passwd",
]);

const WAF_PROBE_EXTENSIONS = [
  ".php",
  ".phtml",
  ".asp",
  ".aspx",
  ".jsp",
  ".cgi",
  ".bak",
  ".sql",
  ".ini",
  ".env",
];

const WAF_SENSITIVE_SUBSTRINGS = [
  "cookie",
  "authorization",
  "password",
  "passwd",
  "token",
  "secret",
  "api-key",
  "api_key",
  "auth",
];

const WAF_SENSITIVE_EXACT = new Set([
  "cookie",
  "set-cookie",
  "authorization",
  "proxy-authorization",
  "x-admin-token",
  "x-api-key",
  "x-auth-token",
  "x-goog-api-key",
  "password",
  "passwd",
  "pass",
  "token",
  "secret",
  "apikey",
  "api_key",
  "access_token",
  "refresh_token",
  "magic_token",
  "session",
  "session_token",
  "client_secret",
  "sig",
  "signature",
  "auth",
  "code",
  "key",
  "credential",
  "private_key",
  "recovery_code",
]);

const WAF_PROMOTABLE_RULES = new Set([
  "waf-route-disallowed",
  "waf-route-method",
  "waf-query-key-disallowed",
  "waf-form-key-disallowed",
  "waf-unicode-script",
  "waf-body-too-large",
]);

const WAF_ASCII_KEY_RE = /^[A-Za-z0-9._-]{1,64}$/;
const WAF_ASCII_HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/;

export function normalizeWafMode(raw, fallback = "enforce") {
  const clean = String(raw || "").trim().toLowerCase();
  return WAF_VALID_MODES.includes(clean) ? clean : fallback;
}

export function isWafSensitiveKey(name) {
  const lower = String(name || "").trim().toLowerCase();
  if (!lower) return false;
  if (WAF_SENSITIVE_EXACT.has(lower)) return true;
  return WAF_SENSITIVE_SUBSTRINGS.some((sub) => lower.includes(sub));
}

function classifyCodePointScript(cp) {
  if (
    (cp >= 0x41 && cp <= 0x5a) ||
    (cp >= 0x61 && cp <= 0x7a) ||
    (cp >= 0xc0 && cp <= 0xd6) ||
    (cp >= 0xd8 && cp <= 0xf6) ||
    (cp >= 0xf8 && cp <= 0xff) ||
    (cp >= 0x0100 && cp <= 0x024f) ||
    (cp >= 0x1e00 && cp <= 0x1eff)
  ) {
    return "Latin";
  }
  if (
    cp === 9 ||
    cp === 10 ||
    cp === 13 ||
    (cp >= 0x20 && cp <= 0x40) ||
    (cp >= 0x5b && cp <= 0x60) ||
    (cp >= 0x7b && cp <= 0x7e) ||
    (cp >= 0xa0 && cp <= 0xbf) ||
    cp === 0xd7 ||
    cp === 0xf7 ||
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x2010 && cp <= 0x2027) ||
    (cp >= 0x2030 && cp <= 0x205e) ||
    (cp >= 0x2070 && cp <= 0x20cf) ||
    (cp >= 0x2100 && cp <= 0x22ff)
  ) {
    return "Common";
  }
  if ((cp >= 0x0370 && cp <= 0x03ff) || (cp >= 0x1f00 && cp <= 0x1fff)) return "Greek";
  if ((cp >= 0x0400 && cp <= 0x04ff) || (cp >= 0x0500 && cp <= 0x052f)) return "Cyrillic";
  if (
    (cp >= 0x0600 && cp <= 0x06ff) ||
    (cp >= 0x0750 && cp <= 0x077f) ||
    (cp >= 0x08a0 && cp <= 0x08ff)
  ) {
    return "Arabic";
  }
  if (
    (cp >= 0x3000 && cp <= 0x30ff) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xff00 && cp <= 0xffef)
  ) {
    return "CJK";
  }
  return "Other";
}

function isBidiControl(cp) {
  return (
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069) ||
    cp === 0x200e ||
    cp === 0x200f ||
    cp === 0x061c
  );
}

function isNonChar(cp) {
  const low = cp & 0xffff;
  return (cp >= 0xfdd0 && cp <= 0xfdef) || low === 0xfffe || low === 0xffff;
}

export function checkWafUnicodeText(
  text,
  {
    allowedScripts = WAF_DEFAULT_SCRIPTS,
    allowBodyWhitespace = true,
    decodeJsonEscapes = false,
  } = {},
) {
  const str = String(text ?? "");
  const allowedSet = new Set(allowedScripts);
  const observed = new Set();
  let combiningRun = 0;

  const inspectCp = (cp) => {
    if (cp === 0) return { ok: false, ruleId: "waf-unicode-nul", reason: "NUL character rejected." };
    if (cp >= 0xd800 && cp <= 0xdfff) {
      return { ok: false, ruleId: "waf-unicode-surrogate", reason: "Unpaired Unicode surrogate rejected." };
    }
    if (isNonChar(cp)) {
      return { ok: false, ruleId: "waf-unicode-nonchar", reason: "Unicode non-character rejected." };
    }
    if (isBidiControl(cp)) {
      return { ok: false, ruleId: "waf-unicode-bidi", reason: "Bidirectional spoofing control character rejected." };
    }
    if (cp >= 1 && cp <= 0x1f && !(allowBodyWhitespace && (cp === 9 || cp === 10 || cp === 13))) {
      return { ok: false, ruleId: "waf-unicode-control", reason: "C0 control character rejected." };
    }
    if (cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) {
      return { ok: false, ruleId: "waf-unicode-control", reason: "C1/DEL control character rejected." };
    }
    if (cp >= 0x0300 && cp <= 0x036f) {
      combiningRun += 1;
      if (combiningRun > 3) {
        return { ok: false, ruleId: "waf-unicode-zalgo", reason: "Excessive combining marks (Zalgo run) rejected." };
      }
    } else {
      combiningRun = 0;
    }
    const script = classifyCodePointScript(cp);
    observed.add(script);
    if (!allowedSet.has(script)) {
      return {
        ok: false,
        ruleId: "waf-unicode-script",
        reason: `Disallowed Unicode script (${script}) rejected by policy.`,
      };
    }
    return null;
  };

  for (let i = 0; i < str.length; ) {
    if (decodeJsonEscapes && str[i] === "\\" && str[i + 1] === "u" && i + 6 <= str.length) {
      const hex = str.slice(i + 2, i + 6);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        const cp = Number.parseInt(hex, 16);
        const err = inspectCp(cp);
        if (err) return { ...err, observedScripts: Array.from(observed).sort() };
        i += 6;
        continue;
      }
    }
    const unit = str.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = 0x10000 + ((unit - 0xd800) << 10) + (next - 0xdc00);
        const err = inspectCp(cp);
        if (err) return { ...err, observedScripts: Array.from(observed).sort() };
        i += 2;
        continue;
      }
      const err = inspectCp(unit);
      if (err) return { ...err, observedScripts: Array.from(observed).sort() };
      i += 1;
      continue;
    }
    const err = inspectCp(unit);
    if (err) return { ...err, observedScripts: Array.from(observed).sort() };
    i += 1;
  }

  return { ok: true, ruleId: null, reason: "", observedScripts: Array.from(observed).sort() };
}

export function detectWafScripts(text) {
  const str = String(text ?? "");
  const seen = new Set();
  for (const ch of str) {
    seen.add(classifyCodePointScript(ch.codePointAt(0)));
  }
  return Array.from(seen).sort();
}

export function redactWafHeaders(headers) {
  const out = {};
  if (!headers) return out;
  const entries =
    typeof headers.entries === "function"
      ? Array.from(headers.entries())
      : Array.isArray(headers)
        ? headers
        : Object.entries(headers);
  for (const [rawKey, rawVal] of entries) {
    const key = String(rawKey || "").trim().toLowerCase();
    if (!key || isWafSensitiveKey(key)) continue;
    out[key] = String(rawVal ?? "").slice(0, 160);
  }
  return out;
}

export function redactWafQuery(searchParams) {
  const out = {};
  if (!searchParams) return out;
  const entries =
    typeof searchParams.entries === "function"
      ? Array.from(searchParams.entries())
      : Array.isArray(searchParams)
        ? searchParams
        : Object.entries(searchParams);
  for (const [rawKey, rawVal] of entries) {
    const key = String(rawKey || "").trim();
    if (!key) continue;
    out[key] = isWafSensitiveKey(key) ? "[REDACTED]" : String(rawVal ?? "").slice(0, 120);
  }
  return out;
}

function buildWafFingerprint(method, routeTemplate, queryKeys, formKeys) {
  const qPart = queryKeys.length > 0 ? `?${queryKeys.join(",")}` : "";
  const fPart = formKeys.length > 0 ? `|${formKeys.join(",")}` : "";
  return `${method}:${routeTemplate}${qPart}${fPart}`;
}

export function createEdgeWafState({
  mode = "enforce",
  allowedScripts = WAF_DEFAULT_SCRIPTS,
  maxRingEntries = 500,
  worldTitle = "LSL Edge",
} = {}) {
  return {
    worldTitle,
    mode: normalizeWafMode(mode, "enforce"),
    allowedMethods: [...WAF_STANDARD_METHODS],
    allowedScripts: Array.from(new Set([...WAF_DEFAULT_SCRIPTS, ...allowedScripts])).sort(),
    limits: {
      maxPathLength: 512,
      maxQueryLength: 1024,
      maxHeaderCount: 64,
      maxHeaderLength: 8192,
      maxBodyBytes: MAX_JSON_BODY_BYTES,
      maxJsonDepth: 12,
    },
    allowedCustomRoutes: new Map(),
    learnedRules: [],
    counts: { allowed: 0, denied: 0, shadow: 0, learned: 0 },
    deniedGroups: new Map(),
    learnedShapes: new Map(),
    recentEvents: [],
    dismissedFingerprints: new Set(),
    maxRingEntries,
    seq: 0,
  };
}

let defaultEdgeWafState = null;

export function getEdgeWafState(env = null) {
  if (env?.wafState && typeof env.wafState === "object") {
    return env.wafState;
  }
  if (!defaultEdgeWafState) {
    const envScripts = String(env?.LSL_WAF_SCRIPTS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    defaultEdgeWafState = createEdgeWafState({
      mode: normalizeWafMode(env?.LSL_WAF_MODE, "enforce"),
      allowedScripts: envScripts.length > 0 ? envScripts : WAF_DEFAULT_SCRIPTS,
    });
  }
  return defaultEdgeWafState;
}

export function extractEdgeWafShape(request, { bodyText = "", bodyBytes = 0, bodyKeys = [] } = {}) {
  const url = new URL(request.url);
  const method = String(request.method || "GET").toUpperCase();
  const routeTemplate = url.pathname || "/";
  const queryKeys = Array.from(
    new Set(Array.from(url.searchParams.keys()).map((k) => String(k).trim().toLowerCase()).filter(Boolean)),
  ).sort();
  const formKeys = Array.from(
    new Set(
      (Array.isArray(bodyKeys) ? bodyKeys : [])
        .map((k) => String(k).trim().toLowerCase())
        .filter((k) => k && !isWafSensitiveKey(k)),
    ),
  ).sort();
  const rawCt = String(request.headers?.get?.("content-type") || "").toLowerCase();
  const contentType = rawCt.split(";")[0].trim();
  const scriptSet = new Set();
  if (bodyText && !contentType.startsWith("audio/") && !contentType.startsWith("image/")) {
    for (const sc of detectWafScripts(bodyText)) scriptSet.add(sc);
  }
  for (const val of url.searchParams.values()) {
    for (const sc of detectWafScripts(val)) scriptSet.add(sc);
  }
  const observedScripts = Array.from(scriptSet).sort();
  return {
    fingerprint: buildWafFingerprint(method, routeTemplate, queryKeys, formKeys),
    method,
    routeTemplate,
    queryKeys,
    contentType,
    formKeys,
    bodyBytes: Number(bodyBytes || 0),
    observedScripts,
  };
}

function checkRawPathAndHeaders(request, state, rawHeadersList = null) {
  const url = new URL(request.url);
  const rawPath = url.pathname || "/";
  const rawQuery = url.search ? url.search.slice(1) : "";
  const lowerPath = rawPath.toLowerCase();
  const lowerQuery = rawQuery.toLowerCase();

  // Check raw request URL string before URL normalization erased ".." segments
  const rawUrlStr = String(request.url || "");
  const pathStartIdx = rawUrlStr.indexOf("://");
  const afterHost = pathStartIdx >= 0 ? rawUrlStr.slice(rawUrlStr.indexOf("/", pathStartIdx + 3)) : rawUrlStr;
  const rawTargetOnly = (afterHost.split("?")[0] || "/").toLowerCase();

  const headersEntries = Array.isArray(rawHeadersList)
    ? rawHeadersList
    : Array.from(request.headers?.entries?.() || []);
  if (headersEntries.length > state.limits.maxHeaderCount) {
    return { status: 431, ruleId: "waf-header-limit", reason: "Request exceeds maximum header count." };
  }
  let clCount = 0;
  let hasTe = false;
  for (const [hName, hVal] of headersEntries) {
    const nStr = String(hName || "");
    const vStr = String(hVal ?? "");
    const lowerN = nStr.trim().toLowerCase();
    if (!WAF_ASCII_HEADER_NAME_RE.test(nStr.trim())) {
      return { status: 400, ruleId: "waf-header-invalid", reason: "Invalid header name." };
    }
    if (vStr.length > state.limits.maxHeaderLength) {
      return { status: 431, ruleId: "waf-header-limit", reason: `Header '${lowerN}' exceeds maximum length.` };
    }
    for (let i = 0; i < vStr.length; i += 1) {
      const cp = vStr.charCodeAt(i);
      if (cp === 0) return { status: 400, ruleId: "waf-unicode-nul", reason: "NUL byte rejected in header value." };
      if (cp === 10 || cp === 13) {
        return { status: 400, ruleId: "waf-header-invalid", reason: "CRLF header injection rejected." };
      }
      if (cp !== 9 && (cp < 0x20 || cp > 0x7e)) {
        return { status: 400, ruleId: "waf-header-invalid", reason: "Control or non-ASCII header value rejected." };
      }
    }
    if (lowerN === "content-length") {
      clCount += 1;
      if (!/^\d+$/.test(vStr.trim()) || vStr.includes(",")) {
        return { status: 400, ruleId: "waf-smuggling", reason: "Invalid or duplicate Content-Length header rejected." };
      }
    }
    if (lowerN === "transfer-encoding") {
      hasTe = true;
    }
  }
  if (clCount > 1) {
    return { status: 400, ruleId: "waf-smuggling", reason: "Duplicate Content-Length headers rejected." };
  }
  if (hasTe && clCount > 0) {
    return {
      status: 400,
      ruleId: "waf-smuggling",
      reason: "Conflicting Transfer-Encoding and Content-Length headers rejected.",
    };
  }

  const method = String(request.method || "GET").toUpperCase();
  if (!state.allowedMethods.includes(method)) {
    return { status: 405, ruleId: "waf-method-not-allowed", reason: `HTTP method '${method}' is not allowed.` };
  }
  if (rawPath.length > state.limits.maxPathLength) {
    return { status: 414, ruleId: "waf-path-too-long", reason: "Request path exceeds maximum length." };
  }
  if (rawQuery.length > state.limits.maxQueryLength) {
    return { status: 414, ruleId: "waf-query-too-long", reason: "Query string exceeds maximum length." };
  }
  if (rawTargetOnly.includes("%00") || lowerQuery.includes("%00")) {
    return { status: 400, ruleId: "waf-unicode-nul", reason: "Percent-encoded NUL rejected in request target." };
  }
  if (rawTargetOnly.includes("%25") || lowerQuery.includes("%25")) {
    return { status: 400, ruleId: "waf-double-encoding", reason: "Double percent-encoding rejected." };
  }
  if (rawTargetOnly.includes("\\") || rawTargetOnly.includes("%5c")) {
    return { status: 400, ruleId: "waf-path-invalid", reason: "Backslash rejected in request path." };
  }
  if (
    rawTargetOnly.includes("..") ||
    rawTargetOnly.includes("%2e%2e") ||
    rawTargetOnly.includes("%2e.") ||
    rawTargetOnly.includes(".%2e")
  ) {
    return { status: 403, ruleId: "waf-path-traversal", reason: "Path traversal sequence rejected." };
  }
  for (let i = 0; i < rawPath.length; i += 1) {
    const cp = rawPath.charCodeAt(i);
    if (cp < 0x21 || cp > 0x7e) {
      return { status: 400, ruleId: "waf-ascii-invalid", reason: "Non-ASCII or control character rejected in path." };
    }
  }
  const segs = lowerPath.split("/").filter(Boolean);
  for (const seg of segs) {
    if (
      WAF_PROBE_SEGMENTS.has(seg) ||
      seg.startsWith(".env.") ||
      seg.startsWith(".git") ||
      WAF_PROBE_EXTENSIONS.some((ext) => seg.endsWith(ext))
    ) {
      return { status: 403, ruleId: "waf-probe-path", reason: "Known scanner or probe path rejected." };
    }
  }
  if (lowerPath.includes("/etc/passwd")) {
    return { status: 403, ruleId: "waf-probe-path", reason: "Known scanner or probe path rejected." };
  }

  for (const [qk, qv] of url.searchParams.entries()) {
    if (!WAF_ASCII_KEY_RE.test(qk)) {
      return { status: 400, ruleId: "waf-query-key-invalid", reason: "Unsafe query parameter name rejected." };
    }
    const uCheck = checkWafUnicodeText(qv, {
      allowedScripts: state.allowedScripts,
      allowBodyWhitespace: false,
      decodeJsonEscapes: false,
    });
    if (!uCheck.ok) {
      return { status: 400, ruleId: uCheck.ruleId, reason: uCheck.reason };
    }
  }
  return null;
}

export function evaluateEdgeWafRequest(
  request,
  env = null,
  { bodyText = "", bodyBytes = 0, bodyKeys = [], jsonDepth = 0, rawHeaders = null } = {},
) {
  const state = getEdgeWafState(env);
  const mode = normalizeWafMode(state.mode, "enforce");
  const shape = extractEdgeWafShape(request, { bodyText, bodyBytes, bodyKeys });
  const url = new URL(request.url);

  if (mode === "off") {
    state.counts.allowed += 1;
    return {
      allow: true,
      status: 200,
      ruleId: "waf-off",
      reason: "WAF disabled.",
      mode: "off",
      event: {
        mode: "off",
        action: "allow",
        allow: true,
        status: 200,
        ruleId: "waf-off",
        reason: "WAF disabled.",
        wouldBlock: false,
        promotable: false,
        method: shape.method,
        path: url.pathname.slice(0, 256),
        routeTemplate: shape.routeTemplate,
        queryRedacted: redactWafQuery(url.searchParams),
        headersRedacted: redactWafHeaders(rawHeaders || request.headers),
        fingerprint: shape.fingerprint,
        shape,
      },
    };
  }

  let violation = checkRawPathAndHeaders(request, state, rawHeaders);
  if (!violation && Number(bodyBytes) > state.limits.maxBodyBytes && !url.pathname.startsWith("/api/sites/")) {
    violation = {
      status: 413,
      ruleId: "waf-body-too-large",
      reason: `Request body exceeds limit (${state.limits.maxBodyBytes} bytes).`,
    };
  }
  if (!violation && Number(jsonDepth) > state.limits.maxJsonDepth) {
    violation = {
      status: 400,
      ruleId: "waf-json-depth",
      reason: "JSON nesting depth exceeds policy limit.",
    };
  }
  if (!violation && bodyText && !shape.contentType.startsWith("audio/") && !shape.contentType.startsWith("image/")) {
    const trimmed = bodyText.trim();
    const jsonLike = shape.contentType.includes("json") || trimmed.startsWith("{") || trimmed.startsWith("[");
    const uRes = checkWafUnicodeText(bodyText, {
      allowedScripts: state.allowedScripts,
      allowBodyWhitespace: true,
      decodeJsonEscapes: jsonLike,
    });
    if (!uRes.ok) {
      violation = { status: 400, ruleId: uRes.ruleId, reason: uRes.reason };
    }
  }

  state.seq += 1;
  const nowIso = new Date().toISOString();
  const wouldBlock = Boolean(violation);
  const allow = !violation || mode !== "enforce";
  const action = !violation ? (mode === "learn" ? "learn" : "allow") : mode === "enforce" ? "block" : mode;
  const ruleId = violation ? violation.ruleId : "waf-allow";
  const status = violation ? violation.status : 200;
  const reason = violation ? violation.reason : "Request matches positive-security policy.";
  const promotable = violation ? WAF_PROMOTABLE_RULES.has(violation.ruleId) : false;

  const event = {
    id: `edge-waf-${state.seq}`,
    timestamp: nowIso,
    mode,
    action,
    allow,
    status: allow ? 200 : status,
    ruleId: allow && !wouldBlock ? "waf-allow" : ruleId,
    reason,
    wouldBlock,
    wouldStatus: status,
    wouldRuleId: ruleId,
    promotable,
    method: shape.method,
    path: url.pathname.slice(0, 256),
    routeTemplate: shape.routeTemplate,
    queryKeys: shape.queryKeys,
    queryRedacted: redactWafQuery(url.searchParams),
    headersRedacted: redactWafHeaders(rawHeaders || request.headers),
    formKeys: shape.formKeys,
    bodyBytes: shape.bodyBytes,
    observedScripts: shape.observedScripts,
    fingerprint: shape.fingerprint,
    shape,
  };

  if (!allow) {
    state.counts.denied += 1;
  } else if (mode === "shadow" && wouldBlock) {
    state.counts.shadow += 1;
    state.counts.allowed += 1;
  } else {
    state.counts.allowed += 1;
  }

  if (wouldBlock) {
    state.recentEvents.unshift(event);
    if (state.recentEvents.length > state.maxRingEntries) {
      state.recentEvents.length = state.maxRingEntries;
    }
    if (!state.dismissedFingerprints.has(shape.fingerprint)) {
      const prev = state.deniedGroups.get(shape.fingerprint);
      state.deniedGroups.set(shape.fingerprint, {
        fingerprint: shape.fingerprint,
        count: (prev?.count || 0) + 1,
        lastSeen: nowIso,
        mode,
        status,
        ruleId,
        reason,
        promotable,
        method: shape.method,
        path: event.path,
        routeTemplate: shape.routeTemplate,
        queryKeys: shape.queryKeys,
        formKeys: shape.formKeys,
        bodyBytes: shape.bodyBytes,
        observedScripts: shape.observedScripts,
        shape,
      });
    }
  }

  if (mode === "learn") {
    state.counts.learned += 1;
    const prev = state.learnedShapes.get(shape.fingerprint);
    if (prev || state.learnedShapes.size < state.maxRingEntries) {
      state.learnedShapes.set(shape.fingerprint, {
        fingerprint: shape.fingerprint,
        hits: (prev?.hits || 0) + 1,
        lastSeen: nowIso,
        wouldBlock,
        wouldRuleId: ruleId,
        promotable: !wouldBlock || promotable,
        shape,
      });
    }
  }

  return { allow, status: allow ? 200 : status, ruleId, reason, mode, event };
}

export function approveEdgeWafShape(env, payload = {}) {
  const state = getEdgeWafState(env);
  const fp = typeof payload.fingerprint === "string" ? payload.fingerprint.trim() : "";
  const fromDenied = fp ? state.deniedGroups.get(fp) : null;
  const fromLearned = fp ? state.learnedShapes.get(fp) : null;
  const source = fromDenied || fromLearned;

  if (source && source.promotable === false) {
    return {
      ok: false,
      error: "Refused to approve non-promotable attack shape (traversal, probe, smuggling, or forbidden control).",
    };
  }

  const shape = source?.shape || {
    method: String(payload.method || "GET").toUpperCase(),
    routeTemplate: String(payload.routeTemplate || "").trim(),
    queryKeys: Array.isArray(payload.queryKeys) ? payload.queryKeys : [],
    formKeys: Array.isArray(payload.formKeys) ? payload.formKeys : [],
    observedScripts: Array.isArray(payload.scripts) ? payload.scripts : [],
    bodyBytes: Number(payload.maxBodyBytes || 0),
  };

  if (!shape.routeTemplate || !shape.routeTemplate.startsWith("/") || shape.routeTemplate.includes("*") || shape.routeTemplate.includes("..")) {
    return { ok: false, error: "Invalid or unsafe routeTemplate for narrow allowlist promotion." };
  }
  if (!WAF_STANDARD_METHODS.includes(shape.method)) {
    return { ok: false, error: "Disallowed HTTP method cannot be promoted." };
  }

  const allowScripts =
    Boolean(payload.allowScriptPromotion) ||
    (fromDenied && fromDenied.ruleId === "waf-unicode-script");
  if (allowScripts && Array.isArray(shape.observedScripts)) {
    for (const sc of shape.observedScripts) {
      if (WAF_EXTRA_SCRIPTS.includes(sc) && !state.allowedScripts.includes(sc)) {
        state.allowedScripts.push(sc);
      }
    }
    state.allowedScripts.sort();
  }

  const existing = state.allowedCustomRoutes.get(shape.routeTemplate) || {
    pattern: shape.routeTemplate,
    methods: [],
    queryKeys: [],
    formKeys: [],
    maxBodyBytes: state.limits.maxBodyBytes,
  };
  existing.methods = Array.from(new Set([...existing.methods, shape.method])).sort();
  existing.queryKeys = Array.from(
    new Set([...existing.queryKeys, ...(shape.queryKeys || []).filter((k) => WAF_ASCII_KEY_RE.test(k))]),
  ).sort();
  existing.formKeys = Array.from(
    new Set([...existing.formKeys, ...(shape.formKeys || []).filter((k) => WAF_ASCII_KEY_RE.test(k))]),
  ).sort();
  state.allowedCustomRoutes.set(shape.routeTemplate, existing);

  const resolvedFp = fp || buildWafFingerprint(shape.method, shape.routeTemplate, existing.queryKeys, existing.formKeys);
  if (!state.learnedRules.includes(resolvedFp)) {
    state.learnedRules.push(resolvedFp);
    state.learnedRules.sort();
  }
  if (fp) {
    state.deniedGroups.delete(fp);
    state.learnedShapes.delete(fp);
  }
  return {
    ok: true,
    approved: true,
    fingerprint: resolvedFp,
    allowedScripts: [...state.allowedScripts],
    learnedRuleCount: state.learnedRules.length,
  };
}

export function exportEdgeWafPolicy(env, format = "json") {
  const state = getEdgeWafState(env);
  const fmt = String(format || "json").trim().toLowerCase();
  const routes = [
    { pattern: "/", methods: ["GET", "HEAD", "OPTIONS"], queryKeys: ["site", "world", "mode"], formKeys: [], maxBodyBytes: 0 },
    { pattern: "/api/mcp", methods: ["GET", "POST", "OPTIONS"], queryKeys: [], formKeys: ["jsonrpc", "id", "method", "params"], maxBodyBytes: state.limits.maxBodyBytes },
    { pattern: "/api/admin/waf/status", methods: ["GET", "OPTIONS"], queryKeys: ["limit"], formKeys: [], maxBodyBytes: 0 },
    { pattern: "/api/admin/waf/mode", methods: ["POST", "OPTIONS"], queryKeys: [], formKeys: ["mode"], maxBodyBytes: state.limits.maxBodyBytes },
    { pattern: "/api/admin/waf/approve", methods: ["POST", "OPTIONS"], queryKeys: [], formKeys: ["fingerprint", "method", "routeTemplate"], maxBodyBytes: state.limits.maxBodyBytes },
    { pattern: "/api/admin/waf/dismiss", methods: ["POST", "OPTIONS"], queryKeys: [], formKeys: ["fingerprint"], maxBodyBytes: state.limits.maxBodyBytes },
    { pattern: "/api/admin/waf/export", methods: ["GET", "OPTIONS"], queryKeys: ["format"], formKeys: [], maxBodyBytes: 0 },
    ...Array.from(state.allowedCustomRoutes.values()),
  ];

  if (fmt === "caddy") {
    const paths = routes.map((r) => r.pattern).sort().join(" ");
    const snippet = [
      `# Auto-generated positive-security WAF snippet for ${state.worldTitle}`,
      `# Mode: ${state.mode} | Scripts: ${state.allowedScripts.join(", ")}`,
      "(lsl_waf) {",
      "    @waf_bad_method {",
      `        not method ${state.allowedMethods.join(" ")}`,
      "    }",
      "    respond @waf_bad_method 405",
      "    @waf_probe_or_traversal {",
      "        path_regexp waf_bad (?i)(\\.\\.|%2e%2e|%25|%00|\\\\|/\\.env|/\\.git|/wp-admin|\\.php$)",
      "    }",
      "    respond @waf_probe_or_traversal 403",
      `    @waf_allowed_routes { path ${paths} }`,
      `    @waf_disallowed_route { not path ${paths} }`,
      "    respond @waf_disallowed_route 403",
      "}",
    ].join("\n");
    return { ok: true, status: 200, format: "caddy", snippet };
  }

  if (fmt === "cf" || fmt === "cloudflare") {
    const cfAction = state.mode === "enforce" ? "block" : "log";
    return {
      ok: true,
      status: 200,
      format: "cf",
      ruleset: {
        name: `LSL Positive-Security WAF - ${state.worldTitle}`,
        kind: "zone",
        phase: "http_request_firewall_custom",
        rules: [
          {
            ref: "lsl_waf_methods",
            action: cfAction,
            enabled: true,
            expression: `not (http.request.method in {${state.allowedMethods.map((m) => `"${m}"`).join(" ")}})`,
          },
          {
            ref: "lsl_waf_traversal_probes",
            action: cfAction,
            enabled: true,
            expression:
              'contains(lower(http.request.uri), "..") or contains(lower(http.request.uri), "%2e%2e") or contains(lower(http.request.uri), "%25") or contains(lower(http.request.uri), "%00") or contains(lower(http.request.uri.path), "/.env") or contains(lower(http.request.uri.path), "/.git") or ends_with(lower(http.request.uri.path), ".php")',
          },
        ],
      },
    };
  }

  return {
    ok: true,
    status: 200,
    format: "json",
    policy: {
      worldTitle: state.worldTitle,
      version: 1,
      mode: state.mode,
      allowedMethods: [...state.allowedMethods],
      allowedScripts: [...state.allowedScripts],
      limits: { ...state.limits },
      routes,
      learnedRules: [...state.learnedRules],
    },
  };
}
