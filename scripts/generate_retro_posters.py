#!/usr/bin/env python3
"""Generate crisp close-up retro poster & cardboard sign WebP assets for Lefty's CRUD Bar."""

from __future__ import annotations

import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POSTERS_DIR = ROOT / "adapters" / "browser" / "web" / "assets" / "posters"

# NOTE: adapters/browser/web/assets/posters/powerbuilder-sign.webp and
# adapters/browser/web/assets/posters/powerbuilder-sign-back.webp are hand-scrawled
# Sharpie-on-cardboard raster artwork and are intentionally not overwritten by
# this SVG generator.

# NOTE: adapters/browser/web/assets/posters/os2-warp-ad.webp uses genuine 1994 Paul Rand / IBM
# OS/2 Warp Version 3 box art sourced from Wikimedia Commons (File:OS-2_Warp_Version_3_box_art.svg)
# and is intentionally not overwritten by this synthetic poster generator.

OS2_NEON_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 760" width="1120" height="760">
  <rect width="1120" height="760" fill="#070b14"/>
  <!-- Top burned-in disclaimer -->
  <rect x="0" y="0" width="1120" height="54" fill="#111827"/>
  <text x="560" y="35" text-anchor="middle" font-family="monospace" font-weight="bold" font-size="21" fill="#fde047">AI-GENERATED TRIBUTE SIGN — NOT AN ORIGINAL CORPORATE DISPLAY</text>
  <!-- Neon frame -->
  <rect x="46" y="86" width="1028" height="622" rx="26" fill="#091326" stroke="#38bdf8" stroke-width="10"/>
  <rect x="64" y="104" width="992" height="586" rx="18" fill="none" stroke="#1d4ed8" stroke-width="4"/>
  <text x="560" y="248" text-anchor="middle" font-family="Impact, sans-serif" font-size="92" fill="#7dd3fc" letter-spacing="4">OS/2 WARP CONNECT</text>
  <text x="560" y="346" text-anchor="middle" font-family="sans-serif" font-weight="bold" font-size="52" fill="#f472b6">+ LOTUS SMARTSUITE</text>
  <line x1="150" y1="398" x2="970" y2="398" stroke="#38bdf8" stroke-width="4" stroke-dasharray="18 10"/>
  <text x="560" y="476" text-anchor="middle" font-family="monospace" font-weight="bold" font-size="38" fill="#fde047">PEER-TO-PEER WITHOUT TEARS</text>
  <text x="560" y="544" text-anchor="middle" font-family="monospace" font-size="28" fill="#cbd5e1">Token-Ring • LAN Server • NetWare • TCP/IP-32</text>
  <text x="560" y="618" text-anchor="middle" font-family="monospace" font-size="24" fill="#6ee7b7">LEFTY'S VIP MEZZANINE NEON SIGN — 1995 WORKGROUP TRIBUTE</text>
</svg>
"""

FLOPPERUS_SIGN_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 1200" width="960" height="1200">
  <defs>
    <linearGradient id="fp-board" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#1e2430"/>
      <stop offset="55%" stop-color="#151923"/>
      <stop offset="100%" stop-color="#0d1017"/>
    </linearGradient>
    <linearGradient id="fp-wood" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#6b4423"/>
      <stop offset="100%" stop-color="#3f2612"/>
    </linearGradient>
  </defs>
  <rect width="960" height="1200" fill="#0f0c09"/>
  <!-- Weathered timber backing frame -->
  <rect x="34" y="34" width="892" height="1132" rx="14" fill="url(#fp-wood)" stroke="#241509" stroke-width="6"/>
  <rect x="58" y="58" width="844" height="1084" rx="8" fill="url(#fp-board)" stroke="#d97706" stroke-width="5"/>
  <!-- Corner bolts -->
  <circle cx="88" cy="88" r="10" fill="#94a3b8" stroke="#334155" stroke-width="3"/>
  <circle cx="872" cy="88" r="10" fill="#94a3b8" stroke="#334155" stroke-width="3"/>
  <circle cx="88" cy="1112" r="10" fill="#94a3b8" stroke="#334155" stroke-width="3"/>
  <circle cx="872" cy="1112" r="10" fill="#94a3b8" stroke="#334155" stroke-width="3"/>
  <!-- Vintage header badge -->
  <rect x="220" y="96" width="520" height="44" rx="22" fill="#92400e" stroke="#fbbf24" stroke-width="2"/>
  <text x="480" y="126" text-anchor="middle" font-family="monospace" font-weight="bold" font-size="22" fill="#fef3c7" letter-spacing="2">ESTABLISHED 1991 • BULK DISKETTE DUPLICATION</text>
  <!-- Main Signboard Title -->
  <text x="480" y="274" text-anchor="middle" font-family="Impact, 'Arial Black', sans-serif" font-size="108" fill="#fbbf24" letter-spacing="2">Floppies&quot;R&quot;us</text>
  <line x1="120" y1="312" x2="840" y2="312" stroke="#f59e0b" stroke-width="5"/>
  <!-- Subtitle requested by user -->
  <text x="480" y="388" text-anchor="middle" font-family="Georgia, serif" font-style="italic" font-weight="bold" font-size="40" fill="#f8fafc">"We will distribute it for you wholesale."</text>
  <!-- Stylized 3.5-inch HD Floppy Diskette emblem -->
  <g transform="translate(330, 440)">
    <rect x="0" y="0" width="300" height="316" rx="14" fill="#1d4ed8" stroke="#93c5fd" stroke-width="5"/>
    <polygon points="0,0 264,0 300,36 300,316 0,316" fill="#1d4ed8" stroke="#93c5fd" stroke-width="5"/>
    <!-- Sliding metal shutter -->
    <rect x="74" y="2" width="144" height="104" rx="4" fill="#cbd5e1" stroke="#475569" stroke-width="3"/>
    <rect x="158" y="16" width="38" height="76" fill="#1e293b"/>
    <!-- Paper wholesale label -->
    <rect x="34" y="146" width="232" height="148" rx="6" fill="#fefce8" stroke="#94a3b8" stroke-width="2"/>
    <rect x="34" y="146" width="232" height="34" rx="4" fill="#dc2626"/>
    <text x="150" y="170" text-anchor="middle" font-family="monospace" font-weight="bold" font-size="18" fill="#ffffff">1.44 MB DS/HD • WHOLESALE</text>
    <text x="150" y="216" text-anchor="middle" font-family="monospace" font-weight="bold" font-size="22" fill="#0f172a">DISK 1 OF 24</text>
    <text x="150" y="250" text-anchor="middle" font-family="monospace" font-size="15" fill="#334155">FLOPPIES&quot;R&quot;US DIST. CO.</text>
    <text x="150" y="278" text-anchor="middle" font-family="monospace" font-size="15" fill="#475569">SECOND-FLOOR ATTIC LOFT</text>
  </g>
  <!-- Disused wholesale price list -->
  <rect x="116" y="802" width="728" height="176" rx="10" fill="#0f172a" stroke="#475569" stroke-width="3"/>
  <text x="480" y="848" text-anchor="middle" font-family="monospace" font-weight="bold" font-size="24" fill="#38bdf8">10,000x 3.5" FLOPPIES • SHRINK-WRAP • POLY MAILERS</text>
  <text x="480" y="896" text-anchor="middle" font-family="monospace" font-size="21" fill="#e2e8f0">Now repurposed as Larry's attic control room:</text>
  <text x="480" y="936" text-anchor="middle" font-family="monospace" font-weight="bold" font-size="21" fill="#fbbf24">Self-Hosting Workbench • Cloudflare Key Vault • Admin Logs</text>
  <!-- Bottom plate -->
  <text x="480" y="1064" text-anchor="middle" font-family="monospace" font-weight="bold" font-size="22" fill="#94a3b8">2ND FLOOR ACROSS THE ALLEY — ROOM /OFFICE</text>
</svg>
"""

SPECS = [
    ("os2-neon-billboard.webp", OS2_NEON_SVG),
    ("flopperus-sign.webp", FLOPPERUS_SIGN_SVG),
]


def main() -> int:
    POSTERS_DIR.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        for filename, svg_text in SPECS:
            svg_path = tmp / filename.replace(".webp", ".svg")
            png_path = tmp / filename.replace(".webp", ".png")
            out_path = POSTERS_DIR / filename
            svg_path.write_text(svg_text, encoding="utf-8")
            subprocess.run(
                ["/opt/homebrew/bin/rsvg-convert", str(svg_path), "-o", str(png_path)],
                check=True,
            )
            subprocess.run(
                ["/opt/homebrew/bin/cwebp", "-quiet", "-q", "88", str(png_path), "-o", str(out_path)],
                check=True,
            )
            print(f"[ok] wrote {out_path} ({out_path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
