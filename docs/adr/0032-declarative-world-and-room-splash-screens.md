# ADR 0032: Declarative World and Per-Room Splash Screens

- **Status:** Accepted
- **Date:** 2026-12-31
- **Related:** ADR 0012, ADR 0017, ADR 0021, ADR 0022, ADR 0025

## 1. Context

Multi-world `#lang lsl` sites and adventures (such as Lefty's CRUD Bar, the NextStar 1,024-SKU storefront, and Northwind Studio) need introductory welcome or orientation overlays on world entry and upon entering specific locations. Under ADR 0017, the browser runtime must not hardcode world IDs, room IDs, or per-world welcome modals in JavaScript. Splash screen behavior therefore belongs in `#lang lsl` declarations, the portable core IR, and data-driven browser runtime rules.

## 2. Decision

### 2.1 Declarative `#lang lsl` Syntax

1. **World-level splash declarations (`core/compiler/rules.rkt`, `core/compiler/ast.rkt`):**
   - `Splash is "<slug-or-route>".` (defaults `mode` to `"once"`).
   - `Splash is "<slug-or-route>" showing once|always|guest.` (accepts quoted or unquoted mode, case-insensitive).
   - `Splash mode is "once" | "always" | "guest".` (can appear before or after `Splash is ...`).
   - Lookahead collision guards (`A`, `AN`, `CARDINAL`, and `<dir> of`) preserve room and exit declarations such as `Splash is a room.` and `Splash is east of Lobby.`.
2. **Per-room splash declarations (`parse-prop-assign!`):**
   - `The splash of <Room> is "<slug-or-route-or-thing>".` or unquoted `The splash of <Room> is <Thing>.` (normalized via `words->id`, with optional inline `showing once|always|guest`).
   - `The splash mode of <Room> is "once" | "always" | "guest".` (defaults to `"once"` when a non-empty target is declared).
3. **Validation, Highlighting, and Formatting (`core/compiler/{lexer,emit}.rkt`):**
   - Allowed modes are `"once"`, `"always"`, and `"guest"`; any other value emits a compile error at the statement token.
   - An empty target string `""` normalizes `splash` to `#f` (unset).
   - `tokenize-lsl-source` highlights `Splash`, `Splash mode`, `showing`, `once`/`always`/`guest`, and `The splash [mode] of ...`, and `format-lsl-source` formats all splash statements idempotently.

### 2.2 Portable IR, AOT Reader, and JS Bridge Alignment

- `room-def` adds `splash` as its 13th field (`make-room-def` appends optional `[splash #f]`) and `world-spec` adds `splash` as its 27th field (`make-world-spec` appends optional `[splash #f]`), each storing `#f` or `(hasheq 'target target-str 'mode mode-str)`.
- `lang/reader.rkt` (`value->ctor-datum`) emits the new `room-def` and `world-spec` fields for ahead-of-time compiled `.lsl` modules.
- `core/actions.rkt` (`build-scene-data`) includes `"splash"` on both the top-level scene hash and the `"room"` hash.
- Because `rkt->js` maps Racket `#f` to JS `false`, `adapters/browser/entry.rkt` explicitly normalizes `splash` to `null` (`$/null`) in `spec->blueprint-js`, `getScene()`, and `make-envelope`, giving both `getBlueprint()` and `getScene()` the uniform contract `null | { target: string, mode: "once" | "always" | "guest" }`.

### 2.3 Runtime Resolution, Gating, and Controls

- **Target resolution:** Targets starting with `"/"` resolve against matching routes in `blueprint.routes` (rendering room title, description, navigation CTA, and room content pages); non-route targets resolve against `scene.allThings` (falling back to `scene.things` / `scene.inventory`) by exact `properties.slug`, `id`, or case-insensitive `name`, rendering formatted Markdown and interactive links.
- **Mode evaluation and seen tracking:**
  - `"once"`: shown once per world (`lsl_splash_seen_v1:<worldId>:world`) or room (`lsl_splash_seen_v1:<worldId>:room:<roomId>`).
  - `"always"`: shown on every entry to the world or room.
  - `"guest"`: shown only while unauthenticated (`!authenticated && !edgeSessionUser`), auto-closing once authentication unlocks.
  - When both world and room splashes qualify on initial load, world splash takes precedence first.
- **Deep-link bypass:** Direct deep links (`#wiki=...`, `#sku=...`) and `?splash=0` suppress automatic splash popups unless overridden by `mode === "always"` (with `?splash=0` suppressing unconditionally for automation).
- **User and author controls:** Utility Settings and Site Tools expose **"Show Splash / Intro"** and **"Reset Intro / Splash Screens"**, and Build/Wizard settings expose world splash target and mode inputs that update `#lang lsl` source directly.

## 3. Consequences

- All built-in showcase worlds (`leftys-crud-bar`, `nsfw-catalog`, `client-homepage`) and user-authored worlds configure welcome and location overlays declaratively in `#lang lsl` with zero JS world special-cases (ADR 0017).
- `core/` and `lang/` remain portable across native Racket v9.3 CS and RacketScript ES6 JS (`scripts/check_racks.rkt`).
