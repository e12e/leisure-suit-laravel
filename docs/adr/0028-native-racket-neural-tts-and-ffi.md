# ADR 0028: Native Racket Neural TTS and Lazy Sherpa-ONNX FFI

- **Status:** Accepted
- **Date:** 2026-12-12
- **Extends:** ADR 0003, ADR 0011, ADR 0020

## Context

Tier 3 local server text-to-speech (ADR 0020) previously dispatched exclusively to external CLI subprocesses (`edge-tts` via Python, `piper`, or macOS `/usr/bin/say`). That design carried two practical limitations:

1. **Runtime dependency friction:** Running neural TTS on Windows, Linux containers, or clean macOS hosts required installing a Python virtualenv for `edge-tts` or building native `piper` binaries, while `/usr/bin/say` is macOS-only.
2. **In-process native ONNX support without startup crashes:** Loading an offline neural TTS shared library (such as `libsherpa-onnx-c-api`) eagerly at module import time breaks test suites, CI runners, and locked-down Windows hosts (including WDAC-enforced machines) where the native `.dll`, `.so`, or `.dylib` is absent or disallowed.

Architectural Invariant 1 (`AGENTS.md`) also requires `core/` to stay strictly portable across native Racket and RacketScript ES6 with zero `ffi/unsafe` usage.

## Decision

Introduce two native Racket neural TTS backends isolated under `adapters/ai/` sharing a common `tts-result` contract (`adapters/ai/tts-types.rkt`), keeping `core/` untouched:

### 1. Pure Racket Edge Neural TTS (`adapters/ai/tts-edge-native.rkt`)

- Implement the Microsoft Edge ReadAloud neural TTS WebSocket protocol directly in `#lang racket/base` using Racket's standard `openssl`, `racket/tcp`, `file/sha1`, `net/base64`, and a self-contained RFC 6234 SHA-256 implementation for `Sec-MS-GEC` token framing.
- Implement RFC 6455 client frame masking, SHA-1 `Sec-WebSocket-Accept` verification, `ping`/`pong` and fragmented frame reassembly, `speech.config` + XML-escaped SSML framing with NUL and voice/rate/pitch/volume validation, `Path:audio` binary MP3 extraction, and paragraph/sentence chunking for long inputs.
- Expose injectable `#:host`, `#:port`, and `#:tls?` parameters so RackUnit tests (`tests/test-tts-edge-native.rkt`) verify the full WebSocket synthesis round-trip offline against a loopback `racket/tcp` mock server.
- Provide `scripts/speak-text.rkt` as a standalone CLI helper (`--text` or `--in-file`, `--out`, `--voice`, `--backend`).

### 2. Strictly Lazy Sherpa-ONNX C API FFI (`adapters/ai/tts-sherpa.rkt`)

- Bind the Sherpa-ONNX offline TTS C API (`SherpaOnnxCreateOfflineTts`, `SherpaOnnxOfflineTtsGenerate`, `SherpaOnnxDestroyOfflineTtsGeneratedAudio`, `SherpaOnnxDestroyOfflineTts`) using `ffi/unsafe` inside `adapters/ai/tts-sherpa.rkt` only.
- Never open `libsherpa-onnx-c-api` at module `require` time. Resolve the library and symbols lazily inside `(ffi-lib lib-name #:fail (lambda () #f))` wrapped in `with-handlers` so missing libraries or OS code-integrity blocks return `(tts-result #f 'sherpa-onnx ...)` without raising an unhandled exception.
- Release native C handles (`SherpaOnnxDestroyOfflineTtsGeneratedAudio` and `SherpaOnnxDestroyOfflineTts`) inside `dynamic-wind` cleanup thunks.
- Encode returned float32 PCM samples (`[-1.0, 1.0]`, with clamping and NaN/Inf guarding) into 16-bit little-endian RIFF/WAVE bytes in pure Racket.

### 3. Unified Dispatch Order (`adapters/ai/tts.rkt`, `adapters/server/http.rkt`)

- Dispatch explicit backends (`'edge-native`, `'sherpa-onnx`, `'edge-tts`, `'piper`, `'macos-say`/`'say`) directly, and synthesize `'edge-native` / `'sherpa-onnx` into memory without intermediate temporary files when called via `tts-synthesize`.
- Resolve `'auto` in priority order: `LSL_TTS_BACKEND` override -> `'edge-native` (opt-in via `LSL_EDGE_NATIVE_TTS` or `#:edge-native? #t`, preserving offline-first defaults for local server `auto` calls) -> `'sherpa-onnx` (when library and model/tokens files are ready) -> `'edge-tts` -> `'piper` -> `'macos-say`.
- Register `"edge-native"` and `"sherpa-onnx"` in `adapters/server/http.rkt` `valid-tts-backends` for `POST /api/tts`.

## Consequences

- Neural TTS works from native Racket with zero Python or external CLI dependencies via `'edge-native`, while offline hosts with local ONNX voice assets can synthesize directly in-process via `'sherpa-onnx`.
- Hosts without native shared libraries or network access degrade cleanly to structured `tts-result` errors or local fallback backends with zero startup or import crashes.
- `core/` remains free of `ffi/unsafe` and network/filesystem side effects, preserving RacketScript browser compilation parity.
- Upstream changes to Microsoft's public Edge ReadAloud WebSocket protocol affect only `adapters/ai/tts-edge-native.rkt` and do not disrupt offline `'sherpa-onnx`, `'piper`, or `'macos-say` backends.
