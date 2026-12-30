# 07. Testing and Verification Gates

This chapter maps standard PHP Laravel (`laravel.com/docs/testing`, `http-tests`, and `database-testing`) to `#lang lsl`. PHP Laravel provides PHPUnit and Pest feature tests (`RefreshDatabase`, `$this->actingAs($user)->post(...)`, `php artisan test`). *Leisure Suit Laravel* uses a multi-runtime verification suite covering Racket `rackunit`, RacketScript ES6 compilation, Node 24 browser and Canvas stage smoke tests, offline Cloudflare D1 + WebAuthn cryptography tests, and Racket hygiene, asset, and tutorial gates.

## Crosswalk

| Aspect | PHP Laravel (`laravel.com/docs`) | Leisure Suit Laravel (`#lang lsl`) |
| --- | --- | --- |
| Unit and Integration Tests | PHPUnit / Pest + `php artisan test` | `mise run test` (`raco test tests/`) + `mise run test-unit` (`tests/unit/*.test.mjs`) |
| Cross-Target Portability | Multiple PHP / DB test environments | `racket scripts/check_racks.rkt <module>` |
| Frontend Bundle & E2E Smoke | Vite build + Laravel Dusk browser tests | `mise run build-browser` + `mise run smoke-browser` + `mise run test-gherkin` + `smoke_v2_worlds.mjs` + `test-stage-smoke.mjs` |
| Auth / Edge Tests | `$this->actingAs($user)` HTTP feature tests | `mise run test-edge` (`node scripts/test_edge_worker.mjs` with `node:sqlite` D1 shim) |
| Hygiene, Assets, Docs | Pint / Larastan checks | `mise run check-hygiene`, `scripts/check-assets.rkt`, `scripts/check-tutorial-snippets.rkt` |

## Racket Unit and Integration Suites

`mise run test` executes `raco test tests/` across all `rackunit` suites in `tests/`:

- Language and compiler: `tests/test-lang.rkt`, `tests/test-grammar.rkt`, `tests/test-bootstrap.rkt`, `tests/test-examples-v2.rkt`.
- Portable core: `tests/test-world.rkt`, `tests/test-rulebooks.rkt`, `tests/test-parser.rkt`, `tests/test-search.rkt`.
- Native adapters: `tests/test-db.rkt`, `tests/test-server.rkt`, `tests/test-cli.rkt`, `tests/test-fts-and-world-cli.rkt`.
- Optional AI/voice pipeline: `tests/test-ai-intent.rkt`, `tests/test-ai-pipeline.rkt`, `tests/test-ai-stt.rkt`.

Run the full Racket suite:

```text
mise run test
```

## RacketScript Core Portability Gate

To confirm a module compiles cleanly to ES6 JavaScript without non-portable Racket dependencies, run `scripts/check_racks.rkt`:

```text
"/Applications/Racket v9.3/bin/racket" scripts/check_racks.rkt examples/leftys-crud-bar.lsl
"/Applications/Racket v9.3/bin/racket" scripts/check_racks.rkt examples/tiny-linkedin.lsl
```

`check_racks.rkt` invokes `racks -t plain -n -d js-build <module>` using `setup/dirs` to locate `racks`.

## Browser, Unit, Gherkin, and Stage Smoke Tests

After building `dist/` via `mise run build-browser` (which verifies `entry.rkt` exports and zero root-absolute `/...` asset paths), Node 24 suites verify runtime behavior without a browser daemon:

- `mise run test-unit`: runs Node unit tests (`tests/unit/{markdown,verbs,reader-modal,security-injection}.test.mjs`).
- `mise run smoke-browser` (`node scripts/smoke_browser_bundle.mjs`): exercises `dist/js-entry.js` round-trips (`initWorld`, `runCommand`, `runAction`, `exportState`, `importState`, `searchWorld`) and verifies WebAuthn, tracker, and stylesheet invariants.
- `mise run test-gherkin` (`node tests/gherkin/runner.mjs`): executes `.feature` E2E scenarios in `tests/features/*.feature` (`wiki-authoring`, `adventure-app-bridge`, `oregon-trail`, `where-is-larry`, etc.).
- `node scripts/smoke_v2_worlds.mjs`: verifies switching across showcase worlds, `getSitemap`, `travel`, search, and CRUD edits.
- `node tests/test-stage-smoke.mjs`: verifies `adapters/browser/web/stage.js` (`stage/*`) and `assets/manifest.json` plate loading, foreground occlusion order, hotspot synchronization, and `prefers-reduced-motion` static fallback.

## Offline Edge Passkey and D1 Tests

`mise run test-edge` runs `node scripts/test_edge_worker.mjs` completely offline in Node 24:

- Uses `node:sqlite` (`DatabaseSync(":memory:")` with `PRAGMA foreign_keys = ON`) as an in-memory Cloudflare D1 shim executing `adapters/edge/cloudflare/schema.sql`.
- Generates real ECDSA P-256 WebAuthn attestation and assertion payloads via `node:crypto` and `isoCBOR`.
- Verifies registration, login, challenge single-use replay rejection, monotonic signature counters, `HttpOnly; Secure; SameSite=Lax` cookies, `404 UNKNOWN_CREDENTIAL`, multi-tenant `/api/sites` ownership (`401`/`403`), and public `/u/:handle/:slug` rendering.

## Repository Hygiene, Asset Budget, and Tutorial Verification

Three Racket scripts enforce security, payload, and documentation invariants (`check-hygiene.rkt --all-history` runs in `.github/workflows/ci.yml` alongside `raco test tests/`, `check_racks.rkt`, `build-browser.rkt`, and `smoke_browser_bundle.mjs`, while `check-assets.rkt` and `check-tutorial-snippets.rkt` run as standalone verification gates):

1. **Repository hygiene (`mise run check-hygiene` / `node scripts/run-racket.mjs racket scripts/check-hygiene.rkt --all-history`):** scans tracked files, `.github/workflows/*.yml`, and full Git history for secret patterns, forbidden artifacts (`.env`, `.bin`, `.sqlite`, `dist/`, `js-build/`), unpinned workflow `uses:` tags, missing workflow `permissions`, and host-specific home directory paths in runnable configs/sources.
2. **Asset budget (`node scripts/run-racket.mjs racket scripts/check-assets.rkt`):** validates `adapters/browser/web/assets/manifest.json`, checks 1280x720 (16:9) dimensions and `<= 300 KB` sizes for all `.webp` room plates, verifies RGBA `alpha == 0` and `alpha == 255` occlusion masks (`bar-fg.png`, `vip-fg.png`), and checks every frame in `larry-sheet.png`.
3. **Tutorial snippets (`node scripts/run-racket.mjs racket scripts/check-tutorial-snippets.rkt`):** extracts every fenced `lsl` block from `docs/tutorial/*.md` (failing if zero blocks exist), stages `core/`, `lang/`, and `info.rkt` inside an isolated temporary directory with `PLTADDONDIR`, and compiles every snippet under both native `#lang lsl` and `racketscript-compiler` (`racks`).

## Step 7 (Build-Along): Complete Tiny LinkedIn Reference World

This complete `#lang lsl` module combines the rooms, typed models, relations, backdrops, hotspots, auth badge, and rulebooks built across Chapters 01 through 06:

```lsl
#lang lsl

Title is "Tiny LinkedIn".
Intro is "Welcome to Tiny LinkedIn. Use The Member Badge to unlock authoring across /lobby, /rolodex, and /cv.".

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
The backdrop of Networking Lobby is "lobby.svg".

Contact Rolodex is a room at "/rolodex".
Contact Rolodex is east of Networking Lobby.
The description of Contact Rolodex is "An indexed directory room filled with developer profiles.".
The backdrop of Contact Rolodex is "rolodex.svg".

CV Studio is a room at "/cv".
CV Studio is north of Networking Lobby.
The description of CV Studio is "A quiet portfolio studio displaying career milestones.".
The backdrop of CV Studio is "cv.svg".

The Yellow Pages is a thing in Networking Lobby.
The description of The Yellow Pages is "Directory routes: /lobby, /rolodex (east), /cv (north).".
The hotspot of The Yellow Pages is at 14, 58 size 14 by 14.

The Member Badge is a thing in Networking Lobby.
The description of The Member Badge is "Passkey-backed badge granting authenticated authoring access.".
The hotspot of The Member Badge is at 28, 62 size 12 by 12.

Grace Hopper is a Contact in Networking Lobby with name "Grace Hopper" and headline "Compiler Pioneer" and company "Cobol Works" and website "https://hopper.example.org" and email "grace@hopper.example.org".
The hotspot of Grace Hopper is at 42, 34 size 16 by 30.

Racket Manifesto is a WebPage in Contact Rolodex with title "Racket Language Workbench" and url "https://racket-lang.org" and summary "Macro-extensible compiler toolkit targeting native CS and WASM.".
The hotspot of Racket Manifesto is at 68, 42 size 14 by 14.

Compiler Lead is an Experience in CV Studio with role "Staff Compiler Engineer" and company "RacketScript Labs" and years 6 and skills "Racket, Compiler, WASM, AST".
The hotspot of Compiler Lead is at 26, 48 size 16 by 16.

The player starts in Networking Lobby.
The player starts not authenticated.

Check entering CV Studio when the player is not authenticated: refuse 401 with "Authenticate with The Member Badge before entering CV Studio.".
Before creating a Contact when the player is not authenticated: refuse 401 with "Authentication required to create a Contact.".
Before deleting a Contact when the player is not authenticated: refuse 401 with "Authentication required to delete a Contact.".
Instead of using The Yellow Pages: say "Directory routes: /lobby, /rolodex, /cv.".
Instead of using The Member Badge: set authenticated to true and say "Authenticated session active.".
Carry out creating a Contact: create a Contact and say "Added Contact.".
Carry out deleting a Contact: delete target and say "Removed Contact.".
Report examining a Contact: say "Contact profile verified.".
```

Run the complete local verification suite:

```text
node scripts/run-racket.mjs racket scripts/check-tutorial-snippets.rkt
mise run check-hygiene
node scripts/run-racket.mjs racket scripts/check-assets.rkt
mise run test
mise run build-browser
mise run smoke-browser
node scripts/smoke_v2_worlds.mjs
node tests/test-stage-smoke.mjs
mise run test-edge
```
