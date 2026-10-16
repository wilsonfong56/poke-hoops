// Difficulty check: auto-plays free-play runs with three drafting bots and reports how often each wins every
// series and the title, plus how often legendaries appear. Bots draft each pick straight into an open position,
// like players do (positions are locked in the draft). Usage: node tests/balance.cjs [runs]  (needs jsdom)
//   rerolls: takes the best rating at any open position; rerolls (Pokémon first, then generation) when that's under 80
//   best:    the same, but never rerolls
//   random:  a random Pokémon at a random open position
const { JSDOM } = require('jsdom');
const fs = require('fs');
const html = fs.readFileSync(require('path').join(__dirname, '../dist/index.html'), 'utf8');
const N = +process.argv[2] || 300;
const dom = new JSDOM(html, { runScripts: 'dangerously', beforeParse(w) { w.scrollTo = () => {}; w.matchMedia = () => ({ matches: true }); } });
const out = dom.window.eval(`(() => {
  const bestOpen = (roster, slots) => {
    let b = null;
    for (const m of roster) POS.forEach((p, j) => { if (!slots[j] && (!b || m.r[p] > b.v)) b = { m, j, v: m.r[p] }; });
    return b;
  };
  const draft = strat => {
    const slots = [null, null, null, null, null], left = { ...REROLLS };
    for (let r = 0; r < 5; r++) {
      let g = Math.floor(Math.random() * 9) + 1;
      const thrown = [], used = () => new Set([...slots.filter(Boolean), ...thrown].map(m => m.id));
      let roster = sample(MONS.filter(m => m.gen === g), 6, used());
      while (strat === 'rerolls' && bestOpen(roster, slots).v < 80 && (left.mons || left.gen)) {
        thrown.push(...roster);
        if (left.mons) left.mons--; else { left.gen--; g = Math.floor(Math.random() * 9) + 1; }
        roster = sample(MONS.filter(m => m.gen === g), 6, used());
      }
      if (strat === 'random') {
        const open = POS.map((p, j) => j).filter(j => !slots[j]);
        slots[open[Math.floor(Math.random() * open.length)]] = roster[Math.floor(Math.random() * roster.length)];
      } else { const b = bestOpen(roster, slots); slots[b.j] = b.m; }
    }
    return slots;
  };
  const res = {};
  for (const strat of ['rerolls', 'best', 'random']) {
    const reached = ROUNDS.map(() => 0), won = ROUNDS.map(() => 0); let pw = 0, legs = 0, perfect = 0;
    for (let i = 0; i < ${N}; i++) {
      const L = draft(strat); pw += teamPower(L); legs += L.some(m => m.leg);
      S = { lineup: L, results: [] };
      let lost = 0, champ = false;
      for (let round = 0; round < ROUNDS.length; round++) {
        reached[round]++;
        const opp = makeOpp(round), need = Math.ceil(ROUNDS[round].bo / 2);
        let w = 0, l = 0;
        while (w < need && l < need) playGame(L, opp.lineup).win ? w++ : l++;
        lost += l;
        if (l === need) break;
        won[round]++;
        champ = round === ROUNDS.length - 1;
      }
      if (champ && !lost) perfect++;
    }
    res[strat] = {
      avgOvr: (pw / ${N}).toFixed(1),
      seriesWon: ROUNDS.map((R, r) => R.key + ' ' + (reached[r] ? (won[r] / reached[r] * 100).toFixed(0) : '-') + '%').join(', '),
      titleRate: (won[ROUNDS.length - 1] / ${N} * 100).toFixed(0) + '%',
      perfectRun: (perfect / ${N} * 100).toFixed(1) + '% (title without losing a game)',
      draftsWithLegendary: (legs / ${N} * 100).toFixed(0) + '%',
    };
  }
  let spins = 0, withLeg = 0;
  for (let i = 0; i < 20000; i++) { const g = Math.floor(Math.random() * 9) + 1; spins++; if (sample(MONS.filter(m => m.gen === g), 6, new Set()).some(m => m.leg)) withLeg++; }
  res.legendarySpins = '1 in ' + Math.round(spins / withLeg);
  return JSON.stringify(res, null, 1);
})()`);
console.log(out);
