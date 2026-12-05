# ADR 0013: Normalized Edge Storage, Interactive Published Sites, and Security Hardening

## Status
Accepted

## Context
Previously, Cloudflare D1 stored each user site solely as an unversioned `state_json` blob in `sites`, `worker.js` and `mcp.js` exceeded 1,000+ lines each, published routes (`/u/:handle/:slug`) only rendered a static card list without Markdown or article sub-routes, and SSR HTML included inline scripts incompatible with strict `script-src 'self'` Content Security Policy.

## Decision
1. **Normalized D1 Relational Tables (`adapters/edge/cloudflare/schema.sql` & `src/edge/sites.js`):**
   - Add `version INTEGER NOT NULL DEFAULT 1` to `sites` with optimistic locking (`expectedVersion` mismatch returns HTTP `409 Conflict`).
   - Add `site_records`, `site_relations`, and `site_revisions` tables synchronized cleanly on writes, with automatic idempotent `ensureNormalizedSchema` + lazy backfill from legacy `state_json` rows.
2. **Modular Edge Architecture (`src/edge/` & `src/mcp/`):**
   - Split `worker.js` into `src/edge/{security,auth,sites,render,mcp-tokens}.js` plus a concise router `worker.js`.
   - Split `mcp.js` into `src/mcp/{protocol,main-tools,site-tools}.js`, adding `get_record_revisions` and `list_backlinks` site tools.
3. **Interactive Published Routes & CSP (`src/edge/render.js`, `adapters/browser/web/pub-audio.js`):**
   - `GET /u/:handle/:slug` defaults to Browse/Wiki reader HTML with safe rendered Markdown, clickable `/u/:handle/:slug/p/:record-slug` links, `Open Interactive Reader App` (`/?site=@handle/slug&mode=browse`), and `Play in Adventure` (`/?site=@handle/slug&mode=adventure`), while root `/` keeps `Adventure` as its default mode.
   - Replace inline SSR scripts with `/pub-audio.js` and enforce `Content-Security-Policy` (`default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`).
4. **Input & Prototype Hardening (`src/edge/security.js`):**
   - Apply recursive `sanitizePlainObject` (stripping `__proto__`, `constructor`, `prototype`) to parsed JSON and MCP RPC bodies, validate handles/slugs strictly, and escape all rendered HTML.

## Consequences
- Generated wiki sites have navigable Markdown pages, backlinks, revisions, strict CSP, and bidirectional links into Adventure and Reader modes while maintaining full backwards compatibility with legacy `sites` rows.
