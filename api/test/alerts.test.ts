import { describe, expect, it } from 'vitest';
import { isBreakout } from '../src/alerts';

describe('breakout day', () => {
  it('needs both 2x the weekly average and at least 100 visitors', () => {
    expect(isBreakout(63, 30, 1).breakout).toBe(false);   // 2x, but under 100 (our real Oct 14)
    expect(isBreakout(150, 7 * 100, 7).breakout).toBe(false); // over 100, but under 2x
    expect(isBreakout(200, 7 * 100, 7).breakout).toBe(true);
    expect(isBreakout(100, 7 * 20, 7).breakout).toBe(true);   // the 100 floor decides on a quiet week
  });
  it('averages over the days that have visits, not a fixed 7', () => {
    expect(isBreakout(100, 93, 2).average).toBe(46.5);
    expect(isBreakout(120, 0, 0).breakout).toBe(true); // no history yet: just the floor
  });
});
