// Ranked playoffs, played on the server. Ported line by line from src/game.html (makeOpp, playGame, boxScore,
// simulatePlayoffs): every random number is drawn in the same order, so the same seed gives the same games on both
// sides. test/playoffs.test.ts checks this against results exported from the game itself (tests/export_fixture.cjs).
// The browser never sends a result: at submit the server picks a seed, plays the whole run, stores it, and the page
// only shows the games it was sent.
import data from '../../data/pokemon.json';
import { POS, abilityOf, rating, sample, sizeScore, teamPower, type Mon } from './rules';

const MONS = (data as { mons: Mon[] }).mons;
const EFF = (data as unknown as { eff: Record<string, Record<string, number>> }).eff;
const RATING = new Map(MONS.map(m => [m.id, POS.map(p => rating(m, p))]));

/* the NBA format: a one-game Play-In, then four best-of-7 rounds (16 wins for the title) */
export const ROUNDS = [
  { key: 'Play-In', bo: 1, target: 74 },
  { key: 'First Round', bo: 7, target: 78 },
  { key: 'Second Round', bo: 7, target: 80 },
  { key: 'Conf Finals', bo: 7, target: 82 },
  { key: 'Finals', bo: 7, target: 84 },
] as const;
const NICK = ['Volts', 'Tide', 'Embers', 'Thorns', 'Spectres', 'Rockslides', 'Blizzards', 'Comets', 'Dragons', 'Knights', 'Cyclones', 'Monarchs'];
const REGION = ['Kanto', 'Johto', 'Hoenn', 'Sinnoh', 'Unova', 'Kalos', 'Alola', 'Galar', 'Paldea'];

export type Rand = () => number;
/** mulberry32: integer math only, so every JavaScript engine gives the same sequence for a seed. */
export function mulberry32(seed: number): Rand {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (rand: Rand) => {
  let u = 0, v = 0;
  while (!u) u = rand();
  while (!v) v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

/** best assignment of 5 Pokémon to the 5 positions (120 permutations, first best wins, same order as the game) */
function bestAssign(team: Mon[]): Mon[] {
  let best: Mon[] = team, bestSum = -1;
  const perm = (arr: Mon[], l = 0) => {
    if (l === arr.length) {
      const s = arr.reduce((a, m, i) => a + RATING.get(m.id)![i], 0);
      if (s > bestSum) { bestSum = s; best = arr.slice(); }
      return;
    }
    for (let i = l; i < arr.length; i++) {
      [arr[l], arr[i]] = [arr[i], arr[l]]; perm(arr, l + 1); [arr[l], arr[i]] = [arr[i], arr[l]];
    }
  };
  perm(team.slice());
  return best;
}

/* type edge between two players: best attacking multiplier both ways; an immunity counts like a double resist */
const mult = (atk: string, defTypes: string[]) => defTypes.reduce((x, t) => x * ((EFF[atk] || {})[t] ?? 1), 1);
function edge(a: Mon, b: Mon): number {
  const off = Math.max(...a.types.map(t => mult(t, b.types)));
  const def = Math.max(...b.types.map(t => mult(t, a.types)));
  return Math.log2(Math.max(off, .25)) - Math.log2(Math.max(def, .25));
}
const hasFortress = (L: Mon[]) => L.some(m => abilityOf(m) === 'fortress');
/* a team with Fortress takes no type disadvantage, in either direction of the matchup */
const fortEdge = (e: number, L: Mon[], other: Mon[]) => (hasFortress(L) && e < 0) || (hasFortress(other) && e > 0) ? 0 : e;
function power(L: Mon[], other: Mon[]) {
  const e = L.reduce((a, m, i) => a + fortEdge(edge(m, other[i]), L, other), 0);
  return { power: teamPower(L), edge: Math.round(e * 0.8 * 10) / 10 };
}

function makeOpp(round: number, lineup: Mon[], rand: Rand) {
  const used = new Set(lineup.map(m => m.id));
  const target = ROUNDS[round].target + gauss(rand) * 1.2;
  let t = bestAssign(sample(MONS, 5, used, rand));
  let best = { lineup: t, pw: teamPower(t) };
  for (let k = 0; k < 300 && Math.abs(best.pw - target) > .3; k++) {
    const five = best.lineup.slice();
    five[Math.floor(rand() * 5)] = sample(MONS, 1, new Set([...used, ...five.map(m => m.id)]), rand)[0];
    t = bestAssign(five);
    const pw = teamPower(t);
    if (Math.abs(pw - target) < Math.abs(best.pw - target)) best = { lineup: t, pw };
  }
  const g: Record<number, number> = {};
  best.lineup.forEach(m => (g[m.gen] = (g[m.gen] || 0) + 1));
  const home = REGION[+Object.entries(g).sort((a, b) => b[1] - a[1])[0][0] - 1];
  return { name: `${home} ${NICK[Math.floor(rand() * NICK.length)]}`, lineup: best.lineup };
}

type Box = { id: number; pts: number; reb: number; ast: number };
function boxScore(L: Mon[], pts: number, rand: Rand): Box[] {
  const usage = L.map((m, i) => Math.max(.05, (m.atk + m.spa + m.spe * .6) / 300 * (1 + (i < 2 ? .1 : 0)) * (0.75 + rand() * .5)));
  const s = usage.reduce((a, b) => a + b, 0);
  const p = usage.map(u => Math.round(u / s * pts));
  p[p.indexOf(Math.max(...p))] += pts - p.reduce((a, b) => a + b, 0);
  return L.map((m, i) => ({
    id: m.id, pts: p[i],
    reb: Math.max(0, Math.round((sizeScore(m) / 12 + m.hp / 30) * (i >= 3 ? 1.4 : .7) * (0.7 + rand() * .6))),
    ast: Math.max(0, Math.round((m.spe + m.spa) / 40 * (i === 0 ? 1.6 : i === 1 ? 1 : .55) * (0.7 + rand() * .6))),
  }));
}
function playGame(mine: Mon[], theirs: Mon[], rand: Rand) {
  const a = power(mine, theirs), b = power(theirs, mine);
  const d = (a.power + a.edge) - (b.power + b.edge);
  const pWin = 1 / (1 + Math.exp(-d / 3.2));
  const win = rand() < pWin;
  const pace = 100 + gauss(rand) * 5;
  let margin = Math.max(1, Math.round(Math.abs(d * 1.1 + gauss(rand) * 8)));
  if (margin > 35) margin = 30 + Math.round(rand() * 5);
  const total = Math.round(pace * 2.1);
  const hi = Math.round((total + margin) / 2), lo = hi - margin;
  const us = win ? hi : lo, them = win ? lo : hi;
  return { win, us, them, box: boxScore(mine, us, rand), oppBox: boxScore(theirs, them, rand) };
}

/** One opponent and its games. A game is [win (1/0), our score, theirs, then pts/reb/ast for our five, then theirs]. */
export type PlayoffRound = { name: string; ids: number[]; games: number[][] };
export type PlayoffRecord = { wins: number; losses: number; rounds: number; champion: boolean };

/** The whole run from one seed: each round's opponent, then games until a team has won the series. */
export function simulatePlayoffs(lineup: Mon[], seed: number): PlayoffRound[] {
  const rand = mulberry32(seed), rounds: PlayoffRound[] = [];
  for (let r = 0; r < ROUNDS.length; r++) {
    const opp = makeOpp(r, lineup, rand), need = Math.ceil(ROUNDS[r].bo / 2), games: number[][] = [];
    let w = 0, l = 0;
    while (w < need && l < need) {
      const g = playGame(lineup, opp.lineup, rand);
      games.push([g.win ? 1 : 0, g.us, g.them, ...[...g.box, ...g.oppBox].flatMap(b => [b.pts, b.reb, b.ast])]);
      if (g.win) w++; else l++;
    }
    rounds.push({ name: opp.name, ids: opp.lineup.map(m => m.id), games });
    if (l === need) break;
  }
  return rounds;
}

/** The playoff record leaves out the Play-In, like the NBA's, so a perfect title run reads 16-0. */
export function playoffRecord(rounds: PlayoffRound[]): PlayoffRecord {
  let wins = 0, losses = 0;
  rounds.slice(1).forEach(r => r.games.forEach(g => (g[0] ? wins++ : losses++)));
  const last = rounds[rounds.length - 1];
  const need = Math.ceil(ROUNDS[rounds.length - 1].bo / 2);
  const champion = rounds.length === ROUNDS.length && last.games.filter(g => g[0]).length === need;
  return { wins, losses, rounds: rounds.length, champion };
}
