// Breakout-day alert: an hourly cron (wrangler.toml [triggers]) compares today's visitors so far with the
// previous week and emails Wilson the first time a day clearly beats it. Production only: staging has no
// ALERT_EMAIL binding and no cron, so it can never send.

export const BREAKOUT_MIN_VISITORS = 100; // a slow week can't turn 30 visitors into a "breakout"
export const BREAKOUT_MULTIPLE = 2;       // ...and today must reach 2x the recent daily average

export interface AlertEnv {
  DB: D1Database;
  ALERT_EMAIL?: SendEmail; // send_email binding: only reaches verified Email Routing destinations
  ALERT_TO?: string;       // secret: the verified address to email
}

/** Average visitors per day over the previous 7 days that have any visits (counting started 2026-10-13). */
export function isBreakout(todayVisitors: number, previousVisitors: number, previousDays: number) {
  const average = previousVisitors / Math.max(1, previousDays);
  return { average, breakout: todayVisitors >= Math.max(BREAKOUT_MIN_VISITORS, BREAKOUT_MULTIPLE * average) };
}

export async function checkBreakout(env: AlertEnv, now = new Date()) {
  if (!env.ALERT_EMAIL || !env.ALERT_TO) return { skipped: 'no email binding or ALERT_TO' };
  const day = now.toISOString().slice(0, 10);
  const counts = await env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM visits WHERE day = ?1) AS today,
      (SELECT COUNT(*) FROM visits WHERE day >= date(?1, '-7 days') AND day < ?1) AS previous,
      (SELECT COUNT(DISTINCT day) FROM visits WHERE day >= date(?1, '-7 days') AND day < ?1) AS previous_days,
      (SELECT COUNT(DISTINCT player_id) FROM runs WHERE day = ?1) AS ranked`)
    .bind(day).first<{ today: number; previous: number; previous_days: number; ranked: number }>();
  if (!counts) return { skipped: 'no counts' };
  const { average, breakout } = isBreakout(counts.today, counts.previous, counts.previous_days);
  if (!breakout) return { day, ...counts, average, sent: false };

  // Claim today's alert first, so overlapping runs can't both send. If sending fails, release it to retry next hour.
  const claim = await env.DB.prepare(`INSERT OR IGNORE INTO alerts (day, kind, sent_at) VALUES (?1, 'breakout', ?2)`)
    .bind(day, now.toISOString()).run();
  if (claim.meta.changes !== 1) return { day, ...counts, average, sent: false, already: true };
  const avg = Math.round(average);
  try {
    await env.ALERT_EMAIL.send({
      from: { email: 'alerts@pokehoops.net', name: 'Poké Hoops' },
      to: env.ALERT_TO,
      subject: `Breakout day: ${counts.today} visitors so far (usual ${avg})`,
      text: [
        `Poké Hoops is having a breakout day (${day}, UTC).`,
        ``,
        `Visitors so far today: ${counts.today}`,
        `Average day over the last week: ${avg}`,
        `Ranked players so far today: ${counts.ranked}`,
        ``,
        `Now is a good time to reply to posts and comments. Full numbers: cd ~/Desktop/poke-hoops/api && npm run stats`,
        `Sent once per day, when visitors reach ${BREAKOUT_MULTIPLE}x the weekly average and at least ${BREAKOUT_MIN_VISITORS}.`,
      ].join('\n'),
    });
  } catch (e) {
    await env.DB.prepare(`DELETE FROM alerts WHERE day = ?1 AND kind = 'breakout'`).bind(day).run();
    throw e;
  }
  return { day, ...counts, average, sent: true };
}
