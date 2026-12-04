#!/usr/bin/env python3
"""Deterministically generate adapters/browser/web/assets/larry-noir-sheet.png.

Creates a 512x576 non-interlaced 8-bit RGBA sprite sheet (4x3 grid of 128x192
2x supersampled anti-aliased film-noir detective frames) paired with displayScale=0.5.
"""

from __future__ import annotations

import argparse
import math
from pathlib import Path

from PIL import Image, ImageDraw

CELL_W = 128
CELL_H = 192
COLS = 4
ROWS = 3
SUPERSAMPLE = 2

# Palette tuned for moody cyan/amber Blade Runner stage readability
COAT_DARK = (24, 29, 44, 255)
COAT_MID = (36, 43, 64, 255)
COAT_SHADOW = (14, 17, 27, 255)
FEDORA_MAIN = (20, 23, 35, 255)
FEDORA_BRIM = (15, 17, 26, 255)
SKIN_SHADOW = (165, 118, 92, 255)
SKIN_LIT = (212, 160, 128, 255)
SHIRT_TONE = (214, 218, 228, 255)
TIE_CRIMSON = (182, 52, 74, 255)
TROUSER_DARK = (17, 20, 31, 255)
SHOE_BLACK = (10, 11, 17, 255)
RIM_CYAN = (125, 211, 252, 215)
KEY_AMBER = (255, 190, 85, 210)
BELT_DARK = (12, 14, 22, 255)
BUCKLE_GOLD = (224, 174, 92, 255)


def s(val: float) -> float:
    """Scale cell coordinates into 2x supersampled drawing space."""
    return val * SUPERSAMPLE


def draw_idle_frame(draw: ImageDraw.ImageDraw, phase: int) -> None:
    """Draw front-facing film-noir detective idle pose (row 0)."""
    bob = [0.0, -1.2, -0.5, 0.8][phase % 4]
    cx = 64.0
    foot_y = 176.0

    # Legs & dress shoes
    draw.rectangle([s(cx - 13), s(126 + bob), s(cx - 3), s(foot_y - 6)], fill=TROUSER_DARK)
    draw.rectangle([s(cx + 3), s(126 + bob), s(cx + 13), s(foot_y - 6)], fill=TROUSER_DARK)
    draw.rounded_rectangle([s(cx - 17), s(foot_y - 10), s(cx - 2), s(foot_y)], radius=s(3), fill=SHOE_BLACK)
    draw.rounded_rectangle([s(cx + 2), s(foot_y - 10), s(cx + 17), s(foot_y)], radius=s(3), fill=SHOE_BLACK)

    # Trenchcoat lower flare (back shadow & main)
    coat_poly = [
        (s(cx - 20), s(58 + bob)),
        (s(cx + 20), s(58 + bob)),
        (s(cx + 25 + phase * 0.4), s(144 + bob * 0.5)),
        (s(cx - 25 - phase * 0.4), s(144 + bob * 0.5)),
    ]
    draw.polygon(coat_poly, fill=COAT_DARK)

    # Left/right sleeves
    draw.polygon([
        (s(cx - 21), s(58 + bob)),
        (s(cx - 30), s(104 + bob)),
        (s(cx - 19), s(106 + bob)),
        (s(cx - 14), s(68 + bob)),
    ], fill=COAT_MID)
    draw.polygon([
        (s(cx + 21), s(58 + bob)),
        (s(cx + 30), s(104 + bob)),
        (s(cx + 19), s(106 + bob)),
        (s(cx + 14), s(68 + bob)),
    ], fill=COAT_SHADOW)

    # Hands (pocket-edge / silhouette)
    draw.ellipse([s(cx - 28), s(102 + bob), s(cx - 20), s(112 + bob)], fill=SKIN_SHADOW)
    draw.ellipse([s(cx + 20), s(102 + bob), s(cx + 28), s(112 + bob)], fill=SKIN_LIT)

    # V-opening shirt & crimson tie
    draw.polygon([
        (s(cx - 7), s(56 + bob)),
        (s(cx + 7), s(56 + bob)),
        (s(cx), s(82 + bob)),
    ], fill=SHIRT_TONE)
    draw.polygon([
        (s(cx - 2.2), s(58 + bob)),
        (s(cx + 2.2), s(58 + bob)),
        (s(cx + 2.6), s(78 + bob)),
        (s(cx), s(84 + bob)),
        (s(cx - 2.6), s(78 + bob)),
    ], fill=TIE_CRIMSON)

    # Upturned trenchcoat collar & lapels
    draw.polygon([
        (s(cx - 15), s(50 + bob)),
        (s(cx - 6), s(54 + bob)),
        (s(cx - 10), s(76 + bob)),
        (s(cx - 19), s(64 + bob)),
    ], fill=COAT_MID)
    draw.polygon([
        (s(cx + 15), s(50 + bob)),
        (s(cx + 6), s(54 + bob)),
        (s(cx + 10), s(76 + bob)),
        (s(cx + 19), s(64 + bob)),
    ], fill=COAT_MID)

    # Belt & brass buckle
    draw.rectangle([s(cx - 21), s(94 + bob), s(cx + 21), s(100 + bob)], fill=BELT_DARK)
    draw.rectangle([s(cx - 4), s(93.5 + bob), s(cx + 4), s(100.5 + bob)], fill=BUCKLE_GOLD)

    # Head in low-key noir lighting (left side cyan shadow, right cheek warm amber key)
    draw.ellipse([s(cx - 11), s(30 + bob), s(cx + 11), s(55 + bob)], fill=SKIN_SHADOW)
    draw.pieslice([s(cx - 11), s(30 + bob), s(cx + 11), s(55 + bob)], start=-75, end=95, fill=SKIN_LIT)

    # Fedora crown, ribbon & tilted brim
    draw.rounded_rectangle([s(cx - 14), s(16 + bob), s(cx + 14), s(35 + bob)], radius=s(6), fill=FEDORA_MAIN)
    draw.rectangle([s(cx - 14), s(28 + bob), s(cx + 14), s(33 + bob)], fill=(38, 128, 165, 255))
    draw.ellipse([s(cx - 24), s(28 + bob), s(cx + 24), s(37 + bob)], fill=FEDORA_BRIM)

    # Neon rim lighting (hugging curved crown/shoulders subtly)
    draw.arc([s(cx - 24), s(28 + bob), s(cx + 24), s(37 + bob)], start=130, end=205, fill=RIM_CYAN, width=3)
    draw.arc([s(cx - 24), s(28 + bob), s(cx + 24), s(37 + bob)], start=-25, end=45, fill=KEY_AMBER, width=3)
    draw.line([(s(cx - 21), s(59 + bob)), (s(cx - 29), s(103 + bob))], fill=RIM_CYAN, width=3)
    draw.line([(s(cx - 22), s(108 + bob)), (s(cx - 25), s(143 + bob * 0.5))], fill=RIM_CYAN, width=3)
    draw.line([(s(cx + 21), s(59 + bob)), (s(cx + 29), s(103 + bob))], fill=KEY_AMBER, width=3)


def draw_walk_frame(draw: ImageDraw.ImageDraw, phase: int, facing: int) -> None:
    """Draw side-profile 4-frame stride pose (facing=1 right, facing=-1 left)."""
    stride_angles = [0.55, 0.15, -0.55, -0.15]
    arm_angles = [-0.45, -0.1, 0.45, 0.1]
    bob = [-1.5, 0.5, -1.5, 0.5][phase % 4]

    ang = stride_angles[phase % 4] * facing
    arm_ang = arm_angles[phase % 4] * facing
    cx = 64.0
    hip_y = 112.0 + bob

    # Back & front legs using stride kinematics
    leg_len = 56.0
    front_fx = cx + math.sin(ang) * leg_len
    front_fy = hip_y + math.cos(ang) * leg_len
    back_fx = cx + math.sin(-ang) * leg_len
    back_fy = hip_y + math.cos(-ang) * leg_len

    # Draw back leg first
    draw.line([(s(cx), s(hip_y)), (s(back_fx), s(back_fy - 4))], fill=COAT_SHADOW, width=20)
    b1, b2 = back_fx - 7.0 * facing, back_fx + 12.0 * facing
    draw.rounded_rectangle(
        [s(min(b1, b2)), s(back_fy - 8), s(max(b1, b2)), s(back_fy + 2)],
        radius=s(3),
        fill=SHOE_BLACK,
    )

    # Rounded shoulders & trailing trenchcoat hem
    trail = -facing * (14.0 + abs(math.sin(ang)) * 12.0)
    lead = facing * 17.0
    draw.rounded_rectangle(
        [s(cx - 15), s(55 + bob), s(cx + 15), s(98 + bob)],
        radius=s(9),
        fill=COAT_MID,
    )
    draw.polygon([
        (s(cx - 14 * facing), s(64 + bob)),
        (s(cx + 14 * facing), s(64 + bob)),
        (s(cx + lead), s(142 + bob * 0.4)),
        (s(cx + trail), s(144 + bob * 0.4)),
    ], fill=COAT_DARK)

    # Front leg
    draw.line([(s(cx), s(hip_y)), (s(front_fx), s(front_fy - 4))], fill=TROUSER_DARK, width=21)
    f1, f2 = front_fx - 7.0 * facing, front_fx + 12.0 * facing
    draw.rounded_rectangle(
        [s(min(f1, f2)), s(front_fy - 8), s(max(f1, f2)), s(front_fy + 2)],
        radius=s(3),
        fill=SHOE_BLACK,
    )

    # Torso belt & buckle over rounded coat torso
    draw.rectangle([s(cx - 16), s(93 + bob), s(cx + 16), s(99 + bob)], fill=BELT_DARK)
    draw.rectangle([s(cx + 6 * facing - 3), s(92.5 + bob), s(cx + 6 * facing + 3), s(99.5 + bob)], fill=BUCKLE_GOLD)

    # Collar / tie glimpse at chest edge
    draw.polygon([
        (s(cx + 4 * facing), s(56 + bob)),
        (s(cx + 13 * facing), s(58 + bob)),
        (s(cx + 9 * facing), s(74 + bob)),
    ], fill=SHIRT_TONE)
    draw.line([(s(cx + 8 * facing), s(58 + bob)), (s(cx + 10 * facing), s(74 + bob))], fill=TIE_CRIMSON, width=5)

    # Swinging sleeve arm
    hand_x = cx + math.sin(arm_ang) * 38.0
    hand_y = 64.0 + bob + math.cos(arm_ang) * 38.0
    draw.line([(s(cx), s(64 + bob)), (s(hand_x), s(hand_y))], fill=COAT_DARK, width=18)
    draw.ellipse([s(hand_x - 4.5), s(hand_y - 4.5), s(hand_x + 4.5), s(hand_y + 4.5)], fill=SKIN_LIT)

    # Head profile & fedora
    head_cx = cx + facing * 3.0
    draw.ellipse([s(head_cx - 10), s(30 + bob), s(head_cx + 10), s(54 + bob)], fill=SKIN_LIT if facing > 0 else SKIN_SHADOW)
    draw.rounded_rectangle([s(head_cx - 13), s(16 + bob), s(head_cx + 13), s(34 + bob)], radius=s(6), fill=FEDORA_MAIN)
    draw.rectangle([s(head_cx - 13), s(28 + bob), s(head_cx + 13), s(32.5 + bob)], fill=(38, 128, 165, 255))
    draw.ellipse([s(head_cx - 22 + facing * 4), s(28 + bob), s(head_cx + 22 + facing * 4), s(36 + bob)], fill=FEDORA_BRIM)

    # Rim highlight on trailing silhouette & key light on front edge
    trail_edge_x = cx - facing * 15
    front_edge_x = cx + facing * 15
    draw.line([(s(trail_edge_x), s(66 + bob)), (s(cx + trail), s(142 + bob * 0.4))], fill=RIM_CYAN, width=3)
    draw.line([(s(front_edge_x), s(66 + bob)), (s(cx + lead), s(140 + bob * 0.4))], fill=KEY_AMBER, width=3)


def build_sprite_sheet() -> Image.Image:
    """Build 512x576 8-bit RGBA sheet (4x3 of 128x192 smooth anti-aliased cells)."""
    sheet = Image.new("RGBA", (CELL_W * COLS, CELL_H * ROWS), (0, 0, 0, 0))

    for row in range(ROWS):
        for col in range(COLS):
            hi_cell = Image.new("RGBA", (CELL_W * SUPERSAMPLE, CELL_H * SUPERSAMPLE), (0, 0, 0, 0))
            draw = ImageDraw.Draw(hi_cell, "RGBA")
            if row == 0:
                draw_idle_frame(draw, col)
            elif row == 1:
                draw_walk_frame(draw, col, facing=1)
            else:
                draw_walk_frame(draw, col, facing=-1)

            smooth_cell = hi_cell.resize((CELL_W, CELL_H), Image.Resampling.LANCZOS)
            sheet.paste(smooth_cell, (col * CELL_W, row * CELL_H))

    return sheet


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("adapters/browser/web/assets/larry-noir-sheet.png"),
        help="Output sprite sheet PNG path",
    )
    args = parser.parse_args()

    sheet = build_sprite_sheet()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(args.out, format="PNG", optimize=True)
    print(f"[ok] wrote {args.out}: {args.out.stat().st_size} bytes ({sheet.width}x{sheet.height} RGBA)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
