#!/usr/bin/env python3
"""Generate crisp close-up retro poster & cardboard sign WebP assets for Lefty's CRUD Bar."""

from __future__ import annotations

import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POSTERS_DIR = ROOT / "adapters" / "browser" / "web" / "assets" / "posters"

POWERBUILDER_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 1200" width="960" height="1200">
  <defs>
    <linearGradient id="cb-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#c69c6d"/>
      <stop offset="50%" stop-color="#b58958"/>
      <stop offset="100%" stop-color="#9e7244"/>
    </linearGradient>
    <pattern id="cb-flute" width="16" height="16" patternUnits="userSpaceOnUse">
      <rect width="16" height="16" fill="none"/>
      <line x1="0" y1="0" x2="16" y2="0" stroke="#855a30" stroke-opacity="0.22" stroke-width="2"/>
      <line x1="0" y1="8" x2="16" y2="8" stroke="#e2bd91" stroke-opacity="0.14" stroke-width="1"/>
    </pattern>
  </defs>
  <rect width="960" height="1200" fill="#18120c"/>
  <!-- Outer wooden crate & brick shadow frame -->
  <rect x="34" y="42" width="892" height="1116" rx="18" fill="#6f4c28" stroke="#422a12" stroke-width="6"/>
  <!-- Tattered corrugated cardboard sheet -->
  <polygon points="58,72 904,64 892,588 906,612 894,1132 68,1124 54,608 70,582" fill="url(#cb-bg)" stroke="#5c3d1e" stroke-width="5"/>
  <polygon points="58,72 904,64 892,588 906,612 894,1132 68,1124 54,608 70,582" fill="url(#cb-flute)"/>
  <!-- Folding crease -->
  <line x1="62" y1="594" x2="900" y2="594" stroke="#5b3b1c" stroke-width="4" stroke-dasharray="14 8" opacity="0.65"/>
  <!-- Duct tape strips -->
  <polygon points="48,112 192,46 218,86 74,152" fill="#9ea6ad" opacity="0.82"/>
  <polygon points="752,52 912,118 890,158 730,92" fill="#9ea6ad" opacity="0.82"/>
  <!-- Hand-lettered marker box -->
  <rect x="104" y="132" width="752" height="926" rx="12" fill="#cfa678" fill-opacity="0.45" stroke="#2c1d10" stroke-width="4"/>
  <!-- Line 1 -->
  <text x="480" y="232" text-anchor="middle" font-family="Impact, 'Arial Black', sans-serif" font-size="48" fill="#1a120b" letter-spacing="1.2">WILL TRADE GENUINE</text>
  <text x="480" y="294" text-anchor="middle" font-family="Impact, 'Arial Black', sans-serif" font-size="52" fill="#8b1e16" letter-spacing="1">SYBASE POWERBUILDER 6.5</text>
  <text x="480" y="356" text-anchor="middle" font-family="Impact, 'Arial Black', sans-serif" font-size="48" fill="#1a120b" letter-spacing="1.2">LICENSES FOR A WARM MEAL</text>
  <line x1="150" y1="396" x2="810" y2="396" stroke="#2c1d10" stroke-width="5" stroke-linecap="round"/>
  <!-- Line 2 -->
  <text x="480" y="472" text-anchor="middle" font-family="'Courier New', monospace" font-weight="bold" font-size="27" fill="#1b140d">(No DataWindows were harmed</text>
  <text x="480" y="512" text-anchor="middle" font-family="'Courier New', monospace" font-weight="bold" font-size="27" fill="#1b140d">in the making of this sign)</text>
  <!-- Line 3 -->
  <rect x="132" y="628" width="696" height="196" rx="10" fill="#dfc098" fill-opacity="0.72" stroke="#3a2818" stroke-width="3"/>
  <text x="480" y="688" text-anchor="middle" font-family="Georgia, serif" font-weight="bold" font-size="31" fill="#18120c">Please help: My legacy client-server</text>
  <text x="480" y="732" text-anchor="middle" font-family="Georgia, serif" font-weight="bold" font-size="31" fill="#18120c">app didn't survive Y2K, and SAP</text>
  <text x="480" y="776" text-anchor="middle" font-family="Georgia, serif" font-weight="bold" font-size="31" fill="#18120c">won't return my calls.</text>
  <!-- Bottom detail stamp & trade hint -->
  <rect x="164" y="864" width="632" height="118" rx="8" fill="#1b1714" stroke="#d97706" stroke-width="3"/>
  <text x="480" y="906" text-anchor="middle" font-family="'Courier New', monospace" font-weight="bold" font-size="23" fill="#fbbf24">INCLUDES 3.5" INSTALL FLOPPIES</text>
  <text x="480" y="940" text-anchor="middle" font-family="'Courier New', monospace" font-size="21" fill="#f3efe6">OS/2 Warp + Windows for Workgroups 3.11</text>
  <text x="480" y="970" text-anchor="middle" font-family="'Courier New', monospace" font-size="19" fill="#93c5fd">Ask Lefty inside for Hot Soup ($5) to trade</text>
  <text x="480" y="1098" text-anchor="middle" font-family="monospace" font-size="20" fill="#1f160d">SERIAL POOL: PB65-DW95-1995-Y2K</text>
</svg>
"""

POWERBUILDER_BACK_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 1200" width="960" height="1200">
  <defs>
    <linearGradient id="cbb-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#bf9465"/>
      <stop offset="50%" stop-color="#ad8050"/>
      <stop offset="100%" stop-color="#966a3d"/>
    </linearGradient>
    <pattern id="cbb-flute" width="16" height="16" patternUnits="userSpaceOnUse">
      <rect width="16" height="16" fill="none"/>
      <line x1="0" y1="0" x2="16" y2="0" stroke="#7d5228" stroke-opacity="0.24" stroke-width="2"/>
      <line x1="0" y1="8" x2="16" y2="8" stroke="#dfb98d" stroke-opacity="0.14" stroke-width="1"/>
    </pattern>
  </defs>
  <rect width="960" height="1200" fill="#18120c"/>
  <!-- Outer wooden crate & brick shadow frame -->
  <rect x="34" y="42" width="892" height="1116" rx="18" fill="#6f4c28" stroke="#422a12" stroke-width="6"/>
  <!-- Flipped corrugated cardboard sheet -->
  <polygon points="58,68 904,74 892,592 906,616 894,1128 68,1134 54,606 70,584" fill="url(#cbb-bg)" stroke="#5c3d1e" stroke-width="5"/>
  <polygon points="58,68 904,74 892,592 906,616 894,1128 68,1134 54,606 70,584" fill="url(#cbb-flute)"/>
  <!-- Folding crease -->
  <line x1="62" y1="596" x2="900" y2="596" stroke="#5b3b1c" stroke-width="4" stroke-dasharray="14 8" opacity="0.65"/>
  <!-- Duct tape corners on back -->
  <polygon points="52,118 188,52 212,90 78,156" fill="#9ea6ad" opacity="0.80"/>
  <polygon points="756,56 908,120 886,158 734,94" fill="#9ea6ad" opacity="0.80"/>
  <!-- Reverse side marker box -->
  <rect x="104" y="136" width="752" height="920" rx="12" fill="#cfa678" fill-opacity="0.48" stroke="#2c1d10" stroke-width="4"/>
  <text x="480" y="218" text-anchor="middle" font-family="'Courier New', monospace" font-weight="bold" font-size="26" fill="#3a2514" letter-spacing="2">FLIP SIDE — BACKUP PLAN</text>
  <line x1="180" y1="244" x2="780" y2="244" stroke="#2c1d10" stroke-width="3" stroke-linecap="round"/>
  <!-- Main Sharpie headline -->
  <text x="480" y="370" text-anchor="middle" font-family="Impact, 'Arial Black', sans-serif" font-size="68" fill="#1a120b" letter-spacing="1.5">WILL DEBUG YOUR</text>
  <text x="480" y="458" text-anchor="middle" font-family="Impact, 'Arial Black', sans-serif" font-size="62" fill="#8b1e16" letter-spacing="1.2">UNDOCUMENTED PBL FILES</text>
  <text x="480" y="546" text-anchor="middle" font-family="Impact, 'Arial Black', sans-serif" font-size="72" fill="#1a120b" letter-spacing="2">FOR SOUP.</text>
  <!-- Punchline -->
  <rect x="148" y="652" width="664" height="132" rx="10" fill="#dfc098" fill-opacity="0.76" stroke="#3a2818" stroke-width="3"/>
  <text x="480" y="728" text-anchor="middle" font-family="Georgia, serif" font-weight="bold" font-size="31" fill="#18120c">(That's where the real ransom money is.)</text>
  <!-- Bottom stamp & trade hint -->
  <rect x="148" y="844" width="664" height="126" rx="8" fill="#1b1714" stroke="#d97706" stroke-width="3"/>
  <text x="480" y="896" text-anchor="middle" font-family="'Courier New', monospace" font-weight="bold" font-size="21" fill="#fbbf24">PB 6.5 • PBL / PBD LIBRARIES • DATAWINDOW RESCUE</text>
  <text x="480" y="938" text-anchor="middle" font-family="'Courier New', monospace" font-size="20" fill="#93c5fd">Ask Lefty inside for Hot Soup ($5) to trade</text>
  <text x="480" y="1098" text-anchor="middle" font-family="monospace" font-size="20" fill="#1f160d">RANSOM RATE: ONE STEAMING BOWL</text>
</svg>
"""

OS2_WARP_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 1280" width="960" height="1280">
  <defs>
    <linearGradient id="os2-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0b2447"/>
      <stop offset="55%" stop-color="#19376d"/>
      <stop offset="100%" stop-color="#091529"/>
    </linearGradient>
    <linearGradient id="os2-ring" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ef4444"/>
      <stop offset="55%" stop-color="#f59e0b"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>
  </defs>
  <rect width="960" height="1280" fill="url(#os2-bg)"/>
  <!-- Border -->
  <rect x="28" y="28" width="904" height="1224" fill="none" stroke="#60a5fa" stroke-width="6"/>
  <!-- Top burned-in disclaimer banner -->
  <rect x="0" y="0" width="960" height="62" fill="#111827"/>
  <text x="480" y="40" text-anchor="middle" font-family="monospace" font-weight="bold" font-size="22" fill="#fde047">AI-GENERATED TRIBUTE POSTER — NOT AN ORIGINAL IBM PRINT</text>
  <!-- Big header -->
  <text x="480" y="176" text-anchor="middle" font-family="Georgia, serif" font-weight="bold" font-size="68" fill="#e2e8f0" letter-spacing="4">OS/2 WARP 3</text>
  <text x="480" y="230" text-anchor="middle" font-family="monospace" font-size="28" fill="#93c5fd">THE 32-BIT PREEMPTIVE MULTITASKING POWERHOUSE</text>
  <!-- Planet Warp Rings emblem -->
  <g transform="translate(480, 520)">
    <circle cx="0" cy="0" r="145" fill="#1e293b" stroke="#cbd5e1" stroke-width="5"/>
    <ellipse cx="0" cy="0" rx="285" ry="74" transform="rotate(-18)" fill="none" stroke="url(#os2-ring)" stroke-width="26"/>
    <ellipse cx="0" cy="0" rx="240" ry="58" transform="rotate(14)" fill="none" stroke="#38bdf8" stroke-width="14" stroke-dasharray="28 12"/>
    <text x="0" y="20" text-anchor="middle" font-family="Impact, sans-serif" font-size="84" fill="#ffffff">OS/2</text>
  </g>
  <!-- Callout card -->
  <rect x="92" y="758" width="776" height="296" rx="14" fill="#0f172a" fill-opacity="0.88" stroke="#f59e0b" stroke-width="4"/>
  <text x="480" y="822" text-anchor="middle" font-family="sans-serif" font-weight="bold" font-size="34" fill="#fbbf24">Crash-Proof BonusPak Included!</text>
  <text x="480" y="876" text-anchor="middle" font-family="sans-serif" font-size="28" fill="#f8fafc">• Run DOS, Windows 3.1 &amp; 32-bit OS/2 Side-by-Side</text>
  <text x="480" y="924" text-anchor="middle" font-family="sans-serif" font-size="28" fill="#f8fafc">• Includes IBM WebExplorer &amp; Internet Access Kit</text>
  <text x="480" y="972" text-anchor="middle" font-family="sans-serif" font-size="28" fill="#93c5fd">• Just 4 MB RAM Recommended (High Performance FS)</text>
  <text x="480" y="1024" text-anchor="middle" font-family="monospace" font-size="22" fill="#34d399">INFORMATION SUPERHIGHWAY READY — 1994 EDITION</text>
  <text x="480" y="1178" text-anchor="middle" font-family="monospace" font-size="20" fill="#94a3b8">Fictionalized vintage tribute displayed in Lefty's Back Alley</text>
</svg>
"""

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
  <text x="480" y="274" text-anchor="middle" font-family="Impact, 'Arial Black', sans-serif" font-size="136" fill="#fbbf24" letter-spacing="6">FLOPPERUS</text>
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
    <text x="150" y="250" text-anchor="middle" font-family="monospace" font-size="17" fill="#334155">FLOPPERUS DIST. CO.</text>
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
    ("powerbuilder-sign.webp", POWERBUILDER_SVG),
    ("powerbuilder-sign-back.webp", POWERBUILDER_BACK_SVG),
    ("os2-warp-ad.webp", OS2_WARP_SVG),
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
