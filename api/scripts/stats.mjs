// Daily players from the production database. Usage (from api/): npm run stats
// Counts ranked players only: free play never touches the server.
import { execFileSync } from 'node:child_process';

const query = sql => JSON.parse(execFileSync('./node_modules/.bin/wrangler',
  ['d1', 'execute', 'poke-hoops', '--remote', '--json', '--command', sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))[0].results;

const days = query(`
  WITH first AS (SELECT player_id, MIN(day) AS first_day FROM runs GROUP BY player_id)
  SELECT r.day,
         COUNT(DISTINCT r.player_id) AS players,
         SUM(r.status = 'done') AS finished,
         (SELECT COUNT(*) FROM first f WHERE f.first_day = r.day) AS new_players
  FROM runs r GROUP BY r.day ORDER BY r.day DESC LIMIT 14`);
const [t] = query(`
  SELECT (SELECT COUNT(DISTINCT player_id) FROM runs) AS all_time,
         (SELECT COUNT(DISTINCT player_id) FROM runs WHERE day >= date('now', '-6 days')) AS last_7_days,
         (SELECT COUNT(*) FROM (SELECT player_id FROM runs GROUP BY player_id HAVING COUNT(DISTINCT day) >= 2)) AS came_back`);

const peak = Math.max(1, ...days.map(d => d.players));
console.log('Poké Hoops: ranked players per day (UTC). Free play is not counted.\n');
console.log('day          players  new  finished');
for (const d of days) {
  console.log(`${d.day}  ${String(d.players).padStart(7)}  ${String(d.new_players).padStart(3)}  ${String(d.finished).padStart(8)}  ${'█'.repeat(Math.round(d.players / peak * 30))}`);
}
if (!days.length) console.log('(no ranked runs yet)');
console.log(`\nActive in the last 7 days: ${t.last_7_days}   All-time players: ${t.all_time}   Came back on 2+ days: ${t.came_back}`);
