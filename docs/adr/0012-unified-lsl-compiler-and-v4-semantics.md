# ADR 0012: Unified `#lang lsl` Compiler, v4 Domain Semantics, and Injection Guards

## Status
Accepted

## Context
Having both a `brag`-based compile-time pipeline (`lang/lexer.rkt`, `lang/grammar.rkt`, `lang/expander.rkt`) and a portable runtime compiler (`core/lsl-compiler.rkt`) created dual-maintenance drift whenever `#lang lsl` syntax evolved. At the same time, authoring real web applications such as wikis required distinguishing content models from stage fixtures, enforcing field uniqueness and validation types cleanly, checking entity fields in rulebooks, mutating properties and relations inside effects, recording revision history, and hardening compiler/FTS5 boundaries against injection payloads.

## Decision
1. **Single Compiler Pipeline (`lang/reader.rkt` -> `core/lsl-compiler.rkt`):** Retire `lang/lexer.rkt`, `lang/grammar.rkt`, and `lang/expander.rkt` along with the `brag` dependency in `info.rkt`. `lang/reader.rkt` invokes `compile-lsl-source` directly and emits a standalone `(module lsl-world racket/base (require (rename-in lsl/core/world [world-spec make-world-spec])) ...)` containing only pure constructor forms and quoted data literals.
2. **Modular Core Decomposition:** Split `core/world.rkt` and `core/actions.rkt` into single-purpose portable `#lang racket/base` modules: `core/strings.rkt` (slug, string, hash helpers), `core/format.rkt` (prose formatting and single-pass `[prop of target]` interpolation), `core/validation.rkt` (8 base types plus `required` and `unique` modifiers), and `core/effects.rkt` (condition evaluator, effect executor, and sitemap lock probing).
3. **v4 Language Semantics:**
   - Built-in `content` root kind (`kind of content`, subtype of `thing`) exposed in scene data via `isContent`.
   - `unique` property modifier checked across entity pools on create and update (`422` on duplicate).
   - Entity-field conditions (`target's <prop> is [not] <val>`, `greater than`, `less than`, `player owns target`).
   - Entity mutation effects (`set <prop> of target to <val>`, `relate`/`unrelate`, `record revision`).
4. **Injection & Boundary Hardening:** Enforce 256 KB source bounds and NUL-byte rejection in `compile-lsl-source`, emit purely quoted constructor data in `lang/reader.rkt` (zero `eval` of user strings), and strip NUL characters in `escape-fts5-token` alongside parameterized SQLite bindings.

## Consequences
- Native `#lang lsl` files, Live Spec Studio custom worlds, server CLI worlds, and Cloudflare Edge validation all share one parser and semantic pass.
- Extending `#lang lsl` now requires editing only `core/lsl-compiler.rkt` and `core/` runtime modules.
