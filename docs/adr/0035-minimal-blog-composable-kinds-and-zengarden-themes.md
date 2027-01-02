# ADR 0035: Minimal Blog Defaults, Composable Kinds, and CSS Zen Garden Theme Import

- **Status:** Accepted
- **Date:** 2027-01-02
- **Extends:** [ADR 0012](0012-unified-lsl-compiler-and-v4-semantics.md), [ADR 0021](0021-inform7-input-dsl-policies-semantic-highlighting-and-formatter.md), [ADR 0025](0025-deployment-surfaces-fusebox-layouts-and-tal-metal-templates.md), [ADR 0026](0026-racket-tal-metal-and-unified-core-rendering.md), [ADR 0034](0034-thin-edge-source-packs-and-aot-static-cli.md)
- **Related:** [docs/DESIGN.md](../DESIGN.md)

## 1. Context

Three gaps block the minimal authoring and theming flow defined in [docs/DESIGN.md](../DESIGN.md):

1. **Boilerplate in starter specs:** The shortest working site in `docs/tutorial/00-quickstart-wiki.md` requires roughly 20 lines because authors must explicitly specify `Default mode`, `Default scope`, a root room, a starting room, a `slug`, and `published true`.
2. **Flat kind declarations:** `#lang lsl` supports `kind of content`, `kind of thing`, and `kind of person`, but does not yet allow refining arbitrary previously declared kinds (`A WikiPage is a kind of Page.`).
3. **No CSS Zen Garden skeleton or theme importer:** `core/design.rkt` provides 12 presets, but there is no standard CSS Zen Garden HTML5 TAL/METAL skeleton, no CLI importer, and no online Studio UI browser for importing existing Zen Garden themes with proper attribution.

## 2. Decision

### 2.1 Four-Line Minimal Blog Defaults (`core/stdlib.rkt`, `core/lsl-compiler.rkt`)
Starter packs such as `Include "blog".` (and comparable content packs) supply sensible defaults so a deployable static blog can be authored in four lines:

```lsl
#lang lsl
Include "blog".
Design is "zengarden" using "theme/style.css".
Welcome is a Post with title "Hello World" and body "Four lines to a deployed static blog.".
```

- Default `Default mode is "browse".` and `Default scope is "all".`.
- Default root room (`Blog Home is a room at "/".`) and starting room when no room is explicitly declared.
- Auto-derive a unique kebab-case `slug` from `title` when `slug` is omitted.
- Default `published` to `true` when omitted (explicit `published false` or a `/drafts` room keeps entries private).

### 2.2 Anarki-Style Composable Kind Refinement (`core/compiler/`)
- Extend `A <ChildKind> is a kind of <ParentKind>.` so `<ParentKind>` may reference any previously declared kind in the same spec or included pack.
- Inherit parent properties, traits, and default CRUD rulebooks while allowing child specs to add properties/traits or override rules.
- Preserve strict portability across native Racket CS and RacketScript ES6 JS.

### 2.3 CSS Zen Garden Skeleton, On-Demand Importer, and Online Theme Browser
- **Do not ship third-party CSS Zen Garden themes in the repository.**
- Add `packs/zengarden/` containing:
  - The standard semantic CSS Zen Garden HTML5 TAL/METAL skeleton (`<body id="css-zen-garden">`, `.page-wrapper`, `#zen-intro`, `#zen-supporting`, `.sidebar`, and `.extra1`–`.extra6` hooks with `role="presentation"` and ARIA landmarks).
  - One or two small **original Apache-2.0 example stylesheets** under `packs/zengarden/examples/` to verify and demonstrate the skeleton offline.
- Add declarative design syntax: `Design is "zengarden" [using "<css-path>"].`.
- Add CLI command `lsl theme import-zengarden <css-path> [--design ...] [--author ...] [--url ...] [--license ...]` and an **online theme browser** in the browser Studio UI to browse, preview, and import existing Zen Garden themes on demand into the user's project or site storage.
- Apply minimal security-only CSS sanitization (block `javascript:` / unsafe `data:text/html` URLs, `expression()`, and unsafe `@import` schemes) without mangling valid CSS selectors or relative asset URLs.
- Record theme metadata (`design`, `author`, `sourceUrl`, `license`) in `theme.json` and **always render mandatory footer attribution** (designer name, source link, `csszengarden.com` credit, and license notice, noting `CC BY-NC-SA` CSS licensing and author graphics copyright).

## 3. Consequences

- Starter tutorials shrink from ~20 lines to 4 lines while preserving explicit full-control syntax for larger worlds.
- Composable kinds enable progressive evolution (`Page` -> `WikiPage` -> `Post` / `CartItem`) without duplicating schemas.
- Keeping third-party Zen Garden themes out of the repository avoids licensing/graphics redistribution risk while making importing existing themes straightforward via CLI or the online browser.

## 4. Verification Plan

- Compiler tests covering 4-line `Include "blog".` compilation (default room, auto-slug, `published true`) and multi-level kind refinement inheritance.
- TAL/METAL render tests confirming `packs/zengarden/` emits the standard Zen Garden HTML5 structure, ARIA landmarks, and mandatory footer attribution.
- Importer unit tests verifying minimal security-only CSS sanitization, preservation of valid CSS and relative `url(...)` paths, and `theme.json` manifest generation.
- Browser/UI tests covering the online theme browser filtering, preview, attribution display, and import flow.
