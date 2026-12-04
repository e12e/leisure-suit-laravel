# ADR 0009: Photorealistic Film-Noir Graphics Mode

- **Status:** Accepted
- **Date:** 2026-12-04

## Context

ADR 0006 established the 5-layer Canvas 2D SCI/VGA stage pipeline (`adapters/browser/web/stage.js`) using dithered `1280x720` pixel-art room plates, foreground cutouts (`bar-fg.png`, `vip-fg.png`), and the `larry-sheet.png` sprite (`64x96` pixel-art frames). Users also want an optional toggleable **Photorealistic Film-Noir / Dreamy Blade Runner** visual presentation without altering `.lsl` world specs, breaking accessible DOM hotspots, or regressing the default SCI/VGA mode.

## Decision

Extend the Canvas 2D stage pipeline and browser shell to support a dual-style graphics switcher (`"sci"` default, `"noir"` alternate) driven by `adapters/browser/web/assets/manifest.json` and persisted in browser `localStorage`.

## Architecture & Constraints

1. **Dual-Style Manifest Configuration (`graphicsStyles` & Room `styles.noir`):**
   - `manifest.json` defines `defaultGraphicsStyle: "sci"` and `graphicsStyles.sci` / `graphicsStyles.noir` specifying `id`, `label`, `sprite`, `imageSmoothing`, and `cinematicGrade`.
   - Each room entry keeps its default `sci` fields untouched and adds `styles.noir` containing `{ plate: { webp: "./assets/<stem>-noir-plate.webp", png: "./assets/<stem>-plate.png", width: 1280, height: 720 }, foreground: null, effect: "<noir-effect>" }`.
   - Suppressing pixel-art cutouts (`foreground: null`) in `noir` avoids hard-edged dithered foreground overlays clashes over photorealistic backdrops, falling back to `.png` if WebP decoding fails.

2. **Photorealistic `1280x720` WebP Plates & Size Budget:**
   - The five room stems (`alley`, `bar`, `vip`, `blog`, `linkedin`) receive `1280x720` (16:9) photorealistic film-noir / neo-noir WebP plates (`<stem>-noir-plate.webp`), encoded via `scripts/encode_noir_plates.py` (`LANCZOS` resize and progressive quality stepping `82 -> 50`) so every plate stays `<= 280000` bytes (`<= 307200` bytes CI limit).
   - Raw intermediate images stay strictly outside the Git working tree.

3. **Anti-Aliased `larry-noir-sheet.png` Protagonist Sprite (`displayScale: 0.5`):**
   - `scripts/generate_noir_sprite.py` deterministically renders `adapters/browser/web/assets/larry-noir-sheet.png` as a `512x576` non-interlaced 8-bit RGBA PNG (`4x3` grid of `128x192` 2x supersampled silhouettes: charcoal trenchcoat, tilted fedora, cyan rim light, amber key highlight across `idle`, `walk-right`, and `walk-left`).
   - `manifest.json` configures `sprites["larry-noir"].displayScale = 0.5` so `computeSpriteDrawBox` draws crisp supersampled `128x192` frames at the same logical `64x96` world scale along `walkPolygon` and `walkBounds`.

4. **Canvas 2D Dreamy Blade Runner Post-Pass & Wet-Floor Reflection:**
   - In `"noir"` mode, `stage.js` enables `imageSmoothingEnabled = true`, renders a soft specular floor reflection ellipse beneath the protagonist shadow, runs room-tuned noir particle effects (`noir-rain`, `noir-lounge`, `noir-penthouse`, `noir-editorial`, `noir-atrium`), and appends a `renderNoirCinematicGrade` pass (`z` after foreground/sprite, recorded as `"noir-grade"` in `lastRenderOrder`) featuring soft atmospheric haze, horizontal anamorphic neon bloom, static or drifting searchlight cone (`noir-penthouse`), and a subtle 35mm vignette.
   - All gradient/compositing calls are guarded cleanly for mocked test contexts, and `@media (prefers-reduced-motion: reduce)` freezes searchlights and particle motion.

5. **UI Persistence & Accessibility:**
   - `index.html`, `style.css`, and `app.js` expose `#graphics-select` persisted under `localStorage` key `"lsl:graphics-style"`, toggling `document.documentElement.dataset.graphicsStyle` and screen-reader announcements (`announce(...)`) while maintaining WCAG AA contrast and `44px` controls.

6. **CI Verification (`scripts/check_assets.py` & `scripts/build_browser.py`):**
   - `scripts/check_assets.py` enforces `graphicsStyles`, `larry-noir-sheet.png` (`512x576` RGBA, non-blank frames, `<= 307200` bytes), all five `*-noir-plate.webp` plates (`1280x720`, `<= 307200` bytes), and all five `noir-*` effect presets using Python 3 stdlib only.

## Consequences

- Browser builds (`scripts/build_browser.py`) bundle the noir WebP plates and `larry-noir-sheet.png` for offline GitHub Pages and Cloudflare Edge static delivery.
- Existing `#lang lsl` world files, HTTP routes, and default `sci` mode remain unchanged unless `"noir"` is selected.
