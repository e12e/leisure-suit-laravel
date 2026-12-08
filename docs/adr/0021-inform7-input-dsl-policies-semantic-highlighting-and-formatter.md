# ADR 0021: Inform 7 Input Parser, Game-Logic Helpers, Auth/CRUD/Publishing DSL, Semantic Highlighting, and Formatter

- **Status:** Accepted
- **Date:** 2026-12-07
- **Extends:** ADR 0001, ADR 0004, ADR 0010, ADR 0012, ADR 0017, ADR 0018

## Context

Expanding `#lang lsl` to support richer interactive fiction worlds (`oregon-trail`, `where-in-the-world-is-larry`, `leftys-bar`) alongside full multi-role CRUD/publishing applications (`blog-wiki`, `tiny-linkedin`, `chirper`) exposed four gaps in the parser, standard library, editor, and CLI:

1. **Mobile Game ergonomics & IF parser coverage:** On `< 768px` viewports, the command prompt sat below long transcripts and open verb grids, while `core/parser.rkt` lacked common Inform 7 / Zork abbreviations, two-noun prepositional forms, and author-defined `Understand` synonyms.
2. **State & resource manipulation in `#lang lsl`:** Game worlds required verbose boilerplate for bounded counters, random rolls, per-turn hooks, and inventory/room transfers.
3. **Declarative authorization & reusable schemas:** Authors had to repeat boilerplate `Before` rules and property lists instead of composing stdlib auth/CRUD/publishing rules, role policies, reusable traits, and parameterized phrases.
4. **Editor feedback & canonical formatting:** The `#lang lsl` Studio lacked symbol-aware syntax highlighting and a deterministic formatter shared between the browser editor and CLI.

## Decision

### 1. Wave 1 — Inform 7 Parser & `< 768px` Mobile Game Layout

- **Parser extensions (`core/parser.rkt`, `core/lsl-compiler.rkt`):**
  - Support standard IF abbreviations (`x`, `l`, `i`, `n`/`s`/`e`/`w`, `take`, `drop`, `open`).
  - Parse two-noun prepositional commands (`unlock X with Y`, `give X to Y`, `ask X about Y`, `use X on Y`).
  - Compile `Understand "..." as ...` rules into world-specific command synonyms and support natural `examine` / `read` / `inspect` clue activation.
- **Mobile Game viewport (`adapters/browser/web/index.html`, `styles/stage.css`):**
  - Below `768px`, place `#stage-frame`, a compact latest-response strip (`#latest-response`), and the `>` `#parser-form` prompt directly above the fold, move full history into collapsible `#transcript-drawer`, collapse `#mobile-verb-drawer` (`SCUMM Verbs`) by default, and provide clickable command chips and `valid-vocabulary`-backed autocomplete.

### 2. Portable `#lang lsl` Game-Logic Helpers

- Add portable numeric, inventory, and control-flow phrases in `core/lsl-compiler.rkt` and `core/effects.rkt` compiled identically for Racket CS and RacketScript ES6:
  - `increase <target> by <n> [up to <max>]` and `decrease <target> by <n> [down to <min>]`
  - `clamp <target> between <min> and <max>`
  - `roll <flag> from <min> to <max>`
  - `Every turn:` scheduled rulebook hooks
  - `move <thing> to <room-or-inventory>`, `remove` / `consume`, and conditional `if <cond> then <effect> [otherwise|else <effect>]`

### 3. Wave 2 — Auth, CRUD, and Publishing DSL Extensions

- **Compile-time stdlib includes (`core/lsl-compiler.rkt`):** Add deterministic static fragments for `Include "auth".`, `Include "crud".`, and `Include "publishing".` alongside `"wiki"`, `"directory"`, and `"adventure"` (zero runtime disk or network IO).
- **Declarative access policies:** Support `Allow <roles> to <verbs-or-actions> <targets>.` supporting `anyone`, `users`, `owners`, `editors`, `admins`, and `super-admins` and verb bundles (`read`, `write`, `manage`), compiling into `Before` guards returning `401` (unauthenticated) or `403` (unauthorized).
- **Kind traits & parameterized `To` phrases:** Support reusable traits (`is publishable`, `versioned`, `archivable`) injecting standard fields and behavior, plus parameterized `To <name> (<param>): ...` subroutines expanded deterministically at compile time.

### 4. Wave 3 — Two-Pass Semantic Highlighting & Deterministic Formatter

- **Semantic tokenizer (`core/lsl-compiler.rkt` `tokenize-lsl-source`, `adapters/browser/entry.rkt` `tokenizeLsl`):**
  - Perform a two-pass lossless scan (Pass 1 collects declared kinds, subjects, properties, flags, and `To` phrases; Pass 2 classifies tokens into 15 categories: `directive`, `comment`, `control`, `verb`, `subject`, `type`, `slot`, `direction`, `string`, `number`, `boolean`, `punctuation`, `identifier`, `error`, `whitespace`).
  - Guarantee 100% lossless text reconstruction (`tokens.map(t => t.text).join("") === source`) and render Light/Dark `.lsl-tok-*` classes in `adapters/browser/web/modes/lsl-editor.js`.
- **Deterministic formatter (`core/format.rkt` `format-lsl-source`, `adapters/browser/entry.rkt` `formatLsl`, `adapters/cli/artisan.rkt` `artisan format`):**
  - Provide an idempotent formatter (`format(format(x)) === format(x)`) preserving comments and semantics, wired to Live Studio (**Format** button and `Cmd/Ctrl+Shift+F` in `wizard.js`) and `artisan format [<file>] [--check|--write]`.

## Consequences

- Both game-oriented worlds and CRUD/publishing web apps share one portable compiler and standard library without branching in JavaScript.
- Syntax highlighting and formatting behave identically in the browser Live Studio and native CLI, preventing drift between interactive edits and repository `.lsl` files.
- All new parser, DSL, tokenizer, and formatter constructs remain constrained by `core/` RacketScript ES6 portability.
