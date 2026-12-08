# Plan: Unify Mode Labels to Web, Game, and Build

## Goal
Rename all user-facing labels for the three top-level interface modes from `Wiki` / `Adventure` / `Build` (and mixed terms like `Browse Site`, `Inspect as Web App`, `Wizard / Build Site`) to **Web**, **Game**, and **Build**.

## Invariants
- Keep internal `data-mode` values (`browse`, `adventure`, `wizard`), URL hash parameters (`#mode=browse`, `#mode=adventure`, `#mode=wizard`), and DOM IDs (`#mode-browse-btn`, `#mode-adventure-btn`, `#mode-wizard-btn`, `#stage-open-browse-btn`) unchanged so deep links, CSS rules, and state serialization stay backwards-compatible.
- Keep `Open in Web` / `Open in Game` / `Play in Game` wording uniform across all worlds (wikis, directories, feeds, and adventure games).

## File Changes

1. **Mode switcher & stage lens button** — `adapters/browser/web/index.html`
   - Lines `70–71` (`#stage-open-browse-btn`): change `title` to `"Switch to the Web view for this world"` and default text from `Open Wiki / Web App` to `Open in Web`.
   - Line `192` (`#mode-browse-btn` `.mode-tab-label`): `Wiki` -> `Web` (keep `title="Read and search pages and records"`).
   - Line `209` (`#mode-adventure-btn` `.mode-tab-label`): `Adventure` -> `Game` (`title="Play the world as a Sierra/SCUMM game stage"`).
   - Line `225` (`#mode-wizard-btn` `.mode-tab-label`): keep `Build` (`title="Edit #lang lsl specs and inspect routes"`).

2. **Dynamic stage lens button** — `adapters/browser/web/app.js`
   - Lines `942–947` (line `946`): replace `isContentWorld ? "Open Wiki" : "Inspect as Web App"` with `"Open in Web"`.

3. **Web view header, article actions & callout** — `adapters/browser/web/modes/browse.js`
   - Line `369`: `Open in Adventure` -> `Open in Game`.
   - Lines `824` and `849`: fallback title `"Browse Site"` -> `"Web"`.
   - Line `877` (`#browse-switch-adventure-btn`): `isContentWorld ? "Play Adventure" : "Return to Adventure Stage"` -> `isContentWorld ? "Open in Game" : "Return to Game"`.
   - Line `898` (`.browse-lens-callout`): update copy to refer to **Web View** and **Game** (`"Web View — Every room, character, and item in this world is also a live route and editable record. Inspect or edit entries here, or return to Game mode to play."`).

4. **Build view heading & mode links** — `adapters/browser/web/modes/wizard.js`
   - Line `83`: `"Wizard / Build Site"` -> `"Build"`.
   - Line `255`: `"Play in Adventure"` -> `"Open in Game"`.
   - Line `262`: `"Open in Browse Site"` -> `"Open in Web"`.

5. **Search modal action button** — `adapters/browser/web/search-modal.js`
   - Line `285`: `"Open in Wiki"` -> `"Open in Web"`.

6. **Published SSR navigation links** — `adapters/edge/cloudflare/src/edge/render.js`
   - Lines `309`, `312`, `503`: `"Play in Adventure"` -> `"Play in Game"` (keeps `?mode=adventure` href intact).

7. **Test assertion updates**
   - `tests/unit/compose-and-search-modals.test.mjs` (line `290` and any assertions expecting `"Open in Wiki"` -> `"Open in Web"`).
   - `scripts/test_edge_worker.mjs` (lines `1368–1370`: update `Play in Adventure` regex to `Play in Game`).
   - `tests/e2e/suites/edge-byok-deploy.e2e.mjs` (line `359`: update fallback regex to accept `Play in Game`).

## Verification & Rollout (Run After Active Browser-Test Task Completes)
1. Rebuild browser bundle: `/opt/homebrew/bin/mise run build-browser`.
2. Run test suites sequentially (no shell chaining): `test-unit`, `test-edge`, `smoke-browser`, `test-gherkin`, and `check-hygiene`.
3. Deploy updated Worker + `dist/` assets via `./adapters/edge/cloudflare/node_modules/.bin/wrangler deploy --cwd adapters/edge/cloudflare`.
4. Commit changes, refresh `docs/provenance/TRANSCRIPT.md`, re-run `check-hygiene`, and push to `origin/main`.
