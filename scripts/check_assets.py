#!/usr/bin/env python3
"""Pure Python 3 stdlib asset validator for Leisure Suit Laravel v2.

Validates adapters/browser/web/assets/manifest.json, 1280x720 WebP/PNG room
plates, RGBA foreground occlusion masks (bar-fg.png, vip-fg.png), and the
larry-sheet.png sprite grid without third-party dependencies.
"""

from __future__ import annotations

import argparse
import json
import re
import struct
import sys
import zlib
from pathlib import Path

MAX_PLATE_BYTES = 307_200  # 300 KB
STAGE_WIDTH = 1280
STAGE_HEIGHT = 720

REQUIRED_STEMS = ("alley", "bar", "vip", "flopperus", "blog", "linkedin")
REQUIRED_FG = ("bar-fg.png", "vip-fg.png")
REQUIRED_SVGS = ("alley.svg", "bar.svg", "vip.svg", "flopperus.svg")
REQUIRED_EFFECTS = ("rain", "neon-bar", "vip-shimmer", "paper-motes", "network-pulse")
REQUIRED_NOIR_EFFECTS = (
    "noir-rain",
    "noir-lounge",
    "noir-penthouse",
    "noir-editorial",
    "noir-atrium",
)
REQUIRED_GRAPHICS_STYLES = ("sci", "noir")
REQUIRED_ROOMS = (
    "alley",
    "back-alley",
    "bar",
    "leftys-bar",
    "vip",
    "vip-lounge",
    "flopperus-loft",
    "blog",
    "site",
    "wiki",
    "drafts",
    "linkedin",
    "lobby",
    "rolodex",
    "cv",
)
REQUIRED_BACKDROP_ALIASES = (
    "alley.svg",
    "bar.svg",
    "vip.svg",
    "flopperus.svg",
    "blog.svg",
    "site.svg",
    "wiki.svg",
    "drafts.svg",
    "linkedin.svg",
    "lobby.svg",
    "rolodex.svg",
    "cv.svg",
)

HOST_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_])/(?:" + "Users" + "|" + "home" + r")/[A-Za-z0-9._-]*"
)


class AssetError(Exception):
    """Raised when an asset or manifest invariant fails."""


def paeth_predictor(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def parse_png(path: Path, decode_rgba: bool = False) -> dict[str, object]:
    """Parse PNG IHDR and optionally reconstruct RGBA scanlines (filters 0..4)."""
    data = path.read_bytes()
    if len(data) < 33 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise AssetError(f"{path}: invalid PNG signature")

    pos = 8
    ihdr: tuple[int, int, int, int, int, int, int] | None = None
    idat_parts: list[bytes] = []
    saw_iend = False

    while pos + 8 <= len(data):
        length, chunk_type = struct.unpack(">I4s", data[pos : pos + 8])
        payload_start = pos + 8
        payload_end = payload_start + length
        crc_end = payload_end + 4
        if crc_end > len(data):
            raise AssetError(f"{path}: truncated PNG chunk {chunk_type!r}")
        payload = data[payload_start:payload_end]

        if chunk_type == b"IHDR":
            if ihdr is not None or length != 13:
                raise AssetError(f"{path}: malformed IHDR chunk")
            ihdr = struct.unpack(">IIBBBBB", payload)
        elif chunk_type == b"IDAT":
            if ihdr is None:
                raise AssetError(f"{path}: IDAT before IHDR")
            idat_parts.append(payload)
        elif chunk_type == b"IEND":
            saw_iend = True
            break

        pos = crc_end

    if ihdr is None or not saw_iend:
        raise AssetError(f"{path}: missing IHDR or IEND chunk")

    width, height, bit_depth, color_type, compression, filter_method, interlace = ihdr
    if width <= 0 or height <= 0:
        raise AssetError(f"{path}: non-positive PNG dimensions {width}x{height}")
    if compression != 0 or filter_method != 0 or interlace not in (0, 1):
        raise AssetError(f"{path}: unsupported PNG compression/filter/interlace")

    info: dict[str, object] = {
        "width": width,
        "height": height,
        "bit_depth": bit_depth,
        "color_type": color_type,
        "interlace": interlace,
    }

    if not decode_rgba:
        return info

    if color_type != 6 or bit_depth != 8 or interlace != 0:
        raise AssetError(
            f"{path}: expected non-interlaced 8-bit RGBA (color_type=6), "
            f"got color_type={color_type}, bit_depth={bit_depth}, interlace={interlace}"
        )
    if not idat_parts:
        raise AssetError(f"{path}: missing IDAT data")

    try:
        raw = zlib.decompress(b"".join(idat_parts))
    except zlib.error as exc:
        raise AssetError(f"{path}: zlib decompression failed ({exc})") from exc

    bpp = 4
    stride = width * bpp
    expected_len = height * (1 + stride)
    if len(raw) != expected_len:
        raise AssetError(
            f"{path}: unexpected decompressed size {len(raw)} != {expected_len}"
        )

    alpha_rows: list[bytes] = []
    prev_row = bytearray(stride)

    for y in range(height):
        row_offset = y * (1 + stride)
        ftype = raw[row_offset]
        src = raw[row_offset + 1 : row_offset + 1 + stride]
        curr_row = bytearray(stride)

        if ftype == 0:
            curr_row[:] = src
        elif ftype == 1:
            for i in range(stride):
                a = curr_row[i - bpp] if i >= bpp else 0
                curr_row[i] = (src[i] + a) & 0xFF
        elif ftype == 2:
            for i in range(stride):
                b = prev_row[i]
                curr_row[i] = (src[i] + b) & 0xFF
        elif ftype == 3:
            for i in range(stride):
                a = curr_row[i - bpp] if i >= bpp else 0
                b = prev_row[i]
                curr_row[i] = (src[i] + ((a + b) >> 1)) & 0xFF
        elif ftype == 4:
            for i in range(stride):
                a = curr_row[i - bpp] if i >= bpp else 0
                b = prev_row[i]
                c = prev_row[i - bpp] if i >= bpp else 0
                curr_row[i] = (src[i] + paeth_predictor(a, b, c)) & 0xFF
        else:
            raise AssetError(f"{path}: invalid PNG scanline filter type {ftype}")

        alpha_rows.append(bytes(curr_row[3::4]))
        prev_row = curr_row

    info["alpha_rows"] = alpha_rows
    return info


def parse_webp(path: Path) -> tuple[int, int]:
    """Parse WebP RIFF container and extract (width, height) from VP8/VP8L/VP8X."""
    data = path.read_bytes()
    if len(data) < 20 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        raise AssetError(f"{path}: invalid RIFF/WEBP header")

    chunk_id = data[12:16]
    chunk_size = struct.unpack("<I", data[16:20])[0]
    payload = data[20 : 20 + chunk_size]

    if chunk_id == b"VP8 ":
        if len(payload) < 10:
            raise AssetError(f"{path}: truncated VP8 chunk")
        if (payload[0] & 0x01) != 0:
            raise AssetError(f"{path}: VP8 frame is not a keyframe")
        if payload[3:6] != b"\x9d\x01\x2a":
            raise AssetError(f"{path}: invalid VP8 start code")
        w_raw, h_raw = struct.unpack("<HH", payload[6:10])
        return (w_raw & 0x3FFF, h_raw & 0x3FFF)

    if chunk_id == b"VP8L":
        if len(payload) < 5 or payload[0] != 0x2F:
            raise AssetError(f"{path}: invalid VP8L lossless signature")
        bits = struct.unpack("<I", payload[1:5])[0]
        width = (bits & 0x3FFF) + 1
        height = ((bits >> 14) & 0x3FFF) + 1
        return (width, height)

    if chunk_id == b"VP8X":
        if len(payload) < 10:
            raise AssetError(f"{path}: truncated VP8X chunk")
        width = 1 + (payload[4] | (payload[5] << 8) | (payload[6] << 16))
        height = 1 + (payload[7] | (payload[8] << 8) | (payload[9] << 16))
        return (width, height)

    raise AssetError(f"{path}: unsupported WebP chunk {chunk_id!r}")


def check_size_budget(path: Path, max_bytes: int = MAX_PLATE_BYTES) -> int:
    if not path.is_file():
        raise AssetError(f"missing asset file: {path}")
    size = path.stat().st_size
    if size <= 0:
        raise AssetError(f"empty asset file: {path}")
    if size > max_bytes:
        raise AssetError(
            f"{path}: size {size} bytes exceeds budget of {max_bytes} bytes"
        )
    return size


def check_alpha_presence(
    alpha_rows: list[bytes],
    x0: int,
    y0: int,
    w: int,
    h: int,
) -> tuple[int, int]:
    transparent = 0
    opaque = 0
    for y in range(y0, y0 + h):
        slice_bytes = alpha_rows[y][x0 : x0 + w]
        transparent += slice_bytes.count(0)
        opaque += slice_bytes.count(255)
    return transparent, opaque


def iter_manifest_strings(value: object, trail: str = "$") -> list[tuple[str, str]]:
    found: list[tuple[str, str]] = []
    if isinstance(value, str):
        found.append((trail, value))
    elif isinstance(value, list):
        for idx, item in enumerate(value):
            found.extend(iter_manifest_strings(item, f"{trail}[{idx}]"))
    elif isinstance(value, dict):
        for k, v in value.items():
            found.extend(iter_manifest_strings(v, f"{trail}.{k}"))
    return found


def validate_manifest(web_dir: Path, assets_dir: Path) -> dict[str, object]:
    manifest_path = assets_dir / "manifest.json"
    if not manifest_path.is_file():
        raise AssetError(f"missing manifest: {manifest_path}")

    raw_text = manifest_path.read_text(encoding="utf-8")
    if HOST_PATH_RE.search(raw_text):
        raise AssetError(f"{manifest_path}: contains forbidden host-specific path")

    try:
        manifest = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        raise AssetError(f"{manifest_path}: invalid JSON ({exc})") from exc

    if not isinstance(manifest, dict):
        raise AssetError(f"{manifest_path}: top-level value must be an object")

    if manifest.get("stageWidth") != STAGE_WIDTH or manifest.get("stageHeight") != STAGE_HEIGHT:
        raise AssetError(
            f"{manifest_path}: stageWidth/stageHeight must be {STAGE_WIDTH}x{STAGE_HEIGHT}"
        )
    if manifest.get("aspectRatio") != "16:9":
        raise AssetError(f"{manifest_path}: aspectRatio must be '16:9'")

    # Relative path hygiene across every string value
    for trail, sval in iter_manifest_strings(manifest):
        if "\\" in sval or ".." in sval:
            raise AssetError(f"{manifest_path} ({trail}): forbidden path traversal/backslash in {sval!r}")
        if HOST_PATH_RE.search(sval):
            raise AssetError(f"{manifest_path} ({trail}): forbidden host path in {sval!r}")
        is_asset_ref = (
            "/" in sval
            or sval.endswith((".png", ".webp", ".svg"))
        )
        if is_asset_ref and trail != "$.aspectRatio" and not trail.endswith(".label"):
            if sval.startswith(("/", "http://", "https://", "file://", "data:")):
                raise AssetError(f"{manifest_path} ({trail}): non-relative asset URL {sval!r}")
            if not sval.startswith("./assets/"):
                raise AssetError(f"{manifest_path} ({trail}): asset path must start with './assets/': {sval!r}")
            resolved = (web_dir / sval[2:]).resolve()
            if not resolved.is_file():
                raise AssetError(f"{manifest_path} ({trail}): referenced asset does not exist: {sval}")

    # Effects coverage
    effects = manifest.get("effects")
    if not isinstance(effects, dict):
        raise AssetError(f"{manifest_path}: missing 'effects' object")
    for eff in (*REQUIRED_EFFECTS, *REQUIRED_NOIR_EFFECTS):
        if eff not in effects or not isinstance(effects[eff], dict):
            raise AssetError(f"{manifest_path}: missing required effect preset {eff!r}")

    # Graphics styles coverage
    sprites = manifest.get("sprites")
    if not isinstance(sprites, dict):
        raise AssetError(f"{manifest_path}: missing 'sprites' object")
    graphics_styles = manifest.get("graphicsStyles")
    if not isinstance(graphics_styles, dict):
        raise AssetError(f"{manifest_path}: missing 'graphicsStyles' object")
    for style_key in REQUIRED_GRAPHICS_STYLES:
        style_cfg = graphics_styles.get(style_key)
        if not isinstance(style_cfg, dict) or style_cfg.get("id") != style_key:
            raise AssetError(f"{manifest_path}: invalid graphicsStyles.{style_key}")
        sprite_key = style_cfg.get("sprite")
        if not isinstance(sprite_key, str) or sprite_key not in sprites:
            raise AssetError(
                f"{manifest_path}: graphicsStyles.{style_key}.sprite {sprite_key!r} missing from sprites"
            )

    # Backdrop aliases coverage
    aliases = manifest.get("backdropAliases")
    if not isinstance(aliases, dict):
        raise AssetError(f"{manifest_path}: missing 'backdropAliases' object")
    rooms = manifest.get("rooms")
    if not isinstance(rooms, dict):
        raise AssetError(f"{manifest_path}: missing 'rooms' object")

    default_room = manifest.get("defaultRoom")
    if not isinstance(default_room, str) or default_room not in rooms:
        raise AssetError(f"{manifest_path}: defaultRoom {default_room!r} missing from rooms")

    for alias in REQUIRED_BACKDROP_ALIASES:
        target = aliases.get(alias)
        if not isinstance(target, str) or target not in rooms:
            raise AssetError(
                f"{manifest_path}: backdropAliases[{alias!r}] -> {target!r} not in rooms"
            )

    # Room entries validation
    for room_key in REQUIRED_ROOMS:
        room = rooms.get(room_key)
        if not isinstance(room, dict):
            raise AssetError(f"{manifest_path}: missing room entry {room_key!r}")
        plate = room.get("plate")
        if not isinstance(plate, dict):
            raise AssetError(f"{manifest_path}: rooms.{room_key} missing 'plate'")
        if plate.get("width") != STAGE_WIDTH or plate.get("height") != STAGE_HEIGHT:
            raise AssetError(f"{manifest_path}: rooms.{room_key}.plate dimensions must be 1280x720")
        for fmt in ("webp", "png"):
            if not isinstance(plate.get(fmt), str):
                raise AssetError(f"{manifest_path}: rooms.{room_key}.plate.{fmt} missing")

        eff_name = room.get("effect")
        if eff_name not in effects:
            raise AssetError(f"{manifest_path}: rooms.{room_key}.effect {eff_name!r} unknown")

        if room_key in ("bar", "leftys-bar") and room.get("foreground") != "./assets/bar-fg.png":
            raise AssetError(f"{manifest_path}: rooms.{room_key}.foreground must be ./assets/bar-fg.png")
        if room_key in ("vip", "vip-lounge") and room.get("foreground") != "./assets/vip-fg.png":
            raise AssetError(f"{manifest_path}: rooms.{room_key}.foreground must be ./assets/vip-fg.png")

        styles = room.get("styles")
        noir_style = styles.get("noir") if isinstance(styles, dict) else None
        if not isinstance(noir_style, dict):
            raise AssetError(f"{manifest_path}: rooms.{room_key}.styles.noir missing")
        noir_plate = noir_style.get("plate")
        if not isinstance(noir_plate, dict):
            raise AssetError(f"{manifest_path}: rooms.{room_key}.styles.noir.plate missing")
        if noir_plate.get("width") != STAGE_WIDTH or noir_plate.get("height") != STAGE_HEIGHT:
            raise AssetError(
                f"{manifest_path}: rooms.{room_key}.styles.noir.plate dimensions must be 1280x720"
            )
        for fmt in ("webp", "png"):
            if not isinstance(noir_plate.get(fmt), str):
                raise AssetError(f"{manifest_path}: rooms.{room_key}.styles.noir.plate.{fmt} missing")
        noir_eff = noir_style.get("effect")
        if noir_eff not in effects:
            raise AssetError(
                f"{manifest_path}: rooms.{room_key}.styles.noir.effect {noir_eff!r} unknown"
            )

        poly = room.get("walkPolygon")
        if not isinstance(poly, list) or len(poly) < 3:
            raise AssetError(f"{manifest_path}: rooms.{room_key}.walkPolygon must have >= 3 points")
        for pt in poly:
            if (
                not isinstance(pt, list)
                or len(pt) != 2
                or not all(isinstance(v, (int, float)) and 0 <= v <= 100 for v in pt)
            ):
                raise AssetError(f"{manifest_path}: rooms.{room_key}.walkPolygon invalid point {pt!r}")

        bounds = room.get("walkBounds")
        if not isinstance(bounds, dict):
            raise AssetError(f"{manifest_path}: rooms.{room_key} missing walkBounds")
        y_min = bounds.get("yMin")
        y_max = bounds.get("yMax")
        s_min = bounds.get("scaleMin")
        s_max = bounds.get("scaleMax")
        if not (
            isinstance(y_min, (int, float))
            and isinstance(y_max, (int, float))
            and 0 <= y_min < y_max <= 100
        ):
            raise AssetError(f"{manifest_path}: rooms.{room_key}.walkBounds invalid Y range")
        if not (
            isinstance(s_min, (int, float))
            and isinstance(s_max, (int, float))
            and 0 < s_min <= s_max
        ):
            raise AssetError(f"{manifest_path}: rooms.{room_key}.walkBounds invalid scale range")

    return manifest


def validate_sprite_entry(
    web_dir: Path,
    sprites: dict[str, object],
    sprite_key: str,
    expected_sheet_size: tuple[int, int] | None = None,
    expected_display_scale: float | None = None,
) -> str:
    """Validate one sprite sheet entry in manifest.json and its RGBA grid."""
    meta = sprites.get(sprite_key)
    if not isinstance(meta, dict):
        raise AssetError(f"manifest.json missing sprites.{sprite_key}")

    for field in ("frameWidth", "frameHeight", "columns", "rows", "frames", "fps"):
        val = meta.get(field)
        if not isinstance(val, int) or val <= 0:
            raise AssetError(f"manifest.json sprites.{sprite_key}.{field} must be positive int")

    if expected_display_scale is not None:
        ds = meta.get("displayScale")
        if not isinstance(ds, (int, float)) or abs(float(ds) - expected_display_scale) > 1e-6:
            raise AssetError(
                f"manifest.json sprites.{sprite_key}.displayScale must be {expected_display_scale}"
            )

    fw = int(meta["frameWidth"])
    fh = int(meta["frameHeight"])
    cols = int(meta["columns"])
    rows = int(meta["rows"])
    frames = int(meta["frames"])

    sheet_path = (web_dir / str(meta["src"])[2:]).resolve()
    sheet_bytes = check_size_budget(sheet_path)
    sheet_info = parse_png(sheet_path, decode_rgba=True)
    sw = int(sheet_info["width"])
    sh = int(sheet_info["height"])

    if expected_sheet_size is not None and (sw, sh) != expected_sheet_size:
        raise AssetError(
            f"{sheet_path}: expected {expected_sheet_size[0]}x{expected_sheet_size[1]}, got {sw}x{sh}"
        )
    if sw != cols * fw or sh != rows * fh:
        raise AssetError(
            f"{sheet_path}: dimensions {sw}x{sh} do not match {cols}x{rows} grid of {fw}x{fh}"
        )
    if frames > cols * rows:
        raise AssetError(f"manifest.json sprites.{sprite_key}.frames={frames} > {cols * rows}")

    alpha_rows = sheet_info["alpha_rows"]
    assert isinstance(alpha_rows, list)
    for idx in range(frames):
        c = idx % cols
        r = idx // cols
        t_px, o_px = check_alpha_presence(alpha_rows, c * fw, r * fh, fw, fh)
        if t_px == 0 or o_px == 0:
            raise AssetError(
                f"{sheet_path}: frame {idx} (col={c}, row={r}) missing transparent ({t_px}) or opaque ({o_px}) pixels"
            )

    animations = meta.get("animations")
    if not isinstance(animations, dict):
        raise AssetError(f"manifest.json sprites.{sprite_key}.animations missing")
    for anim_name in ("idle", "walk-right", "walk-left"):
        anim = animations.get(anim_name)
        if not isinstance(anim, dict):
            raise AssetError(f"manifest.json sprites.{sprite_key}.animations.{anim_name} missing")
        arow = anim.get("row")
        aframes = anim.get("frames")
        indices = anim.get("frameIndices")
        if not isinstance(arow, int) or not (0 <= arow < rows):
            raise AssetError(
                f"manifest.json sprites.{sprite_key}.animations.{anim_name}.row out of bounds"
            )
        if not isinstance(aframes, int) or aframes <= 0:
            raise AssetError(
                f"manifest.json sprites.{sprite_key}.animations.{anim_name}.frames invalid"
            )
        if isinstance(indices, list):
            if len(indices) != aframes or not all(isinstance(i, int) and 0 <= i < frames for i in indices):
                raise AssetError(
                    f"manifest.json sprites.{sprite_key}.animations.{anim_name}.frameIndices invalid"
                )

    return f"{sheet_path.name}: {sheet_bytes}B RGBA {sw}x{sh} ({cols}x{rows} of {fw}x{fh}, {frames} non-blank frames)"


def run_checks(repo_root: Path) -> list[str]:
    web_dir = repo_root / "adapters" / "browser" / "web"
    assets_dir = web_dir / "assets"
    summary: list[str] = []

    # 1. Verify legacy SVGs remain intact
    for svg_name in REQUIRED_SVGS:
        svg_path = assets_dir / svg_name
        if not svg_path.is_file() or svg_path.stat().st_size == 0:
            raise AssetError(f"legacy SVG missing or empty: {svg_path}")
    summary.append(f"legacy SVGs intact ({len(REQUIRED_SVGS)} files)")

    # 2. Validate manifest.json
    manifest = validate_manifest(web_dir, assets_dir)
    summary.append(
        f"manifest.json valid ({len(manifest['rooms'])} rooms, {len(manifest['effects'])} effects)"
    )

    # 3. Validate 5 room plates in both .webp and .png (1280x720, 16:9, <= 300 KB)
    plate_count = 0
    for stem in REQUIRED_STEMS:
        webp_path = assets_dir / f"{stem}-plate.webp"
        png_path = assets_dir / f"{stem}-plate.png"

        w_bytes = check_size_budget(webp_path)
        w_dim = parse_webp(webp_path)
        if w_dim != (STAGE_WIDTH, STAGE_HEIGHT) or w_dim[0] * 9 != w_dim[1] * 16:
            raise AssetError(f"{webp_path}: expected 1280x720 (16:9), got {w_dim[0]}x{w_dim[1]}")

        p_bytes = check_size_budget(png_path)
        p_info = parse_png(png_path, decode_rgba=False)
        p_dim = (p_info["width"], p_info["height"])
        if p_dim != (STAGE_WIDTH, STAGE_HEIGHT) or p_dim[0] * 9 != p_dim[1] * 16:
            raise AssetError(f"{png_path}: expected 1280x720 (16:9), got {p_dim[0]}x{p_dim[1]}")

        plate_count += 2
        summary.append(
            f"{stem}-plate: webp={w_bytes}B ({w_dim[0]}x{w_dim[1]}), png={p_bytes}B ({p_dim[0]}x{p_dim[1]})"
        )

    # 3b. Validate 5 photorealistic noir WebP plates (1280x720, 16:9, <= 300 KB)
    for stem in REQUIRED_STEMS:
        noir_webp_path = assets_dir / f"{stem}-noir-plate.webp"
        nw_bytes = check_size_budget(noir_webp_path)
        nw_dim = parse_webp(noir_webp_path)
        if nw_dim != (STAGE_WIDTH, STAGE_HEIGHT) or nw_dim[0] * 9 != nw_dim[1] * 16:
            raise AssetError(
                f"{noir_webp_path}: expected 1280x720 (16:9), got {nw_dim[0]}x{nw_dim[1]}"
            )
        summary.append(f"{stem}-noir-plate: webp={nw_bytes}B ({nw_dim[0]}x{nw_dim[1]})")

    # 4. Validate RGBA foreground occlusion PNGs (bar-fg.png, vip-fg.png)
    for fg_name in REQUIRED_FG:
        fg_path = assets_dir / fg_name
        fg_bytes = check_size_budget(fg_path)
        fg_info = parse_png(fg_path, decode_rgba=True)
        if (fg_info["width"], fg_info["height"]) != (STAGE_WIDTH, STAGE_HEIGHT):
            raise AssetError(
                f"{fg_path}: expected 1280x720, got {fg_info['width']}x{fg_info['height']}"
            )
        alpha_rows = fg_info["alpha_rows"]
        assert isinstance(alpha_rows, list)
        transparent, opaque = check_alpha_presence(
            alpha_rows, 0, 0, STAGE_WIDTH, STAGE_HEIGHT
        )
        if transparent == 0 or opaque == 0:
            raise AssetError(
                f"{fg_path}: must contain both alpha==0 ({transparent}) and alpha==255 ({opaque}) pixels"
            )
        if transparent <= opaque:
            raise AssetError(
                f"{fg_path}: occlusion mask blocks >= 50% of stage (transparent={transparent}, opaque={opaque})"
            )
        summary.append(
            f"{fg_name}: {fg_bytes}B RGBA, transparent={transparent}px, opaque={opaque}px"
        )

    # 5. Validate SCI & Noir sprite sheets & grid alignment against manifest.json
    sprites = manifest.get("sprites")
    if not isinstance(sprites, dict):
        raise AssetError("manifest.json missing sprites")
    summary.append(
        validate_sprite_entry(
            web_dir,
            sprites,
            "larry",
            expected_display_scale=3.0,
        )
    )
    summary.append(
        validate_sprite_entry(
            web_dir,
            sprites,
            "larry-noir",
            expected_sheet_size=(512, 576),
            expected_display_scale=1.5,
        )
    )
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate v2 raster assets and manifest.json.")
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Repository root directory (defaults to parent of scripts/).",
    )
    args = parser.parse_args()

    try:
        summary = run_checks(args.repo_root.resolve())
    except AssetError as exc:
        print(f"[fail] {exc}", file=sys.stderr)
        return 1

    for line in summary:
        print(f"[ok] {line}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
