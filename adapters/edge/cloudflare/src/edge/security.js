/**
 * Edge Security Helpers:
 * - Strict handle/slug validation
 * - Recursive prototype-pollution stripping on parsed JSON objects
 * - Strict CSP and hardening HTTP headers
 * - HTML escaping and safe JSON response helpers
 * - Thin Cloudflare Workers adapter over the RacketScript-compiled core/waf.rkt engine
 */

import * as wafCore from "./generated/waf-core.js";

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

export const NO_JS_CSP_HEADER =
  "default-src 'self'; script-src 'none'; worker-src 'none'; manifest-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' https: data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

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

export function withSecurityHeaders(response, { csp = CSP_HEADER } = {}) {
  const nextHeaders = new Headers(response.headers);
  nextHeaders.set("Content-Security-Policy", csp || CSP_HEADER);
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

export function htmlResponse(html, status = 200, headers = {}, { csp = CSP_HEADER } = {}) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "text/html; charset=utf-8");
  if (!responseHeaders.has("Cache-Control")) {
    responseHeaders.set("Cache-Control", "no-store");
  }
  return withSecurityHeaders(
    new Response(html, {
      status,
      headers: responseHeaders,
    }),
    { csp },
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
// Edge Positive-Security WAF Adapter (Compiled from core/waf.rkt, ADR 0029)
// ---------------------------------------------------------------------------

export const WAF_VALID_MODES = [...wafCore.WAF_VALID_MODES];
export const WAF_DEFAULT_SCRIPTS = [...wafCore.WAF_DEFAULT_SCRIPTS];
export const WAF_EXTRA_SCRIPTS = [...wafCore.WAF_EXTRA_SCRIPTS];
export const WAF_STANDARD_METHODS = [...wafCore.WAF_STANDARD_METHODS];

function toEntryPairs(input) {
  if (!input) return [];
  if (Array.isArray(input)) return input;
  if (typeof input.entries === "function") return Array.from(input.entries());
  if (typeof input === "object") return Object.entries(input);
  return [];
}

function extractRawRequestTarget(rawUrl) {
  const s = String(rawUrl || "");
  const schemeIdx = s.indexOf("://");
  let target = s;
  if (schemeIdx >= 0) {
    const slashIdx = s.indexOf("/", schemeIdx + 3);
    target = slashIdx >= 0 ? s.slice(slashIdx) : "/";
  }
  const hashIdx = target.indexOf("#");
  if (hashIdx >= 0) target = target.slice(0, hashIdx);
  return target || "/";
}

export function normalizeWafMode(raw, fallback = "enforce") {
  return wafCore.normalizeWafMode(raw, fallback);
}

export function isWafSensitiveKey(name) {
  return Boolean(wafCore.isWafSensitiveKey(name));
}

export function checkWafUnicodeText(text, opts = {}) {
  return wafCore.checkWafUnicodeText(text, opts);
}

export function detectWafScripts(text) {
  return wafCore.detectWafScripts(text);
}

export function redactWafHeaders(headers) {
  return wafCore.redactWafHeaders(toEntryPairs(headers));
}

export function redactWafQuery(searchParams) {
  return wafCore.redactWafQuery(toEntryPairs(searchParams));
}

function syncPolicyData(state, { maxBodyBytesOverride = null } = {}) {
  const mode = normalizeWafMode(state.mode, "enforce");
  const baseRoutes = Array.isArray(state.policy?.routes) ? state.policy.routes : [];
  const routeMap = new Map();
  for (const r of baseRoutes) {
    if (r?.pattern) routeMap.set(r.pattern, r);
  }
  for (const r of state.allowedCustomRoutes.values()) {
    if (r?.pattern) routeMap.set(r.pattern, r);
  }
  const limits = {
    ...state.limits,
    ...(maxBodyBytesOverride !== null ? { maxBodyBytes: maxBodyBytesOverride } : {}),
  };
  return {
    worldTitle: state.worldTitle,
    version: state.policy?.version || 1,
    mode,
    allowedMethods: [...state.allowedMethods],
    allowedScripts: [...state.allowedScripts],
    limits,
    routes: Array.from(routeMap.values()),
    learnedShapes: Array.isArray(state.policy?.learnedShapes) ? state.policy.learnedShapes : [],
  };
}

function buildWafRequestData(request, { bodyText = "", bodyBytes = 0, bodyKeys = [], jsonDepth = 0, rawHeaders = null } = {}) {
  const rawPath = extractRawRequestTarget(request?.url);
  const headers = toEntryPairs(rawHeaders || request?.headers);
  const contentType = String(request?.headers?.get?.("content-type") || "");
  return {
    method: String(request?.method || "GET").toUpperCase(),
    rawPath,
    headers,
    contentType,
    bodyBytes: Number(bodyBytes || 0),
    bodyText: String(bodyText || ""),
    bodyKeys: Array.isArray(bodyKeys) ? bodyKeys : [],
    jsonDepth: Number(jsonDepth || 0),
  };
}

export function createEdgeWafState({
  mode = "enforce",
  allowedScripts = WAF_DEFAULT_SCRIPTS,
  maxRingEntries = 500,
  worldTitle = "LSL Edge",
} = {}) {
  const policy = wafCore.compileDefaultEdgeWafPolicy(mode, allowedScripts, worldTitle);
  return {
    worldTitle: policy.worldTitle,
    mode: policy.mode,
    policy,
    allowedMethods: [...policy.allowedMethods],
    allowedScripts: [...policy.allowedScripts],
    limits: { ...policy.limits },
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
  const policy = wafCore.compileDefaultEdgeWafPolicy("enforce", WAF_DEFAULT_SCRIPTS, "LSL Edge");
  return wafCore.extractWafShape(policy, buildWafRequestData(request, { bodyText, bodyBytes, bodyKeys }));
}

export function evaluateEdgeWafRequest(request, envOrUrl = null, optsOrState = {}, maybeOpts = null) {
  const isLegacyUrlSig =
    envOrUrl instanceof URL && optsOrState && typeof optsOrState === "object" && optsOrState.counts;
  const state = isLegacyUrlSig ? optsOrState : getEdgeWafState(envOrUrl);
  const opts = (isLegacyUrlSig ? maybeOpts : optsOrState) || {};
  const url = envOrUrl instanceof URL ? envOrUrl : new URL(request.url);
  const maxBodyBytesOverride = url.pathname.startsWith("/api/sites/") ? 10 * 1024 * 1024 : null;

  const policyData = syncPolicyData(state, { maxBodyBytesOverride });
  const reqData = buildWafRequestData(request, opts);
  const dec = wafCore.evaluateWafRequest(policyData, reqData, { enforceRoutes: false });
  const mode = dec.mode;

  if (mode === "off") {
    state.counts.allowed += 1;
    return {
      allow: true,
      status: 200,
      ruleId: dec.ruleId,
      reason: dec.reason,
      mode: "off",
      event: dec.event,
    };
  }

  state.seq += 1;
  const nowIso = new Date().toISOString();
  const shape = dec.event.shape;
  const wouldBlock = Boolean(dec.event.wouldBlock);
  const allow = Boolean(dec.allow);
  const status = dec.status;
  const ruleId = dec.ruleId;
  const reason = dec.reason;
  const promotable = Boolean(dec.event.promotable);

  const event = {
    id: `edge-waf-${state.seq}`,
    timestamp: nowIso,
    ...dec.event,
    status: allow ? 200 : status,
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

  const allowScripts =
    Boolean(payload.allowScriptPromotion) ||
    Boolean(fromDenied && fromDenied.ruleId === "waf-unicode-script");

  const prevPolicy = syncPolicyData(state);
  const prevFingerprints = new Set((prevPolicy.learnedShapes || []).map((s) => s.fingerprint));
  const merged = wafCore.mergeWafLearnedShapes(prevPolicy, [shape], allowScripts);
  const matchedRoute = (merged.routes || []).find((r) => r.pattern === shape.routeTemplate);
  const addedShape = (merged.learnedShapes || []).find(
    (s) => s.routeTemplate === shape.routeTemplate && s.method === shape.method,
  );

  if (!matchedRoute || (!addedShape && !prevFingerprints.has(fp))) {
    return { ok: false, error: "Invalid or unsafe shape refused by core WAF merge policy." };
  }

  state.policy = merged;
  state.allowedScripts = [...merged.allowedScripts];
  state.allowedCustomRoutes.set(matchedRoute.pattern, matchedRoute);

  const resolvedFp = fp || addedShape?.fingerprint || `${shape.method}:${shape.routeTemplate}`;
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
  const res = wafCore.exportWafPolicy(syncPolicyData(state), format);
  if (res.format === "json" && res.policy) {
    res.policy.learnedRules = [...state.learnedRules];
  }
  return res;
}

export function compileCandidateWafPolicy(candidate = {}, { mode = "enforce" } = {}) {
  const title = String(candidate?.blueprint?.title || candidate?.title || "LSL Candidate").trim() || "LSL Candidate";
  const routes = Array.isArray(candidate?.blueprint?.routes) ? candidate.blueprint.routes : [];
  const allowedScripts = WAF_DEFAULT_SCRIPTS;

  const compileWafFn = Object.prototype.hasOwnProperty.call(wafCore, "compileWafPolicy")
    ? wafCore["compileWafPolicy"]
    : null;
  if (typeof compileWafFn === "function") {
    try {
      const compiledPolicy = compileWafFn(candidate, { mode, allowedScripts });
      return {
        ok: true,
        usedCoreCompiler: true,
        policy: compiledPolicy,
        errors: [],
      };
    } catch (err) {
      return {
        ok: false,
        usedCoreCompiler: true,
        policy: null,
        errors: [err?.message || "core/waf.rkt compileWafPolicy rejected candidate."],
      };
    }
  }

  const basePolicy = wafCore.compileDefaultEdgeWafPolicy(mode, allowedScripts, title);
  const errors = [];
  const compiledRoutes = [...(Array.isArray(basePolicy.routes) ? basePolicy.routes : [])];

  const titleCheck = wafCore.checkWafUnicodeText(title, { allowedScripts, allowBodyWhitespace: false });
  if (titleCheck && titleCheck.ok === false) {
    errors.push(`Title failed WAF Unicode check (${titleCheck.ruleId}): ${titleCheck.reason}`);
  }

  for (const rm of routes) {
    const rawRoute = String(rm?.route || (rm?.id ? `/${rm.id}` : "")).trim();
    if (!rawRoute) continue;
    const normalized = rawRoute.startsWith("/") ? rawRoute : `/${rawRoute}`;
    if (
      normalized.includes("..") ||
      normalized.includes("\\") ||
      normalized.includes("%") ||
      /\s/.test(normalized)
    ) {
      errors.push(`Unsafe route pattern '${normalized}' rejected by WAF route policy.`);
      continue;
    }
    const evalDecision = wafCore.evaluateWafRequest(
      basePolicy,
      {
        method: "GET",
        rawPath: normalized,
        headers: [],
        contentType: "",
        bodyBytes: 0,
        bodyText: "",
        bodyKeys: [],
        jsonDepth: 0,
      },
      { enforceRoutes: false },
    );
    if (evalDecision && evalDecision.allow === false) {
      errors.push(`Route '${normalized}' blocked by WAF rule '${evalDecision.ruleId}': ${evalDecision.reason}`);
      continue;
    }
    compiledRoutes.push({
      pattern: normalized,
      methods: ["GET", "HEAD", "OPTIONS"],
      queryKeys: ["format", "wiki", "site", "room"],
      formKeys: [],
      maxBodyBytes: 0,
    });
  }

  return {
    ok: errors.length === 0,
    usedCoreCompiler: false,
    policy: {
      ...basePolicy,
      worldTitle: title,
      routes: compiledRoutes,
    },
    errors,
  };
}
