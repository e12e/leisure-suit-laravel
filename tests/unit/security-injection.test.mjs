import test from "node:test";
import assert from "node:assert/strict";
import {
  CSP_HEADER,
  escapeHtml,
  sanitizePlainObject,
  validateHandle,
  validateSlug,
  withSecurityHeaders,
} from "../../adapters/edge/cloudflare/src/edge/security.js";

test("sanitizePlainObject strips __proto__, constructor, and prototype recursively", () => {
  const polluted = JSON.parse(
    '{"title":"Safe","__proto__":{"isAdmin":true},"nested":{"constructor":{"prototype":{"pwned":1}},"ok":"yes"}}',
  );
  const clean = sanitizePlainObject(polluted);
  assert.equal(Object.hasOwn(clean, "__proto__"), false);
  assert.equal(clean.isAdmin, undefined);
  assert.equal({}.isAdmin, undefined);
  assert.equal(clean.title, "Safe");
  assert.equal(Object.hasOwn(clean.nested, "constructor"), false);
  assert.equal(clean.nested.ok, "yes");
});

test("validateHandle and validateSlug block SQLi, XSS, and path traversal payloads", () => {
  assert.equal(validateHandle("ada_lovelace"), "ada_lovelace");
  assert.equal(validateHandle("admin'--"), null);
  assert.equal(validateHandle("<script>"), null);
  assert.equal(validateHandle("../etc/passwd"), null);

  assert.equal(validateSlug("ada-wiki"), "ada-wiki");
  assert.equal(validateSlug("wiki'; DROP TABLE sites;--"), null);
  assert.equal(validateSlug("foo/../../bar"), null);
});

test("escapeHtml neutralizes HTML tags and attribute quotes", () => {
  const escaped = escapeHtml(`<script>alert("xss")</script>`);
  assert.equal(escaped.includes("<"), false);
  assert.equal(escaped.includes(">"), false);
  assert.equal(escaped.includes('"'), false);
});

test("withSecurityHeaders attaches strict Content-Security-Policy and hardening headers", () => {
  assert.ok(CSP_HEADER.includes("default-src 'self'"));
  assert.ok(CSP_HEADER.includes("script-src 'self' 'wasm-unsafe-eval'"));
  assert.ok(CSP_HEADER.includes("worker-src 'self'"));
  assert.ok(CSP_HEADER.includes("object-src 'none'"));
  const resp = withSecurityHeaders(new Response("<h1>Hi</h1>", { status: 200 }));
  assert.equal(resp.headers.get("Content-Security-Policy"), CSP_HEADER);
  assert.equal(resp.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(resp.headers.get("Referrer-Policy"), "no-referrer");
});
