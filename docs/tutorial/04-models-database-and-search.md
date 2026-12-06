# 04. Models, Database, and Search

This chapter maps standard PHP Laravel (`laravel.com/docs/eloquent`, `eloquent-relationships`, `migrations`, and `scout`) to `#lang lsl`. PHP Laravel pairs Eloquent `Model` classes (`$fillable`, `belongsTo`, `hasMany`) with schema builder migrations (`php artisan migrate`) and Laravel Scout full-text queries. *Leisure Suit Laravel* declares `Kind` hierarchies, typed `has` properties, and `relates` cardinalities directly in `#lang lsl`, compiling them to pure portable structs in `core/world.rkt` and SQLite + FTS5 tables in `adapters/server/db.rkt`.

## Crosswalk

| Aspect | PHP Laravel (`laravel.com/docs`) | Leisure Suit Laravel (`#lang lsl`) |
| --- | --- | --- |
| Models and Types | Eloquent `Model` + casts (`string`, `integer`, `boolean`, `date`) | `A <Kind> is a kind of <Parent>.` + `has [required\|unique] a <text\|number\|boolean\|email\|url\|slug\|date\|markdown> called <prop>` |
| Relationships | `belongsTo()`, `hasMany()`, eager `.with()` loading | `<Rel> relates <one\|various> <K1> to <one\|various> <K2>.` |
| Schema Migrations | `Schema::create(...)` + `php artisan migrate` | `migrate-world-db!` (`lsl_meta`, `lsl_entities`, `lsl_relations`, kind/join tables, `lsl_search_fts`) |
| Full-Text Search | Laravel Scout (`Model::search(...)`) / `whereFullText` | Portable `core/search.rkt` (`search-world`) + SQLite FTS5 (`GET /api/search`) |

## Defining Kinds and Typed Properties

`core/lsl-compiler.rkt` registers five built-in root kinds automatically:

- `thing` (root kind; instances are portable by default)
- `person` (subkind of `thing`; non-portable by default)
- `scenery` (subkind of `thing`; non-portable by default)
- `content` (subkind of `thing`; inherits `thing` portability unless overridden, separated from fixtures in Browse/Reader views and supporting Markdown + `[[wikilinks]]` + backlinks)
- `map` (subkind of `thing`; interactive route index rendered by `map.js`)

Custom kinds extend any declared kind and declare typed properties with `has` (using `required` for non-empty presence and/or `unique` to enforce uniqueness across records with HTTP `422` in core actions or `409` on Edge version/slug conflicts):

```text
A Contact is a kind of person.
A Contact has a required text called name and an email called email.
A WikiArticle is a kind of content.
A WikiArticle has a required text called title and a unique slug called slug and a markdown called body.
An Experience is a kind of thing.
An Experience has a text called role and a number called years.
```

Valid property types in `core/lsl-compiler.rkt` and `core/validation.rkt` are `text`, `number`, `boolean`, `email`, `url` (must start with `http://` or `https://`), `slug` (`[a-z0-9-]` with no leading/trailing `-`), `date` (`YYYY-MM-DD`), and `markdown` (`\n` escapes for multi-line literals inside double-quoted strings). Both `core/lsl-compiler.rkt` (compile time) and `core/validation.rkt` (runtime create/update) enforce declared property names, formats, and uniqueness, returning HTTP `422` on validation failures.

## Relations and Explicit Cardinality

Relations declare directional or many-to-many links between two kinds:

```text
Connection relates various Contacts to various Contacts.
Endorsement relates one Contact to various Experiences.
```

`core/lsl-compiler.rkt` singularizes plural kind tokens automatically and records `one-to-one`, `one-to-many`, `many-to-one`, or `many-to-many` in `world-spec-relations`. In `core/world.rkt`, `(world-relate state rel-name from-id to-id)` enforces cardinality at runtime, replacing prior links on `one` sides and deduplicating links on `various` sides.

## SQLite Schema Migrations

`adapters/server/db.rkt` translates a `world-spec` into an idempotent SQLite schema via `(migrate-world-db! conn spec #:fresh? ...)` or `artisan migrate [--db path] [--fresh]`:

- `lsl_meta`: world metadata, current room, player flags, and turn counter.
- `lsl_entities`: unified entity table (`id`, `kind`, `name`, `room_id`, `owner_id`, `description`, `portable`, `props_json`).
- `lsl_relations`: unified edge table (`rel_name`, `from_id`, `to_id`).
- Per-kind tables (`kind->sql-table-name`, generating pluralized sanitized names such as `contacts` and `experiences`, adding `kind_` only on SQL reserved-word or `lsl_*` core-table collisions such as `kind_groups`) and per-relation join tables (`relation->sql-table-name`, generating `<name>_relations` such as `connection_relations` and `endorsement_relations`, adding `rel_` only on collision).
- `lsl_search_fts`: SQLite FTS5 virtual table (`entity_id`, `kind`, `name`, `room_id`, `body`, `tokenize='unicode61'`), skipped gracefully if the SQLite build omits FTS5.

Every `(save-world-state! conn state)` runs inside `call-with-transaction`, refreshing entities, relations, and `lsl_search_fts` atomically.

## Hybrid Search: SQLite FTS5 and Portable `core/search.rkt`

Search works identically in both browser and native server deployments:

1. **Portable core (`core/search.rkt`):** `(search-world state query-string [kind-filter #f])` runs in pure `#lang racket/base` (both Racket and RacketScript JS). It splits the query into lowercase terms, requires every term to match across `title`, `id`, `kind`, `room`, `props`, or `description`, ranks matches by field weight (`title > id > kind > room > props > description`), and returns sorted `(search-hit id kind title room-id score snippet)` structs.
2. **Native HTTP + FTS5 (`adapters/server/http.rkt`):** `GET /api/search?q=<query>[&kind=<kind>]` queries `search-world-db` (using FTS5 `bm25(...)` and `snippet(...)` with prefix `tok*` queries, falling back to `LIKE` if FTS5 is absent) and merges any additional infix hits from `(search-world ...)` without duplicate entity IDs.

## Step 4 (Build-Along): Tiny LinkedIn Schema, Relations, and Search

This complete `#lang lsl` module declares `Contact`, `WebPage`, and `Experience`, defines `Connection` and `Endorsement` relations, and seeds instances ready for `artisan migrate` and `GET /api/search?q=compiler`:

```lsl
#lang lsl

Title is "Tiny LinkedIn".
Intro is "Search /lobby, /rolodex, and /cv for contacts, webpages, and experiences.".

A Contact is a kind of person.
A Contact has a text called name and a text called headline and a text called company and a text called website and a text called email.

A WebPage is a kind of thing.
A WebPage has a text called title and a text called url and a text called summary.

An Experience is a kind of thing.
An Experience has a text called role and a text called company and a number called years and a text called skills.

Connection relates various Contacts to various Contacts.
Endorsement relates one Contact to various Experiences.

Networking Lobby is a room at "/lobby".
The description of Networking Lobby is "A bright atrium with links to /rolodex and /cv.".

Contact Rolodex is a room at "/rolodex".
Contact Rolodex is east of Networking Lobby.
The description of Contact Rolodex is "An indexed directory of developer profiles.".

CV Studio is a room at "/cv".
CV Studio is north of Networking Lobby.
The description of CV Studio is "A portfolio studio displaying engineering roles.".

Grace Hopper is a Contact in Networking Lobby with name "Grace Hopper" and headline "Compiler Pioneer" and company "Cobol Works" and website "https://hopper.example.org" and email "grace@hopper.example.org".
Racket Manifesto is a WebPage in Networking Lobby with title "Racket Language Workbench" and url "https://racket-lang.org" and summary "Macro-extensible compiler toolkit targeting native CS and WASM.".
Compiler Lead is an Experience in CV Studio with role "Staff Compiler Engineer" and company "RacketScript Labs" and years 6 and skills "Racket, Compiler, WASM, AST".

The player starts in Networking Lobby.
The player starts authenticated.
```

Run migrations and inspect the generated SQLite tables:

```text
mise run artisan -- --world examples/tiny-linkedin.lsl migrate --db lsl-world.sqlite --fresh
mise run artisan -- --world examples/tiny-linkedin.lsl tinker --db lsl-world.sqlite --eval "search compiler"
```
