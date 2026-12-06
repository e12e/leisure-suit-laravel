# Tutorial: Laravel for Rust to Leisure Suit Laravel

This handbook documents *Leisure Suit Laravel* (`#lang lsl`) chapter by chapter alongside its conceptual counterparts in `laravel/rust-framework/docs/`. Every chapter covers the Racket v9.3 runtime, the portable `#lang racket/base` core, the browser RacketScript bundle, and the native or edge adapters, paired with a progressive build-along of a Tiny LinkedIn application.

Every fenced `lsl` code block in these chapters is a standalone `#lang lsl` module verified by `scripts/check_tutorial_snippets.py` against both native Racket (`#lang lsl`) and `racketscript-compiler` (`racks`).

## Chapter Index

| Chapter | Topic | Upstream `laravel/rust-framework/docs/` Reference |
| --- | --- | --- |
| [01. Installation, CLI, and Structure](01-installation.md) | `mise`, `raco`, `artisan`, project layout, first `#lang lsl` module | `installation.md`, `development.md`, `structure.md` |
| [02. Lifecycle and Rulebooks](02-lifecycle-and-rulebooks.md) | `(action verb direct indirect payload)`, 5-phase rulebook pipeline, `Before`/`Check`/`Instead`/`Carry out`/`Report` | `lifecycle.md`, `handlers.md` |
| [03. Routing and Middleware](03-routing-and-middleware.md) | Rooms (`at "/..."`), cardinal exits, `dispatch-http-intent`, `refuse 401` guards, `route:list`, sitemaps | `routing.md`, `middleware.md`, `urls.md` |
| [04. Models, Database, and Search](04-models-database-and-search.md) | `Kind`, `has`, `relates`, SQLite migrations, FTS5 (`lsl_search_fts`), portable `core/search.rkt` | `models.md`, `model-relationships.md`, `migrations.md`, `search.md` |
| [05. Frontend Modes and Graphics](05-frontend-modes-and-graphics.md) | RacketScript ES6 bundle (`entry.rkt`), `Adventure` / `Browse Site` / `Wizard`, SVG map, Canvas 2D SCI stage | `inertia.md`, `views.md`, `templates.md` |
| [06. Authentication and Deployment](06-authentication-and-deployment.md) | World `authenticated` flag, Cloudflare Workers + D1 Passkeys (`@simplewebauthn/server`), GitHub Pages vs. Edge deploy | `authentication.md`, `authorization.md`, `deployment.md` |
| [07. Testing and Verification Gates](07-testing.md) | `rackunit`, `racks`, Node 24 smoke tests, offline D1/WebAuthn suite, hygiene, asset, and snippet gates | `testing.md` |
| [08. Step-by-Step Build: RSS Reader](08-rss-reader.md) | Complete progressive build of `examples/rss-reader.lsl` (`Feed`/`Article`, `FeedItem`, `/inbox`/`/feeds`/`/saved`, `401` Reader Pass guards) | `examples/rss-reader.lsl` |

## Concept Crosswalk: Laravel for Rust vs. Leisure Suit Laravel

This crosswalk mirrors the structure of `laravel/rust-framework/docs/documentation.md` and maps each Rust/Tokio/Axum/SQLx concept to its equivalent in `leisure-suit-laravel`.

| Concept | Laravel for Rust (`laravel/rust-framework`) | Leisure Suit Laravel (`#lang lsl`) |
| --- | --- | --- |
| Runtime and Compiler | Tokio async runtime + `rustc` native binary | Racket v9.3 CS + RacketScript (`racks`) to ES6 JS |
| Application Bootstrap | `Application::configure().with_routing(...).run()` in `src/app.rs` | `#lang lsl` (`lang/reader.rkt` -> `core/lsl-compiler.rkt`) -> `world-spec` + `(make-world-state)` |
| Project CLI | `laravel new --rust`, `laravel migrate` | `mise run artisan -- [--world file.lsl] <route:list\|migrate\|tinker\|serve>` |
| Directory Layout | `crates/`, `src/routes/{web,api}.rs`, `database/migrations/`, `resources/views/` | `lang/`, `core/`, `examples/`, `adapters/{cli,server,browser,ai,edge}/`, `scripts/`, `tests/` |
| HTTP Routing | `src/routes/web.rs` and `src/routes/api.rs` (Axum) | `is a room at "/..."` + `(dispatch-http-intent state method path payload)` |
| Route Parameters | Typed `Params<u32>`, enum params, `{model:slug}` binding | Room route + pluralized kind + item ID (`/<room>/<kinds>/:id`) |
| Route Inspection and URLs | `route!` macro, route registration | `artisan route:list`, `(build-sitemap-data state)`, `GET /api/sitemap`, `travel` verb |
| Request and Handler Dispatch | Async Axum handlers, `Inject<T>`, `#[laravel::input]` | Canonical `(action verb direct indirect payload)` shared across parser, HTTP, SCUMM, and AI/voice |
| Middleware and Guards | Global + `web`/`api` groups, `Authenticate`, `Authorize` | `Before` and `Check` rules (`when ...: refuse 401 with "..."`) |
| Domain Models | `#[model] pub struct` with SQLx-checked fields | `A <Kind> is a kind of <Parent\|content>.` + `has [unique] a <text\|number\|boolean\|email\|url\|slug\|date\|markdown> called <prop>` |
| Relationships | `#[belongs_to]`, `#[has_many]`, explicit `.with()` eager loading | `<Rel> relates <one\|various> <Kind1> to <one\|various> <Kind2>.` |
| Schema Migrations | Forward-only `laravel::db::migrations!(...)` compiled into binary | `(migrate-world-db! conn spec)` creating `lsl_meta`, `lsl_entities`, `lsl_relations`, per-kind tables, `lsl_search_fts` |
| Full-Text Search | `laravel::db` scoped queries and `db::query!` macro | Portable `core/search.rkt` (`search-world`) merged with SQLite FTS5 `bm25(...)` on `GET /api/search` |
| Frontend and Views | Inertia.js (`inertia::render`, `share`) + MiniJinja + Vite | `adapters/browser/entry.rkt` -> `dist/js-entry.js`, `modes/` (`Adventure` / `Browse Site` / `Wizard`), `verbs.js`, `reader-modal.js`, `map.js`, `stage/` |
| Authentication and AuthZ | Session `User` model + Policy traits / `Authorize` gates | In-world `authenticated` flag + Cloudflare Workers `@simplewebauthn/server` Passkeys + D1 `sites` / `site_records` / `site_relations` / `site_revisions` |
| Deployment | `cargo build --release` single binary / Laravel Cloud | Static GitHub Pages (`dist/` + `IndexedDB`) or Cloudflare Workers + D1 (`adapters/edge/cloudflare/wrangler.toml`) |
| Automated Testing | `#[laravel::test]` with in-memory `Application` client | `raco test tests/`, `check_racks.rkt`, `mise run test-unit`, `mise run test-gherkin`, Node 24 smoke + `test_edge_worker.mjs`, Python hygiene/asset/snippet checks |

## Build-Along Application: Tiny LinkedIn

Chapters 01 through 07 construct a minimal working copy of `examples/tiny-linkedin.lsl` one layer at a time:

1. Chapter 01 defines the initial world skeleton (`Networking Lobby` at `"/lobby"`).
2. Chapter 02 adds the `Contact` kind and five-phase rulebooks (`Before`, `Carry out`, `Report`).
3. Chapter 03 adds `Contact Rolodex` (`"/rolodex"`), `CV Studio` (`"/cv"`), cardinal exits, `The Yellow Pages`, and a `Check entering` guard.
4. Chapter 04 adds `WebPage`, `Experience`, `Connection`, and `Endorsement` with seeded instances for SQLite migration and FTS5 search.
5. Chapter 05 adds room `backdrop` stems (`"lobby.svg"`, `"rolodex.svg"`, `"cv.svg"`) and percentage-based `hotspot` rectangles.
6. Chapter 06 adds `The Member Badge`, `authenticated` session gating, and protected write rules matching the Edge Passkey boundary.
7. Chapter 07 consolidates the full build-along world alongside the repository verification commands.

## Additional Showcase Tutorial: RSS Reader

Chapter 08 ([08. Step-by-Step Build: RSS Reader](08-rss-reader.md)) walks through authoring `examples/rss-reader.lsl` (`rss-reader`) from scratch in `#lang lsl`, covering `kind of content`, `unique url` / `unique slug` validation, `FeedItem` relations, Browse-first metadata, `[[wikilinks]]`, `401` `Reader Pass` guards, and ADR 0017 zero-special-case registration.

## Prerequisites and Quick Verification

```text
mise run check-tools
mise run setup-pkg
mise run test
python3 scripts/check_tutorial_snippets.py
```

All commands above run from the repository root. See [01. Installation, CLI, and Structure](01-installation.md) for toolchain installation details.
