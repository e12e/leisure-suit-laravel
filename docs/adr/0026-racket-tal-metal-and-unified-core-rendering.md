# ADR 0026: Racket-Native Zope TAL/METAL Templates and Unified `core/` Rendering Pipeline

- **Status:** Accepted
- **Date:** 2026-12-09
- **Extends:** ADR 0001, ADR 0002, ADR 0017, ADR 0025

## Context

ADR 0025 introduced deployment surfaces (`web`, `game`, `hybrid`), Fusebox sections/layouts, and Zope TAL/METAL rendering via a standalone JavaScript engine (`adapters/browser/web/tal-metal.js`) plus a Python sync script (`scripts/sync_builtin_templates.py`). Because `tal-metal.js`, `markdown->html`, and Fusebox context normalization lived outside `core/`, native Racket targets (`adapters/server/http.rkt`, `adapters/cli/artisan.rkt`) lacked parity with Cloudflare Workers and the Static HTML/ZIP exporter, and build automation required Python to synchronize HTML template strings.

## Decision

1. **Two-Phase Racket TAL/METAL (`lang/tal.rkt` + `core/tal-metal.rkt` + `core/tal-builtins.rkt`):**
   - **Compile time (`lang/tal.rkt`):** Uses the community `html-parsing` (`html->xexp`) package inside `for-syntax` to load standalone HTML5 mockup files (`<!doctype html>` on line 1, no `#lang` preamble visible to browsers) via `(define-tal-template ...)` as well as optional `#lang lsl/tal` modules, expanding METAL macros statically into pure SXML data literals.
   - **Runtime (`core/tal-html-parse.rkt` + `core/tal-metal.rkt`):** Implements a pure `racket/base` string-indexed HTML5-to-SXML parser (cross-tested against community `html-parsing`), METAL/TAL/TALES evaluator, XSS/prototype sanitizer, and SXML-to-HTML5 serializer gated by `scripts/check_racks.rkt` so identical code compiles to both native Racket CS and ES6 JS (`dist/js-entry.js`).
2. **Unified `core/` Markdown & Fusebox Context (`core/format.rkt`, `core/tal-context.rkt`):**
   - Moves `markdown->html` (with `[[WikiLinks]]` and heading anchors), `compute-backlinks`, `resolve-template-key`, and `build-tal-context` into pure `racket/base` inside `core/`.
   - Native Racket HTTP server, `artisan.rkt` CLI, Cloudflare Edge SSR (`render.js`), and static archive export (`static-bundle.js`) all consume this single rendering pipeline.
3. **Elimination of `tal-metal.js` and `sync_builtin_templates.py`:**
   - Compiled `core/tal-builtins.rkt` SXML templates replace `adapters/browser/web/templates/builtins.js` and `scripts/sync_builtin_templates.py`, and `dist/js-entry.js` exports replace `adapters/browser/web/tal-metal.js`.

## Consequences

- Built-in standalone HTML5 mockups require zero manual sync step and parse zero HTML at runtime during standard rendering.
- User-uploaded custom `.html` templates stored in D1 or snapshots render through the exact same Racket-compiled SXML TAL/METAL engine in Workers, Browsers, CLI, and native HTTP servers.
- All `core/*.rkt` rendering modules remain strictly within the `racket/base` subset accepted by `racketscript-compiler`.
