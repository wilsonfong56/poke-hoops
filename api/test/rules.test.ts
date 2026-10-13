// The server must score exactly like the game does. game_fixture.json was exported from the
// game's own code (src/game.html); if either side changes the formulas, this fails.
import { describe, expect, it } from 'vitest';
import data from '../../data/pokemon.json';
import fixture from './game_fixture.json';
import { POS, chemistry, rating, teamOvr, teamPower, type Mon } from '../src/rules';

const BY_ID = new Map((data as { mons: Mon[] }).mons.map(m => [m.id, m]));

describe('server rules match the game', () => {
  it('every position rating for all 568 Pokémon', () => {
    for (const [id, expected] of fixture.ratings as [number, number[]][]) {
      expect(POS.map(p => rating(BY_ID.get(id)!, p)), `Pokémon ${id}`).toEqual(expected);
    }
  });
  it('team OVR, chemistry and Power for 1,000 random lineups (584 with a legendary)', () => {
    for (const { ids, ovr, chem, power } of fixture.lineups) {
      const lineup = ids.map(id => BY_ID.get(id)!);
      expect(teamOvr(lineup), `lineup ${ids}`).toBe(ovr);
      expect(chemistry(lineup), `lineup ${ids}`).toBe(chem);
      expect(teamPower(lineup), `lineup ${ids}`).toBe(power);
    }
  });
});
