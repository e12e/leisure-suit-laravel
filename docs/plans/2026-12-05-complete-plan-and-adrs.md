# Leisure Suit Laravel: Complete Implementation Plan, ADRs, Blueprint & UX Review

- **Date:** 2026-12-05
- **Baseline:** `main` (`c692372`)
- **Contents:** Teamwork Execution Prompt Draft, Unified LSL-First Roadmap, ADR 0017, ADR 0016, BYOK Security Blueprint, and Mobile/Wiki UX Review.

## Table of Contents

- [Part 1: Teamwork Execution Prompt Draft](#teamwork-prompt)
- [Part 2: Unified LSL-First Implementation Roadmap](#roadmap)
- [Part 3: ADR 0017 — #lang lsl as the True Framework (Zero JS Special-Cases)](#adr-0017)
- [Part 4: ADR 0016 — Passkey-Bound BYOK AI Vault & Permanent Deployment](#adr-0016)
- [Part 5: BYOK Generative AI & Permanent Deployment Security Blueprint](#byok-blueprint)
- [Part 6: Mobile Interaction & Wiki Workflows UX Review](#ux-review)

---

<a id="teamwork-prompt"></a>
# Part 1: Teamwork Execution Prompt Draft

Implement the unified LSL-first roadmap (`docs/plans/lsl-framework-first-roadmap.md`, Tracks A, B, and C in order), ADR 0017, the 2026-12-05 mobile and wiki UX review (including P0, P1, and P2), and ADR 0016 with its BYOK AI and permanent deployment blueprint for production, promote ADRs 0016 and 0017 from `Proposed` to `Accepted`, push directly to `main`, and confirm CI/CD workflows and live endpoints return HTTP 200.

Working directory: <repo-root>/leisure-suit-laravel
Integrity mode: development

Reference material:
- `docs/plans/lsl-framework-first-roadmap.md`
- `docs/adr/0017-lsl-as-the-true-framework-zero-js-world-special-cases.md`
- `docs/reviews/2026-12-05-mobile-and-wiki-ux-review.md`
- `docs/adr/0016-passkey-bound-byok-ai-and-permanent-deployment.md`
- `docs/plans/byok-ai-and-permanent-deploy-blueprint.md`
- `AGENTS.md`

## Requirements

### R1. Track A — `#lang lsl` Toolkit Expansion & Zero JS World Special-Cases (ADR 0017)
Expand `#lang lsl` and portable `core/` IR (`Subtitle`, `Default mode`, `Default scope`, `Theme`, `Map title`, `Soundtrack`, `Status shows`, `kind of map`, exit hotspots, `visual prompt`, `asset:<id>`, compile-time `Include`, universal `search` structured results, automatic `401` `unlockHint`, portable `markdown->excerpt`/`markdown->toc` in `core/format.rkt`), migrate all 5 `examples/*.lsl` files, purge all 10 hardcoded JS `worldId` special-cases across `adapters/browser/web/` and `adapters/edge/cloudflare/src/edge/sites.js`, and add `tests/unit/no-world-special-cases.test.mjs`.

### R2. Track B — Thin Generic Mobile Shell & Wiki / Adventure UX Overhaul (P0, P1, and P2)
Implement P0, P1, and P2 from `docs/plans/lsl-framework-first-roadmap.md` and `docs/reviews/2026-12-05-mobile-and-wiki-ux-review.md`: thin generic mobile shell (`<= 52px` top bar, `56px` bottom tab bar + horizontal CSS scroll-snap pager with `scrollsnapchange`/`IntersectionObserver` fallback + `inert`, readable mobile stage hotspot labels), zero-ejection Wiki/Browse reader (clean excerpts, category pills, `+ New <Kind>`, inline redlink creation, `history.pushState`, and in-world Adventure Search/Compose/Unlock sheets driven purely by IR), and P2 (instant search/filter and cleaner header hierarchy on published SSR `/u/:handle/:slug` pages, plus the optional guided editorial loop in `examples/blog-wiki.lsl`).

### R3. Track C — Passkey-Bound BYOK Generative AI & Permanent Deployment (ADR 0016)
Implement passkey-bound step-up WebAuthn (`userVerification: 'required'`, `120s` grant TTL), write-only `AES-256-GCM`/`HKDF-SHA256` + opportunistic WebAuthn `prf` vault failing closed with `HTTP 503` when `BYOK_MASTER_KEY` is unset, allowlisted server-side Google DeepMind/Gemini (`v1beta/interactions`) image and draft generation + OpenRouter draft proxy (image and draft generation only; `lyria-3.5` audio generation is omitted in this wave) with raster magic-byte validation (`PNG`/`WebP`/`JPEG`) and R2 (`SITE_ASSETS` / `lsl-site-assets`) asset serving, shared relative-path `static-bundle.js`, and permanent deployment to GitHub Pages (with optional SHA-pinned Cloudflare workflow), Cloudflare Pages Direct Upload, Neocities, and zero-key client-side static export. Deploy with `lsl-site-assets` R2 binding and `BYOK_MASTER_KEY` active in Cloudflare.

### R4. Invariants, TDD & ADR Promotion
Keep `core/` strictly portable across native Racket v9.3 (`/Applications/Racket v9.3/bin/racket`) and `racketscript-compiler` (ES6 JS), follow strict TDD (`RED -> GREEN -> REFACTOR`) across Racket tests, Node unit tests, Gherkin tests, browser smoke, and Edge Worker tests, never stage, commit, or delete untracked local file `PLAN.html`, and promote ADRs 0016 and 0017 from `Proposed` to `Accepted` once implemented and verified.

### R5. Deployment & Live Verification
Push directly to `main`, confirm GitHub Actions (`CI`, `Deploy Cloudflare Edge Worker`, `Deploy GitHub Pages Demo`) succeed, and verify the live Cloudflare Edge Worker and GitHub Pages demo endpoints derived from `wrangler.toml` and `.github/workflows/` return HTTP 200.

## Acceptance Criteria

### Automated Tests, Smoke & Hygiene
- [ ] `mise run test-unit` passes (including `tests/unit/no-world-special-cases.test.mjs`).
- [ ] `mise run build-browser`, `mise run smoke-browser`, and `node scripts/smoke_v2_worlds.mjs` pass.
- [ ] `mise run test-gherkin` and `node tests/test-stage-smoke.mjs` pass.
- [ ] `mise run test-edge` and `mise run test` pass.
- [ ] `python3 scripts/check_assets.py` and `python3 scripts/check_tutorial_snippets.py` pass.
- [ ] Automated headless browser check at `390x844` mobile viewport passes for Track B (verifying `<= 52px` top bar, `56px` bottom tab bar, horizontal mode paging with `inert` off-screen panes, readable mobile stage hotspots, and Wiki/Adventure flows).
- [ ] `mise run export-transcript` and `mise run check-hygiene` pass.

### Repository, ADRs & Live Deployment
- [ ] ADRs 0016 and 0017 have status `Accepted`.
- [ ] Untracked local file `PLAN.html` remains untouched (neither staged, committed, nor deleted).
- [ ] Changes are pushed to `main` and GitHub Actions (`CI`, `Deploy Cloudflare Edge Worker`, `Deploy GitHub Pages Demo`) complete with success status.
- [ ] Live Cloudflare Edge Worker and GitHub Pages demo endpoints derived from `wrangler.toml` and `.github/workflows/` return HTTP 200.

---

<a id="roadmap"></a>
# Part 2: Unified LSL-First Implementation Roadmap

# Unified LSL-First Implementation Roadmap

- **Governing ADRs:**
  - [ADR 0016: Passkey-Bound BYOK AI Vault & Permanent Deployment](../adr/0016-passkey-bound-byok-ai-and-permanent-deployment.md)
  - [ADR 0017: `#lang lsl` as the True Framework (Zero JS World Special-Cases)](../adr/0017-lsl-as-the-true-framework-zero-js-world-special-cases.md)
- **Supporting Audits & Blueprints:**
  - [Mobile Interaction, Horizontal Navigation & Wiki UX Review](../reviews/2026-12-05-mobile-and-wiki-ux-review.md)
  - [Passkey-Bound BYOK AI & Permanent Deployment Blueprint](./byok-ai-and-permanent-deploy-blueprint.md)
- **Architectural Rule:** JavaScript adapters (`adapters/browser/web/`, `adapters/edge/cloudflare/`) act strictly as generic projections of the compiled `#lang lsl` IR. All five bundled showcase worlds and any user-authored world execute through the identical compiler, core rulebooks, reader/search pipelines, and deployment emitters.

---

## Track A: `#lang lsl` Toolkit Expansion & Core Equalization (ADR 0017)

Execute Track A first so all UI, reader, AI, and deploy improvements build on generic IR primitives rather than JavaScript special cases.

### A1. Language & IR Extensions (`core/world.rkt`, `core/lsl-compiler.rkt`, `core/format.rkt`)
- Extend `world-spec` with world-level declarative metadata: `subtitle`, `default-mode`, `default-scope`, `theme`, `map-title`, `soundtrack`, and `status-kinds`.
- Extend `room-def` with `soundtrack`, `visual-prompt`, and exit hotspot coordinates (`The exit <dir> of <Room> is at <x>, <y> size <w> by <h>.`).
- Extend `thing-inst` with optional `visual-prompt` and built-in `map` kind inheritance (`kind of map`).
- Add deterministic compile-time `Include "wiki".`, `Include "directory".`, `Include "adventure".` support inside `core/lsl-compiler.rkt` using pure immutable AST/IR fragments safe on both Racket CS and RacketScript ES6.
- Add `markdown->excerpt` and `markdown->toc` in `core/format.rkt` and export them through `adapters/browser/entry.rkt` (`dist/js-entry.js`).

### A2. Universal Rulebooks & Search IR (`core/rulebooks.rkt`, `core/search.rkt`)
- Make `search` universally available in every world (`valid-vocabulary` + `verbs` IR), returning structured clickable `results` in the action response payload alongside narrative prose.
- On `401` refusals in `Before`/`Check`, automatically derive `unlockHint` from `world-spec-rules` (`set authenticated to true`) so any world provides 1-tap auth recovery without hardcoding `"The Author Badge"` or `"The VIP Pass"`.
- Compute `ledgerSummary`, `subtitle`, `mapTheme`, `soundtrack`, `defaultMode`, and `defaultScope` generically from `world-spec` and `world-state`.

### A3. Migrate Showcase Examples & Purge JS Special-Cases
- Declare subtitles, map titles, soundtracks, `kind of map` items, exit hotspots, `Default scope` / `Default mode`, and `Status shows` explicitly inside all five `examples/*.lsl` files (`examples/blog-wiki.lsl` sets `Default scope is "all".`).
- Delete all hardcoded `worldId` switches/maps in `adapters/browser/web/` (`app.js`, `verbs.js`, `map.js`, `tracker.js`, `modes/helpers.js`, `modes/wizard.js`, `stage/assets.js`) and `adapters/edge/cloudflare/src/edge/sites.js`.
- **Automated Guardrail (`tests/unit/no-world-special-cases.test.mjs`):** Assert that browser runtime modules contain zero hardcoded showcase world IDs (world picker defaults come dynamically from `listWorlds()`).

---

## Track B: Thin Generic Mobile Shell & Wiki / Adventure UX Overhaul

Built directly on Track A's generic IR outputs (`markdown->excerpt`, `defaultScope`, `unlockHint`, structured `search` results):

### B1. Unified IR-Driven Browse / Reader & In-World Compose/Search (P0)
- **Clean Excerpts & Category Pills:** Directory cards in `modes/browse.js` render `markdown->excerpt` plain prose (never raw `##` or `[[...]]`) and group records via room/category filter pills seeded from `defaultScope` in IR (defaulting `all` whenever any `kind of content` exists).
- **Zero-Ejection Compose & Redlinks:** Persistent `+ New <Kind>` sheet (driven by `blueprint.createKinds`) and inline redlink creation stay inside Browse/Adventure instead of ejecting users into `Wizard / Build Site`.
- **In-World Adventure Catalog & Recovery:** `SEARCH` verb opens a clickable Card Catalog modal backed by `action 'search` results; `401` refusals inside `#reader-dialog` or Compose display an inline 1-tap `unlockHint` action so user edits are never discarded.
- **History Stack Navigation:** Opening an article or following a `[[wikilink]]` pushes `history.pushState` entries and provides an explicit `Back` button alongside mobile `popstate`.

### B2. Compact Mobile Shell & Horizontal Mode Pager (P1)
- Collapse top bar chrome to `<= 52px` (`World/Site Title` + quick `Search` trigger + `⋯` overflow sheet holding World Picker, Graphics, Auth/Passkey, Offline Sync badge, Audio/Voice, Tracker/MOD Player, Map, Export/Import).
- Move primary modes into a pinned single-row `56px` bottom tab bar (`Wiki`, `Adventure`, `Build`) synced with a horizontal CSS scroll-snap pager (`scroll-snap-type: x mandatory`, `scroll-snap-stop: always`, `overscroll-behavior-x: none`) via `scrollsnapchange` + `IntersectionObserver` fallback + `inert` off-screen panes (Modern Web Guidance `tabs`, `scroll-snap-state-sync`, `stack-drill-down`).
- Restore readable non-exit hotspot labels on small phone plates without obscuring artwork.

---

## Track C: Passkey-Bound BYOK Generative AI & Permanent Deployment (ADR 0016)

Connected directly into the LSL IR fields from Track A (`visual prompt`, `asset:<id>`, `world.lsl`, `snapshot.json`):

### C1. Step-Up Passkey & Encrypted Vault (`user_secrets`, `step_up_grants`)
- Add WebAuthn `step_up` assertion (`userVerification: 'required'`, `120s` grant TTL) and write-only `user_secrets` encrypted with `AES-256-GCM` + `HKDF-SHA256(BYOK_MASTER_KEY, user_id + passkey_user_id)` bound via `AAD`, plus opportunistic WebAuthn `prf` hardware wrapping. Fail closed (`HTTP 503`) if `BYOK_MASTER_KEY` is absent.

### C2. DeepMind (Gemini) + OpenRouter Asset & Draft Proxy
- Server-side allowlisted proxy (`generativelanguage.googleapis.com`, `openrouter.ai`) invoking Gemini native image generation (`gemini-3.1-flash-image`, `gemini-3-pro-image`) from LSL `visual prompt` declarations or user prompts.
- Magic-byte verification (`PNG`/`WebP`/`JPEG` only), Cloudflare R2 `SITE_ASSETS` persistence, and `asset:<id>` rendering inside both Stage and emitted static bundles.
- Draft generation (`gemini-4-hydrogen` / OpenRouter) outputs into the untrusted Studio editor buffer compiled via `core/lsl-compiler.rkt`.

### C3. Permanent Static Bundle Compiler & Self-Hosted Deployers
- Shared pure JS static bundler (`adapters/browser/web/static-bundle.js`) compiling any active world's IR (`snapshot.json`, `world.lsl`, rendered Markdown `p/<slug>.html` via `core/format`, PWA `manifest.webmanifest`, `sw.js`, and R2 `assets/*`) with strictly relative `./...` paths.
- Step-up authenticated server deployers (`api.github.com` GitHub Pages + optional SHA-pinned Cloudflare deploy workflow, `api.cloudflare.com` Cloudflare Pages Direct Upload, `neocities.org/api/upload`), alongside a zero-key client-side archive download available without passkey login.

---

<a id="adr-0017"></a>
# Part 3: ADR 0017 — #lang lsl as the True Framework (Zero JS Special-Cases)

# ADR 0017: `#lang lsl` as the True Framework (Zero JS World Special-Cases)

- **Status:** Proposed
- **Date:** 2026-12-05
- **Extends:** ADR 0001, ADR 0002, ADR 0010, ADR 0012, ADR 0014, ADR 0016

## Context

An audit of `adapters/browser/web/` and `adapters/edge/cloudflare/src/` shows ten places where JavaScript special-cases the five bundled showcase world IDs (`leftys-bar`, `blog-wiki`, `tiny-linkedin`, `oregon-trail`, `where-is-larry`) instead of reading declarative rules and metadata from compiled `#lang lsl` IR (`core/`).

Specifically, the JavaScript layer currently hardcodes:

1. `adapters/browser/web/app.js` (`WORLD_SUBTITLES`): per-world header subtitles.
2. `adapters/browser/web/app.js` (`MAP_ITEM_IDS`): a static `Set` naming special map items instead of inspecting a core kind/trait.
3. `adapters/browser/web/app.js` & `adapters/browser/web/stage/assets.js` (`EXIT_HOTSPOTS`): room exit coordinates hardcoded by room ID in JS rather than declared in LSL.
4. `adapters/browser/web/app.js` & `adapters/browser/web/modes/helpers.js`: `order` drink panel and creation logic keyed to `worldId === "leftys-bar"`.
5. `adapters/browser/web/app.js` (`formatLedgerSummary`): a 5-branch `worldId` switch formatting header status counters (`Guests | Tab`, `Posts | Wiki`, `Contacts | CV`, `Supplies | Journal`, `Clues | Sightings`).
6. `adapters/browser/web/verbs.js` (`computeWorldVerbs`): hardcoded `worldId` checks for `order`, `search`, and `delete`, which omitted `SEARCH` from `blog-wiki` and from custom user worlds.
7. `adapters/browser/web/map.js` (`MAP_THEMES`): 5 hardcoded map titles and themes keyed by `worldId`.
8. `adapters/browser/web/tracker.js`: 5 hardcoded soundtrack selection switches keyed by `worldId` and `roomId`.
9. `adapters/browser/web/modes/wizard.js`: duplicated hardcoded starter world lists rather than relying dynamically on `listWorlds()`.
10. `adapters/edge/cloudflare/src/edge/sites.js` (`WORLD_DEFAULTS` & template allowlist): hardcoded initial rooms/titles per showcase template.

If wiki improvements, mobile mode defaults, BYOK AI prompts, or permanent site exporters are implemented by adding more `worldId === "..."` branches in JavaScript, the browser adapter quietly becomes a second framework competing with `#lang lsl`, leaving custom user-authored `.lsl` worlds as second-class citizens.

## Decision

All world behavior, presentation defaults, wiki affordances, navigation hints, AI asset hooks, and status summaries must originate in `#lang lsl` source and portable `core/` IR (`core/world.rkt`, `core/lsl-compiler.rkt`, `core/rulebooks.rkt`, `core/format.rkt`, `core/search.rkt`). Showcase examples (`examples/*.lsl`) and user-built worlds use the exact same language features, compiler pipeline, and UI projections.

### 1. Declarative World & Layout Additions in `#lang lsl`

Extend `core/world.rkt` (`world-spec`, `room-def`, `thing-inst`) and `core/lsl-compiler.rkt` (without breaking existing `.lsl` files; every new clause has sane universal defaults):

- **World presentation & entry declarations:**
  - `Subtitle is "...".`
  - `Default mode is "adventure" | "browse".` (universal default: `"adventure"`; reader deep-links can still request a view explicitly).
  - `Default scope is "room" | "all".` (sets Browse directory default scope; defaults to `"all"` when a world declares any `kind of content`, else `"room"`).
  - `Theme is "sci" | "noir" | "parchment" | "editorial".`
  - `Map title is "...".`
  - `Soundtrack is "...".` and per-room `The soundtrack of <Room> is "...".`
  - `Status shows <KindA> and <KindB>.` (defaults to the first two user-declared kinds when omitted).
- **Universal built-in kinds & traits:**
  - Retain `thing`, `person`, and `content` (every `kind of content` automatically unlocks Markdown rendering, plain-prose excerpts, `[[wikilinks]]`, redlink creation triggers, backlinks, and revision history in both Browser Browse and Edge SSR).
  - Add built-in `map` (`kind of map`): tapping/using any item whose kind inherits from `map` opens the route graph modal with no hardcoded `MAP_ITEM_IDS` list in JS.
- **Spatial exits & generative asset declarations:**
  - `The exit <dir> of <Room> is at <x>, <y> size <w> by <h>.` (compiles exit hotspot bounds cleanly into `room-def-hotspots` / scene IR).
  - `The visual prompt of <Room|Thing> is "...".` and `The backdrop of <Room> is "asset:<id>".` so BYOK AI image prompts and generated asset references live inside portable LSL specs cleanly.
- **Composable LSL Standard Library (`Include`):**
  - `Include "wiki".`, `Include "directory".`, `Include "adventure".` resolved deterministically inside `core/lsl-compiler.rkt` via static built-in `.lsl` fragments compatible with both native Racket and RacketScript ES6 (zero runtime network/disk IO in `core/`). Authors can compose standard kinds, properties, and rulebooks in one line of LSL rather than repeating boilerplate.

### 2. Universal Portable `core/` Toolkit & IR Projections

Move logic currently duplicated or improvised in JavaScript into portable `core/` modules compiled to both Racket CS and RacketScript ES6:

- **Universal Search (`core/search.rkt`, `core/rulebooks.rkt`):** `search` is a first-class built-in verb available in every world (custom or showcase). Executing `(action 'search query ...)` returns structured clickable `results` (`id`, `kind`, `title`, `slug`, `roomId`, `snippet`, `isContent`) inside the turn response IR alongside plain prose—no per-world verb suppression or JS transcript hacks.
- **Automatic Auth Recovery Hints (`401` unlock discovery):** When a `Before` rule refuses an action with status `401`, `core/rulebooks.rkt` inspects `world-spec-rules` for any `Instead`/`Carry out` rule that sets `authenticated` to `true` and attaches a structured `unlockHint: { thingId, name, verb }` in the error IR. Every UI (modal, compose sheet, inline wiki edit) offers an immediate in-context Unlock button without hardcoding badge/card IDs.
- **Portable Prose Excerpts & Outlines (`core/format.rkt`):** Export `markdown->excerpt` and `markdown->toc` compiled via RacketScript so directory cards, transcripts, Edge SSR pages, and static exports all strip raw Markdown/wikilink sigils identically.
- **Generic Schema-Driven Creation & Edit Descriptors (`getBlueprint` / `getScene`):** Expose creatable/editable kind schemas (`createKinds`, primary verb hints such as `order` vs `create`, default target rooms) in the compiled blueprint so all worlds use the same schema-driven Compose, Order, Edit, and Search sheets.

### 3. Elimination of JS World Special-Cases & Automated Guardrail

Update the five showcase worlds (`examples/*.lsl`) to express their own subtitles, map titles, exit hotspot bounds, soundtracks, `map` kinds, and status summaries directly in `#lang lsl`, delete all 10 hardcoded world maps/switches across `adapters/browser/web/` and `adapters/edge/cloudflare/src/`, and add an automated test (`tests/unit/no-world-special-cases.test.mjs`) that fails CI if core frontend modules reference built-in showcase world IDs.

## Consequences

- **Equal Footing for All Worlds:** Any custom `#lang lsl` specification written in the studio or loaded over MCP receives the exact same Markdown wiki reader, search catalog, `401` unlock hints, custom map/soundtrack themes, status strip counters, generative visual prompts, and static export pipeline as the five showcase worlds.
- **Portability & Single Source of Truth:** Because rule discovery, excerpts, and search result IR run inside `core/` (compiled by both Racket CS and RacketScript), native Racket HTTP + SQLite, Browser IndexedDB, Edge SSR, and static PWA builds stay synchronized without duplicating heuristics in JavaScript.
- **Compiler Test Surface:** Expanding `core/lsl-compiler.rkt` and `core/format.rkt` increases the parser/compiler unit test surface in `tests/test-lsl-compiler.rkt` and `tests/test-format.rkt`, requiring strict preservation of RacketScript ES6 compatibility (`core/` portability invariant).

---

<a id="adr-0016"></a>
# Part 4: ADR 0016 — Passkey-Bound BYOK AI Vault & Permanent Deployment

# ADR 0016: Passkey-Bound BYOK Generative AI Vault and Permanent User Deployment

- **Status:** Proposed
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

---

<a id="byok-blueprint"></a>
# Part 5: BYOK Generative AI & Permanent Deployment Security Blueprint

# Security Architecture & Implementation Blueprint: Passkey-Bound BYOK AI & Permanent Deployment

- **Companion ADRs:** [ADR 0016](../adr/0016-passkey-bound-byok-ai-and-permanent-deployment.md), [ADR 0017](../adr/0017-lsl-as-the-true-framework-zero-js-world-special-cases.md)
- **Unified Master Plan:** [LSL-First Framework Roadmap](./lsl-framework-first-roadmap.md)
- **Status:** Design Blueprint (Ready for Review Before Implementation)
- **Date:** 2026-12-05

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

## 6. Phased TDD Implementation Roadmap

### Wave 1 — Passkey Step-Up & Encrypted Vault Foundation
- **RED tests:** `scripts/test_edge_worker.mjs` tests covering `503` when `BYOK_MASTER_KEY` is missing, AES-GCM encryption/AAD tamper failure, `GET /api/vault/keys` never returning plaintext, and `403` without fresh `step_up` grant.
- **Implement:** `schema.sql` additions (`user_secrets`, `step_up_grants`, `auth_challenges` `step_up` ceremony), `adapters/edge/cloudflare/src/edge/vault.js`, step-up routes in `src/edge/auth.js` and `src/worker.js`.

### Wave 2 — Generative AI Proxy & Asset Pipeline (Gemini + OpenRouter)
- **RED tests:** Mock `fetch` contract tests for `POST /api/ai/generate-image` and `POST /api/ai/generate-draft`, verifying SSRF host blocking, magic-byte validation (`PNG`/`WebP`/`JPEG` vs fake SVG `422`), and error secret scrubbing.
- **Implement:** `adapters/edge/cloudflare/src/edge/ai-proxy.js`, R2 `SITE_ASSETS` binding and `site_assets` table, Stage backdrop resolution for `asset:<id>`.

### Wave 3 — Static Bundle Compiler & Permanent Deployers
- **RED tests:** Unit tests in `tests/unit/static-bundle.test.mjs` validating emitted relative paths (`./p/*.html`), zero raw secrets, valid SHA-pinned GitHub workflow YAML, plus mock HTTP tests for GitHub Contents/Pages API, Cloudflare Pages Direct Upload API, and Neocities `/api/upload`.
- **Implement:** `adapters/browser/web/static-bundle.js`, `adapters/edge/cloudflare/src/edge/deploy.js`, `site_deployments` tracking.

### Wave 4 — Browser UI, Security Hygiene & ADR Activation
- **Implement:** `adapters/browser/web/auth/vault.js` (Step-Up ceremony + Write-Only UI + Download Static Archive + One-Click Deploy), prompt integration in Wizard Studio and Compose sheet, promote ADR 0016 status to `Accepted`, run full verification suite (`test-unit`, `build-browser`, `smoke-browser`, `test-edge`, `test`, `check-hygiene`).

---

<a id="ux-review"></a>
# Part 6: Mobile Interaction & Wiki Workflows UX Review

# Critical UX Review: Mobile Interaction, Swipe Navigation, and Wiki Workflows

- **Date:** 2026-12-05
- **Baseline:** `main` (`c692372`)
- **Evaluation Lenses:** [The Magpie Architect Canon](https://github.com/e12e/leisure-suit-laravel), Modern Web Guidance (`tabs`, `scroll-snap-state-sync`, `stack-drill-down`), and direct inspection of the live-deployed browser modules, Edge SSR renderer, and stylesheets. *(Live Chrome DevTools telemetry timed out awaiting remote debugging approval; all pixel budgets and DOM failures below are derived directly from the HTML/CSS/JS source shipped on `main`.)*

---

## Executive Verdict

Three capabilities in `c692372` hold structural weight:

1. One compiled `#lang lsl` world powers Adventure, Browse Site, Wizard, native SQLite, and Cloudflare Workers without duplicating domain rules.
2. Touch targets (`min-block-size: 44px`), safe-area insets, `1rem` coarse-pointer inputs, PWA manifests/service workers, IndexedDB outbox queuing, and `409` 3-way merge reconciliation are in place.
3. The underlying wiki primitives exist (`Markdown` rendering, `[[wikilinks]]`, redlink detection, inbound backlinks, revision snapshots, and unique slug checks).

Despite those primitives, using the system on a phone—and trying to read, write, edit, or search a wiki in either **Browse Site** or **Adventure** mode—fails in everyday use. On `390x844` mobile viewports, stacked header chrome steals roughly half of the screen before content begins. **Browse Site** presents raw Markdown inside database debug cards rather than a readable encyclopedia, hides wiki pages inside separate adventure rooms, and provides no way to create pages without leaving the view. **Adventure mode** works decently as a toy CRUD showcase, yet feels pointless and obstructive as a wiki client: clicking `CREATE` silently ejects you into developer tools, `SEARCH` is missing from `LSL Blog & Wiki` altogether, and editing forces you through puzzle-lock choreography before revealing any form controls.

---

## 1. Mobile Interaction Audit (`390x844` Viewport Budget & Chrome Tax)

Our recent mobile pass collapsed the secondary `.accessible-audio-bar` controls and `.header-secondary-drawer` behind disclosure buttons on screens `<= 720px` (`adapters/browser/web/index.html`, `adapters/browser/web/styles/tokens.css`). That removed the worst overflow bugs, yet the top of the screen remains severely overtaxed.

### 1.1 Vertical Chrome Breakdown Before `#stage-frame` or `#browse-content` (`390px` width)

| Stacked Region | Elements Rendered at `390px` | Est. Block Height | Canon Rule Violated |
| --- | --- | --- | --- |
| `.accessible-audio-bar` | `#mobile-audio-toggle` button row inside bordered panel (`padding`, margins, gaps) | ~62 px | **Rule 2** (Reading canvas first), **Rule 7** (Data-ink) |
| `.top-header` Title Row | `#app-title` (`<h1>`) + `#app-subtitle` | ~56 px | **Rule 7** |
| `.header-controls` Row 1–2 | `World` label + `#world-select` + `#world-picker-note` (`Selects active .lsl app`) + `Graphics` label + `#graphics-select` | ~112 px | **Rule 5** (Help text for a select), **Rule 2** |
| `.header-controls` Row 3–4 | `.mode-switcher`: `Adventure`, `Browse Site`, `Wizard / Build Site` wrapping across two lines at 390 px | ~100 px | Modern Web Guidance `tabs` (must stay on one row) |
| `.header-controls` Row 5–6 | `Bar Map` (`#open-map-btn`), `#auth-slot` (`Passkey Notice` / sign-in button), `#pwa-status-slot` (`Online` badge + install button), `#mobile-header-toggle` (`Details`) | ~108 px | **Rule 1** (Few, load-bearing spaces), **Rule 3** |
| **Total Top Chrome** | **All header bands before `<main>` begins** | **~438–480 px (52–57% of `844px`)** | **Rule 2** (fails >= 80% content threshold) |
| `.bottom-footer` | `Reset World`, `Export JSON`, `Import JSON` + `.music-slot` (chords, tracker select, MOD archive, Play, volume range) | ~220 px (below fold) | **Rule 1**, **Rule 2** |

### 1.2 Specific Mobile Failures in the Codebase

1. **Multi-row wrapping on `.mode-switcher` (`adapters/browser/web/index.html:46-50`, `styles/tokens.css:203-207`):** Because `Browse Site` and `Wizard / Build Site` have multi-word labels and sit alongside two `<select>` controls and four utility buttons inside the same wrapping `.header-controls` flex box, the mode tabs break across lines on `390px` phones. Per Modern Web Guidance (`tabs`), primary view switchers should stay on a single row so active position and tap targets remain predictable.
2. **Permament `.hint-text` inside the chrome (`adapters/browser/web/index.html:35`):** `#world-picker-note` (`Selects active .lsl app`) repeats what a `World` `<select>` already communicates (**Rule 5**: signifiers over instructions; **Rule 7**: remove redundant labels).
3. **Hidden stage hotspot labels on phones (`adapters/browser/web/styles/modes.css:541-549`):** Under `@media (max-width: 640px)`, `.hotspot-btn:not(.exit-hotspot) .hotspot-tag { display: none; }` suppresses object names on the room canvas until focus/hover/active. Sighted touch users see unlabelled dashed amber boxes over a dark illustration and cannot tell which box is `Rulebook Reference` versus `Ada` without tapping blindly (**Rule 5** violation).
4. **Developer utility bloat in published SSR pages (`/u/:handle/:slug`, `adapters/edge/cloudflare/src/edge/render.js:45-61,178-184`):** Every published wiki page renders an uncollapsed 5-button + `<select>` audio bar (`Read Aloud`, `Stop`, `Summary`, `Rate`, `Voice`, optional `Install Site App`), followed by `nav.actions` mixing consumer links with developer endpoints (`Open Interactive Reader App`, `Play in Adventure`, `Open World in Adventure Sandbox`, `View JSON Snapshot`, `MCP Endpoint`). At `390px`, that consumes most of the initial viewport before the first article appears.

---

## 2. Evaluating Horizontal Scroll / Swipe Between Modes & Screens

> User intuition: *"Probably we should have the ability to scroll left and right to different screens, different modes."*

Adding lateral navigation aligns closely with the structural constraints we just measured—provided the interaction separates **peer mode switching** from **hierarchical wiki reading** so horizontal gestures do not fight each other.

### 2.1 Why Horizontal Navigation Solves Real Friction Here

1. **Reclaims ~210 px of top chrome:** Moving `Adventure` / `Wiki` / `Studio` out of `.header-controls` into a pinned single-row **bottom tab bar** (3–4 short labels: `Wiki`, `Adventure`, `Map`, `Build`) paired with horizontal swipe moves primary navigation into the natural bottom thumb zone.
2. **Clarifies the mental model:** Right now all three views feel like isolated sub-applications hidden behind wrapped header buttons. Placing them side-by-side in a horizontal pager makes their spatial relationship visible: the same live database is the room stage (left), the readable wiki (center), and the compiler/schema workbench (right).

### 2.2 Architectural Rules & Mobile Gesture Pitfalls (Per Modern Web Guidance)

Implementing horizontal scroll naively (`overflow-x: auto` on `#main-content`) would introduce serious mobile bugs. Per Modern Web Guidance (`scroll-snap-state-sync`, `stack-drill-down`, `tabs`), two distinct axes must remain clean:

1. **Peer Mode Paging (Top-Level Views: `Adventure` <-> `Wiki` <-> `Studio`):**
   - Use a CSS grid scroll-snap track:
     `display: grid; grid-auto-flow: column; grid-auto-columns: 100%; overflow-x: auto; scroll-snap-type: x mandatory; scroll-snap-stop: always; overscroll-behavior-x: none;`
   - Each pane scrolls vertically on its own (`overflow-y: auto`) so tall content in `Browse / Wiki` or `Wizard` never stretches `Adventure` or leaves phantom scrollbars.
   - Sync the active bottom tab via the `scrollsnapchange` event (`event.snapTargetInline`), paired with an `IntersectionObserver` fallback (`threshold: 1`) for Safari and Firefox where `scroll-snap-events` lacks full support.
   - Apply `inert` to all non-active mode panes on snap commit so keyboard focus and screen readers never wander off-screen into hidden modes.
   - Respect `@media (prefers-reduced-motion: no-preference) { scroll-behavior: smooth; }` rather than hardcoding smooth behavior in JS.
2. **Hierarchical Drill-Down Inside Wiki Reading (Index -> Article -> Linked Article):**
   - Do **not** nest a second horizontal card carousel inside the Wiki pane while the outer container also snaps horizontally; competing horizontal scrollers trap touch gestures.
   - Inside Wiki mode, drill-down (`Index` -> `/p/:slug`) follows the `stack-drill-down` model with real `<a href>` links, `history.pushState` / `popstate`, `document.title` updates, an explicit `Back` button (critical because iOS Safari and Android intercept edge-swipes for OS browser history even with `overscroll-behavior-x: none`), and `.focus({ preventScroll: true })`.
   - Protect horizontal `<pre><code>` blocks (`overscroll-behavior-x: contain`) and `<input type="range">` audio sliders (or move `.music-slot` into a sheet) so code blocks and volume sliders do not accidentally page the app.

---

## 3. Why "Browse Site" Feels Useless and Does Not Look Like a Wiki

In `adapters/browser/web/modes/browse.js`, **Browse Site** is not actually designed as a wiki or reader; it is a generic database inspector lightly relabelled with a `Read Article` button.

### 3.1 Code-Level UX Failures in `Browse Site`

1. **Unrendered Raw Markdown Dumped on Directory Cards (`modes/browse.js:93-98`):**
   `bodyP.textContent = String(props.body || props.summary);` injects raw Markdown syntax directly into every directory card. On `LSL Blog & Wiki`, users immediately read literal `## Portable Dispatches ... - Explore [[rulebook-lifecycle|Rulebook Lifecycle Reference]]` as broken plain text (**Rule 7**, broken presentation).
2. **Database CRUD Chrome Everywhere (`modes/browse.js:20-202`):**
   Every record card displays an indented dark card with a bright cyan left stripe, uppercase/badge `post` or `wikipage` pills, `Slug: rulebook-lifecycle`, raw ` /wiki · id:rulebook-reference` provenance strings, and three buttons per item (`Read Article`, `Inspect in Adventure`, `Edit in Wizard`). A visitor reading a wiki expects typography, clean prose links, and categories—not primary keys and cross-mode debug buttons (**Rule 2**, **Rule 7**).
3. **Room-Scoped Default Hides the Actual Wiki (`modes/browse.js:790`, `examples/blog-wiki.lsl:14-64`):**
   `blog-wiki` starts in `Editorial Desk` (`/site`). Because `browseState.scope` defaults to `"room"`, opening **Browse Site** shows 2 `Post`s and **zero `WikiPage`s** (because the `WikiPage` records sit inside `/wiki`, and drafts sit behind auth in `/drafts`). Meanwhile `#browse-sitemap-sidebar` is pushed to the bottom below everything on mobile (`<= 900px`), and `.sitemap-mini-graph` is hidden under `600px` (`styles/modes.css:553-555`). A new user trying `LSL Blog & Wiki` thinks there is no wiki until they tap `All site records (8)` or scroll down to a room switcher named `Table-of-Contents`.
4. **Impossible to Create a Page Directly in Wiki Mode (`modes/browse.js:354-360, 816-829`):**
   - There is **no `+ New Page` or `Create Page` button** anywhere in `renderBrowseView`.
   - On an empty route (line 820), the UI literally tells the user: `"No content articles on this route yet. Switch to Wizard / Build Site to create one."`
   - Clicking an unresolved `[[wikilink]]` (redlink, lines 354–360) kicks the user out of Browse into the developer `Wizard` tab. Once ejected into Wizard on mobile, they land on Starter Site Templates, Edge Passkey Auth, Publish settings, and a 14-row `#lang lsl` source editor (`modes/wizard.js:68-420`), scrolling roughly 1,000+ pixels before reaching the prefilled form.
5. **Article Reader Keeps Directory Chrome and Breaks Back Navigation (`modes/browse.js:204-442, 479-657`):**
   - Clicking `Read Article` still renders the full `browse-header` (`AUTH: guest`, `Use The Author Badge` prompt) and `browse-controls` (search inputs, kind `<select>`, `Current route` / `All site records` toggle) above the article.
   - Selecting an article or clicking a `[[wikilink]]` only mutates `browseState.selectedThingId` in memory without `history.pushState`. On mobile, pressing the phone's Back button/gesture exits the entire site or leaves the page instead of returning to the previous wiki article.
   - The reader lacks an auto-generated section outline/TOC (`##` headings) and requires scrolling past all prose just to see whether backlinks or revisions exist.
6. **Published Static/SSR Wiki Sites (`/u/:handle/:slug`, `adapters/edge/cloudflare/src/edge/render.js:75-278`):**
   - Rendered as flat boxes showing `Kind: wikipage | Room: wiki-archive` plus raw property bullet lists (`slug: ...`, `published: true`) alongside rendered HTML.
   - Zero client-side or server search input on `/u/:handle/:slug`, zero category/topic navigation, zero inline edit or create workflow (even for the signed-in site owner), forcing the user back into `/?site=@handle/slug&mode=browse` (which reloads the heavy IDE/adventure bundle).

---

## 4. Why "Adventure Mode" Feels Useless for a Wiki (Adding, Editing, Searching)

Asking a user to manage a wiki through a Sierra/SCUMM adventure parser highlights a fundamental mismatch between **spatial puzzle mechanics** and **knowledge work**:

| Wiki Task | What a User Expects | What Happens in Adventure Mode (`c692372`) | Result |
| --- | --- | --- | --- |
| **Add text (`CREATE`)** | Tap `+ New Page`, write title + Markdown, save. | Clicking `CREATE` (`app.js:372-373`) **ejects the user out of Adventure into `Wizard / Build Site`**, landing above templates, Passkeys, and the `#lang lsl` compiler studio. Typing `create wikipage "Foo"` in the parser requires exact quoted syntax and fails with `401` unless you already unlocked `The Author Badge`. | **Broken.** Silent context switch + hidden form + puzzle gate. |
| **Edit text (`EDIT`)** | Tap `Edit`, change text, save. | Tapping `EDIT` + `Racket Dispatch` opens `#reader-dialog` in edit mode (`reader-modal.js:82-148`). It lets an unauthenticated user edit the whole form and hit `Save Revision`, then **rejects the save with `HTTP 401: Author badge required to edit posts.`** without any `Unlock Badge` button inside the dialog. Missing redlinks in `#reader-dialog` (`line 160`) say `"Switch to Wizard to create it."` Tapping `EDIT` + non-content item (`app.js:969-971`) ejects to Wizard. | **Frustrating.** Lost edits on `401`, dead-end redlinks, scattered modal/tab jumps. |
| **Search (`SEARCH`)** | Type query, tap matching page to open it. | **`SEARCH` is missing from the SCUMM verb grid on `blog-wiki`** (`verbs.js:41-43` only adds `SEARCH` if rules define a `search` verb or the world is `where-is-larry` / `tiny-linkedin`). Using the text parser (`search rulebook`) logs plain text lines into `#transcript`, which sits **below** `.controls-panel` on mobile (`styles/modes.css:526-532`) and has **no clickable links** to open the found page. Clicking `SEARCH` on worlds that *do* have it (`app.js:374-375`) ejects the user into Browse mode. | **Invisible / Unusable.** Missing verb button; non-interactive transcript results. |
| **Scale > 6 pages** | Scannable list or tree of topics. | Rooms have fixed spatial coordinates; `groupRoomHotspots` (`verbs.js:54-80`) shows up to 6 items as floating boxes and sweeps the rest into `Archive Shelf (+N)`—an unsearchable popup list (`reader-modal.js:231-258`). | **Collapse.** Room plates cannot represent a real wiki directory. |

More broadly, **Canon Rule 11** (*Courtyard before sanctuary*) and **Rule 1** (*Few, load-bearing spaces*) expose why the Adventure layer of `LSL Blog & Wiki` currently feels hollow:
- Playing the adventure has **no real gameplay objective** (you tap one badge, walk across 3 static SVG rooms, and every article opens the exact same modal dialog you could read faster without walking).
- Meanwhile, the adventure rules (`Before updating a WikiPage when not authenticated -> 401`) actively **sabotage normal wiki authoring** without giving clear in-context resolution.

---

## 5. Concrete Redesign Blueprint (What to Cut, Merge, and Build)

### 5.1 Mobile Shell & Lateral Mode Navigation (Applying Rules 1, 2, 3, and 9)

1. **Collapse Top Chrome to `<= 52 px` Single Row:**
   - Keep only the current world/site title, a quick **Search** icon button (`⌘K` / instant search sheet), and an `⋯` overflow menu button.
   - Move `World` selector, `Graphics` selector (`SCI` vs `Noir`), `Auth` / `Passkey` / `Offline Sync` status, `Audio & Voice`, `Tracker / MOD Player`, `Map`, and `Export/Import JSON` out of permanent header/footer bands into clean sheets inside the `⋯` / utility drawer.
   - Outcome on `390x844`: primary content/stage starts at **`~52 px`**, giving **~87% of viewport height** to user content (**Rule 2**).
2. **Fixed Bottom Tab Bar + Horizontal Swipe (`<= 56 px`):**
   - Single-row bottom tabs (`Wiki`, `Adventure`, `Build`) with icon + visible text label (**Rule 5**), `48 px` minimum height (**Rule 9**), and underline/fill + `aria-selected="true"`.
   - Wire CSS `scroll-snap-type: x mandatory` + `scrollsnapchange` (with `IntersectionObserver` fallback) + `inert` on off-screen panes so swiping left/right smoothly moves between `Wiki`, `Adventure`, and `Build`.
   - Exclude `<pre><code>` blocks and sliders via `overscroll-behavior-x: contain`, and keep canvas hotspots always readable on phones via a compact pill strip or non-obscuring edge labels rather than `display: none`.

### 5.2 Turning "Browse Site" Into a Real Wiki (Applying Rules 2, 4, 7, 12)

1. **Make `Wiki` the Default Landing Mode for Content Worlds (`blog-wiki`, `tiny-linkedin`):** Keep `leftys-bar`, `oregon-trail`, and `where-is-larry` opening in `Adventure` mode; open knowledge/directory sites directly in a clean reader canvas with one-tap swipe/tab access to Adventure.
2. **Real Wiki Home / Category Index Instead of Raw Card Dumps:**
   - Default to **All Content (`Editorial` / `Wiki Archive` / `Drafts` filter pills)** with a clean page list: Article Title + 1–2 line plain-prose excerpt (stripped of raw `#`, `[[`, backtick syntax, or rendered cleanly) + last updated / link count.
   - Strip internal debug identifiers (`id:rulebook-reference`, `Inspect in Adventure`, `Edit in Wizard`) from reading lists; tuck secondary cross-mode jumps into a compact `⋯` menu on the page header.
3. **Wiki-Native Search, Create, Edit, and Redlinks (Never Eject to Wizard):**
   - **Unified Instant Search:** One prominent search box at the top of Wiki (plus header Search sheet) that filters live as you type, jumps straight into `history.pushState` article routes, and offers **`+ Create wiki page "<query>"`** when nothing matches.
   - **Always-Present `+ New Page` Sheet:** Opens a focused Markdown composer right inside Wiki mode (choose kind `WikiPage` or `Post`, auto-generated slug preview, target room/category, `body` Markdown textarea with live wikilink autocomplete, and an inline **Unlock Author Badge** button when auth is needed so work is never lost on `401`).
   - **True Wiki Article View:** Centered `65ch` measure, clean rendered Markdown with clickable `[[wikilinks]]`, inline redlink creation sheet (staying inside Wiki), collapsible `On This Page` heading outline, clean collapsible `Backlinks (N)` and `Revisions (N)` drawers, and native `history.pushState` / `popstate` support so mobile Back returns to the previous article.
   - **Upgrade SSR Published Sites (`/u/:handle/:slug`):** Add client-side instant filter search, category tabs, clean prose-only cards, and subtle owner actions rather than 5 developer links above the fold.

### 5.3 Making "Adventure Mode" Meaningful for a Wiki

1. **Eliminate Surprise Mode Ejections (`app.js:372-375, 969-971`):**
   - `CREATE` opens an in-world Compose sheet (with one-tap Author Badge unlock if unauthenticated).
   - `SEARCH` is enabled whenever `hasContent` is true (`verbs.js`) and opens a clickable **Card Catalog** modal (`Read`, `Edit`, `Go to room`).
   - `EDIT` on a locked page shows an inline **`Unlock with Author Badge (1 tap)`** recovery action right inside `#reader-dialog` instead of discarding user edits with a `401`.
2. **Replace Mobile Verb Grid Fatigue with Contextual Sheet Actions:** Keep the classic 10-button SCUMM verb grid for desktop retro nostalgia or an expandable drawer on phones, while tapping a hotspot or room chip on mobile opens an immediate action sheet (`Read`, `Edit`, `Talk`, `Take`, `Go`) weighted to that object.
3. **Give Wiki Adventures an Actual Playable Editorial Loop:** Instead of empty locks, let NPCs like `Ada` act as an interactive editorial guide (`Quest`: unlock press badge -> fix the broken `[[redlink]]` in Drafts -> review backlinks -> publish live), turning the adventure rooms into a live spatial editor/tour for new contributors while keeping the `Wiki` tab effortless for everyday reading and writing.

---

## 6. Prioritized Implementation Roadmap

| Priority | Scope | Files Primarily Affected | Acceptance Criteria |
| --- | --- | --- | --- |
| **P0** | Fix Wiki usability blockers immediately | `modes/browse.js`, `verbs.js`, `reader-modal.js`, `app.js` | Strip raw Markdown from directory cards; default `blog-wiki` Browse to all content pages; add `+ New Page` and inline redlink creation in Browse without ejecting to Wizard; add `SEARCH` verb for content worlds; add one-tap `Unlock` recovery inside `401` edit dialogs; add `history.pushState` for article navigation. |
| **P1** | Compact Mobile Shell & Horizontal Swipe Pager | `index.html`, `app.js`, `modes.js`, `styles/tokens.css`, `styles/modes.css` | Collapse top chrome to `<= 52px` single row (`Title` + `Search` + `⋯`); add `56px` bottom tab bar (`Wiki` / `Adventure` / `Build`) synced with CSS `scroll-snap-type: x mandatory` (`scrollsnapchange` + `IntersectionObserver` fallback + `inert`); show readable mobile stage hotspot labels. |
| **P2** | Wiki-first SSR & Editorial Adventure Loop | `adapters/edge/cloudflare/src/edge/render.js`, `examples/blog-wiki.lsl` | Add instant search/filter + cleaner header hierarchy on `/u/:handle/:slug`; default content worlds to Wiki view when opened from reader links; wire an optional guided editorial loop in Adventure mode. |

### Architectural Constraint (ADR 0017 Alignment)

Every P0–P2 change above must be implemented as generic capabilities in `#lang lsl` and portable `core/` IR (`core/lsl-compiler.rkt`, `core/rulebooks.rkt`, `core/format.rkt`, `core/search.rkt`), not as special-cased JavaScript branching per `worldId` (`leftys-bar`, `blog-wiki`, `tiny-linkedin`, `oregon-trail`, `where-is-larry`). See [ADR 0017](../adr/0017-lsl-as-the-true-framework-zero-js-world-special-cases.md) and the unified sequence in [LSL-First Framework Roadmap](../plans/lsl-framework-first-roadmap.md).
