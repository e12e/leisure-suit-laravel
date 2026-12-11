# Leisure Suit Laravel (LSL) — Brand Identity Exploration (Reference)

> **Status: Reference Only — Future Investigation, Planning, and Execution**
>
> This document and the accompanying mockups archive an initial visual identity exploration for Leisure Suit Laravel (LSL). Nothing here is wired into the application or `README.md` yet. Better branding should be investigated further, planned in detail, and eventually executed as a full integration (clean pixel-grid SVG marks, favicon set, print-ready letterhead and telefax templates, and UI/README adoption).

## Reference Mockups

- Expanded alternatives, slogans, and visual boards (Directions A–D): [`docs/brand/BRAND-ALTERNATIVES.md`](BRAND-ALTERNATIVES.md)
- Brand identity exploration sheet: [`docs/assets/brand/lsl-brand-identity-exploration-mockups.jpg`](../assets/brand/lsl-brand-identity-exploration-mockups.jpg)
- Telefax cover sheet (`FORM LSL-FAX-01`): [`docs/assets/brand/lsl-telefax-cover-sheet-mockup.jpg`](../assets/brand/lsl-telefax-cover-sheet-mockup.jpg)

![LSL Brand Identity Exploration Mockups](../assets/brand/lsl-brand-identity-exploration-mockups.jpg)

![LSL Telefax Cover Sheet Mockup](../assets/brand/lsl-telefax-cover-sheet-mockup.jpg)

---

## 1. Critique of the Temporary Logo

- **What works:** The 3.5-inch floppy disk silhouette (bottom shutter, rounded housing) and warm amber/gold, sky-blue, and deep-navy palette communicate retro-computing context without visual clutter.
- **What needs fixing:** Because the letters sit flush against the floppy inner bezel, `LSL` can read as `CSL` or `151` at a glance (the first `L` curves inward at the top and the `S` resembles a `5`).

---

## 2. Logo Concepts (Sans-Serif Bitmap Direction)

Target aesthetic: crisp, modular **sans-serif bitmap** geometry that remains legible at favicon size (`16x16` / `32x32`) and on 1-bit monochrome print/fax output.

1. **01 — The Refined Floppy Badge (Iconic Badge / Favicon Lockup)**
   - Keep the rounded floppy-disk badge, amber housing, and dark navy shell, while opening breathing room around the letters so the frame never merges with the strokes.
   - Use an `8x8` or `10x12` pixel-grid geometric sans-serif: clean right-angled `L`s without top hooks and a stepped-corner `S` distinct from a flat-topped `5`.
   - Include a pure 1-bit monochrome variant (`#000000` / `#FFFFFF`) with a 1px dithered border for thermal fax and monochrome print.
2. **02 — The Horizontal System Lockup (Desktop / Header Lockup)**
   - Pair a compact `16x16` pixel floppy mark on the left with bold bitmap `LSL` (DOS/Amiga Topaz or VGA `8x16` proportions) and `LEISURE SUIT LARAVEL` in wide-tracked pixel sans.
   - Intended for letterhead headers, documentation headers, and site navigation bars.
3. **03 — 1-Bit Monochrome / Fax Stamp**
   - Rectangular retro-software stamp styled after late-1980s/early-1990s diskette labels and BBS stamps: scalloped/pixel border, bold bitmap `LSL` monogram, compact floppy icon, and `1.44MB // VER 1.0` technical tag.
4. **04 — Modular Web & CRT Terminal Mark**
   - Enclosed 1980s software-house emblem with stepped pixel corners and cross-hair pixel accents framing `LSL` and `LEISURE SUIT LARAVEL`.

---

## 3. Color & Typography Direction

### Core Palette

| Role | Name | Hex | Notes |
| --- | --- | --- | --- |
| Primary background / ink | Midnight CRT Navy | `#0D121F` / `#0E111A` | Deep CRT background and dark ink |
| Housing / rules / accents | Diskette / Floppy Amber | `#F5B041` | Floppy shell, borders, highlight rules |
| Primary wordmark / active | VGA Sky Cyan | `#7CD4FD` | Primary `LSL` glyph fill and active state |
| 1-bit print / fax | Fax Black & Paper White | `#000000` / `#FFFFFF` | High-contrast monochrome mode with zero greyscale gradients |

### Typography

- **Display / Logo & Headers:** Crisp pixel/bitmap sans-serif (e.g., *Silkscreen*, *Pixelify Sans*, or a custom grid-snapped SVG/bitmap alphabet).
- **Body / Correspondence:** Clean geometric sans-serif or technical monospace (e.g., *IBM Plex Mono* or *Space Grotesk*).

---

## 4. Letterhead & Telefax Stationery System

- **Corporate Letterhead (A4 / Letter):**
  - **Top header:** Left-aligned bitmap `LSL` emblem + `LEISURE SUIT LARAVEL` wordmark; right-aligned metadata block (`INTERACTIVE WEB WORLDS & SITES`, canonical project URL, and `DISK / DOC REF` line) separated by a 2px amber/navy rule.
  - **Footer:** Thin pixel-dashed rule with a subtle floppy-notch motif and contact/project details.
- **Telefax Cover Sheet (`FORM LSL-FAX-01` — 1-Bit High-Contrast):**
  - Pure black-and-white (`#000000` / `#FFFFFF`) layout with dithered borders and no heavy solid fills that streak on thermal paper or waste toner.
  - **Header:** Bitmap `TELEFAX // TRANSMISSION` banner paired with the 1-bit dithered floppy mark and `LEISURE SUIT LARAVEL` lockup.
  - **Routing grid:** Boxed pixel-bordered table (`TO`, `ATTN`, `FAX NO`, `FROM`, `SENDER`, `DATE`, `TIME`, `TOTAL PAGES (INCLUDING COVER)`, `SUBJECT / WORLD REF`) and status checkboxes (`URGENT`, `FOR REVIEW`, `PLEASE REPLY`, `AS REQUESTED`, `DISK / ATTACHMENT ENCLOSED`).
  - **Body & footer:** Dotted-rule `MESSAGE // TRANSMITTED DATA` area and operator notice.

---

## 5. Known Mockup Placeholders to Fix Before Execution

The archived JPEG mockups are AI-generated visual explorations and contain placeholder copy/artifacts that must be replaced when producing real vector and HTML/print assets:

- Concept `02`: replace `EST. 2024` with the accurate project year or omit the date line.
- Concept `04`: fix caption typo (`Enclosed Bor 1980s`).
- `FORM LSL-FAX-01`: replace placeholder phone/domain/tagline copy (`+1 (555) 8-BIT-LSL`, `WWW.LEISURESUITLARAVEL.COM`, `SCUMM & MOD COMPATIBLE`) with real or configurable template fields.

---

## 6. Next Steps (Planned Future Work)

When branding moves from reference to active execution:

1. **Investigate & finalize direction:** Pick the primary favicon/badge, header lockup, and monochrome stamp; verify legibility at `16x16`, `32x32`, dark/light surfaces, and 1-bit print.
2. **Plan deliverables & licensing:** Confirm font licensing (Apache-2.0 / OFL compatible) or author an original grid-snapped pixel SVG glyph set; document any structural UI/asset changes.
3. **Execute full integration:**
   - Author clean, hand-tuned pixel-grid SVGs (`badge`, `lockup`, `mono-stamp`, `crt-mark`) and favicon/app-icon assets.
   - Build printable, zero-dependency HTML/CSS templates for the A4/Letter letterhead and `FORM LSL-FAX-01` telefax cover sheet.
   - Wire the finalized logo, favicon, and color tokens consistently into the browser app, edge site defaults, and `README.md`.
