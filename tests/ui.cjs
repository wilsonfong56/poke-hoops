const { JSDOM } = require('jsdom');
const fs = require('fs');
const base = fs.readFileSync(require('path').join(__dirname, '../dist/index.html'), 'utf8');
// SITE: where the page is served from (default: python http.server + separate local API on :8787).
const SITE = process.env.SITE || 'http://localhost:8000/';
let failed = 0; const check = (ok, l) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${l}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
function page(playerId, api, path = '') {
  const html = api ? base.replace(/const API = "[^"]*";/, `const API = ${JSON.stringify(api)};`) : base;
  const errors = [];
  const dom = new JSDOM(html, { url: new URL(path, SITE).href, runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) {
    w.scrollTo = () => {}; w.matchMedia = () => ({ matches: true });
    // Like a browser: resolve relative URLs against the page and send the page's Origin on requests.
    w.fetch = (u, o = {}) => fetch(new URL(u, SITE), { ...o, headers: { ...(o.headers || {}), Origin: new URL(SITE).origin } });
    w.localStorage.setItem('ph:player', JSON.stringify(playerId));
    w.addEventListener('error', e => errors.push(e.message));
  } });
  const w = dom.window, $ = s => w.document.querySelector(s), $$ = s => [...w.document.querySelectorAll(s)];
  const click = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  const until = async (fn, label) => { for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await sleep(25); } throw new Error('timed out waiting for ' + label); };
  const msg = () => $('#msg').hidden ? '' : $('#msg').textContent;
  return { w, $, $$, click, until, msg, errors };
}
async function draftRounds(p, n, { reroll } = {}) {
  for (let i = 0; i < n; i++) {
    const before = p.$$('.slot.filled').length;
    p.click(await p.until(() => p.$('#spin'), 'spin button'));
    await p.until(() => p.$$('.pcard').length, 'roster');
    if (reroll && i === 0) {
      const names = () => p.$$('.pcard .nm').map(e => e.textContent);
      const first = names(), gen = p.$('#reel .g').textContent;
      p.click(p.$('#reroll-mons'));
      await p.until(() => p.$$('.pcard').length && names().join() !== first.join(), 'Pokémon reroll');
      check(p.$('#reel .g').textContent === gen && !names().some(n => first.includes(n)), `a Pokémon reroll keeps Gen ${gen} and shows ${names().length} new Pokémon`);
      check(p.$('#reroll-gen').textContent.includes('1 left') && p.$('#reroll-mons').textContent.includes('1 left'), `Pokémon reroll spent: buttons show 1 and 1 left (${p.$('#reroll-mons').textContent})`);
      const second = names();
      p.click(p.$('#reroll-gen'));
      await p.until(() => p.$$('.pcard').length && names().join() !== second.join(), 'generation reroll');
      check(p.$('#reroll-gen').disabled && !p.$('#reroll-mons').disabled, 'generation reroll spent: its button is disabled, the Pokémon reroll is not');
    }
    p.click(p.$('.pcard .pick-pos button:not([disabled])'));
    await p.until(() => p.$$('.slot.filled').length === before + 1 || p.$('.matrix'), 'pick to land');
  }
}
(async () => {
  // where a visit came from: a ?ref= tag is sent with the day's visit, then taken out of the address bar
  {
    const sent = [];
    const dom = new JSDOM(base, { url: new URL('?ref=Reddit&x=1', SITE).href, runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) {
      w.scrollTo = () => {}; w.matchMedia = () => ({ matches: true });
      w.fetch = (u, o = {}) => { sent.push([String(u), o.body]); return Promise.resolve({ ok: true, status: 200, json: async () => ({}) }); };
      w.localStorage.setItem('ph:player', JSON.stringify(crypto.randomUUID())); // older jsdom has no crypto.randomUUID for the page to make one
    } });
    let visit;
    for (let i = 0; i < 120 && !(visit = sent.find(([u]) => u.endsWith('/api/visit'))); i++) await sleep(25);
    check(visit && JSON.parse(visit[1]).source === 'reddit', `a ?ref= tag is sent as the visit's source (${visit ? visit[1] : JSON.stringify(sent)})`);
    check(dom.window.location.search === '?x=1', `the ref tag is removed from the address bar, other parameters kept (${dom.window.location.search})`);
  }
  // 0. home screen and the how-to-play guide
  {
    const p0 = page(crypto.randomUUID());
    const labels = p0.$$('.lineup .num').map(e => e.textContent).join(',');
    check(labels === 'PG,SG,SF,PF,C', `home lineup is labelled by position (${labels})`);
    p0.click(p0.$('#help-btn'));
    const dlg = p0.$('#help');
    const txt = dlg.textContent;
    check(dlg.open || dlg.hasAttribute('open'), 'How to play opens the guide');
    check(['Draft', 'Positions', 'Playoffs', 'Ranked daily', 'Apex', 'Fortress', 'best of 7', 'generation reroll', 'Pokémon rerolls'].every(t => txt.includes(t)), 'the guide covers draft, positions, playoffs, ranked and every ability');
    p0.click(p0.$('#help-close'));
    check(!(dlg.open || dlg.hasAttribute('open')), 'Close shuts the guide');
    check(!p0.errors.length, `no script errors on the home screen or guide (${p0.errors.join('; ')})`);
    // every pairing of type combinations gives a finite type edge (immunities used to give Infinity)
    const badEdges = p0.w.eval(`(() => { const reps = Object.values(Object.fromEntries(MONS.map(m => [m.types.join('/'), m]))); let bad = 0;
      for (const a of reps) for (const b of reps) if (!Number.isFinite(edge(a, b))) bad++; return bad + ' of ' + reps.length ** 2; })()`);
    check(badEdges.startsWith('0 of'), `every type matchup has a finite edge (non-finite: ${badEdges})`);
    // home lineup: yesterday's #1 team, with a caption (stub the server's answer)
    const champ = ['Raichu', 'Charizard', 'Lucario', 'Snorlax', 'Wailord'].map(n => p0.w.eval('MONS').find(m => m.name === n));
    p0.w.eval(`api = async () => ({ entries: [{ rank: 1, rating: 91.3, team_name: 'Yesterday Kings', ${['pg', 'sg', 'sf', 'pf', 'c'].map((k, i) => `${k}_id: ${champ[i].id}`).join(', ')} }] }); localStorage.removeItem('ph:showcase'); home();`);
    await p0.until(() => !p0.$('#showcase-cap').hidden, 'showcase caption');
    const shown = p0.$$('#showcase img').map(i => i.alt).join(',');
    check(shown === champ.map(m => m.name).join(',') && p0.$('#showcase-cap').textContent.includes("Yesterday's #1: Yesterday Kings · 91.3 OVR"), `the home lineup is yesterday's #1 team (${shown})`);
    p0.w.eval(`api = async () => { throw new Error('down'); }; localStorage.removeItem('ph:showcase'); home();`);
    await new Promise(r => setTimeout(r, 50));
    check(p0.$$('#showcase img').map(i => i.alt)[0] === 'Greninja' && p0.$('#showcase-cap').hidden, 'with no data for yesterday, the home lineup falls back to the fixed five with no caption');
  }
  // 1. full ranked run
  const me = crypto.randomUUID();
  let p = page(me);
  p.click(p.$('#daily'));
  await p.until(() => p.$('#spin'), 'draft screen');
  check(p.$('#chips').textContent.includes('Ranked daily'), 'daily starts as a ranked run');
  await draftRounds(p, 5, { reroll: true });
  await p.until(() => p.$('.matrix'), 'roles screen');
  check(p.$$('.matrix .cell.on').length === 5 && !p.$('#auto') && !p.$('.matrix button'), 'positions are locked after the draft: no Auto-assign and no swapping');
  // Find OVR by its label: an Abilities value is inserted before it when the draft has a Pressure legendary.
  const shownPower = p.$$('.teambar > div').find(d => d.querySelector('.k')?.textContent === 'OVR').querySelector('.v').textContent;
  // a bad team name is caught before anything is sent; then pick a real one
  const nameBox = p.$('#team-name');
  nameBox.value = '<b>hi</b>'; nameBox.dispatchEvent(new p.w.Event('input', { bubbles: true }));
  p.click(p.$('#go'));
  check(!!p.$('.matrix') && p.msg().includes('Team names can be'), 'a team name with odd characters is caught on the page');
  const teamName = `UI Squad ${String(Date.now()).slice(-4)}`;
  p.$('#team-name').value = teamName; p.$('#team-name').dispatchEvent(new p.w.Event('input', { bubbles: true }));
  p.click(p.$('#go'));
  await p.until(() => p.$('.ladder'), 'playoffs');
  check(p.$('.side h3').textContent === teamName, `the playoffs show your team name (${p.$('.side h3').textContent})`);
  const mon = p.$('.side [data-mon]');
  p.click(mon);
  check(!p.$('.moncard').hidden && p.$('.moncard').textContent.includes('Speed') && p.$('.moncard').textContent.includes('PG'), 'tapping a Pokémon opens its profile card with stats and position ratings');
  const playing = [...p.$$('.side')[0].querySelectorAll('[data-mon]')].map(el => { p.click(el); return p.$('.moncard .mc-pos .on span')?.textContent; });
  check(playing.join() === 'PG,SG,SF,PF,C', `each profile card highlights the position that Pokémon plays (${playing.join()})`);
  p.click(p.$('.phase-head h2'));
  check(p.$('.moncard').hidden, 'tapping elsewhere closes the profile card');
  p.click(p.$('#play1'));
  await p.until(() => p.$('.pbp-final.show'), 'play-by-play');
  const plays = p.$$('.play.show');
  const final = p.$('.pbp-final').textContent, game1 = p.$('.game .sc')?.textContent;
  check(plays.length === 4 && plays.every(e => e.classList.contains('us') || e.classList.contains('them')) && /Game (won|lost) \d+–\d+/.test(final),
    `Tip off plays the game out move by move (${plays.length} plays, "${final}")`);
  check(!!game1 && final.endsWith(game1) && final.includes(p.$('.game').classList.contains('w') ? 'won' : 'lost'), `the play-by-play ends on the same score as the game log (${game1})`);
  for (let k = 0; k < 10 && !p.$('.banner'); k++) { if (p.$('#simall')) p.click(p.$('#simall')); const nx = p.$('#next'); if (nx) p.click(nx); await sleep(10); }
  const banner = p.$('.banner').textContent;
  check(/Daily rank #\d+ · OVR [\d.]+/.test(banner), `results show the server's rank and score (${banner.match(/Daily rank.*/)?.[0]})`);
  // a ranked run's playoffs are the server's: the series on the page are the games the server saved for this run
  const seriesShown = p.w.eval('JSON.stringify(S.results.map(r => [r.w, r.l]))');
  const saved = await (await fetch(new URL(`${p.w.eval('API')}/api/share/${p.w.eval('S.ranked.runId')}/playoffs`, SITE))).json();
  const seriesSaved = JSON.stringify((saved.playoffs || []).map(r => [r.games.filter(g => g[0]).length, r.games.filter(g => !g[0]).length]));
  check(seriesShown === seriesSaved, `the bracket shows the playoffs the server played (${seriesShown})`);
  check(banner.includes(`OVR ${shownPower}`), `server score matches the OVR shown while setting positions (${shownPower})`);
  check(/#\d+ on today's Poké Hoops daily/.test(p.$('#share').textContent) && p.$('#share').textContent.includes(teamName), 'share text includes the ranked result and team name');
  const runLink = new RegExp(`${p.w.location.origin}/s/[0-9a-f-]{36}$`);
  check(runLink.test(p.$('#share').textContent.trim()), `share text ends with the link to this run's own page (${p.$('#share').textContent.trim().split('\n').pop()})`);
  check(/^I'm #\d+ on today's Poké Hoops daily with a team OVR of [\d.]+\. Think you can draft a better five\?/.test(p.$('#share').textContent), `share text opens with the ranked dare (${p.$('#share').textContent.split('\n')[0]})`);
  let shared = null;
  Object.defineProperty(p.w.navigator, 'share', { value: d => { shared = d; return Promise.resolve(); }, configurable: true });
  p.click(p.$('#shareit'));
  check(shared && runLink.test(shared.url) && shared.text === p.$('#share').textContent.split('\n')[0], `Share opens the share sheet with the dare and the link (${shared && shared.url})`);
  p.click(p.$('#toboard'));
  await p.until(() => !p.$('#lbody').textContent.includes('Loading'), 'leaderboard');
  check(!!p.$('.lb'), `leaderboard lists today's teams (${p.$$('.lb-row').length} rows)`);
  check((!!p.$('.lb-row.me') && p.$('.lb-row.me .lb-name').textContent.includes(teamName)) || p.$('#lbody').textContent.includes('will show up within 30 seconds'), 'your own team is highlighted with its name, or flagged as arriving within 30s (edge cache)');
  check(p.$$('.lb-row').every(r => r.querySelector('.lb-name').textContent.trim().length > 0) && p.$$('.lb-row .monbtn').length === p.$$('.lb-row').length * 5, 'every leaderboard team has a name and five tappable Pokémon');
  const lists = p.$$('#lbody ol.lb'), board = lists[lists.length - 1];
  check(!p.$('#lbody').textContent.includes('Teams today') && p.$('#lbody').textContent.includes('OVR') && !/Power/.test(p.$('#lbody').textContent), 'the board says OVR, not Power, and does not show how many teams played');
  check(lists.length === 1 || (lists.length === 2 && lists[0].querySelectorAll('.lb-row.me').length === 1 && /^\d+$/.test(lists[0].querySelector('.lb-rank').textContent)), `your team is pinned above the board with its rank (#${lists.length === 2 ? lists[0].querySelector('.lb-rank').textContent : 'not in yet'})`);
  const shown = board.querySelectorAll('.lb-row').length;
  check(shown <= 5 && (!p.$('#lb-more') || shown === 5), `the board shows the top 5 by default (${shown} rows)`);
  if (p.$('#lb-more')) {
    p.click(p.$('#lb-more'));
    const all = p.$$('#lbody ol.lb'); const n = all[all.length - 1].querySelectorAll('.lb-row').length;
    check(n > 5 && p.$('#lb-more').textContent.includes('Show less'), `Show all lists every team (${n} rows), and the button switches back`);
    p.click(p.$('#lb-more'));
    const back = p.$$('#lbody ol.lb'); const k = back[back.length - 1].querySelectorAll('.lb-row').length;
    check(k === 5 && p.$('#lb-more').textContent.includes('Show all'), `Show less collapses back to the top 5 (${k} rows)`);
  }
  const pressed = () => p.$('.lb-tabs [aria-pressed="true"]')?.textContent;
  check(pressed() === 'Today', `after a ranked run the board opens on Today (${pressed()})`);
  p.click(p.$('.lb-tabs [data-view="week"]'));
  await p.until(() => pressed() === 'This week' && !p.$('#lbody').textContent.includes('Loading'), 'week board');
  const weekRows = p.$$('#lbody .lb-row');
  check(weekRows.length > 0 && weekRows.every(r => /^(Today|Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/.test(r.querySelector('.lb-day')?.textContent || '')), `This week lists teams with the day each played (${weekRows.length} rows)`);
  check(!!p.$('#lbody .lb-row.me .lb-day') || p.$('#lbody').textContent.includes('will show up within 30 seconds'), 'your run is marked on the week board too');
  p.click(p.$('.lb-tabs [data-view="today"]'));
  await p.until(() => pressed() === 'Today' && !p.$('#lbody').textContent.includes('Loading'), 'today board again');
  check(!p.$('#lbody .lb-day'), 'Today shows no day labels');
  check(p.$$('#lbody .lb-row').some(r => /\d+-\d+|Play-In/.test(r.querySelector('.lb-rec')?.textContent || '')), 'leaderboard rows show each run\'s playoff record');
  p.click(p.$('.lb-tabs [data-view="perfect"]'));
  await p.until(() => pressed() === '16-0 club' && !p.$('#lbody').textContent.includes('Loading'), 'the 16-0 club');
  check(p.$$('#lbody .lb-row').every(r => r.querySelector('.lb-rank').textContent === '🏆' && r.querySelector('.lb-rec').textContent.includes('16-0'))
    && (p.$$('#lbody .lb-row').length > 0 || p.$('#lbody').textContent.includes('No ranked run has gone 16-0 yet')), `the 16-0 club tab lists only perfect runs (${p.$$('#lbody .lb-row').length} so far)`);
  p.click(p.$('.lb-tabs [data-view="today"]'));
  await p.until(() => pressed() === 'Today' && !p.$('#lbody').textContent.includes('Loading'), 'today board after the club');
  // after leaving the results, home still shows today's team and can share it
  const runUrl = shared && shared.url;
  p.click(p.$('#home-btn'));
  check(!!p.$('.mydaily') && p.$('.mydaily .lb-name').textContent.includes(teamName) && p.$$('.mydaily .monbtn').length === 5, 'home shows your daily team (name and five Pokémon) after you leave the results');
  const recLine = p.$('.mydaily .lb-rec')?.textContent || '';
  check(/^(🏆 \d+-\d+ · (Champions|Perfect run)|\d+-\d+ · Lost in the .+|Out in the Play-In)$/.test(recLine), `home shows the run's playoff record (${recLine})`);
  const playedBefore = p.w.eval('store.get("stats", {}).played');
  p.click(p.$('#md-watch'));
  await p.until(() => p.$('.ladder'), 'the replay');
  for (let k = 0; k < 10 && !p.$('.banner'); k++) { if (p.$('#simall')) p.click(p.$('#simall')); const nx = p.$('#next'); if (nx) p.click(nx); await sleep(10); }
  check(p.w.eval('JSON.stringify(S.results.map(r => [r.w, r.l]))') === seriesShown && p.w.eval('store.get("stats", {}).played') === playedBefore,
    'Watch the playoffs replays the same games and does not count as another run');
  check(/^I'm #\d+ on today's Poké Hoops daily/.test(p.$('#share').textContent), `a replay's share text is still today's ranked dare (${p.$('#share').textContent.split('\n')[0]})`);
  p.click(p.$('#home-btn'));
  await p.until(() => /^\d+$/.test(p.$('#md-rank').textContent), 'daily rank on home');
  const mdText = p.$('#md-text').textContent;
  check(mdText.trim().endsWith(runUrl) && mdText.includes('MVP:') && /🟩|🟥/.test(mdText) && mdText.startsWith(`I'm #${p.$('#md-rank').textContent} on today's`), `home's copy text has the live rank, the bracket and this run's link (${mdText.split('\n')[0]})`);
  shared = null;
  p.click(p.$('#md-share'));
  check(shared && shared.url === runUrl, `home's Share sends this run's link (${shared && shared.url})`);
  check(p.$('.mydaily a.btn').getAttribute('href') === new URL(runUrl).pathname, 'home links to this run\'s result card');
  // your ranked history: the streak on home, and Your runs with this run, its record and its result card
  await p.until(() => !p.$('#streak').hidden && !p.$('#mine').hidden, 'streak line and the Your runs button');
  check(/1-day.* ranked streak/.test(p.$('#streak').textContent), `home shows the ranked streak (${p.$('#streak').textContent})`);
  p.click(p.$('#mine'));
  await p.until(() => p.$$('#rbody .lb-row').length, 'your runs');
  const runRow = p.$('#rbody .lb-row');
  check(p.$$('#rbody .lb-row').length === 1 && runRow.querySelector('.lb-name').textContent.includes(teamName) && runRow.querySelector('.lb-rec').textContent === recLine
    && runRow.querySelector('a.btn').getAttribute('href') === new URL(runUrl).pathname && !!runRow.querySelector('[data-watch]'),
    `Your runs lists today's run with its record, replay and result card (${runRow.querySelector('.lb-name').textContent})`);
  p.click(p.$('#back'));
  check(!p.errors.length, 'no script errors on the ranked path');

  // 2. second ranked attempt the same day
  p = page(me);
  // a fresh browser (no local flag) gets the answer from the server
  p.w.localStorage.removeItem('ph:daily'); p.click(p.$('#home-btn'));
  p.click(p.$('#daily'));
  await p.until(() => p.msg(), 'message');
  check(p.msg().includes('already played'), `server refuses a second run: "${p.msg()}"`);
  check(p.$('#chips').textContent.includes('Leaderboard'), 'and sends you to the leaderboard');
  // a browser with no copy of the team (or one kept before run ids were saved) gets it from the server
  p.w.localStorage.removeItem('ph:lastDaily'); p.click(p.$('#home-btn'));
  await p.until(() => p.$('.mydaily') && /^\d+$/.test(p.$('#md-rank').textContent), 'daily team from the server');
  check(p.$('.mydaily .lb-name').textContent.includes(teamName) && p.$('#md-text').textContent.trim().endsWith(runUrl), `with no local copy, home still shows today's team and its link, from the server (${p.$('.mydaily .lb-name').textContent})`);

  // 3. reload mid-draft resumes the same run
  const other = crypto.randomUUID();
  p = page(other);
  p.click(p.$('#daily'));
  await draftRounds(p, 2);
  const picked = p.$$('.slot.filled .nm').map(e => e.textContent);
  check(p.$$('.slot.filled span:last-child').map(e => e.textContent.split(' ')[0]).join() === 'PG,SG', 'each pick lands in the position it was drafted at');
  p.click(p.$('#spin')); await p.until(() => p.$$('.pcard').length, 'round 3 roster');
  const r3 = p.$$('.pcard .nm').map(e => e.textContent).join();
  p = page(other); // "reload"
  p.click(p.$('#daily'));
  await p.until(() => p.msg(), 'resume message');
  check(p.msg().includes('where you left off'), 'reloading resumes the ranked run');
  check(JSON.stringify(p.$$('.slot.filled .nm').map(e => e.textContent)) === JSON.stringify(picked), `picks survive the reload (${picked.join(', ')})`);
  p.click(p.$('#spin')); await p.until(() => p.$$('.pcard').length, 'round 3 roster again');
  check(p.$$('.pcard')[0].querySelectorAll('.pick-pos button[disabled]').length === 2, 'after the reload, the two filled positions are greyed out on every card');
  check(p.$$('.pcard .nm').map(e => e.textContent).join() === r3, 'round 3 shows the same roster, so reloading is not a free reroll');

  // 4. server down -> unranked, still playable
  p = page(crypto.randomUUID(), 'http://localhost:9');
  p.click(p.$('#daily'));
  await p.until(() => p.msg(), 'fallback message');
  check(p.msg().includes('No ranked run was started') && !!p.$('#play'), `server down: no game starts, you stay home: "${p.msg()}"`);
  p.click(p.$('#daily'));
  await sleep(100);
  check(!p.$('#spin'), 'clicking Ranked daily again still does not start an unranked "daily"');
  p.click(p.$('#home-btn')); p.click(p.$('#lb'));
  check(p.$('.lb-tabs [aria-pressed="true"]')?.textContent === 'This week', 'Leaderboard from home opens on This week');
  await p.until(() => !p.$('#lbody').textContent.includes('Loading'), 'board error');
  check(p.$('#lbody').textContent.includes('Could not reach'), 'leaderboard says the server is unreachable instead of hanging');

  // 5. free play never touches the server
  p = page(crypto.randomUUID(), 'http://localhost:9');
  p.click(p.$('#play')); await draftRounds(p, 5);
  check(!!p.$('.matrix') && !p.msg(), 'free play works with no server and shows no warning');
  p.click(p.$('#go'));
  for (let k = 0; k < 12 && !p.$('.banner'); k++) { if (p.$('#simall')) p.click(p.$('#simall')); const nx = p.$('#next'); if (nx) p.click(nx); await sleep(10); }
  const freeShare = p.$('#share').textContent.trim(), freeIds = p.w.eval('S.lineup.map(m => m.id).join("-")'), freeOvr = p.w.eval('teamPower(S.lineup).toFixed(1)');
  check(freeShare.endsWith(`${p.w.location.origin}/f/${freeIds}`), `a free-play share links to the five's own page (${freeShare.split('\n').pop()})`);
  check(freeShare.split('\n')[0].includes(`team OVR ${freeOvr}`) || freeShare.split('\n')[0].includes(`team OVR of ${freeOvr}`), `a free-play dare names the team's OVR (${freeShare.split('\n')[0]})`);
  check(p.w.document.querySelectorAll('.ladder .rung').length === 5, 'the bracket has the NBA rounds: Play-In plus four best-of-7');
  check(freeShare.split('\n')[0].includes('16-0'), `the dare names the 16-0 perfect run (${freeShare.split('\n')[0]})`);
  const playIn = p.w.eval('S.results.length === 1');
  check(playIn || p.$('.banner').textContent.includes('Playoff record'), 'the results banner shows the playoff record');

  // 6. a perfect run: every game won (playGame re-rolled until it's a win) must go through all five rounds and read 16-0
  p = page(crypto.randomUUID(), 'http://localhost:9');
  p.click(p.$('#play')); await draftRounds(p, 5);
  p.w.eval('{ const orig = playGame; window.playGame = (a, b, r) => { let g; do g = orig(a, b, r); while (!g.win); return g; }; }');
  p.click(p.$('#go'));
  for (let k = 0; k < 20 && !p.$('.banner'); k++) { if (p.$('#simall')) p.click(p.$('#simall')); const nx = p.$('#next'); if (nx) p.click(nx); await sleep(10); }
  const perfectBanner = p.$('.banner') ? p.$('.banner').textContent : '';
  check(p.w.eval('S.results.length') === 5 && perfectBanner.includes('won the title'), `a run that wins every game plays all five rounds before the title (${p.w.eval('S.results.length')} rounds)`);
  check(p.$('.banner.perfect .v') && p.$('.banner.perfect .v').textContent === '16-0' && perfectBanner.includes('Perfect run'), `a perfect run gets its own banner reading 16-0 (${perfectBanner.replace(/\s+/g, ' ').trim().slice(0, 90)})`);
  check(p.$('#share').textContent.includes('went 16-0 through the playoffs'), "a perfect run's dare says 16-0");
  // 7. friend leagues: start one from home and see your ranked run in it; a friend opens the invite, joins, then leaves
  p = page(me);
  p.w.eval("store.set('daily', utcDay())"); p.click(p.$('#home-btn')); // the browser that played today: home fetches its team
  await p.until(() => p.$('.mydaily'), 'home with your daily team'); // so the league can mark your run as yours
  p.click(p.$('#lg'));
  await p.until(() => !p.$('#lgbody').textContent.includes('Loading'), 'your leagues');
  check(p.$('#lgbody').textContent.includes('not in a league yet'), 'Leagues starts empty, with forms to start or join one');
  p.$('#lg-name').value = 'UI League';
  p.$('#lg-make').dispatchEvent(new p.w.Event('submit', { bubbles: true, cancelable: true }));
  await p.until(() => p.w.eval('S && S.phase') === 'league' && !p.$('#lbody').textContent.includes('Loading'), 'the new league');
  const leagueCode = p.w.eval('S.code');
  check(p.$('#lg-title').textContent === 'UI League' && /^1 player · code [A-Z2-9]{6}$/.test(p.$('#lg-sub').textContent), `starting a league opens it, with its code (${p.$('#lg-sub').textContent})`);
  const leagueRows = p.$$('#lbody .lb-row');
  check(leagueRows.length === 1 && leagueRows[0].classList.contains('me') && leagueRows[0].querySelector('.lb-name').textContent.includes(teamName),
    `the league's Today shows your ranked run, marked as yours (${leagueRows.length} row)`);
  check(p.$('.lg-invite').textContent.includes(`/l/${leagueCode}`) && !!p.$('#lg-share') && !!p.$('#lg-leave') && p.$('#chips').textContent === 'League',
    'a member sees the invite link, Invite friends and Leave');
  p.click(p.$('.lb-tabs [data-view="week"]'));
  await p.until(() => p.$('.lb-tabs [data-view="week"]').getAttribute('aria-pressed') === 'true' && !p.$('#lbody').textContent.includes('Loading'), 'the league week');
  check(p.$('#lbody .lb-day')?.textContent === '1 of 7 days' && p.$('#lbody .lb-power small')?.textContent === 'Total', "This week shows each player's total OVR and days played");
  check(!p.errors.length, 'no script errors in leagues');
  const friendPage = page(crypto.randomUUID(), undefined, `?league=${leagueCode.toLowerCase()}&ref=league`);
  await friendPage.until(() => friendPage.$('#lg-joinbtn'), 'the invite');
  check(friendPage.$('#lg-title').textContent === 'UI League' && friendPage.w.location.search === '', 'an invite link opens its league with a Join button, and the code leaves the address bar');
  friendPage.click(friendPage.$('#lg-joinbtn'));
  await friendPage.until(() => friendPage.$('#lg-leave'), 'joined');
  check(friendPage.$('#lg-sub').textContent.startsWith('2 players'), `joining adds the friend (${friendPage.$('#lg-sub').textContent})`);
  friendPage.click(friendPage.$('#lg-leave'));
  check(friendPage.$('#lg-leave').textContent === 'Tap again to leave', 'leaving takes a second tap');
  friendPage.click(friendPage.$('#lg-leave'));
  await friendPage.until(() => friendPage.w.eval('S && S.phase') === 'leagues' && !friendPage.$('#lgbody').textContent.includes('Loading'), 'back to Leagues');
  check(friendPage.$('#lgbody').textContent.includes('not in a league yet'), 'after leaving, the league is gone from the list');
  check(!friendPage.errors.length, 'no script errors joining and leaving');
  // 8. optional Google sign-in: home offers it; coming back from a cancelled sign-in lands on home with a message
  const back = page(crypto.randomUUID(), undefined, 'auth/google?error=access_denied&state=x');
  await back.until(() => back.msg(), 'the sign-in message');
  check(back.msg() === 'Sign-in cancelled.' && back.w.location.pathname === '/' && back.w.location.search === '' && !!back.$('#signin'),
    `a cancelled Google sign-in returns to home, with a Sign in link still offered (${back.msg()})`);
  check(!back.errors.length, 'no script errors coming back from Google');
  console.log(failed ? `\n${failed} failed` : '\nAll UI checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
