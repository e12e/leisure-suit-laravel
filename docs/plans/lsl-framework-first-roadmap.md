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
