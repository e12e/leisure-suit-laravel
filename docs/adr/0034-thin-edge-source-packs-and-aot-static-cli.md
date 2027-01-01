# ADR 0034: Template Pack Extraction, Compiled TAL/METAL, Thin Edge, and Standalone `lsl` CLI

- **Status:** Accepted
- **Date:** 2027-01-01
- **Supersedes:** ADR 0033 (in part: `packs/shop/` location, Edge `/shop` static `ASSETS` routing, and removal of `shop-ssr.js`)
- **Extends:** ADR 0017, ADR 0024, ADR 0025, ADR 0026, ADR 0033

## 1. Context

Previous waves embedded all seven NextStar For Workgroups 3.11 templates and `workgroups.css` directly inside `core/tal-builtins.rkt`, compiled HTML on the fly inside Cloudflare Workers V8 (`render.js`, `render-standard-web.js`, `render-wiki-design.js`, `render-feed.js`, `shop-ssr.js`) via `dist/js-entry.js`, and maintained another set of hand-coded HTML/CSS emitters inside `adapters/browser/web/static-bundle.js`.

This created three problems:

1. **Runtime bundle bloat:** `core/tal-builtins.rkt` carried ~293 KB of storefront HTML/CSS into every RacketScript browser bundle even for non-shop worlds.
2. **Duplicate HTML emitters:** HTML rendering logic lived in three places (`core/`, Cloudflare Edge V8 JS, and browser `static-bundle.js`), risking drift and violating single-source-of-truth `#lang lsl` invariants.
3. **Heavy Worker surface:** Cloudflare Workers executed V8 SSR on every `/shop/*` and `/u/:handle/:slug` HTML request and proxied GitHub Pages commits instead of serving pre-built static assets and delegating builds to GitHub Actions.

## 2. Decision

### 2.1 Shop Template Pack (`packs/shop/`) and Declarative Grammar

- Extract the seven NextStar For Workgroups 3.11 HTML templates and `workgroups.css` from `core/tal-builtins.rkt` and `adapters/browser/web/templates/shop/` into `packs/shop/` (`packs/shop/templates.rkt`, `packs/shop/render.rkt`, `packs/shop/templates/*.html`, `packs/shop/styles/workgroups.css`).
- Keep `core/tal-builtins.rkt` limited to generic built-in templates (`corporate-shell-sxml`, `corporate-page-sxml`, `wiki-handbook-sxml`, `builtin-tal-templates`) and add portable generic rendering helpers in `core/tal-render.rkt`.
- Add declarative metadata statements to `#lang lsl` (`world-spec` fields `templates-dir` and `template-pack`):
  - `Templates live in "<dir>".`
  - `Template pack is "<pack-name>".`
- Declare `Template pack is "shop".` in `examples/nsfw-catalog.lsl` so `scripts/build-app.rkt` and `adapters/server/http.rkt` dispatch to `packs/shop/render.rkt` declaratively without hardcoding world IDs.

### 2.2 Compiled Native TAL/METAL Byte-Port Renderer (`lang/tal-compile.rkt`)

- Add `lang/tal-compile.rkt` (native Racket server/CLI module; never `require`d at Phase 0 by `lang/tal.rkt`, `core/`, `packs/`, or `adapters/browser/entry.rkt` so RacketScript ES6 compilation stays unchanged).
- Provide `fold-static-shell-sxml`, `compile-tal-sxml->bytes-writer`, `compile-tal-sxml->bytes`, `make-tal-bytes-renderer`, `make-tal-string-renderer`, and `define-tal-bytes-renderer` for coalesced literal `bytes` output with TALES evaluation and URL/script sanitization shared with `open-letter-web-devs/nsfw-lsl`.

### 2.3 Thin Cloudflare Edge Worker and Static `/shop`

- Remove the five V8 HTML/RSS/shop SSR modules from `adapters/edge/cloudflare/src/edge/` (`render.js`, `render-standard-web.js`, `render-wiki-design.js`, `render-feed.js`, `shop-ssr.js`; 5,142 LOC) and remove all `dist/js-entry.js` and `static-bundle.js` imports from `adapters/edge/cloudflare/`.
- Remove `/shop` and `/shop/*` from `assets.runWorkerFirst` in `adapters/edge/cloudflare/cloudflare.config.ts` and `cloudflare.config.example.ts`; build the zero-JS storefront ahead of time into `dist/shop/` (`racket scripts/build-app.rkt --world examples/nsfw-catalog.lsl --target web --out dist/shop`) so Cloudflare `ASSETS` serves `/shop/*` directly with zero Worker execution.
- Serve `/u/:handle/:slug` and `/u/:handle/:slug/p/:record` static HTML/assets from R2 `SITE_ASSETS` (uploaded via `PUT /api/sites/:slug/static`), enforcing visibility checks (`private` requires owner Passkey session returning `401`/`403` with `Cache-Control: private, no-store`; `unlisted` emits `X-Robots-Tag: noindex, nofollow`; `public` serves with `Cache-Control: public, max-age=60`), `X-Content-Type-Options: nosniff`, and deterministic `404 STATIC_NOT_BUILT` when static artifacts have not been uploaded.
- Retain `/u/:handle/:slug/feed.xml` (pure JS RSS 2.0 from D1 `site_records`), `?format=json` / `Accept: application/json` D1 world JSON, `/api/*` auth/vault/sandbox/fork/comment/RSS endpoints, and `/api/mcp` + `/u/:handle/:slug/mcp`.
- Remove the Worker-proxied `POST /api/sites/:slug/deploy/github-pages` endpoint (`400 GITHUB_PAGES_PROXY_REMOVED`); retain pre-built static artifact upload helpers for Cloudflare Pages and Neocities alongside direct client-side GitHub source-tree commits.

### 2.4 Standalone `lsl` CLI, Reusable Pages Workflow, and Source-Pack Export

- Add `adapters/cli/lsl.rkt` (`raco exe` + `raco distribute` via `scripts/build-cli.rkt` into `dist-cli/lsl/`) bundling `packs/shop/` and default assets via `define-runtime-path` so `lsl build <world.lsl> --target web` runs without a Racket source installation or subprocesses.
- Add `.github/workflows/release-lsl.yml` (cross-platform CLI archive release) and reusable `.github/workflows/lsl-pages.yml` (`on: workflow_call`) that builds AOT static output and deploys to GitHub Pages with minimal `permissions:` and SHA-pinned actions.
- Reduce `adapters/browser/web/static-bundle.js` from 2,670 LOC of duplicated HTML/CSS emitters to a synchronous 573 LOC Source-Pack exporter (`world.lsl`, `snapshot.json`, `manifest.json`, `.nojekyll`, SHA-pinned `.github/workflows/pages.yml` calling `lsl-pages.yml`, optional `.github/workflows/deploy-cloudflare.yml`, `./assets/` extraction, secret scrubbing, and `createStoredZipBytes`) with zero `js-entry.js` imports.
- Route Studio live design preview (`adapters/browser/web/app.js` and `adapters/browser/web/auth/publish.js`) through `dist/js-entry.js` TAL/METAL exports (`renderSiteWithTalMetal`, `buildTalMetalContext`, `renderShopTalPage`), and add a `<noscript>` notice inside `adapters/browser/web/index.html`.

## 3. Consequences

- Cloudflare Edge Workers no longer depend on `dist/js-entry.js` or perform V8 HTML rendering, removing 5,142 LOC from `adapters/edge/cloudflare/` and serving `/shop/*` as static `ASSETS` with `0 B` client JS.
- Browser Source-Pack ZIP exports and direct GitHub source-tree commits decouple permanent GitHub Pages publishing from both Worker proxies and browser-side HTML duplication (`static-bundle.js` reduced from 2,670 LOC to 573 LOC).
- Native Racket HTTP (`/shop/*` in `adapters/server/http.rkt`) remains dynamic (`POST` -> `303 See Other` PRG with zero client `<script>` tags), while AOT static `--target web` output serves zero-JS HTML across standalone `lsl` CLI builds, GitHub Pages (`lsl-pages.yml`), and Cloudflare `ASSETS`.
