# ADR 0016: Passkey-Bound BYOK Generative AI Vault and Permanent User Deployment

- **Status:** Accepted
- **Date:** 2026-12-05
- **Extends:** ADR 0003, ADR 0005, ADR 0007, ADR 0010, ADR 0013, ADR 0015

## Context

Users authoring `#lang lsl` worlds and wikis in the browser need two capabilities without compromising credential security or deterministic core invariants:

1. **Bring-Your-Own-Key (BYOK) Generative AI:** Use personal API keys for Google DeepMind (Gemini API) and OpenRouter to generate custom 16:9 room plates, entity illustrations, audio cues, and `#lang lsl` / Markdown resource drafts directly from the browser UI.
2. **Permanent Self-Owned Hosting:** Deploy browser-built sites permanently to infrastructure the user owns and controls—GitHub Pages (with an optional SHA-pinned Cloudflare deployment workflow matching this repository), Cloudflare Pages Direct Upload, Neocities static hosting, or a portable zero-key downloadable static archive.

Storing raw user API keys in browser `localStorage`, `IndexedDB`, cookies, or unencrypted SQLite/D1 columns exposes credentials to XSS scripts, malicious extensions, CSRF replay, and database snapshot leaks. Returning stored secrets to the browser over `GET` endpoints breaks defense-in-depth even when encrypted at rest.

## Decision

### 1. Passkey-Bound BYOK Vault (Write-Only + Two-Layer Cryptography)

- **No Browser Secret Persistence:** User API keys and deployment tokens are never written to `localStorage`, `sessionStorage`, `IndexedDB`, `document.cookie`, or DOM attributes after submission. No API endpoint ever returns plaintext secrets or encrypted blobs to the client (`GET /api/vault/keys` returns provider names, masked suffixes such as `....1234`, key version, and timestamps only).
- **Layer 1 — Universal Baseline (`AES-256-GCM` + `HKDF-SHA256`):** Because WebAuthn `prf` hardware key derivation is not uniformly available across all platform authenticators and browsers, every secret written to D1 (`user_secrets`) is encrypted in the Edge Worker using `AES-256-GCM` with:
  - A fresh 96-bit random IV per write.
  - A per-user subkey derived via `HKDF-SHA256` from a Cloudflare Worker secret `BYOK_MASTER_KEY` (provisioned via `wrangler secret put`, never stored in D1, `wrangler.toml`, or git) combined with `user.id` and `user.passkey_user_id`.
  - Authenticated Additional Data (`AAD`) binding `${user.id}|${provider}|${boundCredentialId}|v${keyVersion}` so ciphertext cannot be transplanted across users, providers, credentials, or key versions.
  - **Fail-Closed Policy:** If `env.BYOK_MASTER_KEY` is unset or shorter than 32 bytes, all vault write/proxy endpoints fail closed with `HTTP 503`.
- **Layer 2 — WebAuthn `prf` Hardware Wrapping Upgrade:** When registration or assertion indicates authenticator `prf` extension support, the client derives a hardware-bound wrapping key from the passkey assertion output and wraps secrets before upload so that even simultaneous compromise of D1 and `BYOK_MASTER_KEY` cannot decrypt `prf`-wrapped secrets offline without a physical passkey touch.
- **Mandatory Step-Up Passkey Re-Verification:** Saving, updating, rotating, or deleting any BYOK secret—and triggering external provider deployments—requires a fresh WebAuthn assertion (`ceremony = 'step_up'`, `userVerification: 'required'`, single-use challenge TTL `120s`, producing a short-lived `step_up_grants` token valid only for the authenticated `user_id` and `session_id`). A passive 7-day login cookie alone is never sufficient to mutate secrets or deploy external infrastructure.
- **Zero-SSRF Server-Side Proxy:** All external requests using vaulted secrets run inside the Edge Worker against a hardcoded host allowlist (`generativelanguage.googleapis.com`, `openrouter.ai`, `api.cloudflare.com`, `api.github.com`, `neocities.org`). User-supplied URLs or custom base endpoints are rejected (`HTTP 400`). Credentials are injected only on server-side `fetch()` calls to allowlisted hosts and redacted from logs, transcripts, and JSON error payloads.

### 2. Generative AI Providers & Deterministic Core Boundary

- **Google DeepMind (Gemini API):**
  - Default direct multimodal provider (`POST https://generativelanguage.googleapis.com/v1beta/interactions` authenticated with `x-goog-api-key`).
  - Supports native image generation for room plates and sprites (`gemini-3.1-flash-image`, `gemini-3-pro-image`; legacy Imagen endpoints are not used), text/`#lang lsl` drafting (`gemini-4-hydrogen`), and optional music cues (`lyria-3.5`).
- **OpenRouter:**
  - Unified multi-vendor text/model gateway (`POST https://openrouter.ai/api/v1/chat/completions` authenticated with a Bearer header derived inside the Worker) for users who prefer billing consolidation and OpenRouter spend caps across model families.
- **Untrusted Output Boundary (ADR 0003 Preserved):**
  - Generated text/`#lang lsl` drafts never execute directly against world state or bypass `Before`/`Check` rulebooks; they load into the Live Studio editor for user review and deterministic compilation (`core/lsl-compiler.rkt`).
  - Generated images undergo strict binary magic-byte inspection (`PNG`, `WebP`, `JPEG` only; no inline/generated `<svg>` scripts), size limits (`<= 2 MB` per asset), and sanitized metadata before storage in Cloudflare R2 (`SITE_ASSETS`) indexed by `site_assets` in D1.

### 3. Permanent Browser-Originated Deployment Targets

From any published or locally built `#lang lsl` site in the browser, authenticated users can permanently publish a standalone static site:

1. **GitHub Pages (with Optional Cloudflare Deploy Workflow):** Using a repo-scoped GitHub Fine-Grained PAT (`Contents: Read and write`, `Pages: Read and write`, optional `Workflows: Read and write`), the Worker commits a self-contained static bundle (`index.html`, `p/<slug>.html`, `manifest.webmanifest`, `sw.js`, `assets/*`, `world.lsl`, `snapshot.json`) plus SHA-pinned `.github/workflows/pages.yml` and optional `.github/workflows/deploy-cloudflare.yml` workflows matching this repository.
2. **Cloudflare Pages Direct Upload:** Using a scoped Cloudflare API Token (`Cloudflare Pages: Edit`), Account ID, and Project Name, the Worker creates/updates the project deployment via the Cloudflare Pages API and records the resulting permanent `*.pages.dev` URL.
3. **Neocities:** Using a user-supplied Neocities API key (`POST https://neocities.org/api/upload`), the Worker uploads the standalone static HTML/PWA/asset bundle (relative `./...` paths, `zero-leakage` subpath compatibility) to `https://<sitename>.neocities.org`.
4. **Zero-Key Static Archive Export:** Always available in browser memory with no server secret or passkey required, generating an offline-ready static directory bundle the user can upload anywhere manually.

## Consequences & Security Boundaries

### Protections Achieved

- XSS scripts running in the browser cannot read stored keys from storage, DOM, or `/api/vault/*` responses.
- Passive D1 backups or leaked `site_snapshots` contain no recoverable secrets; tampering with ciphertext or cross-tenant metadata fails `AES-256-GCM` tag checks via bound `AAD`.
- Hijacking a session cookie or firing CSRF requests cannot add/replace keys or trigger paid deployments without satisfying `userVerification: 'required'` on the registered passkey.

### Residual Operational Trust Boundaries

- Under Layer 1 (baseline AES-256-GCM without hardware `prf`), decrypted keys exist briefly in volatile Cloudflare Worker isolate memory while dispatching an allowlisted upstream request. Rotating `BYOK_MASTER_KEY` requires a documented re-wrapping migration keyed by `key_version`.
- Upstream token blast radius remains governed by the least-privilege scopes the user configures when minting tokens on Google AI Studio, OpenRouter, GitHub, Cloudflare, and Neocities.
