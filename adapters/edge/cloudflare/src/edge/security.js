/**
 * Edge Security Helpers:
 * - Strict handle/slug validation
 * - Recursive prototype-pollution stripping on parsed JSON objects
 * - Strict CSP and hardening HTTP headers
 * - HTML escaping and safe JSON response helpers
 */

export const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;
export const FORBIDDEN_PROP_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const CSP_HEADER =
  "default-src 'self'; script-src 'self'; worker-src 'self'; manifest-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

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

export function sanitizePlainObject(value, depth = 0) {
  if (depth > 24) return null;
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "boolean" || t === "number" || t === "string") return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePlainObject(item, depth + 1));
  }
  if (t === "object") {
    const out = {};
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_PROP_KEYS.has(key)) continue;
      out[key] = sanitizePlainObject(value[key], depth + 1);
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

export async function readJsonBody(request, { optional = false } = {}) {
  const raw = await request.text();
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
  if (rateLimitBuckets.size > 5000) {
    for (const [k, entry] of rateLimitBuckets.entries()) {
      if (entry.resetAt <= now) {
        rateLimitBuckets.delete(k);
      }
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
