// Share cards (src/card.ts) are drawn from api/src/card_assets.bin, which tools/make_card_assets.py builds.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { draw, loadAssets, renderCard } from '../src/card';

const file = readFileSync(new URL('../src/card_assets.bin', import.meta.url));
const bin = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
const team = { teamName: 'Paldea Monarchs', day: '2026-10-16', rank: 4, of: 16, rating: 84.04, ids: [3, 6, 9, 130, 131] };

describe('share card', () => {
  it('is a 1200x630 palette PNG', async () => {
    const png = await renderCard(bin, team);
    const dv = new DataView(png.buffer, png.byteOffset);
    expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect([dv.getUint32(16), dv.getUint32(20), png[24], png[25]]).toEqual([1200, 630, 8, 3]);
    expect(png.length).toBeLessThan(60_000);
  });
  it('has every sprite and the characters team names can use', () => {
    const a = loadAssets(bin);
    const mons = JSON.parse(readFileSync(new URL('../../data/pokemon.json', import.meta.url), 'utf8')).mons as { id: number }[];
    expect(mons.every(m => a.sprites[m.id])).toBe(true);
    expect([...'Équipe Señor Ñandú 2 & Co.!?\'-'].every(ch => a.fonts.name96[ch])).toBe(true);
  });
  it('draws a name the fonts lack as the rank instead, so nothing comes out as boxes', () => {
    const named = draw(loadAssets(bin), team), fallback = draw(loadAssets(bin), { ...team, teamName: '東京チーム' });
    const rankOnly = draw(loadAssets(bin), { ...team, teamName: null });
    expect(fallback.px).toEqual(rankOnly.px);
    expect(named.px).not.toEqual(rankOnly.px);
  });
});
