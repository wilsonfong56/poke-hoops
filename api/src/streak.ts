/* Ranked streaks from the UTC days a player finished a ranked run ('YYYY-MM-DD', any order, repeats allowed).
   The streak counts back from today, or from yesterday while today's daily is still open, so it isn't lost
   before the player has had a chance to play today. */
const dayBefore = (day: string, n: number) => new Date(Date.parse(day + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10);

export function streakOf(days: string[], today: string): { streak: number; best: number; playedToday: boolean } {
  const played = new Set(days);
  const playedToday = played.has(today);
  const from = playedToday ? today : dayBefore(today, 1);
  let streak = 0;
  while (played.has(dayBefore(from, streak))) streak++;
  let best = 0, run = 0, previous = '';
  for (const day of [...played].sort()) {
    run = previous && dayBefore(day, 1) === previous ? run + 1 : 1;
    best = Math.max(best, run);
    previous = day;
  }
  return { streak, best, playedToday };
}
