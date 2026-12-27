// The server must play the playoffs exactly like the game does, so a ranked run's games are the ones the page would
// have played from the same seed. game_fixture.json holds playoffs exported from the game's own code.
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import data from '../../data/pokemon.json';
import fixture from './game_fixture.json';
import { ROUNDS, playoffRecord, simulatePlayoffs } from '../src/playoffs';
import type { Mon } from '../src/rules';

const BY_ID = new Map((data as { mons: Mon[] }).mons.map(m => [m.id, m]));
type Full = { ids: number[]; seed: number; rounds: unknown[] };
type Hashed = { ids: number[]; seed: number; rounds: number; sha: string };
const runs = fixture.playoffs as (Full | Hashed)[];
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);

describe('server playoffs match the game', () => {
  it('the first 20 runs, game by game', () => {
    for (const run of runs.slice(0, 20) as Full[]) {
      expect(simulatePlayoffs(run.ids.map(id => BY_ID.get(id)!), run.seed), `seed ${run.seed}`).toEqual(run.rounds);
    }
  });
  it(`all ${runs.length} runs (the rest compared by hash)`, () => {
    for (const run of runs.slice(20) as Hashed[]) {
      const rounds = simulatePlayoffs(run.ids.map(id => BY_ID.get(id)!), run.seed);
      expect(rounds.length, `seed ${run.seed}`).toBe(run.rounds);
      expect(sha(rounds), `seed ${run.seed}`).toBe(run.sha);
    }
  });
  it('covers deep runs, not just early exits', () => {
    const deep = runs.filter(r => (Array.isArray(r.rounds) ? r.rounds.length : r.rounds) === ROUNDS.length).length;
    expect(deep).toBeGreaterThan(20);
  });
});

describe('playoff record', () => {
  const game = (win: number) => [win, 100, 90, ...Array(30).fill(0)];
  it('leaves the Play-In out, so a perfect title run is 16-0', () => {
    const perfect = [{ name: 'a', ids: [], games: [game(1)] }, ...Array.from({ length: 4 }, () => ({ name: 'b', ids: [], games: Array(4).fill(game(1)) }))];
    expect(playoffRecord(perfect)).toEqual({ wins: 16, losses: 0, rounds: 5, champion: true });
  });
  it('a run that loses the Finals is not a champion', () => {
    const rounds = [{ name: 'a', ids: [], games: [game(1)] }, ...Array.from({ length: 3 }, () => ({ name: 'b', ids: [], games: Array(4).fill(game(1)) })),
      { name: 'c', ids: [], games: [game(1), game(0), game(0), game(0), game(0)] }];
    expect(playoffRecord(rounds)).toEqual({ wins: 13, losses: 4, rounds: 5, champion: false });
  });
  it('a Play-In loss is 0-0 in the playoffs', () => {
    expect(playoffRecord([{ name: 'a', ids: [], games: [game(0)] }])).toEqual({ wins: 0, losses: 0, rounds: 1, champion: false });
  });
});
