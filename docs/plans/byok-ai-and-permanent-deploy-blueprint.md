# Security Architecture & Implementation Blueprint: Passkey-Bound BYOK AI & Permanent Deployment

- **Companion ADRs:** [ADR 0016](../adr/0016-passkey-bound-byok-ai-and-permanent-deployment.md), [ADR 0017](../adr/0017-lsl-as-the-true-framework-zero-js-world-special-cases.md)
- **Unified Master Plan:** [LSL-First Framework Roadmap](./lsl-framework-first-roadmap.md)
- **Status:** Implemented (Waves 1-4 and Self-Service Site/Asset Deletion)
- **Date:** 2026-12-08

---

## 1. Threat Model & Security Controls Matrix

| Threat / Attack Vector | Required Control | Residual Risk / Boundary | Planned Test Verification |
| --- | --- | --- | --- |
| **XSS steals stored API keys** | Keys are never stored in `localStorage`, `sessionStorage`, `IndexedDB`, cookies, or DOM after initial submit. Write-only `PUT /api/vault/keys/:provider`; `GET /api/vault/keys` returns suffix + metadata only. | An XSS script could invoke proxy endpoints while a valid cookie + active step-up grant exist in the 120s window. | Unit + Edge assertions verifying `/api/vault/keys` and D1 query projections never emit plaintext keys; CSP blocks inline scripts. |
| **D1 SQLite database leak** | All rows in `user_secrets` store `AES-256-GCM` ciphertext with random 96-bit IV, `HKDF-SHA256(BYOK_MASTER_KEY, user_id + passkey_user_id)`, and `AAD = user_id|provider|cred_id|vN`. Fail closed (`503`) if `BYOK_MASTER_KEY` is missing or `< 32` bytes. | Without WebAuthn `prf`, an attacker who obtains *both* D1 and Cloudflare Worker secret `BYOK_MASTER_KEY` could decrypt Tier 1 rows. | Edge tests verifying `503` without `BYOK_MASTER_KEY`, ciphertext mismatch on swapped `user_id`/`provider` AAD, and distinct ciphertexts on identical plaintexts. |
| **Offline decryption even if server secrets leak** | Opportunistic Tier 2 wrapping using WebAuthn `prf` extension during passkey ceremony so wrapping key only exists after hardware UV tap. | Platform authenticators that omit `prf` fall back cleanly to Tier 1 (`HKDF + Master Secret + Step-Up`). | Unit tests covering both `prf`-wrapped envelope format (`scheme = 'webauthn-prf-v1'`) and Tier 1 envelope (`scheme = 'worker-hkdf-v1'`). |
| **Session hijack / CSRF mutates keys or deploys** | Any `PUT`/`DELETE` on `/api/vault/keys/*` and any external deploy requires a single-use or 120s-TTL `step_up_grants` record minted only after `verifyAuthenticationResponse` with `userVerification: 'required'`. Origin check enforces same-origin `WEBAUTHN_ORIGIN`. | None within session scope; passkey hardware prompt gates sensitive actions. | Edge tests confirming `403 STEP_UP_REQUIRED` without grant, `403` after TTL expiry, and cross-session / cross-user grant rejection. |
| **SSRF / key exfiltration via custom API URL** | Strict Worker-side host allowlist (`generativelanguage.googleapis.com`, `openrouter.ai`, `api.cloudflare.com`, `api.github.com`, `neocities.org`). Reject any request carrying custom base URLs. Strip auth headers and secrets from logs/errors. | Upstream provider rate-limits or outages. | Edge tests asserting custom endpoint parameters return `400`, and mock upstream error messages have token substrings scrubbed. |
| **Malicious SVG / HTML inside generated images** | Allow only raster MIME signatures verified by binary magic bytes (`PNG`, `WebP`, `JPEG`); reject SVG or active content; enforce `<= 2 MB` size limit and `X-Content-Type-Options: nosniff`. | None for script execution on served asset routes. | Unit/Edge tests verifying forged MIME headers (`image/svg+xml` labeled `image/png`) are rejected with `422`. |
| **Generated LSL code injection** | AI text output populates an untrusted draft buffer in Wizard Studio and compiles through `core/lsl-compiler.rkt` + `core/validation.rkt`. Never bypasses rulebooks. | Syntax/validation errors in AI drafts. | Existing security injection tests + unit test verifying oversized or malformed AI drafts fail compiler bounds cleanly. |

---

## 2. Cloudflare D1 Schema & R2 Asset Storage

### 2.1 Schema Additions (`adapters/edge/cloudflare/schema.sql`)

```sql
-- Extend auth_challenges ceremony CHECK constraint via table migration:
-- CHECK (ceremony IN ('registration', 'authentication', 'step_up'))

CREATE TABLE IF NOT EXISTS user_secrets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN (
    'gemini',
    'openrouter',
    'cloudflare_pages',
    'github_pages',
    'neocities'
  )),
  scheme TEXT NOT NULL DEFAULT 'worker-hkdf-v1' CHECK (scheme IN ('worker-hkdf-v1', 'webauthn-prf-v1')),
  bound_credential_id TEXT NOT NULL REFERENCES passkey_credentials(id) ON DELETE CASCADE,
  key_version INTEGER NOT NULL DEFAULT 1,
  iv_b64 TEXT NOT NULL,
  ciphertext_b64 TEXT NOT NULL,
  key_hint TEXT NOT NULL,            -- last 4 chars only, e.g. '....9x2a'
  metadata_json TEXT NOT NULL DEFAULT '{}', -- non-secret config (e.g. CF account_id/project, GH owner/repo, Neocities sitename)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  UNIQUE (user_id, provider)
);

CREATE TABLE IF NOT EXISTS step_up_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL REFERENCES passkey_credentials(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('vault_write', 'deploy', 'ai_generate')),
  grant_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS site_assets (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_slug TEXT NOT NULL,
  room_id TEXT NOT NULL DEFAULT '',
  asset_kind TEXT NOT NULL CHECK (asset_kind IN ('plate', 'sprite', 'attachment')),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/webp', 'image/jpeg')),
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  prompt_summary TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT 'gemini',
  model TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS site_deployments (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_slug TEXT NOT NULL,
  target TEXT NOT NULL CHECK (target IN ('github_pages', 'cloudflare_pages', 'neocities')),
  destination_url TEXT NOT NULL DEFAULT '',
  external_ref TEXT NOT NULL DEFAULT '', -- commit SHA / CF deployment id
  status TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_user_secrets_user ON user_secrets(user_id);
CREATE INDEX IF NOT EXISTS idx_step_up_grants_expires ON step_up_grants(expires_at);
CREATE INDEX IF NOT EXISTS idx_site_assets_owner_slug ON site_assets(owner_user_id, site_slug);
CREATE INDEX IF NOT EXISTS idx_site_deployments_owner_slug ON site_deployments(owner_user_id, site_slug);
```

### 2.2 Wrangler Config Additions (`adapters/edge/cloudflare/wrangler.toml`)

- Add R2 bucket binding `SITE_ASSETS` (`bucket_name = "lsl-site-assets"`) for binary images generated via BYOK AI, served via `/u/:handle/:slug/assets/:assetId` (immutable cache headers + `Content-Type` from verified `mime_type` + `X-Content-Type-Options: nosniff`).
- Document Worker secret provisioning command in deployment notes:
  - `npx wrangler secret put BYOK_MASTER_KEY` (random 32-byte base64url string).

---

## 3. Edge API Contract

### 3.1 Step-Up Passkey & Key Vault Endpoints

| Method & Path | Auth Requirements | Request / Response Shape |
| --- | --- | --- |
| `POST /api/auth/step-up/options` | Valid `lsl_session` cookie | Body `{ scope: 'vault_write' \| 'deploy' \| 'ai_generate' }`. Returns WebAuthn authentication options with `userVerification: 'required'` filtered to the signed-in user's `passkey_credentials` (plus optional `prf` eval salt). |
| `POST /api/auth/step-up/verify` | Valid `lsl_session` cookie + fresh WebAuthn assertion | Verifies `response` with `requireUserVerification: true`, updates counter, sets short-lived `HttpOnly` grant cookie or returns opaque single-use header token `X-LSL-StepUp` (`expiresAt` in 120s). |
| `GET /api/vault/keys` | Valid `lsl_session` cookie | Returns masked metadata only: `{ ok: true, masterConfigured: boolean, keys: [{ provider, scheme, keyHint, boundCredentialId, metadata, updatedAt, lastUsedAt }] }`. Never returns secret material. |
| `PUT /api/vault/keys/:provider` | `lsl_session` + valid `step_up` grant (`vault_write`) | Body `{ apiKey, metadata?, prfWrapped? }`. Encrypts with `AES-256-GCM` + HKDF subkey bound to `user_id` + `boundCredentialId`, upserts `user_secrets`, returns masked metadata only. Fails `503` if `BYOK_MASTER_KEY` absent. |
| `DELETE /api/vault/keys/:provider` | `lsl_session` + valid `step_up` grant (`vault_write`) | Deletes `(user_id, provider)` from `user_secrets`. |

### 3.2 Generative AI Proxy Endpoints

| Method & Path | Upstream Call & Constraints | Output Behavior |
| --- | --- | --- |
| `POST /api/ai/generate-image` | Decrypts user `gemini` secret from `user_secrets` (`x-goog-api-key`). Calls `POST https://generativelanguage.googleapis.com/v1beta/interactions` using `gemini-3.1-flash-image` or `gemini-3-pro-image`. Rate-limited per user + `<= 2 MB` cap. | Validates magic bytes (`PNG`/`WebP`/`JPEG`), hashes SHA-256, writes object to R2 (`SITE_ASSETS`), inserts `site_assets` row, returns `{ ok: true, asset: { id, url, mimeType, sha256 } }`. |
| `POST /api/ai/generate-draft` | Supports `provider: 'gemini'` (`gemini-4-hydrogen` via `interactions`) or `'openrouter'` (`openrouter.ai/api/v1/chat/completions`, selectable allowlisted models). System prompt enforces valid `#lang lsl` or Markdown schema. | Returns `{ ok: true, mode, content, model }` directly into the client Wizard Studio / Compose buffer without mutating saved world state. |

### 3.3 Permanent Deployment Endpoints

All three deployment endpoints require a valid `lsl_session`, valid `step_up` grant (`scope = 'deploy'`), and an active compiled snapshot for `slug`.

1. **`POST /api/sites/:slug/deploy/github-pages`**
   - Body / stored metadata: `{ owner, repo, branch: 'main', includeCloudflareWorkflow?: boolean, cloudflareProjectName?: string }`.
   - Generates static bundle files using the Static Site Compiler (Section 4), optionally attaches SHA-pinned `.github/workflows/pages.yml` and `.github/workflows/deploy-cloudflare.yml` workflows (which expect the user's own GitHub Actions secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`), commits them cleanly via the GitHub Contents / Git Data API (`api.github.com`), enables GitHub Pages workflow deployment if needed, and records the URL (`https://<owner>.github.io/<repo>/`) in `site_deployments`.
2. **`POST /api/sites/:slug/deploy/cloudflare-pages`**
   - Body / stored metadata: `{ accountId, projectName, productionBranch?: 'main' }`.
   - Uses user's `cloudflare_pages` token against `https://api.cloudflare.com/client/v4/accounts/<accountId>/pages/projects/<projectName>/deployments` (Direct Upload manifest + file upload) and records the permanent `https://<projectName>.pages.dev` URL.
3. **`POST /api/sites/:slug/deploy/neocities`**
   - Uses user's `neocities` API key (`POST https://neocities.org/api/upload`, multipart form with validated relative paths) to deploy the static bundle directly to `https://<sitename>.neocities.org`.
4. **`GET /api/sites/:slug/deployments`**
   - Returns deployment history (`target`, `destination_url`, `external_ref`, `status`, `created_at`).
5. **`DELETE /api/sites/:slug` and `DELETE /api/sites/:slug/assets/:id`**
   - Implemented in `adapters/edge/cloudflare/src/edge/site-delete.js` (`handleDeleteOwnedSite`, `handleDeleteSiteAsset`).
   - Enforces session auth, same-origin check, rate limiting (`RL_SITE`), ownership or `super_admin` role check, optional `expectedVersion` optimistic locking (`409 VERSION_CONFLICT`), R2 `SITE_ASSETS` object deletion, and D1 cleanup across `site_specs`, `site_records`, `site_relations`, `site_revisions`, `site_assets`, `site_deployments`, and `sites`.

---

## 4. Static Site Compiler & Permanent Bundle Layout

To ensure that sites built inside the browser runtime (`dist/` or Edge Wizard) work permanently outside our Worker—with zero server dependency or broken absolute paths—a pure client/Worker-shared module (`static-bundle.js`) emits deterministic relative-path files (`./...`):

```text
<site-root>/
  index.html                 # Interactive Adventure/Wiki/Browse shell + PWA links
  manifest.webmanifest       # Relative start_url "./", scope "./", generated icons
  sw.js                      # Offline cache for emitted routes and assets
  world.lsl                  # Source #lang lsl specification (if present)
  snapshot.json              # Canonical exported world snapshot
  p/<record-slug>.html       # Static SEO-friendly HTML page per Post / WikiPage
  assets/
    pwa-icon.svg
    pwa-icon-192.png
    pwa-icon-512.png
    generated-<id>.webp|png  # User-generated plates from R2 (if any)
    <fallback-room>.svg      # Built-in SVG backdrops used by the world
  .github/workflows/         # Emitted only for github_pages target when enabled
    pages.yml                # SHA-pinned actions/checkout + deploy-pages
    deploy-cloudflare.yml    # Optional SHA-pinned wrangler deploy workflow
```

All emitted HTML files share the CSP-safe Markdown + wikilink rewriter from `adapters/browser/web/modes/markdown.js` using relative `./p/<slug>.html` links so GitHub Pages project subpaths (`https://<user>.github.io/<repo>/`), Cloudflare Pages root paths, and Neocities sites all resolve cleanly without root-path leakage.

---

## 5. Browser UI Integration (Magpie Canon Compliant)

Following the Magpie Architect Canon (Rules 2, 5, 11, 12), vault and deployment setup live inside a dedicated **Settings & Deploy Sheet/Dialog** opened from the Wizard Publish panel or top `⋯` overflow menu—never cluttering the main Adventure/Wiki canvas:

1. **AI & Deployment Vault Tab (`#vault-dialog`):**
   - Displays supported providers: **Google DeepMind (Gemini)**, **OpenRouter**, **GitHub Pages**, **Cloudflare Pages**, **Neocities**.
   - Shows status (`Not connected` vs `Bound to passkey ••••9x2a`), a direct least-privilege token guide (exact scopes to select on each provider, e.g., GitHub Fine-Grained PAT `contents:write`, `pages:write`; Cloudflare `Pages:Edit`), a write-only password input, metadata inputs (`owner/repo`, `accountId/projectName`, `sitename`), and a **Touch Passkey & Encrypt** button.
   - Any Save or Remove action prompts `navigator.credentials.get()` step-up verification first.
2. **Generate Visuals & Resources Drawer (in Wizard Studio & Wiki Compose):**
   - **Generate Room Plate / Illustration:** Pre-populates from the active room or thing's `#lang lsl` `visual prompt` property (`The visual prompt of <Room|Thing> is "...".` per ADR 0017) + `Gemini Image` trigger (`gemini-3.1-flash-image` / `gemini-3-pro-image`). Saves verified image to `site_assets`, sets `backdrop` / sprite ref cleanly to `asset:<id>` in the `#lang lsl` IR, and flows automatically into Stage rendering and `static-bundle.js` export with zero `worldId` special-casing.
   - **Draft `#lang lsl` / Wiki Page:** Prompt field + Provider selector (`Gemini` / `OpenRouter`) inserting draft text into the editor buffer for explicit human compilation/save via `core/lsl-compiler.rkt`.
3. **Permanent Deploy Panel (Wizard Publish & Vault Dialog):**
   - Offers **Download Static Zip (No Key Needed)** unconditionally, plus **Deploy to GitHub Pages (+ Optional Cloudflare Workflow)**, **Deploy to Cloudflare Pages**, and **Deploy to Neocities** (enabled when a vaulted provider key is present, triggering step-up passkey prompt on deploy).

---

## 6. Phased TDD Implementation Status

### Wave 1 — Passkey Step-Up & Encrypted Vault Foundation (Implemented)
- **Tests:** `scripts/test_edge_worker.mjs` and `tests/unit/vault-ai-stepup.test.mjs` verify `503` when `BYOK_MASTER_KEY` is missing, AES-GCM encryption/AAD tamper failure, `GET /api/vault/keys` never returning plaintext, and `403` without fresh `step_up` grant.
- **Implementation:** `adapters/edge/cloudflare/schema.sql` (`user_secrets`, `step_up_grants`, `auth_challenges` `step_up` ceremony), `adapters/edge/cloudflare/src/edge/vault.js`, step-up routes in `adapters/edge/cloudflare/src/edge/auth.js` and `adapters/edge/cloudflare/src/worker.js`.

### Wave 2 — Generative AI Proxy & Asset Pipeline (Gemini + OpenRouter) (Implemented)
- **Tests:** Mock `fetch` contract tests in `tests/unit/vault-ai-stepup.test.mjs` and `tests/e2e/suites/edge-byok-deploy.e2e.mjs` verify `POST /api/ai/generate-image`, `POST /api/ai/generate-draft`, `POST /api/ai/tts`, SSRF host blocking, magic-byte validation (`PNG`/`WebP`/`JPEG` vs fake SVG `422`), and error secret scrubbing.
- **Implementation:** `adapters/edge/cloudflare/src/edge/ai.js`, `adapters/edge/cloudflare/src/edge/assets.js`, R2 `SITE_ASSETS` binding and `site_assets` table, Stage backdrop resolution for `asset:<id>`.

### Wave 3 — Static Bundle Compiler & Permanent Deployers (Implemented)
- **Tests:** `tests/unit/static-bundle.test.mjs` validates emitted relative paths (`./p/*.html`), zero raw secrets, valid SHA-pinned GitHub workflow YAML, plus mock HTTP tests for GitHub Contents/Pages API, Cloudflare Pages Direct Upload API, and Neocities `/api/upload`.
- **Implementation:** `adapters/browser/web/static-bundle.js`, `adapters/edge/cloudflare/src/edge/deploy.js`, `site_deployments` tracking.

### Wave 4 — Browser UI, Self-Service Deletion, Security Hygiene & ADR Activation (Implemented)
- **Implementation:**
  - `adapters/browser/web/auth/vault.js` and `adapters/browser/web/auth/publish.js` (Step-Up ceremony, write-only Vault UI, static archive export, permanent deployment, branding/theme presets, live preview, and site voice pack regeneration).
  - `adapters/edge/cloudflare/src/edge/site-delete.js` (self-service `DELETE /api/sites/:slug` and `DELETE /api/sites/:slug/assets/:id` with ownership/version checks, R2 cleanup, and normalized D1 deletion).
  - ADR 0016 status promoted to `Accepted`; verified via `tests/unit/*.test.mjs`, `scripts/build_browser.py`, `scripts/smoke_browser_bundle.mjs`, `scripts/test_edge_worker.mjs`, `tests/e2e/runner.mjs`, and `scripts/check_repo_hygiene.py`.
