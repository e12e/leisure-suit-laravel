# ADR 0020: Mode Unification (`Web`/`Game`/`Build`), Global Theme, and Three-Tier TTS

- **Status:** Accepted
- **Date:** 2026-12-07
- **Extends:** ADR 0003, ADR 0004, ADR 0011, ADR 0014, ADR 0015, ADR 0016

## Context

Live playtesting and public-launch review identified three presentation and voice-output gaps across the browser SPA and hosted/local runtimes:

1. **Inconsistent mode terminology:** User-facing controls labeled the three modes `Adventure`, `Browse Site`, and `Wizard / Build Site`, obscuring the distinction between reading/browsing a generated site (`Web`), playing it on the interactive stage (`Game`), and editing its `#lang lsl` source (`Build`).
2. **Fragmented color theme:** `#browse-view` carried a standalone warm-paper light override (`adapters/browser/web/styles/modes.css`) while the rest of the application and `#lang lsl` editor box stayed dark, and no CSP-safe global `Auto (System) / Light / Dark` setting existed.
3. **Browser speech limitations & server TTS gaps:** Browser `speechSynthesis` hit Chrome's ~15-second utterance cutoff on long prose, lacked voice ranking/persistence and Markdown/HTTP/JSON sanitization, and neither the Edge BYOK proxy nor the local native Racket server exposed dedicated neural TTS endpoints.

## Decision

### 1. Mode Label Unification (`Web`, `Game`, `Build`)

- Rename all user-facing mode labels and cross-mode actions across `adapters/browser/web/` and Edge SSR (`adapters/edge/cloudflare/src/edge/render.js`) to **`Web`**, **`Game`**, and **`Build`** (including `Open in Web`, `Open in Game`, and `Play in Game`).
- Preserve internal `data-mode="browse|adventure|wizard"` attributes, `#mode=browse|adventure|wizard` URL hashes, `?mode=...` deep links, and existing DOM IDs (`#mode-browse-btn`, `#mode-adventure-btn`, `#mode-wizard-btn`) for backwards compatibility.

### 2. Global `Auto (System) / Light / Dark` Theme

- Remove the standalone warm-paper light override on `#browse-view` so all modes share one theme system.
- Add a global `Theme` selector (`#theme-select` in `#utility-dialog`) defaulting to `Auto (System)` (`auto`), supporting `auto`, `light`, and `dark` persisted under `localStorage["lsl:theme"]`.
- Load `adapters/browser/web/theme-init.js` as an external `<script src="./theme-init.js">` in `index.html` (preserving strict `Content-Security-Policy` `script-src 'self'` with zero inline scripts), updating `<meta name="color-scheme">`, `<meta name="theme-color">`, and `document.documentElement.dataset.theme` before first paint.
- Define design tokens in `adapters/browser/web/styles/tokens.css` using `<meta name="color-scheme" content="light dark">`, `:root` `color-scheme` mapping, and CSS `light-dark()` with `@media (prefers-color-scheme: dark)` fallbacks across all surfaces including the `#lang lsl` code editor shell (`.lsl-code-shell` and `.lsl-tok-*`).

### 3. Three-Tier Text-to-Speech Architecture

Separate voice output into three explicit runtime tiers while relocating `#speech-controls-slot` into `#utility-dialog` and retaining global keyboard shortcuts (`Alt+R`, `Alt+D`, `Alt+V`, `Alt+C`, `Escape`):

1. **Tier 1 — Browser Web Speech (`adapters/browser/web/speech.js`, `pub-audio.js`):**
   - Listen to `voiceschanged`, rank available voices (preferring neural/natural/enhanced system voices), and persist the selected `Voice` `<select>` choice.
   - Sanitize Markdown, wikilinks, HTTP status lines, and JSON artifacts into plain spoken prose before synthesis.
   - Split long passages at sentence boundaries into a sequential utterance queue to avoid browser speech timeout cutoffs.
2. **Tier 2 — Edge BYOK Gemini Neural TTS (`POST /api/ai/tts`):**
   - Route optional user-funded Gemini TTS through `adapters/edge/cloudflare/src/worker.js` and `src/edge/ai.js` using the authenticated user's vaulted `gemini` API key (`resolveProviderSecret`), strict model/voice allowlists (`TTS_MODELS`, `TTS_VOICE_RE`), `MAX_TTS_TEXT_CHARS` (`4000`), `MAX_TTS_STYLE_CHARS` (`200`), `MAX_TTS_AUDIO_BYTES` (`10 MB`), same-origin CSRF checks, and `assertAllowedUpstreamUrl` + `redirect: "error"`.
   - Keep `POST /api/ai/generate-audio` unrouted (`404 Route not found.`) to preserve existing API contracts.
3. **Tier 3 — Local Server Neural TTS (`adapters/ai/tts.rkt`, `adapters/server/http.rkt`):**
   - Expose `POST /api/tts` on the native Racket server dispatching configured backends (`auto`, `edge-tts`, `piper`, `macos-say`/`say`) via `process*` (no shell), enforcing `LSL_ADMIN_TOKEN` bearer auth when configured, text/rate/voice validation rejecting `-`-prefixed flag injection, custodian-backed 30-second timeouts, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store`.

## Consequences

- `Web`, `Game`, and `Build` labels match user expectations across SPA and published SSR pages without breaking deep links or automated tests tied to `#mode=*` or DOM IDs.
- Every surface, including Web reading rooms and the `#lang lsl` editor, renders consistently in both Light and Dark modes under `script-src 'self'`.
- Client-side speech works offline with zero server dependencies, while Edge BYOK users and self-hosted native Racket deployments can opt into neural TTS under strict input, auth, and SSRF bounds.
