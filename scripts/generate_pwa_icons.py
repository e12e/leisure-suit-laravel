#!/usr/bin/env python3
"""Generate deterministic retro LSL PWA icons (SVG + 192x192 & 512x512 RGBA PNGs)."""

from __future__ import annotations

import struct
import zlib
from pathlib import Path

ASSETS_DIR = Path(__file__).resolve().parent.parent / "adapters" / "browser" / "web" / "assets"

SVG_ICON = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="Leisure Suit Laravel">
  <rect width="512" height="512" rx="88" fill="#0b0c15"/>
  <rect x="28" y="28" width="456" height="456" rx="68" fill="#151828" stroke="#ffbe55" stroke-width="18"/>
  <rect x="68" y="88" width="376" height="232" rx="22" fill="#0e101c" stroke="#7dd3fc" stroke-width="12"/>
  <text x="256" y="232" text-anchor="middle" font-family="ui-monospace, Menlo, Consolas, monospace" font-weight="700" font-size="112" fill="#ffbe55">LSL</text>
  <rect x="116" y="360" width="280" height="56" rx="16" fill="#ffbe55"/>
  <text x="256" y="399" text-anchor="middle" font-family="ui-monospace, Menlo, Consolas, monospace" font-weight="700" font-size="34" fill="#1b1206">CRUD &amp; SCI</text>
</svg>
"""


def encode_rgba_png(width: int, height: int, rgba_rows: list[bytes]) -> bytes:
    """Encode raw RGBA scanlines into a valid PNG byte stream using zlib."""
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw = b"".join(b"\x00" + row for row in rgba_rows)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, level=9))
        + chunk(b"IEND", b"")
    )


def render_retro_icon(size: int) -> bytes:
    """Render a crisp retro dark/amber/cyan pixel emblem at size x size RGBA."""
    bg = bytes((11, 12, 21, 255))       # #0b0c15
    panel = bytes((21, 24, 40, 255))    # #151828
    amber = bytes((255, 190, 85, 255))  # #ffbe55
    cyan = bytes((125, 211, 252, 255))  # #7dd3fc
    ink = bytes((27, 18, 6, 255))       # #1b1206

    # 16x16 bitmap glyph for "L S L" + badge bar (scaled cleanly)
    glyph_w, glyph_h = 16, 16
    grid = [
        "................",
        ".OOOOOOOOOOOOOO.",
        ".O............O.",
        ".O.CC..CCC..C.O.",
        ".O.C...C....C.O.",
        ".O.C...CCC..C.O.",
        ".O.C.....C..C.O.",
        ".O.CCC.CCC..CCO.",
        ".O............O.",
        ".O..AAAAAAAA..O.",
        ".O..AIIIIIIA..O.",
        ".O..AAAAAAAA..O.",
        ".O............O.",
        ".OOOOOOOOOOOOOO.",
        "................",
        "................",
    ]
    palette = {
        ".": panel,
        "O": amber,
        "C": cyan,
        "A": amber,
        "I": ink,
    }
    border = max(4, size // 16)
    rows: list[bytes] = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            if x < border or x >= size - border or y < border or y >= size - border:
                px = bg
            else:
                gx = min(glyph_w - 1, ((x - border) * glyph_w) // (size - 2 * border))
                gy = min(glyph_h - 1, ((y - border) * glyph_h) // (size - 2 * border))
                px = palette.get(grid[gy][gx], bg)
            row.extend(px)
        rows.append(bytes(row))
    return encode_rgba_png(size, size, rows)


def main() -> int:
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    (ASSETS_DIR / "pwa-icon.svg").write_text(SVG_ICON, encoding="utf-8")
    (ASSETS_DIR / "pwa-icon-192.png").write_bytes(render_retro_icon(192))
    (ASSETS_DIR / "pwa-icon-512.png").write_bytes(render_retro_icon(512))
    print("[ok] Generated pwa-icon.svg, pwa-icon-192.png, pwa-icon-512.png")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
