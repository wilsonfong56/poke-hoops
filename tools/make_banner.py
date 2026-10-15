"""Draws the 1500x500 X (Twitter) header for @PokeHoopsGame, in the link-preview image's style (tools/make_og.py).
Run: python3 tools/make_banner.py [out.png]   (default: tools/banner.png)
X puts the profile picture over the bottom-left corner (about x < 400, y > 320), so nothing important goes there."""
import json, os, sys
from PIL import Image, ImageDraw, ImageFont

here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
F = lambda name, size: ImageFont.truetype(f'{here}/tools/fonts/{name}', size)
PAPER, INK, JERSEY, GOLD, COURT = '#f3ecdf', '#1d2340', '#c2362f', '#d9a43a', '#e7c99a'
W, H, FLOOR = 1500, 500, 410
out = sys.argv[1] if len(sys.argv) > 1 else f'{here}/tools/banner.png'

img = Image.new('RGB', (W, H), PAPER)
d = ImageDraw.Draw(img)
d.rectangle([0, FLOOR, W, H], fill=COURT)
d.line([0, FLOOR, W, FLOOR], fill=INK, width=4)

# text block, top left (above where the profile picture sits)
d.text((64, 46), 'NINE GENERATIONS  ·  ONE STARTING FIVE', font=F('BarlowCondensed-SemiBold.ttf', 30), fill=GOLD)
d.text((60, 82), 'Poké Hoops', font=F('Graduate-Regular.ttf', 104), fill=JERSEY)
d.text((64, 210), 'Draft a Pokémon five.', font=F('BarlowCondensed-Bold.ttf', 50), fill=INK)
d.text((64, 262), 'Win the title.', font=F('BarlowCondensed-Bold.ttf', 50), fill=INK)

# the same starting five as the link preview, standing on the court on the right
mons = {m['name']: m['id'] for m in json.load(open(f'{here}/data/pokemon.json'))['mons']}
five = [('Greninja', 'PG'), ('Gengar', 'SG'), ('Lucario', 'SF'), ('Garchomp', 'PF'), ('Snorlax', 'C')]
slot, x0 = 150, 715
chip = F('Graduate-Regular.ttf', 26)
for i, (name, pos) in enumerate(five):
    sp = Image.open(f'{here}/data/sprites/{mons[name]}.png').convert('RGBA')
    sp = sp.crop(sp.getbbox())
    scale = min(230 / sp.height, 150 / sp.width)
    sp = sp.resize((round(sp.width * scale), round(sp.height * scale)), Image.NEAREST)  # keep the pixel-art look
    cx = x0 + i * slot + slot // 2
    img.paste(sp, (cx - sp.width // 2, FLOOR + 14 - sp.height), sp)
    tw = d.textlength(pos, font=chip)
    d.rounded_rectangle([cx - tw / 2 - 11, FLOOR + 28, cx + tw / 2 + 11, FLOOR + 68], radius=6, fill=JERSEY, outline=GOLD, width=3)
    d.text((cx - tw / 2, FLOOR + 31), pos, font=chip, fill='#fff8ec')

img.save(out)
print('wrote', out)
