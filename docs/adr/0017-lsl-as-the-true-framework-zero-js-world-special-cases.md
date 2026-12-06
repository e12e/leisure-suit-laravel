# ADR 0017: `#lang lsl` as the True Framework (Zero JS World Special-Cases)

- **Status:** Accepted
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
