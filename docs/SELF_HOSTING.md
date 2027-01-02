# Self-Hosting Leisure Suit Laravel Outside Our Infrastructure

*Leisure Suit Laravel* compiles `#lang lsl` specifications into standalone static assets, a native Racket + SQLite/FTS5 server, or a user-owned Cloudflare Workers + D1 + R2 edge service. None of the self-hosting paths depend on `lsl.updraft.work` or `e12e.github.io`.

---

## Storage and Hosting Matrix

Before choosing a host, understand where wiki pages, posts, and game state live in each mode:

| Mode | Where Edits Are Stored | Visitor Experience | Backend Required |
| --- | --- | --- | --- |
| **Published Static Snapshot** (`static-bundle.js` ZIP / Pages / Nginx / S3) | Baked into exported `index.html`, `p/<slug>.html`, `site-snapshot.json`, `source.lsl` | Read-only for visitors (Markdown, `[[wikilinks]]`, backlinks, search, TOC, PWA offline cache). Update by re-exporting. | None |
| **Interactive Static Browser Bundle** (`dist/` hosted on any static web server) | Per-visitor local browser **`IndexedDB`** (`lsl-leftys-db`) | Read/write inside **that single browser/device only**. Edits do not sync across visitors and are lost if browser storage is cleared (use **Export JSON** or **Download Static ZIP** to keep backups). | None |
| **Native Racket Server** (`adapters/server/main.rkt` / Docker) | Server-side **SQLite + FTS5** (`--db /data/lsl-world.sqlite`) | Shared persistent multi-visitor database, full HTTP API, `/api/search` FTS5, `/api/mcp`, optional local Ollama/Whisper voice. | Linux / macOS / Docker |
| **Own Cloudflare Workers Edge** (`adapters/edge/cloudflare/`) | Your own **Cloudflare D1** SQLite + **R2** object bucket (`SITE_ASSETS`) | Multi-tenant WebAuthn Passkeys, shared `/u/:handle/:slug` pages, normalized revisions, BYOK AI/Deploy vault, MCP. | Free Cloudflare account |

---

## Path 1: Static HTML Hosting (Zero Backend)

### Option A — Export a Read-Only Static Wiki from Wizard / Build
1. Open the app (locally via `mise run serve` or on the sandbox), go to **Build**, paste or edit your `#lang lsl` file, click **Compile & Load**, and author pages in **Browse / Build**.
2. Click **Download Static Bundle (.zip)** in **Build**. The archive (`adapters/browser/web/static-bundle.js`) emits strictly relative (`./...`) files: `index.html`, `p/<slug>.html`, `site-snapshot.json`, `source.lsl`, `manifest.webmanifest`, `sw.js`, and optional SHA-pinned GitHub Actions workflows.
3. Unzip onto **any** static host (GitHub Pages, Cloudflare Pages, Neocities, Nginx, Caddy, S3, or any subpath web directory). Visitors read all articles, `[[wikilinks]]`, backlinks, and search offline with zero backend.
4. To publish updates later, edit your `.lsl` file or saved JSON snapshot, re-export the ZIP, and replace the static directory.

### Option B — Host the Full Interactive Browser App (`dist/`)
1. Build the static bundle:
   ```text
   mise run setup-pkg
   mise run build-browser
   ```
2. Copy the generated `dist/` folder to any static web server (no Node.js or Racket runtime needed in production).
3. **Important storage caveat:** When `dist/` runs without a server backend, `adapters/browser/web/transport.js` stores mutations only in each visitor's browser `IndexedDB`. Put a note for visitors if they expect shared persistence, or use Path 2 / Path 3 below for a real multi-user database.
4. To hide or customize the upstream sponsorship link on your own `dist/` host, edit `<meta name="lsl-sponsor-url" content="">` in `adapters/browser/web/index.html` (or built `dist/index.html`) to `""` or your own URL before deploying.

---

## Path 2: Native Racket + SQLite/FTS5 Server (VPS, Homelab, or Docker)

`mise.toml` uses `scripts/run_racket.py`, which resolves `racket` and `raco` from `PATH` on Linux/Docker as well as `/Applications/Racket v9.3/bin/` on macOS.

### Option A — Direct Linux / macOS Host
1. Install **Racket v9.3 CS**, **Node.js 24**, and **Python 3**.
2. Install Racket packages and link the repository:
   ```text
   raco pkg install --auto --batch --name anaphoric https://github.com/SuzanneSoy/anaphoric.git
   raco pkg install --auto --batch ollama racketscript-compiler
   mise run setup-pkg
   ```
3. Build `dist/` so `adapters/server/main.rkt` serves compiled ES6 JS automatically on `GET /`:
   ```text
   mise run build-browser
   ```
4. Start the server for any showcase or custom `.lsl` file:
   ```text
   mise run serve -- --world my-wiki.lsl --port 8080 --listen-ip 127.0.0.1 --db /var/lib/lsl/world.sqlite
   ```
   - `default-static-dir` automatically selects `dist/` when `dist/index.html` exists (falling back to `adapters/browser/web` if unbuilt).
   - Keep `--listen-ip 127.0.0.1` when placing Caddy or Nginx in front; use `--listen-ip 0.0.0.0` only on trusted private networks or containers.
   - **Lock down mutations and CORS for public deployments:** set `LSL_ADMIN_TOKEN` (or `--admin-token`) and `LSL_CORS_ORIGIN` (or `--cors-origin`) so `POST /api/action`, `POST /api/intent`, `POST /api/voice`, `POST /api/reset`, mutating `/api/mcp` tools (`run_world_command`, `run_world_action`), and non-`GET` world routes require `Authorization: Bearer <token>` and enforce `session-auth-enforced` against in-world flag spoofing:
     ```text
     LSL_ADMIN_TOKEN=replace-with-random-secret LSL_CORS_ORIGIN=https://wiki.example.com mise run serve -- --world my-wiki.lsl --db /var/lib/lsl/world.sqlite
     ```

#### Example Caddy Reverse Proxy (`/etc/caddy/Caddyfile`)
```text
wiki.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

#### Example Nginx Reverse Proxy
```text
server {
    listen 443 ssl http2;
    server_name wiki.example.com;
    # configure ssl_certificate / ssl_certificate_key

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

#### Example `systemd` Unit (`/etc/systemd/system/lsl.service`)
```ini
[Unit]
Description=Leisure Suit Laravel Native Server
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/leisure-suit-laravel
ExecStart=/usr/bin/racket adapters/server/main.rkt --world examples/blog-wiki.lsl --port 8080 --listen-ip 127.0.0.1 --db /var/lib/lsl/world.sqlite --static-dir /opt/leisure-suit-laravel/dist
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

#### Safe SQLite Backup
```text
sqlite3 /var/lib/lsl/world.sqlite ".backup '/var/backups/lsl-world-backup.sqlite'"
```

### Option B — Docker Container
The root `Dockerfile` installs Racket packages, compiles `dist/`, and launches the native server on port `8080`:

```text
docker build -t lsl-server .
docker run -d --name lsl-wiki \
  -p 8080:8080 \
  -v lsl-data:/data \
  -e LSL_WORLD=examples/blog-wiki.lsl \
  lsl-server
```

To mount a custom `.lsl` file from the host:
```text
docker run -d --name my-lsl-wiki \
  -p 8080:8080 \
  -v lsl-data:/data \
  -v "$(pwd)/my-wiki.lsl:/app/my-wiki.lsl:ro" \
  -e LSL_WORLD=/app/my-wiki.lsl \
  lsl-server
```

---

## Path 3: Your Own Cloudflare Account (Workers + D1 + R2 + WAF)

Do **not** deploy with the repository's committed `adapters/edge/cloudflare/cloudflare.config.ts` unmodified—it points to our live `lsl-edge-db` `id` (`f2f89094-83c5-4f66-81a8-d7c4672baf33`) and `lsl-site-assets` bucket. Use `adapters/edge/cloudflare/cloudflare.config.example.ts` as your starting template, and run all provisioning and configuration steps through the **Cloudflare CLI (`cf`)** (`cf@1`):

1. **Build browser assets and install Edge Worker dependencies:**
   ```text
   python3 scripts/build_browser.py
   npm --prefix adapters/edge/cloudflare ci
   ```
2. **Copy the self-hosting `cloudflare.config.ts` template:**
   ```text
   cp adapters/edge/cloudflare/cloudflare.config.example.ts adapters/edge/cloudflare/cloudflare.config.ts
   ```
3. **Create your own D1 database and R2 bucket via `cf`:**
   ```text
   npx --prefix adapters/edge/cloudflare cf auth login
   npx --prefix adapters/edge/cloudflare cf d1 create --name my-lsl-edge-db
   npx --prefix adapters/edge/cloudflare cf r2 buckets create --name my-lsl-site-assets
   ```
   Copy the returned D1 `uuid` into `DB: bindings.d1({ id: ... })` inside `adapters/edge/cloudflare/cloudflare.config.ts`.
4. **Apply the D1 schema:**
   ```text
   python3 scripts/apply_d1_schema.py --database-id <YOUR_D1_DATABASE_ID>
   ```
5. **Configure optional BYOK encryption secret, RP pinning, and admin bootstrap handles:**
   - Generate a random 32-byte base64 key for the BYOK AI/deploy vault:
     ```text
     npx --prefix adapters/edge/cloudflare cf workers secrets update BYOK_MASTER_KEY --worker my-lsl-edge
     ```
   - Set `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGIN`, and `ADMIN_HANDLES` in `cloudflare.config.ts` so WebAuthn passkeys stay pinned to your production domain and specified handles receive the `admin` role.
   - Save the **8 single-use recovery codes** shown at account registration (or regenerate them in **Account -> Regenerate Recovery Codes**). If you migrate domains later and need to wipe stale credentials on D1, use:
     ```text
     mise x -- python3 scripts/reset_edge_passkeys.py --remote --mode credentials-only --dry-run
     ```
6. **Keep spend bounded at \$0/month:**
   - Ensure the public `r2.dev` bucket URL remains **disabled** so all asset reads flow through Worker quotas and `caches.default`:
     ```text
     npx --prefix adapters/edge/cloudflare cf r2 buckets domains managed get my-lsl-site-assets
     ```
   - Configure spend notifications via `cf`:
     ```text
     npx --prefix adapters/edge/cloudflare cf billing spend-policies create --product-id workers --action notification --threshold-cents 100 --notification-email ops@example.com --enabled true
     ```
   - `cloudflare.config.example.ts` includes `triggers.scheduled({ schedule: "15 * * * *" })` (pruning expired `auth_challenges`, `sessions`, and `step_up_grants`) and documents optional quota overrides (`MAX_GLOBAL_ASSETS_BYTES`, `MAX_USER_ASSETS_BYTES`, `MAX_SITE_ASSETS_BYTES`, `MAX_SITE_ASSETS_COUNT`, `MAX_TOTAL_USERS`, `MAX_ACTIVE_CHALLENGES`, `MAX_USER_SITES`).
   - `SPONSOR_URL: bindings.text("")` disables the upstream Sponsor link in published `/u/:handle/:slug` SSR pages by default.
7. **Bind a custom domain and enable Cloudflare Free-tier WAF via `cf`:**
   - Zone-level WAF custom rules, WAF Rate Limiting rules, and Worker `caches.default` caching do **not** run on `*.workers.dev`.
   - Attach a subdomain in a Cloudflare DNS zone on your account inside `cloudflare.config.ts`:
     ```ts
     workersDev: false,
     domains: ["lsl.example.com"],
     ```
   - Build and deploy via `cf`:
     ```text
     npx --prefix adapters/edge/cloudflare cf build
     npx --prefix adapters/edge/cloudflare cf deploy --prebuilt
     ```
   - Preview and apply the Free-tier `http_ratelimit` zone ruleset entrypoint using `cf rulesets` (append `--dry-run` first to inspect the API payload):
     ```text
     npx --prefix adapters/edge/cloudflare cf rulesets entrypoint replace http_ratelimit --zone example.com --name "lsl-rate-limit" --rules '[{"description":"LSL auth and upload limit","enabled":true,"expression":"(http.host eq \"lsl.example.com\" and (starts_with(http.request.uri.path, \"/api/auth/\") or (http.request.method eq \"POST\" and contains(http.request.uri.path, \"/assets\"))))","action":"block","ratelimit":{"characteristics":["ip.src"],"period":10,"requests_per_period":20,"mitigation_timeout":10}}]' --dry-run
     ```
8. **Optional custom-domain alignment:** In `adapters/browser/web/index.html`, set `<meta name="lsl-edge-url" content="https://lsl.example.com">` and `<meta name="lsl-sponsor-url" content="">` before building `dist/`.

---

## Path 4: Publishing Your Own `.lsl` File Without Touching Core Code

You have three ways to ship your own `#lang lsl` application without modifying `adapters/browser/entry.rkt`:

1. **Direct Native / Docker Hosting:** Pass `--world path/to/my-app.lsl` (or `-e LSL_WORLD=...` in Docker).
2. **Live Spec Studio + Export Static ZIP:** Paste `my-app.lsl` into **Build -> Live #lang lsl Studio**, compile, populate records, and click **Download Static Archive (No Key Needed)** to get standalone static HTML for any web host.
3. **Edge Multi-Tenant Publish:** Sign in with a Passkey on your Edge Worker (`Path 3`) or on `https://lsl.updraft.work/` and publish directly to `/u/<handle>/<slug>` with Markdown SSR, `[[wikilinks]]`, backlinks, revisions, MCP JSON-RPC, and optional permanent deployers (`GitHub Pages`, `Cloudflare Pages`, `Neocities`).

---

## Promoting from Local Browser Storage (`IndexedDB`) to Shared Storage

You can start prototyping a wiki or application locally in any browser (`IndexedDB`) with zero account setup, enter your pages manually, and later promote the exact live data to shared persistent hosting:

### A. Browser `IndexedDB` -> Hosted or Self-Hosted Cloudflare Edge (`D1`)
- **Same origin (`https://lsl.updraft.work/` or your own Edge Worker):** Sign in or register a Passkey (`Settings -> Account & Sync`), open **Build**, set your slug (plus your optional **Project Support / Sponsor URL**), and click **Publish Site**. Your live `IndexedDB` state and custom `.lsl` source upload directly to shared Cloudflare `D1` tables (`/u/<handle>/<slug>`).
- **Separate origin (`https://e12e.github.io/leisure-suit-laravel/` or a local static folder):** Open **Settings -> Save Data -> Export JSON** to download `<world>-save.json`, visit your Edge URL, click **Settings -> Save Data -> Import JSON**, sign in with a Passkey, and click **Publish Site**.

### B. Browser `IndexedDB` -> Native Racket Server (`SQLite + FTS5`) or Docker
1. In your browser session, click **Settings -> Save Data -> Export JSON** to download `<world>-save.json`.
2. Import the exported JSON directly into SQLite (and optionally extract an embedded custom `#lang lsl` spec):
   ```text
   mise run artisan -- --world examples/blog-wiki.lsl import --from blog-wiki-save.json --db lsl-world.sqlite --fresh
   ```
   For a custom `.lsl` world authored in Live Spec Studio:
   ```text
   mise run artisan -- --world examples/blog-wiki.lsl import --from custom-save.json --extract-world my-wiki.lsl --db lsl-world.sqlite
   mise run artisan -- --world my-wiki.lsl import --from custom-save.json --db lsl-world.sqlite --fresh
   ```
3. Start the server pointing at the seeded SQLite database:
   ```text
   mise run serve -- --world my-wiki.lsl --db lsl-world.sqlite
   ```
4. Export portable JSON back out of SQLite at any time for backups or promotion to Edge:
   ```text
   mise run artisan -- --world my-wiki.lsl export --db lsl-world.sqlite --out backup.json
   ```

---

## Per-Site User-Owned Sponsorship Links

If you fork this project, self-host it, or host your own `.lsl` site on our infrastructure (`https://lsl.updraft.work/`):

- In **Build -> Publish Site**, set **Project Support / Sponsor URL (optional)** to your own GitHub Sponsors, Open Collective, or support URL (e.g. `https://github.com/sponsors/<your-handle>`).
- Your support link appears with **Support This Project** on your published `/u/<handle>/<slug>` pages, in downloaded static HTML ZIP exports, and in permanent deployments (`GitHub Pages`, `Cloudflare Pages`, `Neocities`).
- All contributions go directly to your project—our hosted instance takes nothing.

---

## Mandatory Verified Email, Email Recovery, and Pre-Registered Super-Admins

By default, production Cloudflare Workers deployments require verified email during new passkey registration (`EMAIL_VERIFICATION_REQUIRED: bindings.text("true")` in `cloudflare.config.ts`) without storing any plaintext email addresses in D1. Every email is stored solely as a keyed `email_lookup` HMAC tag plus per-record random `email_salt` and `email_hash`.

### 1. Configure an Outbound Email Provider (Cloudflare Edge)

Pick one provider and set its secret via `cf workers secrets update` (never commit keys to git):

- **Resend (default for `lsl.updraft.work`):**
  ```text
  npx --prefix adapters/edge/cloudflare cf workers secrets update RESEND_API_KEY --worker my-lsl-edge
  ```
- **Postmark:** `cf workers secrets update POSTMARK_SERVER_TOKEN --worker my-lsl-edge` (optionally set `EMAIL_PROVIDER: bindings.text("postmark")`)
- **Mailgun:** `cf workers secrets update MAILGUN_API_KEY --worker my-lsl-edge` + set `MAILGUN_DOMAIN` (and `MAILGUN_REGION: bindings.text("eu")` for EU domains)
- **Brevo:** `cf workers secrets update BREVO_API_KEY --worker my-lsl-edge`
- **Custom HTTPS Webhook:** `cf workers secrets update EMAIL_WEBHOOK_URL --worker my-lsl-edge` (and optional `EMAIL_WEBHOOK_TOKEN`)
- **Local Development Console Mode (no mail account needed):** set `EMAIL_PROVIDER: bindings.text("console")` and `ALLOW_CONSOLE_EMAIL: bindings.text("true")` (or access on `localhost`/`127.0.0.1`) to log 6-digit codes and magic links to the Worker console and return dev hints locally.

### 2. Pre-Register Global `super_admin` Emails

Keep personal operator emails out of git by setting them as a Cloudflare Worker secret:

```text
npx --prefix adapters/edge/cloudflare cf workers secrets update SUPER_ADMIN_EMAILS --worker my-lsl-edge
```

Enter one or more comma-separated email addresses when prompted. Alternatively, precompute `email_lookup` HMAC hashes using `scripts/hash_admin_email.mjs` and set `SUPER_ADMIN_EMAIL_HASHES` in `cloudflare.config.ts`:

```text
EMAIL_HASH_PEPPER="<your-secret-pepper>" /opt/homebrew/bin/mise x -- node scripts/hash_admin_email.mjs --email admin@example.com
```

Once signed in with that verified email (or listed in `SUPER_ADMIN_HANDLES`), the Passkey Account dialog reveals the **Global Super-Admin** panel backed by step-up protected `/api/admin/*` endpoints.

### 3. Local Native Racket Server Super-Admin Configuration

When self-hosting with the native Racket server (`adapters/server/main.rkt`), pass pre-registered super-admin emails via CLI or environment variable alongside `--admin-token`:

```text
LSL_ADMIN_TOKEN="<token>" LSL_SUPER_ADMIN_EMAILS="admin@example.com" mise run serve
```

Or using CLI flags directly:

```text
mise run serve -- --admin-token "<token>" --super-admin-emails "admin@example.com"
```

---

## Optional PostgreSQL Telemetry, Metrics & Error Log Viewer (ADR 0023)

Both the native Racket server and the Cloudflare Workers edge adapter emit request telemetry and expose `GET /api/admin/metrics` and `GET /api/admin/logs` for authenticated `super_admin` operators. PostgreSQL is strictly optional: if no database is configured or the database is unreachable, both runtimes fail open to a bounded 500-entry in-memory ring buffer (`backend: "memory"` or `"memory-fallback"`) and never fail HTTP requests.

### 1. Apply the PostgreSQL Schema

Apply [`docs/sql/postgres-telemetry-schema.sql`](sql/postgres-telemetry-schema.sql) to any PostgreSQL 14+ database (Neon, Supabase, RDS, or self-hosted Postgres). The DDL is idempotent (`CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`):

```text
psql "$LSL_TELEMETRY_PG_URL" -f docs/sql/postgres-telemetry-schema.sql
```

This creates `lsl_access_logs` and `lsl_metric_rollups` along with descending indexes on `created_at`, `(status_code, created_at)`, and `(route_group, created_at)`.

### 2. Configure Native Racket Server (`LSL_TELEMETRY_PG_URL`)

Set `LSL_TELEMETRY_PG_URL` as a `postgres://user:password@host:5432/dbname?sslmode=require` URL or `key=value` DSN before launching `adapters/server/main.rkt`:

```text
LSL_TELEMETRY_PG_URL="postgres://lsl_telemetry:replace-me@db.example.com:5432/lsl?sslmode=require" LSL_ADMIN_TOKEN="<token>" mise run serve
```

### 3. Configure Cloudflare Edge Worker (`LSL_TELEMETRY_PG_REST_URL`)

Set an HTTPS PostgREST or Hyperdrive HTTP bridge endpoint and optional API key secret on the Worker:

```text
npx --prefix adapters/edge/cloudflare cf workers secrets update LSL_TELEMETRY_PG_REST_URL --worker my-lsl-edge
npx --prefix adapters/edge/cloudflare cf workers secrets update LSL_TELEMETRY_PG_API_KEY --worker my-lsl-edge
```

`LSL_TELEMETRY_PG_REST_URL` accepts `https://` URLs without embedded credentials (or loopback `http://localhost` / `http://127.0.0.1` in local development). Outbound telemetry calls use `redirect: "manual"` and run asynchronously without blocking client responses.

### 4. Privacy Scrubbing & Admin Dashboard Access

- **Scrubbing:** Secret query parameters (`token`, `key`, `secret`, `code`, `auth`, `password`), `Bearer`/`Basic` tokens, `x-goog-api-key`, `AIza...`, `sk-...`, GitHub PATs, and email addresses are redacted before recording or returning telemetry. Raw client IP addresses, cookies, and `Authorization` headers are omitted.
- **Dashboard Access:** Sign in as a `super_admin` user and open the **Telemetry & Request Logs** panel (`adapters/browser/web/admin-observability.js`), which fetches `./api/admin/metrics?window=1h|24h|7d` and `./api/admin/logs?status=all|errors|4xx|5xx&routeGroup=...`. Unauthenticated requests return `401` and non-`super_admin` requests return `403`.

---

## 1.0.0 Production Options: Postgres, BYOK Supabase, Static Write Bridge, and Seaside Tickets

- **Native PostgreSQL world storage (ADR 0037):** Pass a `postgres://` or `postgresql://` DSN to `--db`:
  ```text
  lsl serve --world my-app.lsl --db "postgres://user:pass@db.example.com:5432/lsl?sslmode=require"
  ```
- **BYOK Supabase migration + RLS export (ADR 0037):**
  ```text
  lsl export:supabase my-app.lsl --out supabase-schema.sql
  ```
- **Static `--target web` write bridge (ADR 0037):** Pass `--api-base https://api.example.com` (or declare `Api endpoint is "https://api.example.com".` inside your `.lsl` file) to emit `write-bridge.json` for zero-JS comment/talk/vote/checkout `<form method="post">` actions.
- **Seaside halted-session tickets & delimited continuations (ADR 0038):**
  ```text
  lsl serve --world my-app.lsl --debug-tickets
  ```
  Pass `--allow-host-repl` only on trusted single-tenant self-hosted instances behind `LSL_ADMIN_TOKEN` to enable Tier 2 host Racket REPL evaluation inside live continuations. Multi-tenant Edge deployments enforce fail-closed auth+authz and expose Tier 1 sandboxed declarative `#lang lsl` IR evaluation only.


