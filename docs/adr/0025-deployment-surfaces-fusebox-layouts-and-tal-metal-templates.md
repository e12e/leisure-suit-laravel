# ADR 0025: Deployment Surface Stripping, Fusebox Sections/Layouts, and Zope TAL/METAL Templates

- **Status:** Accepted
- **Date:** 2026-12-09
- **Extends:** ADR 0001, ADR 0017, ADR 0020, ADR 0021

## Context

Previously, `#lang lsl` sites shared one fixed three-tab browser shell (`Web`, `Game`, `Build`), while Edge SSR (`adapters/edge/cloudflare/src/edge/render.js`) injected audio bars and adventure links into general sites unless routed through the `client-homepage` special case (`render-standard-web.js`). Writing pure websites or wikis also forced authors to declare spatial adventure scaffolding (`room`, `east of`, `The player starts in ...`, single-line escaped `\n\n` strings).

Three architectural patterns resolve this without compromising live authoring inside Studio:

1. **Smalltalk image deployment stripping:** Keep authoring tools in Studio, while letting any specification deploy a stripped end-user surface (`web only`, `game only`, or `hybrid`).
2. **Inform 7 / Ink ergonomics + ColdFusion Fusebox structure:** Treat non-spatial web routes as Fusebox Circuits (`section` with optional nested `layout`), support multi-line `"""..."""` Markdown blocks, keep optional audio/sign-in discreet in the footer on `web only` builds, and route links through target-agnostic Exit Fuseactions (XFAs).
3. **Zope TAL/METAL templates:** Support valid, standalone-viewable HTML5 sample files using `metal:define-macro` / `metal:use-macro` / `metal:define-slot` / `metal:fill-slot` and `tal:define` / `tal:condition` / `tal:repeat` / `tal:content` / `tal:replace` / `tal:attributes` / `tal:omit-tag` over safe path/string TALES expressions (zero `eval` or arbitrary scripting), exposing page revision versioning (`vN` + revision history) cleanly.

## Decision

1. **Portable Compiler & IR (`core/world.rkt`, `core/design.rkt`, `core/lsl-compiler.rkt`, `lang/reader.rkt`, `adapters/browser/entry.rkt`):**
   - Add optional trailing fields on `room-def` (`layout`, `section?`) and `world-spec` (`deploy-surface`: `"web"` | `"game"` | `"hybrid"`, `template`: string).
   - Parse `"""..."""` multi-line prose strings, `Deploy as web only [with design|layout "<preset>"].` / `Deploy as game only.` / `Deploy as hybrid.`, `Template is "<name>".`, and `<Name> is a section at "/path" [using <layout> layout].`.
   - Add corporate/documentation design presets `"corporate-wiki"` and `"docs-handbook"` (plus aliases `"corporate-swiss"` and `"corporate-editorial"`).
2. **Zero-Dependency TAL/METAL Renderer & Working HTML Sample Templates (`adapters/browser/web/tal-metal.js`, `adapters/browser/web/templates/*.html`, `builtins.js`):**
   - Implement a pure ES6 TAL/METAL engine with strict attribute escaping, safe URL checks, `<script>` stripping on untrusted templates, and `default` mockup fallback preservation.
   - Ship working standalone HTML5 sample templates (`corporate-shell.html`, `corporate-page.html`, `wiki-handbook.html`) featuring a subtle footer (`<footer>` with collapsible Read Aloud and author Sign In / Edit link, never a top audio bar).
3. **Cross-Target Surface Stripping & Versioning (`render.js`, `render-wiki-design.js`, `static-bundle.js`, `modes.js`, `app.js`):**
   - Honor `deploySurface`, `template`, `section`/`layout`, revisions, and subtle footer consistently across Edge SSR, static HTML/ZIP export, and standalone browser `?surface=web|game|studio` launches.

## Consequences

- Any `.lsl` specification can deploy as a standalone white-label corporate site or handbook (`web only`), a standalone retro adventure (`game only`), or a 3-mode showcase (`hybrid`).
- Web designers can edit working HTML5 TAL/METAL mockups and preview them in a browser with placeholder content before compiling live LSL data and page revisions into them.
- `core/` remains 100% pure `racket/base` with identical Racket CS and RacketScript ES6 output.
