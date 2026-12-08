# ADR 0022: Generic Teleportation IR, Default World Hub, and Guest Isolation

- **Status:** Accepted
- **Date:** 2026-12-07
- **Extends:** ADR 0013, ADR 0017, ADR 0018

## Context

Turning `leftys-bar` (`examples/leftys-crud-bar.lsl`) into the default Narnia-style portal hub linking all seven showcase worlds (including `examples/chirper.lsl` and multi-stop destinations in `where-in-the-world-is-larry.lsl`) created three architectural requirements:

1. **Generic inter-world teleportation:** Moving between worlds via in-world drinks or Web hyperlinks must not reintroduce `worldId === "..."` special-cases prohibited by ADR 0017.
2. **Default hub & 7-world bundle parity:** The browser entry bundle, native CLI/server, and CI checks needed to agree on the 7-world roster with `leftys-bar` as the startup world.
3. **Guest draft and locked-room isolation:** Unauthenticated visitors browsing or inspecting worlds with `published: false` records (such as `/drafts`) or locked future stops (such as future cities/waypoints in `where-in-the-world-is-larry` and `oregon-trail`) must not read restricted items or see locked stop spoilers across Browser, Edge SSR, or Racket server surfaces.

## Decision

### 1. Generic Teleportation IR & Safe Web World Links

- **LSL effect (`core/lsl-compiler.rkt`, `core/effects.rkt`, `core/rulebooks.rkt`):**
  - Compile `teleport to world "<world-id>" [at "<room-route>"]` into a pure effect emitting a structured diff `{ type: "teleport", worldId, roomRoute }`.
  - Expose `teleportArrive` in `adapters/browser/entry.rkt` (`core/rulebooks.rkt` `arrive-at-teleport-room`) to place the player at the target room route and emit a standard arrival turn envelope.
  - Browser transport (`adapters/browser/web/app.js`, `transport.js`) executes `{ type: "teleport" }` generically by loading `worldId`, arriving at `roomRoute`, and writing a clean human-readable transcript message (never raw `JSON.stringify(diff)`).
- **Web teleport hyperlinks (`adapters/browser/web/modes/markdown.js`, `browse.js`):**
  - Allow `[Label](lsl://world/<world-id>[/<room-route>])` links in `parseWorldTeleportHref` (`isSafeHref`), dispatching generic cross-world navigation in `Web` mode while rejecting unsafe schemes and protocol-relative `//...` URLs.

### 2. Default `leftys-bar` World Hub & Seven-World Bundle

- Bundle all seven showcase worlds in `adapters/browser/entry.rkt` (`leftys-bar`, `blog-wiki`, `tiny-linkedin`, `oregon-trail`, `where-is-larry`, `chirper`, `rss-reader`) with `default-world-id = "leftys-bar"`.
- Structure `examples/leftys-crud-bar.lsl` as a Narnia-style portal hub connecting `/alley`, `/bar`, and `/vip` to all other worlds and specific destinations via themed drinks (`Frontier Whiskey`, `Parisian Champagne`, `Bohemian Absinthe`, `Nordic Schnapps`, `Editorial Espresso`, `Rolodex Spritzer`, `Chirp Fizz`, `Syndication Stout`) and `lsl://world/...` Web links.
- Place a `Lighter Fluid` return portal in each destination world using the same generic `teleport to world "leftys-bar" at "/bar"` effect.

### 3. Unauthenticated Draft & Locked-Room Isolation

- **Draft isolation (`isThingReadable`):** Expose `isThingReadable` from `adapters/browser/entry.rkt` (`core/search.rkt` `search-hit-auth-status`) and filter `published: false` content records for unauthenticated guests across Browser Web views, search results, Edge SSR/static bundle filtering (`adapters/edge/cloudflare/src/edge/sites.js` `filterPublicSiteData`), and native Racket HTTP guest views (`adapters/server/http.rkt`).
- **Locked-room spoiler prevention (`core/actions.rkt`):** Compute `locked: true/false` on rooms in `build-sitemap-data` based on unmet prerequisite flags/locks and mask locked future stop descriptions and item lists in World Atlas / Trail Map views and guest sitemaps.

## Consequences

- Any custom `.lsl` world authored in `Build` mode can declare `teleport to world "..."` rules or `lsl://world/...` links without editing JavaScript.
- Guests cannot read unpublished `/drafts` content or spoil locked adventure destinations across Browser, Edge SSR, MCP, or native Racket views.
- Adding or updating bundled `.lsl` worlds requires rebuilding `dist/js-entry.js` via `mise run build-browser` so compile-time embedded sources stay current.
