# Leisure Suit Laravel (`#lang lsl`) — Brand Guide

> **Status:** Active Specification (`FORM LSL-79`)
>
> Canonical visual identity for Leisure Suit Laravel: **1979 IBM Pitch Fax Waterline**.

---

## 1. Canonical Mark: `lsl` Waterline-79

The primary mark is a lowercase `lsl` monogram (two raised ascender arms flanking a submerged `s`) bisected by a parallel waterline wave with horizontal 1979 scanline bars below the waterline.

- **Two-tone screen mark:** [`docs/brand/assets/lsl-mark-waterline-79.svg`](assets/lsl-mark-waterline-79.svg)
- **1-bit monochrome / thermal fax mark:** [`docs/brand/assets/lsl-mark-waterline-79-mono.svg`](assets/lsl-mark-waterline-79-mono.svg)
- **Horizontal repository / header lockup:** [`docs/brand/assets/lsl-lockup-79.svg`](assets/lsl-lockup-79.svg)

### Geometry Rules

1. Use lowercase `lsl` with parallel wave clipping above (`y = 296` baseline) and below (`y = 312` baseline) so the waterline gap stays uniform across all three glyphs.
2. Below the waterline, clip the glyphs to three bold horizontal scanline bars (`300..336`, `352..376`, `392..420` in the `512x512` coordinate space) with transparent gaps so the mark stays legible down to `16x16` and at `200x100 dpi` thermal fax resolution.
3. Keep `lsl-mark-waterline-79-mono.svg` strictly 1-bit `#000000` on transparent background with zero background `<rect>`.

---

## 2. Color Palette

| Role | Name | Light / Print | Dark Mode | Notes |
| --- | --- | --- | --- | --- |
| Above waterline | Midnight Ink | `#0F172A` | `#F8FAFC` | Primary `lsl` upper glyph fill and lockup title |
| Below waterline | Workgroups Teal | `#006B76` | `#2DD4BF` | Submerged scanline bars and hairline rules |
| Badge / paper surface | Paper White | `#F8FAFC` | `#0F172A` | Rounded badge fill and lockup tile |
| Print / thermal fax | Fax Black & Paper White | `#000000` / `#FFFFFF` | — | Pure 1-bit contrast, zero greyscale gradients |

---

## 3. Typography

- **Display / Lockup:** `Helvetica Neue`, `Helvetica`, `Arial`, bold uppercase with tight tracking (`LEISURE SUIT LARAVEL`).
- **Technical / Facsimile:** `Courier New`, `Courier`, monospace (`LITERAL-FICTION SYSTEMS DIVISION · FORM LSL-79`).

---

## 4. Browser Icons & App Integration

| Asset | Purpose | Format / Constraints |
| --- | --- | --- |
| `adapters/browser/web/assets/favicon.svg` | Browser tab icon | Transparent `<mask>` cutout (`#006B76` light / `#2DD4BF` dark), zero background `<rect>`, legible at `16x16` and `32x32` |
| `adapters/browser/web/assets/pwa-icon.svg` | App header badge (`.brand-badge`) & manifest SVG | `512x512` two-tone `lsl` waterline-79 badge (`#F8FAFC` rounded tile, `#0F172A` / `#006B76`) |
| `adapters/browser/web/assets/pwa-icon-192.png` | PWA manifest bitmap | `192x192` PNG rasterized from `lsl-mark-waterline-79.svg` on `#F8FAFC` |
| `adapters/browser/web/assets/pwa-icon-512.png` | PWA manifest bitmap | `512x512` PNG rasterized from `lsl-mark-waterline-79.svg` on `#F8FAFC` |

In `adapters/browser/web/index.html`, `<link rel="icon" href="./assets/favicon.svg" type="image/svg+xml">` is wired in `<head>`, and `<img src="./assets/pwa-icon.svg" alt="" class="brand-badge" width="28" height="28">` sits inside `.title-row` beside `<h1 id="app-title">` (styled by `.brand-badge` in `adapters/browser/web/styles/tokens.css`).

---

## 5. Printable Telefax Cover Sheet (`FORM LSL-FAX-79`)

- **Template:** [`docs/brand/telefax-1979.html`](telefax-1979.html)
- Self-contained, zero-dependency HTML/CSS cover sheet sized for A4 and US Letter (`@page { size: auto; margin: 12mm; }`).
- Uses inline 1-bit `lsl-mark-waterline-79-mono` geometry, Selectric Courier + Helvetica Bold typography, Armonk November 1979 pitch specimen copy, and a `@media print` 1-bit `#000000` on `#FFFFFF` stylesheet.

---

## 6. Validation

Run `racket scripts/check-assets.rkt` to verify all canonical SVG/PNG brand assets, `<mask>` and zero-background-`<rect>` constraints, PNG dimensions, and absence of retired scratch branding files.
