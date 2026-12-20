#!/usr/bin/env python3
"""R79 P16 — build the dkproxy app icon and in-app brand assets from the chosen logo source.

Source art: build/icons/logo-source.png — the dkproxy shield + "dk" wordmark on a transparent
background (the candidate picked from design/logo-candidates/). The script finds the shield band
(everything above the wordmark), then writes:

  build/appicon.png          1024 px master (detailed mark on a white rounded tile)
  build/windows/icon.ico     multi-size icon: 256/128/64 detailed, 48/32/24/16 simplified
                             (solid navy silhouette + thick orange slash) — the exe and the NSIS
                             installer both take their icon from this file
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
NAVY = (46, 58, 73, 255)
ORANGE = (255, 106, 0, 255)
TILE_RADIUS = 0.22


def find_mark(src: Image.Image) -> Image.Image:
    """Crop the shield + slash band: the artwork above the wordmark."""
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
    top, bot = bands[0]                                          # 0 = shield, 1 = "dk"
    box = src.crop((0, top, w, bot + 1)).split()[3].point(lambda a: 255 if a > 16 else 0).getbbox()
    return src.crop(box)


def simplify(mark: Image.Image, slash_thick_scale: float = 1.75) -> Image.Image:
    """Solid navy shield silhouette with one thick orange slash — for 48 px and below.

    The detailed art's inner keylines and circuit dots are noise at that size. The silhouette is
    the alpha shape closed (to seal the break the slash makes in the outline) with its holes filled.
    """
    mw, mh = mark.size
    mask = mark.split()[3].point(lambda a: 255 if a > 60 else 0)
    closed = mask.filter(ImageFilter.MaxFilter(81)).filter(ImageFilter.MinFilter(81))
    sil = closed.copy()
    ImageDraw.floodfill(sil, (0, 0), 128)
    px = sil.load()
    for y in range(mh):
        for x in range(mw):
            px[x, y] = 0 if px[x, y] == 128 else 255
    sil = sil.filter(ImageFilter.MinFilter(21))
    out = Image.new("RGBA", (mw, mh), (0, 0, 0, 0))
    out.paste(Image.new("RGBA", (mw, mh), NAVY), (0, 0), sil)

    # the slash: fit the orange band the art draws outside the shield (left and right ends)
    ap = mark.load()

    def orange_span(x0, x1):
        ys = [y for x in range(x0, x1) for y in range(mh)
              if ap[x, y][3] > 120 and ap[x, y][0] > 190 and ap[x, y][1] < 170 and ap[x, y][2] < 90]
        return (min(ys) + max(ys)) / 2, max(ys) - min(ys)

    yl, th = orange_span(0, 60)
    yr, _ = orange_span(mw - 60, mw)
    xl, xr = 30.0, mw - 30.0
    slope = (yr - yl) / (xr - xl)
    band = th * slash_thick_scale

    def yat(x):
        return yl + slope * (x - xl)

    top = [(x, yat(x) - band / 2) for x in range(-40, mw + 41)]
    bot = [(x, yat(x) + band / 2) for x in range(mw, -41, -1)]
    slash = Image.new("RGBA", (mw, mh), (0, 0, 0, 0))
    ImageDraw.Draw(slash).polygon(top + bot, fill=ORANGE)
    out.paste(slash, (0, 0), ImageChops.multiply(slash.split()[3], sil))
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
