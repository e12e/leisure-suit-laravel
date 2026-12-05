# ADR 0014: Modular Browser Architecture and Gherkin TDD Gates

## Status

Accepted

## Context

By v3, the browser client had grown several multi-thousand-line modules (`stage.js` at 2,575 lines, `auth.js` at 2,214 lines, `style.css` at 1,745 lines, and `modes.js` over 1,000 lines), making focused edits, code reviews, and targeted unit testing harder. Meanwhile, multi-step gameplay and wiki editing journeys across the 5 showcase worlds (*Lefty's CRUD Bar*, *LSL Blog & Wiki*, *Tiny LinkedIn*, *The Oregon Trail*, *Where in the World Is Larry?*) needed specification-readable end-to-end checks alongside low-level `rackunit` and Node unit tests.

## Decision

1. **Preserve Public Barrel Entrypoints While Modularizing Internals:** Split large browser modules into focused submodules without breaking relative ES module imports or GitHub Pages subpath hosting (`./...`):
   - `adapters/browser/web/stage/` (`assets.js`, `sprite.js`, `particles.js`, `renderer.js`) re-exported through `stage.js`.
   - `adapters/browser/web/auth/` (`webauthn.js`, `publish.js`, `mcp-tokens.js`) re-exported through `auth.js`.
   - `adapters/browser/web/modes/` (`markdown.js`, `helpers.js`, `browse.js`, `wizard.js`) re-exported through `modes.js`.
   - `adapters/browser/web/styles/` (`tokens.css`, `stage.css`, `modes.css`, `audio-tracker.css`) loaded via strictly relative `@import url("./styles/...")` from `style.css`.
2. **Adopt Dual Node Unit + Gherkin E2E Verification Layers (`mise run test-unit`, `mise run test-gherkin`):** Pair fast unit tests in `tests/unit/*.test.mjs` with readable `.feature` specifications under `tests/features/*.feature` executed deterministically by `tests/gherkin/runner.mjs` against the compiled RacketScript bundle (`dist/js-entry.js`) and DOM/Canvas shims.
3. **Require Relative Import Resolution in Static Smoke Checks:** `scripts/smoke_browser_bundle.mjs` follows relative `@import url("./styles/...")` chains from `dist/style.css` so CSS accessibility invariants (`prefers-reduced-motion`, `forced-colors`, `min-block-size: 44px` tap targets) remain verified across split stylesheets.

## Consequences

- Each browser subsystem now fits comfortably in a small single-responsibility file while maintaining backwards-compatible imports for `app.js`, `tests/test-stage-smoke.mjs`, and `scripts/smoke_browser_bundle.mjs`.
- Documentation (`README.md`, `PLAN.md`, `AGENTS.md`, `docs/tutorial/`) and ADR indices stay aligned with the unified `core/lsl-compiler.rkt` (no `brag`) and modular v4 architecture.
