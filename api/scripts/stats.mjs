// Daily players from the production database. Usage (from api/): npm run stats
// Counts ranked players only: free play never touches the server.
import { execFileSync } from 'node:child_process';

function query(sql, tries = 3) {
  let out;
  try {
    out = execFileSync('./node_modules/.bin/wrangler',
      ['d1', 'execute', 'poke-hoops', '--remote', '--json', '--command', sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    // "fetch failed" is Wrangler timing out on a slow network (connections sometimes take 5-20 s on shared Wi-Fi), so try again
    if (tries > 1 && /fetch failed/.test(e.stdout ?? '')) { console.error('Network hiccup reaching Cloudflare, retrying...'); return query(sql, tries - 1); }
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
  return JSON.parse(out)[0].results;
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
console.log(`
visitors  = different browsers that opened the game (phone + laptop = 2; a private window = new)
networks  = different internet connections they came from (a home Wi-Fi = 1; carriers can share one across many phones)
ranked    = players who started the ranked daily        new = first ranked day ever
finished  = ranked players who locked their lineup and played the playoffs
Days are UTC; a new day starts at 5 pm Pacific (summer) / 4 pm (winter). Visits are counted from 2026-10-13.`);
