// Daily players from the production database. Usage (from api/): npm run stats
// Counts ranked players only: free play never touches the server.
import { execFileSync } from 'node:child_process';

// One wrangler call can run several statements; queryAll returns one result list per statement.
function query(sql) { return queryAll(sql)[0]; }
function queryAll(sql, tries = 3) {
  let out;
  try {
    out = execFileSync('./node_modules/.bin/wrangler',
      ['d1', 'execute', 'poke-hoops', '--remote', '--json', '--command', sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    // "fetch failed" is Wrangler timing out on a slow network (connections sometimes take 5-20 s on shared Wi-Fi), so try again
    if (tries > 1 && /fetch failed/.test(e.stdout ?? '')) { console.error('Network hiccup reaching Cloudflare, retrying...'); return queryAll(sql, tries - 1); }
    // wrangler prints its error as JSON on stdout; show the reason and the usual fixes instead of a stack trace.
    let reason = 'unknown error';
    try { const err = JSON.parse(e.stdout).error; reason = [err.text, ...(err.notes ?? []).map(n => n.text)].join(' '); } catch {}
    console.error(`Couldn't read the database: ${reason}`);
    if (/7403|not authorized|Authentication|10000/.test(reason)) {
      console.error(`This is a login problem, not a data problem.
  - If CLOUDFLARE_API_TOKEN is set in this terminal, Wrangler uses it instead of your login. Check with:
      env | grep -o '^CLOUDFLARE_[A-Z_]*'
    and clear it with: unset CLOUDFLARE_API_TOKEN
  - Otherwise log in again: npx wrangler login`);
    }
    process.exit(1);
  }
  return JSON.parse(out).map(r => r.results);
}

// --since YYYY-MM-DD: did a launch on that day change anything? Prints the same numbers for equal-length windows
// before and after it (up to 28 days each), and how much back-to-back windows varied before it, as a yardstick.
const sinceArg = process.argv.indexOf('--since');
if (sinceArg !== -1) { compare(process.argv[sinceArg + 1]); process.exit(0); }

function compare(since) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since ?? '') || isNaN(Date.parse(since))) { console.error('Usage: npm run stats -- --since YYYY-MM-DD'); process.exit(1); }
  const shift = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  const afterDays = Math.min(28, Math.round((Date.parse(today) - Date.parse(since)) / 864e5)); // today is partial, so left out
  const span = Math.max(afterDays, 28 * (afterDays < 1));                                       // nothing after yet: show a 28-day baseline
  const windows = [['before', shift(since, -span), shift(since, -1)]];
  if (afterDays >= 1) windows.push(['after', since, shift(since, afterDays - 1)]);
  const lastCohortDay = shift(today, -8); // a first-time visitor needs 7 full days to have a chance to come back
  const one = ([, a, b]) => `
    SELECT (SELECT COUNT(*) FROM visits WHERE day BETWEEN '${a}' AND '${b}') AS visits,
           (SELECT COUNT(*) FROM runs WHERE day BETWEEN '${a}' AND '${b}') AS runs,
           (SELECT COALESCE(SUM(status = 'done'), 0) FROM runs WHERE day BETWEEN '${a}' AND '${b}') AS finished,
           (SELECT COUNT(DISTINCT player_id) FROM runs WHERE day BETWEEN '${a}' AND '${b}') AS players,
           (SELECT COUNT(*) FROM (SELECT player_id FROM runs WHERE day BETWEEN '${a}' AND '${b}' GROUP BY player_id HAVING COUNT(DISTINCT day) >= 2)) AS players_2d,
           (SELECT COUNT(*) FROM (SELECT visitor_id, MIN(day) AS d FROM visits GROUP BY visitor_id) f WHERE f.d BETWEEN '${a}' AND MIN('${b}', '${lastCohortDay}')) AS cohort,
           (SELECT COUNT(*) FROM (SELECT visitor_id, MIN(day) AS d FROM visits GROUP BY visitor_id) f WHERE f.d BETWEEN '${a}' AND MIN('${b}', '${lastCohortDay}')
              AND EXISTS (SELECT 1 FROM visits v WHERE v.visitor_id = f.visitor_id AND v.day > f.d AND v.day <= date(f.d, '+7 days'))) AS back_7d`;
  const results = queryAll([...windows.map(one), `SELECT day, COUNT(*) AS visitors FROM visits WHERE day < '${since}' GROUP BY day ORDER BY day`].join(';'));
  const perDay = results.pop();
  const rows = results.map(([r], i) => ({ name: windows[i][0], from: windows[i][1], to: windows[i][2], ...r }));
  const n = span;
  const rate = (x, d) => d ? x / d : NaN, show = (v, digits = 1) => isNaN(v) ? '-' : v.toFixed(digits);
  const share = (x, d) => d ? `${Math.round(x / d * 100)}% of ${d}` : '-';
  console.log(`Before vs after ${since} (UTC days; ${afterDays >= 1 ? `${n} days each side` : 'nothing after it yet, so this is the 28-day baseline'})\n`);
  console.log('                                        ' + rows.map(r => `${r.name} ${r.from.slice(5)}..${r.to.slice(5)}`.padStart(22)).join(''));
  const line = (label, f) => console.log(label.padEnd(40) + rows.map(r => f(r).padStart(22)).join(''));
  line('visitors per day', r => show(rate(r.visits, n)));
  line('ranked runs per day', r => show(rate(r.runs, n)));
  line('ranked runs played to the end', r => share(r.finished, r.runs));
  line('ranked players on 2+ days', r => share(r.players_2d, r.players));
  line('new visitors back within 7 days', r => share(r.back_7d, r.cohort));
  // Yardstick: how much average daily visitors moved between back-to-back windows of the same length before the launch.
  const counts = perDay.map(d => d.visitors), sums = [];
  for (let i = 2 * n; i <= counts.length; i++) {
    const mean = (from, to) => counts.slice(from, to).reduce((x, y) => x + y, 0) / n;
    sums.push(Math.abs(mean(i - n, i) / mean(i - 2 * n, i - n) - 1));
  }
  sums.sort((x, y) => x - y);
  if (sums.length) console.log(`\nYardstick: before ${since}, back-to-back ${n}-day windows differed in visitors per day by a median of ${Math.round(sums[Math.floor(sums.length / 2)] * 100)}% (largest ${Math.round(sums[sums.length - 1] * 100)}%, over ${sums.length} pairs). A change smaller than that is likely ordinary variation.`);
  console.log(`'new visitors back within 7 days' only counts browsers first seen by ${lastCohortDay}, so it fills in a week late.
Holidays, posts and school terms move these numbers too; read a change together with what else happened.`);
}

const days = query(`
  WITH first AS (SELECT player_id, MIN(day) AS first_day FROM runs GROUP BY player_id)
  SELECT r.day,
         COUNT(DISTINCT r.player_id) AS players,
         SUM(r.status = 'done') AS finished,
         (SELECT COUNT(*) FROM first f WHERE f.first_day = r.day) AS new_players
  FROM runs r GROUP BY r.day ORDER BY r.day DESC LIMIT 14`);
const visits = Object.fromEntries(query(`
  SELECT day, COUNT(*) AS visitors, COUNT(DISTINCT ip_hash) AS networks FROM visits GROUP BY day ORDER BY day DESC LIMIT 14`)
  .map(v => [v.day, v]));
const [t] = query(`
  SELECT (SELECT COUNT(DISTINCT player_id) FROM runs) AS all_time,
         (SELECT COUNT(DISTINCT player_id) FROM runs WHERE day >= date('now', '-6 days')) AS last_7_days,
         (SELECT COUNT(*) FROM (SELECT player_id FROM runs GROUP BY player_id HAVING COUNT(DISTINCT day) >= 2)) AS came_back,
         (SELECT COUNT(DISTINCT visitor_id) FROM visits WHERE day >= date('now', '-6 days')) AS visitors_7d`);

const peak = Math.max(1, ...days.map(d => d.players));
const allDays = [...new Set([...Object.keys(visits), ...days.map(d => d.day)])].sort().reverse().slice(0, 14);
console.log('Poké Hoops per day (UTC). Visitors = browsers that opened the game (free play included); ranked = played the ranked daily.\n');
const showBars = allDays.length >= 2; // one day has nothing to compare against, so its bar is just a block
console.log(`day          visitors  networks  ranked  new  finished${showBars ? '  visitors (bar = share of the busiest day)' : ''}`);
const byDay = Object.fromEntries(days.map(d => [d.day, d]));
const top = Math.max(1, ...allDays.map(day => visits[day]?.visitors ?? 0), peak);
for (const day of allDays) {
  const v = visits[day] ?? { visitors: 0, networks: 0 }, d = byDay[day] ?? { players: 0, new_players: 0, finished: 0 };
  console.log(`${day}  ${String(v.visitors).padStart(8)}  ${String(v.networks).padStart(8)}  ${String(d.players).padStart(6)}  ${String(d.new_players).padStart(3)}  ${String(d.finished).padStart(8)}${showBars ? '  ' + '▇'.repeat(Math.max(1, Math.round(v.visitors / top * 30))) : ''}`);
}
if (!allDays.length) console.log('(no visits yet)');
console.log(`\nLast 7 days: ${t.visitors_7d} visitors, ${t.last_7_days} ranked players.   All-time ranked players: ${t.all_time}   Came back on 2+ days: ${t.came_back}`);
// Where visitors came from (recorded from 2026-10-16): a ?ref= tag on a link we posted, or the site that linked here.
const sources = query(`
  SELECT COALESCE(source, '') AS source, COUNT(*) AS visitors FROM visits
  WHERE day >= '2026-10-16' AND day >= date('now', '-6 days') GROUP BY 1 ORDER BY 2 DESC LIMIT 15`);
if (sources.length) {
  console.log('\nWhere visitors came from, last 7 days (one count per browser per day):');
  const label = s => s === '' ? '(not known: typed it in, an app link, or a site that hides it)'
    : s === 'card' ? 'card  (tapped through from a shared result)' : s === 'free-card' ? 'free-card  (tapped through from a shared free-play team)' : s;
  for (const r of sources) console.log(`  ${String(r.visitors).padStart(5)}  ${label(r.source)}`);
}

// Active users over longer windows, plus calendar months and weeks, in one round trip.
// period(p) groups visits and runs by month (YYYY-MM) or by the Monday that starts the week.
const periodSql = (p, limit) => `
  WITH per AS (SELECT ${p} AS p, visitor_id, COUNT(DISTINCT day) AS days FROM visits GROUP BY 1, 2),
       f AS (SELECT visitor_id, MIN(day) AS day FROM visits GROUP BY visitor_id),
       fp AS (SELECT visitor_id, ${p} AS p FROM f),
       r AS (SELECT ${p} AS p, COUNT(DISTINCT player_id) AS ranked, COUNT(DISTINCT CASE WHEN status = 'done' THEN player_id END) AS finished FROM runs GROUP BY 1)
  SELECT per.p AS period, COUNT(*) AS visitors, SUM(fp.p = per.p) AS new_visitors, SUM(per.days >= 2) AS multi_day,
         MAX(COALESCE(r.ranked, 0)) AS ranked, MAX(COALESCE(r.finished, 0)) AS finished
  FROM per JOIN fp USING (visitor_id) LEFT JOIN r ON r.p = per.p GROUP BY per.p ORDER BY per.p DESC LIMIT ${limit}`;
const [[a], months, weeks, [back]] = queryAll(`
  SELECT (SELECT COUNT(DISTINCT visitor_id) FROM visits WHERE day = date('now')) AS v1,
         (SELECT COUNT(DISTINCT visitor_id) FROM visits WHERE day >= date('now', '-6 days')) AS v7,
         (SELECT COUNT(DISTINCT visitor_id) FROM visits WHERE day >= date('now', '-29 days')) AS v30,
         (SELECT COUNT(*) / 30.0 FROM visits WHERE day >= date('now', '-29 days')) AS avg_daily30,
         (SELECT COUNT(DISTINCT player_id) FROM runs WHERE day = date('now')) AS r1,
         (SELECT COUNT(DISTINCT player_id) FROM runs WHERE day >= date('now', '-6 days')) AS r7,
         (SELECT COUNT(DISTINCT player_id) FROM runs WHERE day >= date('now', '-29 days')) AS r30;
  ${periodSql('substr(day, 1, 7)', 12)};
  ${periodSql("date(day, 'weekday 0', '-6 days')", 8)};
  WITH f AS (SELECT visitor_id, MIN(day) AS first_day FROM visits GROUP BY visitor_id)
  SELECT COUNT(*) AS cohort,
         SUM(EXISTS (SELECT 1 FROM visits v WHERE v.visitor_id = f.visitor_id AND v.day > f.first_day AND v.day <= date(f.first_day, '+7 days'))) AS back_7d,
         SUM(EXISTS (SELECT 1 FROM visits v WHERE v.visitor_id = f.visitor_id AND v.day > f.first_day)) AS back_ever,
         SUM(EXISTS (SELECT 1 FROM runs r WHERE r.player_id = f.visitor_id)) AS played_ranked
  FROM f WHERE f.first_day <= date('now', '-8 days')`);

const pct = (n, d) => d ? `${Math.round(n / d * 100)}%` : '-';
console.log(`
Active users (visitors / ranked players):
  today (UTC)    ${String(a.v1).padStart(5)} / ${a.r1}
  last 7 days    ${String(a.v7).padStart(5)} / ${a.r7}
  last 30 days   ${String(a.v30).padStart(5)} / ${a.r30}
  An average day in the last 30 had ${a.avg_daily30.toFixed(1)} visitors, ${pct(a.avg_daily30, a.v30)} of the 30-day total (higher = people come back more).`);
const table = (title, label, rows) => {
  console.log(`\n${title}\n${label.padEnd(10)}  visitors  new  2+ days  ranked  finished`);
  for (const r of rows) console.log(`${r.period.padEnd(10)}  ${String(r.visitors).padStart(8)}  ${String(r.new_visitors).padStart(3)}  ${String(r.multi_day).padStart(7)}  ${String(r.ranked).padStart(6)}  ${String(r.finished).padStart(8)}`);
};
table('By month (the current month is partial):', 'month', months);
table('By week, Monday to Sunday (the current week is partial):', 'week of', weeks);
console.log(`
Did first-time visitors come back? (browsers first seen 8+ days ago, so each had a full week to return)
  ${back.cohort} first-time visitors: ${back.back_7d} (${pct(back.back_7d, back.cohort)}) came back within 7 days, ${back.back_ever} (${pct(back.back_ever, back.cohort)}) ever came back, ${back.played_ranked} (${pct(back.played_ranked, back.cohort)}) ever played a ranked daily.`);

console.log(`
visitors  = different browsers that opened the game (phone + laptop = 2; a private window = new)
networks  = different internet connections they came from (a home Wi-Fi = 1; carriers can share one across many phones)
ranked    = players who started the ranked daily        new = first ranked day ever
finished  = ranked players who locked their lineup and played the playoffs (month/week: at least once)
new       = (month/week tables) browsers whose first visit ever was in that month/week
2+ days   = browsers that opened the game on at least two different days of that month/week
A browser is not a person: clearing site data, a private window or a second device counts again, so
'came back' undercounts real returning players. Before 2026-10-17 Google's crawler also counted as visitors.
Days are UTC; a new day starts at 5 pm Pacific (summer) / 4 pm (winter). Visits are counted from 2026-10-13.`);
