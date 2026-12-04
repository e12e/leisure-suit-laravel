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
