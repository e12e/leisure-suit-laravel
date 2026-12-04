# 01. Installation, CLI, and Structure

This chapter mirrors `laravel/rust-framework/docs/installation.md`, `development.md`, and `structure.md`. It covers local toolchain setup, package linking, repository directory layout, the `artisan` CLI, and the initial `#lang lsl` world module.

## Crosswalk

| Aspect | Laravel for Rust (`laravel/rust-framework`) | Leisure Suit Laravel (`#lang lsl`) |
| --- | --- | --- |
| Toolchain Manager | `rustup` (Rust >= 1.99), Node.js LTS, Git | `mise` (Python 3 + Node 24), Racket v9.3 CS, `raco` |
| Project Scaffolding | `laravel new <app> --rust` | `info.rkt` (`collection "lsl"`) + `mise run setup-pkg` |
| App Entrypoint | `src/app.rs` (`main() -> ExitCode`) | Any `.lsl` file starting with `#lang lsl` |
| Dev CLI | `laravel dev`, `laravel migrate`, `laravel test` | `mise run artisan`, `mise run serve`, `mise run test` |
| Directory Root | `crates/`, `src/routes/`, `database/migrations/`, `resources/views/` | `lang/`, `core/`, `adapters/`, `examples/`, `scripts/`, `tests/` |

## Prerequisites and Toolchain

Required runtimes:

- **Racket v9.3 CS** (`racket` and `raco`).
- **Racket packages:** `anaphoric` (installed from `https://github.com/SuzanneSoy/anaphoric.git`), `brag`, `ollama`, and `racketscript-compiler`.
- **Node.js 24** and **Python 3** (configured via `mise.toml`).
- **Optional local voice/AI tools:** `whisper-cli`, `ffmpeg`, `ollama`, and macOS `say` (only needed for voice/AI smoke tasks in `adapters/ai/`).

Install Racket user packages and link the repository as the `lsl` collection:

```text
"/Applications/Racket v9.3/bin/raco" pkg install --auto --batch --name anaphoric https://github.com/SuzanneSoy/anaphoric.git
"/Applications/Racket v9.3/bin/raco" pkg install --auto --batch brag ollama racketscript-compiler
mise run setup-pkg
```

On Linux or CI runners where `racket` and `raco` are on `PATH` (as configured in `.github/workflows/ci.yml`), run `raco pkg install --link --auto --batch --name leisure-suit-laravel .` directly. Verify the installation with `mise run check-tools`.

## Project Structure

The codebase enforces a strict boundary between portable domain logic (`core/`, `lang/`) and host-specific I/O (`adapters/`):

| Path | Responsibility | Compilation Target |
| --- | --- | --- |
| `info.rkt` | Declares collection `"lsl"` and dependencies (`base`, `brag`, `ollama`, `db-lib`, `web-server-lib`) | Racket package metadata |
| `lang/` | `reader.rkt`, `lexer.rkt`, `grammar.rkt`, `expander.rkt` compiling `#lang lsl` to `world-spec` | Phase 1 `brag`; Phase 0 `#lang racket/base` |
| `core/` | Pure `#lang racket/base` IR and engine (`world.rkt`, `actions.rkt`, `rulebooks.rkt`, `parser.rkt`, `search.rkt`) | Racket v9.3 CS + RacketScript ES6 JS |
| `examples/` | Complete `#lang lsl` worlds (`leftys-crud-bar.lsl`, `blog-wiki.lsl`, `tiny-linkedin.lsl`) | Both Racket and RacketScript |
| `adapters/cli/artisan.rkt` | CLI commands: `route:list`, `migrate`, `tinker`, `serve` with `--world <file.lsl>` | Native Racket |
| `adapters/server/` | SQLite persistence + FTS5 (`db.rkt`), HTTP API (`http.rkt`), server entrypoint (`main.rkt`) | Native Racket |
| `adapters/browser/` | `entry.rkt` (`#lang racketscript/base`) and static web UI under `adapters/browser/web/` | RacketScript ES6 JS + Browser |
| `adapters/edge/cloudflare/` | Cloudflare Worker + D1 passkey auth and multi-tenant site API (`schema.sql`, `src/worker.js`) | Cloudflare Workers + Node 24 |
| `adapters/ai/` | Optional `whisper.cpp`, `ollama`, and `say` translator pipeline | Native Racket |
| `scripts/` | Build, smoke, hygiene, asset budget, and tutorial snippet verification scripts | Python 3, Racket, Node 24 |
| `tests/` | `rackunit` test suites (`test-*.rkt`) and Canvas stage smoke test (`test-stage-smoke.mjs`) | Racket + Node 24 |
| `docs/adr/` | Architecture Decision Records (`0001` through `0007`) | Markdown |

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

Every `#lang lsl` file begins with `#lang lsl`, ends each declaration with a period (`.`), uses `#` for comments, and exports `world-spec` and `(make-world-state)` via `lang/expander.rkt`.

Create a minimal world with a title, intro, one room, and the player's starting location:

```lsl
#lang lsl

Title is "Tiny LinkedIn".
Intro is "Welcome to Tiny LinkedIn. Inspect /lobby or consult The Yellow Pages.".

Networking Lobby is a room at "/lobby".
The description of Networking Lobby is "A bright atrium with a directory board.".

The player starts in Networking Lobby.
```

Notes on lexer constraints in `lang/lexer.rkt`:

- Multi-word identifiers work when none of the words are reserved keywords (`of`, `at`, `in`, `to`, `on`, `with`, `and`, `is`, `the`, `a`, `an`). If a name contains a reserved word, hyphenate it (for example, `The Table-of-Contents`).
- If a room declaration omits `at "/..."`, `lang/expander.rkt` derives `"/<room-id>"` automatically.

Verify compilation under both native Racket and RacketScript, or inspect derived routes:

```text
racket scripts/check_racks.rkt examples/tiny-linkedin.lsl
mise run artisan -- --world examples/tiny-linkedin.lsl route:list
```
