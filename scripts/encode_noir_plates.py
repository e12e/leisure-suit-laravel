#!/usr/bin/env python3
"""Center-crop and encode photorealistic 1280x720 film-noir WebP room plates.

Reads generated master plates for each room stem from --input-dir and writes
`<stem>-noir-plate.webp` into --output-dir within a strict byte budget.
"""

from __future__ import annotations

import argparse
import io
import sys
from pathlib import Path

from PIL import Image, ImageOps

REQUIRED_STEMS = ("alley", "bar", "vip", "blog", "linkedin")
SUPPORTED_EXTS = (".png", ".webp", ".jpg", ".jpeg")


def find_source_image(input_dir: Path, stem: str) -> Path:
    """Locate the raw master image for a room stem."""
    for ext in SUPPORTED_EXTS:
        candidate = input_dir / f"{stem}{ext}"
        if candidate.is_file():
            return candidate
    matches = sorted(
        p
        for p in input_dir.iterdir()
        if p.is_file() and p.stem.startswith(stem) and p.suffix.lower() in SUPPORTED_EXTS
    )
    if matches:
        return matches[0]
    raise FileNotFoundError(f"No source image found for stem {stem!r} in {input_dir}")


def crop_to_aspect(img: Image.Image, target_w: int, target_h: int) -> Image.Image:
    """Center-crop an RGB image cleanly to target_w:target_h aspect ratio."""
    w, h = img.size
    target_ratio = target_w / target_h
    src_ratio = w / h
    if abs(src_ratio - target_ratio) < 1e-4:
        return img
    if src_ratio > target_ratio:
        new_w = int(round(h * target_ratio))
        left = max(0, (w - new_w) // 2)
        return img.crop((left, 0, left + new_w, h))
    new_h = int(round(w / target_ratio))
    top = max(0, (h - new_h) // 2)
    return img.crop((0, top, w, top + new_h))


def encode_webp_within_budget(
    src_path: Path,
    out_path: Path,
    width: int,
    height: int,
    max_bytes: int,
) -> tuple[int, int]:
    """Resize with LANCZOS and step WebP quality down (82 -> 50) to fit max_bytes."""
    with Image.open(src_path) as raw:
        rgb = ImageOps.exif_transpose(raw).convert("RGB")
    cropped = crop_to_aspect(rgb, width, height)
    resized = cropped.resize((width, height), Image.Resampling.LANCZOS)

    for quality in range(82, 46, -4):
        buf = io.BytesIO()
        resized.save(buf, format="WEBP", quality=quality, method=6)
        payload = buf.getvalue()
        if len(payload) <= max_bytes:
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_bytes(payload)
            return len(payload), quality

    raise ValueError(
        f"{out_path.name}: could not fit within {max_bytes} bytes even at quality=50"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", type=Path, required=True, help="Directory with raw master plates")
    parser.add_argument("--output-dir", type=Path, required=True, help="Destination asset directory")
    parser.add_argument("--width", type=int, default=1280, help="Target plate width")
    parser.add_argument("--height", type=int, default=720, help="Target plate height")
    parser.add_argument("--max-bytes", type=int, default=280_000, help="Maximum WebP file size in bytes")
    args = parser.parse_args()

    if not args.input_dir.is_dir():
        print(f"[fail] missing input directory: {args.input_dir}", file=sys.stderr)
        return 2

    for stem in REQUIRED_STEMS:
        src = find_source_image(args.input_dir, stem)
        dst = args.output_dir / f"{stem}-noir-plate.webp"
        size_bytes, quality = encode_webp_within_budget(
            src, dst, args.width, args.height, args.max_bytes
        )
        print(f"[ok] {dst.name}: {size_bytes} bytes ({args.width}x{args.height}, q={quality}) <- {src.name}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
