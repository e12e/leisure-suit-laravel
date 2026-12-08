# Pre-Launch Security, Abuse & Cost-Exhaustion Review

- **Date:** 2026-12-06
- **Scope:** Full adversarial red-team review of `leisure-suit-laravel` assuming internet-scale automated attackers targeting `https://lsl.updraft.work/` (Cloudflare Workers Free Plan + D1 + R2) and self-hosted Native Racket servers (`adapters/server/`).
- **Threat Model:** Unauthenticated internet traffic, distributed HTTP/JSON-RPC floods, malicious `#lang lsl` compiler inputs, CSRF/SSRF/redirect chains, D1/R2 quota and Workers CPU exhaustion, and native audio subprocess attacks.

---

## Summary of Controls Verified ("Good Parts")

- **Zero `innerHTML` / `eval` / `new Function` sinks** across browser DOM modules (`modes/browse.js`, `modes/markdown.js`, `modes/lsl-editor.js`). All SSR HTML (`render.js`, `static-bundle.js`) escapes interpolations and rejects unsafe URL schemes.
- **Structural image validation (`edge/assets.js`)** parses PNG chunks, WebP RIFF/VP8 containers, and JPEG markers with active-markup scanning and serves images under `Content-Security-Policy: default-src 'none'; sandbox` + `nosniff`.
- **BYOK Vault cryptography (`edge/vault.js`, `edge/security.js`)** binds user ID, provider, credential ID, and key version in AES-256-GCM AAD with HKDF-SHA256 derivation and multi-pass secret scrubbing.
- **Parameterized SQL everywhere** (`D1` bound statements, native `db.rkt` bound parameters + identifier sanitization) and **constant-time token checks** (`constant-time-bytes=?`).
- **Linear Markdown inline scanning** and non-recursive `interpolate-template` prevent inline Markdown ReDoS.

---

## Findings & Remediations

### Critical

| ID | Issue | Location | Remediation |
| --- | --- | --- | --- |
| **C1** | Circular kind inheritance causes stack overflow / crash in `compile_lsl_spec` & `world-kind-properties` | `core/world.rkt`, `core/lsl-compiler.rkt`, `mcp/main-tools.js`, `edge/sites.js` | Added cycle detection in `pass-2-kinds!`, visited/depth bound in `world-kind-properties`, and `try/catch` guards in Edge runtime callers. |
| **C2** | Unauthenticated `/options` floods fill global `1,000` challenge cap & exhaust D1 writes | `edge/auth.js`, `edge/security.js`, `wrangler.toml` | Added optional stateless HMAC-SHA256 challenge tokens (`STATELESS_CHALLENGES = "true"` using Worker secret) with replay guard on `/verify`; capped in-memory fallback map with FIFO eviction. |
| **C3** | `O(N^2)` LSL compiler `peek` loop, repeated `Include` lexing, unbounded search terms, & uncached public SSR | `core/lsl-compiler.rkt`, `core/search.rkt`, `edge/sites.js` | Changed `token-after-ref-name` to linear pointer walk (capped at 32 words), deduplicated `Include` during parse, capped search queries/terms, and added `caches.default` + `ETag` caching to public read routes without public-path backfill writes. |
| **C4** | Native Racket server persisted SQLite state on unauthenticated `GET /<room>` & buffered unbounded POST bodies | `adapters/server/http.rkt`, `adapters/server/main.rkt` | Disabled `save-world-state!` on `GET`/`HEAD` world routes, enforced 256 KB JSON / 10 MB audio caps, and checked `LSL_ADMIN_TOKEN` before body reads. |
| **C5** | MCP write tools bypassed `MAX_SITES_PER_USER`, `MAX_LSL_SOURCE_BYTES`, and `MAX_STATE_JSON_BYTES` | `mcp/main-tools.js`, `mcp/site-tools.js` | Enforced shared Edge site/source/state quotas, skipped D1 writes on read-only/no-diff verbs, and enforced `assertSameOrigin` for cookie sessions. |

### High

| ID | Issue | Location | Remediation |
| --- | --- | --- | --- |
| **H1** | Missing `ai_generate` step-up on `edge/ai.js`; unconsumed step-up grants; `mcp_tokens` not revoked on recovery | `edge/ai.js`, `edge/auth.js`, `edge/mcp-tokens.js` | Atomically consume `account_security` step-up grants; revoke `mcp_tokens` on `handleRecoveryVerify` and `handleLogoutAll`. *(Note: kept `ai.js` UX aligned with single-session flow while BYOK keys already require `vault_write` step-up.)* |
| **H2** | Missing `redirect: "error"` on 5 upstream deploy `fetch()` calls | `edge/deploy.js` | Switched all GitHub Pages, Cloudflare Pages, and Neocities `fetch()` calls to a guarded helper with `redirect: "error"` and request timeouts. |
| **H3** | Main authenticated SPA served by Workers Static Assets without CSP or `X-Frame-Options` | `adapters/browser/web/_headers`, `scripts/build_browser.py` | Added `_headers` copied into `dist/_headers` enforcing strict `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`. |
| **H4** | `ffmpeg` missing protocol whitelist & timeout; `/usr/bin/say` flag injection on leading `-` | `adapters/ai/stt.rkt`, `adapters/ai/tts.rkt` | Added `-nostdin -protocol_whitelist file -t 60` for `ffmpeg`, 30s subprocess timeouts killing hung workers, and safe leading-space guard in `build-say-args`. |
| **H5** | Chunked requests omitting `Content-Length` buffered fully before `MAX_JSON_BODY_BYTES` check | `edge/security.js`, `mcp/protocol.js` | Stream-read `request.body.getReader()` enforcing exact UTF-8 byte limits and canceling oversized streams early. |
| **H6** | Non-atomic user/site quotas, unbounded passkeys/sessions, pre-lock `site_specs` overwrite | `edge/auth.js`, `edge/sites.js` | Re-checked `MAX_TOTAL_USERS` on verify, capped passkeys (`10`) and sessions (`20`/user), added rate limits on auth/site mutations, and moved `upsertSiteSpecSource` post-lock. |

### Medium & Low Highlights

- **M1:** Enforce `player-is-owner?` strictly against `session-user-id` / `session-handle` when `session-auth-enforced` is active and clear persisted role/owner flags in `setSessionContext`.
- **M2:** Standardize missing/unpublished public errors to uniform `404` in `site-tools.js` and `/api/sites/public/*`; authenticated `findOwnedSiteOrError` (`adapters/edge/cloudflare/src/edge/sites.js`) intentionally returns `403` for cross-tenant ownership checks vs `404` for missing slugs (asserted by `scripts/test_edge_worker.mjs`).
- **M4:** Strip full `snapshot_json` revision payloads from anonymous `get_record_revisions` calls (`site-tools.js`).
- **M5:** Inline text files in GitHub deploy trees (avoiding 50-subrequest limit), use `force: false`, and reject oversized `b64Image` strings before decoding.
- **M6:** Serialize SQLite connection access via semaphore in `adapters/server/http.rkt`, resolve symlinks in `serve-static-file` + add `nosniff`/CSP, and cap `search-world-db-like` query terms in `adapters/server/db.rkt`.
- **M7:** Run `node --test tests/unit/*.test.mjs` and `node tests/gherkin/runner.mjs` in `.github/workflows/ci.yml`.
- **L1–L6:** Run dummy `sha256Hex` on missing recovery handle; restrict `assertAllowedUpstreamUrl` to default HTTPS port; reject protocol-relative `//evil.com` in `markdown.js`; guard `stateSnapshot.lslSource` size; check `u.role` in `resolveMcpAuth`.

---

## Remaining Edge Configuration Checklist (Dashboard)

Because Workers run across distributed PoPs, configure Free-tier Cloudflare Zone WAF Rate Limiting rules on `updraft.work` (Dashboard -> `Security` -> `WAF` -> `Rate limiting rules`):

1. **Auth & Asset Abuse Rule:** `(http.host eq "lsl.updraft.work" and (starts_with(http.request.uri.path, "/api/auth/") or (http.request.method eq "POST" and contains(http.request.uri.path, "/assets"))))` -> Block `20` requests per `10 seconds` per IP.
2. **API & MCP Flood Rule:** `(http.host eq "lsl.updraft.work" and (starts_with(http.request.uri.path, "/api/") or ends_with(http.request.uri.path, "/mcp")))` -> Block `60` requests per `10 seconds` per IP.
3. Ensure `e12e` is registered immediately on `https://lsl.updraft.work/` after domain migration so `ADMIN_HANDLES = "e12e"` is claimed.
