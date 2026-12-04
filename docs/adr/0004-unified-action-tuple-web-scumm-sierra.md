# ADR 0004: Unified Action Tuple Across Web, SCUMM, Sierra, and Parser Modes

- **Status:** Accepted
- **Date:** 2026-12-04

## Context

*Leisure Suit Laravel* combines four interaction paradigms: HTTP web requests (Laravel style), typed text commands (Zork / Sierra AGI/SCI), point-and-click verb grids (LucasArts SCUMM / Monkey Island), and spoken commands. Maintaining separate logic paths per interface would cause behavioral drift.

## Decision

Route every interface through a single typed action tuple `(verb direct-object indirect-object)` and map Inform 7 primitives uniformly onto web concepts:

- **Kinds & Properties** -> Data schemas / SQLite tables / JSON models
- **Relations** -> Foreign keys and join tables
- **Rooms & Exits** -> URL routes and room viewports
- **Rulebooks (`Before` / `Check` / `Instead` / `Carry out` / `Report`)** -> Middleware, validation guards, controller mutations, and response/narration rendering
- **Player Inventory / Flags** -> Authenticated session and capabilities

## Consequences

- `GET /bar/drinks/42`, clicking `EXAMINE` + `drink-42` in the SCUMM grid, typing `look at drink`, or saying *"check what's in this glass"* all invoke the exact same `Before`/`Check`/`Carry out`/`Report` pipeline.
- Every action returns a structured result containing state diffs, HTTP status semantics, scene updates, and narration text.
- Both deployment targets share a single static Sierra/SCUMM frontend (`adapters/browser/web/`) parameterized by transport: the native server exposes JSON endpoints (`/api/*` + REST routes) backed by a hybrid SQLite store (core entity/relation tables plus generated per-kind and join tables) and hosts the static UI directly, while the static bundle binds the same UI to RacketScript-compiled `core/` + `IndexedDB`.
