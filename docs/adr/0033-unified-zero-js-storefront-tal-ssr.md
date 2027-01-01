# ADR 0033: Unified Zero-JS Storefront and TAL/METAL SSR Pipeline

- **Status:** Accepted (Superseded in part by [ADR 0034](0034-thin-edge-source-packs-and-aot-static-cli.md))
- **Date:** 2026-12-31
- **Extends:** ADR 0026, ADR 0032
- **Related:** ADR 0017, ADR 0025, ADR 0029, ADR 0034

## 1. Context

The NextStar For Workgroups 3.11 (NSFW) catalog storefront is a multi-page enterprise supply demo and benchmark target across Cloudflare Workers (`/shop/*`), the native Racket HTTP server, and static `--target web` exports. Under ADR 0026 and ADR 0032, storefront pages need a single Zope TAL/METAL rendering pipeline in `core/` so that Cloudflare Edge SSR, native Racket, and static HTML generation share identical markup, inline styling, declarative splash behavior, and zero-JavaScript security invariants (`0 B` client JavaScript and `script-src 'none'`).

## 2. Decision

### 2.1 Unified NextStar For Workgroups 3.11 TAL/METAL Templates

- Seven standalone HTML5 templates live under `adapters/browser/web/templates/shop/`:
  - `shell.html` (shared Workgroups 3.11 chrome, `metal:define-macro="page"`, inline SVG brand mark, GET search form, POST theme toggle, declarative splash banner `page/showSplash`, category navigation sidebar, and footer `Reset Intro` form)
  - `catalog.html`, `product.html`, `order.html`, `wishlist.html`, `account.html`, and `architecture.html`
- Styling is maintained in `adapters/browser/web/styles/workgroups.css` and embedded inline into `<style tal:content="site/inlineCss">` so pages require zero external stylesheet round-trips or client scripts.
- All interactions use standard HTML5 links, `<details>`, GET query forms, and POST forms with `tal:` / `metal:` attributes and safe path/string TALES expressions.

### 2.2 Compile-Time Embedding (`lang/tal.rkt`, `core/tal-builtins.rkt`)

- `core/tal-builtins.rkt` uses `define-tal-template` (`lang/tal.rkt`) to parse all seven `adapters/browser/web/templates/shop/*.html` files at compile time via `html-parsing` inside `for-syntax`, expanding them into pure quoted SXML literals in `shop-tal-templates`.
- `define-css-literal` embeds `adapters/browser/web/styles/workgroups.css` at compile time as `shop-inline-css`.
- At runtime, neither native Racket nor RacketScript requires `html-parsing`, `racket/file`, or disk template reads to render built-in storefront templates.

### 2.3 Portable Renderer and JS Bridge (`core/shop-render.rkt`, `adapters/browser/entry.rkt`)

- `core/shop-render.rkt` (`#lang racket/base`) provides `render-shop-tal-page`:
  - Resolves template names with or without the `.html` suffix against `shop-tal-templates` (or caller-provided `#:templates-sxml`).
  - Normalizes caller context into an immutable hash without mutating the caller value, defaulting `site.inlineCss` to `shop-inline-css`.
  - Evaluates METAL macros, slots, and TAL directives via `render-tal-metal-sxml` with `#:allow-scripts? #f` by default, then serializes to HTML5 with `sxml->html-string` and ensures a leading `<!DOCTYPE html>` declaration.
- `adapters/browser/entry.rkt` exports `renderShopTalPage` into `dist/js-entry.js` (included in `scripts/build-app.rkt` and `scripts/build-browser.rkt`).
  - Accepts both positional `(templateName, context, opts)` and single options-object `({ template | templateName, context, slotOverrides, inlineCss })` calls.
  - Unconditionally passes `#:allow-scripts? #f` to `render-shop-tal-page`, ignoring any caller `allowScripts` flag across the JS boundary.

### 2.4 Edge `/shop/*` Zero-JS SSR and Native HTTP Parity

- **Cloudflare Workers (`adapters/edge/cloudflare/src/worker.js`, `src/edge/shop-ssr.js`, `src/edge/security.js`):**
  - Routes `/shop` and `/shop/*` to `handleShopSsrRequest`.
  - Renders GET/HEAD storefront routes (`/shop`, `/shop/catalog`, `/shop/search`, `/shop/products/:category`, `/shop/products/:category/:slug`, `/shop/order`, `/shop/order-history`, `/shop/wishlist`, `/shop/account`, `/shop/analytics`, and `/shop/architecture`) through `renderShopTalPage`.
  - Enforces `NO_JS_CSP_HEADER` (`default-src 'self'; script-src 'none'; worker-src 'none'; ...`) on every HTML response and strips any `<script>` tags as defense in depth.
  - Handles state mutations (`/shop/theme`, `/shop/splash/dismiss`, `/shop/splash/reset`, `/shop/cart/add/:slug`, `/shop/cart/{update,increase,decrease,remove}/:slug`, `/shop/cart/clear`, `/shop/checkout`, `/shop/wishlist/toggle`, `/shop/account/update`) via same-origin POST + `303 See Other` PRG redirects, HMAC-SHA256 signed `HttpOnly; SameSite=Lax` cookies (`lsl_shop_*`), and optional D1 `shop_orders` persistence for Passkey-authenticated sessions.
- **Native Racket HTTP Server (`adapters/server/http.rkt`):**
  - Serves matching `/shop` and `/shop/*` GET and POST PRG routes directly through `render-shop-tal-page` (`#:allow-scripts? #f`) and `shop-no-js-security-headers` (`script-src 'none'; worker-src 'none'`).

### 2.5 Static `--target web` Storefront Export (`scripts/build-app.rkt`)

- When `shop-world-spec?` matches (`design` is `"catalog-store"` or a `catalog-pack` property is present), `build-target-web!` dispatches to `build-target-shop-web!`.
- Every static page (`index.html`, `page-2.html..page-N.html`, `order.html`, `order-history.html`, `wishlist.html`, `account.html`, `analytics.html`, `architecture.html`, `products/<category>.html`, and `products/<category>/<slug>.html`) is rendered through `render-shop-tal-page` with `#:allow-scripts? #f`, relative asset/navigation hrefs, `sitemap.xml`, `feed.xml`, `robots.txt`, and copied `assets/nsfw/` and `assets/favicon.svg`.
- `build-target-shop-web!` verifies zero root-absolute asset references via `check-no-root-absolute-assets!`.

## 3. Consequences

- Cloudflare Workers `/shop/*`, the native Racket HTTP server, and static `--target web` exports render from the same compile-time SXML templates and `core/shop-render.rkt` pipeline with zero client JavaScript.
- Client script execution is blocked at both the template renderer (`#:allow-scripts? #f`) and the HTTP response policy (`NO_JS_CSP_HEADER` / `shop-no-js-security-headers`).
- `core/tal-builtins.rkt` and `core/shop-render.rkt` remain strictly portable between native Racket v9.3 CS and RacketScript ES6 JS (`dist/js-entry.js`).
