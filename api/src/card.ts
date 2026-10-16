// Share card: the 1200x630 link-preview PNG for one ranked run (GET /api/share/<runId>/card.png).
// Workers have no canvas or font library, so this copies pre-rendered pixels from card_assets.bin
// (tools/make_card_assets.py) into a palette image and encodes the PNG itself. Same look as src/og.png.

// A ranked run (team name, day, rank) or a free-play five (just the five and its OVR; free play isn't saved).
export type CardData = { rating: number; ids: number[] } &
  ({ free: true } | { free?: false; teamName: string | null; day: string; rank: number; of: number });
type Glyph = [adv: number, x0: number, y0: number, w: number, h: number, off: number, len: number];
type Sprite = [w: number, h: number, palette: number[], off: number, len: number];
type Assets = { fonts: Record<string, Record<string, Glyph>>; sprites: Record<string, Sprite>; px: Uint8Array };

let cached: Assets | null = null;
export function loadAssets(bin: ArrayBuffer): Assets {
  if (cached) return cached;
  const n = new DataView(bin).getUint32(0, true);
  const index = JSON.parse(new TextDecoder().decode(new Uint8Array(bin, 4, n)));
  return cached = { ...index, px: new Uint8Array(bin, 4 + n) };
}

const W = 1200, H = 630, FLOOR = 520;
const PAPER = 0xf3ecdf, INK = 0x1d2340, JERSEY = 0xc2362f, GOLD = 0xd9a43a, COURT = 0xe7c99a, MUTED = 0x5d6280, CREAM = 0xfff8ec;
const POS = ['PG', 'SG', 'SF', 'PF', 'C'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

class Canvas {
  px = new Uint8Array(W * H);
  palette: number[] = [];
  color(rgb: number): number {
    let i = this.palette.indexOf(rgb);
    if (i >= 0) return i;
    if (this.palette.length < 256) return this.palette.push(rgb) - 1;
    // Full palette (only possible with five very colourful sprites): use the closest colour already in it.
    const d = (c: number) => ((c >> 16) - (rgb >> 16)) ** 2 + (((c >> 8) & 255) - ((rgb >> 8) & 255)) ** 2 + ((c & 255) - (rgb & 255)) ** 2;
    i = 0;
    for (let k = 1; k < 256; k++) if (d(this.palette[k]) < d(this.palette[i])) i = k;
    return i;
  }
  rect(x0: number, y0: number, x1: number, y1: number, rgb: number) {
    const c = this.color(rgb);
    for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) this.px.fill(c, y * W + Math.max(0, x0), y * W + Math.min(W, x1));
  }
  // Rounded box with an outline, for the position chips.
  chip(x0: number, y0: number, x1: number, y1: number, r: number, border: number, fill: number, edge: number) {
    const cf = this.color(fill), ce = this.color(edge);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const dx = Math.max(x0 + r - x - 0.5, 0, x + 0.5 - (x1 - r)), dy = Math.max(y0 + r - y - 0.5, 0, y + 0.5 - (y1 - r));
      const dist = Math.hypot(dx, dy);
      if (dist > r) continue;
      const inner = Math.min(x - x0, x1 - 1 - x, y - y0, y1 - 1 - y) < border || dist > r - border;
      this.px[y * W + x] = inner ? ce : cf;
    }
  }
}

function unrle(a: Assets, off: number, len: number, out: Uint8Array) {
  let o = 0;
  for (let i = off; i < off + len; i += 2) { out.fill(a.px[i], o, o + a.px[i + 1]); o += a.px[i + 1]; }
  return out;
}
const fits = (a: Assets, font: string, text: string) => [...text].every(ch => a.fonts[font][ch]);
const width = (a: Assets, font: string, text: string) => [...text].reduce((w, ch) => w + a.fonts[font][ch][0], 0);
const mix = (fg: number, bg: number, t: number) =>
  [16, 8, 0].reduce((c, s) => c | (Math.round(((fg >> s) & 255) * t + ((bg >> s) & 255) * (1 - t)) << s), 0);

// Text drawn over a solid background: each glyph pixel has 4 coverage levels, blended against `bg`.
function text(cv: Canvas, a: Assets, font: string, s: string, x: number, y: number, fg: number, bg: number) {
  const shade = [0, cv.color(mix(fg, bg, 1 / 3)), cv.color(mix(fg, bg, 2 / 3)), cv.color(fg)];
  for (const ch of s) {
    const [adv, x0, y0, w, h, off, len] = a.fonts[font][ch];
    const g = unrle(a, off, len, new Uint8Array(w * h));
    const gx = Math.round(x) + x0, gy = y + y0;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const v = g[j * w + i];
      if (v && gx + i >= 0 && gx + i < W && gy + j >= 0 && gy + j < H) cv.px[(gy + j) * W + gx + i] = shade[v];
    }
    x += adv;
  }
}

function sprite(cv: Canvas, a: Assets, id: number, cx: number, bottom: number, maxW: number, maxH: number) {
  const s = a.sprites[id];
  if (!s) return;
  const [w, h, palette, off, len] = s;
  const src = unrle(a, off, len, new Uint8Array(w * h));
  const map = [0, ...palette.map(c => cv.color(c))];
  const scale = Math.min(maxH / h, maxW / w), sw = Math.round(w * scale), sh = Math.round(h * scale);
  const left = cx - (sw >> 1), top = bottom - sh;
  for (let y = 0; y < sh; y++) {
    const row = Math.floor(y / scale) * w;
    for (let x = 0; x < sw; x++) {  // nearest neighbour keeps the pixel-art look
      const v = src[row + Math.floor(x / scale)];
      if (v) cv.px[(top + y) * W + left + x] = map[v];
    }
  }
}

export function draw(a: Assets, d: CardData): Canvas {
  const cv = new Canvas();
  cv.rect(0, 0, W, H, PAPER);
  cv.rect(0, FLOOR, W, H, COURT);
  cv.rect(0, FLOOR - 2, W, FLOOR + 2, INK);

  if (d.free) {
    text(cv, a, 'kicker', 'POKÉ HOOPS  ·  FREE PLAY', 64, 48, GOLD, PAPER);
    text(cv, a, 'name96', `Team OVR ${d.rating.toFixed(1)}`, 60, 82, JERSEY, PAPER);
    text(cv, a, 'line', 'Think you can draft a better five?', 64, 220, INK, PAPER);
    return five(cv, a, d.ids);
  }
  const [y, m, day] = d.day.split('-').map(Number);
  text(cv, a, 'kicker', `POKÉ HOOPS DAILY  ·  ${MONTHS[m - 1]} ${day}, ${y}`, 64, 48, GOLD, PAPER);
  // The team name in the biggest size that fits; names a font can't draw (or no name) fall back to the rank.
  const headline = d.teamName && ['name96', 'name72', 'name54', 'name40']
    .find(f => fits(a, f, d.teamName!) && width(a, f, d.teamName!) <= W - 128);
  const sizeY = { name96: 82, name72: 98, name54: 112, name40: 120 };
  if (headline) text(cv, a, headline, d.teamName!, 60, sizeY[headline as keyof typeof sizeY], JERSEY, PAPER);
  else text(cv, a, 'name96', `Daily #${d.rank}`, 60, 82, JERSEY, PAPER);
  text(cv, a, 'line', `#${d.rank} of ${d.of}  ·  Team OVR ${d.rating.toFixed(1)}`, 64, 206, INK, PAPER);
  text(cv, a, 'dare', 'Think you can draft a better five?', 64, 272, MUTED, PAPER);
  return five(cv, a, d.ids);
}

// The starting five standing on the court, PG to C, each over its position chip.
function five(cv: Canvas, a: Assets, ids: number[]): Canvas {
  const slot = 214, x0 = 70;
  ids.forEach((id, i) => {
    const cx = x0 + i * slot + (slot >> 1);
    sprite(cv, a, id, cx, 536, 200, 200);
    const tw = Math.round(width(a, 'chip', POS[i]));
    cv.chip(cx - (tw >> 1) - 12, 548, cx + (tw >> 1) + 12, 592, 6, 3, JERSEY, GOLD);
    text(cv, a, 'chip', POS[i], cx - (tw >> 1), 551, CREAM, JERSEY);
  });
  return cv;
}

/* ---------- PNG (8-bit palette) ---------- */
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let c = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8);
  dv.setUint32(8 + data.length, (c ^ 0xffffffff) >>> 0);
  return out;
}
async function zlib(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
export async function png(cv: Canvas): Promise<Uint8Array> {
  const raw = new Uint8Array((W + 1) * H);  // each row: filter byte 0, then the palette indexes
  for (let y = 0; y < H; y++) raw.set(cv.px.subarray(y * W, (y + 1) * W), y * (W + 1) + 1);
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, W); dv.setUint32(4, H); ihdr.set([8, 3, 0, 0, 0], 8);
  const plte = new Uint8Array(cv.palette.flatMap(c => [c >> 16, (c >> 8) & 255, c & 255]));
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('PLTE', plte),
    chunk('IDAT', await zlib(raw)), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((o, p) => (out.set(p, o), o + p.length), 0);
  return out;
}

export const renderCard = async (bin: ArrayBuffer, d: CardData) => png(draw(loadAssets(bin), d));
