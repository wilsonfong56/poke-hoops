// Game rules the server needs to score a run. Ported from src/game.html; test/rules.test.ts
// checks every rating and 300 random lineups against numbers exported from the game itself.

export type Mon = {
  id: number; name: string; gen: number; types: string[]; h: number; w: number; leg: number;
  hp: number; atk: number; def: number; spa: number; spd: number; spe: number;
};
export const POS = ['PG', 'SG', 'SF', 'PF', 'C'] as const;
export type Pos = (typeof POS)[number];
export const PICKS_PER_SPIN = 6;
// Per run: 'gen' redraws the generation and its Pokémon, 'mons' keeps the generation and redraws the Pokémon.
export const REROLLS = { gen: 1, mons: 2 } as const;
export type RerollKind = keyof typeof REROLLS;

type Stat = 'hp' | 'atk' | 'def' | 'spa' | 'spd' | 'spe' | 'size';
const W: Record<Pos, Partial<Record<Stat, number>>> = {
  PG: { spe: .40, spa: .25, spd: .10, atk: .10, hp: .05, size: .10 },
  SG: { spa: .35, spe: .25, atk: .20, spd: .10, size: .10 },
  SF: { atk: .22, spa: .22, spe: .18, def: .10, hp: .10, size: .18 },
  PF: { atk: .30, def: .18, hp: .14, spe: .10, size: .28 },
  C:  { def: .22, hp: .22, atk: .16, spd: .10, size: .30 },
};

export const sizeScore = (m: Pick<Mon, 'h'>) =>
  Math.max(0, Math.min(100, 50 + 35 * Math.log2(Math.max(m.h, 1) / 10 / 1.5)));
// "Too big is clumsy" (see src/game.html): past 10 feet, each doubling of height costs size points, none at C.
const TEN_FT = 30.48; // decimeters, the unit of m.h
const CLUMSY: Record<Pos, number> = { PG: 35, SG: 30, SF: 20, PF: 10, C: 0 };
const sizeAt = (m: Mon, p: Pos) => Math.max(0, sizeScore(m) - CLUMSY[p] * Math.log2(Math.max(1, m.h / TEN_FT)));

/** Legendary abilities, one per legendary by its main type. */
export type Ability = 'apex' | 'pressure' | 'weather' | 'fortress' | 'captain';
const ABILITY_OF_TYPE: Record<string, Ability> = {
  dragon: 'apex',
  psychic: 'pressure', ghost: 'pressure', dark: 'pressure', poison: 'pressure',
  fire: 'weather', water: 'weather', grass: 'weather', electric: 'weather', ice: 'weather',
  steel: 'fortress', rock: 'fortress', ground: 'fortress', bug: 'fortress',
  normal: 'captain', fighting: 'captain', fairy: 'captain', flying: 'captain',
};
export const abilityOf = (m: Mon): Ability | null => (m.leg ? ABILITY_OF_TYPE[m.types[0]] : null);

export function rating(m: Mon, p: Pos): number {
  let r = 0;
  for (const [k, w] of Object.entries(W[p]) as [Stat, number][]) {
    r += w * (k === 'size' ? sizeAt(m, p) : Math.min(m[k], 160) / 160 * 100);
  }
  const base = Math.max(40, Math.min(99, Math.round(29 + 0.82 * r)));
  return abilityOf(m) === 'apex' ? Math.max(base, 95) : base; // Apex: at least 95 everywhere
}

/** Weather: teammates sharing a type with a Weather legendary get +3 OVR (once, however many). */
function weatherBoost(lineup: Mon[]): number[] {
  const boost = [0, 0, 0, 0, 0];
  lineup.forEach((m, i) => {
    if (abilityOf(m) !== 'weather') return;
    lineup.forEach((t, j) => { if (j !== i && t.types.some(x => m.types.includes(x))) boost[j] = 3; });
  });
  return boost;
}

/** lineup[i] plays POS[i] */
export const teamOvr = (lineup: Mon[]) => {
  const boost = weatherBoost(lineup);
  return Math.round(lineup.reduce((a, m, i) => a + Math.min(99, rating(m, POS[i]) + boost[i]), 0) / 5 * 10) / 10;
};

// Chemistry points scale with how hard an outcome is to get (see src/game.html, which this mirrors).
const TYPE_BONUS: Record<number, number> = { 8: .5, 9: 1.5, 10: 3.5 };
const REPEAT_PENALTY: Record<number, number> = { 3: -1, 4: -2.5 };
const REGION_BONUS: Record<number, number> = { 3: 1, 4: 3, 5: 5.5 };
export function chemistry(lineup: Mon[]): number {
  let total = 0;
  const typeCount: Record<string, number> = {};
  lineup.forEach(m => m.types.forEach(t => (typeCount[t] = (typeCount[t] || 0) + 1)));
  const types = Object.keys(typeCount);
  const repeated = types.reduce((a, t) => a + typeCount[t] - 1, 0);
  total += TYPE_BONUS[types.length] ?? 0;
  total += REPEAT_PENALTY[Math.min(4, repeated)] ?? 0;
  const gens: Record<number, number> = {};
  lineup.forEach(m => (gens[m.gen] = (gens[m.gen] || 0) + 1));
  total += REGION_BONUS[Math.max(...Object.values(gens))] ?? 0;
  total += 2 * lineup.filter(m => abilityOf(m) === 'captain').length; // Captain: +2 chemistry each
  if (!lineup.some(m => m.h >= 15)) total += -2;
  if (lineup[0].h <= 4) total += 3.5;
  return Math.round(total * 10) / 10;
}

/** Pressure: their defender plays 5 OVR worse, which is 5 / 5 players = +1.0 team Power each. */
const pressure = (lineup: Mon[]) => lineup.filter(m => abilityOf(m) === 'pressure').length;

/** The leaderboard score: what the game shows as "Power". Fortress only matters in the playoffs (type matchups). */
export const teamPower = (lineup: Mon[]) =>
  Math.round((teamOvr(lineup) + chemistry(lineup) + pressure(lineup)) * 10) / 10;

/** Same draw as the game: legendaries are rare, about 1 in 18 spins offers one. */
export function sample(pool: Mon[], n: number, used: Set<number>, rand: () => number): Mon[] {
  const out: Mon[] = [];
  const avail = pool.filter(m => !used.has(m.id));
  while (out.length < n && avail.length) {
    const i = Math.floor(rand() * avail.length), m = avail[i];
    if (m.leg && rand() > .05) continue;
    out.push(m);
    avail.splice(i, 1);
  }
  return out;
}
