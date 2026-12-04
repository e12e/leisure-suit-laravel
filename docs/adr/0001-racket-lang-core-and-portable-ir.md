# ADR 0001: Racket `#lang lsl` Core and Portable IR

- **Status:** Accepted
- **Date:** 2026-12-04

## Context

The goal is a natural-language web framework and adventure engine inspired by Inform 7 and Laravel ("Leisure Suit Laravel"). Inform 7 v10 is open-source (Artistic License 2.0) and can compile to ANSI C (`-format=C/no-main -basic`) via `BasicInformKit` and `Inter` IR, which could be embedded in a C or Racket FFI host.

## Decision

Implement a dedicated Inform-7-inspired `#lang lsl` language in Racket (using `brag` for parsing and Racket macros for lowering) over a pure, portable Racket `core/` module instead of embedding the upstream Inform 7 compiler.

## Alternatives Considered

1. **Embed Inform 7 v10 C output (`-format=C/no-main`):** Gives genuine Inform 7 English syntax, but its `i7process_t` runtime assumes a single-threaded VM model and lacks native ergonomics for concurrent HTTP request handling, SQLite/Postgres persistence, and modular browser JS compilation.
2. **Build directly in PHP or TypeScript:** Loses Racket's `#lang` reader/macro tooling for clean natural-language syntax extension.

## Consequences

- `core/` must remain strictly pure and portable (structs, hashes, lists) so it compiles cleanly on both native Racket v9.3 and `racketscript-compiler`.
- Host I/O (HTTP, SQL, browser DOM, audio/LLM) lives exclusively in `adapters/`.
- We trade 100% Inform 7 syntax compatibility for full control over web routing, schema definitions, and dual-target compilation.
