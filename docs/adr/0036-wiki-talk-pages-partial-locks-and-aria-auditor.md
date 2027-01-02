# ADR 0036: Wiki Talk Pages, Partial Locks, Multimodal Authoring Patches, and ARIA Auditor

- **Status:** Accepted
- **Date:** 2027-01-02
- **Extends:** [ADR 0003](0003-whisper-cpp-and-deterministic-core-with-local-llm.md), [ADR 0021](0021-inform7-input-dsl-policies-semantic-highlighting-and-formatter.md), [ADR 0027](0027-browser-wasm-intent-translation.md), [ADR 0028](0028-on-device-mesm-tts-consolidation.md), [ADR 0029](0029-compiler-derived-positive-security-waf.md), [ADR 0035](0035-minimal-blog-composable-kinds-and-zengarden-themes.md)
- **Related:** [docs/DESIGN.md](../DESIGN.md)

## 1. Context

Phase 1 delivered 4-line blog defaults, composable kind refinement, and the CSS Zen Garden skeleton/importer/browser. Three capabilities from [docs/DESIGN.md](../DESIGN.md) remain for Phase 2:

1. **Wiki collaboration & selective locking:** Open/closed wikis need first-class per-page **Talk Pages** (`/p/<slug>/talk`) and route/room-scoped partial edit locks (`Allow editors to update in Runbooks.` / `Allow editors to update on "/runbooks/*".`).
2. **Accessible structural auditing:** Vision-impaired authors need an automated SXML ARIA audit returning concise text, JSON, and spoken findings without booting a headless browser.
3. **Multimodal `#lang lsl` authoring patches:** Existing voice/LLM translation maps gameplay intents; authoring requires a translator-only patch loop that validates every proposed `#lang lsl` diff through `core/lsl-compiler.rkt` and `core/format.rkt` before applying.

## 2. Decision

### 2.1 `talkable` Trait and Per-Page Talk Pages
- Support `talkable` as a composable trait on content kinds (`A WikiPage is talkable.`, included by default in `Include "wiki".` alongside `TalkNote` records).
- Render `/p/<slug>/talk` links and thread summaries cleanly in zero-JS TAL/METAL HTML and Browse mode (`modes/browse-article.js`).

### 2.2 Partial Route and Room Edit Locks
- Extend `Allow <roles> to <verbs> <target>.` with `in <Room>` and `on "<route-pattern>"` scope qualifiers.
- Store optional scope in `allow-policy-def` (backward-compatible) and enforce it in `core/rulebooks.rkt` and `core/waf.rkt`.

### 2.3 Portable SXML ARIA Auditor (`core/aria-audit.rkt`)
- Pure `#lang racket/base` auditor inspecting compiled TAL/METAL SXML for:
  - Landmark regions (`main`, `nav`, `contentinfo` / `banner` / `complementary`).
  - Sequential heading order (`h1`..`h6` without level skips).
  - Non-empty `alt` (or explicit decorative `alt=""` with `role="presentation"` / `aria-hidden="true"`) on `<img>`.
  - Accessible labels on form controls (`label[for]`, wrapping `label`, `aria-label`, `aria-labelledby`).
  - Non-empty accessible names on `<button>` and `<a>`.
  - `:target` gallery lightbox close-link labels.
- Expose via CLI (`lsl audit a11y <world.lsl> [--json]`) and spoken summary helper for `mesm-tts`.

### 2.4 Translator-Only Multimodal Authoring Patcher
- `adapters/ai/author-patch.rkt` and `adapters/browser/web/author-assistant.js` translate natural-language voice/text requests into proposed `#lang lsl` diffs using a small LLM (or deterministic fallback rules).
- Every proposal MUST pass `compile-lsl-source` and `format-lsl-source` before it can be applied. No direct state mutation or JS/SQL emission is permitted.

## 3. Consequences

- Wikis transition smoothly from open (`Allow anyone`) to selectively locked (`Allow editors to update on "/ops/*".`) with built-in per-page discussion threads.
- Accessibility auditing runs deterministically in `core/` and CI without Chromium.
- Voice/text authoring preserves the strict LLM-as-translator boundary.
