# Consolidated Beta-Polish, `lsl/design` & Quality Master Plan (2026-12-08)

- **Status:** Ready for `/teamwork` Execution (All `/grill-me` Decisions Locked)
- **Baseline:** `main` (`bb434a6`)
- **Governing ADRs:** [ADR 0016](../adr/0016-passkey-bound-byok-ai-and-permanent-deployment.md), [ADR 0017](../adr/0017-lsl-as-the-true-framework-zero-js-world-special-cases.md), [ADR 0020](../adr/0020-mode-unification-global-theme-and-three-tier-tts.md), [ADR 0021](../adr/0021-inform7-input-dsl-policies-semantic-highlighting-and-formatter.md), [ADR 0022](../adr/0022-generic-teleportation-ir-world-hub-and-guest-isolation.md)
- **Design Standards & References:** Magpie Architect Canon, `LLM_UI_SMELLS.md`, Thinking Machines Connection Machine Brochure ([Computer History Museum doc-437295724ba41](https://www.computerhistory.org/brochures/doc-437295724ba41/))

---

## 1. Locked `/grill-me` Design Decisions

| Topic | Locked Choice |
| --- | --- |
| **1. Voice Pack Storage & Generation (Phase 1)** | Keep generated audio binaries **out of git** (git-ignored local staging + R2 `SITE_ASSETS` / deploy artifact hosting). Use **Gemini multi-speaker TTS** when a local `.env` `GEMINI_API_KEY` is present, with automatic **multi-voice `edge-tts`** fallback when absent; drive browser playback through the 4-tier hash-addressed cascade (`voice-manifest.json` -> `Cache API` / `IndexedDB` -> single-shot `/api/tts` or Edge BYOK `/api/ai/tts` -> offline `speechSynthesis`). |
| **2. `lsl/design`, Wikis & Anonymous Editing (Phase 2)** | Ship portable `core/design.rkt` + `Include "design/..."` with **3 wiki presets** (`wikipedia`, `dokuwiki`, `c2wiki`), **2 vintage modes** (`vintage-web-1996`, `vintage-crt`), **4 anti-slop business presets** (*Swiss Editorial*, *Classic Business*, *Warm Craft*, *Minimal Portfolio*), **Magpie charcoal/cobalt cleanup**, live Desktop/Mobile sandboxed `<iframe>` preview, curated WebP raster starter photos + Visual Asset Picker, WCAG AA contrast check, **opt-in anonymous wiki edits** (`Allow anyone to create and update WikiPage.` + Edge rate limits & immutable `site_revisions` rollback), and updated `docs/tutorial/00-quickstart-wiki.md` + design chapter. |
| **3. In-Game FileMaker / Access Screen (Phase 3)** | Generic `#lang lsl` `open screen` IR effect + keyboard-accessible in-game monitor overlay with **4 schema-driven tabs** (FileMaker Form, Access Datasheet, Modern Web, Vintage CRT/1996 Web), wired to computer props in Lefty's Bar, Blog & Wiki, and Northwind Studio and available generically to any custom world. |
| **4. Lefty's Bar Art, Retro Ads & Trade (Phase 4)** | **Regenerate full Alley, Bar, and VIP raster room plates** (SCI/VGA `.png`/`.webp` + Noir `.webp` + updated `alley.svg`/`bar.svg`/`vip.svg` fallbacks) painted to match exact hotspot coordinates (`PowerBuilder Hawker` + sign, `OS/2 Warp Ad`, `Thinking Machines` & `Lotus Notes` ads, `Lotus Seller`, `OS/2 Neon Billboard`, `Bar Terminal`, and 9 portal drinks). Bundle the 3 uploaded Thinking Machines tribute images as WebP with burned-in `AI-GENERATED TRIBUTE ART — NOT AN ORIGINAL PRINT • THINKING MACHINES BROCHURE AT COMPUTERHISTORY.ORG` footer strips + CHM link + `NOTICE` attribution + examine modal. Wire `$25` `cash` into buying `Hot Soup` (`$5` from Lefty -> trade for `PowerBuilder License`) and `Lotus License` (`$8` from `Lotus Seller`), while keeping portal drinks unobstructed. |
| **5. Conversational AI Companion (Phase 5)** | Ship toggleable Chat Companion drawer supporting **Edge BYOK** (Google AI Studio Gemini + OpenRouter via `POST /api/ai/chat-turn`), **Browser Gemini Nano** (`window.LanguageModel` when supported), and **Local Ollama bridge**, plus honest **Google Antigravity** MCP + local `google-antigravity` Python SDK bridge docs (zero fake Edge API key box). Strictly translator-only + advisory intent disambiguation while all authoritative game/page rules stay deterministic in `#lang lsl`. |
| **6. Parallel `/teamwork` Execution & Delivery** | Split into **2 sequential parallel waves**: **Wave A** (4 parallel tracks: Voice, `lsl/design` + Wikis/Client Sites, FileMaker/Access UI, Lefty's Bar Art/Ads/Trade) -> Wave A integration & gate -> **Wave B** (3 parallel tracks: AI Companion Layer, Self-Service Delete + E2E/CI Hygiene, Postgres Telemetry + Metrics Dashboard & Log Viewer) -> Final verification gate, direct push to `main`, and verified `CI`, `Deploy GitHub Pages Demo`, and `Deploy Cloudflare Edge Worker` runs. |
| **7. Observability, Postgres Access Logs & Admin Dashboard (Phase 7 / Track B3)** | Non-blocking Postgres access & error logging (`lsl_access_logs` + `lsl_metrics_hourly` with salted `actor_hash` / zero raw IP PII, BRIN + partial error index, RLS, 14d/90d pruning) supporting Edge (`ctx.waitUntil` via `POSTGRES_HTTP_URL` / `POSTGRES_API_KEY` or `HYPERDRIVE`, avoiding D1 daily write exhaustion) and Self-Hosted native Racket (`LSL_POSTGRES_URL` via `db` `postgresql-connect` + SQLite fallback), gated behind `super_admin` / `LSL_ADMIN_TOKEN` `/api/admin/metrics` & `/api/admin/logs` with inline accessible SVG graphs and error/request log viewer. |

---

## 2. Two-Wave Parallel Execution Plan & Disjoint File Ownership

### Wave A — 4 Parallel Tracks (Independent Feature Work)

1. **Track A1 — Multi-Character Neural Voice Packs & 4-Tier Playback:**
   - **Owns:** `adapters/browser/web/speech.js`, `adapters/browser/web/pub-audio.js`, `scripts/generate_voice_pack.py` (new), `tests/unit/voice-pack.test.mjs` (new), `.gitignore` entry for `adapters/browser/web/assets/voice/`.
   - **Scope:** Hash-addressed playback cascade (`sha256(speaker + "|" + text)`), `Cache API`/`IndexedDB` storage, per-speaker voice mapping (`edge-tts` default + optional Gemini multi-speaker TTS when local `.env` `GEMINI_API_KEY` is present), Build-mode author voice-pack generation/upload trigger (`#wizard-voice-pack-btn`).

2. **Track A2 — `lsl/design` Package, Anti-Slop Shell, Wikis, Tutorial & Client Website Studio:**
   - **Owns:** `core/design.rkt` (new), `adapters/browser/web/styles/tokens.css`, `adapters/browser/web/styles/layout.css`, `adapters/browser/web/styles/modes.css`, `adapters/edge/cloudflare/src/edge/render-standard-web.js`, `adapters/edge/cloudflare/src/edge/render-wiki-design.js` (new), `adapters/browser/web/static-bundle.js`, `adapters/browser/web/assets/starters/*.webp` (new curated raster photos via `image-generator`), `examples/client-homepage.lsl`, `docs/tutorial/00-quickstart-wiki.md`, `tests/unit/design-and-wikis.test.mjs` (new).
   - **Scope:** Magpie neutral charcoal (`#111214`/`#18191c`) + cobalt (`#1d4ed8`/`#60a5fa`) cleanup removing `#0b0c15`/`#151828`, 4px cyan card stripes, and body gradient blobs; `wikipedia`/`dokuwiki`/`c2wiki` + `vintage-web-1996`/`vintage-crt` + 4 business presets; live Desktop/Mobile `<iframe sandbox="" srcdoc="...">` preview; Visual Hero/Logo Asset Picker with raster starter photos + WCAG AA `4.5:1` check; opt-in anonymous wiki write rules + rate limits + `site_revisions` rollback.

3. **Track A3 — FileMaker & Microsoft Access In-Game Computer Interface:**
   - **Owns:** `adapters/browser/web/computer-ui.js` (new), `adapters/browser/web/styles/computer.css` (new), `tests/unit/computer-ui.test.mjs` (new).
   - **Scope:** Schema-driven 4-tab monitor modal (FileMaker Form with `Record 1 of N` + Browse/Find/Layout switcher, Access Datasheet sortable grid + `+ New Record`, Modern Web preview, Vintage CRT/1996 Web retrieval viewer) wired cleanly to generic `open screen` scene payloads and enforcing `Before`/`Check`/`401` rulebooks.

4. **Track A4 — Lefty's Bar Regenerated Plates, Retro Ads & Cash/Soup Trade:**
   - **Owns:** `examples/leftys-crud-bar.lsl`, regenerated `adapters/browser/web/assets/{alley,bar,vip}-plate.{png,webp}`, `{alley,bar,vip}-noir-plate.webp`, `alley.svg`, `bar.svg`, `vip.svg`, `bar-fg.png`, `vip-fg.png`, `adapters/browser/web/assets/posters/*` (Thinking Machines WebPs with burned-in AI-generated footer + Lotus Notes WebP), `NOTICE`, `tests/test-leftys-easter-eggs.rkt`.
   - **Scope:** Regenerate Alley, Bar, and VIP plates matching exact hotspot coordinates; wire `PowerBuilder Hawker`, `PowerBuilder Sign`, `OS2 Warp Ad`, `Thinking Machines Ad`, `Lotus Notes Ad`, `Lotus Seller`, `OS2 Neon Billboard`, `Bar Terminal`, and 9 portal drinks; add `Hot Soup` (`$5` from Lefty -> trade for `PowerBuilder License`) + `$8` `Lotus License` using `$25` `cash`.

### Wave A Coordinator Integration & Checkpoint
- Integrate shared files cleanly: `core/{world,actions,rulebooks,lsl-compiler}.rkt`, `adapters/browser/entry.rkt`, `adapters/browser/web/{app,index.html,sw.js}`, `adapters/browser/web/modes/{browse,wizard}.js`, `adapters/browser/web/auth/publish.js`, `adapters/edge/cloudflare/src/{worker.js,edge/sites.js,edge/render.js}`, `mise.toml`, `scripts/{build_browser.py,check_assets.py,smoke_browser_bundle.mjs,smoke_v2_worlds.mjs}`, plus wired computer props in `examples/blog-wiki.lsl` & `examples/client-homepage.lsl`.
- Run Wave A gate (`build_browser.py --force`, `mise run test`, `mise run test-unit`, `mise run test-edge`, `check_assets.py`, `smoke_browser_bundle.mjs`, `smoke_v2_worlds.mjs`, `test-mobile-shell.mjs`) before starting Wave B.

### Wave B — 3 Parallel Tracks (AI Companion, Self-Service Cleanup, Postgres Observability & Beta Gate)

1. **Track B1 — Conversational AI Chat Companion Layer:**
   - **Owns:** `adapters/browser/web/chat-companion.js` (new), `adapters/edge/cloudflare/src/edge/chat-turn.js` (new), `docs/ANTIGRAVITY_BRIDGE.md` (new), `tests/unit/chat-companion.test.mjs` (new).
   - **Scope:** Toggleable companion drawer supporting Edge BYOK (**Google AI Studio Gemini** + **OpenRouter**), **Browser Gemini Nano** (`window.LanguageModel`), and **Local Ollama bridge**, plus Antigravity MCP + local Python SDK bridge docs. Strictly translator-only + advisory intent disambiguation against `valid-vocabulary` with zero state mutation bypass.

2. **Track B2 — Self-Service Site/Asset Deletion, Expanded E2E & CI Hygiene:**
   - **Owns:** Self-service `DELETE /api/sites/:slug` and `DELETE /api/sites/:slug/assets/:id` (`edge/sites.js`, `edge/assets.js`, `worker.js`, `auth/publish.js` integration), new Tier 1 E2E test suite covering Wave A & Wave B features (`tests/e2e/suites/beta-polish-features.e2e.mjs`), parallel `node-independent-tests` split in `.github/workflows/ci.yml`, stale status update in `docs/plans/byok-ai-and-permanent-deploy-blueprint.md`.

3. **Track B3 — Postgres Access Logs, Metrics Dashboard & Log Viewer:**
   - **Owns:** `docs/adr/0023-postgres-telemetry-metrics-and-log-viewer.md` (new), `docs/sql/postgres-telemetry-schema.sql` (new), `adapters/edge/cloudflare/src/edge/telemetry.js` (new), `adapters/server/telemetry.rkt` (new), `adapters/browser/web/admin-observability.js` (new), `tests/unit/telemetry-dashboard.test.mjs` (new), `tests/test-telemetry.rkt` (new), and Postgres setup instructions in `docs/SELF_HOSTING.md` (coordinator wires `GET /api/admin/metrics`, `GET /api/admin/logs`, and request logging hooks into `worker.js`, `admin.js`, and `adapters/server/http.rkt`).
   - **Scope:** Postgres `lsl_access_logs` + `lsl_metrics_hourly` (salted `actor_hash`, zero raw IP PII, BRIN + partial error index `(occurred_at DESC) WHERE status_code >= 400`, RLS, 14d/90d retention pruning); non-blocking Edge `ctx.waitUntil(...)` ingestion via Postgres HTTP (`POSTGRES_HTTP_URL` + `POSTGRES_API_KEY`) or `HYPERDRIVE` avoiding D1 write exhaustion; native Racket `postgresql-connect` (`LSL_POSTGRES_URL`) with fail-open SQLite fallback; admin-gated inline SVG graphs and filterable scrubbed request/error log viewer inside the Global Super-Admin UI.

### Final Verification & Release Gate (`main`)
1. `/opt/homebrew/bin/mise x -- python3 scripts/build_browser.py --force`
2. `/opt/homebrew/bin/mise run test`, `mise run test-unit`, `mise run test-edge`
3. `/opt/homebrew/bin/mise x -- python3 scripts/check_assets.py`, `node scripts/smoke_browser_bundle.mjs`, `node scripts/smoke_v2_worlds.mjs`, `node tests/test-mobile-shell.mjs`
4. `/opt/homebrew/bin/mise run test-e2e` (`540+` E2E tests)
5. `/opt/homebrew/bin/mise run export-transcript` & staged `/opt/homebrew/bin/mise run check-hygiene` (exit `0`)
6. Commit and push directly to `main`; confirm `CI`, `Deploy GitHub Pages Demo`, and `Deploy Cloudflare Edge Worker` all finish with `conclusion: "success"`, and verify live `https://lsl.updraft.work/` endpoints.

---

## 3. Manual Steps & API Keys Summary
- **API keys required to run `/teamwork`:** Zero. Local `edge-tts`, built-in `image-generator`, and existing Cloudflare Edge secrets/bindings are ready.
- **Optional local `.env` `GEMINI_API_KEY`:** Used automatically by Track A1 if present to synthesize Gemini multi-speaker voices instead of `edge-tts`.
- **Manual Cloudflare Dashboard setup (parallel / after push):** Configure Free-tier WAF rate-limiting rules on `lsl.updraft.work` (`/api/auth/*`, `/api/*`, `/mcp`) and `$1` / `$10` monthly R2 billing alerts per [PRE_LAUNCH_SECURITY_REVIEW.md](../security/PRE_LAUNCH_SECURITY_REVIEW.md#L54-L60).
- **Optional Postgres telemetry setup (Track B3):** Apply `docs/sql/postgres-telemetry-schema.sql` to your Postgres instance (Supabase / Neon / self-hosted) and set `POSTGRES_HTTP_URL` + `POSTGRES_API_KEY` via `./adapters/edge/cloudflare/node_modules/.bin/wrangler secret put` for Edge, or `LSL_POSTGRES_URL` for native Racket servers (both fail open cleanly when unset).
