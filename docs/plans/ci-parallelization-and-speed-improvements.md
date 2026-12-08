# Plan: Parallelize CI, E2E Suite, and Agent Verification (Sub-Minute Full CI Target)

## Goal

Reduce full CI wall-clock latency to under 60 seconds:
- **GitHub Actions CI (`.github/workflows/ci.yml`):** `< 60s` wall-clock on warm caches.
- **Local CI / `mise run ci-fast`:** `< 60s` total (including compilation, Racket tests, Node tests, and all 540 E2E tests).
- **Standalone E2E Suite (`tests/e2e/runner.mjs`):** `< 45s` for all 540 tests across 9 suites (`740s–944s` baseline).

---

## Baseline Bottlenecks

1. **Monolithic Sequential GitHub Actions Job (`.github/workflows/ci.yml`):**
   - Everything runs serially inside a single `test` job: repo hygiene, asset validation, full uncached Racket setup, uncached `anaphoric` / `ollama` / `racketscript-compiler` package installs, single-threaded `raco test tests/`, 9 sequential `scripts/check_racks.rkt` invocations, sequential `scripts/check_tutorial_snippets.py`, `scripts/build_browser.py`, uncached `npm ci` in `adapters/edge/cloudflare`, and 7 serial Node test/smoke steps.
2. **Sequential 540-Test E2E Loop (`tests/e2e/runner.mjs`):**
   - `runTests()` (`lines 392–442`) executes all 540 selected tests across 9 suite files in a single sequential `for (const t of selected)` loop (`740s–944s` / `12.3–15.7 min` per run).
3. **Per-Test Browser & Server Spawn Churn (`tests/e2e/lib/browser-harness.mjs`):**
   - `withBrowserPage()` (`lines 1315–1336`) calls `openBrowserSession()` and tears down a brand-new HTTP static server and Chromium process for every single browser test, even though `openPage()` (`line 1258`) already isolates state per page via `Target.createBrowserContext({})`.
4. **Serial Local Tooling & Multi-Agent Verification Loops:**
   - `scripts/build_browser.py` always wipes `js-build/` and recompiles RacketScript even for JS/CSS/HTML-only edits.
   - `scripts/check_tutorial_snippets.py` (`lines 354–368`) compiles and checks every snippet one by one.
   - `/teamwork` runs bundling 25 features in one shared checkout serialize builds and trigger repeated full-suite Worker + Reviewer + Auditor cycles across multiple hardening rounds (including `LOW`-severity items).

---

## Track 1: Parallelize & Cache GitHub Actions CI (`.github/workflows/ci.yml`)

Split the single `test` job into a 4-job parallel DAG while preserving strict 40-char SHA pinning on every `uses:` action and minimal top-level `permissions: { contents: read }`.

1. **`hygiene-and-assets` (runs immediately in parallel, no Racket/Node install):**
   - `actions/checkout` (`fetch-depth: 0`).
   - Run `python3 scripts/check_repo_hygiene.py --all-history` and `python3 scripts/check_assets.py`.
2. **`racket-build-and-test` (runs in parallel with `hygiene-and-assets` and `node-independent-tests`):**
   - Cache Racket installation and user addon package directory (`anaphoric`, `ollama`, `racketscript-compiler`) via SHA-pinned `actions/cache`.
   - Evaluate `distribution: 'minimal'` with explicit dependencies vs cached `distribution: 'full'` to minimize download/extract latency.
   - Run `raco test -j <cores> tests/`.
   - Run parallelized `scripts/check_racks.rkt` (skipping redundant recompilation of modules already pulled in by `bundle-root.rkt`, or running independent targets concurrently) and parallelized `scripts/check_tutorial_snippets.py`.
   - Build `dist/` once via `python3 scripts/build_browser.py` and upload `dist/` as a workflow artifact (`actions/upload-artifact`, SHA-pinned).
3. **`node-independent-tests` (runs immediately in parallel with Racket):**
   - `actions/setup-node` (`node-version: '24'`, `cache: 'npm'`, `cache-dependency-path: adapters/edge/cloudflare/package-lock.json`).
   - Run `npm --prefix adapters/edge/cloudflare ci` (cached) and execute `node scripts/test_edge_worker.mjs` plus any Node unit tests that do not read `dist/js-entry.js`.
4. **`browser-bundle-and-e2e` (`needs: racket-build-and-test`, downloads `dist/`):**
   - `actions/setup-node` (`node-version: '24'`).
   - Download built `dist/` artifact.
   - Run `scripts/smoke_browser_bundle.mjs`, `scripts/smoke_v2_worlds.mjs`, `tests/test-stage-smoke.mjs`, `tests/test-tracker-mod.mjs`, `tests/gherkin/runner.mjs`, and `node --test tests/unit/*.test.mjs` concurrently in a Node coordinator or parallel sub-steps.
   - Optionally shard `tests/e2e/runner.mjs` across GitHub Actions matrix workers using `--area` (e.g. grouping the 9 suites into 3–4 balanced shards) with Playwright/Chromium binary caching.

---

## Track 2: Parallelize & Incrementally Cache Local Build/Check Scripts

1. **`scripts/check_racks.rkt` (parallel compilation):**
   - Add bounded concurrency (`--jobs N`) with isolated temporary output directories per module so independent `.rkt`/`.lsl` checks compile concurrently.
   - Deduplicate CI checks for modules already transitively compiled by `bundle-root.rkt` (`scripts/build_browser.py`).
2. **`scripts/check_tutorial_snippets.py` (parallel snippet verification):**
   - Replace the sequential `for idx, snippet in enumerate(snippets, start=1):` loop (`lines 354–368`) with `concurrent.futures.ThreadPoolExecutor(max_workers=args.jobs)` (add `--jobs`, defaulting to CPU count).
   - Keep a single staged read-only `stage_root` + `PLTADDONDIR` per invocation while giving each worker task an isolated `snippet_NNN/` directory and separate invocation env.
3. **`scripts/build_browser.py` (incremental RacketScript build cache):**
   - Compute a content hash over `core/`, `lang/`, `examples/`, `adapters/browser/entry.rkt`, `info.rkt`, and `REQUIRED_EXPORTS`.
   - Store the digest alongside `js-build/`; if unchanged, skip `racks` compilation and reuse `js-build/`, only refreshing `adapters/browser/web/` copies, `js-entry.js`, `verify_dist_files()`, and `check_no_root_absolute_assets()` (`< 1s` for UI/JS/CSS-only edits vs `15–25s` full rebuild). Add `--force` to bypass cache.
4. **`mise.toml` & Local Parallel CI Task:**
   - Add `-j` core parallelism to `[tasks.test]` (`raco test -j ... tests/`).
   - Add `[tasks.test-e2e]` invoking `node tests/e2e/runner.mjs`.
   - Add `[tasks.ci-fast]` calling a dedicated `scripts/run_ci_parallel.py` orchestrator that runs independent stages concurrently (hygiene/assets + Racket tests/build + Edge tests, followed by concurrent browser smoke/unit/Gherkin/parallel E2E).

---

## Track 3: Parallelize & Pool the 540-Test E2E Suite (`13 min -> < 45s`)

1. **Per-Worker Pooled Browser & Static Server (`tests/e2e/lib/browser-harness.mjs`):**
   - Replace per-test Chromium + HTTP server spawn/teardown inside `withBrowserPage()` (`lines 1315–1336`) with a per-worker pooled `(staticServer, cdpBrowser)` singleton keyed by launch options.
   - Keep strict per-test state isolation through `openPage()` (`line 1258`, `Target.createBrowserContext({})`), guaranteeing zero cookie, `localStorage`, `IndexedDB`, or service-worker leakage between tests.
   - Add automatic health check / respawn if a browser process crashes or disconnects, and cleanly tear down pooled sessions on worker process `exit` / `SIGINT` / `SIGTERM`.
2. **Parallel Worker-Pool Runner (`tests/e2e/runner.mjs`):**
   - Add `--jobs <N>` CLI flag (default `Math.min(suites.length, Math.max(1, os.availableParallelism() - 1))`; `--jobs 1` preserves single-process serial execution for debugging).
   - Shard the 9 suite files in `tests/e2e/suites/` across `N` worker child processes (preserving `--area`, `--tier`, and `--feature` filtering), stream worker failures promptly, and merge `--json` reports deterministically (canonical suite order + summed durations).
   - Verify every test and harness helper uses ephemeral HTTP ports (`port: 0`), unique temp directories (`fs.mkdtempSync`), and zero shared mutable scratch files under the repo root.
3. **CLI/LSL Helper Caching (`tests/e2e/lib/cli-lsl.mjs`):**
   - Share staged `PLTADDONDIR` / compiled `.zo` artifacts safely per worker across read-only CLI/LSL evaluations while isolating any test-specific temporary writes.

---

## Track 4: Agent & Multi-Agent Workflow Speedups (`/teamwork` & `/swarm`)

1. **Targeted Inner-Loop Verification:**
   - Use `node tests/e2e/runner.mjs --area <suite>` / `--feature <id>` / `--tier <n>` during Worker fix loops; reserve full `540/540` E2E runs for milestone exit and final launch gates.
2. **Eliminate Redundant Identical Full-Suite Re-Runs:**
   - Do not repeat identical full 13-minute E2E runs serially across Worker and Reviewer on the same commit hash; with Track 3 pooling + sharding, an independent Reviewer re-run takes `< 45s`.
3. **Scope-Sized Orchestration & Worktree Isolation:**
   - Split multi-phase roadmaps into per-phase `/teamwork` runs (or `/swarm` workers using `workspace: "share"` git worktrees for parallel build tracks) instead of serializing 25 features through one shared checkout.
4. **Bounded Adversarial Hardening Loops:**
   - Cap adversarial hardening rounds (for example, 2–3 iterations), restrict follow-up full-gate cycles to `HIGH` and `MEDIUM` severity findings, and batch non-blocking `LOW` polish into a single closing cleanup pass.

---

## Verification & Benchmarks

After implementing Tracks 1–3, verify:
1. `node tests/e2e/runner.mjs --self-check --strict-coverage`: exits `0`, confirming all 25 features and all suites remain registered.
2. `node tests/e2e/runner.mjs --jobs 1 --tier 1` and `node tests/e2e/runner.mjs`: confirm both serial fallback and default parallel worker-pool execution pass `540/540` across 3 consecutive runs with zero cross-test contamination flakes and `< 60s` total runtime.
3. `python3 scripts/build_browser.py` timing check: warm JS/CSS-only rebuild completes in `< 2s`; cold/forced rebuild matches `REQUIRED_EXPORTS` parity.
4. `mise run ci-fast` and warm GitHub Actions CI workflow: complete end-to-end in `< 60s` with all checks green.
5. `mise run check-hygiene`: exits `0` across working tree and history.
