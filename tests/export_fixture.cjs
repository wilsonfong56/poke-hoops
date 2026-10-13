// Exports the game's own scoring (from dist/poke-hoops.html) to api/test/game_fixture.json, so the
// server's `npm test` can prove it scores identically. Re-run after changing any rating/ability rule.
// Usage: python3 build.py && node tests/export_fixture.cjs   (needs jsdom)
const { JSDOM } = require('jsdom');
const fs = require('fs'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '../dist/poke-hoops.html'), 'utf8');
const dom = new JSDOM(html, { runScripts: 'dangerously', beforeParse(w) { w.scrollTo = () => {}; w.matchMedia = () => ({ matches: true }); } });
const out = dom.window.eval(`(() => {
  const ratings = MONS.map(m => [m.id, POS.map(p => m.r[p])]);
  let s = 12345; const r = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const lineups = [];
  for (let i = 0; i < 1000; i++) {
    const L = []; while (L.length < 5) { const m = MONS[Math.floor(r() * MONS.length)]; if (!L.includes(m)) L.push(m); }
    lineups.push({ ids: L.map(m => m.id), ovr: teamOvr(L), chem: chemistry(L).total, power: teamPower(L) });
  }
  return JSON.stringify({ ratings, lineups });
})()`);
fs.writeFileSync(path.join(__dirname, '../api/test/game_fixture.json'), out);
console.log('wrote api/test/game_fixture.json');
