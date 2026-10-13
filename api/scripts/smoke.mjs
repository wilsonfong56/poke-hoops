// End-to-end check against a running API: plays real runs and tries every cheat we guard against.
// Usage: npm run dev (in another terminal), then: node scripts/smoke.mjs [baseUrl]
const BASE = process.argv[2] ?? 'http://localhost:8787';
let failed = 0;
const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); if (!ok) failed++; };

async function call(path, body) {
  const res = await fetch(BASE + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  return { status: res.status, data: await res.json() };
}

async function playRun({ cheat } = {}) {
  const playerId = crypto.randomUUID();
  const start = await call('/api/runs', { playerId });
  const run = `/api/runs/${start.data.runId}`;
  const picks = [];
  for (let round = 1; round <= 5; round++) {
    let s = await call(`${run}/spin`, { playerId });
    if (round === 1 && cheat === 'probe') {
      const again = await call(`${run}/spin`, { playerId });
      check(JSON.stringify(again.data.offered) === JSON.stringify(s.data.offered), 'repeating a spin returns the same roster, no free reroll');
      const racing = await Promise.all([1, 2, 3].map(() => call(`${run}/spin`, { playerId, reroll: s.data.spinId })));
      check(racing.filter(r => r.status === 200).length === 1, 'three rerolls fired at once spend exactly one');
      s = await call(`${run}/spin`, { playerId });
      check(s.data.rerollsLeft === 2, `rerolls left is 2 after that (got ${s.data.rerollsLeft})`);
      const notOffered = [25, 6, 150, 448, 94].find(id => !s.data.offered.includes(id));
      const bad = await call(`${run}/pick`, { playerId, pokemonId: notOffered });
      check(bad.status === 400, `picking a Pokémon that was not offered is rejected (${bad.status})`);
      const stranger = await call(`${run}/spin`, { playerId: crypto.randomUUID() });
      check(stranger.status === 404, `another player can't touch this run (${stranger.status})`);
    }
    const p = await call(`${run}/pick`, { playerId, pokemonId: s.data.offered[0] });
    check(p.status === 200, `round ${round}: pick accepted`);
    picks.push(s.data.offered[0]);
  }
  if (cheat === 'probe') {
    const sixth = await call(`${run}/spin`, { playerId });
    check(sixth.status === 409, `no sixth spin after five picks (${sixth.status})`);
    const fake = await call(`${run}/submit`, { playerId, lineup: { PG: 150, SG: 384, SF: 493, PF: 249, C: 250 } });
    check(fake.status === 400, `submitting legendaries you never drafted is rejected (${fake.status})`);
    const withScore = await call(`${run}/submit`, { playerId, rating: 999, lineup: Object.fromEntries(['PG', 'SG', 'SF', 'PF', 'C'].map((k, i) => [k, picks[i]])) });
    check(withScore.status === 200 && withScore.data.rating < 100, `a rating sent by the browser is ignored (server scored ${withScore.data.rating})`);
    const twice = await call(`${run}/submit`, { playerId, lineup: Object.fromEntries(['PG', 'SG', 'SF', 'PF', 'C'].map((k, i) => [k, picks[i]])) });
    check(twice.status === 409, `can't submit the same run twice (${twice.status})`);
    const again = await call('/api/runs', { playerId });
    check(again.status === 409, `one ranked run per player per day (${again.status})`);
    return withScore.data;
  }
  return (await call(`${run}/submit`, { playerId, lineup: Object.fromEntries(['PG', 'SG', 'SF', 'PF', 'C'].map((k, i) => [k, picks[i]])) })).data;
}

const probe = await playRun({ cheat: 'probe' });
console.log(`      cheat-probe run scored ${probe.rating}, rank ${probe.rank}`);
const scores = [];
for (let i = 0; i < 8; i++) scores.push((await playRun()).rating);
const board = await call(`/api/leaderboard?day=${new Date().toISOString().slice(0, 10)}&nocache=${Date.now()}`);
const ratings = board.data.entries.map(e => e.rating);
check(ratings.every((r, i) => i === 0 || r <= ratings[i - 1]), `leaderboard is sorted high to low (${ratings.join(', ')})`);
check(board.data.entries.every((e, i) => i === 0 || e.rating !== board.data.entries[i - 1].rating || e.rank === board.data.entries[i - 1].rank), 'tied ratings share a rank');
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
