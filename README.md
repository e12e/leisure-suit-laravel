<p><img src="docs/brand/assets/lsl-lockup-79.svg" alt="Leisure Suit Laravel"></p>

# Leisure Suit Laravel

![Leisure Suit Laravel — Retro 1990s Magazine Ad Header](docs/assets/readme-header.webp)

An Inform-7-inspired literal-fiction `#lang lsl` system built on Racket that compiles a single rule-based world/application specification into a native Racket HTTP + SQLite/FTS5 web application, a multi-world browser ES6 bundle (`Web`, `Game`, and `Build` modes with global `Auto (System) / Light / Dark` theming, Canvas 2D SCI/VGA graphics, and SVG quick-travel maps), a Cloudflare Workers + D1 passkey-authenticated edge deployment, and offline human-voiceover + on-device `mesm-tts` WASM audio I/O.

## Origin & Inspiration

Leisure Suit Laravel traces directly to the "Laravel Multiverse" wave of ports and parodies:

1. Official multi-language Laravel repositories:
   - Laravel for Rust: <https://github.com/laravel/rust-framework>
   - Laravel for Go: <https://github.com/laravel/go>
2. Community parody response:
   - Laravel for COBOL: <https://github.com/pihedy/laravel-cobol>
3. Hacker News discussion of `laravel-cobol` (<https://news.ycombinator.com/item?id=50753828>), where a comment remarked that *"Laravel on Inform 7 would be something bizarre."*

That remark suggested mapping Laravel's web primitives (schemas, relations, routes, middleware, controllers) onto Inform 7's natural-language world model (kinds, relations, rooms, rulebooks) and Sierra/LucasArts adventure conventions (*Leisure Suit Larry* / Lefty's Bar, SCUMM verb grid, Zork parser).

## Benchmark Showcase: NextStar For Workgroups 3.11 (`nsfw-lsl`)

A full 1,008,768-SKU e-commerce benchmark storefront built with `#lang lsl`, Phase-1 Zope TAL/METAL templates (`0 B` client JavaScript), SQLite WAL covering indexes, direct `racket/tcp` HTTP/1.1 wire caching, and a `67.5 MB` multi-stage `raco exe` Docker image lives in our comparison fork [`e12e/open-letter-web-devs`](https://github.com/e12e/open-letter-web-devs) (forked from [`delaneyj/open-letter-web-devs`](https://github.com/delaneyj/open-letter-web-devs), inspired by <https://open-letter-web-devs.stardustdb.com/>; currently kept private pending public release, with no upstream PR intended).

With storefront visual and payload parity enabled (product thumbnails, descriptions, related parts, inlined CSS, and `-`/`+` cart controls), `nsfw-lsl` sustains **72,319 req/s** at `c=64` (`1.00 ms` p95) and **73,189 req/s** at `c=512` (`0.00%` errors, `255 MB` peak RSS) on 1 ARM64 vCPU — compared with `66,075 req/s` (`data-faster-go`, Go 1.25), `19,182 req/s` (`datastar-js`, Bun), and `391 req/s` (Remix 3, Node 24) on the same Docker harness. See the walkthrough in [`docs/tutorial/11-nsfw-high-performance-catalog.md`](docs/tutorial/11-nsfw-high-performance-catalog.md), or explore the seeded browser showcase [`examples/nsfw-catalog.lsl`](examples/nsfw-catalog.lsl) live on Edge (<https://lsl.updraft.work/?world=nsfw-catalog>) or GitHub Pages (<https://e12e.github.io/leisure-suit-laravel/?world=nsfw-catalog>).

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

When deployed via `adapters/edge/cloudflare/` (`cloudflare.config.ts`, `vite.config.ts`, `schema.sql`, `src/worker.js`, `src/edge/*`, `src/mcp/*`), the Cloudflare Worker serves the same `dist/` static assets alongside same-origin `@simplewebauthn/server` WebAuthn passkey registration/login (`/api/auth/*`), salted zero-plaintext email verification and recovery (`/api/auth/email/*`, `/api/auth/recovery/email/*`), `HttpOnly; Secure; SameSite=Lax` D1 sessions, `super_admin` moderation (`/api/admin/*`), multi-tenant site persistence with normalized `site_records`/`site_relations`/`site_revisions` and optimistic `version` `409` checks (`/api/sites/*`, `/api/sites/public/:handle/:slug`), and interactive published pages (`/u/:handle/:slug`, `/u/:handle/:slug/p/:record-slug`).

When running locally via `mise run serve` (`adapters/server/main.rkt`), the browser UI connects to the native Racket HTTP + SQLite FTS5 server (`GET /api/search`, `GET /api/sitemap`, `--world <file.lsl>`, `--admin-token` / `LSL_ADMIN_TOKEN`, `--cors-origin` / `LSL_CORS_ORIGIN`, `--super-admin-emails`) and supports bridging voice input to Ollama (`/api/intent`, `/api/voice`). Synthetic TTS runs entirely on-device in the browser via bundled `mesm-tts` (`Heart v3`, Apache-2.0, ADR 0028).

## Showcase Worlds & Interface Modes

- **Twelve `#lang lsl` Showcase Worlds (`examples/`):**
  - [`examples/leftys-crud-bar.lsl`](examples/leftys-crud-bar.lsl) — Default starting world (`leftys-bar`) structured as a Narnia-style portal hub across `/alley`, `/bar`, `/office` (loft workbench), and `/vip`, with `Drink`/`Guest` models, `Tab` relation, `The Bar Map`, themed teleport drinks across all 11 showcase worlds (`Frontier Whiskey`, `Parisian Champagne`, `Bohemian Absinthe`, `Nordic Schnapps`, `Editorial Espresso`, `Rolodex Spritzer`, `Chirp Fizz`, `Syndication Stout`, `Workshop Matcha`, `Client Cold Brew`, `Workgroup Coffee`, `Handbook Earl Grey`), Web `lsl://world/...` teleport links, `Lotus Seller`, `PowerBuilder Hawker` and `PowerBuilder Sign` (Sybase PowerBuilder 6.5), `Elite Status Radio`, and OS/2 Warp / Windows for Workgroups 3.11 references.
  - [`examples/blog-wiki.lsl`](examples/blog-wiki.lsl) — Editorial site (`/site`, `/wiki`, `/drafts`) using `Include "auth".` and `Include "publishing".`, `Post`/`WikiPage` models with `publishable` and `versioned` traits, declarative `Allow ...` policies, guest `/drafts` isolation, `The Table-of-Contents`, Web teleport links, and `Lighter Fluid` return portal.
  - [`examples/tiny-linkedin.lsl`](examples/tiny-linkedin.lsl) — Networking directory (`/lobby`, `/rolodex`, `/cv`), `Contact`/`WebPage`/`Experience` models with required `Contact.name`, `Connection`/`Endorsement` relations, declarative `Allow ...` policies, `The Yellow Pages`, Web teleport links, and `Lighter Fluid` return portal.
  - [`examples/oregon-trail.lsl`](examples/oregon-trail.lsl) — *The Oregon Trail (1848)*: 6-stop east-to-west historical route (`/independence` -> `/kansas-river` -> `/chimney-rock` -> `/fort-laramie` -> `/south-pass` -> `/willamette-valley`), `Supply`/`Traveler`/`JournalEntry` models, `WagonCargo` relation, `cash`/`food`/`health`/`days`/`hazard-roll` simulation, `mach2-midnight` soundtrack, non-portable `Oregon Charter`, `The Trail Map`, Web teleport links, and `Lighter Fluid` return portal.
  - [`examples/where-in-the-world-is-larry.lsl`](examples/where-in-the-world-is-larry.lsl) — *Where in the World Is Larry?*: 8-stop global geography chase (`/hq` -> `/paris` -> `/tokyo` -> `/cairo` -> `/albuquerque` -> `/redmond` -> `/prague` -> `/oslo`) adding *Breaking Bad* / `Saul Goodman` (`Albuquerque Strip Mall`), Windows for Workgroups 3.11 / OS/2 Warp 3 (`Redmond Workgroups Lab`), and `Prague Old Town` leading into Oslo, `Clue`/`Sighting`/`CaseNote` models, `CaseDossier` relation, natural `examine`/`read`/`inspect` clue activation, `Arrest Memo` (`closed false`, distinct `memo-sprite.svg`), `The World Atlas`, Web teleport links, and `Lighter Fluid` return portal.
  - [`examples/chirper.lsl`](examples/chirper.lsl) — *Chirper*: Browse-first PHP Laravel Bootcamp microblog across `/chirps` and `/authors`, `Author`/`Chirp` models, `Authorship` relation, `The Login Pass`, `The Chirp Directory`, `403` owner policies (`docs/tutorial/09-chirper.md`), Web teleport links, and `Lighter Fluid` return portal.
  - [`examples/rss-reader.lsl`](examples/rss-reader.lsl) — *LSL Wire Reader*: Browse-first RSS reader across `/inbox`, `/feeds`, and `/saved`, `Feed`/`Article` models, `FeedItem` relation, `The Feed Index`, `The Reader Pass`, `401`/`403` owner/admin guards (`docs/tutorial/08-rss-reader.md`), Web teleport links, and `Lighter Fluid` return portal.
  - [`examples/client-homepage.lsl`](examples/client-homepage.lsl) — *Northwind Studio*: Browse-first corporate homepage (`swiss-business` design) across `/studio`, `/services`, and `/about`, `Page`/`Service`/`Proof`/`Faq`/`ContactInfo` models, `Site Pass`, and owner policies.
  - [`examples/webapp-tutorial.lsl`](examples/webapp-tutorial.lsl) — *LSL Web App Workshop*: Unified interactive tutorial world (`dokuwiki` design) across `/blog`, `/wiki`, `/feed`, and `/lessons` (`Sandbox Lab`), with `Post`/`WikiPage`/`Comment` models, 6 interactive `Lesson` records, `Workshop Keycard`, Grace walkthrough rules, and `/feed.xml` syndication links.
  - [`examples/nsfw-catalog.lsl`](examples/nsfw-catalog.lsl) — *NextStar For Workgroups 3.11*: Seeded browser showcase (`corporate-swiss` design) across `/catalog`, `/order`, `/analytics`, and `/architecture`, `Product`/`Requisition`/`WorkgroupNotice` models, sample industrial SKUs, 1-vCPU Docker telemetry ledger, `Workgroup Badge`, and `Lighter Fluid` return portal.
  - [`examples/corporate-wiki.lsl`](examples/corporate-wiki.lsl) — *Northwind Engineering Handbook*: Browse-only engineering wiki (`corporate-wiki` design, `wiki-handbook` template) across `/`, `/architecture`, and `/runbooks`, `WikiPage` model with `[[wikilinks]]` and `lsl://world/webapp-tutorial/wiki` cross-world link.
  - [`examples/corporate-site.lsl`](examples/corporate-site.lsl) — *Alder & Co. Systems*: Minimal 21-line web-only corporate site (`corporate-swiss` design, `corporate-page` template, `Include "corporate-site".`) with `Page` and `Service` records.
- **Unified `#lang lsl` Compiler, Parser, Policies, Semantic Highlighter & Formatter (`lang/reader.rkt`, `core/lsl-compiler.rkt`, `core/stdlib.rkt`, `core/parser.rkt`, `core/validation.rkt`, `core/effects.rkt`, `core/format.rkt`, `scripts/build-app.rkt`):** Both ahead-of-time `#lang lsl` modules and the browser Live Spec Studio compile through the single recursive-descent `core/lsl-compiler.rkt` (without `brag`), supporting Inform 7 abbreviations (`x`, `l`, `i`, `n`/`s`/`e`/`w`, `take`, `drop`, `open`), two-noun prepositions (`unlock X with Y`, `give X to Y`, `ask X about Y`, `use X on Y`), `Understand "..." as ...` rules, game-logic and teleportation helpers (`increase`/`decrease`/`clamp`/`roll`/`Every turn:`/`move`/`remove`/`if`, `teleport to world "<id>" [at "<route>"]`), declarative world and per-room splash screens (`Splash is ... [showing once|always|guest].`, `The splash [mode] of <Room> is ...`), Xanadu composition (`Include stage`, `Link exit`, `Transclude ... @vN`), `kind of content`, `Include "auth"`/`"crud"`/`"publishing"`/`"terminal"`, `Allow <roles> to <verbs> <targets>.` (`401`/`403`), traits (`publishable`/`versioned`/`archivable`), parameterized `To` phrases, `unique` properties (`409` on conflict), `set <prop>` / `relate` / `record revision`, clean prose formatting, standalone production builds via `mise run build-app`, injection guards across SQL/SQLite/FTS5/LSL/Markdown/HTML/SVG/JSON, two-pass lossless `tokenize-lsl-source` with Light/Dark `lsl-tok-*` styling, and deterministic idempotent `format-lsl-source` via Live Studio **Format** (`Cmd/Ctrl+Shift+F`) and `artisan format` (ADR 0010, ADR 0012, ADR 0021, ADR 0022, ADR 0031, ADR 0032).
- **Triple Interface Mode (`adapters/browser/web/modes.js`, `modes/*`):** Honors each world's declared `Default mode` (defaulting startup to `leftys-bar` in **Game**, launching `oregon-trail` and `where-is-larry` in **Game**, and launching `blog-wiki`, `tiny-linkedin`, `chirper`, and `rss-reader` in **Web**), honors `?site=@handle/slug&mode=browse|adventure` and `#mode=browse|adventure|wizard`, and switches live via `Open in Web`, `Open in Game`, and `Play in Game` between **Game** (Canvas 2D SCI/VGA stage, `Status shows` HUD, world-driven SCUMM verb bar via `verbs.js`, Archive Shelf hotspot clustering, accessible `<dialog id="reader-dialog">` via `reader-modal.js`, Zork parser), **Web** (multi-page reader, safe Markdown + `[[wikilinks]]` + `lsl://world/...` teleport links + redlinks + backlinks + revision history + guest draft/locked-room isolation + fixture separation), and **Build** (record CRUD forms, live `#lang lsl` studio/compiler/formatter, AI/MCP token manager, and Edge publishing slot).
- **Canvas 2D SCI/VGA, Global Theme & 90s LA Street-Noir Stage (`adapters/browser/web/theme-init.js`, `stage.js`, `stage/*`, `visuals.js`, `styles/*`):** Applies a global `Auto (System) / Light / Dark` theme (`#theme-select` in `#utility-dialog`) using `<meta name="color-scheme" content="light dark">`, CSP-safe `theme-init.js`, CSS `light-dark()`, and Light/Dark `.lsl-code-shell` editor styling (ADR 0020). Renders `1280x720` SCI/VGA room plates (`*-plate.webp`), registered SVG prop sprites (`memo-sprite.svg`), or deterministic procedural Canvas 2D rooms and clipart props for custom/unplated worlds (`visuals.js`), alongside a toggleable **90s LA Street-Noir (Terminator / Blade Runner)** mode (`*-noir-plate.webp`, `larry-noir-sheet.png`, sodium-vapor streetlight halo, wet-asphalt reflection streaks, grate steam wisps, 35mm film grain, and anamorphic haze/bloom), ambient atmosphere particles, depth-scaled walk cycles, synchronized `<button>` hotspots, and `prefers-reduced-motion: reduce` fallback (ADR 0006, ADR 0009, ADR 0010, ADR 0014).
- **Hand-Drawn Map & Quick Travel (`adapters/browser/web/map.js`):** Renders a world-themed SVG route graph (`Bar Map`, `Table of Contents`, `Yellow Pages`) backed by `build-sitemap-data` and `travel` rulebook execution (enforcing `401` auth guards).
- **Search & Multi-World CLI/Server:** Portable `core/search.rkt` compiles identically to Racket and ES6 JS; native persistence syncs SQLite FTS5 (`lsl_search_fts`); `adapters/cli/artisan.rkt` and `adapters/server/main.rkt` accept `--world <file.lsl>`.
- **80s/90s Chiptune Tracker & Vintage `.MOD` Player (`core/tracker.rkt`, `adapters/browser/web/tracker.js`, `mod-browser.js`):** Portable 4-channel ProTracker synthesizer and Web Audio scheduler with 3 original `.mod` compositions (`concorde-first-class`, `pina-colada-cove`, and `mach2-midnight` under `assets/music/*.mod`), selectable `Warm Lounge` (dual-detuned filter sweep + stereo feedback delay) and `Amiga 8-bit` engines, BGM speech ducking, in-app browsing of CORS-enabled Modland ProTracker folders (`Browse .MODs`), browser-native `.mod.gz` gzip decompression (`mod-parser.js`) + link to `amp.dascene.net`, and drag-and-drop playback of vintage `M.K.` / `4CHN` / `6CHN` / `8CHN` / 15-sample `.mod` files (ADR 0008).
- **MCP Access (`POST /api/mcp`, `POST /u/:handle/:slug/mcp`, `mise run mcp-stdio`):** Exposes JSON-RPC 2.0 MCP tools and resources for both the main showcase worlds and any published custom site (`adapters/edge/cloudflare/src/mcp.js`, `adapters/server/http.rkt`, `scripts/mcp_stdio_server.mjs`), authenticated via revocable SHA-256 tokens (`/api/mcp/tokens`) (ADR 0011).
- **Blind & Low-Vision Accessible 2-Tier Audio I/O (`adapters/browser/web/speech.js`, `pub-audio.js`, `tts-engine.js`, `assets/tts/`):** Speech controls inside `#utility-dialog` (`#speech-controls-slot`) with global keyboard shortcuts (`Alt+R` read aloud, `Alt+D` describe scene, `Alt+V` voice push-to-talk, `Alt+C` command focus, `Escape` stop speech), speech rate selector, `MediaRecorder` + Whisper fallback, Web Audio action earcons, BGM ducking, dual ARIA live regions (`#sr-announcer` / `#sr-alert`), screen-reader room objects list (`#room-objects-list`), Tier 0 human-recorded voiceover overrides (`MediaRecorder` -> IndexedDB / R2), and Tier 1 bundled on-device `mesm-tts` (`Heart v3`, Apache-2.0, `weights/v3.pdn` + lossless PLX2 US frontend, zero `window.speechSynthesis` fallback and zero server TTS endpoints) (ADR 0011, ADR 0028).
- **Standalone `1.0.0` CLI (`lsl`):** Supports `build --target web|game [--api-base url]`, `check`, `format`, `serve [--db path|postgres://...] [--debug-tickets] [--allow-host-repl]`, `theme import-zengarden`, `audit a11y [--json]`, `export:supabase`, `route:list`, `render:site`, `migrate`, `import`, `export`, and `tinker`.
- **CSS Zen Garden & Minimal Authoring (`packs/zengarden/`, ADR 0035):** 4-line static blogs via `Include "blog".` defaults, Anarki-style composable kind refinement (`A TechnicalPost is a kind of Post.`), semantic Zen Garden HTML5 TAL/METAL skeleton with 2 original Apache-2.0 example themes, `lsl theme import-zengarden`, online Studio theme browser (no bundled third-party themes), and mandatory footer attribution.
- **Wiki Talk Pages, Partial Locks, AI Patcher & ARIA Audit (ADR 0036):** `talkable` trait + `TalkNote` (`/p/<slug>/talk`), room/route-scoped `Allow ... in <Room>` / `on "/glob/*"` locks, translator-only voice/text `#lang lsl` authoring patcher (`adapters/ai/author-patch.rkt`, `adapters/browser/web/author-assistant.js`), and portable SXML ARIA auditor (`core/aria-audit.rkt`, `lsl audit a11y`).
- **PostgreSQL, BYOK Supabase RLS & Static Write Bridge (ADR 0037):** Deterministic PostgreSQL DDL + Supabase RLS compiler (`core/sql-ddl.rkt`, `lsl export:supabase`), native PostgreSQL adapter (`adapters/server/pg-db.rkt`), and zero-JS static form write bridge (`core/static-bridge.rkt`, `--api-base`).
- **Seaside Halted-Session Tickets & Remote REPL (ADR 0038):** Pure portable `core/tickets.rkt` IR, `racket/control` delimited continuations in `adapters/server/seaside.rkt`, multi-tenant Edge `site_tickets` handler (`tickets.js`), Build `Tickets` panel (`tickets-panel.js`), auth+authz-gated two-tier `eval_in_ticket`, MCP `*_ticket` tools (`list_tickets`, `inspect_ticket`, `eval_in_ticket`, `hotfix_ticket`, `resume_ticket`, `export_ticket_patch`), and Git patch + `rackunit` regression test export.
- **Mobile UX, PWA Installability & Offline Conflict Sync (`adapters/browser/web/manifest.webmanifest`, `sw.js`, `pwa.js`, `sync.js`, `storage.js`):** Responsive `< 768px` mobile Game viewport placing `#stage-frame`, 2–4 line `#latest-response`, and `>` `#parser-form` above the fold with collapsible `#transcript-drawer`, collapsed-by-default `#mobile-verb-drawer` (`SCUMM Verbs`), clickable chips, vocabulary autocomplete, `16px` coarse-pointer input ergonomics, dual-scope PWA installability (main app + per-site `/u/:handle/:slug/manifest.webmanifest`), Service Worker offline resource caching, IndexedDB edit outbox (`DB_VERSION = 2`), and 3-way merge with interactive `409 VERSION_CONFLICT` resolution (ADR 0015, ADR 0021).

## Repository Documents

- [`docs/DESIGN.md`](docs/DESIGN.md) — Master design document unifying principles, inspirations, architecture, CSS Zen Garden pipeline, Seaside debugging, and phased roadmap
- [`docs/GOALS.md`](docs/GOALS.md) — Core project goals, multi-user platform direction, and non-goals
- [`docs/GAME_DESIGN.md`](docs/GAME_DESIGN.md) — Story and game design document (alley start, creative loft, and bar drinks guided tour)
- [`docs/provenance/TRANSCRIPT.md`](docs/provenance/TRANSCRIPT.md) — Sanitized public build & prompt transcript with PR/commit provenance links
- [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md) — Self-hosting guide (static HTML snapshots vs. local `IndexedDB` vs. Native Racket + SQLite/Docker vs. your own Cloudflare Workers + D1 + R2 + WAF)
- [`docs/tutorial/README.md`](docs/tutorial/README.md) — 12-chapter handbook (`00-quickstart-wiki.md` through `11-nsfw-high-performance-catalog.md`) mapping PHP Laravel (`laravel.com/docs` and the official *Chirper* Bootcamp) and the 1M-SKU `nsfw-lsl` benchmark storefront to `#lang lsl`, with a 10-minute wiki quickstart (`00-quickstart-wiki.md`), Tiny LinkedIn, RSS Reader (`08-rss-reader.md`), Chirper (`09-chirper.md`), and high-performance `nsfw-lsl` tuning (`11-nsfw-high-performance-catalog.md`). `docs/tutorial/` is the single canonical source synced into [`examples/webapp-tutorial.lsl`](examples/webapp-tutorial.lsl) (`racket scripts/sync-tutorial-wiki.rkt`), readable live in the interactive in-app tutorial wiki on [Edge](https://lsl.updraft.work/?world=webapp-tutorial&mode=browse) and [GitHub Pages](https://e12e.github.io/leisure-suit-laravel/?world=webapp-tutorial&mode=browse).
- [`PLAN.md`](PLAN.md) — Living repository index linking [`docs/GOALS.md`](docs/GOALS.md), [`docs/GAME_DESIGN.md`](docs/GAME_DESIGN.md), [`docs/adr/README.md`](docs/adr/README.md), and [`docs/tutorial/README.md`](docs/tutorial/README.md)
- [`AGENTS.md`](AGENTS.md) — Session handover instructions and local toolchain inventory
- [`docs/SECURITY_AUDIT.md`](docs/SECURITY_AUDIT.md) — Repository history, artifact, and CI workflow hardening audit
- [`docs/security/PRE_LAUNCH_SECURITY_REVIEW.md`](docs/security/PRE_LAUNCH_SECURITY_REVIEW.md) — Pre-launch security, abuse, and cost-exhaustion review
- [`docs/adr/README.md`](docs/adr/README.md) — Architecture Decision Records (ADRs 0001–0038)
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
mise run artisan -- format --check examples/leftys-crud-bar.lsl
mise run serve
mise run build-browser
mise run build-app -- --world examples/client-homepage.lsl --target web --out dist/client-homepage
mise run build-app -- --world examples/oregon-trail.lsl --target game --out dist/oregon-trail
mise run test-unit
mise run smoke-browser
mise run test-gherkin
node scripts/smoke_v2_worlds.mjs
node tests/test-stage-smoke.mjs
node tests/test-mobile-shell.mjs
node tests/test-tracker-mod.mjs
racket scripts/check_racks.rkt core/tracker.rkt core/lsl-compiler.rkt examples/leftys-crud-bar.lsl examples/blog-wiki.lsl examples/tiny-linkedin.lsl examples/rss-reader.lsl examples/chirper.lsl examples/oregon-trail.lsl examples/where-in-the-world-is-larry.lsl
npm --prefix adapters/edge/cloudflare ci
mise run test-edge
mise run check-hygiene
racket scripts/check-assets.rkt
racket scripts/check-tutorial-snippets.rkt
racket scripts/sync-tutorial-wiki.rkt --check
node tests/e2e/runner.mjs --json
mise run download-whisper-model
mise run voice-smoke -- --text "look" --no-llm
mise run mcp-stdio
```

Omit `--no-llm` in `voice-smoke` when `ollama serve` is running to enable natural-language intent translation.

## License & Copyright Notice

Licensed under the **Apache License, Version 2.0** ([LICENSE](LICENSE)).

**Copyright uncertainty notice:** This project is heavily AI-assisted ("vibecoded"). Copyrightability and ownership of AI-generated portions may be doubtful or limited depending on jurisdiction. See [NOTICE](NOTICE) for the full disclosure; Apache 2.0 terms apply to whatever copyrightable expression exists.
