# ADR 0018: Framework Authentication Review, Recovery Codes, and Unified Roles

- **Status:** Accepted
- **Date:** 2026-12-06

## Context

When migrating *Leisure Suit Laravel Edge* from `workers.dev` to `lsl.updraft.work`, existing browser passkeys bound to the previous Relying Party ID (`rpId`) became invalid under WebAuthn origin/RP scoping rules. That migration prompted an end-to-end review of authentication and authorization across every runtime target in the framework:

1. **Cloudflare Workers Edge (`adapters/edge/cloudflare/`):** Multi-tenant D1 passkeys, sessions, BYOK vault, and step-up grants.
2. **Browser Client (`adapters/browser/web/`):** Passkey dialog, Conditional UI autofill, account management, and local `IndexedDB` fallback transport.
3. **Native Racket Server (`adapters/server/`):** Standalone SQLite + FTS5 HTTP & MCP daemon for self-hosting and Docker.
4. **Portable `#lang lsl` Core (`core/`):** Rulebook conditions (`owner`, `admin`, `editor`) and in-world `set-flag` effects (`authenticated`, role flags).

Key gaps identified during the review:

- **Single-passkey lockout & domain migration:** Users had no self-service way to inspect `rp_id`, add/revoke passkeys cleanly, recover access if their passkey or RP domain was lost, or reset stale D1 credentials reproducibly.
- **Native Racket server open mutations:** `adapters/server/http.rkt` accepted unauthenticated `POST /api/action`, `POST /api/reset`, `POST /api/intent`, `POST /api/voice`, and mutating `/api/mcp` calls with unconditional wildcard `Access-Control-Allow-Origin: *`.
- **In-world `authenticated` flag spoofing boundary:** Showcase worlds (such as `examples/blog-wiki.lsl`) toggle `'authenticated` in-world via items like `The Author Badge` for local offline demos, which needed an explicit server-enforced boundary so hosted/authenticated runtimes refuse in-world privilege flag mutation.
- **Role predicates & admin bootstrap:** The framework tracked `owner` (`session-user-id` / `session-handle`) but lacked `admin` and `editor` roles across D1 `users.role`, `ADMIN_HANDLES`, `LSL_ADMIN_TOKEN`, and `#lang lsl` rulebooks.
- **CSRF `Sec-Fetch-Site` coverage:** Auth ceremonies checked `Origin`, while `handleCreateSite`/`handleSiteAction` and `Sec-Fetch-Site: cross-site` headers were not uniformly enforced.

## Decision

Adopt a unified framework-wide authentication and role baseline while preserving zero-friction offline demos:

### 1. Cloudflare Edge Passkey Lifecycle, Offline Recovery Codes, and CSRF (`adapters/edge/cloudflare/`)

- **Pinned RP ID & Admin Bootstrap (`wrangler.toml` / `auth.js`):**
  - Pin `WEBAUTHN_RP_ID = "lsl.updraft.work"`, `WEBAUTHN_ORIGIN = "https://lsl.updraft.work"`, and `ADMIN_HANDLES = "e12e"` in `wrangler.toml` (documented as templates in `wrangler.example.toml`).
  - Persist `rp_id` and optional `label` on `passkey_credentials` and `role` (`'user'` | `'admin'`) on `users`, lazily migrating existing D1 instances inside `ensureTrackCSchema()`.
- **8 Single-Use Recovery Codes (`user_recovery_codes`):**
  - Generate 8 single-use `XXXX-XXXX-XXXX` Crockford-style codes on first registration (and on step-up regeneration via `POST /api/auth/recovery-codes/regenerate`), stored strictly as `SHA-256` hashes.
  - `POST /api/auth/recovery/verify` (rate-limited per IP and per handle) atomically consumes a single unused code, revokes all prior `sessions` and `step_up_grants` for that user, and issues a fresh session so the user can enroll a new passkey without losing sites or needing an external mail server.
- **Passkey Management & Session Revocation:**
  - `GET /api/auth/passkeys` lists credentials with `rpId`, `rpMismatch` indicator, `aaguid`, `boundSecretsCount`, and remaining recovery code count.
  - `DELETE /api/auth/passkeys/:id` requires step-up scope `'account_security'`, refuses deleting the user's last credential (`409 LAST_PASSKEY`), and requires explicit `?confirm=true` (`409 BOUND_SECRETS_EXIST`) if vaulted `user_secrets` are bound to that credential.
  - `POST /api/auth/logout-all` revokes all active sessions and step-up grants for the signed-in user.
- **Strict Origin & `Sec-Fetch-Site` Guard:**
  - `assertSameOrigin()` rejects `Sec-Fetch-Site: cross-site` and mismatched `Origin` headers with `403` across all `/api/auth/*` endpoints as well as `POST /api/sites` and `PUT /api/sites/:slug/action`.
- **Operator Reset Tooling (`scripts/reset_edge_passkeys.py`):**
  - Standard-library script supporting `--dry-run`, `--local`/`--remote`, `--mode credentials-only` (preserves `users` and `sites` during RP transitions) vs. `--mode full-reset` (refuses unless `sites` is empty or `--force` is passed).

### 2. Portable `#lang lsl` Role Predicates & Auth Enforcement (`core/effects.rkt`, `adapters/browser/entry.rkt`)

- Add portable predicates `player-is-admin?` and `player-is-editor?` evaluating `session-role` (`owner` >= `admin` >= `editor`) for `when the player is [not] admin` / `editor` conditions.
- Introduce transient `session-auth-enforced` and `session-role` flags alongside `session-user-id` and `session-handle` in `setSessionContext()`, scrubbed before any JSON snapshot persistence or static export (`stripTransientSessionFlags`, `TRANSIENT_SESSION_FLAG_KEYS`).
- When `session-auth-enforced` is `#t` (set by Edge `hydrateSiteState` and Bearer-protected native servers), `apply-effect` refuses (`403`) any in-world `set-flag` mutating `authenticated`, `admin`, `editor`, `owner`, or `session-*` flags. Offline browser and unprotected local showcase sandboxes keep `session-auth-enforced` unset so interactive puzzle badges remain playable.

### 3. Native Racket Server Bearer Auth & CORS (`adapters/server/http.rkt`, `adapters/server/main.rkt`)

- Add `LSL_ADMIN_TOKEN` / `--admin-token` and `LSL_CORS_ORIGIN` / `--cors-origin`:
  - When configured, `make-lsl-handler` requires constant-time-verified `Authorization: Bearer <token>` on `POST /api/action`, `POST /api/intent`, `POST /api/voice`, `POST /api/reset`, mutating `/api/mcp` tools (`run_world_command`, `run_world_action`), and non-`GET`/`HEAD` world routes, returning `401` otherwise while keeping read-only `/api/scene`, `/api/sitemap`, `/api/search`, and read-only MCP inspection accessible.
  - Inject `authenticated` + `session-role = "admin" | "guest"` + `session-auth-enforced = #t` per request and strip transient session flags before SQLite persistence.

### 4. Browser Account Security & Recovery UI (`adapters/browser/web/`)

- Update `#auth-dialog` and `auth.js` so signed-out users have an accessible recovery-code panel (`auth-recovery-section`) and signed-in users have an `Account` security panel (`auth-account-panel`) to inspect `rpId` status, add backup passkeys, revoke old passkeys with step-up verification, regenerate/copy recovery codes, and sign out all devices—with zero inline scripts under strict CSP.

## Consequences & Next Phase (Optional Additions)

- Self-hosted Docker/VPS servers stay open by default for `127.0.0.1` evaluation and become production-locked as soon as `LSL_ADMIN_TOKEN` and `LSL_CORS_ORIGIN` are set.
- Future optional extensions remaining for Phase B:
  1. Generic S3-compatible static deployment (`SigV4` via Web Crypto + HTTPS/private-IP SSRF guard for UpCloud, Scaleway, Hetzner, Backblaze B2, etc.).
  2. Optional verified-email magic-link recovery (requiring strict email verification before storing recovery addresses, e.g. Resend on `updraft.work`).
  3. Per-site collaborative `site_members` (`owner`, `admin`, `editor`, `viewer`).
