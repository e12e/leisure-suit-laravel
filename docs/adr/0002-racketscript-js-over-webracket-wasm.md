# ADR 0002: RacketScript ES6 JS Over WebRacket WASM for Browser Target

- **Status:** Accepted
- **Date:** 2026-12-04

## Context

We want to deploy `#lang lsl` applications directly to browsers alongside native Racket server execution. The two active Racket-to-browser compilers are **RacketScript** (compiles a Racket subset to ES6 JavaScript) and **WebRacket** (compiles a Racket subset via Nanopass to WebAssembly `.wasm`). A third option, **Urlang**, is an S-expression JS DSL rather than a Racket compiler.

## Decision

Use **RacketScript** (ES6 JavaScript output) as the primary browser compilation target.

## Rationale

- `racketscript-compiler` is already installed on the local Racket v9.3 environment and requires no extra `wasm-tools` toolchain.
- The browser layer requires heavy DOM, HTML5 Canvas/SVG, `MediaRecorder`, `IndexedDB`, and `fetch` interaction; ES6 modules integrate with browser APIs with lower FFI friction than WASM.
- Adventure rulebook evaluation and CRUD state transitions are discrete turn-based operations rather than tight numeric loops where WASM unboxed math or tail calls dominate.

## Reversibility

Because ADR 0001 keeps `core/` in a pure, portable Racket subset, adding a WebRacket `.wasm` target later remains feasible without rewriting `#lang lsl` programs or rulebook semantics.
