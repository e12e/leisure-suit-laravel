# 06. Authentication and Deployment

This chapter maps standard PHP Laravel (`laravel.com/docs/authentication`, `authorization`, and `deployment`) to `#lang lsl`. PHP Laravel pairs session/Sanctum `User` authentication and `Gate`/`Policy` classes (`$this->authorize(...)`) with server deployments on Laravel Forge or Laravel Cloud. *Leisure Suit Laravel* separates in-world authorization (`authenticated` and `owner` player rules in `Before`/`Check` rulebooks) from multi-user edge authentication (Cloudflare Workers + D1 Passkeys via `@simplewebauthn/server`), while supporting both static GitHub Pages sandboxes and same-origin Edge deployments.

## Crosswalk

| Aspect | PHP Laravel (`laravel.com/docs`) | Leisure Suit Laravel (`#lang lsl`) |
| --- | --- | --- |
| User / Session Guard | `User` model + `auth` / Sanctum middleware | World `authenticated` flag + Edge `sessions` (`lsl_session` cookie) |
| Authorization Rules | `Gate::define` / `Policy` classes and `can:` middleware | `Before` and `Check` `refuse 401`/`403` + Edge `owner_user_id` ownership check |
| Credential Storage | `users` password hashes / Sanctum `personal_access_tokens` | `passkey_credentials` (WebAuthn public key + counter) in Cloudflare D1 |
| Static / Local Deploy | Local `php artisan serve` | Native `artisan serve` or static GitHub Pages (`dist/` + `IndexedDB`) |
| Cloud Production Deploy | Laravel Forge / Laravel Cloud | Cloudflare Workers + D1 (`adapters/edge/cloudflare/cloudflare.config.ts`) |

## World-Level Authentication and Authorization

Inside any `#lang lsl` world, player authorization is explicit state evaluated by rulebooks:

- `The player starts not authenticated.` initializes the `authenticated` flag to `#f`.
- `Instead of using <Badge>: set authenticated to true and say "...".` unlocks the session deterministically through an action.
- `Before` and `Check` rules check `when the player is not authenticated` and abort with `refuse 401 with "..."` (or `403` for role/policy denials).

This guarantees that CLI (`artisan tinker`), native HTTP (`dispatch-http-intent`), browser modes (`Adventure`, `Browse Site`, `Wizard`), and Quick Travel (`travel`) enforce identical authorization logic.

## Multi-User Passkeys and Multi-Tenant Edge Architecture

For multi-user hosting, `adapters/edge/cloudflare/` implements the Worker and D1 backend specified in `docs/adr/0007-edge-passkey-auth-cloudflare-d1.md`.

### D1 Database Schema (`adapters/edge/cloudflare/schema.sql`)

Eight core SQLite/D1 tables store passkeys, challenges, sessions, published sites, normalized content records/revisions, and scoped MCP tokens:

- `users`: `id`, `handle` (unique), `display_name`, `passkey_user_id` (unique).
- `passkey_credentials`: `id`, `user_id`, `passkey_user_id`, `credential_public_key` (`BLOB`), `credential_device_type`, `credential_backed_up`, `aaguid`, `transports`, `counter`, `registered_at`, `last_used_at`.
- `auth_challenges`: single-use 5-minute TTL challenges (`challenge`, `ceremony`, `expected_uv`, `expires_at`, `consumed_at`).
- `sessions`: `token_hash` (SHA-256 of the 32-byte cookie token) and `expires_at`.
- `sites`: multi-tenant worlds (`owner_user_id`, `slug`, `title`, `world_template`, `state_json`, `version`, `published`).
- `site_records`, `site_relations`, `site_revisions`: normalized entity rows, relation edges, and immutable Markdown revision history synced alongside `sites.state_json` with optimistic `version` `409` concurrency checks (ADR 0013).
- `mcp_tokens`: SHA-256 hashed scoped Bearer tokens (`read` / `read-write`) for MCP clients.

### Worker Routes (`adapters/edge/cloudflare/src/worker.js`, `src/edge/*`, `src/mcp/*`)

Using `@simplewebauthn/server` (`^14.1.0`) with pinned `[COSEALG.ES256, COSEALG.EdDSA, COSEALG.RS256]`:

- `POST /api/auth/register/options` and `POST /api/auth/register/verify`: issues discoverable passkey registration options (`residentKey: "required"`, `userVerification: "preferred"`), derives `rpId` from `env.WEBAUTHN_RP_ID || url.hostname`, verifies attestation (`requireUserPresence: true`), consumes the challenge atomically (`UPDATE auth_challenges SET consumed_at = ? WHERE ... AND consumed_at IS NULL AND expires_at > ? RETURNING *`), and sets `lsl_session=<token>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`.
- `POST /api/auth/login/options` and `POST /api/auth/login/verify`: emits `allowCredentials: []` for Conditional UI, verifies monotonic signature counters, and returns HTTP `404` (`UNKNOWN_CREDENTIAL`) when a credential ID is not registered.
- `POST /api/auth/logout` and `GET /api/auth/me`: clears or inspects the current session user.
- `GET|POST /api/sites`, `GET /api/sites/:slug`, `PUT /api/sites/:slug/action`, `GET /api/sites/public/:handle/:slug`: authenticates session cookies (`401` if missing) and enforces `owner_user_id` (`403` on cross-user access) plus optimistic `version` checks (`409` on conflict), persisting Wizard mutations into `sites.state_json` and normalized `site_records`/`site_relations`/`site_revisions`.
- `GET /u/:handle/:slug`, `GET /u/:handle/:slug/p/:record-slug`: serves HTML-escaped interactive Markdown/wikilink/backlink reader views (strict CSP `script-src 'self'` with `/pub-audio.js`) or JSON (`?format=json` / `Accept: application/json`) for `published = 1` sites (`404` if missing or unpublished), with links back to `/?site=@handle/slug&mode=browse` and `/?site=@handle/slug&mode=adventure`.
- Static fallback: delegates all non-`/api/*` and non-`/u/*` paths to `env.ASSETS.fetch(request)`.

### Browser WebAuthn Integration Points

In the current codebase, `adapters/browser/web/index.html` exposes `<div id="auth-slot" class="auth-slot" data-slot="auth"></div>` and `adapters/browser/web/modes.js` exposes `<div id="wizard-publish-slot" ...>` as DOM mount points. Browser passkey clients (`adapters/browser/web/auth.js`, `auth/webauthn.js`) use native `PublicKeyCredential` APIs (`getClientCapabilities()`, `parseCreationOptionsFromJSON()`, `parseRequestOptionsFromJSON()`, Conditional UI `AbortController`, server-returned `rpId`, and `signalUnknownCredential()` on `404 UNKNOWN_CREDENTIAL`), while keeping static hosts usable locally via browser `IndexedDB`.

## Deploying Static Sandbox vs. Permanent Self-Hosting

When hosting `dist/` on static-only infrastructure (such as GitHub Pages, Cloudflare Pages, or Nginx), **mutations are saved only in each visitor's local browser `IndexedDB`** and do not sync across visitors or devices. For shared persistent storage, use either the **Native Racket + SQLite/FTS5 server** or your own **Cloudflare Workers + D1 + R2** deployment. See [docs/SELF_HOSTING.md](../SELF_HOSTING.md) for full self-hosting instructions outside our infrastructure.

### Static GitHub Pages Build (`.github/workflows/pages.yml`)

`.github/workflows/pages.yml` builds and publishes the static `dist/` directory:

1. Checks out the repo, installs Racket v9.3 CS (`Bogdanp/setup-racket` pinned by 40-char SHA), installs `anaphoric`, `ollama`, and `racketscript-compiler`, links the local package, and sets up Node 24.
2. Runs `raco test tests/`, `python3 scripts/build_browser.py`, and `node scripts/smoke_browser_bundle.mjs`.
3. Uploads `dist/` via `actions/upload-pages-artifact` and deploys via `actions/deploy-pages`.

Because `build_browser.py` forbids root-absolute asset URLs, `dist/` works directly under a GitHub Pages repository subpath with zero backend services. Logged-in Edge users can also trigger permanent static deploys to GitHub Pages, Cloudflare Pages, or Neocities (`adapters/edge/cloudflare/src/edge/deploy.js`) or export a self-contained static ZIP directly from **Build** (`adapters/browser/web/static-bundle.js`).

## Deploying Same-Origin Edge Runtime to Your Own Cloudflare Account

`adapters/edge/cloudflare/cloudflare.config.ts` in this repository is bound to the demo deployment's D1 database (`f2f89094-83c5-4f66-81a8-d7c4672baf33`) and R2 bucket (`lsl-site-assets`), plus an hourly cleanup cron (`triggers.scheduled({ schedule: "15 * * * *" })`). To self-host on your own Cloudflare account via the GA Cloudflare CLI (`cf`):

1. Start from `adapters/edge/cloudflare/cloudflare.config.example.ts` (`cp adapters/edge/cloudflare/cloudflare.config.example.ts adapters/edge/cloudflare/cloudflare.config.ts`).
2. Create your own D1 database (`cf d1 create --name <name>`) and R2 bucket (`cf r2 buckets create --name <name>`), set your `id` in `cloudflare.config.ts`, and keep public `r2.dev` bucket access disabled (`cf r2 buckets domains managed get <bucket>`).
3. Run the build, install dependencies, apply `schema.sql`, and optionally configure `BYOK_MASTER_KEY` and `SPONSOR_URL`:

```text
python3 scripts/build_browser.py
npm --prefix adapters/edge/cloudflare ci
python3 scripts/apply_d1_schema.py --database-id <YOUR_D1_DATABASE_ID>
npx --prefix adapters/edge/cloudflare cf workers secrets update BYOK_MASTER_KEY --worker my-lsl-edge
npx --prefix adapters/edge/cloudflare cf build
npx --prefix adapters/edge/cloudflare cf deploy --prebuilt
```

4. For Cloudflare WAF rate limiting and Worker `caches.default` caching, attach a custom domain (`domains: ["lsl.example.com"]`, `workersDev: false`) as documented in [docs/SELF_HOSTING.md](../SELF_HOSTING.md).

Never commit `.env`, `.dev.vars`, `.cloudflare/`, or `.wrangler/` state directories; `scripts/check_repo_hygiene.py` flags them automatically.

## Step 6 (Build-Along): Auth-Guarded Publishing Flow

This complete `#lang lsl` module adds `The Member Badge`, initializes the player as unauthenticated, unlocks `authenticated` on badge use, and enforces `Before`/`Check` `refuse 401` guards on room entry, record creation, and deletion:

```lsl
#lang lsl

Title is "Tiny LinkedIn".
Intro is "Use The Member Badge to authenticate before entering /cv or mutating Contacts.".

A Contact is a kind of person.
A Contact has a text called name and a text called headline.

Networking Lobby is a room at "/lobby".
The description of Networking Lobby is "Atrium with The Member Badge and links to /cv.".

CV Studio is a room at "/cv".
CV Studio is north of Networking Lobby.
The description of CV Studio is "Protected studio for editing career entries.".

The Member Badge is a thing in Networking Lobby.
The description of The Member Badge is "Passkey-backed badge granting authenticated authoring access.".

Grace Hopper is a Contact in Networking Lobby with name "Grace Hopper" and headline "Compiler Pioneer".

The player starts in Networking Lobby.
The player starts not authenticated.

Check entering CV Studio when the player is not authenticated: refuse 401 with "Authenticate with The Member Badge before entering CV Studio.".
Before creating a Contact when the player is not authenticated: refuse 401 with "Authentication required to create a Contact.".
Before deleting a Contact when the player is not authenticated: refuse 401 with "Authentication required to delete a Contact.".
Instead of using The Member Badge: set authenticated to true and say "Authenticated session active.".
Carry out creating a Contact: create a Contact and say "Added Contact.".
Carry out deleting a Contact: delete target and say "Removed Contact.".
```
