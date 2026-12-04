# ADR 0007: Edge Passkey Authentication and Multi-Tenant Persistence on Cloudflare Workers + D1

- **Status:** Accepted
- **Date:** 2026-12-04

## Context

In v1 and early v2, *Leisure Suit Laravel* runs either locally against the native Racket HTTP + SQLite server (`adapters/server/`) or as a static single-user browser sandbox on GitHub Pages (`IndexedDB` persistence, ADR 0005). To support multi-user passkey self-registration, persistent site authoring across devices, and public shareable URLs (`/u/<handle>/<slug>`), we need an edge backend that:

1. Serves the compiled static `dist/` browser bundle and `/api/*` + `/u/*` endpoints from a single HTTPS origin so WebAuthn Relying Party ID (`rpId`) alignment and first-party session cookies work without cross-origin friction.
2. Runs within a zero-cost always-free hosting tier so the public demo remains sustainable without credit-card trial expirations.
3. Uses vetted WebAuthn/FIDO2 server cryptography rather than hand-rolled CBOR/COSE verification.
4. Supports full offline verification in Node.js 24 CI without Cloudflare network access or live cloud secrets.

## Decision

Adopt **Cloudflare Workers + Cloudflare D1 (`lsl-edge-db`, `database_id: f2f89094-83c5-4f66-81a8-d7c4672baf33`)** under `adapters/edge/cloudflare/` using `@simplewebauthn/server` for WebAuthn ceremonies, while retaining GitHub Pages as the offline browser-only sandbox.

## Architecture & Constraints

1. **Same-Origin Static Assets + Worker API (`wrangler.toml`):**
   - `wrangler.toml` enables `nodejs_compat` and binds `[assets]` (`directory = "../../../dist"`, `binding = "ASSETS"`, `run_worker_first = ["/api/*", "/u/*"]`) alongside `[[d1_databases]]` (`binding = "DB"`).
   - Non-API/non-user requests delegate to `env.ASSETS.fetch(request)` when present, ensuring identical relative `./...` asset resolution on both Cloudflare Workers and GitHub Pages.
2. **Vetted FIDO2 Cryptography (`@simplewebauthn/server`):**
   - Registration (`/api/auth/register/{options,verify}`) and authentication (`/api/auth/login/{options,verify}`) delegate options generation and attestation/assertion verification to `@simplewebauthn/server` (`generateRegistrationOptions`, `verifyRegistrationResponse`, `generateAuthenticationOptions`, `verifyAuthenticationResponse`).
   - Algorithms are explicitly pinned to `[COSEALG.ES256, COSEALG.EdDSA, COSEALG.RS256]`.
   - `rpId` is derived server-side from the request origin/config (`url.hostname` unless explicitly overridden by `env.WEBAUTHN_RP_ID`) and returned to the browser client so clients never hardcode or guess `rpId`.
3. **Passkey Security Properties & Challenge Lifecycle:**
   - **Discoverable / Resident Keys & Conditional UI:** Registration options require `residentKey: "required"` and `requireResidentKey: true`, while login options emit `allowCredentials: []` so browsers can offer Conditional UI autofill (`autocomplete="username webauthn"`).
   - **Single-Use Expiring Challenges (`auth_challenges`):** Challenges carry a 5-minute TTL (`expires_at`) and persist `expected_uv` (`'preferred'` by default, or `'required'` if enforced). Verification atomically consumes the row via `UPDATE ... WHERE consumed_at IS NULL AND expires_at > ? RETURNING *` and checks `requireUserVerification: ch.expected_uv === "required"` with User Presence always required (`requireUserPresence: true`).
   - **Signal API Support (`signalUnknownCredential`):** `POST /api/auth/login/verify` checks `passkey_credentials` by credential ID and returns HTTP `404` (`UNKNOWN_CREDENTIAL`) for unknown credentials while consuming any supplied challenge, enabling the browser client to call `PublicKeyCredential.signalUnknownCredential()`.
   - **Monotonic Signature Counter & AAGUID Hygiene:** Non-zero counters must strictly increase (`newCounter > storedCounter`); `aaguid` is recorded strictly for UX provider labeling and never as an authorization check.
4. **Session Cookies & Multi-Tenant Sites (`/api/sites`, `/u/<handle>/<slug>`):**
   - Verified ceremonies mint a 32-byte random session token stored only as its SHA-256 `token_hash` in `sessions` and delivered as `lsl_session=<token>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`.
   - `/api/sites`, `/api/sites/:slug`, and `/api/sites/:slug/action` enforce authenticated session ownership (`401` unauthenticated, `403` when accessing another user's slug, `404` when absent). `PUT /api/sites/:slug/action` persists both full `exportState` JSON snapshots and structured `{ verb, direct, indirect, payload }` edits to `sites.state_json` in D1.
   - `GET /u/:handle/:slug` serves public JSON (`?format=json` / `Accept: application/json`) or HTML-escaped Browse snapshots for `published = 1` sites and returns `404` when missing or unpublished (`published = 0`).
5. **Offline CI Testing (`scripts/test_edge_worker.mjs`):**
   - Node 24's built-in `node:sqlite` (`DatabaseSync(":memory:")` with `PRAGMA foreign_keys = ON`) implements a D1-compatible shim (including `BLOB` `Uint8Array` -> `number[]` parity, `undefined` bind rejection, `.first()` `null` coercion, and transactional `batch()`), exercised end-to-end with real ECDSA P-256 attestation and assertion payloads generated via `node:crypto` + `isoCBOR`.

## Alternatives Considered

1. **Bunny.net Edge Scripting + Database:** Bunny.net offers edge scripting and SQLite storage with a 14-day trial followed by a `$1/mo` minimum paid plan. Cloudflare Workers + D1 provides an always-free tier (Workers free plan + D1 5M row reads/day, 100k row writes/day, 5 GB storage) and remains easy to migrate away from because `worker.js` uses standard Web Fetch APIs and standard SQLite DDL.
2. **GitHub Pages Frontend + External Auth API Origin:** Hosting static assets on `github.io` and auth APIs on a separate domain complicates WebAuthn `rpId` scoping, breaks first-party `SameSite=Lax` cookie ergonomics, and triggers third-party cookie restrictions. Same-origin Cloudflare Workers avoids these issues while GitHub Pages remains available as the zero-backend offline demo.
3. **Hand-Rolled WebAuthn / COSE Parser:** Rejected due to high security risk in CBOR/COSE/ASN.1 parsing and attestation edge cases; `@simplewebauthn/server` runs natively on Web Crypto without Node-only imports.

## Consequences

- `adapters/edge/cloudflare/` requires `@simplewebauthn/server` in `package.json` (installed into git-ignored `node_modules/`), with zero secrets or host-specific paths in `wrangler.toml`.
- `mise run test-edge` runs full cryptographic registration, login, replay, counter, cookie, multi-tenant site, and static fallback verification offline in Node 24 CI.
- Live deployment requires applying `adapters/edge/cloudflare/schema.sql` to `lsl-edge-db` and configuring `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_D1_DATABASE_ID` secrets in the deployment workflow (PR 26 / PR 28).
