# ADR 0027: Tiered Browser WASM Intent Translation Over Rigid `#lang lsl`

- **Status:** Accepted
- **Date:** 2026-12-11
- **Extends:** ADR 0001, ADR 0003, ADR 0004, ADR 0017, ADR 0021

## Context

Decluttering Game Mode around a free-form command prompt (`>`) invites players to type casual English (`"can I pick up the badge?"`, `"head over to the lounge"`, `"inspect the wrench"`). Previously, natural-language intent translation only existed behind the native Racket HTTP server via local Ollama (`POST /api/intent`, ADR 0003). On static GitHub Pages and Cloudflare Edge deployments, any phrasing outside the strict verb/noun grammar immediately failed.

At the same time, Architectural Invariant #3 (`AGENTS.md`) requires that an LLM remain **translator-only**: it must never emit SQL, mutate state directly, or bypass deterministic `Before`/`Check` rulebooks.

## Decision

Adopt a four-tier natural-language translation pipeline where every tier resolves into the exact same bounded JSON action tuple validated against `valid-vocabulary` and executed by `core/rulebooks.rkt`:

```json
{"verb": "<canonical-verb>", "direct": "<id|dir|kind|null>", "indirect": "<id|null>", "name": "<string|null>"}
```

### Tier 0 — Portable Deterministic NL Normalization (0 MB, `<1 ms`, Always On)
Implemented in pure `#lang racket/base` inside `core/parser.rkt` (compiled identically to native Racket CS and RacketScript ES6):
- Conversational prefix stripping (`"can I ..."`, `"I want to ..."`, `"please ..."`, `"could you ..."`, `"let me ..."`).
- Expanded multi-word natural English verb phrases (`"look around"`, `"check inventory"`, `"tell me about"`, `"walk into"`, `"set down"`, `"search for"`).
- Bounded Levenshtein edit-distance fuzzy fallback (`dist <= 1` for 4–5 char tokens, `dist <= 2` for `>= 6` char tokens) applied only after exact and substring matching fail, returning `parse-ambiguous` if multiple objects tie.

### Tier 1A — Opt-In Browser WASM Candidate Ranker (`~23 MB` ONNX)
Runs in a dedicated Web Worker (`adapters/browser/web/ai-worker.js`) using ONNX Runtime Web (WASM) with a quantized sentence encoder (default `Xenova/all-MiniLM-L6-v2`, INT8 ~23 MB):
- Dynamically enumerates the active room's legal candidate commands (`valid-vocabulary` -> `(verb, direct)` pairs, typically 15–50 candidates).
- Embeds the user's English sentence and ranks legal candidates by cosine similarity (falling back to lightweight token/character n-gram vector scoring when offline or before model download completes).
- Cannot hallucinate illegal verbs or nonexistent object IDs and stays within mobile RAM budgets.

### Tier 1B — Opt-In Browser WASM Tiny Generative LLM with Dynamic GBNF Grammar (`~100–380 MB`)
Runs in the same opt-in Web Worker (`adapters/browser/web/ai-worker.js`) via `wllama` (`llama.cpp` WASM SIMD / WebGPU) with small instruct models (`SmolLM2-135M-Instruct` Q4 ~100 MB, `SmolLM2-360M-Instruct` Q4 ~230 MB, or `Qwen2.5-0.5B` Q4 ~360 MB):
- Compiles a fresh room-scoped **GBNF grammar** from `valid-vocabulary` on every turn so token generation is mathematically constrained to legal verbs, visible/inventory entity IDs, exit directions, and kinds.
- Supports richer multi-clause phrasing and open-ended `name` extraction (`"create a note called Meeting Notes"`).

### Tier 2 — Local Native Server Ollama (`POST /api/intent`)
Preserved unchanged for native Racket server sessions (`adapters/ai/intent.rkt`).

### UX & Safety Guardrails
1. **Strict Opt-In:** Browser models are never downloaded automatically on page load. Players explicitly choose `Off (Tier 0)`, `Fast Ranker (~23 MB)`, or `Tiny LLM (~105 MB)` from the prompt's AI toggle, with download progress and a cache-clear control.
2. **Canonical Command Echo:** When AI translates an input, the UI shows the legal command that was resolved (`> grab the card -> take workgroup-badge`).
3. **Destructive Action Confirmation:** Translated `delete`, `drop`, or `teleport` actions below high confidence (`< 0.85`) prompt for explicit one-click confirmation before execution.
4. **Zero Coupling in `core/`:** WASM workers, model URLs, and browser caching live exclusively in `adapters/browser/web/`; `core/` remains 100% pure `racket/base`.

## Consequences

- Casual English works instantaneously offline via Tier 0 on all devices with zero download overhead.
- Players who opt in gain either mobile-friendly ~23 MB semantic candidate matching (Tier 1A) or full GBNF-constrained tiny LLM parsing (Tier 1B) directly in the browser without exposing gameplay to external cloud APIs or compromising deterministic `#lang lsl` rulebooks.
