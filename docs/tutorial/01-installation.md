# 01. Installation, CLI, and Structure

This chapter maps standard PHP Laravel (`laravel.com/docs/installation`, `artisan`, and directory structure) to `#lang lsl`. It covers local toolchain setup, package linking, repository directory layout, the `artisan` CLI, and the initial `#lang lsl` world module.

## Crosswalk

| Aspect | PHP Laravel (`laravel.com/docs`) | Leisure Suit Laravel (`#lang lsl`) |
| --- | --- | --- |
| Toolchain Manager | PHP 8.x, Composer, Node.js, Git | `mise` (Python 3 + Node 24), Racket v9.3 CS, `raco` |
| Project Scaffolding | `laravel new <app>` / `composer create-project` | `info.rkt` (`collection "lsl"`) + `mise run setup-pkg` |
| App Entrypoint | `bootstrap/app.php` + `public/index.php` | Any `.lsl` file starting with `#lang lsl` |
| Dev CLI | `php artisan serve`, `php artisan migrate`, `php artisan test` | `mise run artisan`, `mise run serve`, `mise run test` |
| Directory Root | `app/`, `routes/`, `database/migrations/`, `resources/views/` | `lang/`, `core/`, `adapters/`, `examples/`, `scripts/`, `tests/` |

## Prerequisites and Toolchain

Required runtimes:

- **Racket v9.3 CS** (`racket` and `raco`).
- **Racket packages:** `anaphoric` (installed from `https://github.com/SuzanneSoy/anaphoric.git`), `ollama`, and `racketscript-compiler`.
- **Node.js 24** and **Python 3** (configured via `mise.toml`).
- **Optional local voice/AI tools:** `whisper-cli`, `ffmpeg`, `ollama`, and macOS `say` (only needed for voice/AI smoke tasks in `adapters/ai/`).

Install Racket user packages and link the repository as the `lsl` collection:

```text
"/Applications/Racket v9.3/bin/raco" pkg install --auto --batch --name anaphoric https://github.com/SuzanneSoy/anaphoric.git
"/Applications/Racket v9.3/bin/raco" pkg install --auto --batch ollama racketscript-compiler
mise run setup-pkg
```

On Linux or CI runners where `racket` and `raco` are on `PATH` (as configured in `.github/workflows/ci.yml`), run `raco pkg install --link --auto --batch --name leisure-suit-laravel .` directly. `mise.toml` routes Racket commands through `scripts/run-racket.mjs`, so `mise run check-tools`, `mise run test`, `mise run serve`, and `mise run shop` work uniformly on Linux, containers, and macOS. Verify your setup with `mise run check-tools`.

## Project Structure

The codebase enforces a strict boundary between portable domain logic (`core/`, `lang/`) and host-specific I/O (`adapters/`):

| Path | Responsibility | Compilation Target |
| --- | --- | --- |
| `info.rkt` | Declares collection `"lsl"` and dependencies (`base`, `ollama`, `db-lib`, `web-server-lib`) | Racket package metadata |
| `lang/` | `reader.rkt` delegating `#lang lsl` reading to `core/lsl-compiler.rkt` | Macro-time & `#lang racket/base` |
| `core/` | Pure `#lang racket/base` compiler, IR, and engine (`lsl-compiler.rkt`, `world.rkt`, `actions.rkt`, `rulebooks.rkt`, `validation.rkt`, `effects.rkt`, `format.rkt`, `strings.rkt`, `parser.rkt`, `search.rkt`, `tracker.rkt`) | Racket v9.3 CS + RacketScript ES6 JS |
| `examples/` | Complete `#lang lsl` worlds (`leftys-crud-bar.lsl`, `blog-wiki.lsl`, `tiny-linkedin.lsl`, `oregon-trail.lsl`, `where-in-the-world-is-larry.lsl`, `rss-reader.lsl`, `chirper.lsl`, `client-homepage.lsl`, `webapp-tutorial.lsl`, `nsfw-catalog.lsl`, `corporate-wiki.lsl`) | Both Racket and RacketScript |
| `adapters/cli/artisan.rkt` | CLI commands: `route:list`, `migrate`, `tinker`, `serve` with `--world <file.lsl>` | Native Racket |
| `adapters/server/` | SQLite persistence + FTS5 (`db.rkt`), HTTP API (`http.rkt`), server entrypoint (`main.rkt`) | Native Racket |
| `adapters/browser/` | `entry.rkt` (`#lang racketscript/base`) and modular web UI (`web/{stage,auth,modes,styles}/`) | RacketScript ES6 JS + Browser |
| `adapters/edge/cloudflare/` | Cloudflare Worker + D1 passkey auth, R2 assets, normalized site records/revisions, BYOK deployers, and MCP (`schema.sql`, `src/edge/*`, `src/mcp/*`, `src/worker.js`) | Cloudflare Workers + Node 24 |
| `adapters/ai/` | Optional `whisper.cpp`, `ollama`, and `say` translator pipeline | Native Racket |
| `scripts/` | Build, portable Racket launcher (`run-racket.mjs`), smoke, hygiene, asset budget, and tutorial snippet scripts | Racket, Node 24 |
| `tests/` | `rackunit` suites (`test-*.rkt`), Node unit specs (`tests/unit/*.test.mjs`), Gherkin E2E specs (`tests/features/*.feature`), and stage smoke (`test-stage-smoke.mjs`) | Racket + Node 24 |
| `docs/adr/` | Architecture Decision Records (`0001` through `0017`) and [Self-Hosting Guide](../SELF_HOSTING.md) | Markdown |

Rule from `AGENTS.md`: `core/` and `lang/` Phase 0 runtime code must stay strictly `#lang racket/base` portable. Never import `ffi/unsafe`, threads, `db`, or `racket/web-server` into `core/`.

## Development CLI: `artisan`

`adapters/cli/artisan.rkt` provides four subcommands mirroring Laravel's `artisan` CLI. Every subcommand accepts `--world <file.lsl>` (or `--world=<file.lsl>`), defaulting to `examples/leftys-crud-bar.lsl`:

| Command | Purpose | Key Options |
| --- | --- | --- |
| `route:list` | Prints derived HTTP method, URI, room/action, and `Before`/`Check` middleware columns | `--world <file.lsl>` |
| `migrate` | Creates SQLite schema (`lsl_meta`, `lsl_entities`, `lsl_relations`, `lsl_search_fts`) and seeds initial state | `--db <path>`, `--fresh` |
| `tinker` | Interactive REPL or single-command evaluator persisting turns to SQLite | `--db <path>`, `--eval <cmd>` |
| `serve` | Starts the native Racket HTTP + SQLite server | `--port <num>`, `--db <path>` |

Example commands using `mise`:

```text
mise run artisan -- --world examples/tiny-linkedin.lsl route:list
mise run artisan -- --world examples/tiny-linkedin.lsl migrate --db lsl-world.sqlite --fresh
mise run artisan -- --world examples/tiny-linkedin.lsl tinker --db lsl-world.sqlite --eval "look"
mise run artisan -- --world examples/tiny-linkedin.lsl serve --port 8080 --db lsl-world.sqlite
```

## Step 1 (Build-Along): Minimal Tiny LinkedIn World

Every `#lang lsl` file begins with `#lang lsl`, ends each declaration with a period (`.`), uses `#` for comments, and exports `world-spec`, `make-world-state`, and `lsl-source-code` via `lang/reader.rkt` and `core/lsl-compiler.rkt`.

Create a minimal world with a title, intro, one room, and the player's starting location:

```lsl
#lang lsl

Title is "Tiny LinkedIn".
Intro is "Welcome to Tiny LinkedIn. Inspect /lobby or consult The Yellow Pages.".

Networking Lobby is a room at "/lobby".
The description of Networking Lobby is "A bright atrium with a directory board.".

The player starts in Networking Lobby.
```

Notes on parser constraints in `core/lsl-compiler.rkt`:

- Multi-word identifiers work when none of the words are reserved keywords (`of`, `at`, `in`, `to`, `on`, `with`, `and`, `is`, `the`, `a`, `an`). If a name contains a reserved word, hyphenate it (for example, `The Table-of-Contents`).
- If a room declaration omits `at "/..."`, `core/lsl-compiler.rkt` derives `"/<room-id>"` automatically.

Verify compilation under both native Racket and RacketScript, or inspect derived routes:

```text
racket scripts/check_racks.rkt examples/tiny-linkedin.lsl
mise run artisan -- --world examples/tiny-linkedin.lsl route:list
```
