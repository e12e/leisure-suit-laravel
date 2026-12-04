# ADR 0003: `whisper.cpp` STT and Deterministic Core with Local LLM Intent Parsing

- **Status:** Accepted
- **Date:** 2026-12-04

## Context

The system requires local voice input/output and natural-language flexibility without sacrificing web-application correctness or security. Standard text parsers suffer from "guess the verb" friction, while naive LLM agents hallucinate state changes and bypass authorization checks.

## Decision

1. **Speech-to-Text (`whisper.cpp` from start):** Use `whisper.cpp` (`/opt/homebrew/bin/whisper-cli` initially, with optional `ffi/unsafe` bindings to `libwhisper.dylib` later) on `ffmpeg`-normalized 16kHz WAV audio.
2. **Deterministic Execution Boundary:** The `#lang lsl` rulebook engine is the sole authority over state mutations and database writes.
3. **Constrained Local LLM Intent Mapping:** Use `Bogdanp/racket-ollama` (`ollama` Racket package) with local models (`qwen3:4b` or `gemma4:e4b`) and strict JSON-schema output to map freeform speech or text onto valid `(verb direct indirect)` tuples bounded to currently visible entities and exits.
4. **OpenEuroLLM Prelude Tracking:** Record OpenEuroLLM Prelude 9B (<https://openeurollm.eu/blog/prelude-announcement>) as a future local model option once instruction-tuned / GGUF derivatives are available (noting that the initial Prelude 9B release is a base next-token model rather than instruct-tuned).
5. **Local TTS Progression:** Start with macOS `/usr/bin/say` behind a pluggable TTS adapter, then add local neural ONNX TTS (Piper or Kokoro) without changing `core/`.

## Consequences

- Voice transcription and intent parsing work fully offline on Apple Silicon.
- Any failure or ambiguity in STT or LLM mapping falls back cleanly to deterministic parser prompts or SCUMM/web controls without risking invalid state mutations.
