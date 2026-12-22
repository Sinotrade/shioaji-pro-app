# /// script
# requires-python = ">=3.11"
# dependencies = ["resvg-py", "pillow"]
# ///
"""Draws the installer bitmaps. Run: uv run installer/windows/art/build_art.py

One BMP per display scale, so nothing is stretched at 100/125/150/175/200%.
Shapes and colours come from the approved mock-ups; icons are lucide (ISC).
"""

import io
from pathlib import Path

import resvg_py
from PIL import Image

OUT = Path(__file__).parent
SCALES = (100, 125, 150, 175, 200)
PAGE, BAND = "#0a0c10", "#15213B"
BOTTOM = "21.60,18.20 12.00,14.30 2.40,18.20 7.68,20.35 16.32,20.35"
RIGHT = "21.60,5.80 16.32,3.65 12.00,7.48 12.00,14.30 21.60,18.20"
LEFT = "7.68,3.65 2.40,5.80 2.40,18.20 12.00,14.30 12.00,7.48"
TOP = "7.68,3.65 12.00,7.48 16.32,3.65"
FULL = ("#AEB9CF", "#5A6A8E", "#FFFFFF", "#CF3339")
TONE = ("#1b2947", "#1f2f51", "#24365c", "#2a3d66")


def mark(colors, x, y, scale):
    shapes = "".join(
        f'<polygon points="{p}" fill="{c}"/>' for p, c in zip((BOTTOM, RIGHT, LEFT, TOP), colors)
    )
    return (
        f'<g transform="translate({x} {y}) scale({scale})" stroke="{BAND}" '
        f'stroke-width="1.15" stroke-linejoin="round">{shapes}</g>'
    )


def lucide(paths, color):
    return (
        f'<g fill="none" stroke="{color}" stroke-width="2" stroke-linecap="round" '
        f'stroke-linejoin="round">{paths}</g>'
    )


# name: (viewBox x, y, w, h at 100%, output width at 100%, background, content)
ART = {
    "band-art": (410, 0, 169, 75, 169, BAND, mark(TONE, 392, -14, 10.5)),
    "band-logo": (20, 17, 42, 42, 42, BAND, mark(FULL, 20, 17, 1.75)),
    "hero-art": (300, 0, 279, 195, 279, BAND, mark(TONE, 270, -86, 15.5)),
    "hero-logo": (29, 47, 101, 101, 101, BAND, mark(FULL, 29, 47, 4.2)),
    "alert": (0, 0, 24, 24, 28, PAGE, lucide(
        '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/>'
        '<path d="M12 9v4"/><path d="M12 17h.01"/>', "#fbbf24")),
    "ok": (0, 0, 24, 24, 22, PAGE, lucide(
        '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>', "#e6eaf2")),
    "arrow": (0, 0, 24, 24, 18, PAGE, lucide(
        '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>', "#98a2b5")),
    "error": (0, 0, 24, 24, 14, PAGE, lucide(
        '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>', "#f87171")),
}

for name, (x, y, w, h, out_w, bg, body) in ART.items():
    for scale in SCALES:
        # Same rounding as the script: value * scale / 100, half up.
        px_w = (out_w * scale + 50) // 100
        px_h = (out_w * h // w * scale + 50) // 100
        svg = (
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{px_w}" height="{px_h}" '
            f'viewBox="{x} {y} {w} {h}" preserveAspectRatio="none">'
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{bg}"/>{body}</svg>'
        )
        png = bytes(resvg_py.svg_to_bytes(svg_string=svg))
        Image.open(io.BytesIO(png)).convert("RGB").save(OUT / f"{name}-{scale}.bmp")
