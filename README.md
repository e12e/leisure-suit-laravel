# Leisure Suit Laravel

![Leisure Suit Laravel — Retro 1990s Magazine Ad Header](docs/assets/readme-header.webp)

An Inform-7-inspired literal-fiction `#lang lsl` system built on Racket that compiles a single rule-based world/application specification into a native Racket HTTP + SQLite/FTS5 web application, a multi-world browser ES6 bundle (`Adventure`, `Browse Site`, and `Wizard / Build Site` modes with Canvas 2D SCI/VGA graphics and SVG quick-travel maps), a Cloudflare Workers + D1 passkey-authenticated edge deployment, and optional local voice I/O.

## Origin & Inspiration

Leisure Suit Laravel traces directly to the "Laravel Multiverse" wave of ports and parodies:

1. Official multi-language Laravel repositories:
   - Laravel for Rust: <https://github.com/laravel/rust-framework>
   - Laravel for Go: <https://github.com/laravel/go>
2. Community parody response:
   - Laravel for COBOL: <https://github.com/pihedy/laravel-cobol>
3. Hacker News discussion of `laravel-cobol` (<https://news.ycombinator.com/item?id=50753828>), where a comment remarked that *"Laravel on Inform 7 would be something bizarre."*

That remark suggested mapping Laravel's web primitives (schemas, relations, routes, middleware, controllers) onto Inform 7's natural-language world model (kinds, relations, rooms, rulebooks) and Sierra/LucasArts adventure conventions (*Leisure Suit Larry* / Lefty's Bar, SCUMM verb grid, Zork parser).

## Live Demo & Deployment Targets

- **Primary Edge App (WebAuthn Passkeys + Multi-Tenant Sites + MCP):** <https://lsl.updraft.work/>
- **GitHub Pages Static Sandbox (Browser IndexedDB):** <https://e12e.github.io/leisure-suit-laravel/>
- **Self-Hosting Guide (Static / VPS / Docker / Own Cloudflare):** [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md)
- **Edge Deployment Target Source:** `adapters/edge/cloudflare/` (`.github/workflows/deploy-edge.yml`)

The static GitHub Pages bundle compiles `core/` and all showcase `#lang lsl` worlds via RacketScript into ES6 JavaScript (`dist/`). Without a backend, mutations stay only inside each visitor's browser `IndexedDB` (`lsl-leftys-db`); see [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md) for exporting read-only static HTML snapshots or running permanent shared SQLite/D1 storage outside our infrastructure. On GitHub Pages, `adapters/browser/web/auth.js` displays a notice explaining that passkey accounts require the Cloudflare Workers Edge deployment.

## Support Hosting & Infrastructure

*Leisure Suit Laravel* is free to self-host on your own hardware or Cloudflare account. If you build and publish a project using our hosted Edge app (`https://lsl.updraft.work/`), you can set your own **Project Support / Sponsor URL** in **Build -> Publish Site** so your published pages and static exports link to your own sponsor page (100% goes to your project; we take nothing).

If you want to help cover upstream hosting, domain, CI/CD, and AI tooling costs for this repository and its public demo infrastructure:

- **GitHub Sponsors:** <https://github.com/sponsors/e12e> (also configured in [`.github/FUNDING.yml`](.github/FUNDING.yml))

When deployed via `adapters/edge/cloudflare/` (`wrangler.toml`, `schema.sql`, `src/worker.js`, `src/edge/*`, `src/mcp/*`), the Cloudflare Worker serves the same `dist/` static assets alongside same-origin `@simplewebauthn/server` WebAuthn passkey registration/login (`/api/auth/*`), `HttpOnly; Secure; SameSite=Lax` D1 sessions, multi-tenant site persistence with normalized `site_records`/`site_relations`/`site_revisions` and optimistic `version` `409` checks (`/api/sites/*`, `/api/sites/public/:handle/:slug`), and interactive published pages (`/u/:handle/:slug`, `/u/:handle/:slug/p/:record-slug`).

When running locally via `mise run serve` (`adapters/server/main.rkt`), the browser UI connects to the native Racket HTTP + SQLite FTS5 server (`GET /api/search`, `GET /api/sitemap`, `--world <file.lsl>`) and supports bridging voice input to Ollama (`/api/intent`, `/api/voice`).

## Showcase Worlds & Interface Modes

- **Six `#lang lsl` Showcase Worlds (`examples/`):**
  - [`examples/leftys-crud-bar.lsl`](examples/leftys-crud-bar.lsl) — 3-room CRUD bar adventure (`/alley`, `/bar`, `/vip`), `Drink`/`Guest` models, `Tab` relation, and `The Bar Map`.
  - [`examples/blog-wiki.lsl`](examples/blog-wiki.lsl) — Editorial site (`/site`, `/wiki`, `/drafts`), `Post`/`WikiPage` models, author badge guards, and `The Table-of-Contents`.
  - [`examples/tiny-linkedin.lsl`](examples/tiny-linkedin.lsl) — Networking directory (`/lobby`, `/rolodex`, `/cv`), `Contact`/`WebPage`/`Experience` models, `Connection`/`Endorsement` relations, and `The Yellow Pages`.
  - [`examples/oregon-trail.lsl`](examples/oregon-trail.lsl) — *The Oregon Trail (1848)*: 6-stop east-to-west historical route (`/independence` -> `/kansas-river` -> `/chimney-rock` -> `/fort-laramie` -> `/south-pass` -> `/willamette-valley`), `Supply`/`Traveler`/`JournalEntry` models, `WagonCargo` relation, and `The Trail Map`.
  - [`examples/where-in-the-world-is-larry.lsl`](examples/where-in-the-world-is-larry.lsl) — *Where in the World Is Larry?*: 5-city geography chase (`/hq` -> `/paris` -> `/tokyo` -> `/cairo` -> `/oslo`), `Clue`/`Sighting`/`CaseNote` models, `CaseDossier` relation, and `The World Atlas`.
  - [`examples/rss-reader.lsl`](examples/rss-reader.lsl) — *LSL Wire Reader*: Browse-first RSS reader across `/inbox`, `/feeds`, and `/saved`, `Feed`/`Article` models, `FeedItem` relation, `The Feed Index`, and `The Reader Pass` (`docs/tutorial/08-rss-reader.md`).
- **Unified `#lang lsl` Compiler, Prose Formatter & Content Wiki Semantics (`lang/reader.rkt`, `core/lsl-compiler.rkt`, `core/validation.rkt`, `core/effects.rkt`, `core/format.rkt`):** Both ahead-of-time `#lang lsl` modules and the browser Live Spec Studio compile through the single recursive-descent `core/lsl-compiler.rkt` (without `brag`), supporting `kind of content`, `unique` properties (`409` on conflict), entity-field conditions, `set <prop>` / `relate` / `record revision`, clean prose formatting (no raw `[...]`/`{...}` command sigils), and injection guards across SQL/SQLite, FTS5, LSL source bounds, Markdown/HTML/SVG, and JSON (ADR 0010, ADR 0012).
- **Triple Interface Mode (`adapters/browser/web/modes.js`, `modes/*`):** Honors each world's declared `Default mode` (launching `leftys-bar`, `oregon-trail`, and `where-is-larry` in **Adventure**, and launching `blog-wiki`, `tiny-linkedin`, and `rss-reader` in **Browse Site**), honors `?site=@handle/slug&mode=browse|adventure`, and switches live between **Adventure** (Canvas 2D SCI/VGA stage, world-driven SCUMM verb bar via `verbs.js`, Archive Shelf hotspot clustering, accessible `<dialog id="reader-dialog">` via `reader-modal.js`, Zork parser), **Browse Site** (multi-page reader, safe Markdown + `[[wikilinks]]` + redlinks + backlinks + revision history + fixture separation), and **Wizard / Build Site** (record CRUD forms, live `#lang lsl` studio/compiler, AI/MCP token manager, and Edge publishing slot).
- **Canvas 2D SCI/VGA, Procedural Clipart & 90s LA Street-Noir Stage (`adapters/browser/web/stage.js`, `stage/*`, `visuals.js`, `styles/*`):** Renders `1280x720` SCI/VGA room plates (`*-plate.webp`/`*-plate.png`) or deterministic procedural Canvas 2D rooms and clipart props for custom/unplated worlds (`visuals.js`), alongside a toggleable **90s LA Street-Noir (Terminator / Blade Runner)** mode (`*-noir-plate.webp`, `larry-noir-sheet.png`, sodium-vapor streetlight halo, wet-asphalt reflection streaks, grate steam wisps, 35mm film grain, and anamorphic haze/bloom), ambient atmosphere particles, depth-scaled walk cycles, synchronized `<button>` hotspots, and `prefers-reduced-motion: reduce` fallback (ADR 0006, ADR 0009, ADR 0010, ADR 0014).
- **Hand-Drawn Map & Quick Travel (`adapters/browser/web/map.js`):** Renders a world-themed SVG route graph (`Bar Map`, `Table of Contents`, `Yellow Pages`) backed by `build-sitemap-data` and `travel` rulebook execution (enforcing `401` auth guards).
- **Search & Multi-World CLI/Server:** Portable `core/search.rkt` compiles identically to Racket and ES6 JS; native persistence syncs SQLite FTS5 (`lsl_search_fts`); `adapters/cli/artisan.rkt` and `adapters/server/main.rkt` accept `--world <file.lsl>`.
- **80s/90s Chiptune Tracker & Vintage `.MOD` Player (`core/tracker.rkt`, `adapters/browser/web/tracker.js`, `mod-browser.js`):** Portable 4-channel ProTracker synthesizer and Web Audio scheduler with 6 original compositions (including `la-midnight-rain`), selectable `MT-32 / 90s LA` (dual-detuned filter sweep + stereo feedback delay) and `Amiga 8-bit` engines, BGM speech ducking, bundled `assets/leftys-theme.mod` export, in-app browsing of CORS-enabled Modland ProTracker folders (`Browse .MODs`), browser-native `.mod.gz` gzip decompression (`mod-parser.js`) + link to `amp.dascene.net`, and drag-and-drop playback of vintage `M.K.` / `4CHN` / `6CHN` / `8CHN` / 15-sample `.mod` files (ADR 0008).
- **MCP Access (`POST /api/mcp`, `POST /u/:handle/:slug/mcp`, `mise run mcp-stdio`):** Exposes JSON-RPC 2.0 MCP tools and resources for both the main showcase worlds and any published custom site (`adapters/edge/cloudflare/src/mcp.js`, `adapters/server/http.rkt`, `scripts/mcp_stdio_server.mjs`), authenticated via revocable SHA-256 tokens (`/api/mcp/tokens`) (ADR 0011).
- **Blind & Low-Vision Accessible Audio I/O (`adapters/browser/web/voice.js`, `speech.js`, `earcons.js`):** Persistent top accessible audio bar with keyboard shortcuts (`Alt+R` read aloud, `Alt+D` describe scene, `Alt+V` voice push-to-talk, `Alt+C` command focus, `Escape` stop speech), speech rate selector, `MediaRecorder` + Whisper fallback, Web Audio action earcons, BGM ducking, dual ARIA live regions (`#sr-announcer` / `#sr-alert`), screen-reader room objects list (`#room-objects-list`), and accessible audio controls on published `/u/:handle/:slug` pages (ADR 0011).
- **Mobile UX, PWA Installability & Offline Conflict Sync (`adapters/browser/web/manifest.webmanifest`, `sw.js`, `pwa.js`, `sync.js`, `storage.js`):** Responsive phone layout with collapsible mobile controls, `16px` coarse-pointer input ergonomics, dual-scope PWA installability (main app + per-site `/u/:handle/:slug/manifest.webmanifest`), Service Worker offline resource caching, IndexedDB edit outbox (`DB_VERSION = 2`), and 3-way merge with interactive `409 VERSION_CONFLICT` resolution (ADR 0015).

## Repository Documents

- [`docs/provenance/TRANSCRIPT.md`](docs/provenance/TRANSCRIPT.md) — Sanitized public build & prompt transcript with PR/commit provenance links
- [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md) — Self-hosting guide (static HTML snapshots vs. local `IndexedDB` vs. Native Racket + SQLite/Docker vs. your own Cloudflare Workers + D1 + R2 + WAF)
- [`docs/tutorial/README.md`](docs/tutorial/README.md) — 10-chapter handbook (`00-quickstart-wiki.md` through `09-chirper.md`) mapping PHP Laravel (`laravel.com/docs` and the official *Chirper* Bootcamp) to `#lang lsl`, with a 10-minute wiki quickstart (`00-quickstart-wiki.md`), Tiny LinkedIn, RSS Reader (`08-rss-reader.md`), and Chirper (`09-chirper.md`) build guides
- [`PLAN.md`](PLAN.md) — Implementation plan covering v1 (Phases 0–4, PRs 1–16), v2 (Waves 7–12, PRs 17–28), tracker/transcript/film-noir upgrades, v3 (Waves A–E), and v4 (Waves 1–6)
- [`AGENTS.md`](AGENTS.md) — Session handover instructions and local toolchain inventory
- [`docs/SECURITY_AUDIT.md`](docs/SECURITY_AUDIT.md) — Repository history, artifact, and CI workflow hardening audit
- [`docs/adr/README.md`](docs/adr/README.md) — Architecture Decision Records (ADRs 0001–0017)
- [`LICENSE`](LICENSE), [`NOTICE`](NOTICE), and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) — Apache-2.0 licensing, copyright status disclosure, and third-party dependency attributions

## Quickstart & Local Toolchain

- **Racket:** `/Applications/Racket v9.3/bin/racket` and `/Applications/Racket v9.3/bin/raco` (v9.3 CS)
- **Installed Racket packages:** `anaphoric` (from `https://github.com/SuzanneSoy/anaphoric.git`), `ollama`, `racketscript-compiler`
- **Node.js & Python:** `Node 24` and `Python 3` managed via `mise`
- **Optional local voice/LLM tools:** `whisper-cli` (`/opt/homebrew/bin/whisper-cli`, `whisper.cpp` 1.9.6), `ffmpeg` (`/opt/homebrew/bin/ffmpeg`), and `ollama` (`/opt/homebrew/bin/ollama`)

Run checks, link the local `lsl` collection, run tests, inspect routes, or start the native/edge servers and static build:

```bash
mise run check-tools
mise run setup-pkg
mise run test
mise run artisan -- route:list
mise run artisan -- --world examples/tiny-linkedin.lsl route:list
mise run serve
mise run build-browser
mise run test-unit
mise run smoke-browser
mise run test-gherkin
node scripts/smoke_v2_worlds.mjs
node tests/test-stage-smoke.mjs
npm --prefix adapters/edge/cloudflare ci
mise run test-edge
mise run check-hygiene
python3 scripts/check_assets.py
python3 scripts/check_tutorial_snippets.py
mise run download-whisper-model
mise run voice-smoke -- --text "look" --no-llm
mise run mcp-stdio
```

Omit `--no-llm` in `voice-smoke` when `ollama serve` is running to enable natural-language intent translation.

## License & Copyright Notice

Licensed under the **Apache License, Version 2.0** ([LICENSE](LICENSE)).

**Copyright uncertainty notice:** This project is heavily AI-assisted ("vibecoded"). Copyrightability and ownership of AI-generated portions may be doubtful or limited depending on jurisdiction. See [NOTICE](NOTICE) for the full disclosure; Apache 2.0 terms apply to whatever copyrightable expression exists.
