# Leisure Suit Laravel — Implementation Plan

## Goal

Build `#lang lsl`, an Inform-7-inspired natural-language programming system in Racket that compiles a single specification into:
1. A deterministic web application core (routes, models, relations, middleware, SQLite persistence).
2. A browser-runnable ES6 JavaScript bundle via RacketScript combining a Zork-style text parser, a Sierra AGI/SCI-style layered room viewport, and a LucasArts SCUMM-style verb bar.
3. A local voice and LLM interface using `whisper.cpp` for speech input, local Ollama models for constrained natural-language intent mapping, and local TTS for narration.

---

## Planned Repository Structure

```text
leisure-suit-laravel/
├── AGENTS.md
├── LICENSE
├── NOTICE
├── PLAN.md
├── README.md
├── info.rkt
├── mise.toml
├── .github/workflows/
│   ├── ci.yml                # PR & main test + RacketScript + Node smoke gate
│   └── pages.yml             # Static demo build & deploy to GitHub Pages
├── docs/adr/
│   ├── README.md
│   ├── 0001-racket-lang-core-and-portable-ir.md
│   ├── 0002-racketscript-js-over-webracket-wasm.md
│   ├── 0003-whisper-cpp-and-deterministic-core-with-local-llm.md
│   ├── 0004-unified-action-tuple-web-scumm-sierra.md
│   └── 0005-github-pages-static-demo-deployment.md
├── lang/                     # Phase 1: #lang lsl lexer, brag grammar, reader, expander
│   ├── lexer.rkt
│   ├── grammar.rkt
│   ├── reader.rkt
│   └── expander.rkt
├── core/                     # Phase 1: Pure portable subset (Racket + RacketScript)
│   ├── world.rkt             # Kinds, properties, instances, typed relations
│   ├── actions.rkt           # Standard CRUD and adventure verbs
│   ├── rulebooks.rkt         # Before / Check / Instead / Carry out / Report
│   └── parser.rkt            # Deterministic verb/noun resolution
├── adapters/
│   ├── cli/                  # Phase 2: artisan-style CLI (route:list, migrate, tinker, serve)
│   ├── server/               # Phase 2: Native Racket JSON API + static UI host + SQLite
│   ├── browser/              # Phase 2: RacketScript ES6 JS + IndexedDB + shared Sierra/SCUMM UI
│   └── ai/                   # Phase 3: whisper.cpp STT + Ollama intent parser + local TTS
├── examples/
│   └── leftys-crud-bar.lsl   # Reference CRUD web app + adventure game
├── scripts/                  # Browser build, model download, smoke verification helpers
└── tests/                    # rackunit test suites
```

---

## Settled Design Decisions

1. **Package Collection Layout (`info.rkt`):** Use `(define collection "lsl")` so `#lang lsl` resolves directly to `lang/reader.rkt` while keeping top-level `lang/`, `core/`, `adapters/`, `examples/`, and `tests/`.
2. **Laravel Mapping & Syntax Scope:**
   - Map Inform 7 primitives explicitly onto Laravel concepts: Kinds -> Models, Relations -> Eloquent relations, Rooms -> Routes, `Before`/`Check` -> Middleware/Auth guards, `Carry out` -> Controllers, `Report` -> Response/Narration, plus an `artisan`-style CLI (`route:list`, `migrate`, `tinker`, `serve`).
   - Support the five core `#lang lsl` prose families (Kinds/Properties, Relations, Rooms/Exits, Rulebooks, Scene Metadata), explicit HTTP status codes on refusals (e.g. `refuse 401 with "..."`), named auth/flag guards, and optional hotspot coordinates (`The hotspot of The ID Card is at 72, 78 size 14 by 12.`).
3. **Hybrid SQLite Persistence:** `migrate` creates and `adapters/server/db.rkt` maintains both generic state tables (`lsl_meta`, `lsl_entities`, `lsl_relations`) for lossless world-state round-trips and generated typed per-kind SQL tables (e.g. `drinks`, `guests`) plus relation join tables (e.g. `tab_relations`) kept in sync transactionally.
4. **Unified Static Frontend Architecture:** The native Racket server serves JSON REST/action endpoints (`/bar`, `/bar/drinks`, `/api/action`, `/api/intent`, `/api/voice`, `/api/reset`) and hosts the exact same static Sierra AGI/SCI + SCUMM + Parser frontend files configured to talk to `/api/*`. The static GitHub Pages bundle (`dist/`) runs those same frontend files against a local transport backed by RacketScript-compiled `core/` + `IndexedDB`.
5. **Offline-Capable AI Testing:** `adapters/ai/` (`whisper-cli` STT, `Bogdanp/racket-ollama` strict JSON-schema intent parser defaulting to `qwen3:4b` via `LSL_OLLAMA_MODEL`, and pluggable `/usr/bin/say` TTS) uses injectable runners so all CI `rackunit` tests run deterministically without downloading models or running daemons, paired with `mise` helper tasks for local model download and live voice testing.
6. **Incremental Delivery via Small Squash-Merged PRs:** Each vertical slice lands on a short-lived branch, passes `.github/workflows/ci.yml`, and is squash-merged into `main` so git history documents the system feature by feature.

---

## 15-PR Vertical Roadmap

| PR | Branch | Scope & Deliverables | Acceptance Gate |
| --- | --- | --- | --- |
| 1 | `chore/ci-and-pr-roadmap` | Origin/inspiration docs in `README.md`, 15-PR roadmap in `PLAN.md`, ADR 0004/0005 clarifications, `collection "lsl"` in `info.rkt`, `.env` loading + `setup-pkg` in `mise.toml`, `tests/test-bootstrap.rkt`, `.github/workflows/ci.yml` | `raco test tests/` passes in CI |
| 2 | `feat/core-world` | Pure RacketScript-portable `core/world.rkt` (IR structs `prop-def`/`kind-def`/`relation-def`/`hotspot-def`/`room-def`/`thing-inst`/`rule-def`/`world-spec`/`world-state`, kind inheritance, typed property validation, relation cardinality, cascading delete, JSON-safe state serialization) + `tests/test-world.rkt` | `raco test tests/` + `racks` compiles `core/world.rkt` |
| 3 | `feat/core-rulebooks` | `core/actions.rkt` + `core/rulebooks.rkt` (unified `(verb direct indirect payload)` tuple, 5-phase `Before`/`Check`/`Instead`/`Carry out`/`Report` evaluation, HTTP route dispatcher `dispatch-http-intent`) + `tests/test-rulebooks.rkt` | `raco test tests/` + `racks` compiles `core/rulebooks.rkt` |
| 4 | `feat/core-parser` | `core/parser.rkt` (deterministic verb/noun/preposition/quoted-arg parser, ambiguity detection, `valid-vocabulary`) + `tests/test-parser.rkt` | `raco test tests/` + `racks` compiles `core/parser.rkt` |
| 5 | `feat/lang-lsl-grammar` | `lang/lexer.rkt` + `lang/grammar.rkt` (`brag/support` tokenizer + `#lang brag` LALR(1)-clean grammar for all 5 prose families, explicit HTTP status refusals, and hotspot coordinates) + `tests/test-grammar.rkt` | `raco test tests/` |
| 6 | `feat/lang-lsl-expander` | `lang/reader.rkt` + `lang/expander.rkt` (compile-time lowering with zero `brag` runtime dependency) + `examples/leftys-crud-bar.lsl` + `tests/test-lang.rkt` | `raco test tests/` + `racks` compiles `examples/leftys-crud-bar.lsl` |
| 7 | `feat/sqlite-hybrid-store` | `adapters/server/db.rkt` (`lsl_meta`/`lsl_entities`/`lsl_relations` + generated typed per-kind tables e.g. `drinks`/`guests` + join tables e.g. `tab_relations`, transactional sync) + `tests/test-db.rkt` + `db-lib` in `info.rkt` | `raco test tests/` (`:memory:` SQLite typed & join tables) |
| 8 | `feat/artisan-cli` | `adapters/cli/artisan.rkt` (`route:list`, `migrate`, `tinker`, `serve`) + `mise.toml` `artisan` task + `tests/test-cli.rkt` | `raco test tests/` (CLI commands against temp/`:memory:` DB) |
| 9 | `feat/native-http-api` | `adapters/server/http.rkt` + `adapters/server/main.rkt` (socketless testable `make-lsl-handler`, JSON REST routes, `/api/scene`, `/api/action`, `/api/intent`, `/api/voice`, `/api/reset`, CORS) + `tests/test-server.rkt` + `web-server-lib` in `info.rkt` | `raco test tests/` verifies HTTP contract routes & `Before`/`Check` status codes |
| 10 | `feat/browser-racketscript-bridge` | `adapters/browser/entry.rkt` (`#lang racketscript/base` ES6 bridge) + `scripts/build_browser.py` + `scripts/smoke_browser_bundle.mjs` + CI Node 24 smoke gate | `build_browser.py` + Node 24 `smoke_browser_bundle.mjs` pass in CI |
| 11 | `feat/sierra-scumm-frontend` | `adapters/browser/web/` (`index.html`, `style.css`, `app.js`, `transport.js` switching `ServerApiTransport` vs `LocalRacketScriptTransport`, `storage.js` `IndexedDB`, `assets/{alley,bar,vip}.svg`) + static hosting in `adapters/server/http.rkt` | Relative-path check + server static route test + Node 24 smoke |
| 12 | `feat/github-pages-and-web-speech` | `adapters/browser/web/speech.js` (Web Speech API fallback + optional `http://127.0.0.1:8080/api/intent` localhost AI bridge toggle) + `.github/workflows/pages.yml` deploying `dist/` to `https://e12e.github.io/leisure-suit-laravel/` | Subpath (`/leisure-suit-laravel/`) check + Pages workflow validation |
| 13 | `feat/ai-whisper-stt` | `adapters/ai/stt.rkt` (`ffmpeg` 16kHz mono WAV + `whisper-cli`) + `scripts/download_whisper_model.py` + `mise` task + `tests/test-ai-stt.rkt` | `raco test tests/` passes with mocked STT runner |
| 14 | `feat/ai-ollama-intent` | `adapters/ai/intent.rkt` (`Bogdanp/racket-ollama` strict JSON Schema from `valid-vocabulary`, hallucination rejection, deterministic fallback) + `tests/test-ai-intent.rkt` | `raco test tests/` passes with mocked Ollama chat runner |
| 15 | `feat/ai-tts-and-voice-pipeline` | `adapters/ai/tts.rkt` (`/usr/bin/say` pluggable backend) + `adapters/ai/pipeline.rkt` (`run-nl-turn`, `run-voice-turn`) + server `/api/intent` & `/api/voice` wiring + `scripts/voice_smoke.rkt` + `tests/test-ai-pipeline.rkt` + `README.md` | `raco test tests/` passes end-to-end mocked voice round-trip |

---

## Component Contracts

### `core/` Portability Rules (PRs 2–4)
- `#lang racket/base` only (avoid `racket/match`, `racket/string`, `racket/list`, `racket/contract`, `json`, `db`, `web-server`, `ffi/unsafe`, `struct-copy`, and keyword arguments).
- Use `hash-map` instead of `hash-keys` / `hash->list`.

### `#lang lsl` Syntax Extensions (PRs 5–6)
- Standard 5 Inform-7-style prose families (Kinds/Properties, Relations, Rooms/Exits, Rulebooks, Scene Metadata).
- Explicit HTTP statuses on rulebook refusals: `Before ordering a Drink when the player is not authenticated: refuse 401 with "Show some ID.".`
- Declarative hotspot bounds (0–100 viewport percentages): `The hotspot of The ID Card is at 72, 78 size 14 by 12.`

### Hybrid SQLite Schema (PR 7)
- Core lossless tables (`lsl_meta`, `lsl_entities`, `lsl_relations`) with `PRAGMA foreign_keys = ON`.
- Generated typed per-kind tables (e.g. `drinks`, `guests`) and relation join tables (e.g. `tab_relations`) referencing `lsl_entities(id) ON DELETE CASCADE`, created by `migrate-world-db!` and synced in a single SQLite transaction on every `save-world-state!`.

### Unified Static Frontend & Transports (PRs 10–12)
- One shared HTML/CSS/SVG/JS frontend under `adapters/browser/web/` using strictly relative asset paths (`./...`).
- `transport.js` selects `ServerApiTransport` (`/api/*`) when hosted by the native Racket server, or `LocalRacketScriptTransport` (`./js-entry.js` + `IndexedDB`) when hosted statically (e.g. GitHub Pages).

### Constrained AI & Voice Boundary (PRs 13–15)
- `whisper-cli` (on `ffmpeg`-normalized 16kHz mono PCM WAV) -> `Bogdanp/racket-ollama` (strict JSON Schema from `(valid-vocabulary state)`) -> hard post-validation rejecting unknown verbs/out-of-vocabulary entities -> `core/rulebooks.rkt` -> pluggable TTS (`/usr/bin/say`).

---

## Phase 0: Repository & Toolchain Bootstrap (Complete)

- Initialized git repository with Apache 2.0 `LICENSE` and vibecoded/doubtful-copyright `NOTICE`.
- Installed `whisper-cpp` (1.9.6, bringing `ggml` 1.1.1 and `llama.cpp` 1.1.0) via Homebrew.
- Installed Racket packages `brag` and `ollama` (`Bogdanp/racket-ollama`) onto existing Racket v9.3 alongside `racketscript-compiler`.
- Documented architecture decisions in `docs/adr/` (ADRs 0001–0005).
