"""Inline data + cropped sprites into dist/index.html."""
import base64, io, json, os, shutil
from PIL import Image
here = os.path.dirname(os.path.abspath(__file__))
data = json.load(open(f'{here}/data/pokemon.json'))
sprites = {}
for m in data['mons']:
    im = Image.open(f"{here}/data/sprites/{m['id']}.png").convert('RGBA')
    x0, y0, x1, y1 = im.getbbox()
    side = max(x1 - x0, y1 - y0) + 2                      # square crop around the sprite
    cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
    sq = Image.new('RGBA', (side, side))
    sq.paste(im.crop((cx - side // 2, cy - side // 2, cx - side // 2 + side, cy - side // 2 + side)), (0, 0))
    buf = io.BytesIO(); sq.save(buf, 'PNG', optimize=True)
    sprites[m['id']] = 'data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode()
html = open(f'{here}/src/game.html').read()
# Tab icon (Pokéball-basketball): SVG for modern browsers, PNG fallbacks; all inlined as data: URIs.
icon = lambda f, mime: f'data:{mime};base64,' + base64.b64encode(open(f'{here}/src/icons/{f}', 'rb').read()).decode()
html = (html.replace('__ICON_SVG__', icon('favicon.svg', 'image/svg+xml'))
            .replace('__ICON_PNG32__', icon('favicon-32.png', 'image/png'))
            .replace('__ICON_TOUCH__', icon('apple-touch-icon.png', 'image/png')))
html = html.replace('/*__DATA__*/null', json.dumps(data, separators=(',', ':')))
html = html.replace('/*__SPRITES__*/null', json.dumps(sprites, separators=(',', ':')))
# Leaderboard API: `--prod` = same origin (pokehoops.net/api, through the site Worker); otherwise the local dev API.
import sys
PROD = '--prod' in sys.argv
api_base = '' if PROD else os.environ.get('POKE_API', 'http://localhost:8787')
html = html.replace("/*__API__*/'http://localhost:8787'", json.dumps(api_base))
# Turnstile site key (public). Prod: the pokehoops.net widget. Dev: Cloudflare's always-pass test key.
html = html.replace("/*__SITEKEY__*/'1x00000000000000000000AA'", json.dumps('0x4AAAAAAFV2TETIP1OcM0sE' if PROD else '1x00000000000000000000AA'))
os.makedirs(f'{here}/dist', exist_ok=True)
open(f'{here}/dist/index.html', 'w').write(html)
shutil.copyfile(f'{here}/src/og.png', f'{here}/dist/og.png')  # link-preview image (tools/make_og.py draws it)

# Security headers, applied to every response by the site Worker (site/src/index.ts). The Content-Security-Policy
# allows only this page's own inline script (pinned by its SHA-256 hash), Google Fonts, data: images, and the API.
import hashlib, re
from urllib.parse import urlsplit
scripts = re.findall(r'<script>(.*?)</script>', html, re.S)
assert len(scripts) == 1, 'expected exactly one inline script'
script_hash = base64.b64encode(hashlib.sha256(scripts[0].encode()).digest()).decode()
connect = "'self'" if PROD else '{0.scheme}://{0.netloc}'.format(urlsplit(api_base))
csp = '; '.join([
    "default-src 'none'",
    f"script-src 'sha256-{script_hash}' https://challenges.cloudflare.com",   # + Turnstile, the only outside script
    'frame-src https://challenges.cloudflare.com',                           # Turnstile renders in an iframe
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    'img-src data:',
    f'connect-src {connect}',
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
])
headers = {
    'Content-Security-Policy': csp,
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
}
json.dump(headers, open(f'{here}/site/src/headers.json', 'w'), indent=1)
print(f'{len(html)/1e6:.2f} MB, {len(sprites)} sprites -> dist/index.html, API: {api_base or "same origin (/api)"}, headers -> site/src/headers.json')
