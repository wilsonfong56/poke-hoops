// Difficulty check: auto-plays free-play runs with two drafting bots and reports how often each wins
// the title, plus how often legendaries appear. Usage: node tests/balance.cjs [runs]  (needs jsdom)
const { JSDOM } = require('jsdom');
const fs = require('fs');
const html = fs.readFileSync(require('path').join(__dirname, '../dist/poke-hoops.html'), 'utf8');
const N = +process.argv[2] || 300;
const dom = new JSDOM(html, { runScripts: 'dangerously', beforeParse(w) { w.scrollTo = () => {}; w.matchMedia = () => ({ matches: true }); } });
const out = dom.window.eval(`(() => {
  const draft = strat => {
    const picks = [];
    for (let r = 0; r < 5; r++) {
      const g = Math.floor(Math.random() * 9) + 1;
      const ro = sample(MONS.filter(m => m.gen === g), 6, new Set(picks.map(m => m.id)));
      picks.push(strat === 'best' ? ro.reduce((a, b) => b.best > a.best ? b : a) : ro[Math.floor(Math.random() * ro.length)]);
    }
    return bestAssign(picks);
  };
  const run = lineup => {
    S = { lineup, results: [] };
    for (let round = 0; round < 4; round++) {
      const opp = makeOpp(round), need = Math.ceil(ROUNDS[round].bo / 2);
      let w = 0, l = 0;
      while (w < need && l < need) playGame(lineup, opp.lineup).win ? w++ : l++;
      if (l === need) return ROUNDS[round].key;
    }
    return 'Champions';
  };
  const res = {};
  for (const strat of ['best', 'random']) {
    const tally = {}; let pw = 0, legs = 0;
    for (let i = 0; i < ${N}; i++) { const L = draft(strat); pw += teamPower(L); legs += L.some(m => m.leg); const r = run(L); tally[r] = (tally[r] || 0) + 1; }
    res[strat] = { avgPower: (pw / ${N}).toFixed(1), titleRate: ((tally.Champions || 0) / ${N} * 100).toFixed(0) + '%', draftsWithLegendary: (legs / ${N} * 100).toFixed(0) + '%', exits: tally };
  }
  let spins = 0, withLeg = 0;
  for (let i = 0; i < 20000; i++) { const g = Math.floor(Math.random() * 9) + 1; spins++; if (sample(MONS.filter(m => m.gen === g), 6, new Set()).some(m => m.leg)) withLeg++; }
  res.legendarySpins = '1 in ' + Math.round(spins / withLeg);
  return JSON.stringify(res, null, 1);
})()`);
console.log(out);
