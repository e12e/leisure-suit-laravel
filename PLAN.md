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
│   ├── ci.yml                # PR & main test + RacketScript build gate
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
├── scripts/                  # Browser build & Node 24 smoke verification helpers
└── tests/                    # rackunit test suites
```

---

## Settled Design Decisions

1. **Package Collection Layout (`info.rkt`):** Use `(define collection "lsl")` so `#lang lsl` resolves directly to `lang/reader.rkt` while keeping top-level `lang/`, `core/`, `adapters/`, `examples/`, and `tests/`.
2. **Laravel Mapping & Syntax Scope:**
   - Map Inform 7 primitives explicitly onto Laravel concepts: Kinds -> Models, Relations -> Eloquent relations, Rooms -> Routes, `Before`/`Check` -> Middleware/Auth guards, `Carry out` -> Controllers, `Report` -> Response/Narration, plus an `artisan`-style CLI (`route:list`, `migrate`, `tinker`, `serve`).
   - Support the five core `#lang lsl` prose families (Kinds/Properties, Relations, Rooms/Exits, Rulebooks, Scene Metadata), explicit HTTP status codes on refusals (e.g. `refuse 401 with "..."`), named auth/flag guards, and optional hotspot coordinates in `.lsl`.
3. **Hybrid SQLite Persistence:** `migrate` creates and `adapters/server/db.rkt` maintains both generic state tables (`lsl_meta`, `lsl_entities`, `lsl_relations`) for lossless world-state round-trips and generated typed per-kind SQL tables (e.g. `drinks`, `guests`) plus relation join tables (e.g. `tab_relations`) kept in sync transactionally.
4. **Unified Static Frontend Architecture:** The native Racket server serves JSON REST/action endpoints (`/bar`, `/bar/drinks`, `/api/action`, `/api/intent`, `/api/voice`, `/api/reset`) and hosts the exact same static Sierra AGI/SCI + SCUMM + Parser frontend files configured to talk to `/api/*`. The static GitHub Pages bundle (`dist/`) runs those same frontend files against a local transport backed by RacketScript-compiled `core/` + `IndexedDB`.
5. **Offline-Capable AI Testing:** `adapters/ai/` (`whisper-cli` STT, `Bogdanp/racket-ollama` strict JSON-schema intent parser defaulting to `qwen3:4b` via `LSL_OLLAMA_MODEL`, and pluggable `/usr/bin/say` TTS) uses injectable runners so all CI `rackunit` tests run deterministically without downloading models or running daemons, paired with `mise` helper tasks for local model download and live voice testing.
6. **Incremental Delivery via Small Squash-Merged PRs:** Each vertical slice lands on a short-lived branch, passes `.github/workflows/ci.yml`, and is squash-merged into `main` so git history documents the system feature by feature.

---

## 12-PR Vertical Roadmap

| PR | Branch | Scope & Deliverables | Acceptance Gate |
| --- | --- | --- | --- |
| 1 | `chore/ci-and-pr-roadmap` | Origin/inspiration docs in `README.md`, 12-PR roadmap in `PLAN.md`, `collection "lsl"` in `info.rkt`, `setup-pkg` in `mise.toml`, `tests/test-bootstrap.rkt`, `.github/workflows/ci.yml` | `raco test tests/` passes in CI |
| 2 | `feat/core-world` | Pure RacketScript-portable `core/world.rkt` (IR structs, kind inheritance, typed property validation, relation cardinality, cascading delete, JSON-safe state serialization) + `tests/test-world.rkt` | `raco test tests/` + `racks` compiles `core/world.rkt` |
| 3 | `feat/core-rulebooks-actions` | `core/actions.rkt` + `core/rulebooks.rkt` (unified `(verb direct indirect payload)` tuple, 5-phase `Before`/`Check`/`Instead`/`Carry out`/`Report` evaluation, HTTP route dispatcher) + `tests/test-rulebooks.rkt` | `raco test tests/` + `racks` compiles `core/rulebooks.rkt` |
| 4 | `feat/core-parser` | `core/parser.rkt` (deterministic verb/noun/preposition/quoted-arg parser, ambiguity detection, `valid-vocabulary`) + `tests/test-parser.rkt` | `raco test tests/` + `racks` compiles `core/parser.rkt` |
| 5 | `feat/lang-lsl-and-leftys` | `lang/lexer.rkt`, `lang/grammar.rkt`, `lang/reader.rkt`, `lang/expander.rkt` (compile-time lowering with zero `brag` runtime dependency) + `examples/leftys-crud-bar.lsl` + `tests/test-lang.rkt` | `raco test tests/` + `racks` compiles `examples/leftys-crud-bar.lsl` |
| 6 | `feat/artisan-cli-and-sqlite` | `adapters/server/db.rkt` (hybrid SQLite schema + transactional sync) + `adapters/cli/artisan.rkt` (`route:list`, `migrate`, `tinker`, `serve`) + `tests/test-db-cli.rkt` | `raco test tests/` passes with `:memory:` SQLite & CLI tests |
| 7 | `feat/native-http-api` | `adapters/server/http.rkt` + `adapters/server/main.rkt` (JSON REST routes, `/api/action`, `/api/intent`, `/api/voice`, `/api/reset`, CORS for localhost bridge) + `tests/test-server.rkt` | `raco test tests/` verifies all HTTP contract routes & `Before`/`Check` status codes |
| 8 | `feat/browser-racketscript-bridge` | `adapters/browser/entry.rkt` (`#lang racketscript/base` ES6 bridge) + `scripts/build_browser.py` + `scripts/smoke_browser_bundle.mjs` + CI ES6 smoke step | `build_browser.py` + Node 24 `smoke_browser_bundle.mjs` pass in CI |
| 9 | `feat/sierra-scumm-ui-and-pages` | Shared static Sierra AGI/SCI SVG backdrops + SCUMM verb grid + Zork parser + pluggable transport (`IndexedDB` local vs `/api/*` native server) + Web Speech fallback + `.github/workflows/pages.yml` | Static `dist/` verified with relative paths; native server hosts same UI; Pages workflow valid |
| 10 | `feat/ai-whisper-stt` | `adapters/ai/stt.rkt` (`ffmpeg` 16kHz mono WAV + `whisper-cli`) + `mise` model download task + `tests/test-ai-stt.rkt` | `raco test tests/` passes with mocked STT runner |
| 11 | `feat/ai-ollama-intent` | `adapters/ai/intent.rkt` (`Bogdanp/racket-ollama` strict JSON Schema from `valid-vocabulary`, hallucination rejection, deterministic fallback) + `tests/test-ai-intent.rkt` | `raco test tests/` passes with mocked Ollama chat runner |
| 12 | `feat/ai-tts-and-voice-pipeline` | `adapters/ai/tts.rkt` (`/usr/bin/say` pluggable backend) + `adapters/ai/pipeline.rkt` + server `/api/intent` & `/api/voice` wiring + `tests/test-ai-pipeline.rkt` + optional live local voice smoke task | `raco test tests/` passes end-to-end mocked voice round-trip |

---

## Phase 0: Repository & Toolchain Bootstrap (Complete)

- Initialized git repository with Apache 2.0 `LICENSE` and vibecoded/doubtful-copyright `NOTICE`.
- Installed `whisper-cpp` (1.9.6, bringing `ggml` 1.1.1 and `llama.cpp` 1.1.0) via Homebrew.
- Installed Racket packages `brag` and `ollama` (`Bogdanp/racket-ollama`) onto existing Racket v9.3 alongside `racketscript-compiler`.
- Documented architecture decisions in `docs/adr/` (ADRs 0001–0005).

---

## Phase 1: `#lang lsl` Core Language & Portable World Engine (PRs 2–5)

1. **Portable Pure Core (`core/`):**
   - Keep `core/` strictly within the RacketScript-compatible subset (immutable structs, hashes, lists, pure functions; no C FFI, threads, or full `call/cc`).
   - Implement `core/world.rkt`, `core/actions.rkt`, `core/rulebooks.rkt`, and `core/parser.rkt`.
2. **Surface Prose Grammar & Expander (`lang/`):**
   - Implement `lang/lexer.rkt`, `lang/grammar.rkt` (`brag`), `lang/reader.rkt`, and `lang/expander.rkt` lowering `#lang lsl` syntax into declarative IR structs with zero `brag` runtime dependency.
3. **Reference App & Tests:**
   - Write `examples/leftys-crud-bar.lsl` and verify with `rackunit` + `racks`.

---

## Phase 2: Dual Deployment Targets (PRs 6–9)

1. **Artisan CLI & Hybrid SQLite Persistence (`adapters/cli/`, `adapters/server/db.rkt`):**
   - Implement `route:list`, `migrate`, `tinker`, `serve` and hybrid SQLite tables.
2. **Native JSON Server & Shared Frontend Hosting (`adapters/server/`):**
   - Map Rooms/Actions/Rulebooks to JSON endpoints and host the shared frontend files against `/api/*`.
3. **Browser JS & GitHub Pages (`adapters/browser/`, `.github/workflows/pages.yml`):**
   - Compile `core/` + `examples/leftys-crud-bar.lsl` to ES6 modules with `racketscript-compiler`, wire `IndexedDB` + Sierra AGI/SCI SVG viewport + SCUMM verb grid + Zork parser, and publish `dist/` to GitHub Pages using relative asset paths.

---

## Phase 3: Local Speech I/O & Constrained LLM Layer (PRs 10–12)

1. **Speech Input (`whisper.cpp`):** `ffmpeg`-normalized 16kHz WAV + `/opt/homebrew/bin/whisper-cli` in `adapters/ai/stt.rkt`.
2. **Constrained Local LLM Intent Parser (`adapters/ai/intent.rkt`):** `Bogdanp/racket-ollama` (`qwen3:4b` default, `gemma4:e4b` supported, OpenEuroLLM Prelude 9B tracked) with strict JSON-schema output bounded to `(valid-vocabulary state)`.
3. **Speech Output & Pipeline (`adapters/ai/tts.rkt`, `adapters/ai/pipeline.rkt`):** macOS `/usr/bin/say` behind a pluggable TTS interface, wired into `/api/intent` and `/api/voice`.

---

## Phase 4: Verification & Hardening (Continuous Across PRs 1–12)

- Every PR passes `.github/workflows/ci.yml` (`raco test tests/`, plus `racks` compilation and Node 24 ES6 smoke checks once introduced) before squash merge into `main`.
