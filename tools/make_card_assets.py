"""Packs what the API needs to draw share cards (api/src/card.ts) into api/src/card_assets.bin:
every sprite (cropped, as palette indexes) and the fonts as pre-rendered glyphs, both run-length encoded.
The Worker has no image or font library, so it draws cards by copying these pixels.
Run after changing sprites or fonts: python3 tools/make_card_assets.py   (needs Pillow)

File layout: 4-byte little-endian length of a JSON index, the JSON, then the pixel data it points into.
Run-length encoding: pairs of bytes (value, count 1-255)."""
import json, os, struct
from PIL import Image, ImageDraw, ImageFont

here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
F = lambda name, size: ImageFont.truetype(f'{here}/tools/fonts/{name}', size)
out = f'{here}/api/src/card_assets.bin'
blob = bytearray()

def rle(values):
    start = len(blob)
    i = 0
    while i < len(values):
        v, n = values[i], 1
        while i + n < len(values) and values[i + n] == v and n < 255: n += 1
        blob.extend((v, n)); i += n
    return [start, len(blob) - start]

# Team names may use any letter, so the name fonts carry Latin-1 and Latin Extended-A; the rest only need ASCII.
ASCII = [chr(c) for c in range(32, 127)]
LATIN = ASCII + [chr(c) for c in range(0xC0, 0x180) if chr(c).isalpha()] + ['·']
FONTS = {  # key: (file, size, characters)
    'name96': ('Graduate-Regular.ttf', 96, LATIN), 'name72': ('Graduate-Regular.ttf', 72, LATIN),
    'name54': ('Graduate-Regular.ttf', 54, LATIN), 'name40': ('Graduate-Regular.ttf', 40, LATIN),
    'chip': ('Graduate-Regular.ttf', 30, ASCII),
    'kicker': ('BarlowCondensed-SemiBold.ttf', 30, ASCII + ['É', '·']),
    'line': ('BarlowCondensed-Bold.ttf', 56, ASCII + ['·']),
    'dare': ('BarlowCondensed-Bold.ttf', 40, ASCII),
}
fonts = {}
for key, (file, size, chars) in FONTS.items():
    font = F(file, size)
    def pixels(ch):
        im = Image.new('L', (size * 3, size * 3)); ImageDraw.Draw(im).text((0, 0), ch, font=font, fill=255)
        return im
    missing = pixels('￿').tobytes()  # what a character the font doesn't have looks like
    glyphs = {}
    for ch in chars:
        if ch != ' ' and pixels(ch).tobytes() == missing: continue  # not in this font: the card falls back
        x0, y0, x1, y1 = font.getbbox(ch)
        w, h = max(0, x1 - x0), max(0, y1 - y0)
        if w and h:
            levels = [round(a / 85) for a in pixels(ch).crop((x0, y0, x1, y1)).getdata()]  # 4 coverage levels (0-3)
        else:
            levels = []
        glyphs[ch] = [round(font.getlength(ch), 2), x0, y0, w, h, *rle(levels)]
    fonts[key] = glyphs

sprites = {}
for m in json.load(open(f'{here}/data/pokemon.json'))['mons']:
    im = Image.open(f"{here}/data/sprites/{m['id']}.png").convert('RGBA')
    im = im.crop(im.getbbox())
    palette, idx = [], []
    for r, g, b, a in im.getdata():
        if a < 128: idx.append(0); continue  # 0 = transparent
        c = (r << 16) | (g << 8) | b
        if c not in palette: palette.append(c)
        idx.append(palette.index(c) + 1)
    assert len(palette) < 255, m['id']
    sprites[m['id']] = [im.width, im.height, palette, *rle(idx)]

index = json.dumps({'fonts': fonts, 'sprites': sprites}, separators=(',', ':')).encode()
open(out, 'wb').write(struct.pack('<I', len(index)) + index + bytes(blob))
print(f'wrote {out}: {os.path.getsize(out) / 1e6:.2f} MB ({len(sprites)} sprites, {sum(map(len, fonts.values()))} glyphs)')
