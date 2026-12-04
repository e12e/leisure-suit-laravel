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
├── docs/adr/
│   ├── README.md
│   ├── 0001-racket-lang-core-and-portable-ir.md
│   ├── 0002-racketscript-js-over-webracket-wasm.md
│   ├── 0003-whisper-cpp-and-deterministic-core-with-local-llm.md
│   └── 0004-unified-action-tuple-web-scumm-sierra.md
├── lang/                     # Phase 1: #lang lsl reader, brag grammar, expander
│   ├── reader.rkt
│   ├── grammar.rkt
│   └── expander.rkt
├── core/                     # Phase 1: Pure portable subset (Racket + RacketScript)
│   ├── world.rkt             # Kinds, properties, instances, typed relations
│   ├── rulebooks.rkt         # Before / Check / Instead / Carry out / Report
│   ├── parser.rkt            # Deterministic verb/noun resolution
│   └── actions.rkt           # Standard CRUD and adventure verbs
├── adapters/
│   ├── server/               # Phase 2: Native Racket web-server / koyo + SQLite
│   ├── browser/              # Phase 2: RacketScript ES6 JS + IndexedDB + Canvas/SVG + SCUMM UI
│   └── ai/                   # Phase 3: whisper.cpp STT + Ollama intent parser + local TTS
├── examples/
│   └── leftys-crud-bar.lsl   # Phase 1+: Reference CRUD web app + adventure game
└── tests/                    # rackunit test suites
```

---

## Phase 0: Repository & Toolchain Bootstrap (Complete)

- Initialized git repository with Apache 2.0 `LICENSE` and vibecoded/doubtful-copyright `NOTICE`.
- Installed `whisper-cpp` (1.9.6, bringing `ggml` 1.1.1 and `llama.cpp` 1.1.0) via Homebrew.
- Installed Racket packages `brag` and `ollama` (`Bogdanp/racket-ollama`) onto existing Racket v9.3 alongside `racketscript-compiler`.
- Documented architecture decisions in `docs/adr/`.

---

## Phase 1: `#lang lsl` Core Language & Portable World Engine

1. **Surface Prose Grammar (`lang/grammar.rkt`, `lang/reader.rkt`):**
   - Implement a `brag` grammar supporting five core Inform-7-style sentence families:
     - **Kinds & Schema:** `A Drink is a kind of thing. A Drink has a text called name and a number called price.`
     - **Relations:** `Tab relates one Guest to various Drinks.`
     - **Rooms (Routes):** `Leftys Bar is a room at "/bar". The Back Alley is east of Leftys Bar at "/alley".`
     - **Rulebooks (Middleware / Controllers / Views):** `Before ordering a drink when the player is not authenticated: refuse with "Show some ID."` / `Carry out ordering a drink: ...` / `Report ordering a drink: ...`
     - **Scene Metadata:** `The backdrop of Leftys Bar is "bar.svg".`
2. **Macro Expander (`lang/expander.rkt`):**
   - Lower `#lang lsl` syntax into declarative IR structs consumed by `core/`.
3. **Portable Pure Core (`core/`):**
   - Keep `core/` strictly within the RacketScript-compatible subset (immutable structs, hashes, lists, pure functions; no C FFI, threads, or full `call/cc`).
   - Implement `core/world.rkt` (entity graph, schema validation, relation cardinality checks), `core/rulebooks.rkt` (deterministic phase evaluation returning state diffs + output messages + HTTP status hints), and `core/parser.rkt` (typed `(verb direct indirect)` resolution).
4. **Reference App & Tests:**
   - Write `examples/leftys-crud-bar.lsl` (a functioning guest/drink/tab CRUD app modeled as a bar adventure).
   - Verify with `rackunit` tests in `tests/` (`raco test tests/`).

---

## Phase 2: Dual Deployment Targets (Native Web Server + RacketScript JS)

1. **Native Server Adapter (`adapters/server/`):**
   - Use Racket `web-server` (with optional `koyo` components for routing, sessions, CSRF, and migrations) and SQLite (`db`).
   - Map Rooms to GET routes, Actions to POST/DELETE routes, and `Before`/`Check` rulebooks to request middleware.
   - Serve both standard HTML/JSON responses and an interactive web session from the same `.lsl` definition.
2. **Browser JS & GitHub Pages Adapter (`adapters/browser/`):**
   - Compile `core/` + `examples/leftys-crud-bar.lsl` to ES6 modules with `racketscript-compiler`.
   - Implement an `IndexedDB` persistence shim matching the server repository interface (with state reset and JSON export).
   - Build the dual-mode frontend using relative asset paths (safe under `/leisure-suit-laravel/` on GitHub Pages):
     - **Top Viewport (Sierra AGI/SCI style):** Layered SVG/HTML5 Canvas room backdrop, walkable bounds, and interactive hotspots generated from room Things and Exits.
     - **Bottom Controls (SCUMM + Parser style):** Verb grid (`EXAMINE`, `USE`, `TAKE`, `POST`, `DELETE`, `TALK`, `GO`), inventory strip, and command prompt.
   - Add a `.github/workflows/pages.yml` build-and-deploy workflow publishing `dist/` to GitHub Pages (static HTTPS hosting enables Web Speech microphone access, avoids `COOP`/`COEP` headers by using single-threaded WASM if client-side Whisper WASM is bundled, and requires the repo to be public on free GitHub plans or Pro/Team/Enterprise for private Pages).
   - Verify a static `dist/` bundle runs directly in a browser without a backend.

---

## Phase 3: Local Speech I/O & Constrained LLM Layer

1. **Speech Input (`whisper.cpp`):**
   - Acquire a local GGML model (`ggml-base.en.bin` or `ggml-small.bin`) into git-ignored `models/`.
   - Wire `whisper-cli` (initially via subprocess on WAV/16kHz `ffmpeg`-normalized audio, optionally upgraded to `ffi/unsafe` against `libwhisper.dylib`) in `adapters/ai/stt.rkt`.
   - In browser mode, capture microphone audio (`MediaRecorder` / Web Audio) and post to the local Racket STT endpoint (or Web Speech fallback when offline/browser-only).
2. **Constrained Local LLM Intent Parser (`adapters/ai/intent.rkt`):**
   - Use `Bogdanp/racket-ollama` against local Ollama (`qwen3:4b` or `gemma4:e4b`).
   - Track OpenEuroLLM Prelude 9B (<https://openeurollm.eu/blog/prelude-announcement>) as a candidate once instruction-tuned / GGUF builds are available.
   - Enforce strict JSON-schema output mapping freeform transcripts onto valid `(verb direct indirect)` tuples bounded to the current room's visible nouns and exits. The LLM never mutates database or world state directly.
3. **Speech Output (Local TTS):**
   - Start with macOS `/usr/bin/say` (outputting audio file or direct playback) behind a pluggable TTS interface, with a follow-up adapter for local neural ONNX TTS (Piper / Kokoro).
   - Optional narrator pass can rephrase dry HTTP/validation errors into adventure prose.

---

## Phase 4: Verification & Hardening

- Unit tests: `raco test tests/` covering grammar, type/relation invariants, rulebook precedence, and parser disambiguation.
- HTTP contract tests: verify `GET`/`POST`/`DELETE` routes and middleware rejections against SQLite.
- Browser JS & GitHub Pages smoke check: verify `racketscript` build emits valid ES6 JS, runs under subpath `/leisure-suit-laravel/` without absolute-root asset assumptions, renders the *Lefty's CRUD Bar* scene in a browser, and deploys cleanly via `.github/workflows/pages.yml`.
- Voice round-trip test: sample `.wav` -> `whisper-cli` -> Ollama JSON intent -> deterministic rulebook execution -> TTS output (plus Web Speech API fallback verification in static HTTPS browser mode).
