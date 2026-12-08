# Plan: Inform 7–Style Freeform Input, Auth/CRUD Abstractions, and Semantic Editor

## Goal
Make Game mode faster and mobile-friendly with Inform 7–style freeform input, bring `#lang lsl` closer to Inform 7 with stronger abstraction and built-in auth/CRUD policies, and upgrade the Live Studio editor with semantic syntax highlighting and deterministic autoformatting.

---

## Wave 1: Freeform Input & Compact Mobile Game Layout

### Objectives
- Show action feedback (e.g., `examine` output) and the command prompt immediately below the stage on mobile without scrolling off screen.
- Make freeform text commands the primary interaction surface while making SCUMM verb buttons optional.

### Changes
1. **Compact mobile Game viewport (`adapters/browser/web/index.html`, `adapters/browser/web/styles/stage.css`, `adapters/browser/web/app.js`):**
   - Place a 2–4 line **Latest Response** strip and the `>` command prompt (`#parser-form`) directly beneath `#stage-frame` so the stage, latest reply, and prompt fit on one mobile screen.
   - Move full turn history into a collapsible **Transcript History** drawer (`<details>`).
   - Collapse the SCUMM verb grid and sentence preview bar into an optional **SCUMM Verbs** drawer (collapsed by default on mobile `< 768px`, toggleable and remembered in UI state), while keeping clickable chips for visible objects, inventory, and exits that can auto-fill or submit commands into `>`.
   - Add client-side tab/suggestion autocomplete backed by `valid-vocabulary` (`verbs`, `visible-things`, `inventory`, `exits`, `kinds`).

2. **Richer Inform 7–style parser (`core/parser.rkt`, `core/actions.rkt`, `core/lsl-compiler.rkt`):**
   - Keep existing `read` / `inspect` -> `examine` aliases (`core/parser.rkt`) and add standard IF abbreviations (`x` -> `examine`, `l` -> `look`, `i` -> `inventory`, `n/s/e/w` -> cardinal directions, `take`, `drop`, `open`).
   - Support two-noun / prepositional forms in `parse-command` (`unlock X with Y`, `give X to Y`, `ask X about Y`, `use X on Y`).
   - Support declarative `Understand "<phrase>" as <action>.` rules inside `#lang lsl` specs.

3. **Natural clue activation in `examples/where-in-the-world-is-larry.lsl`:**
   - Currently only `Instead of using Bistro Receipt` and `Instead of using Shinkansen Stub` set `paris-clue` / `tokyo-clue`, forcing players to `use` a receipt even after reading/examining it already reveals the hint.
   - Add `Carry out examining Bistro Receipt: set paris-clue to true ...` and `Carry out examining Shinkansen Stub: set tokyo-clue to true ...` so `examine`, `read`, and `inspect` activate the lead automatically (keeping `Instead of using ...` intact for backwards compatibility).
   - Update clue/gate/NPC text on lines `86`, `98`, `136–137`, and `148–149` so players are not told to `Use` a paper receipt to log the lead.

4. **Tests:**
   - Extend `tests/test-parser.rkt` with IF abbreviations, two-noun prepositional commands, and `Understand` aliases.
   - Extend `tests/test-oregon-and-larry.rkt` to verify examining/reading `Bistro Receipt` and `Shinkansen Stub` sets `paris-clue` / `tokyo-clue` without requiring `use`.
   - Extend `tests/unit/mobile-shell.test.mjs` verifying mobile above-the-fold placement of stage + latest response + prompt and collapsed SCUMM drawer.

---

## Wave 2: `#lang lsl` Stdlib Auth/CRUD Policies & Language Abstractions

### Objectives
- Eliminate repetitive `Before ... when the player is not authenticated` boilerplate.
- Provide Inform 7–style natural policies plus cleaner abstraction than raw Inform 7.

### Changes
1. **Built-in stdlib auth roles & permission policies (`core/lsl-compiler.rkt`, `core/rulebooks.rkt`, `core/world.rkt`):**
   - Expand `stdlib-include-fragments` with `"auth"`, `"crud"`, and `"publishing"`:
     - Roles bound cleanly to server/edge `session-role` and `session-owner`: `anyone` (anonymous), `users` (authenticated), `owners` (`session-owner` match), `editors`, `admins`, `super-admins`.
     - Verb bundles: `read` (`examine`, `list`, `search`), `write` (`create`, `update`), `manage` (`create`, `update`, `delete`).
   - Parse declarative `Allow <roles> to <verbs-or-actions> <targets>.` statements:
     - Desugar at compile time into standard `Before` / `Check` rules (returning `401` when guest needs login, `403` when authenticated lacks role/ownership).
     - Example: `Allow anyone to read Post.`, `Allow users to create Post.`, `Allow owners and admins to update and delete Post.`, `Allow users to enter Drafts Archive.`

2. **Stronger domain abstractions (`core/lsl-compiler.rkt`):**
   - **Kind traits / mixins:** e.g. `A Post is publishable and versioned.` expanding standard fields (`published`, `slug`) and default CRUD/revision behavior via `"publishing"` / `"crud"` stdlib fragments.
   - **Parameterized phrases / rule helpers:** e.g. `To <name> (<param>): <effects>.` callable inside `Instead` / `Carry out` / `Report` rules so common multi-step effects are defined once instead of copied across rules.
   - Convert `examples/blog-wiki.lsl` (or add a clean showcase example) to demonstrate `Include "auth".` + `Allow ...` policies without breaking existing behavior.

3. **Tests:**
   - Extend `tests/test-lsl-compiler.rkt`, `tests/test-rulebooks.rkt`, and `tests/test-security-injection.rkt` covering anonymous vs authenticated vs owner vs admin vs super-admin enforcement on both native Racket and RacketScript builds.

---

## Wave 3: Semantic Syntax Highlighting & Deterministic Autoformatter

### Objectives
- Color control words, subjects, verbs, types/roles, literals, and slot interpolations cleanly using our real Racket compiler rather than brittle Inform 7 regexes.
- Provide deterministic formatting in both CLI and Live Studio.

### Changes
1. **Semantic token categories (`core/lsl-compiler.rkt`, `adapters/browser/web/modes/lsl-editor.js`, `adapters/browser/web/styles/modes.css`):**
   - Upgrade `tokenize-lsl-source` with a lightweight symbol-aware pass (collecting declared rooms, kinds, things/subjects, and phrases in a first scan) emitting finer token categories while preserving 100% lossless text reconstruction (`tokens.map(t => t.text).join('') === source`):
     - `directive` (`#lang lsl`)
     - `comment` (`# ...`)
     - `control` (`Before`, `Check`, `Instead`, `Carry out`, `Report`, `Allow`, `Include`, `when`, `refuse`, `with`, `and`, `say`, `set`, `now`, `To`)
     - `verb` (`creating`, `updating`, `deleting`, `examining`, `entering`, `using`, `read`, `write`, `manage`)
     - `subject` (declared rooms, things, people, and property names)
     - `type` (kinds, property types, and auth roles: `anyone`, `users`, `owners`, `admins`, `super-admins`)
     - `slot` (`[...]`, `[title of target]` inside strings)
     - `direction`, `string`, `number`, `boolean`, `punctuation`, `identifier`, `error`
   - Style all new `lsl-tok-*` classes in `adapters/browser/web/styles/modes.css` across dark Studio and high-contrast modes.

2. **Deterministic `#lang lsl` autoformatter (`core/lsl-compiler.rkt`, `core/format.rkt`, `adapters/browser/entry.rkt`, `adapters/browser/web/modes/wizard.js`):**
   - Implement `format-lsl-source` (comment-preserving sentence/clause normalization, keyword capitalization, colons/periods spacing, clean blank lines between `# Section` blocks, and consistent indentation).
   - Export `formatLsl` via `adapters/browser/entry.rkt` (`dist/js-entry.js`) and wire a **Format** button + `Cmd/Ctrl+Shift+F` shortcut into the Live Studio toolbar in `adapters/browser/web/modes/wizard.js` / `lsl-editor.js`.
   - Expose `artisan format <file>` in CLI tooling.

3. **Tests:**
   - Extend `tests/test-lsl-compiler.rkt` and `tests/unit/lsl-editor.test.mjs` verifying lossless source reconstruction, semantic category assignment (`control` vs `verb` vs `subject` vs `type` vs `slot`), and idempotent formatting (`format(format(x)) === format(x)`).

---

## Rollout Gate (Per Wave)
Run sequentially (no shell chaining) before committing or deploying each wave:
1. `/opt/homebrew/bin/mise run build-browser`
2. `/opt/homebrew/bin/mise run test`
3. `/opt/homebrew/bin/mise run test-unit`
4. `/opt/homebrew/bin/mise run test-edge`
5. `/opt/homebrew/bin/mise run smoke-browser`
6. `/opt/homebrew/bin/mise run test-gherkin`
7. `/opt/homebrew/bin/mise run check-hygiene`
8. Refresh `docs/provenance/TRANSCRIPT.md`, re-check hygiene, push, and deploy to `https://lsl.updraft.work/` (`wrangler deploy --cwd adapters/edge/cloudflare`).
