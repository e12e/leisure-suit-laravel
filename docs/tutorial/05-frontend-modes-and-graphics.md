# 05. Frontend Modes and Graphics

This chapter maps standard PHP Laravel (`laravel.com/docs/blade`, `vite`, and Inertia.js) to `#lang lsl`. PHP Laravel typically combines Blade views or `Inertia::render(...)` props with `@vite(...)` asset bundles. *Leisure Suit Laravel* compiles `core/` and all showcase worlds to ES6 JavaScript via RacketScript (`adapters/browser/entry.rkt`) and renders them through three synchronized interfaces over one live world state, backed by a five-layer Canvas 2D SCI stage.

## Crosswalk

| Aspect | PHP Laravel (`laravel.com/docs`) | Leisure Suit Laravel (`#lang lsl`) |
| --- | --- | --- |
| Backend-to-SPA Bridge | `Inertia::render('Page', $props)` | `adapters/browser/entry.rkt` (`#lang racketscript/base`, 29 ES6 exports) |
| Asset Bundle Manifest | `@vite(...)` + `public/build/manifest.json` | `scripts/build-browser.rkt` (`dist/js-entry.js`) + `assets/manifest.json` |
| Page Views and Templates | Blade views or Inertia React/Vue pages | `modes.js` + `modes/` (`Adventure` / `Browse Site` / `Wizard / Build Site`), `verbs.js`, `reader-modal.js`, `map.js` |
| Static Asset Discipline | `Vite::asset(...)` / `asset(...)` helpers | Strictly relative `./...` paths enforced by `build-browser.rkt` and `check-assets.rkt` |
| Visual Stage | HTML/CSS components | `stage.js` (`stage/{assets,sprite,particles,renderer}.js`) 5-layer 1280x720 Canvas 2D SCI renderer + `<button>` hotspots |

## Portable Core to ES6 JS via RacketScript

`adapters/browser/entry.rkt` (`#lang racketscript/base`) embeds all 11 showcase worlds (`leftys-crud-bar.lsl`, `blog-wiki.lsl`, `tiny-linkedin.lsl`, `oregon-trail.lsl`, `where-in-the-world-is-larry.lsl`, `chirper.lsl`, `rss-reader.lsl`, `client-homepage.lsl`, `webapp-tutorial.lsl`, `nsfw-catalog.lsl`, `corporate-wiki.lsl`) via `include-lsl-source` alongside runtime `compileLsl`/`initCustomWorld` and exports 29 JS bridge functions (including `listWorlds`, `initWorld`, `tokenizeLsl`, `formatLsl`, `compileLsl`, `initCustomWorld`, `getScene`, `getVocabulary`, `getSitemap`, `searchWorld`, `isThingReadable`, `runCommand`, `runAction`, `teleportArrive`, `getBlueprint`, `listSoundtracks`, `getSoundtrack`, `soundtrackForRoom`, `exportState`, `importState`, `reconcileStateFixtures`, `setSessionContext`, `markdownExcerpt`, `markdownToc`, `evaluateTales`, `renderTalMetalTemplate`, `renderSiteWithTalMetal`, `buildTalMetalContext`, and `markdownToHtml`).

- `listWorlds()`
- `initWorld(worldId)`
- `getScene(state)`
- `getVocabulary(state)`
- `getSitemap(state)`
- `searchWorld(state, query, kind)`
- `runCommand(state, text)`
- `runAction(state, verb, direct, indirect, payload)`
- `getBlueprint(worldId)`
- `exportState(state)`
- `importState(snapshot, worldId)`

`scripts/build-browser.rkt` compiles `entry.rkt` into `js-build/`, copies web assets and `dist/js-entry.js` into `dist/`, verifies all 29 exports and required assets, generates `sw-precache-manifest.json`, and rejects any root-absolute `/...` asset paths in HTML, CSS, or JS so GitHub Pages subpath hosting (`https://<user>.github.io/<repo>/`) always resolves `./assets/...`.

In the browser, `adapters/browser/web/transport.js` probes `./api/scene` with an 800ms timeout:

- If the native Racket HTTP server responds, it activates `ServerApiTransport`.
- Otherwise (such as on GitHub Pages), it activates `LocalRacketScriptTransport`, importing `./js-entry.js`, syncing `#world=` / `?world=`, and persisting state in `IndexedDB` (`lsl-leftys-db`, store `saves`, key `current:<worldId>`) via `storage.js` with `localStorage` and in-memory `Map` fallbacks.

## Triple Interface Modes

`adapters/browser/web/modes.js` (`modes/{markdown,helpers,browse,wizard}.js`) switches among three views backed by the same transport and live state (defaulting to **Adventure** on root `/` and honoring `?site=@handle/slug&mode=browse` when opening reader links):

1. **`Adventure` (`#adventure-view`):** Sierra/SCI stage viewport, turn transcript, world-driven SCUMM verb grid (`verbs.js`), Archive Shelf clustering, accessible `<dialog id="reader-dialog">` (`reader-modal.js`), inventory and exits chips, command parser, and optional speech controls.
2. **`Browse Site` (`#browse-view`):** Multi-page reader rendering `content` articles separately from fixture chips, safe Markdown + `[[wikilinks]]` + redlinks + backlinks + revision history (`modes/markdown.js`), full-text search input (`transport.search()`), kind filter, safe `http(s):` / `mailto:` link rendering, and `#browse-sitemap-sidebar`.
3. **`Wizard / Build Site` (`#wizard-view`):** Starter template switcher, auth item unlock button, `#wizard-publish-slot` container (`auth/publish.js`), scoped MCP token manager (`auth/mcp-tokens.js`), Live Spec Studio (`compileLsl`), dynamic Create/Edit/Delete record forms, schema/route/rule/relation blueprint inspector (`getBlueprint`), and copy/download `.lsl` export.

## Hand-Drawn Sitemap and Quick Travel UI

`adapters/browser/web/map.js` (`createMapController` and `renderMapGraph`) consumes `getSitemap()` and renders themed route maps (`Bar Map`, `Table of Contents`, `Yellow Pages`) in both `<dialog id="map-dialog">` (Adventure mode) and `#browse-sitemap-sidebar` (Browse mode). Room nodes are native `<button type="button">` controls marking the active location with `aria-current="location"` and displaying lock status from `room-lock-status`. Clicking a room dispatches `travel <room-id>` through standard rulebook guards.

## Five-Layer Canvas 2D SCI Stage

`adapters/browser/web/stage.js` and `adapters/browser/web/assets/manifest.json` implement the graphics pipeline documented in `docs/adr/0006-canvas-sci-graphics-pipeline.md`:

- **`z=0` Background Plate:** `1280x720` (16:9) WebP plate (`*-plate.webp`) with `.svg` fallback, resolved via `rooms` and `backdropAliases` in `manifest.json`.
- **`z=1` Atmosphere Pass:** Ambient particle effects (`rain`, `neon-bar`, `vip-shimmer`, `paper-motes`, `network-pulse`) drawn on an `aria-hidden="true"` `<canvas>`.
- **`z=2` Interactive Entities and Sprite:** Depth-scaled `larry-sheet.png` (`256x288` RGBA, 4x3 grid of 64x96 frames for `idle`, `walk-right`, `walk-left`) walking within `walkPolygon` and scaled between `walkBounds.scaleMin` and `walkBounds.scaleMax`.
- **`z=3` Foreground Occlusion:** RGBA PNG masks (`bar-fg.png`, `vip-fg.png`) composited after the sprite so counter lips and velvet ropes occlude walking characters.
- **`z=4` Accessible Hotspots:** Native `<button type="button">` elements in `#hotspot-layer` positioned at percentage coordinates above the canvas.

When `prefers-reduced-motion: reduce` is active (or `setReducedMotion(true)` is called), `stage.js` cancels animation timers, snaps `walkTo` directly to the destination, and renders a single static frame.

## Step 5 (Build-Along): Hotspots and Backdrops in Tiny LinkedIn

This complete `#lang lsl` module assigns `backdrop` stems matching `manifest.json` (`"lobby.svg"`, `"rolodex.svg"`, `"cv.svg"`) and places `hotspot` rectangles on each room's entities:

```lsl
#lang lsl

Title is "Tiny LinkedIn".
Intro is "Click hotspots on the stage or switch between Adventure, Browse, and Wizard modes.".

A Contact is a kind of person.
A Contact has a text called name and a text called headline.

An Experience is a kind of thing.
An Experience has a text called role and a number called years.

Networking Lobby is a room at "/lobby".
The description of Networking Lobby is "A bright atrium with a directory board.".
The backdrop of Networking Lobby is "lobby.svg".

Contact Rolodex is a room at "/rolodex".
Contact Rolodex is east of Networking Lobby.
The description of Contact Rolodex is "An indexed directory room of developer profiles.".
The backdrop of Contact Rolodex is "rolodex.svg".

CV Studio is a room at "/cv".
CV Studio is north of Networking Lobby.
The description of CV Studio is "A portfolio studio displaying career milestones.".
The backdrop of CV Studio is "cv.svg".

The Yellow Pages is a thing in Networking Lobby.
The description of The Yellow Pages is "Directory index for /lobby, /rolodex, and /cv.".
The hotspot of The Yellow Pages is at 14, 58 size 14 by 14.

Grace Hopper is a Contact in Networking Lobby with name "Grace Hopper" and headline "Compiler Pioneer".
The hotspot of Grace Hopper is at 42, 34 size 16 by 30.

Compiler Lead is an Experience in CV Studio with role "Staff Compiler Engineer" and years 6.
The hotspot of Compiler Lead is at 26, 48 size 16 by 16.

The player starts in Networking Lobby.
The player starts authenticated.
```

Build the browser bundle and validate asset budgets:

```text
node scripts/run-racket.mjs racket scripts/check-assets.rkt
mise run build-browser
```
