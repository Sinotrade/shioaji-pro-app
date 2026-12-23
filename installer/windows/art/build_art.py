# /// script
# requires-python = ">=3.11"
# dependencies = ["resvg-py", "pillow"]
# ///
"""Draws the installer bitmaps. Run: uv run installer/windows/art/build_art.py

One BMP per display scale, so nothing is stretched at 100/125/150/175/200%.
The mark is public/shioaji-mark-small.svg in the colours of the App's default
dark theme (src/lib/theme-palette.ts), placed in the .svg files next to this
script; icons are lucide (ISC).
"""

import io
import re
from pathlib import Path

import resvg_py
from PIL import Image

OUT = Path(__file__).parent
SCALES = (100, 125, 150, 175, 200)
PAGE = "#000000"
def lucide(paths, color):
    return (
        f'<g fill="none" stroke="{color}" stroke-width="2" stroke-linecap="round" '
        f'stroke-linejoin="round">{paths}</g>'
    )


# name: (viewBox x, y, w, h at 100%, output width at 100%, background, content)
ART = {
    "alert": (0, 0, 24, 24, 28, PAGE, lucide(
        '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/>'
        '<path d="M12 9v4"/><path d="M12 17h.01"/>', "#fbbf24")),
    "ok": (0, 0, 24, 24, 22, PAGE, lucide(
        '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>', "#d5dbe8")),
    "arrow": (0, 0, 24, 24, 18, PAGE, lucide(
        '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>', "#7e8798")),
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

for name in ("band-art", "band-logo", "hero-art", "hero-logo"):
    text = (OUT / f"{name}.svg").read_text(encoding="utf-8")
    w, h = map(int, re.match(r'<svg [^>]*?width="(\d+)" height="(\d+)"', text).groups())
    for scale in SCALES:
        size = f'width="{(w * scale + 50) // 100}" height="{(h * scale + 50) // 100}"'
        svg = text.replace(f'width="{w}" height="{h}"', size + ' preserveAspectRatio="none"', 1)
        png = bytes(resvg_py.svg_to_bytes(svg_string=svg))
        Image.open(io.BytesIO(png)).convert("RGB").save(OUT / f"{name}-{scale}.bmp")
