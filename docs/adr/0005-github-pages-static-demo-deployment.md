# ADR 0005: GitHub Pages Static Demo Deployment

- **Status:** Accepted
- **Date:** 2026-12-04

## Context

We want to publish a live, zero-install browser demo of *Lefty's CRUD Bar* (`examples/leftys-crud-bar.lsl`) on GitHub Pages alongside the native Racket server target.

## Decision

Compile the portable `core/` and reference `.lsl` application into a static ES6 JavaScript bundle (`dist/`) using `racketscript-compiler`, and deploy `dist/` via a GitHub Actions workflow to GitHub Pages.

## Architecture & Constraints

1. **Static-First Demo Scope:**
   - The GitHub Pages bundle runs entirely in the browser with `IndexedDB` persistence (plus reset and JSON export/import controls), the Sierra-style layered SVG/Canvas room viewport, the SCUMM verb grid, and the deterministic text parser.
   - All asset URLs and dynamic imports must use relative paths (or honor the `/<repo>/` base path) so the bundle works at `https://<user>.github.io/leisure-suit-laravel/`.
2. **Voice & LLM Degradation on Static HTTPS Hosting:**
   - **Zero-backend default:** Deterministic parser + browser Web Speech API (`SpeechRecognition` / `speechSynthesis`), which benefits from GitHub Pages serving over HTTPS (required by browsers for microphone access).
   - **Optional in-browser `whisper.cpp` WASM:** If client-side Whisper WASM is added to the static demo, prefer a single-threaded WASM build because GitHub Pages does not allow setting custom `Cross-Origin-Opener-Policy` (`COOP`) or `Cross-Origin-Embedder-Policy` (`COEP`) HTTP headers needed for `SharedArrayBuffer` multi-threading without a service-worker workaround.
   - **Optional localhost bridge:** Power users running local `whisper-cli` and `ollama` locally can connect the static page to a localhost endpoint when enabled.
3. **Repository Visibility Caveat:**
   - GitHub Pages on private repositories requires GitHub Pro, Team, or Enterprise. On a free GitHub account, the repository must be public; `e12e/leisure-suit-laravel` is configured as a public repository.

## Consequences

- A GitHub Actions workflow in Phase 2/4 must install Racket + `racketscript-compiler`, build `dist/`, and publish via `actions/deploy-pages`.
- Browser adapter code must never assume root `/` hosting or require a running Racket backend for the demo path.
