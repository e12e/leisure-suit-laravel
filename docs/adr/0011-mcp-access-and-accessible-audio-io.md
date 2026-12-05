# ADR 0011: MCP Access (Main + Generated Sites) and Accessible Audio I/O

- Status: Accepted
- Date: 2026-12-05

## Context

Leisure Suit Laravel compiles a declarative `#lang lsl` specification into multiple targets (native Racket + SQLite, browser ES6 + IndexedDB, and multi-tenant Cloudflare Workers + D1). Two capabilities remained missing or incomplete:

1. **Standardized AI Tooling Access (MCP):** External AI assistants and local agents needed direct Model Context Protocol (JSON-RPC 2.0 `2024-11-05`) access both to the main workspace (`list_worlds`, `compile_lsl_spec`, `search_world`, `run_world_command`, `save_site_spec`, `run_site_action`) and to every user-generated `/u/:handle/:slug` site (`get_site_overview`, `list_rooms`, `list_records`, `create_record`, `update_record`, `delete_record`, `update_lsl_spec`) without ever bypassing `#lang lsl` rulebooks or field validation.
2. **Blind & Low-Vision Audio Accessibility:** Screen-reader and keyboard-only users needed first-class access to voice/speech controls before scrolling past the canvas, audio scene descriptions, speech speed persistence, synthesized Web Audio earcons, background tracker ducking, and accessible audio tools on every generated `/u/:handle/:slug` HTML page.

## Decision

1. **Scoped MCP Endpoints + Stdio Bridge (`adapters/edge/cloudflare/src/mcp.js`, `adapters/server/http.rkt`, `scripts/mcp_stdio_server.mjs`):**
   - Main project HTTP MCP lives at `/api/mcp` on both the Cloudflare Edge Worker and the native Racket HTTP server.
   - Every generated Edge site exposes its own scoped MCP endpoint at `/u/:handle/:slug/mcp`.
   - Write operations authenticate via either an active Passkey session cookie or a revocable SHA-256-hashed `lsl_mcp_...` Bearer token stored in D1 `mcp_tokens` (optionally scoped to `read` vs `read-write` and a specific `site_slug`).
   - All mutating MCP tool calls execute strictly through compiled `core/` `runCommand` / `runAction` rulebooks and `validate-props-for-kind` validators; raw SQL table writes from agents remain forbidden.
   - `scripts/mcp_stdio_server.mjs` provides a zero-dependency Node 24 stdio bridge running offline against `dist/js-entry.js` or proxying `--url` remote HTTP endpoints with `LSL_MCP_TOKEN`.

2. **Top-of-Page Accessible Audio I/O & Generated-Site Toolbar (`adapters/browser/web/{speech.js,tracker.js,index.html,app.js}`, `worker.js`):**
   - Place `#speech-controls-slot` inside a top `.accessible-audio-bar` region immediately after the skip link, keeping a single polite live region (`#sr-announcer`) paired with an assertive alert region (`#sr-alert`) and a keyboard-navigable `#room-objects-list`.
   - Provide `Alt+R` (Read Aloud), `Escape` (Stop Speaking), `Alt+D` (Describe Scene), `Alt+V` (Push to Talk / Whisper `MediaRecorder` fallback), `Alt+C` (Web Audio earcons), persistent `Rate` (`0.85x`–`1.5x`), and automatic BGM tracker ducking (`tracker.setDucking`).
   - Embed a dependency-free accessible audio toolbar (`Read Page Aloud`, `Stop`, `Rate`, `Describe Page`, `Voice Command`) and `<link rel="mcp">` in every generated `/u/:handle/:slug` HTML response.

## Consequences

- Agents can inspect and operate both showcase specs and multi-tenant generated apps over MCP HTTP or stdio while preserving `422` field validation and `403` ownership rulebook invariants.
- Sighted, low-vision, and blind users share identical interactive parity across both the main studio and published `/u/:handle/:slug` sites.
