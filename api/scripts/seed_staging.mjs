// Fills the STAGING leaderboard (dev.pokehoops.net) with fake finished ranked runs, so the board has
// teams to show. Never touches production: the database name and --env staging are fixed below.
// Scores come from the server's own rules (src/rules.ts), so every fake team has the score it would really get.
//
// Usage (from api/):
//   node scripts/seed_staging.mjs              yesterday, today and the next 20 days, 12 teams a day (the home
//                                              screen shows yesterday's #1)
//   node scripts/seed_staging.mjs --days 7 --teams 20
//   node scripts/seed_staging.mjs --clear      remove every fake player and run
// Re-running replaces the fake runs on the seeded days; real runs are never touched.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { POS, rating, teamPower } from '../src/rules.ts';

const DB = 'poke-hoops-staging';
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? Number(process.argv[i + 1]) : fallback; };
const DAYS = arg('--days', 21), TEAMS = arg('--teams', 12), CLEAR = process.argv.includes('--clear');

// Fake ids all start with 5eed0000-, so they can be found and deleted without touching real players.
const FAKE = '5eed0000-';
const fakeId = n => `${FAKE}0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const sql = v => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

const MONS = JSON.parse(readFileSync(new URL('../../data/pokemon.json', import.meta.url), 'utf8')).mons;
const pick = list => list[Math.floor(Math.random() * list.length)];
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

// the best of the 120 ways to put five Pokémon at the five positions
function bestAssign(five) {
  let best = null, bestSum = -1;
  const go = (arr, l) => {
    if (l === arr.length) { const s = arr.reduce((a, m, i) => a + rating(m, POS[i]), 0); if (s > bestSum) { bestSum = s; best = arr.slice(); } return; }
    for (let i = l; i < arr.length; i++) { [arr[l], arr[i]] = [arr[i], arr[l]]; go(arr, l + 1); [arr[l], arr[i]] = [arr[i], arr[l]]; }
  };
  go(five.slice(), 0);
  return best;
}
// a team whose score lands near the target: start random, keep any swap that moves it closer
function teamNear(target) {
  const start = [];
  while (start.length < 5) { const m = pick(MONS); if (!start.includes(m)) start.push(m); }
  let lineup = bestAssign(start), score = teamPower(lineup);
  for (let k = 0; k < 400 && Math.abs(score - target) > 0.4; k++) {
    const next = lineup.slice(); const m = pick(MONS);
    if (next.includes(m)) continue;
    next[Math.floor(Math.random() * 5)] = m;
    const arranged = bestAssign(next), s = teamPower(arranged);
    if (Math.abs(s - target) < Math.abs(score - target)) { lineup = arranged; score = s; }
  }
  return { lineup, score };
}

const NAMES = ['Surrey Starters', 'Cerulean Splash', 'Route 1 Runners', 'Lavender Ghosts', 'Pallet Town Ballers', 'Saffron Psychics',
  'Team Rocket Rejects', 'Snorlax Screens', 'Fast Break Pikas', 'Mt. Moon Miners', 'Vermilion Volts', 'Celadon Leafs',
  'Elite Four Hoopers', 'Pewter Bricks', 'Dragonite Dunks', 'Victory Road', 'Safari Zone', 'Cinnabar Heat'];

const dayOf = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const statements = [`DELETE FROM runs WHERE player_id LIKE '${FAKE}%'${CLEAR ? '' : ' AND day >= ' + sql(dayOf(-1))};`];
if (CLEAR) statements.push(`DELETE FROM players WHERE id LIKE '${FAKE}%';`);
else {
  // a pool of 40 fake players, so some come back on several days (like real ones)
  const players = Array.from({ length: 40 }, (_, i) => fakeId(i + 1));
  statements.push(`INSERT OR IGNORE INTO players (id) VALUES ${players.map(p => `(${sql(p)})`).join(', ')};`);
  let runN = 0;
  for (let d = -1; d < DAYS; d++) {
    const day = dayOf(d);
    const today = players.slice().sort(() => Math.random() - 0.5).slice(0, TEAMS);
    for (const player of today) {
      // real ranked scores so far cluster around 80; a few great and a few weak teams
      const { lineup, score } = teamNear(Math.max(65, Math.min(93, 80 + gauss() * 5)));
      const at = `${day} ${String(Math.floor(Math.random() * 24)).padStart(2, '0')}:${String(Math.floor(Math.random() * 60)).padStart(2, '0')}:00`;
      statements.push(`INSERT INTO runs (id, player_id, day, status, pg_id, sg_id, sf_id, pf_id, c_id, rating, team_name, ip_hash, created_at, finished_at) VALUES (${[
        fakeId(1000000 + (d + 1) * 1000 + ++runN), player, day, 'done', ...lineup.map(m => m.id), score,
        Math.random() < 0.6 ? pick(NAMES) : null, 'seed', at, at].map(sql).join(', ')});`);
    }
  }
}

const file = join(mkdtempSync(join(tmpdir(), 'seed-')), 'seed.sql');
writeFileSync(file, statements.join('\n') + '\n');
console.log(CLEAR ? 'Removing every fake player and run from staging.' : `Seeding ${DAYS} days x ${TEAMS} teams into ${DB} (staging).`);
execFileSync('npx', ['wrangler', 'd1', 'execute', DB, '--remote', '--env', 'staging', '--file', file], { stdio: 'inherit' });
