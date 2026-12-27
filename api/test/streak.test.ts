import { describe, expect, it } from 'vitest';
import { streakOf } from '../src/streak';

describe('ranked streaks', () => {
  const today = '2026-12-27';
  it('counts consecutive days ending today', () => {
    expect(streakOf(['2026-12-27', '2026-12-26', '2026-12-25'], today)).toEqual({ streak: 3, best: 3, playedToday: true });
  });
  it('keeps the streak alive while today is still open', () => {
    expect(streakOf(['2026-12-26', '2026-12-25'], today)).toEqual({ streak: 2, best: 2, playedToday: false });
  });
  it('a missed day ends it', () => {
    expect(streakOf(['2026-12-27', '2026-12-25', '2026-12-24'], today)).toEqual({ streak: 1, best: 2, playedToday: true });
    expect(streakOf(['2026-12-25'], today).streak).toBe(0);
  });
  it('remembers the best streak, across months', () => {
    const past = ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'];
    expect(streakOf([...past, '2026-12-27'], today)).toEqual({ streak: 1, best: 5, playedToday: true });
  });
  it('no runs, no streak; repeats count once', () => {
    expect(streakOf([], today)).toEqual({ streak: 0, best: 0, playedToday: false });
    expect(streakOf(['2026-12-27', '2026-12-27'], today)).toEqual({ streak: 1, best: 1, playedToday: true });
  });
});
