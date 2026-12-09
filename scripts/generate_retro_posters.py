#!/usr/bin/env python3
"""Poster close-up registry check for Lefty's CRUD Bar.

All close-up posters in `adapters/browser/web/assets/posters/` are now authored
or raster-matched to the live SCI / Noir stage plates:
- `powerbuilder-sign.webp`, `powerbuilder-sign-back.webp`: Sharpie-on-cardboard artwork.
- `os2-warp-ad.webp`: 1994 Paul Rand / IBM OS/2 Warp 3 box art (Wikimedia Commons).
- `thinking-machines-1..3.webp`, `lotus-notes-ad.webp`: raster tribute posters.
- `os2-neon-billboard.webp`: glowing cobalt-blue glass neon close-up matching VIP plates.
- `flopperus-sign.webp`, `flopperus-sign-noir.webp`: weathered wooden signboard close-ups
  matching `flopperus-plate.webp` and `flopperus-noir-plate.webp`.

This script intentionally preserves all existing raster posters without overwriting
them with legacy flat SVG templates.
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POSTERS_DIR = ROOT / "adapters" / "browser" / "web" / "assets" / "posters"

PROTECTED_POSTERS = (
    "powerbuilder-sign.webp",
    "powerbuilder-sign-back.webp",
    "os2-warp-ad.webp",
    "thinking-machines-1.webp",
    "thinking-machines-2.webp",
    "thinking-machines-3.webp",
    "lotus-notes-ad.webp",
    "os2-neon-billboard.webp",
    "flopperus-sign.webp",
    "flopperus-sign-noir.webp",
)


def main() -> int:
    missing = [name for name in PROTECTED_POSTERS if not (POSTERS_DIR / name).is_file()]
    if missing:
        print(f"missing poster(s): {', '.join(missing)}", file=sys.stderr)
        return 1
    print(f"[ok] verified {len(PROTECTED_POSTERS)} raster poster asset(s) preserved")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
