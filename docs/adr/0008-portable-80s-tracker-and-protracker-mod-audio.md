# ADR 0008: Portable 80s Chiptune Tracker & Vintage ProTracker `.mod` Audio Engine

- **Status:** Accepted
- **Date:** 2026-12-04

## Context

*Leisure Suit Laravel* combines Sierra AGI/SCI room scenes, LucasArts SCUMM controls, and an 80s neon noir aesthetic across *Lefty's CRUD Bar*, *LSL Blog & Wiki*, and *Tiny LinkedIn*. Text and optional TTS alone leave rooms silent, whereas shipping heavy pre-rendered MP3/WAV tracks bloats the static GitHub Pages and Cloudflare Workers bundles and detaches music from world/room state.

## Decision

1. **Pure Portable Tracker Model (`core/tracker.rkt`):** Define soundtrack definitions, ProTracker Amiga note-to-period tables (`C-1` through `B-3`), room/world bindings, and a binary ProTracker `M.K.` `.mod` exporter in strict `#lang racket/base`, compiling cleanly to both native Racket v9.3 and ES6 JS via `racketscript-compiler`.
2. **Dual Browser Web Audio Playback (`adapters/browser/web/mod-parser.js` & `tracker.js`):**
   - Decode genuine 4-channel and 8-channel Amiga ProTracker/SoundTracker `.mod` files (`M.K.`, `4CHN`, `FLT4`, `6CHN`, `8CHN`, and 15-sample legacy modules) with hardware sample loops, Amiga PAL clock pitch math, Paula stereo panning, and classic pattern effects (`0xy`, `1xx`, `2xx`, `Axy`, `Bxx`, `Cxx`, `Dxx`, `Fxx`).
   - Ship an original generated `.mod` theme (`adapters/browser/web/assets/leftys-theme.mod`) alongside five 4-channel 80s synthwave/lounge/adventure tracks compiled from `core/tracker.rkt` and support user-supplied `.mod` file loading/drag-and-drop.
3. **Explicit User Activation & Accessibility:** Never auto-start `AudioContext` on initial page load; start audio only on user interaction with native `<button>`/`<select>`/`<input type="range">` controls, `:focus-visible` indicators, and forced-colors styling.

## Consequences

- Music assets add `< 25 KB` (`leftys-theme.mod`) to `dist/` and work offline identically on GitHub Pages, Cloudflare Workers, and the native Racket server.
- Users can listen to room-responsive 80s chiptunes or drop in classic Amiga `.mod` modules directly in the browser.
- Pure tracker logic remains unit-testable via `rackunit` (`tests/test-tracker.rkt`) and Node 24 (`tests/test-tracker-mod.mjs`).
