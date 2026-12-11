# Leisure Suit Laravel — Implementation Plan

## Goal

Build `#lang lsl`, an Inform-7-inspired natural-language programming system in Racket that compiles a single specification into:
1. A deterministic web application core (routes, models, relations, middleware, SQLite persistence).
2. A browser-runnable ES6 JavaScript bundle via RacketScript combining a Zork-style text parser, a Sierra AGI/SCI-style layered room viewport, and a LucasArts SCUMM-style verb bar, deployed live to GitHub Pages (`https://e12e.github.io/leisure-suit-laravel/`).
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
├── lang/                     # #lang lsl lexer, brag grammar, reader, expander
│   ├── lexer.rkt
│   ├── grammar.rkt
│   ├── reader.rkt
│   └── expander.rkt
├── core/                     # Pure portable subset (Racket + RacketScript)
│   ├── world.rkt             # Kinds, properties, instances, typed relations
│   ├── actions.rkt           # Standard CRUD and adventure verbs
│   ├── rulebooks.rkt         # Before / Check / Instead / Carry out / Report
│   └── parser.rkt            # Deterministic verb/noun resolution
├── adapters/
│   ├── cli/                  # artisan-style CLI (route:list, migrate, tinker, serve)
│   ├── server/               # Native Racket JSON API + static UI host + hybrid SQLite
│   ├── browser/              # RacketScript ES6 JS + IndexedDB + shared Sierra/SCUMM UI
│   └── ai/                   # whisper.cpp STT + Ollama intent parser + local TTS
├── examples/
│   └── leftys-crud-bar.lsl   # Reference CRUD web app + adventure game
├── scripts/                  # Browser build, model download, smoke verification helpers
└── tests/                    # rackunit test suites
```

---

## Settled Design Decisions

1. **Package Collection Layout (`info.rkt`):** Use `(define collection "lsl")` so `#lang lsl` resolves directly to `lang/reader.rkt` while keeping top-level `lang/`, `core/`, `adapters/`, `examples/`, and `tests/`. Pre-declare `"db-lib"` and `"web-server-lib"` in `info.rkt` so parallel wave branches do not conflict on `info.rkt`.
2. **Laravel Mapping & Syntax Scope:**
   - Map Inform 7 primitives explicitly onto Laravel concepts: Kinds -> Models, Relations -> Eloquent relations, Rooms -> Routes, `Before`/`Check` -> Middleware/Auth guards, `Carry out` -> Controllers, `Report` -> Response/Narration, plus an `artisan`-style CLI (`route:list`, `migrate`, `tinker`, `serve`).
   - Support the five core `#lang lsl` prose families (Kinds/Properties, Relations, Rooms/Exits, Rulebooks, Scene Metadata), explicit HTTP status codes on refusals (e.g. `refuse 401 with "..."`), named auth/flag guards, and optional hotspot coordinates (`The hotspot of The ID Card is at 72, 78 size 14 by 12.`).
3. **Hybrid SQLite Persistence:** `migrate` creates and `adapters/server/db.rkt` maintains both generic state tables (`lsl_meta`, `lsl_entities`, `lsl_relations`) for lossless world-state round-trips and generated typed per-kind SQL tables (e.g. `drinks`, `guests`) plus relation join tables (e.g. `tab_relations`) kept in sync transactionally.
4. **Unified Static Frontend Architecture:** The native Racket server serves JSON REST/action endpoints (`/bar`, `/bar/drinks`, `/api/action`, `/api/intent`, `/api/voice`, `/api/reset`) and hosts the exact same static Sierra AGI/SCI + SCUMM + Parser frontend files configured to talk to `/api/*`. The static GitHub Pages bundle (`dist/`) runs those same frontend files against a local transport backed by RacketScript-compiled `core/` + `IndexedDB`.
5. **Offline-Capable AI Testing:** `adapters/ai/` (`whisper-cli` STT, `Bogdanp/racket-ollama` strict JSON-schema intent parser defaulting to `qwen3:4b` via `LSL_OLLAMA_MODEL`, and pluggable `/usr/bin/say` TTS) uses injectable runners so all CI `rackunit` tests run deterministically without downloading models or running daemons, paired with `mise` helper tasks for local model download and live voice testing.
6. **Incremental Delivery via Small Squash-Merged PRs:** Each vertical slice lands on a short-lived branch, passes `.github/workflows/ci.yml`, and is squash-merged into `main` so git history documents the system feature by feature.

---

## Parallel Execution Topology (for `/teamwork` & `/goal`)

PRs are organized into **dependency waves (Waves 0–6)** with disjoint file ownership so parallel agents can build independent subsystems concurrently in isolated `share`/worktree branches without merge conflicts.

```mermaid
flowchart LR
    W0["Wave 0: PR 1 (CI & Roadmap)"] --> W1["Wave 1: PR 2 (core/world)"]

    W1 --> PR3["Wave 2: PR 3 (actions & rulebooks)"]
    W1 --> PR5["Wave 2: PR 5 (lsl lexer & grammar)"]
    W1 --> PR7["Wave 2: PR 7 (hybrid SQLite db)"]
    W1 --> PR13["Wave 2: PR 13 (whisper STT)"]

    PR3 --> PR4["Wave 3: PR 4 (core/parser)"]
    PR5 --> PR6["Wave 3: PR 6 (expander & leftys.lsl)"]

    PR4 --> PR8["Wave 4: PR 8 (artisan CLI)"]
    PR6 --> PR8
    PR7 --> PR8

    PR4 --> PR9["Wave 4: PR 9 (native HTTP API)"]
    PR6 --> PR9
    PR7 --> PR9

    PR4 --> PR10["Wave 4: PR 10 (RacketScript ES6 bridge)"]
    PR6 --> PR10

    PR4 --> PR14["Wave 4: PR 14 (Ollama intent)"]
    PR13 --> PR15["Wave 5: PR 15 (TTS & voice pipeline)"]
    PR14 --> PR15
    PR9 --> PR15

    PR9 --> PR11["Wave 5: PR 11 (Sierra/SCUMM UI & static host)"]
    PR10 --> PR11

    PR11 --> PR12["Wave 6: PR 12 (Web Speech & GitHub Pages deploy)"]
```

### Parallel Worker Rules (for `/teamwork` Coordinator & Workers)

1. **Workspace Isolation:** Every parallel worker operates in its own git worktree / `share` workspace branched from current `origin/main` at the start of its wave.
2. **Disjoint File Ownership:** Workers only edit files listed in their PR's **Owned Files** column below. Shared files (`mise.toml`, `.github/workflows/ci.yml`, `README.md`, `adapters/server/main.rkt`) are only edited by the single PR designated in the matrix; if two PRs in the same wave touch a shared file, the second worker rebases onto `origin/main` after the first squash-merges.
3. **Merge Gate per PR:**
   - Local `mise run test` passes (and `mise run build-browser` + `mise run smoke-browser` from PR 10 onward).
   - Push branch, open PR with `mise x -- gh pr create`, wait for `CI/test` via `mise x -- gh pr checks <n> --watch`, then squash-merge with `mise x -- gh pr merge <n> --squash --delete-branch`.
4. **`/goal` Completion Criteria:**
   - All 15 PRs squash-merged into `main` in wave order.
   - `CI/test` green on `main` after PR 15.
   - Live GitHub Pages workflow (`pages.yml`) green and demo reachable at `https://e12e.github.io/leisure-suit-laravel/`.

---

## 15-PR Vertical Roadmap & File Ownership Matrix

| Wave | PR | Branch | Owned Files | Shared File Updates | Acceptance Gate |
| --- | --- | --- | --- | --- | --- |
| 0 | 1 | `chore/ci-and-pr-roadmap` | `README.md`, `PLAN.md`, `info.rkt`, `tests/test-bootstrap.rkt`, `.github/workflows/ci.yml` | `mise.toml`, ADRs 0004–0005 | `raco test tests/` green in CI |
| 1 | 2 | `feat/core-world` | `core/world.rkt`, `tests/test-world.rkt` | `.github/workflows/ci.yml` (`racks` check) | `raco test` + `racks` compiles `core/world.rkt` |
| 2 | 3 | `feat/core-rulebooks` | `core/actions.rkt`, `core/rulebooks.rkt`, `tests/test-rulebooks.rkt` | — | `raco test` + `racks` compiles `core/rulebooks.rkt` |
| 2 | 5 | `feat/lang-lsl-grammar` | `lang/lexer.rkt`, `lang/grammar.rkt`, `tests/test-grammar.rkt` | — | `raco test` (all 5 families + hotspot/status syntax) |
| 2 | 7 | `feat/sqlite-hybrid-store` | `adapters/server/db.rkt`, `tests/test-db.rkt` | — | `raco test` (`:memory:` SQLite typed & join tables) |
| 2 | 13 | `feat/ai-whisper-stt` | `adapters/ai/stt.rkt`, `scripts/download_whisper_model.py`, `tests/test-ai-stt.rkt` | `mise.toml` (`download-whisper-model`) | `raco test` (mocked `ffmpeg` + `whisper-cli`) |
| 3 | 4 | `feat/core-parser` | `core/parser.rkt`, `tests/test-parser.rkt` | — | `raco test` + `racks` compiles `core/parser.rkt` |
| 3 | 6 | `feat/lang-lsl-expander` | `lang/reader.rkt`, `lang/expander.rkt`, `examples/leftys-crud-bar.lsl`, `tests/test-lang.rkt` | `.github/workflows/ci.yml` (`racks` `.lsl` check) | `raco test` + `racks` compiles `leftys-crud-bar.lsl` |
| 4 | 8 | `feat/artisan-cli` | `adapters/cli/artisan.rkt`, `tests/test-cli.rkt` | `mise.toml` (`artisan`) | `raco test` (`route:list`, `migrate`, `tinker`) |
| 4 | 9 | `feat/native-http-api` | `adapters/server/http.rkt`, `adapters/server/main.rkt`, `tests/test-server.rkt` | `mise.toml` (`serve`) | `raco test` (socketless HTTP contract suite) |
| 4 | 10 | `feat/browser-racketscript-bridge` | `adapters/browser/entry.rkt`, `scripts/build_browser.py`, `scripts/smoke_browser_bundle.mjs` | `mise.toml` (`build-browser`, `smoke-browser`), `.github/workflows/ci.yml` (Node 24 smoke) | `build_browser.py` + Node 24 `smoke_browser_bundle.mjs` |
| 4 | 14 | `feat/ai-ollama-intent` | `adapters/ai/intent.rkt`, `tests/test-ai-intent.rkt` | — | `raco test` (JSON schema + hallucination rejection) |
| 5 | 11 | `feat/sierra-scumm-frontend` | `adapters/browser/web/{index.html,style.css,app.js,transport.js,storage.js}`, `adapters/browser/web/assets/{alley,bar,vip}.svg` | `adapters/server/http.rkt` (static file route), `tests/test-server.rkt` | Relative-path check + server static test + Node 24 smoke |
| 5 | 15 | `feat/ai-tts-and-voice-pipeline` | `adapters/ai/tts.rkt`, `adapters/ai/pipeline.rkt`, `scripts/voice_smoke.rkt`, `tests/test-ai-pipeline.rkt` | `adapters/server/main.rkt` (wire `/api/intent`, `/api/voice`), `mise.toml` (`voice-smoke`), `README.md` | `raco test` (mocked end-to-end voice round-trip) |
| 6 | 12 | `feat/github-pages-and-web-speech` | `adapters/browser/web/speech.js`, `.github/workflows/pages.yml` | `adapters/browser/web/{index.html,app.js}` (mic/TTS + localhost bridge controls), `README.md` (live demo URL) | Subpath `/leisure-suit-laravel/` check + `pages.yml` green on `main` |

---

## GitHub Pages Live Demo Checklist (Target: `https://e12e.github.io/leisure-suit-laravel/`)

1. **Repository & Pages Activation:** Repository `e12e/leisure-suit-laravel` is `PUBLIC`. Enable GitHub Pages source as GitHub Actions (`gh api -X POST repos/e12e/leisure-suit-laravel/pages -f build_type=workflow` or Repo Settings -> Pages -> GitHub Actions during PR 12).
2. **Relative-Path Subpath Safety (ADR 0005):** Every script, stylesheet, SVG backdrop, and dynamic ES6 import in `dist/` uses relative paths (`./style.css`, `./app.js`, `./js-entry.js`, `./assets/bar.svg`) — never root-absolute `/...` paths — verified automatically by `scripts/build_browser.py`.
3. **Zero-Backend Browser Runtime:** `dist/` runs completely client-side via RacketScript-compiled `core/` + `examples/leftys-crud-bar.lsl` + `IndexedDB` persistence (with JSON export/import, world reset, Web Speech mic/TTS fallback, and an optional `http://127.0.0.1:8080` local Ollama bridge toggle).
4. **Deployment Workflow (`.github/workflows/pages.yml`):** Uses `actions/checkout@v6`, `Bogdanp/setup-racket@v1.16` (full CS), `anaphoric` GitHub mirror pre-install, `raco test tests/`, `python3 scripts/build_browser.py`, `node scripts/smoke_browser_bundle.mjs`, `actions/upload-pages-artifact@v3`, and `actions/deploy-pages@v4`.

---

## Step-by-Step Feature Sketches & Storyboards (PRs 1–15)

Each PR below delivers a concrete, inspectable capability as soon as it squash-merges onto `main`.

### PR 1 (`chore/ci-and-pr-roadmap`) — CI Gate, Origin Docs & Parallel Roadmap
- **Feature unlocked:** Every PR to `main` automatically runs Racket v9.3 CS + `brag` + `ollama` + `racketscript-compiler` checks; `README.md` records the full `laravel/rust-framework` -> `laravel/go` -> `pihedy/laravel-cobol` -> HN `50753828` lineage.
- **Sketch:**
  ```text
  $ mise run test
  raco test: (file "tests/test-bootstrap.rkt") -> 1 test passed
  GitHub Actions CI/test (ubuntu-latest, Racket 9.3 CS) -> PASS
  ```

### PR 2 (`feat/core-world`) — Pure Portable World Schema, Typed Instances & Relations
- **Feature unlocked:** Define Kinds with inheritance and typed properties (`text`/`number`/`boolean`), enforce relation cardinality (`one-to-many`, `one-to-one`, etc.), cascade deletes, and serialize state to JSON-safe structures — all compiling to both Racket and ES6 JS.
- **Sketch:**
  ```racket
  (define-values (s1 drink)
    (world-create-thing state #f 'drink "House Ale" 'leftys-bar #f
                        (hasheq 'name "House Ale" 'price 6) "" #t))
  (define-values (s2 err) (world-relate s1 'tab 'larry (thing-inst-id drink)))
  ;; Wrong type rejected: (hasheq 'price "free") -> (values #f "Property 'price' expects number.")
  ```

### PR 3 (`feat/core-rulebooks`) — Unified Action Pipeline & HTTP Middleware Semantics
- **Feature unlocked:** One `(verb direct indirect payload)` tuple drives both adventure actions and REST routes through `Before` -> `Check` -> `Instead` -> `Carry out` -> `Report`, returning structured diffs and HTTP status codes (`200`, `201`, `401`, `404`, `422`).
- **Sketch (Storyboard):**
  ```text
  Turn 1 (unauthenticated):
    dispatch-http-intent(s0, "POST", "/bar/drinks", {name: "Martini"})
      -> Before rule fires -> status: 401, ok?: #f, message: "Show some ID." (state unchanged)
  Turn 2 (use ID card -> authenticated = #t):
    dispatch-http-intent(s1, "POST", "/bar/drinks", {name: "Martini"})
      -> Carry out creates drink-1 & links Tab -> status: 201, diffs: [create, relate]
  ```

### PR 4 (`feat/core-parser`) — Deterministic Zork-Style Parser & Bounded Vocabulary
- **Feature unlocked:** Natural typed text resolves to canonical `(verb direct indirect payload)` actions with synonyms, quoted payloads, preposition splitting, ambiguity prompts, and a bounded `(valid-vocabulary state)` snapshot for UI & LLM guardrails.
- **Sketch:**
  ```text
  > order drink "Velvet Martini"
  => (parse-ok (action 'order 'drink #f (hasheq 'name "Velvet Martini")))

  > inspect ale
  => (parse-ok (action 'examine 'house-ale #f (hasheq)))

  > take bottle   ; when 2 bottles are visible
  => (parse-ambiguous '("bottle-1" "bottle-2") "Which did you mean: House Bottle or VIP Bottle?")
  ```

### PR 5 (`feat/lang-lsl-grammar`) — `#lang lsl` Prose Lexer & `brag` Surface Grammar
- **Feature unlocked:** Tokenizes and parses Inform-7-inspired English prose (Kinds, Properties, Relations, Rooms/Exits, Rulebooks with HTTP codes, and Sierra hotspot coordinates) into an AST with source locations.
- **Sketch:**
  ```text
  #lang lsl
  A Drink has a text called name and a number called price.
  The hotspot of The ID Card is at 72, 78 size 14 by 12.
  Before ordering a Drink when the player is not authenticated:
    refuse 401 with "Show some ID.".
  ```

### PR 6 (`feat/lang-lsl-expander`) — Zero-Runtime-`brag` Compiler & *Lefty's CRUD Bar*
- **Feature unlocked:** `#lang lsl` files compile cleanly on both native Racket and RacketScript (`racks`), turning `examples/leftys-crud-bar.lsl` into a playable 3-room bar adventure + drink/tab CRUD application.
- **Sketch (Playthrough Storyboard):**
  ```text
  [The Back Alley (/alley)] -> "take ID card" -> "use ID card" (authenticated = true)
    -> "west" -> [Leftys Bar (/bar)] -> "talk to Lefty" -> "order drink \"Gin Fizz\"" (201, Tab updated)
    -> "examine Gin Fizz" (Report rule appends schema confirmation)
    -> "north" -> [The VIP Lounge (/vip)] (200 OK; previously 401)
  ```

### PR 7 (`feat/sqlite-hybrid-store`) — Hybrid SQLite Persistence (`lsl_*` + Typed Tables)
- **Feature unlocked:** Migrates `world-spec` into SQLite with lossless `lsl_meta`/`lsl_entities`/`lsl_relations` tables **plus** generated per-kind tables (`drinks`, `guests`) and join tables (`tab_relations`) synced atomically in one transaction.
- **Sketch:**
  ```sql
  SELECT id, name, price FROM drinks;
  -- house-ale | House Ale | 6.0
  -- drink-1   | Gin Fizz  | 8.0

  SELECT g.name, d.name FROM tab_relations t
    JOIN guests g ON g.id = t.from_id
    JOIN drinks d ON d.id = t.to_id;
  -- Larry | Gin Fizz
  ```

### PR 8 (`feat/artisan-cli`) — Laravel `artisan`-Style CLI
- **Feature unlocked:** Inspect routes/middleware, run SQLite migrations, and play/debug the live DB state from the terminal.
- **Sketch:**
  ```text
  $ racket adapters/cli/artisan.rkt route:list
  METHOD   URI                 ROOM/ACTION         MIDDLEWARE
  GET      /alley              The Back Alley      -
  GET      /bar                Leftys Bar          -
  GET      /vip                The VIP Lounge      Check entering (authenticated)
  POST     /bar/drinks         order Drink         Before ordering (authenticated -> 401)
  DELETE   /bar/drinks/:id     delete Drink        Before deleting (authenticated -> 401)

  $ racket adapters/cli/artisan.rkt migrate --fresh --db lsl-world.sqlite
  $ racket adapters/cli/artisan.rkt tinker --eval "take id card"
  ```

### PR 9 (`feat/native-http-api`) — Native Racket JSON HTTP Server
- **Feature unlocked:** Exposes every `.lsl` room, CRUD resource, and action pipeline over HTTP (`make-lsl-handler` + `mise run serve`) with deterministic HTTP status codes.
- **Sketch:**
  ```text
  $ curl -i -X POST http://127.0.0.1:8080/bar/drinks -d '{"name":"Gin Fizz"}'
  HTTP/1.1 401 Unauthorized
  {"ok":false,"status":401,"messages":["Show some ID."]}

  $ curl -s -X POST http://127.0.0.1:8080/api/action -d '{"command":"use ID card"}'
  $ curl -i -X POST http://127.0.0.1:8080/bar/drinks -d '{"name":"Gin Fizz","price":9}'
  HTTP/1.1 201 Created
  {"ok":true,"status":201,"diffs":[{"type":"create","id":"drink-1","kind":"drink"},...]}
  ```

### PR 10 (`feat/browser-racketscript-bridge`) — RacketScript ES6 Module & Node 24 Smoke Gate
- **Feature unlocked:** Compiles `#lang lsl` + `core/` into self-contained ES6 JavaScript (`dist/js-entry.js`) with zero Racket runtime needed in the browser.
- **Sketch:**
  ```js
  import { initWorld, runCommand, exportState } from "./js-entry.js";
  let s = initWorld();
  let r1 = runCommand(s, "order drink");           // r1.status === 401
  let r2 = runCommand(s, "take ID card");
  let r3 = runCommand(r2.state, "use ID card");    // r3.scene.flags.authenticated === true
  ```

### PR 11 (`feat/sierra-scumm-frontend`) — Shared Sierra AGI/SCI + SCUMM + Parser UI
- **Feature unlocked:** Full dual-mode graphical UI hosted both by `mise run serve` (`/api/*` + SQLite) and statically (`./js-entry.js` + `IndexedDB`).
- **Storyboard:**
  ```text
  +------------------------------------------------------------------------+
  | ROUTE: GET /bar   AUTH: true   GUEST: Larry (Tab: 1)   LAST HTTP: 201  |
  +------------------------------------------------------------------------+
  | [Sierra SVG Backdrop: Lefty's Bar — neon sign, mahogany bar, stools]   |
  |   [Lefty (NPC)]    [House Ale]    [Velvet Martini]    [-> /vip (N)]    |
  |                         * player marker *                              |
  +------------------------------------------------------------------------+
  | > order drink "Gin Fizz"                                               |
  | Created Gin Fizz (drink-1). Lefty slides a fresh pour across the bar.  |
  +------------------------------------------------------------------------+
  | VERBS: [LOOK] [EXAMINE] [TAKE] [USE] [TALK] [GO] [ORDER/POST] [DELETE] |
  | ACTIVE: ORDER Drink                  INVENTORY: [ID Card]   EXITS: E N |
  | > _                                        [Reset] [Export] [Import]   |
  +------------------------------------------------------------------------+
  ```

### PR 12 (`feat/github-pages-and-web-speech`) — Live GitHub Pages Demo & Web Speech Fallback
- **Feature unlocked:** Automatically publishes `dist/` on every push to `main` at `https://e12e.github.io/leisure-suit-laravel/`, with browser `SpeechRecognition` / `speechSynthesis` over HTTPS and an optional `http://127.0.0.1:8080/api/intent` toggle.
- **Storyboard:**
  ```text
  User opens https://e12e.github.io/leisure-suit-laravel/ (zero backend)
    -> Clicks [Mic (Web Speech)] -> says "flash my ID card"
    -> Browser SpeechRecognition -> LocalRacketScriptTransport -> USE ID Card -> 200 OK
    -> IndexedDB saves snapshot -> [Read Aloud] speaks Lefty's response
  ```

### PR 13 (`feat/ai-whisper-stt`) — Local `whisper.cpp` Speech-to-Text Adapter
- **Feature unlocked:** Normalizes any audio clip via `ffmpeg` (16kHz mono PCM WAV) and transcribes offline with `/opt/homebrew/bin/whisper-cli`, backed by `mise run download-whisper-model`.
- **Sketch:**
  ```racket
  (transcribe-audio "clip.m4a")
  ;; invokes: ffmpeg -y -i clip.m4a -ar 16000 -ac 1 -c:a pcm_s16le /tmp/...wav
  ;; invokes: whisper-cli -m models/ggml-base.en.bin -f /tmp/...wav -nt
  ;; => (stt-result #t "can i grab a gin fizz" #f)
  ```

### PR 14 (`feat/ai-ollama-intent`) — Constrained Local Ollama Intent Translator
- **Feature unlocked:** Maps colloquial phrasing onto `(verb direct indirect)` via `Bogdanp/racket-ollama` (`qwen3:4b` default) using a strict JSON Schema built from `(valid-vocabulary state)`, rejecting hallucinations and falling back cleanly to `core/parser`.
- **Sketch:**
  ```text
  Input: "hey bartender pour me something cold"
  Ollama JSON (constrained schema): {"verb":"order","direct":"drink","indirect":null,"name":null}
  Validator: 'order in canonical-verbs AND 'drink in (vocab 'kinds) -> ACCEPTED

  Hallucination test: {"verb":"drop_table","direct":"users"}
  Validator: REJECTED -> deterministic parser fallback (never reaches DB/state)
  ```

### PR 15 (`feat/ai-tts-and-voice-pipeline`) — Local TTS, Voice Pipeline & Server Integration
- **Feature unlocked:** Complete offline voice loop (`audio` -> `whisper-cli` -> `qwen3:4b` -> `Before`/`Check`/`Carry out`/`Report` -> `/usr/bin/say`) wired into `/api/intent` and `/api/voice` with `mise run voice-smoke`.
- **Storyboard:**
  ```text
  POST /api/voice (unauthenticated WAV: "pour me a martini")
    -> whisper-cli: "pour me a martini"
    -> Ollama intent: (action 'order 'drink #f (hasheq 'name "Martini"))
    -> core/rulebooks: Before rule refuses -> HTTP 401 "Show some ID."
    -> /usr/bin/say speaks: "Show some ID."
  ```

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
- `transport.js` selects `ServerApiTransport` (`/api/*`) when hosted by the native Racket server, or `LocalRacketScriptTransport` (`./js-entry.js` + `IndexedDB`) when hosted statically on GitHub Pages.

### Constrained AI & Voice Boundary (PRs 13–15)
- `whisper-cli` (on `ffmpeg`-normalized 16kHz mono PCM WAV) -> `Bogdanp/racket-ollama` (strict JSON Schema from `(valid-vocabulary state)`) -> hard post-validation rejecting unknown verbs/out-of-vocabulary entities -> `core/rulebooks.rkt` -> pluggable TTS (`/usr/bin/say`).

---

## Phase 0: Repository & Toolchain Bootstrap (Complete)

- Initialized git repository with Apache 2.0 `LICENSE` and vibecoded/doubtful-copyright `NOTICE`.
- Installed `whisper-cpp` (1.9.6, bringing `ggml` 1.1.1 and `llama.cpp` 1.1.0) via Homebrew.
- Installed Racket packages `brag` and `ollama` (`Bogdanp/racket-ollama`) onto existing Racket v9.3 alongside `racketscript-compiler`.
- Documented architecture decisions in `docs/adr/` (ADRs 0001–0005).

---

## Next Plan (v2 — Security, Site Builder, Graphics, Tiny LinkedIn, Map, Passkey Edge Auth & Tutorial)

### v2 Goals & Priority Alignment (P0–P6)

1. **P0 — Public Repository, Git History & CI/Actions Security Audit:** Verify zero leaked tokens, credentials, `.env` contents, or unintended artifacts across all Git history (`git log --all`), harden `.github/workflows/{ci,pages}.yml` (SHA-pinned actions and explicit least-privilege `permissions`), remove machine-specific hardcoded paths from `mise.toml`, and add an automated hygiene check to CI.
2. **P1 — Obvious Site Creation, Blog/Wiki Editing & Wizard Mode:** Make the connection between the adventure UI and Laravel-style site creation immediately visible in the live demo (`#lang lsl` -> routes, schemas, middleware), support loading arbitrary `.lsl` specs (`--world`), add live `update`/editing of records, and provide both a **Browse / Reader Mode** (clean blog/wiki/site view) and a **Wizard / Edit Mode** (live authoring of posts, wiki pages, profiles, and `.lsl` site specs).
3. **P2 — Upgraded Room & Character Graphics:** Keep the amber/magenta Sierra noir mood while replacing the basic placeholder SVGs and CSS stick figure with rich 16:9 VGA/illustrated room plates, animated Canvas 2D atmosphere (rain, neon flicker, warm dust motes), multi-frame walk-cycle character sprites, and Sierra SCI-style priority/occlusion foreground layers while keeping `<button>` hotspots synchronized and accessible.
4. **P3 — Tiny LinkedIn Example (`examples/tiny-linkedin.lsl`):** Ship a playable `#lang lsl` application/game modeling a professional contact rolodex, linked web pages/profiles, connections/endorsements, and CV entries (roles, bios, skills) with deterministic full-text search across both SQLite (FTS5) and the RacketScript browser bundle (`core/search.rkt`).
5. **P4 — Map / Yellow Pages (Hand-Drawn Sitemap, TOC & Quick Travel):** Provide an in-game hand-drawn navigation item themed per world (`Bar Map`, `Table of Contents`, `Yellow Pages`) showing connected rooms/routes, `"You are here"` position, lock/auth badges, and one-click **Quick Travel** (enforcing `Before`/`Check` room-entry guards), serving as the adventure equivalent of a website Sitemap and Table of Contents.
6. **P5 — Self-Registration Passkey Auth & Always-Free Edge Public Demo (Cloudflare Workers + D1):** Enable real multi-user self-registration and passwordless WebAuthn Passkey authentication so visitors can create, edit (Wizard Mode), and publish persistent sites (`/u/<handle>/<slug>`). Host on **Cloudflare Workers + Cloudflare D1 (SQLite)** (always-free tier: Workers free plan + D1 5M rows read/day, 100k rows written/day, 5 GB storage, same-origin HTTPS static assets + API) instead of Bunny.net (14-day trial then \$1/mo minimum, noted as an optional paid alternative in ADR 0007), while retaining GitHub Pages as the offline browser-only sandbox with a visible link to the live Edge Auth demo.
7. **P6 — Official Tutorial Mirroring `laravel/rust-framework` (`docs/tutorial/`):** Author a hands-on multi-chapter tutorial mirroring the section order and developer progression of the official Laravel for Rust documentation (`installation.md` -> `lifecycle.md`/`handlers.md` -> `routing.md`/`middleware.md` -> `models.md`/`model-relationships.md`/`migrations.md`/`search.md` -> `inertia.md`/`views.md` -> `authentication.md`/`deployment.md` -> `testing.md`), backed by a side-by-side concept crosswalk and automated `#lang lsl` snippet verification (`scripts/check_tutorial_snippets.py`).

---

### v2 Settled Design Decisions

1. **Security & CI Hygiene Baseline (P0):**
   - Scan every commit and blob in Git history (`git log --all` + automated pattern/binary scan via `scripts/check_repo_hygiene.py`), publishing findings and remediation notes in `docs/SECURITY_AUDIT.md`.
   - Pin third-party GitHub Actions (`actions/checkout`, `Bogdanp/setup-racket`, `actions/setup-node`, `actions/configure-pages`, `actions/upload-pages-artifact`, `actions/deploy-pages`) to immutable full commit SHAs with version comments, and declare explicit `permissions: contents: read` on `ci.yml`.
   - Replace machine-local absolute user paths (`/Users/...`) in tracked repo config such as `mise.toml` with portable PATH/mise-relative invocations, keeping machine-local paths confined to developer tooling notes where appropriate.
2. **Portable Update & Full-Text Search (`core/search.rkt`, P1 + P3):**
   - Keep `core/search.rkt` strictly inside `#lang racket/base` so RacketScript compiles the exact same tokenizer, inverted/substring + field-weighted scorer (`name`, `kind`, `properties` text, room descriptions) to ES6 JS.
   - Support an explicit `(action 'update <target> #f <payload>)` path cleanly in `core/rulebooks.rkt` (including prose rules such as `Carry out editing a Post: ...` / `Instead of updating ...`) alongside `POST/PUT/PATCH` HTTP routes so Wizard Mode edits and adventure edits share one validation pipeline.
   - Mirror search on the native server (`adapters/server/db.rkt` + `http.rkt` `GET /api/search?q=...`) using SQLite FTS5 (`lsl_search_fts` virtual table kept in sync inside `save-world-state!`, with `LIKE` fallback if FTS5 is absent).
3. **Multi-World Compilation & `--world` Flag (P1 + P3):**
   - Extend `adapters/cli/artisan.rkt` and `adapters/server/main.rkt` with `--world <file.lsl>` (defaulting to `examples/leftys-crud-bar.lsl`) so any custom site spec can migrate SQLite, list routes, open `tinker`, and serve immediately.
   - Extend `adapters/browser/entry.rkt` to bundle the built-in showcase worlds (`leftys-bar`, `blog-wiki`, `tiny-linkedin`) behind `listWorlds()`, `selectWorld(worldId)`, and per-world `IndexedDB` keys in `storage.js` (`current:<worldId>`) plus `#world=` / `?world=` URL deep-linking.
4. **Triple Interface Mode & Site-Builder Bridge (P1):**
   - Add a persistent top mode switcher (`Adventure` | `Browse Site` | `Wizard / Build Site`) rendered by `adapters/browser/web/modes.js` over the exact same `window.lslApp` transport and live world state:
     - **Adventure:** Classic Sierra/SCI viewport + SCUMM verbs + Zork/voice parser.
     - **Browse Site:** Laravel-style multi-page web reader rendering room routes (`/posts`, `/wiki`, `/rolodex`, `/cv`, `/pages`), search bar (`/api/search`), and live entity cards/articles without game chrome.
     - **Wizard / Build Site:** Visual CRUD editor + `.lsl` Site Blueprint inspector showing the live mapping (`Kind -> SQLite table`, `Room -> HTTP route`, `Before/Check -> Auth guard`) plus quick site-starter wizard (Blog, Wiki, Rolodex/Tiny LinkedIn, Bar CRUD) that updates records and exports runnable `#lang lsl` source.
5. **Upgraded Graphics Pipeline (P2, ADR 0006):**
   - Author cohesive 1280x720 (16:9) VGA/SCI-inspired noir artwork plates per room (`back-alley`, `leftys-bar`, `vip-lounge`, plus showcase rooms for `blog-wiki` and `tiny-linkedin`) via `image-generator` / scripted raster pipeline + Pillow/`ffmpeg` WebP/PNG optimization (`<= 300 KB` per plate), foreground occlusion cutouts (`*-fg.png`), a multi-frame walk/idle sprite sheet (`larry-sheet.png`), and `adapters/browser/web/assets/manifest.json` mapping `room.id`/backdrop stems to plate/occlusion/effect/walk-polygon metadata (preserving `"alley.svg"`, `"bar.svg"`, `"vip.svg"` in `.lsl` specs so `test-lang.rkt` stays green).
   - Build a deterministic Python asset-check + WebP/PNG size budget gate (`scripts/check_assets.py`) integrated into `scripts/build_browser.py` so every plate stays compact for GitHub Pages.
   - Render via `adapters/browser/web/stage.js`: layered backdrop -> depth-sorted sprites -> foreground occlusion -> Canvas 2D ambient rain/neon/glow particles -> existing synchronized `<button>` hotspot overlay and `prefers-reduced-motion` pause fallback.
6. **Hand-Drawn Map / Yellow Pages & Quick Travel (P4):**
   - Add a canonical `travel` verb (`travel <room>`, `goto <route>`, `map`) in `core/` so Quick Travel executes through standard `Before`/`Check`/`Instead`/`Carry out`/`Report` room-entry rulebooks (never bypassing `401` auth or lock guards).
   - Provide a portable `(build-sitemap-data state)` builder returning room nodes, routes, exit edges, current-room indicator, entity counts, lock status, and 2D map coordinates, exposed via `GET /api/sitemap` and `adapters/browser/entry.rkt` `getSitemap(worldId)`.
   - Implement `adapters/browser/web/map.js` to render a hand-drawn ink/paper SVG map modal/panel in **Adventure** mode (opened via toolbar button, clicking the world's `Bar Map` / `Table of Contents` / `Yellow Pages` inventory item, or typing `map` / `use yellow pages`) and an equivalent Sitemap & Table of Contents navigation drawer in **Browse Site** mode.
7. **Multi-User Passkey Auth & Free-Tier Edge Hosting (P5, ADR 0007):**
   - **Same-origin Cloudflare Workers + D1 (`adapters/edge/cloudflare/`):** Serve compiled `dist/` assets alongside `/api/auth/*`, `/api/sites/*`, and public `/u/<handle>/<slug>` pages from one HTTPS origin so WebAuthn RP ID matches automatically and `HttpOnly; Secure; SameSite=Lax` session cookies stay first-party.
   - **Vetted server verification:** Use `@simplewebauthn/server` for registration/authentication options generation and cryptographic signature verification (never hand-rolling FIDO2/COSE cryptography).
   - **Native browser WebAuthn client (`adapters/browser/web/auth.js`):** Call native browser APIs directly (`PublicKeyCredential.getClientCapabilities()`, `parseCreationOptionsFromJSON()`, `parseRequestOptionsFromJSON()`, `credential.toJSON()`) with pinned `webauthn-polyfills` + SRI fallback, discoverable credentials (`residentKey: "required"`, `requireResidentKey: true`, `allowCredentials: []`), `userVerification: "preferred"` persisted server-side in the session challenge, Conditional UI autofill (`autocomplete="username webauthn"`, `mediation: "conditional"`, `AbortController`), server-provided `rpId` (never `window.location.hostname`), segregated `try/catch` invoking feature-detected `PublicKeyCredential.signalUnknownCredential()` on orphaned registration failure or HTTP `404` login, and AAGUID used for UX provider hints only.
   - **D1 SQLite persistence:** Tables `users`, `passkey_credentials` (`id`, `passkey_user_id`, `credential_public_key`, `credential_device_type`, `credential_backed_up`, `aaguid`, `transports`, `counter`, `registered_at`, `last_used_at`), single-use expiring `auth_challenges`, `sessions`, and multi-tenant `sites` (`owner_user_id`, `slug`, `world_template`, `state_json`, `published`) deployed optionally via `.github/workflows/deploy-edge.yml` (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`).
8. **Laravel-for-Rust-Mirrored Tutorial (`docs/tutorial/`, P6):**
   - Mirror `laravel/rust-framework/docs/` progression step by step using a real playable Tiny LinkedIn / Blog-Wiki build-along:
     - `README.md` (mirrors `documentation.md` index + Laravel Rust -> `#lang lsl` concept crosswalk)
     - `01-installation.md` (mirrors `installation.md`, `development.md`, `structure.md` using `mise`, `raco`, `artisan`)
     - `02-lifecycle-and-rulebooks.md` (mirrors `lifecycle.md`, `handlers.md` via `(verb direct indirect payload)` and 5-phase rulebooks)
     - `03-routing-and-middleware.md` (mirrors `routing.md`, `middleware.md`, `urls.md` via Rooms, Exits, `Before`/`Check` guards, and `route:list` / Map Sitemap)
     - `04-models-database-and-search.md` (mirrors `models.md`, `model-relationships.md`, `migrations.md`, `search.md` via Kinds, `relates`, hybrid SQLite/FTS5, and `core/search`)
     - `05-frontend-modes-and-graphics.md` (mirrors `inertia.md`, `views.md`, `templates.md` via RacketScript bundle, Adventure/Browse/Wizard modes, and Canvas 2D SCI stage)
     - `06-authentication-and-deployment.md` (mirrors `authentication.md`, `authorization.md`, `deployment.md` via Passkey WebAuthn + GitHub Pages / Cloudflare Workers)
     - `07-testing.md` (mirrors `testing.md` via `rackunit`, Node 24 smoke tests, and Worker tests)
   - Verify every `#lang lsl` snippet in `docs/tutorial/` compiles under `#lang lsl` and RacketScript via `scripts/check_tutorial_snippets.py` so docs never rot.

---

### v2 Parallel Execution Topology (Waves 7–12 for `/teamwork`)

```mermaid
flowchart LR
    W7["Wave 7: PR 17 (P0 Security Audit & CI Hardening)"]

    W7 --> PR18["Wave 8: PR 18 (core/search & update rules)"]
    W7 --> PR20["Wave 8: PR 20 (blog-wiki.lsl & tiny-linkedin.lsl)"]
    W7 --> PR21["Wave 8: PR 21 (ADR 0006, VGA plates, manifest & sprites)"]

    PR18 --> PR19["Wave 9: PR 19 (SQLite FTS5, MIME & --world CLI/server)"]
    PR20 --> PR19
    PR18 --> PR22["Wave 9: PR 22 (Multi-world browser bridge & search)"]
    PR20 --> PR22
    PR21 --> PR23["Wave 9: PR 23 (Canvas 2D SCI stage renderer)"]

    PR19 --> PR24["Wave 10: PR 24 (Browse, Wizard & Site Builder UI)"]
    PR22 --> PR24
    PR23 --> PR24
    PR22 --> PR25["Wave 10: PR 25 (Cloudflare Workers + D1 Passkey Auth API)"]

    PR24 --> PR26["Wave 11: PR 26 (Browser Passkey Client UI & Edge Deploy)"]
    PR25 --> PR26
    PR24 --> PR27["Wave 11: PR 27 (Tutorial mirroring laravel/rust-framework)"]
    PR25 --> PR27

    PR26 --> PR28["Wave 12: PR 28 (v2 E2E smoke, docs & live release)"]
    PR27 --> PR28
```

### v2 Worker Rules (Coordinator & Subagents)

1. **Disjoint Worktrees:** Each parallel worker in Wave 8, Wave 9, Wave 10, and Wave 11 uses `Workspace: "share"` branched from current `origin/main` after the prior wave squash-merges.
2. **Strict File Ownership:** Workers only touch files assigned to their PR in the matrix below. `scripts/build_browser.py`, `adapters/browser/web/index.html`, `adapters/browser/web/app.js`, and `adapters/browser/web/style.css` are modified sequentially by a single owner per wave (Wave 8 PR 20 compiles standalone `.lsl` examples without waiting on PR 18 grammar extensions; Wave 9 splits `adapters/server/*` + `adapters/cli/*` in PR 19 from `entry.rkt` + `storage.js`/`transport.js` in PR 22 and `stage.js` in PR 23; Wave 10 splits `adapters/browser/web/*` UI integration in PR 24 from `adapters/edge/cloudflare/*` backend Worker + D1 auth API in PR 25; Wave 11 splits `auth.js` + `deploy-edge.yml` in PR 26 from `docs/tutorial/*` in PR 27).
3. **Merge Gate per PR:** `mise run test`, `mise run build-browser`, `mise run smoke-browser`, and (from PR 17 onward) `python3 scripts/check_repo_hygiene.py` pass before pushing; Coordinator opens the PR, waits for `CI/test`, and squash-merges into `main`.

---

### v2 12-PR Roadmap & File Ownership Matrix

| Wave | PR | Priority | Branch | Owned Files | Shared File Updates | Acceptance Gate |
| --- | --- | --- | --- | --- | --- | --- |
| 7 | 17 | P0 | `chore/security-audit-and-ci-hardening` | `PLAN.md`, `docs/SECURITY_AUDIT.md`, `scripts/check_repo_hygiene.py` | `.github/workflows/ci.yml`, `.github/workflows/pages.yml`, `mise.toml`, `.gitignore` | `check_repo_hygiene.py` + `git log --all` clean + SHA-pinned CI green |
| 8 | 18 | P1, P3, P4 | `feat/core-search-and-update` | `core/search.rkt`, `tests/test-search.rkt` | `core/actions.rkt`, `core/rulebooks.rkt`, `core/parser.rkt`, `lang/grammar.rkt`, `lang/expander.rkt`, `tests/test-rulebooks.rkt`, `tests/test-parser.rkt` | `raco test` + `racks` compiles `core/search.rkt`, `travel` / `build-sitemap-data`, & updated rulebooks/synonyms |
| 8 | 20 | P1, P3, P4 | `feat/multi-world-examples` | `examples/blog-wiki.lsl`, `examples/tiny-linkedin.lsl`, `tests/test-examples-v2.rkt` | `examples/leftys-crud-bar.lsl` (add `Bar Map` item, preserve SVG backdrop fields) | `raco test` + `build-browser` + `smoke-browser` + `racks` compile all specs using baseline `#lang lsl` effects |
| 8 | 21 | P2 | `feat/vga-room-plates-and-sprites` | `docs/adr/0006-canvas-sci-graphics-pipeline.md`, `scripts/check_assets.py`, `adapters/browser/web/assets/manifest.json`, `adapters/browser/web/assets/{alley,bar,vip}-plate.{webp,png}`, `adapters/browser/web/assets/{bar,vip}-fg.png`, `adapters/browser/web/assets/larry-sheet.png`, `adapters/browser/web/assets/{blog,linkedin}-plate.{webp,png}` | — | `check_assets.py` verifies dimensions, aspect ratios, alpha masks, `manifest.json`, and size budgets (`<= 300 KB`/plate) |
| 9 | 19 | P1, P3, P4 | `feat/sqlite-fts5-and-world-cli` | `tests/test-fts-and-world-cli.rkt` | `adapters/server/db.rkt`, `adapters/server/http.rkt` (`.webp`/`.json` MIME + `/api/search` + `/api/sitemap`), `adapters/server/main.rkt`, `adapters/cli/artisan.rkt`, `tests/test-db.rkt`, `tests/test-server.rkt`, `tests/test-cli.rkt` | `raco test` (`GET /api/search?q=...`, `GET /api/sitemap`, SQLite FTS5 sync, `--world` on all 3 `.lsl` files) |
| 9 | 22 | P1, P3, P4 | `feat/browser-multi-world-and-search` | `scripts/smoke_v2_worlds.mjs` | `adapters/browser/entry.rkt`, `adapters/browser/web/storage.js`, `adapters/browser/web/transport.js`, `scripts/build_browser.py`, `scripts/smoke_browser_bundle.mjs` | Node 24 smoke tests keep backward-compatible `entry.rkt` signatures, switch worlds, return `getSitemap(state)`, run `travel`, persist per-world IndexedDB, edit & search |
| 9 | 23 | P2 | `feat/canvas-sci-stage-renderer` | `adapters/browser/web/stage.js` | `tests/test-stage-smoke.mjs` | Standalone Canvas/asset stage module loads `manifest.json` plates/sprites/occlusion, respects reduced motion, passes Node smoke check |
| 10 | 24 | P1, P2, P3, P4 | `feat/browse-wizard-and-site-builder-ui` | `adapters/browser/web/modes.js`, `adapters/browser/web/map.js` | `adapters/browser/web/index.html`, `adapters/browser/web/style.css`, `adapters/browser/web/app.js`, `scripts/smoke_browser_bundle.mjs` | Unified `Adventure` / `Browse` / `Wizard` UI works across all 3 worlds + hand-drawn Map/Yellow Pages quick travel + Sitemap/TOC + Canvas stage |
| 10 | 25 | P5 | `feat/edge-passkey-auth-worker` | `docs/adr/0007-edge-passkey-auth-cloudflare-d1.md`, `adapters/edge/cloudflare/{wrangler.toml,package.json,schema.sql,src/worker.js}`, `scripts/test_edge_worker.mjs` | `mise.toml` (`dev-edge`, `test-edge` tasks) | Offline Node 24 (`node:sqlite` D1 shim + `@simplewebauthn/server` / fixture checks) WebAuthn & site CRUD tests pass (`test_edge_worker.mjs`) |
| 11 | 26 | P5 | `feat/browser-passkey-client-ui` | `adapters/browser/web/auth.js`, `.github/workflows/deploy-edge.yml` | `adapters/browser/web/{index.html,style.css,app.js,modes.js,transport.js}`, `scripts/smoke_browser_bundle.mjs` | Native Passkey client flow (`Conditional Get`, `signalUnknownCredential` gating), Edge session publishing, and bundle smoke tests pass |
| 11 | 27 | P6 | `docs/tutorial-laravel-rust-mirror` | `docs/tutorial/{README,01-installation,02-lifecycle-and-rulebooks,03-routing-and-middleware,04-models-database-and-search,05-frontend-modes-and-graphics,06-authentication-and-deployment,07-testing}.md`, `scripts/check_tutorial_snippets.py` | — | `check_tutorial_snippets.py` parses & compiles every `#lang lsl` snippet across all chapters cleanly |
| 12 | 28 | P0–P6 | `docs/v2-demo-qa-and-release` | `tests/test-v2-e2e.rkt` | `README.md`, `PLAN.md`, `docs/adr/README.md`, `.github/workflows/ci.yml` | Full `mise run test`, `build-browser`, `smoke-browser`, `test-edge`, `check_repo_hygiene.py`, `check_tutorial_snippets.py`, and Pages/Edge deploy checks green |

---

### Step-by-Step Feature Sketches & Storyboards (PRs 17–28)

#### PR 17 (`chore/security-audit-and-ci-hardening`, P0) — Repo History Audit & CI Hardening
- **Feature unlocked:** Verifies `e12e/leisure-suit-laravel` is safe as a public repository across working tree, full Git commit/blob history, and GitHub Actions workflows, enforcing automated hygiene checks on every future PR.
- **Sketch:**
  ```text
  $ python3 scripts/check_repo_hygiene.py --all-history
  [ok] 0 secret patterns (ghp_, github_pat_, sk-, Bearer, .env blobs) across 48 commits / 312 blobs
  [ok] 0 forbidden artifacts (.bin, .gguf, .wav, .sqlite, .env) tracked in git
  [ok] .github/workflows/{ci,pages}.yml actions pinned to 40-char commit SHAs with explicit permissions
  [ok] mise.toml free of host-specific /Users/<handle>/ paths
  ```

#### PR 18 (`feat/core-search-and-update`, P1 + P3 + P4) — Portable Full-Text Search, Editing, Quick Travel & Adventure Synonyms
- **Feature unlocked:** Pure portable `core/search.rkt` searches records by keyword across names, kinds, room locations, and text properties (`rank` + snippet highlighting); `core/rulebooks.rkt` handles typed `update`/`edit` actions and the `travel <room>` Quick Travel action cleanly under `Before`/`Check`/`Instead`/`Carry out`/`Report` rules; `(build-sitemap-data state)` computes the room/route graph; and `core/parser.rkt` expands classic Infocom/Sierra/SCUMM verb, direction, and multi-word synonyms (retaining `get` -> `take` and adding classic text-adventure phrasing plus `search`).
- **Expanded Parser Synonym Coverage (`core/parser.rkt`):**
  - `take`: `get` (already mapped), `grab`, `pick up`, `pickup`, `collect`, `acquire`, `snag`, `fetch`
  - `drop`: `put down`, `discard`, `toss`, `leave`
  - `examine`: `x`, `inspect`, `read`, `check`, `look at`, `view`, `study`, `check out`
  - `go`: `walk`, `walk to`, `head`, `head to`, `move`, `enter`, `step`, `exit`, `climb`, `get in`, `get out`, `inside`, `outside`, `upstairs`, `downstairs`
  - `travel`: `fast travel`, `warp`, `sitemap` (direct Quick Travel alias alongside `travel <room>`)
  - `use`: `flash`, `show`, `give`, `present`, `open`, `close`, `push`, `pull`, `activate`, `drink`, `sip`, `wear`
  - `talk`: `speak`, `ask`, `chat`, `chat with`, `greet`, `hello`, `hail`
  - `order`: `buy`, `pour`, `serve`, `request`
  - `search` (canonical verb): `find`, `lookup`, `look up`, `query`, `filter`
  - `update`: `edit`, `patch`, `rename`, `modify`, `change`, `revise`
  - `delete`: `void`, `cancel`, `del`, `remove`, `erase`, `trash`
  - `help`: `h`, `?`, `verbs`, `commands`
- **Sketch:**
  ```racket
  ;; Classic adventure phrasing resolves cleanly to canonical actions
  (parse-command s0 "get the badge")            ; => (parse-ok (action 'take 'id-card #f (hasheq)))
  (parse-command s0 "pick up id card")          ; => (parse-ok (action 'take 'id-card #f (hasheq)))
  (parse-command s0 "find compiler")            ; => (parse-ok (action 'search "compiler" #f (hasheq)))

  ;; Update record payload via rulebook
  (execute-action s1 (action 'update 'post-welcome #f (hasheq 'title "Hello v2" 'body "Updated prose")))
  ;; => status: 200, diffs: [{"type":"update","id":"post-welcome"}], updated state

  ;; Search across worlds (compiles identically in Racket + RacketScript JS)
  (search-world s1 "racket full-text")
  ;; => ((search-hit 'post-welcome 'post "Hello v2" 'posts-desk 9.5 "...racket full-text..."))

  ;; Quick Travel obeys room-entry middleware rules (401 if unauthenticated)
  (execute-action s0 (action 'travel 'vip-lounge #f (hasheq)))
  ;; => status: 401 ("VIPs only. Flash your ID card first.")
  ```

#### PR 19 (`feat/sqlite-fts5-and-world-cli`, P1 + P3 + P4, Wave 9) — SQLite FTS5 Search, Sitemap API, `.webp`/`.json` MIME & `--world` Support
- **Feature unlocked:** `adapters/server/db.rkt` creates and syncs an `lsl_search_fts` FTS5 index alongside typed tables, `http.rkt` exposes `GET /api/search?q=<query>`, `GET /api/sitemap`, and `.webp`/`.json` static MIME types, and both `artisan` CLI and `lsl-server` accept `--world <path/to/app.lsl>` (verified against `leftys-crud-bar.lsl`, `blog-wiki.lsl`, and `tiny-linkedin.lsl`).
- **Storyboard:**
  ```text
  $ mise run artisan -- --world examples/tiny-linkedin.lsl route:list
  GET    /directory               Directory (Search/Browse contacts)
  GET    /directory/contacts      Index Contacts
  POST   /directory/contacts      Create Contact (auth/rules enforced)
  GET    /api/sitemap             Room/route graph ("You are here", locks, coordinates)
  GET    /api/search?q=compiler   SQLite FTS5 match -> Ranked Contact/CV/Page JSON hits
  ```

#### PR 20 (`feat/multi-world-examples`, P1 + P3 + P4, Wave 8) — Blog/Wiki, Tiny LinkedIn & World Map Items
- **Feature unlocked:** Adds two complete playable `.lsl` applications alongside an updated `leftys-crud-bar.lsl`, each carrying its own themed navigation map item (`The Bar Map`, `The Table of Contents`, `The Yellow Pages`), authored strictly with existing baseline `#lang lsl` grammar effects (`refuse`, `say`, `set`, `create`, `delete`) so Wave 8 compiles independently and preserves `"alley.svg"`, `"bar.svg"`, and `"vip.svg"` in `leftys-crud-bar.lsl`:
  1. `examples/leftys-crud-bar.lsl` — Adds `The Bar Map` inventory/scenery navigation item for `/alley`, `/bar`, `/vip`.
  2. `examples/blog-wiki.lsl` — Editorial room (`/site`), Wiki room (`/wiki`), Drafts archive (`/drafts`), `The Table of Contents` item, typed `Post` and `WikiPage` kinds (`title`, `slug`, `body`, `published`), author auth badge guard, and live `create`/`delete` rulebooks (while `update` edits use core's generic `update` handler wired in PR 18).
  3. `examples/tiny-linkedin.lsl` — Networking Lobby (`/lobby`), Contact Rolodex (`/rolodex`), CV Studio (`/cv`), `The Yellow Pages` rolodex directory item, typed `Contact` (`name`, `headline`, `company`, `website`, `email`), `WebPage` (`title`, `url`, `summary`), and `Experience` (`role`, `company`, `years`, `skills`), `Connection` / `Endorsement` relations, and full-text searchable directory.
- **Sketch (`tiny-linkedin.lsl` excerpt):**
  ```lsl
  Title is "Tiny LinkedIn".
  The Yellow Pages is a thing in Networking Lobby.
  A Contact is a kind of thing.
  A Contact has a text called name and a text called headline and a text called company and a text called url.
  An Experience is a kind of thing.
  An Experience has a text called role and a text called summary and a text called skills.
  Endorse relates one Contact to various Experiences.
  ```

#### PR 21 (`feat/vga-room-plates-and-sprites`, P2, Wave 8) — Illustrated Noir Room Plates, Manifest & Sprite Assets
- **Feature unlocked:** High-craft 1280x720 Sierra SCI/VGA-inspired pixel/illustrated plates produced via `image-generator` / scripted raster pipeline and Pillow/`ffmpeg` optimization (`<= 300 KB`/plate) with cohesive midnight/amber-neon lighting (`alley-plate`, `bar-plate`, `vip-plate`, `blog-plate`, `linkedin-plate`), counter/railing foreground occlusion PNGs with transparency (`bar-fg.png`, `vip-fg.png`), multi-frame protagonist walk/idle sprite sheet (`larry-sheet.png`), and `adapters/browser/web/assets/manifest.json` mapping room IDs to plates/occlusion/effects/walk polygons, validated by `scripts/check_assets.py`.
- **Sketch (Layer Stack):**
  ```text
  z=0  Background Plate (1280x720 atmospheric VGA alley/bar/vip artwork)
  z=1  Dynamic Atmosphere Canvas (drizzle rain, amber neon sign pulse, smoke/dust)
  z=2  Interactive Entities & Multi-frame Depth-scaled Larry Sprite
  z=3  Foreground Occlusion Cutout (bar counter top, VIP velvet rope, foreground railing)
  z=4  Accessible <button> Hotspot Overlays aligned with world hotspot coordinates
  ```

#### PR 22 (`feat/browser-multi-world-and-search`, P1 + P3 + P4) — Multi-World Browser Bridge, Sitemap & Search
- **Feature unlocked:** RacketScript compiles all three worlds (`leftys-bar`, `blog-wiki`, `tiny-linkedin`) into `dist/` via `adapters/browser/entry.rkt`, exposes `selectWorld(id)`, `getSitemap()`, `travelTo(roomId)`, and `searchWorld(query)` in `transport.js`, and namespaces `IndexedDB` state per world in `storage.js`.
- **Sketch:**
  ```js
  const transport = await createTransport({ worldId: "tiny-linkedin" });
  await transport.init();
  const sitemap = await transport.getSitemap();
  // => { currentRoom: "lobby", rooms: [{ id: "rolodex", route: "/rolodex", locked: false }, ...] }
  await transport.runAction("travel", "rolodex");
  const hits = await transport.search("racket compiler");
  // Uses GET ./api/search?q=... on native server, or entry.searchWorld(...) on GitHub Pages
  ```

#### PR 23 (`feat/canvas-sci-stage-renderer`, P2) — Canvas 2D SCI Stage & Reduced-Motion Controller
- **Feature unlocked:** `adapters/browser/web/stage.js` drives animated Canvas layers (rain streaks in alley, flickering neon & bottle glint in bar, mezzanine shimmer in VIP), depth-scaled character walk animation across waypoints, foreground occlusion compositing, and automatic static fallback when `prefers-reduced-motion: reduce` is active.
- **Sketch:**
  ```text
  Click hotspot at x=58%, y=56% ->
    stage.walkTo(58, 76) animates 4-frame walk cycle along floor polygon
    sprite scales smoothly by Y-depth (0.72x back wall -> 1.05x foreground)
    drawn behind bar-fg.png counter lip before action callback fires
  ```

#### PR 24 (`feat/browse-wizard-and-site-builder-ui`, P1 + P2 + P3 + P4) — Browse, Wizard, Map & Site Builder UI
- **Feature unlocked:** Unified frontend cleanly presents both sides of *Leisure Suit Laravel*:
  - **World Picker (`Lefty's Bar` | `Blog / Wiki` | `Tiny LinkedIn`):** Switch playable apps immediately in the demo (updating URL hash/query).
  - **Interface Switcher (`Adventure` | `Browse Site` | `Wizard / Build Site`):**
    - *Adventure:* Upgraded Canvas 2D Sierra stage + SCUMM verbs + parser + voice controls + **Map / Yellow Pages** quick-travel modal.
    - *Browse Site:* Website view rendering live records (Blog posts / Wiki pages / Tiny LinkedIn contact cards, CV timeline, clickable external/internal page links, full-text search bar, and a synchronized Sitemap / Table of Contents sidebar).
    - *Wizard / Build Site:* Live authoring forms (create/edit blog posts, wiki pages, contacts, CV roles; toggle auth guard; inspect generated SQLite tables, REST routes, and downloadable `#lang lsl` starter template for creating your own site).
  - **Hand-Drawn Map / Yellow Pages (`adapters/browser/web/map.js`):** Renders a hand-drawn ink/paper SVG route map (`[You are here]` pin, dotted paths, lock icons, entity counts) with one-click Quick Travel buttons (`travel <room>`) respecting middleware rules, triggered from the top bar, inventory map item (`Bar Map` / `Table of Contents` / `Yellow Pages`), or parser commands.
- **Storyboard:**
  ```text
  [Header: World: Tiny LinkedIn v | Mode: ( ) Adventure  (•) Browse Site  ( ) Wizard / Build Site | [Yellow Pages / Map]]
  +-----------------------------------------------------------------------------------+
  | Browse Site: /rolodex                      Search: [ compiler          ] [Search] |
  |   1. Ada Vance — Systems Architect @ Paren Labs  |  CV: Racket, SQLite, WASM      |
  |      Web: https://parenlabs.example/ada   [Open Page] [Inspect in Adventure]      |
  +-----------------------------------------------------------------------------------+
  Click [Yellow Pages / Map] -> Hand-Drawn Map / Sitemap & TOC:
     (• Lobby /lobby [You are here]) --- [Rolodex /rolodex] --- [CV Studio /cv]
     Click [Quick Travel -> CV Studio] -> executes `travel cv-studio` through rulebooks
  Switch to [Wizard / Build Site] -> Edit Headline / Add CV Skill -> Saves via action 'update'
  Switch back to [Adventure] -> Updated card & dialogue reflect immediately in room view.
  ```

#### PR 25 (`feat/edge-passkey-auth-worker`, P5, Wave 10) — Cloudflare Workers + D1 Passkey Auth & Multi-Tenant Sites API
- **Feature unlocked:** Free-tier Cloudflare Worker + D1 backend (`adapters/edge/cloudflare/`) serving compiled static assets and authenticated per-user site endpoints on one origin, using `@simplewebauthn/server` for FIDO2 verification, single-use challenge persistence, `HttpOnly; Secure; SameSite=Lax` sessions, and public `/u/<handle>/<slug>` site reads alongside owner-protected Wizard mutations. Tested offline in Node 24 via `scripts/test_edge_worker.mjs` using `node:sqlite` (in-memory D1 shim) + `@simplewebauthn/server` fixtures (no Cloudflare secrets or network access required in CI).
- **Sketch (Endpoints & Schema):**
  ```text
  D1 Tables: users | passkey_credentials | auth_challenges (TTL 5m) | sessions | sites
  POST /api/auth/register/options  { handle, displayName } -> residentKey:"required", userVerification:"preferred"
  POST /api/auth/register/verify   -> verifies attestation (UP required, UV optional), mints session cookie
  POST /api/auth/login/options     -> allowCredentials: [], persists expectedUV in challenge row
  POST /api/auth/login/verify      -> returns 404 if credential unknown (triggers client Signal API)
  GET  /u/:handle/:slug            -> public Browse/Adventure snapshot
  PUT  /api/sites/:slug/action     -> session-verified owner executes Wizard/Parser mutation into D1
  ```

#### PR 26 (`feat/browser-passkey-client-ui`, P5) — Native WebAuthn Passkey UI, Published Site Sharing & Edge Deploy Workflow
- **Feature unlocked:** Adds `adapters/browser/web/auth.js` for self-registration and passkey login inside the Edge-hosted demo (with graceful disabled notice when opened offline on static GitHub Pages plus link to the live Edge instance), Wizard "Publish Site to URL" drawer generating `/u/<handle>/<slug>`, and `.github/workflows/deploy-edge.yml` to deploy `dist/` + Worker on push when `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_D1_DATABASE_ID` secrets are set.
- **Storyboard:**
  ```text
  [Edge Demo Header: Account: (Sign In with Passkey | Register Passkey) | [Published: /u/ada/tiny-linkedin]]
    1. Visitor focuses dedicated Passkey Sign-In dialog input (autocomplete="username webauthn" autofill active)
       or clicks "Register Passkey" -> PublicKeyCredential.getClientCapabilities() checked first.
    2. Browser invokes navigator.credentials.create/get with server-provided rpId;
       failed verify or HTTP 404 triggers feature-detected PublicKeyCredential.signalUnknownCredential().
    3. Signed-in user switches to [Wizard / Build Site], edits posts/contacts, and clicks [Publish Site],
       making https://<worker-host>/u/ada/tiny-linkedin immediately browsable by anyone.
  ```

#### PR 27 (`docs/tutorial-laravel-rust-mirror`, P6) — Tutorial Mirroring Official Laravel for Rust
- **Feature unlocked:** Complete `docs/tutorial/` handbook structured chapter-by-chapter after `laravel/rust-framework/docs/` (`01-installation.md` through `07-testing.md`), showing Rust-vs-LSL equivalents side-by-side (`laravel dev` vs `mise run serve`, `routes/web.rs` vs `is a room at`, middleware vs `Before`/`Check`, Eloquent/Migrations/Search vs `Kind`/`relates`/FTS5/`core/search`, Inertia vs RacketScript dual-mode UI, Auth vs WebAuthn Passkeys), with all `#lang lsl` code blocks verified by `scripts/check_tutorial_snippets.py`.
- **Sketch (Side-by-Side Crosswalk):**
  ```text
  Laravel for Rust (`laravel/rust-framework/docs/`) -> Leisure Suit Laravel (`docs/tutorial/`)
  01. installation.md + structure.md   -> 01-installation.md          (`mise`, `artisan`, `.lsl` layout)
  02. lifecycle.md + handlers.md       -> 02-lifecycle-and-rulebooks.md (`action` tuple + 5 rulebook phases)
  03. routing.md + middleware.md       -> 03-routing-and-middleware.md (`room at "/..."` + `refuse 401`)
  04. models.md + migrations.md        -> 04-models-database-and-search.md (`Kind`, `relates`, SQLite FTS5)
  05. inertia.md + views.md            -> 05-frontend-modes-and-graphics.md (`Adventure`/`Browse`/`Wizard` + Canvas)
  06. authentication.md + deployment   -> 06-authentication-and-deployment.md (Passkeys + Pages/Cloudflare D1)
  07. testing.md                       -> 07-testing.md               (`rackunit`, `racks`, Node 24 smoke)
  ```

#### PR 28 (`docs/v2-demo-qa-and-release`, P0–P6) — End-to-End Verification, Docs & Live Release
- **Feature unlocked:** Cross-stack test suite verifying all three `.lsl` apps (`leftys-crud-bar`, `blog-wiki`, `tiny-linkedin`) across Racket server + SQLite FTS5, Node 24 RacketScript bundle, and offline Cloudflare Worker mock (`test_edge_worker.mjs`), updated `README.md` linking `docs/tutorial/`, Wizard/Browse/Map/Tiny LinkedIn/v2 graphics/Passkey Edge Demo, security audit sign-off, and green GitHub Pages / Edge deploy checks.
- **Sketch:**
  ```text
  $ mise run test && mise run build-browser && mise run smoke-browser && mise run test-edge
  All rackunit tests (core search, FTS5, --world, 3 example specs, HTTP API) -> PASS
  scripts/check_repo_hygiene.py + scripts/check_assets.py + scripts/check_tutorial_snippets.py -> PASS
  GitHub Pages deploy -> HTTP 200 https://e12e.github.io/leisure-suit-laravel/
  ```

---

### v2 Component Contracts

- **Security & Hygiene Gate (`scripts/check_repo_hygiene.py`, PR 17):** Scans tracked files, `.github/workflows/*.yml`, and `git log --all` objects for secret token prefixes (`ghp_`, `github_pat_`, `AKIA`, private keys), forbidden binaries/state DBs (`.sqlite`, `.env`, `.gguf`, `.bin`, `.wav`), unpinned `uses:` tags in workflows, and host-specific user home paths (`/Users/...` in runnable configs).
- **Search, Edit, Quick Travel & Parser Synonym Contract (`core/search.rkt`, `core/rulebooks.rkt`, `core/parser.rkt`, PR 18):** Pure `#lang racket/base` functions `(search-world state query-string)` returning sorted `(search-hit id kind title room-id score snippet)` structs, `(build-sitemap-data state)` returning room nodes/edges/locks/coordinates, `(action 'travel room-id #f payload-hash)` routing Quick Travel through `Before`/`Check` entry guards, and `(action 'update target-id #f payload-hash)` validating property types (`text`/`number`/`boolean`) identically on Racket and ES6 JS, plus `core/parser.rkt` synonym coverage (`get` -> `take`, `search`/`find`/`lookup`, `map`/`travel`/`goto`, and expanded Infocom/Sierra/SCUMM verb, direction, and multi-word idioms) backed by `tests/test-parser.rkt`.
- **SQLite FTS5, Sitemap & `--world` Contract (`adapters/server/db.rkt` + `http.rkt` + `artisan.rkt`, PR 19):** Every `save-world-state!` refreshes `lsl_search_fts(entity_id, kind, name, room_id, body)` atomically in the SQLite transaction; `GET /api/sitemap` returns live room/route graph JSON; `http.rkt` serves `.webp` and `.json` static assets alongside `.svg`/`.js`/`.css`/`.html`; `--world <file.lsl>` loads any `.lsl` module exporting `world-spec` at runtime for CLI and HTTP server.
- **Multi-World Browser Entry Contract (`adapters/browser/entry.rkt`, PR 22):** Keeps existing `state`-based function signatures backward-compatible with `smoke_browser_bundle.mjs` and `transport.js`: `listWorlds()`, `initWorld(worldId = "leftys-bar")`, `getScene(state)`, `getVocabulary(state)`, `getSitemap(state)`, `searchWorld(state, query, kind = null)`, `runCommand(state, text)`, `runAction(state, verb, direct, indirect, payload)`, `getBlueprint(worldId = "leftys-bar")`, `exportState(state)`, and `importState(snapshot, worldId = "leftys-bar")`.
- **Canvas SCI Stage & Accessibility Contract (`adapters/browser/web/stage.js`, PR 23):** Draws layered plates/particles/sprites/foreground occlusion from `adapters/browser/web/assets/manifest.json` onto an `aria-hidden="true"` `<canvas>` synchronized 1:1 with the responsive `.stage-frame` box while keeping native accessible `<button>` hotspots in the DOM above it and pausing animation cleanly under `prefers-reduced-motion: reduce`.
- **Browse / Wizard / Site-Builder Contract (`adapters/browser/web/modes.js`, PR 24):** Consumes `window.lslApp` + `transport.search()` + `blueprint` metadata (`routes`, `models`, `relations`, `rules`, `lslSource`) with native semantic landmarks, sequential headings, `<label for>` form inputs, `:focus-visible`, and the single centralized `aria-live="polite"` status announcer.
- **Map / Yellow Pages & Quick Travel Contract (`adapters/browser/web/map.js`, PR 24):** Renders the hand-drawn SVG room/route graph (`<dialog>` in Adventure mode and TOC/Sitemap drawer in Browse mode) using native `<button type="button">` nodes with `aria-current="location"` on the current room, lock indicators from `getSitemap()`, Quick Travel dispatching `(action 'travel ...)`, and strictly relative `./...` asset paths.
- **Edge Passkey & Multi-Tenant Sites Contract (`adapters/edge/cloudflare/` + `adapters/browser/web/auth.js`, PRs 25–26):** Worker endpoints (`/api/auth/{register,login}/{options,verify}`, `/api/auth/{logout,me}`, `/api/sites`, `/u/<handle>/<slug>`) verify FIDO2 via `@simplewebauthn/server`, persist single-use challenges and `HttpOnly; Secure; SameSite=Lax` sessions in D1, pass offline `scripts/test_edge_worker.mjs` (`node:sqlite` D1 shim) without live cloud credentials, and pair with native browser `PublicKeyCredential` APIs (`getClientCapabilities()`, `parseCreationOptionsFromJSON()`, `parseRequestOptionsFromJSON()`, Conditional UI `AbortController` coordination, server-provided `rpId`, `signalUnknownCredential` cleanup, and AAGUID UX-only hints).
- **Tutorial & Snippet Verification Contract (`docs/tutorial/` + `scripts/check_tutorial_snippets.py`, PR 27):** Extracts every fenced `lsl` block from `docs/tutorial/*.md`, compiles each via `#lang lsl` and RacketScript, and fails CI if any tutorial example falls out of sync with the language or examples.

---

## v2 Implementation Status (Waves 7–12, Complete)

All v2 priorities (P0–P6) and Waves 7–12 (PRs 17–28) are implemented:

| Wave | PR | Priority | Status | Summary of Delivered Artifacts |
| --- | --- | --- | --- | --- |
| 7 | 17 | P0 | Complete | `docs/SECURITY_AUDIT.md`, `scripts/check_repo_hygiene.py`, SHA-pinned `.github/workflows/{ci,pages}.yml` with explicit permissions, portable `mise.toml`, hardened `.gitignore`. |
| 8 | 18 | P1, P3, P4 | Complete | `core/search.rkt`, `(build-sitemap-data state)`, `update` & `travel` rulebook execution, expanded Infocom/Sierra/SCUMM synonyms in `core/parser.rkt`, `tests/test-search.rkt`. |
| 8 | 20 | P1, P3, P4 | Complete | `examples/blog-wiki.lsl`, `examples/tiny-linkedin.lsl`, `The Bar Map` in `examples/leftys-crud-bar.lsl`, `tests/test-examples-v2.rkt`. |
| 8 | 21 | P2 | Complete | `docs/adr/0006-canvas-sci-graphics-pipeline.md`, `1280x720` noir room plates (`alley`, `bar`, `vip`, `blog`, `linkedin` in `.webp`/`.png`), `bar-fg.png`, `vip-fg.png`, `larry-sheet.png`, `manifest.json`, `scripts/check_assets.py`. |
| 9 | 19 | P1, P3, P4 | Complete | SQLite FTS5 (`lsl_search_fts`), `GET /api/search`, `GET /api/sitemap`, `.webp`/`.json` MIME types, `--world <file.lsl>` in `artisan.rkt` and `adapters/server/main.rkt`, `tests/test-fts-and-world-cli.rkt`. |
| 9 | 22 | P1, P3, P4 | Complete | Multi-world `adapters/browser/entry.rkt`, per-world `IndexedDB` (`storage.js`), `transport.js` world switching & deep-linking, `scripts/smoke_v2_worlds.mjs`. |
| 9 | 23 | P2 | Complete | `adapters/browser/web/stage.js` Canvas 2D SCI renderer with layered plates, depth-scaled sprites, occlusion, ambient particles, and `prefers-reduced-motion` fallback, `tests/test-stage-smoke.mjs`. |
| 10 | 24 | P1–P4 | Complete | `adapters/browser/web/modes.js`, `adapters/browser/web/map.js`, integrated into `index.html`, `style.css`, and `app.js` for World Picker, `Adventure` / `Browse Site` / `Wizard / Build Site`, and SVG Map / TOC / Yellow Pages Quick Travel. |
| 10 | 25 | P5 | Complete | `docs/adr/0007-edge-passkey-auth-cloudflare-d1.md`, `adapters/edge/cloudflare/{wrangler.toml,package.json,package-lock.json,schema.sql,src/worker.js}`, `scripts/test_edge_worker.mjs`, `mise.toml` `dev-edge`/`test-edge`. |
| 11 | 26 | P5 | Complete | `adapters/browser/web/auth.js` native WebAuthn passkey client + GitHub Pages fallback + Wizard publishing, `.github/workflows/deploy-edge.yml`. |
| 11 | 27 | P6 | Complete | `docs/tutorial/{README,01-installation,02-lifecycle-and-rulebooks,03-routing-and-middleware,04-models-database-and-search,05-frontend-modes-and-graphics,06-authentication-and-deployment,07-testing}.md`, `scripts/check_tutorial_snippets.py`. |
| 12 | 28 | P0–P6 | Pre-merge QA complete | `tests/test-v2-e2e.rkt`, expanded `.github/workflows/ci.yml`, `docs/adr/README.md` (`0001`–`0007`), updated `README.md` and `PLAN.md`, and release QA gates (ready for merge and live GitHub Pages / Cloudflare Workers + D1 verification). |

---

## v3 Implementation Status (Waves A–E, Complete)

| Wave | Commit | Status | Summary of Delivered Artifacts |
| --- | --- | --- | --- |
| A | `c03ac1c` | Complete | Live/GitHub discovery links, clearer World Picker & Mode Switcher UX (with `Adventure` kept as default landing mode), procedural Canvas 2D room/clipart synthesizer (`adapters/browser/web/visuals.js`). |
| B | `59dea63` | Complete | Portable runtime `#lang lsl` compiler (`core/lsl-compiler.rkt`, ADR 0010), browser Live Spec Studio in Wizard mode (`adapters/browser/web/modes.js`), custom world compilation tests. |
| C | `1a0f383` | Complete | 8 validated field types (`text`, `number`, `boolean`, `email`, `url`, `slug`, `date`, `markdown`) with `required` (`422`) and `owner` (`403`) mutation guards (`core/`, `lang/`), browser Passkey session sync, and custom `.lsl` Cloudflare Edge `site_specs` persistence + live routing. |
| D | `62841da` | Complete | Main (`POST /api/mcp`) and per-site (`POST /u/:handle/:slug/mcp`) MCP JSON-RPC 2.0 endpoints (`src/mcp.js`, `adapters/server/http.rkt`), revocable SHA-256 `/api/mcp/tokens`, `scripts/mcp_stdio_server.mjs` (`mise run mcp-stdio`), Wizard AI/MCP panel, ADR 0011, and blind/low-vision accessible audio I/O bar (`Alt+R`/`D`/`V`/`C`/`Escape`, speech rate, Describe Scene, Audio Cues earcons, `MediaRecorder` Whisper fallback, BGM ducking, dual ARIA live regions, `#room-objects-list`, `/u/:handle/:slug` accessible audio controls). |
| E | `main` | Complete | `la-midnight-rain` 6th composition + `MT-32 / 90s LA` synth engine (`core/tracker.rkt`, `adapters/browser/web/tracker.js`), `90s LA Street-Noir (Terminator / Blade Runner)` stage/CSS polish (`stage.js`, `style.css`, `index.html`, `app.js`, `assets/manifest.json`), updated `README.md`, `PLAN.md`, and regenerated `docs/provenance/TRANSCRIPT.md`. |

### v3 Component Contracts

- **Procedural Clipart & Live Spec Studio (`adapters/browser/web/visuals.js`, `core/lsl-compiler.rkt`, ADR 0010):** Custom and unplated worlds render deterministic procedural rooms, furniture, signs, and inventory icons in Canvas 2D while executing browser-compiled `#lang lsl` sources with zero server round-trips required for offline editing.
- **Typed Schema & Ownership Guards (`core/rulebooks.rkt`, `core/world.rkt`, `adapters/edge/cloudflare/`):** Validates `email`, `url`, `slug`, `date`, `markdown`, and `required` fields with HTTP `422` errors, enforces `owner` ownership checks with `403`, and persists user-created `.lsl` sources in Cloudflare D1 `site_specs` alongside synchronized Passkey sessions.
- **MCP & Accessible Audio I/O (`src/mcp.js`, `scripts/mcp_stdio_server.mjs`, `adapters/browser/web/{speech,voice,earcons}.js`, ADR 0011):** Provides `2024-11-05` JSON-RPC 2.0 MCP tools/resources for both showcase worlds and user-published sites, paired with keyboard-first speech synthesis, scene description, audio earcons, `MediaRecorder` transcription fallback, and non-overlapping ARIA alerts.
- **MT-32 Synth & 90s LA Street-Noir Polish (`core/tracker.rkt`, `adapters/browser/web/{tracker,stage,style}.js`):** Pairs the `la-midnight-rain` soundtrack and selectable `MT-32 / 90s LA` synthesis (dual-detuned oscillators + stereo feedback delay) with wet-asphalt reflections, sodium-vapor streetlight halation, steam wisps, and 35mm film grain.

---

## v4 Implementation Status (Waves 1–6, Complete)

| Wave | Status | Summary of Delivered Artifacts |
| --- | --- | --- |
| 1 | Complete (`f79c898`) | Clean entity prose formatting (`core/format.rkt`, `core/strings.rkt`), noir hover & mobile wrap CSS polish, initial Gherkin E2E harness (`tests/gherkin/runner.mjs`), ADR & tutorial hygiene foundation. |
| 2 | Complete (`23eb0c1`) | Single unified `#lang lsl` compiler (`lang/reader.rkt` -> `core/lsl-compiler.rkt`), retired `brag` grammar/lexer/expander, added `core/validation.rkt` & `core/effects.rkt`, v4 semantics (`kind of content`, `unique`, entity-field conditions, `set prop`/`relate`/`record revision`), NUL/injection guards (`adapters/server/db.rkt`), ADR 0012. |
| 3 | Complete (`cca5df2`) | Modular `adapters/browser/web/modes/{markdown,helpers,browse,wizard}.js`, upgraded `examples/blog-wiki.lsl` (wiki articles, `[[wikilinks]]`, redlinks, backlinks, revisions, fixtures separation), `tests/unit/markdown.test.mjs`, `tests/features/wiki-authoring.feature`. |
| 4 | Complete (`3283340`) | World-driven SCUMM verbs (`adapters/browser/web/verbs.js`), accessible `<dialog id="reader-dialog">` (`adapters/browser/web/reader-modal.js`), Archive Shelf hotspot clustering, `tests/unit/{verbs,reader-modal}.test.mjs`, Gherkin scenarios (`adventure-app-bridge`, `oregon-trail`, `where-is-larry`). |
| 5 | Complete (`e37d832`) | Normalized D1 tables (`site_records`, `site_relations`, `site_revisions`) with optimistic `version` `409` concurrency, modular Edge `src/edge/*` & `src/mcp/*`, interactive SSR routes `/u/:handle/:slug` + `/u/:handle/:slug/p/:record-slug`, strict CSP external `/pub-audio.js`, `?site=@handle/slug&mode=browse|adventure` client hydration, `tests/unit/security-injection.test.mjs`, ADR 0013. |
| 6 | Complete | Modular `adapters/browser/web/stage/*`, `auth/*`, and `styles/*` splits preserving public barrels; synced tutorials, `PLAN.md`, `README.md`, `AGENTS.md`, `docs/provenance/TRANSCRIPT.md`, and ADR 0014. |

---

## Future Investigations & Planned Work

- **Brand Identity & Stationery System (Reference archived; investigate, plan, and execute):** Better visual branding for Leisure Suit Laravel should be investigated further, planned, and eventually executed toward full integration — covering refined sans-serif bitmap logo marks (pixel-grid SVGs, favicon set, 1-bit monochrome stamp), print-ready letterhead and `FORM LSL-FAX-01` telefax cover sheet templates, and consistent adoption across the web UI and `README.md`. Initial exploration notes and mockup sheets are archived for reference in [`docs/brand/BRANDING.md`](docs/brand/BRANDING.md).
