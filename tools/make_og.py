"""Draws src/og.png, the 1200x630 link-preview image (Reddit, Discord, X, iMessage). Run: python3 tools/make_og.py"""
import json, os
from PIL import Image, ImageDraw, ImageFont

here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
F = lambda name, size: ImageFont.truetype(f'{here}/tools/fonts/{name}', size)
PAPER, INK, JERSEY, GOLD, COURT, MUTED = '#f3ecdf', '#1d2340', '#c2362f', '#d9a43a', '#e7c99a', '#5d6280'
W, H = 1200, 630

img = Image.new('RGB', (W, H), PAPER)
d = ImageDraw.Draw(img)

# court floor with a baseline
d.rectangle([0, 520, W, H], fill=COURT)
d.line([0, 520, W, 520], fill=INK, width=4)

# text block
d.text((64, 48), 'NINE GENERATIONS  ·  ONE STARTING FIVE', font=F('BarlowCondensed-SemiBold.ttf', 30), fill=GOLD)
d.text((60, 86), 'Poké Hoops', font=F('Graduate-Regular.ttf', 112), fill=JERSEY)
d.text((64, 222), 'Draft a Pokémon five. Win the title.', font=F('BarlowCondensed-Bold.ttf', 50), fill=INK)

# the starting five, standing on the court, with jersey numbers
mons = {m['name']: m['id'] for m in json.load(open(f'{here}/data/pokemon.json'))['mons']}
five = [('Blaziken', 3), ('Inteleon', 4), ('Mewtwo', 15), ('Bewear', 21), ('Rillaboom', 15)]
slot, x0 = 214, 70
for i, (name, num) in enumerate(five):
    sp = Image.open(f'{here}/data/sprites/{mons[name]}.png').convert('RGBA')
    sp = sp.crop(sp.getbbox())
    scale = min(250 / sp.height, 200 / sp.width)
    sp = sp.resize((round(sp.width * scale), round(sp.height * scale)), Image.NEAREST)  # keep the pixel-art look
    cx = x0 + i * slot + slot // 2
    img.paste(sp, (cx - sp.width // 2, 536 - sp.height), sp)
    chip = F('Graduate-Regular.ttf', 30)
    label = str(num)
    tw = d.textlength(label, font=chip)
    box = [cx - tw / 2 - 12, 548, cx + tw / 2 + 12, 592]
    d.rounded_rectangle(box, radius=6, fill=JERSEY, outline=GOLD, width=3)
    d.text((cx - tw / 2, 551), label, font=chip, fill='#fff8ec')

# address, bottom right
url_font = F('BarlowCondensed-Bold.ttf', 34)
d.text((W - 60 - d.textlength('pokehoops.net', font=url_font), 48), 'pokehoops.net', font=url_font, fill=MUTED)

img.save(f'{here}/src/og.png', optimize=True)
print('wrote src/og.png', img.size, os.path.getsize(f'{here}/src/og.png'), 'bytes')
