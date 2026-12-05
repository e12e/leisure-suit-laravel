# 03. Routing and Middleware

This chapter mirrors `laravel/rust-framework/docs/routing.md`, `middleware.md`, and `urls.md`. Where Laravel for Rust declares explicit routes in `src/routes/web.rs` and `src/routes/api.rs` with middleware groups and a `route!` URL macro, `#lang lsl` derives HTTP routes and middleware tables directly from room declarations, kind definitions, and `Before`/`Check` rules.

## Crosswalk

| Aspect | Laravel for Rust (`laravel/rust-framework`) | Leisure Suit Laravel (`#lang lsl`) |
| --- | --- | --- |
| Route Definitions | `src/routes/web.rs`, `src/routes/api.rs` (Axum `get`, `post`, `put`, `patch`, `delete`) | `is a room at "/..."` + kind pluralization in `dispatch-http-intent` |
| Route Parameters | `Params<u32>`, `{model:slug}` route model binding | `/<room>/<kinds>/:id` (`PUT`/`PATCH`/`DELETE`/`GET`) |
| Middleware | `Authenticate`, `Authorize`, global/`web` groups | `Before` and `Check` rules (`when ...: refuse 401 with "..."`) |
| Route Inspection | Router table / `route!` macro | `artisan route:list`, `(build-sitemap-data state)`, `GET /api/sitemap` |
| Navigation / Links | `redirect`, `route!(concerts::show, id)` | Cardinal exits (`north`/`south`/`east`/`west`) and `travel` verb (`map.js`) |

## Rooms as URL Routes

Each room maps to a top-level URL path:

```text
<RoomName> is a room at "/<slug>".
```

When `at "/..."` is omitted, `core/lsl-compiler.rkt` defaults the route to `"/"` plus the normalized room ID.

`(dispatch-http-intent state method path [payload])` in `core/rulebooks.rkt` translates HTTP requests into action sequences:

1. Matches the first path segment against room routes or room IDs and executes `(action 'go room-id #f base-payload)` first. If a `Before` or `Check` rule refuses room entry, the request fails immediately (for example, HTTP `401`) before reading or mutating resources.
2. Maps the remaining segments:
   - `GET /<room>` -> `look` (returns room scene and visible entities).
   - `GET /<room>/<kinds>` -> `look <kind>` (returns records of that kind).
   - `POST /<room>/<kinds>` -> `create <kind>` (or `order <kind>` if the world defines `order` rules for that kind and no `create` rules).
   - `GET /<room>/<kinds>/<id>` -> `examine <id>`.
   - `PUT|PATCH /<room>/<kinds>/<id>` -> `update <id>`.
   - `DELETE /<room>/<kinds>/<id>` -> `delete <id>`.

Unknown rooms or unknown kinds return `404`; unsupported HTTP methods on a valid route return `405`.

## Cardinal Exits and Quick Travel

Exits between rooms are declared with the four cardinal keywords recognized by `core/lsl-compiler.rkt`: `north`, `south`, `east`, and `west`.

```text
Contact Rolodex is east of Networking Lobby.
```

`core/lsl-compiler.rkt` automatically wires the opposite exit (`east` <-> `west`, `north` <-> `south`).

Two canonical verbs navigate rooms:

- `go` (`north`, `east`, `enter <room>`): follows a direct exit from the current room (or enters a named destination room).
- `travel` (`travel <room>`, `goto <route>`, `map`): used by Quick Travel in `map.js` and `modes.js`. In `core/actions.rkt`, `carry-out-travel` delegates `travel <room>` through `carry-out-go`, and `rule-matches-action?` matches `Before`/`Check`/`Instead` rules written for `entering`/`go` when `travel` targets a room. Quick Travel therefore enforces every room-entry middleware guard.

## Guards as Middleware

`Before` and `Check` rules act as route and resource middleware:

- Room entry guard: `Check entering CV Studio when the player is not authenticated: refuse 401 with "Badge required for CV Studio.".`
- Resource mutation guard: `Before deleting a Contact when the player is not authenticated: refuse 401 with "Sign in first.".`

Because `dispatch-http-intent` executes `go <room>` before inspecting `<kinds>` or `<id>`, a room guard automatically protects all nested resource endpoints under that room.

## Route Inspection and Sitemaps

`artisan route:list` prints a four-column table (`METHOD`, `URI`, `ROOM/ACTION`, `MIDDLEWARE`) derived from the compiled `world-spec`:

```text
mise run artisan -- --world examples/tiny-linkedin.lsl route:list
```

At runtime, `(build-sitemap-data state)` in `core/actions.rkt` computes a BFS layout of rooms (`x`, `y` normalized between `20` and `80`), exit edges, entity counts, and probes `room-lock-status` (running `Before` + `Check` for `travel <room>`) to populate `locked` and `lockReason` without mutating state. Both `GET /api/sitemap` on the native server and `getSitemap(state)` in `adapters/browser/entry.rkt` return this structure for the Map / Yellow Pages UI (`adapters/browser/web/map.js`).

## Step 3 (Build-Along): Multi-Room Routing and Guards

This complete `#lang lsl` module adds `Contact Rolodex` (`"/rolodex"`), `CV Studio` (`"/cv"`), bidirectional exits, `The Yellow Pages` navigation item, and a `Check entering` middleware guard:

```lsl
#lang lsl

Title is "Tiny LinkedIn".
Intro is "Browse /lobby, /rolodex, and /cv, or consult The Yellow Pages.".

A Contact is a kind of person.
A Contact has a text called name and a text called headline.

Networking Lobby is a room at "/lobby".
The description of Networking Lobby is "A bright atrium with links to /rolodex and /cv.".

Contact Rolodex is a room at "/rolodex".
Contact Rolodex is east of Networking Lobby.
The description of Contact Rolodex is "An indexed directory of developer profiles.".

CV Studio is a room at "/cv".
CV Studio is north of Networking Lobby.
The description of CV Studio is "A portfolio studio displaying engineering roles.".

The Yellow Pages is a thing in Networking Lobby.
The description of The Yellow Pages is "Directory routes: /lobby, /rolodex (east), /cv (north).".

Grace Hopper is a Contact in Contact Rolodex with name "Grace Hopper" and headline "Compiler Pioneer".

The player starts in Networking Lobby.
The player starts not authenticated.

Check entering CV Studio when the player is not authenticated: refuse 401 with "Badge required for CV Studio.".
Instead of using The Yellow Pages: say "Directory routes: /lobby, /rolodex, /cv.".
```
