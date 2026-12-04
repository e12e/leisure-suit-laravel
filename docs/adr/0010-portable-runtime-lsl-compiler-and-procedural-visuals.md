# ADR 0010: Portable Runtime `#lang lsl` Compiler and Procedural Room Visuals

## Status
Accepted

## Context
Through v2, `#lang lsl` specifications compiled only ahead of time inside Racket macros (`lang/lexer.rkt`, `lang/grammar.rkt`, `lang/expander.rkt`) depending on `brag` and `br-parser-tools`. While all three built-in examples compiled to ES6 JavaScript via RacketScript, browser and Cloudflare Edge users could not edit natural-language `#lang lsl` rules at runtime or execute custom worlds without a Racket toolchain step. Additionally, custom rooms lacked pre-rendered image plates, causing any user-authored room to fall back to the Back Alley backdrop with 4px entity markers.

## Decision
1. **Pure `racket/base` Runtime Compiler (`core/lsl-compiler.rkt`):** Implement a self-contained lexer, recursive-descent parser, and multi-pass IR builder in `core/lsl-compiler.rkt` with zero `brag` or filesystem dependencies. It produces exact structural parity with `lang/expander.rkt`, emits structured `lsl-compile-error` diagnostics with 1-based line and column numbers, and compiles cleanly under both Racket CS and RacketScript (`compileLsl`, `initCustomWorld`).
2. **Browser Live Spec Studio & Snapshot Portability (`adapters/browser/`):** Expose `#lsl-spec-editor`, starter templates, motif helpers, and live route/model/rule tabs in Wizard mode while keeping `Adventure` as the default landing mode. Persist custom compiled `lslSource` inside `exportState` / `importState` snapshots and `IndexedDB`.
3. **Deterministic Procedural Room Plates & Vector Clipart (`adapters/browser/web/visuals.js`, `stage.js`):** Synthesize 1280x720 Canvas 2D room plates across 12 architectural motifs and 21 vector clipart prop icons inferred from kind/name/`icon` in both `sci` and `noir` styles, while honoring sanitized `https://` backdrop URLs and preserving pre-rendered plates for built-in rooms.

## Consequences
- Custom `#lang lsl` worlds run identically across native Racket tests, static GitHub Pages, and Cloudflare Workers with zero runtime LLM or image-generation API cost.
- Both `lang/` (compile-time `#lang lsl` modules) and `core/lsl-compiler.rkt` must remain aligned when syntax extensions are added.
