# ADR 0019: Zero-Plaintext Salted Email Verification, Email Recovery, and Pre-Registered Super-Admin Roles

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

ADR 0018 introduced offline single-use recovery codes (`user_recovery_codes`) and multi-passkey enrollment (`passkey_credentials`). However, relyings purely on downloaded recovery codes leaves users locked out if both their device passkey and saved recovery sheet are lost (or when migrating RP ID domains across devices). At the same time:

1. **Zero-plaintext PII posture:** Storing plaintext user email addresses in Cloudflare D1 creates unnecessary breach exposure and GDPR/PII compliance liability for small hosted or self-hosted deployments.
2. **Mandatory verified contact for passkey sign-up:** Unverified registrations increase spam/bot pressure and leave new accounts unrecoverable by email.
3. **Global site & user administration:** Self-hosters and the primary hosted deployment (`lsl.updraft.work`) need a way to pre-register `super_admin` operators by email (without checking personal emails into git) and expose global moderation/role APIs (`/api/admin/*`) protected by `account_security` passkey step-up verification.

## Decision

### 1. Zero-Plaintext Salted Email Storage (`users` & `email_tokens`)

- Plaintext emails are **never stored** in `users`, `email_tokens`, `auth_challenges`, `sessions`, or API responses (`/api/auth/me`, `/api/admin/users`).
- Each verified email stores:
  - `email_lookup`: deterministic keyed HMAC-SHA256 digest (`lsl-email-lookup-v1:<normalized-email>`) keyed with `EMAIL_HASH_PEPPER` (or `BYOK_MASTER_KEY` / `VAULT_MASTER_KEY` / `CHALLENGE_SIGNING_SECRET`), indexed with a partial unique index for duplicate prevention and constant-shape lookup.
  - `email_salt`: random 16-byte per-record salt.
  - `email_hash`: keyed HMAC-SHA256 digest (`lsl-email-verify-v1:<salt>:<normalized-email>`), verified with `timingSafeEqualHex()`.
  - `email_verified_at`: UTC timestamp when verification succeeded (`NULL` for legacy unverified accounts).
- `users.email_lookup`, `users.email_salt`, `users.email_hash`, `users.email_verified_at`, `auth_challenges.email_meta_json`, and `email_tokens` are added both in `adapters/edge/cloudflare/schema.sql` and lazily inside `ensureTrackCSchema()`.

### 2. Mandatory Verified Email Before Registration Completes

- When `EMAIL_VERIFICATION_REQUIRED = "true"` (enabled in `wrangler.toml`, or auto-enabled whenever an email provider is configured unless explicitly set to `"false"`), `POST /api/auth/register/options` rejects new user registrations lacking a signed, handle-bound `ev1.*` `emailVerificationToken` with `400 EMAIL_VERIFICATION_REQUIRED`.
- Two-step flow (`POST /api/auth/email/register/start` -> `POST /api/auth/email/register/verify`):
  - Sends both a 6-digit single-use numeric code and a single-use magic link (`?emailVerifyToken=...`) with a 15-minute TTL (`email_tokens`).
  - Caps 6-digit code attempts at 5 (`429 EMAIL_CODE_LOCKED`) before requiring a fresh email.
  - Issues an HMAC-signed `ev1.*` token only after verifying email ownership, carrying `(emailLookup, emailSalt, emailHash)` through `register/options` into `register/verify` where `email_verified_at` is persisted atomically on `users`.
- **Adding backup passkeys (`#2..#10`)** for an already signed-in `existingUser` does **not** require re-verifying email.

### 3. Anti-Enumeration Email Recovery (`handle` Optional + Email)

- `POST /api/auth/recovery/email/start` accepts either `{ email }` alone or `{ handle, email }`, verifies the salted email hash against `users`, and always returns an identical generic `200 { ok: true, sent: true }` response (zero account enumeration) with strict per-IP and per-`email_lookup` rate limits.
- `POST /api/auth/recovery/email/verify` accepts either a magic-link `{ magicToken }` (scrubbed immediately from browser URL via `history.replaceState`) or a 6-digit `{ email, code }` (with optional `handle`), enforcing the 5-attempt lockout cap, atomically consuming `email_tokens`, revoking all prior `sessions`, `step_up_grants`, and `mcp_tokens`, and signing the user in so they can enroll a replacement passkey.
- Existing offline 12-character backup recovery codes (`/api/auth/recovery/verify`) remain fully supported.

### 4. Pluggable Outbound Email Providers

- `adapters/edge/cloudflare/src/edge/email.js` supports:
  - **Resend** (`RESEND_API_KEY`, primary for `lsl.updraft.work`),
  - **Postmark** (`POSTMARK_SERVER_TOKEN`),
  - **Mailgun** (`MAILGUN_API_KEY` + `MAILGUN_DOMAIN`, optional `MAILGUN_REGION = "eu"`),
  - **Brevo** (`BREVO_API_KEY`),
  - **Webhook** (`EMAIL_WEBHOOK_URL` + optional `EMAIL_WEBHOOK_TOKEN`),
  - **Opt-in local dev console mode** (`EMAIL_PROVIDER = "console"` paired with `ALLOW_CONSOLE_EMAIL = "true"` or `localhost`/`127.0.0.1` origin).
- Strict upstream allowlist enforcement (`ALLOWED_UPSTREAM_HOSTS` in `security.js`) plus `scrubSecrets()` guarantees provider API keys never appear in error payloads.

### 5. Pre-Registered `super_admin` Roles & Global `/api/admin/*` API

- Extends `users.role` to `'user' | 'admin' | 'super_admin'`.
- Pre-registration sources (evaluated dynamically in `resolveEffectiveRoleWithEmail()` and persisted on account creation):
  - Worker secret `SUPER_ADMIN_EMAILS` (comma-separated plaintext emails stored exclusively in Cloudflare secret storage — never committed to git),
  - Worker config `SUPER_ADMIN_EMAIL_HASHES` (precomputed `email_lookup` HMAC digests generated by `scripts/hash_admin_email.mjs`),
  - Worker config `SUPER_ADMIN_HANDLES`,
  - Local native Racket server `--super-admin-emails` flag / `LSL_SUPER_ADMIN_EMAILS` / `LSL_SUPER_ADMIN_EMAIL_HASHES` env (`adapters/server/main.rkt` & `http.rkt`).
- `/api/admin/*` routes (`adapters/edge/cloudflare/src/edge/admin.js`):
  - `GET /api/admin/overview`, `GET /api/admin/users`, `GET /api/admin/sites` require `user.role === "super_admin"`.
  - `PATCH /api/admin/users/:id/role`, `PATCH /api/admin/sites/:id`, and `DELETE /api/admin/sites/:id` additionally require atomic `account_security` passkey step-up verification (`requireStepUp` + `consumeStepUpGrant`), prevent self-demotion below `super_admin`, and purge R2 site assets when deleting a site.

## Consequences

- No plaintext email addresses exist anywhere in D1 or repository config files.
- Lost passkeys can be recovered seamlessly via email link/code or saved 12-character backup codes.
- Self-hosters can pick any major transactional mail provider or use console mode during local development, and can bootstrap super-admin operators across both Cloudflare Edge and the standalone Racket server.
