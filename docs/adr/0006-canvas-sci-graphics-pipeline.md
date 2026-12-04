# ADR 0006: Canvas 2D SCI/VGA Graphics Pipeline

- **Status:** Accepted
- **Date:** 2026-12-04

## Context

The v1 browser sandbox renders rooms using lightweight `800x450` inline SVGs (`alley.svg`, `bar.svg`, `vip.svg`) and a single static `32x48` SVG character marker in `adapters/browser/web/index.html`. As *Leisure Suit Laravel* expands to multiple playable `#lang lsl` applications (`examples/leftys-crud-bar.lsl`, `examples/blog-wiki.lsl`, `examples/tiny-linkedin.lsl`), we want Sierra SCI/VGA-style atmospheric room plates, depth-scaled walk animations, foreground occlusion, and ambient particle effects while preserving:

1. Full offline GitHub Pages static deployment (`./assets/...` relative paths, compact payload size).
2. Existing `#lang lsl` room backdrop fields (`"alley.svg"`, `"bar.svg"`, `"vip.svg"`) and `tests/test-lang.rkt` assertions.
3. Accessible DOM `<button>` hotspot overlays and `prefers-reduced-motion: reduce` support.
4. Zero third-party Python dependencies in CI (`scripts/check_assets.py` using Python 3 stdlib only).

## Decision

Adopt a 5-layer HTML5 Canvas 2D + DOM hotspot graphics pipeline driven by a deterministic scripted raster asset bundle under `adapters/browser/web/assets/` and an asset manifest (`adapters/browser/web/assets/manifest.json`), validated at CI time by `scripts/check_assets.py`.

## Architecture & Constraints

1. **5-Layer Stage Stack:**
   - `z=0` **Background Plate:** `1280x720` (16:9) Sierra VGA/SCI noir room plate (`*-plate.webp` with `*-plate.png` fallback and `.svg` legacy fallback).
   - `z=1` **Dynamic Atmosphere Canvas:** `aria-hidden="true"` Canvas 2D ambient effect pass (`rain`, `neon-bar`, `vip-shimmer`, `paper-motes`, `network-pulse`) configured per room in `manifest.json`.
   - `z=2` **Interactive Entities & Depth-Scaled Sprite:** Protagonist sprite sheet (`larry-sheet.png`, `256x288` RGBA, `4x3` grid of `64x96` frames for `idle`, `walk-right`, `walk-left`) walked along `walkPolygon` and scaled continuously between `walkBounds.scaleMin` and `walkBounds.scaleMax` across `[walkBounds.yMin, walkBounds.yMax]`.
   - `z=3` **Foreground Occlusion Cutout:** `1280x720` RGBA PNG (`bar-fg.png`, `vip-fg.png`) containing transparent floor/wall regions (`alpha == 0`) and opaque foreground elements (`alpha == 255`, such as the bar patron railing, left booth wing, VIP velvet rope, and mezzanine curtains/balustrade) composited over the walking sprite.
   - `z=4` **Accessible Hotspot Layer:** Native `<button type="button">` overlays synchronized to the room's percentage coordinates above the visual canvas.

2. **Deterministic Scripted Raster Pipeline & Size Budget:**
   - Plates are authored deterministically with `uv run --with pillow` at a `640x360` logical VGA resolution using seeded textures, 4x4 Bayer ordered dithering, and crisp ink outlines, then upscaled `2x` (`Image.Resampling.NEAREST`) to `1280x720` (`32x48` -> `64x96` per frame for `larry-sheet.png`).
   - Every plate (`.webp` and `.png`), foreground mask (`*-fg.png`), and sprite sheet (`larry-sheet.png`) must stay strictly `<= 307200` bytes (`300 KB`).

3. **`manifest.json` Schema & Multi-World Resilience:**
   - Top-level keys: `version`, `stageWidth`, `stageHeight`, `aspectRatio`, `defaultRoom`, `sprites`, `effects`, `backdropAliases`, and `rooms`.
   - `rooms` covers all canonical room IDs and backdrop stems (`alley`, `back-alley`, `bar`, `leftys-bar`, `vip`, `vip-lounge`, `blog`, `site`, `wiki`, `drafts`, `linkedin`, `lobby`, `rolodex`, `cv`) with `plate` (`webp`, `png`, `width`, `height`), `svgFallback`, `foreground`, `effect`, `walkPolygon`, `walkBounds`, `spawn`, and `palette`.
   - `backdropAliases` resolves `.svg` backdrop names (`alley.svg` -> `back-alley`, `bar.svg` -> `leftys-bar`, `vip.svg` -> `vip-lounge`, etc.) so `.lsl` files do not need to break `tests/test-lang.rkt` or SVG fallback rendering.
   - All asset URLs in `manifest.json` must use strictly `./assets/...` relative paths with zero host-specific filesystem paths.

4. **Reduced Motion & Accessibility Fallback:**
   - The `<canvas>` stage carries `aria-hidden="true"` so keyboard navigation, screen readers, and focus rings operate solely on semantic `<button>` hotspots and HUD landmarks.
   - When `@media (prefers-reduced-motion: reduce)` matches, the stage renderer (`adapters/browser/web/stage.js`) freezes ambient particle animation and draws the static room plate, stationary sprite pose, and occlusion cutout without motion loops.

5. **Zero-Dependency CI Gate (`scripts/check_assets.py`):**
   - `scripts/check_assets.py` parses PNG (`IHDR`, `IDAT`, zlib decompression, scanline filters `0..4`) and WebP (`RIFF....WEBP` `VP8 `, `VP8L`, `VP8X`) binaries using Python 3 standard library modules only (`argparse`, `json`, `pathlib`, `struct`, `sys`, `zlib`).
   - Enforces dimensions (`1280x720`, 16:9), `<= 307200` bytes per file, genuine RGBA `alpha == 0` and `alpha == 255` pixel presence in `bar-fg.png`, `vip-fg.png`, and every cell of `larry-sheet.png`, sprite grid alignment, relative path hygiene, and room/stem coverage.

## Consequences

- `adapters/browser/web/stage.js` (PR 23) and `adapters/browser/web/modes.js` / `map.js` (PR 24) can load `manifest.json` without modifying `.lsl` world specs or breaking GitHub Pages subpath hosting.
- `adapters/server/http.rkt` (PR 19) adds `.webp` (`image/webp`) MIME support; until then, `manifest.json` provides `.png` fallbacks for every plate.
- Any future room plate or sprite modification must pass `python3 scripts/check_assets.py` before merge.
