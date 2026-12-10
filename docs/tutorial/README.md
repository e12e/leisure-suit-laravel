# Tutorial: PHP Laravel to Leisure Suit Laravel

This handbook documents *Leisure Suit Laravel* (`#lang lsl`) chapter by chapter alongside its conceptual counterparts in standard PHP Laravel (`laravel.com/docs` and the official Laravel Bootcamp). Chapters 01 through 07 cover the Racket v9.3 runtime, the portable `#lang racket/base` core, the browser RacketScript bundle, and the native or edge adapters alongside a progressive Tiny LinkedIn build-along. Chapters 08 and 09 walk step by step through two complete applications (RSS Reader and *Chirper*), Chapter 10 covers interactive blog/wiki comment threads and RSS feeds, and Chapter 11 documents scaling `#lang lsl` + Zope TAL/METAL to a 1,008,768-SKU SQLite storefront (`nsfw-lsl`, derived from [`e12e/open-letter-web-devs`](https://github.com/e12e/open-letter-web-devs)).

Every fenced `lsl` code block in these chapters is a standalone `#lang lsl` module verified by `scripts/check-tutorial-snippets.rkt` against both native Racket (`#lang lsl`) and `racketscript-compiler` (`racks`). For deploying outside our demo infrastructure (static hosts, Linux VPS, Docker, or your own Cloudflare account), see [docs/SELF_HOSTING.md](../SELF_HOSTING.md).

## Chapter Index

| Chapter | Topic | PHP Laravel Reference |
| --- | --- | --- |
| [00. Quickstart: Minimal Blog and Wiki](00-quickstart-wiki.md) | 20-line Browse-first wiki via `Include "wiki"`, `Default mode is "browse"`, `[[wikilinks]]`, zero game boilerplate | Quickstart / Routing + Views |
| [01. Installation, CLI, and Structure](01-installation.md) | `mise`, `raco`, `artisan`, project layout, first `#lang lsl` module | Installation, Directory Structure, Artisan Console |
| [02. Lifecycle and Rulebooks](02-lifecycle-and-rulebooks.md) | `(action verb direct indirect payload)`, 5-phase rulebook pipeline, `Before`/`Check`/`Instead`/`Carry out`/`Report` | Request Lifecycle, Controllers, Form Requests |
| [03. Routing and Middleware](03-routing-and-middleware.md) | Rooms (`at "/..."`), cardinal exits, `dispatch-http-intent`, `refuse 401` guards, `route:list`, sitemaps | Routing (`routes/web.php`), Middleware, URL Generation |
| [04. Models, Database, and Search](04-models-database-and-search.md) | `Kind`, `has`, `relates`, SQLite migrations, FTS5 (`lsl_search_fts`), portable `core/search.rkt` | Eloquent ORM, Relationships, Migrations, Laravel Scout |
| [05. Frontend Modes and Graphics](05-frontend-modes-and-graphics.md) | RacketScript ES6 bundle (`entry.rkt`), `Adventure` / `Browse Site` / `Wizard`, SVG map, Canvas 2D SCI stage | Blade, Inertia (`Inertia::render`), Vite |
| [06. Authentication and Deployment](06-authentication-and-deployment.md) | World `authenticated` flag, Cloudflare Workers + D1 Passkeys (`@simplewebauthn/server`), GitHub Pages vs. Edge deploy | Authentication (Breeze/Sanctum), Authorization (Gates/Policies), Deployment |
| [07. Testing and Verification Gates](07-testing.md) | `rackunit`, `racks`, Node 24 smoke tests, offline D1/WebAuthn suite, hygiene, asset, and snippet gates | Testing (PHPUnit / Pest, `RefreshDatabase`, HTTP Tests) |
| [08. Step-by-Step Build: RSS Reader](08-rss-reader.md) | Complete progressive build of `examples/rss-reader.lsl` (`Feed`/`Article`, `FeedItem`, `/inbox`/`/feeds`/`/saved`, `401` Reader Pass guards) | Resourceful Routes & Policies |
| [09. PHP Laravel Bootcamp Rebuild: Chirper](09-chirper.md) | Step-by-step `#lang lsl` port of the official PHP Laravel *Chirper* tutorial (`Author`/`Chirp`, `Authorship`, `403` owner policies, notifications) | Laravel Bootcamp (*Chirper*) |
| [10. Interactive Blog, Wiki, Comments & RSS](10-interactive-blog-comments-rss.md) | Interactive in-game workshop (`examples/webapp-tutorial.lsl`) plus standalone blog/wiki, `Comment` threads, `/feed.xml`, and `rss-reader` wiring | Interactive Full-Stack Guide |
| [11. High-Performance Zero-JS Storefront (`nsfw-lsl`)](11-nsfw-high-performance-catalog.md) | 1M-SKU zero-JS catalog derived from [`e12e/open-letter-web-devs`](https://github.com/e12e/open-letter-web-devs): Phase-1 TAL/METAL, covering indexes, dual WAL connections, `racket/tcp` wire cache, and `raco exe` packaging | High-Concurrency Catalog & Tuning |

## Concept Crosswalk: PHP Laravel vs. Leisure Suit Laravel

This crosswalk maps each standard PHP Laravel concept to its equivalent in `leisure-suit-laravel`.

| Concept | PHP Laravel (`laravel.com/docs`) | Leisure Suit Laravel (`#lang lsl`) |
| --- | --- | --- |
| Runtime and Compiler | PHP 8.x runtime + Composer | Racket v9.3 CS + RacketScript (`racks`) to ES6 JS |
| Application Bootstrap | `bootstrap/app.php` (`Application::configure()->withRouting(...)`) | `#lang lsl` (`lang/reader.rkt` -> `core/lsl-compiler.rkt`) -> `world-spec` + `(make-world-state)` |
| Project CLI | `laravel new`, `php artisan migrate`, `php artisan serve` | `mise run artisan -- [--world file.lsl] <route:list\|migrate\|tinker\|serve>` |
| Directory Layout | `app/`, `routes/{web,api}.php`, `database/migrations/`, `resources/views/` | `lang/`, `core/`, `examples/`, `adapters/{cli,server,browser,ai,edge}/`, `scripts/`, `tests/` |
| HTTP Routing | `routes/web.php` and `routes/api.php` (`Route::resource`) | `is a room at "/..."` + `(dispatch-http-intent state method path payload)` |
| Route Parameters | Typed route parameters and `{model:slug}` route model binding | Room route + pluralized kind + item ID (`/<room>/<kinds>/:id`) |
| Route Inspection and URLs | `php artisan route:list`, `route(...)` helper | `artisan route:list`, `(build-sitemap-data state)`, `GET /api/sitemap`, `travel` verb |
| Request and Handler Dispatch | `Illuminate\Http\Request`, Form Requests, Controller actions | Canonical `(action verb direct indirect payload)` shared across parser, HTTP, SCUMM, and AI/voice |
| Middleware and Guards | `auth` / `can` middleware and `FormRequest::authorize()` | `Before` and `Check` rules (`when ...: refuse 401\|403 with "..."`) |
| Domain Models | Eloquent `Model` (`$fillable`, casts) + `$request->validate(...)` | `A <Kind> is a kind of <Parent\|content>.` + `has [required\|unique] a <text\|number\|boolean\|email\|url\|slug\|date\|markdown> called <prop>` |
| Relationships | `belongsTo()`, `hasMany()`, eager `.with()` loading | `<Rel> relates <one\|various> <Kind1> to <one\|various> <Kind2>.` |
| Schema Migrations | `Schema::create(...)` + `php artisan migrate` | `(migrate-world-db! conn spec)` creating `lsl_meta`, `lsl_entities`, `lsl_relations`, per-kind tables, `lsl_search_fts` |
| Full-Text Search | Laravel Scout (`Model::search(...)`) / `whereFullText` | Portable `core/search.rkt` (`search-world`) merged with SQLite FTS5 `bm25(...)` on `GET /api/search` |
| Frontend and Views | Blade templates or `Inertia::render(...)` + Vite | `adapters/browser/entry.rkt` -> `dist/js-entry.js`, `modes/` (`Adventure` / `Browse Site` / `Wizard`), `verbs.js`, `reader-modal.js`, `map.js`, `stage/` |
| Authentication and AuthZ | Session `User` model + `Gate` / `Policy` classes | In-world `authenticated` / `owner` flags + Cloudflare Workers `@simplewebauthn/server` Passkeys + D1 `sites` / `site_records` / `site_relations` / `site_revisions` |
| Deployment | `php artisan serve` / Laravel Forge / Laravel Cloud | Static GitHub Pages (`dist/` + `IndexedDB`) or Cloudflare Workers + D1 (`adapters/edge/cloudflare/cloudflare.config.ts`) |
| Automated Testing | PHPUnit / Pest feature tests (`RefreshDatabase`, `$this->actingAs`) | `raco test tests/`, `check_racks.rkt`, `mise run test-unit`, `mise run test-gherkin`, Node 24 smoke + `test_edge_worker.mjs`, Python hygiene/asset/snippet checks |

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

## Official PHP Laravel Bootcamp Rebuild: Chirper

Chapter 09 ([09. PHP Laravel Bootcamp Rebuild: Chirper](09-chirper.md)) ports PHP Laravel's official *Chirper* microblogging tutorial into `examples/chirper.lsl`, demonstrating `Author` (`person`) + `Chirp` (`content`), `Authorship` relations, `required` / `unique` validation, `403` `when the player is not owner` policy guards, Markdown revision history, and `Report` notification hooks.

## Prerequisites and Quick Verification

```text
mise run check-tools
mise run setup-pkg
mise run test
racket scripts/check-tutorial-snippets.rkt
```

All commands above run from the repository root. See [01. Installation, CLI, and Structure](01-installation.md) for toolchain installation details.
