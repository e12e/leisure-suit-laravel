# Leisure Suit Laravel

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

- **Primary Edge App (WebAuthn Passkeys + Multi-Tenant Sites + MCP):** <https://leisure-suit-laravel-edge.incus.workers.dev/>
- **GitHub Pages Static Sandbox (Browser IndexedDB):** <https://e12e.github.io/leisure-suit-laravel/>
- **Edge Deployment Target Source:** `adapters/edge/cloudflare/` (`.github/workflows/deploy-edge.yml`)

The static GitHub Pages bundle compiles `core/` and all three showcase `#lang lsl` worlds via RacketScript into ES6 JavaScript (`dist/`), persisting state per world in browser `IndexedDB` (`lsl-leftys-db`) with `#world=` / `?world=` deep-linking and optional Web Speech push-to-talk / read-aloud controls. On GitHub Pages, `adapters/browser/web/auth.js` displays a notice explaining that passkey accounts require the Cloudflare Workers Edge deployment.

When deployed via `adapters/edge/cloudflare/` (`wrangler.toml`, `schema.sql`, `src/worker.js`), the Cloudflare Worker serves the same `dist/` static assets alongside same-origin `@simplewebauthn/server` WebAuthn passkey registration/login (`/api/auth/*`), `HttpOnly; Secure; SameSite=Lax` D1 sessions, multi-tenant site persistence (`/api/sites/*`), and public published views (`/u/:handle/:slug`).

When running locally via `mise run serve` (`adapters/server/main.rkt`), the browser UI connects to the native Racket HTTP + SQLite FTS5 server (`GET /api/search`, `GET /api/sitemap`, `--world <file.lsl>`) and supports bridging voice input to Ollama (`/api/intent`, `/api/voice`).

## Showcase Worlds & Interface Modes

- **Five `#lang lsl` Showcase Worlds (`examples/`):**
  - [`examples/leftys-crud-bar.lsl`](examples/leftys-crud-bar.lsl) — 3-room CRUD bar adventure (`/alley`, `/bar`, `/vip`), `Drink`/`Guest` models, `Tab` relation, and `The Bar Map`.
  - [`examples/blog-wiki.lsl`](examples/blog-wiki.lsl) — Editorial site (`/site`, `/wiki`, `/drafts`), `Post`/`WikiPage` models, author badge guards, and `The Table-of-Contents`.
  - [`examples/tiny-linkedin.lsl`](examples/tiny-linkedin.lsl) — Networking directory (`/lobby`, `/rolodex`, `/cv`), `Contact`/`WebPage`/`Experience` models, `Connection`/`Endorsement` relations, and `The Yellow Pages`.
  - [`examples/oregon-trail.lsl`](examples/oregon-trail.lsl) — *The Oregon Trail (1848)*: 6-stop east-to-west historical route (`/independence` -> `/kansas-river` -> `/chimney-rock` -> `/fort-laramie` -> `/south-pass` -> `/willamette-valley`), `Supply`/`Traveler`/`JournalEntry` models, `WagonCargo` relation, and `The Trail Map`.
  - [`examples/where-in-the-world-is-larry.lsl`](examples/where-in-the-world-is-larry.lsl) — *Where in the World Is Larry?*: 5-city geography chase (`/hq` -> `/paris` -> `/tokyo` -> `/cairo` -> `/oslo`), `Clue`/`Sighting`/`CaseNote` models, `CaseDossier` relation, and `The World Atlas`.
- **Triple Interface Mode (`adapters/browser/web/modes.js`):** Launches by default in **Adventure** mode (`#mode-adventure-btn`, `aria-pressed="true"`), and switches live between **Adventure** (Canvas 2D SCI/VGA stage, SCUMM verb bar, Zork parser), **Browse Site** (multi-page reader, live search, Sitemap/TOC sidebar), and **Wizard / Build Site** (record CRUD forms, live `#lang lsl` studio/compiler, AI/MCP token manager, and Edge publishing slot).
- **Canvas 2D SCI/VGA, Procedural Clipart & 90s LA Street-Noir Stage (`adapters/browser/web/stage.js`, `visuals.js`):** Renders `1280x720` SCI/VGA room plates (`*-plate.webp`/`*-plate.png`) or deterministic procedural Canvas 2D rooms and clipart props for custom/unplated worlds (`visuals.js`), alongside a toggleable **90s LA Street-Noir (Terminator / Blade Runner)** mode (`*-noir-plate.webp`, `larry-noir-sheet.png`, sodium-vapor streetlight halo, wet-asphalt reflection streaks, grate steam wisps, 35mm film grain, and anamorphic haze/bloom), ambient atmosphere particles, depth-scaled walk cycles, synchronized `<button>` hotspots, and `prefers-reduced-motion: reduce` fallback (ADR 0006, ADR 0009, ADR 0010).
- **Portable Runtime `#lang lsl` Compiler & Validated Field Types (`core/lsl-compiler.rkt`, `core/rulebooks.rkt`):** Compiles user-authored `.lsl` specifications directly in the browser Wizard and runs them live on Cloudflare Workers + D1 (`site_specs`), supporting 8 validated field types (`text`, `number`, `boolean`, `email`, `url`, `slug`, `date`, `markdown`) plus `required` (`422`) and `owner` (`403`) mutation guards (ADR 0010).
- **Hand-Drawn Map & Quick Travel (`adapters/browser/web/map.js`):** Renders a world-themed SVG route graph (`Bar Map`, `Table of Contents`, `Yellow Pages`) backed by `build-sitemap-data` and `travel` rulebook execution (enforcing `401` auth guards).
- **Search & Multi-World CLI/Server:** Portable `core/search.rkt` compiles identically to Racket and ES6 JS; native persistence syncs SQLite FTS5 (`lsl_search_fts`); `adapters/cli/artisan.rkt` and `adapters/server/main.rkt` accept `--world <file.lsl>`.
- **80s/90s Chiptune Tracker & Vintage `.MOD` Player (`core/tracker.rkt`, `adapters/browser/web/tracker.js`):** Portable 4-channel ProTracker synthesizer and Web Audio scheduler with 6 original compositions (including `la-midnight-rain`), selectable `MT-32 / 90s LA` (dual-detuned filter sweep + stereo feedback delay) and `Amiga 8-bit` engines, BGM speech ducking, bundled `assets/leftys-theme.mod` export, and drag-and-drop playback of vintage `M.K.` / `4CHN` / `6CHN` / `8CHN` / 15-sample `.mod` files (ADR 0008).
- **MCP Access (`POST /api/mcp`, `POST /u/:handle/:slug/mcp`, `mise run mcp-stdio`):** Exposes JSON-RPC 2.0 MCP tools and resources for both the main showcase worlds and any published custom site (`adapters/edge/cloudflare/src/mcp.js`, `adapters/server/http.rkt`, `scripts/mcp_stdio_server.mjs`), authenticated via revocable SHA-256 tokens (`/api/mcp/tokens`) (ADR 0011).
- **Blind & Low-Vision Accessible Audio I/O (`adapters/browser/web/voice.js`, `speech.js`, `earcons.js`):** Persistent top accessible audio bar with keyboard shortcuts (`Alt+R` read aloud, `Alt+D` describe scene, `Alt+V` voice push-to-talk, `Alt+C` command focus, `Escape` stop speech), speech rate selector, `MediaRecorder` + Whisper fallback, Web Audio action earcons, BGM ducking, dual ARIA live regions (`#sr-announcer` / `#sr-alert`), screen-reader room objects list (`#room-objects-list`), and accessible audio controls on published `/u/:handle/:slug` pages (ADR 0011).

## Repository Documents

- [`docs/provenance/TRANSCRIPT.md`](docs/provenance/TRANSCRIPT.md) — Sanitized public build & prompt transcript with PR/commit provenance links
- [`docs/tutorial/README.md`](docs/tutorial/README.md) — 7-chapter tutorial (`01-installation.md` through `07-testing.md`) mirroring `laravel/rust-framework/docs/` with a concept crosswalk and Tiny LinkedIn build-along
- [`PLAN.md`](PLAN.md) — Implementation plan covering v1 (Phases 0–4, PRs 1–16), v2 (Waves 7–12, PRs 17–28), tracker/transcript/film-noir upgrades, and v3 (Waves A–E)
- [`AGENTS.md`](AGENTS.md) — Session handover instructions and local toolchain inventory
- [`docs/SECURITY_AUDIT.md`](docs/SECURITY_AUDIT.md) — Repository history, artifact, and CI workflow hardening audit
- [`docs/adr/README.md`](docs/adr/README.md) — Architecture Decision Records (ADRs 0001–0011)
- [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE) — Licensing and copyright status disclosure

## Quickstart & Local Toolchain

- **Racket:** `/Applications/Racket v9.3/bin/racket` and `/Applications/Racket v9.3/bin/raco` (v9.3 CS)
- **Installed Racket packages:** `anaphoric` (from `https://github.com/SuzanneSoy/anaphoric.git`), `brag`, `ollama`, `racketscript-compiler`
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
mise run smoke-browser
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
