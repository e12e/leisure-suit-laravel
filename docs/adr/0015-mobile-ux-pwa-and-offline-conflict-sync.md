# ADR 0015: Mobile UX Adaptation, PWA Installability, and Offline Conflict Sync

- **Status:** Accepted
- **Date:** 2026-12-05
- **Supersedes / Extends:** ADR 0007, ADR 0011, ADR 0013, ADR 0014

## Context

1. **Mobile viewport ergonomics:** On narrow phone viewports (such as 390x844), the persistent top audio controls, secondary header links, status strip, and transcript column previously consumed the initial fold and pushed the Canvas 2D stage and SCUMM controls down. Coarse-pointer inputs below `16px` could trigger mobile browser auto-zoom, and some grid/dialog containers lacked `min-inline-size: 0` or `100dvw` width bounds.
2. **Offline installability and sync:** Both the main Leisure Suit Laravel shell (GitHub Pages subpath `./` and Edge root `/`) and published user sites (`/u/:handle/:slug`) needed full Progressive Web App installability, Service Worker asset and page caching, and an offline edit queue that detects optimistic version conflicts (`HTTP 409`) and guides users through 3-way reconciliation once connectivity returns.

## Decision

1. **Mobile UX adaptation:**
   - Added explicit `aria-expanded` disclosure buttons (`#mobile-audio-toggle`, `#mobile-header-toggle`) to collapse secondary audio and header metadata bars on screens up to `720px`, bringing `#stage-frame` into the initial mobile fold.
   - Reordered `.controls-panel` ahead of `.transcript-panel` under `@media (max-width: 900px)`, wrapped `.sentence-bar` and `.revision-list li`, hid `.sitemap-mini-graph` under `600px`, moved modal `autofocus` in `#auth-dialog` from `#auth-handle` to `#auth-signin-btn`, enforced `1rem` input font size under `@media (pointer: coarse)`, applied `env(safe-area-inset-*)` body padding and `viewport-fit=cover`, fixed undefined `--accent`/`--border`/`--muted` tokens in `modes.css`, and preserved `44px` minimum tap targets across interactive buttons, discovery links, and alpha filter chips.
2. **Dual-scope PWA installability & Service Worker caching:**
   - Generated SVG and PNG icons (`pwa-icon.svg`, `pwa-icon-192.png`, `pwa-icon-512.png`) and relative `adapters/browser/web/manifest.webmanifest` (`start_url: "./"`, `scope: "./"`), plus dynamic Edge endpoint `GET /u/:handle/:slug/manifest.webmanifest` wired into every published `/u/:handle/:slug` HTML head alongside `/sw.js` registration (`adapters/browser/web/pub-audio.js`).
   - Added `adapters/browser/web/sw.js` with strict bypass for `/api/auth/` and `/api/mcp/`, network-first caching for navigations and `/api/sites/public/`, stale-while-revalidate for static assets, and `sync` event wakeups (`lsl-sync-outbox`).
   - Updated Edge `CSP_HEADER` in `adapters/edge/cloudflare/src/edge/security.js` to allow `worker-src 'self'` and `manifest-src 'self'`.
3. **IndexedDB Outbox, 3-Way State Merge & HTTP 409 Conflict Resolution:**
   - Upgraded `adapters/browser/web/storage.js` to `DB_VERSION = 2` adding `outbox` (keyed by entry id, coalescing queued edits per slug) and `site_meta` (tracking `baseVersion` and `baseState`).
   - Enriched Edge `409` responses in `adapters/edge/cloudflare/src/edge/sites.js` with `{ ok: false, code: "VERSION_CONFLICT", version, site }`.
   - Added `adapters/browser/web/sync.js` (`mergeSiteStates`, `applyConflictResolutions`, `createSyncController`) to perform structural 3-way merges over entity fields/properties, relations, and flags; disjoint edits auto-merge and retry automatically, while overlapping edits open `<dialog id="conflict-dialog">` for per-entity Keep Local / Keep Server resolution, Force Keep All Local, Keep Server, or Decide Later.

## Consequences

- Main sandbox/edge deployments and published `/u/:handle/:slug` sites work offline and can be installed on desktop and mobile home screens while keeping `/api/auth/` and `/api/mcp/` strictly network-only.
- Single-origin static deployments remain portable because main-app asset links stay relative (`./...`), enforced by `scripts/build_browser.py` and `scripts/smoke_browser_bundle.mjs`.
