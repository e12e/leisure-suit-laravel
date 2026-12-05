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
