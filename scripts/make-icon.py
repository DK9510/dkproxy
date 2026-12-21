#!/usr/bin/env python3
"""R79 P16 / P23 — build the dkproxy app icon and in-app brand assets from the chosen logo source.

Source art: build/icons/logo-source.png — the current dkproxy logo (the interlocked black+cyan
"DK" mark with its "dk" wordmark under it) on a transparent background, copied from
design/logo-candidates/png/Logo_candidate.png. The script finds the mark band (everything above
the wordmark), then writes:

  build/appicon.png          1024 px master (detailed mark on a white rounded tile)
  build/windows/icon.ico     multi-size icon: 256/128/64 detailed, 48/32/24/16 simplified
                             (solid ink silhouette + thickened cyan strokes) — the exe and the
                             NSIS installer both take their icon from this file
  frontend/src/logo-mark.png  64 px tile for the 22 px top-bar brand mark
  frontend/index.html        rewrites the <link rel="icon"> data URI with the 64 px tile PNG

Run from the repo root:  python scripts/make-icon.py
"""
import base64
import io
import math
import pathlib
import re
import struct

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "build" / "icons" / "logo-source.png"
INK = (20, 23, 28, 255)
CYAN = (1, 225, 252, 255)
TILE_RADIUS = 0.22


def find_mark(src: Image.Image) -> Image.Image:
    """Crop the mark band: the artwork above the wordmark."""
    w, h = src.size
    alpha = src.split()[3].load()
    bands, inb, start = [], False, 0
    for y in range(h):
        has = any(alpha[x, y] > 40 for x in range(0, w, 2))
        if has and not inb:
            start, inb = y, True
        elif not has and inb:
            bands.append((start, y - 1))
            inb = False
    if inb:
        bands.append((start, h - 1))
    bands = [b for b in bands if b[1] - b[0] > h // 20]          # ignore specks
    if len(bands) < 2:
        raise SystemExit(f"expected a mark band and a wordmark band, found {bands}")
    top, bot = bands[0]                                          # 0 = mark, 1 = "dk" wordmark
    band = src.crop((0, top, w, bot + 1))
    # crop the band's own content box (relative to the band, not the full canvas — the mark band
    # starts ~10% down the canvas, so a canvas-relative box silently keeps the blank rows above it)
    box = band.split()[3].point(lambda a: 255 if a > 16 else 0).getbbox()
    return band.crop(box)


def simplify(mark: Image.Image, out_width: int = 512) -> Image.Image:
    """Solid ink silhouette with the cyan strokes kept — for 48 px and below.

    The detailed art carries soft shadows and thin overlaps that turn to mud at 16 px. Work at a
    small resolution (fast morphology), close the gaps, fill the interior, paint the whole shape
    in INK and lay the cyan pixels back on top thickened.
    """
    mw, mh = mark.size
    sc = out_width / mw
    sw, sh = max(1, int(mw * sc)), max(1, int(mh * sc))
    small = mark.resize((sw, sh), Image.LANCZOS)
    px = small.load()

    mask = Image.new("L", (sw, sh), 0)
    cyan = Image.new("L", (sw, sh), 0)
    mp, cp = mask.load(), cyan.load()
    for y in range(sh):
        for x in range(sw):
            r, g, b, a = px[x, y]
            if a < 100:
                continue
            mp[x, y] = 255
            if b > 120 and g > 90 and r < 120 and b > r + 50:      # the cyan strokes
                cp[x, y] = 255

    close = max(3, int(sw * 0.045)) | 1                            # seal hairlines between shapes
    sil = mask.filter(ImageFilter.MaxFilter(close)).filter(ImageFilter.MinFilter(close))
    flood = sil.copy()
    ImageDraw.floodfill(flood, (0, 0), 128)
    fp = flood.load()
    for y in range(sh):
        for x in range(sw):
            v = fp[x, y]
            fp[x, y] = 0 if v == 128 else 255                      # outside -> 0, shape+holes -> 255
    sil = sil.filter(ImageFilter.MinFilter(max(3, int(sw * 0.012)) | 1))

    cy = cyan.filter(ImageFilter.MaxFilter(max(3, int(sw * 0.02)) | 1))
    solid = Image.new("L", (sw, sh), 0)
    sp = solid.load()
    silp, cyp = sil.load(), cy.load()
    for y in range(sh):
        for x in range(sw):
            if silp[x, y] > 127 or cyp[x, y] > 127:
                sp[x, y] = 255

    out = Image.new("RGBA", (sw, sh), (0, 0, 0, 0))
    out.paste(Image.new("RGBA", (sw, sh), INK), (0, 0), solid)
    lay = Image.new("RGBA", (sw, sh), (0, 0, 0, 0))
    lay.paste(Image.new("RGBA", (sw, sh), CYAN), (0, 0), cy.point(lambda v: 255 if v > 127 else 0))
    out.alpha_composite(lay)
    return out


def tile(mark: Image.Image, size: int, ratio: float) -> Image.Image:
    """White rounded tile with the mark centred at `ratio` of the tile width."""
    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(im).rounded_rectangle([0, 0, size - 1, size - 1],
                                         radius=int(size * TILE_RADIUS), fill=(255, 255, 255, 255))
    w = int(size * ratio)
    h = int(mark.size[1] * w / mark.size[0])
    im.alpha_composite(mark.resize((w, h), Image.LANCZOS), ((size - w) // 2, (size - h) // 2))
    return im


def ico_bytes(images: list[tuple[int, Image.Image]]) -> bytes:
    """A classic multi-size .ico: 32-bit BMP entries (NSIS and every Windows version read these)."""
    blobs = []
    for size, im in images:
        rgba = im.convert("RGBA")
        px = rgba.load()
        xor = bytearray()
        for y in range(size - 1, -1, -1):                       # BMP rows are bottom-up
            for x in range(size):
                r, g, b, a = px[x, y]
                xor += bytes((b, g, r, a))
        and_row = ((size + 31) // 32) * 4
        and_mask = bytes(and_row * size)                        # alpha channel does the masking
        dib = struct.pack("<IIIHHIIIIII", 40, size, size * 2, 1, 32, 0, len(xor) + len(and_mask), 0, 0, 0, 0)
        blobs.append((size, dib + bytes(xor) + and_mask))

    out = bytearray(struct.pack("<HHH", 0, 1, len(blobs)))
    offset = 6 + 16 * len(blobs)
    for size, blob in blobs:
        out += struct.pack("<BBBBHHII", size if size < 256 else 0, size if size < 256 else 0, 0, 0, 1, 32, len(blob), offset)
        offset += len(blob)
    for _, blob in blobs:
        out += blob
    return bytes(out)


def main() -> int:
    src = Image.open(SRC).convert("RGBA")
    mark = find_mark(src)
    simple = simplify(mark)
    print(f"source {src.size} -> mark {mark.size}")

    big_tile = tile(mark, 1024, 0.74)
    small_tile = tile(simple, 1024, 0.88)

    (ROOT / "build" / "appicon.png").write_bytes(_png(big_tile))

    def at(size):
        base = big_tile if size >= 64 else small_tile
        return base.resize((size, size), Image.LANCZOS)

    ico = ico_bytes([(s, at(s)) for s in (256, 128, 64, 48, 32, 24, 16)])
    (ROOT / "build" / "windows" / "icon.ico").write_bytes(ico)
    print(f"icon.ico {len(ico)} B, sizes 256 128 64 48 32 24 16")

    mark64 = tile(simple, 64, 0.88)
    (ROOT / "frontend" / "src" / "logo-mark.png").write_bytes(_png(mark64))

    fav = base64.b64encode(_png(mark64)).decode("ascii")
    index = ROOT / "frontend" / "index.html"
    html = index.read_text(encoding="utf-8")
    new, n = re.subn(r'<link rel="icon"[^>]*>', f'<link rel="icon" type="image/png" href="data:image/png;base64,{fav}" />', html, count=1)
    if n != 1:
        raise SystemExit("could not find the <link rel=\"icon\"> tag in frontend/index.html")
    index.write_text(new, encoding="utf-8")
    print(f"logo-mark.png 64 B, favicon data URI {len(fav)} chars written to index.html")
    return 0


def _png(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


if __name__ == "__main__":
    raise SystemExit(main())
