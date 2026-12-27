// Exports the game's own scoring and playoffs (from dist/index.html) to api/test/game_fixture.json, so the
// server's `npm test` can prove it scores and plays the playoffs identically. Re-run after changing any rating,
// ability or simulation rule.
// Usage: python3 build.py && node tests/export_fixture.cjs   (needs jsdom)
const { JSDOM } = require('jsdom');
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const html = fs.readFileSync(path.join(__dirname, '../dist/index.html'), 'utf8');
const dom = new JSDOM(html, { runScripts: 'dangerously', beforeParse(w) { w.scrollTo = () => {}; w.matchMedia = () => ({ matches: true }); } });
const out = JSON.parse(dom.window.eval(`(() => {
  const ratings = MONS.map(m => [m.id, POS.map(p => m.r[p])]);
  let s = 12345; const r = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const randomFive = () => { const L = []; while (L.length < 5) { const m = MONS[Math.floor(r() * MONS.length)]; if (!L.includes(m)) L.push(m); } return L; };
  const lineups = [];
  for (let i = 0; i < 1000; i++) {
    const L = randomFive();
    lineups.push({ ids: L.map(m => m.id), ovr: teamOvr(L), chem: chemistry(L).total, power: teamPower(L) });
  }
  /* playoffs: random fives, and the best five of 40 random ones so deep runs (and titles) are covered too */
  const playoffs = [];
  for (let i = 0; i < 400; i++) {
    let L = randomFive();
    if (i % 2) for (let k = 0; k < 40; k++) { const c = bestAssign(randomFive()); if (teamPower(c) > teamPower(L)) L = c; }
    const seed = Math.floor(r() * 4294967296);
    playoffs.push({ ids: L.map(m => m.id), seed, rounds: packPlayoffs(simulatePlayoffs(L, seed)) });
  }
  return JSON.stringify({ ratings, lineups, playoffs });
})()`));
/* the first 20 runs in full (readable when a test fails), the rest as a hash of their JSON to keep the file small */
const sha = v => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);
out.playoffs = out.playoffs.map((p, i) => i < 20 ? p : { ids: p.ids, seed: p.seed, rounds: p.rounds.length, sha: sha(p.rounds) });
fs.writeFileSync(path.join(__dirname, '../api/test/game_fixture.json'), JSON.stringify(out));
const deep = out.playoffs.filter(p => (Array.isArray(p.rounds) ? p.rounds.length : p.rounds) === 5).length;
console.log(`wrote api/test/game_fixture.json (${out.playoffs.length} playoff runs, ${deep} reach the Finals)`);
