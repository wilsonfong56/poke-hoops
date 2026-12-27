// End-to-end check against a running API: plays real runs and tries every cheat we guard against.
// Usage: npm run dev (in another terminal), then: node scripts/smoke.mjs [baseUrl]
import http from 'node:http';
const BASE = process.argv[2] ?? 'http://localhost:8787';
// The page's origin, sent like a browser would. Writes from any other origin are refused.
const ORIGIN = process.argv[3] ?? 'http://localhost:8000';
let failed = 0;
const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); if (!ok) failed++; };

// Each simulated player gets its own IP so the per-network cap doesn't trip. Locally wrangler passes this
// header through. Against a real Cloudflare address (staging) it's left out: Cloudflare sets the real client IP
// itself and answers some faked values with an HTML error page ("DNS points to prohibited IP").
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE);
const ipFor = id => `10.${parseInt(id.slice(0, 2), 16)}.${parseInt(id.slice(2, 4), 16)}.${parseInt(id.slice(4, 6), 16)}`;
async function call(path, body) {
  const headers = { 'Content-Type': 'application/json', Origin: ORIGIN };
  if (LOCAL && body?.playerId) headers['CF-Connecting-IP'] = ipFor(body.playerId);
  const res = await fetch(BASE + path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : {});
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
      const racing = await Promise.all([1, 2, 3].map(() => call(`${run}/spin`, { playerId, reroll: s.data.spinId, kind: 'mons' })));
      check(racing.filter(r => r.status === 200).length === 1, 'three Pokémon rerolls fired at once spend exactly one');
      const first = s.data;
      s = await call(`${run}/spin`, { playerId });
      check(JSON.stringify(s.data.rerollsLeft) === '{"gen":1,"mons":1}', `rerolls left is 1 gen, 1 Pokémon after that (got ${JSON.stringify(s.data.rerollsLeft)})`);
      check(s.data.gen === first.gen && !s.data.offered.some(id => first.offered.includes(id)), `a Pokémon reroll keeps Gen ${first.gen} and deals ${s.data.offered.length} new Pokémon`);
      s = (await call(`${run}/spin`, { playerId, reroll: s.data.spinId, kind: 'gen' })).data;
      const noGen = await call(`${run}/spin`, { playerId, reroll: s.spinId, kind: 'gen' });
      check(noGen.status === 409 && s.rerollsLeft.gen === 0, `a second generation reroll is refused (${noGen.status}: ${noGen.data.error})`);
      s = await call(`${run}/spin`, { playerId });
      const notOffered = [25, 6, 150, 448, 94].find(id => !s.data.offered.includes(id));
      const bad = await call(`${run}/pick`, { playerId, pokemonId: notOffered, position: 'PG' });
      check(bad.status === 400, `picking a Pokémon that was not offered is rejected (${bad.status})`);
      const noPos = await call(`${run}/pick`, { playerId, pokemonId: s.data.offered[0] });
      check(noPos.status === 400, `a pick with no position is rejected (${noPos.status})`);
      const stranger = await call(`${run}/spin`, { playerId: crypto.randomUUID() });
      check(stranger.status === 404, `another player can't touch this run (${stranger.status})`);
    }
    if (round === 2 && cheat === 'probe') {
      const taken = await call(`${run}/pick`, { playerId, pokemonId: s.data.offered[0], position: 'PG' });
      check(taken.status === 409, `drafting a second PG is rejected (${taken.status})`);
    }
    const p = await call(`${run}/pick`, { playerId, pokemonId: s.data.offered[0], position: ['PG', 'SG', 'SF', 'PF', 'C'][round - 1] });
    check(p.status === 200, `round ${round}: pick accepted`);
    picks.push(s.data.offered[0]);
  }
  if (cheat === 'probe') {
    const sixth = await call(`${run}/spin`, { playerId });
    check(sixth.status === 409, `no sixth spin after five picks (${sixth.status})`);
    const fake = await call(`${run}/submit`, { playerId, lineup: { PG: 150, SG: 384, SF: 493, PF: 249, C: 250 } });
    check(fake.status === 400, `submitting legendaries you never drafted is rejected (${fake.status})`);
    const lineup = Object.fromEntries(['PG', 'SG', 'SF', 'PF', 'C'].map((k, i) => [k, picks[i]]));
    const swapped = await call(`${run}/submit`, { playerId, lineup: { ...lineup, PG: picks[4], C: picks[0] } });
    check(swapped.status === 400, `moving picks off the positions they were drafted at is rejected (${swapped.status})`);
    for (const [bad, why] of [['Shit Squad', 'profanity'], ['x'.repeat(25), 'too long'], ['<script>alert(1)</script>', 'HTML'], [{ a: 1 }, 'not text']]) {
      const r = await call(`${run}/submit`, { playerId, lineup, teamName: bad });
      check(r.status === 400, `a team name with ${why} is refused (${r.status})`);
    }
    const withScore = await call(`${run}/submit`, { playerId, rating: 999, lineup, teamName: '  Smoke   Test Squad ',
      record: { wins: 16, losses: 0, rounds: 5, champion: true }, playoffs: [], seed: 1 });
    check(withScore.status === 200 && withScore.data.rating < 100, `a rating sent by the browser is ignored (server scored ${withScore.data.rating})`);
    // The server plays the playoffs itself: the record it returns is counted from its own games, not from the body.
    const po = withScore.data.playoffs ?? [], rec = withScore.data.record ?? {};
    const tally = po.slice(1).flatMap(r => r.games).reduce((a, g) => (g[0] ? a.w++ : a.l++, a), { w: 0, l: 0 });
    check(po.length >= 1 && po.length <= 5 && po.every(r => r.ids.length === 5 && r.games.every(g => g.length === 33)) && rec.wins === tally.w && rec.losses === tally.l && rec.rounds === po.length,
      `the server plays the playoffs and its record is counted from its own games (${rec.wins}-${rec.losses} over ${po.length} rounds)`);
    const twice = await call(`${run}/submit`, { playerId, lineup: Object.fromEntries(['PG', 'SG', 'SF', 'PF', 'C'].map((k, i) => [k, picks[i]])) });
    check(twice.status === 409, `can't submit the same run twice (${twice.status})`);
    const again = await call('/api/runs', { playerId });
    check(again.status === 409, `one ranked run per player per day (${again.status})`);
    return { ...withScore.data, runId: start.data.runId, playerId };
  }
  return (await call(`${run}/submit`, { playerId, lineup: Object.fromEntries(['PG', 'SG', 'SF', 'PF', 'C'].map((k, i) => [k, picks[i]])) })).data;
}

const noOrigin = await fetch(BASE + '/api/runs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ playerId: crypto.randomUUID() }) });
check(noOrigin.status === 403, `a write with no Origin (a plain script) is refused (${noOrigin.status})`);
const foreign = await fetch(BASE + '/api/runs', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify({ playerId: crypto.randomUUID() }) });
check(foreign.status === 403, `a write from another website is refused (${foreign.status})`);
const visitor = crypto.randomUUID();
const v1 = await call('/api/visit', { playerId: visitor }), v2 = await call('/api/visit', { playerId: visitor });
check(v1.status === 200 && v2.status === 200, `a visit is recorded, and repeating it is harmless (${v1.status}, ${v2.status})`);
const vSrc = await call('/api/visit', { playerId: crypto.randomUUID(), source: 'reddit' });
const vJunk = await call('/api/visit', { playerId: crypto.randomUUID(), source: '<script>alert(1)</script>' });
check(vSrc.status === 200 && vJunk.status === 200, `a visit can say where it came from, and a junk source is dropped, not an error (${vSrc.status}, ${vJunk.status})`);
const vBad = await call('/api/visit', { playerId: 'not-a-uuid' });
check(vBad.status === 400, `a visit with a bad id is refused (${vBad.status})`);
const gbot = await fetch(BASE + '/api/visit', { method: 'POST', body: JSON.stringify({ playerId: crypto.randomUUID() }), headers: {
  'Content-Type': 'application/json', Origin: ORIGIN, 'User-Agent': 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' } });
const gbotBody = await gbot.json();
check(gbot.status === 200 && gbotBody.counted === false && v1.data.counted !== false, `a crawler's visit gets a 200 but isn't counted; a browser's is (${gbot.status}, ${JSON.stringify(gbotBody)})`);
const probe = await playRun({ cheat: 'probe' });
console.log(`      cheat-probe run scored ${probe.rating}, rank ${probe.rank}`);
const scores = [];
for (let i = 0; i < 8; i++) scores.push((await playRun()).rating);
// The leaderboard is cached for 30s, so wait until it includes these runs instead of passing on a stale empty list.
let board;
for (let t = 0; t < 40; t++) {
  board = await call(`/api/leaderboard?day=${new Date().toISOString().slice(0, 10)}`);
  if (board.data.entries.length >= 9) break;
  await new Promise(r => setTimeout(r, 1000));
}
check(board.data.entries.length >= 9, `leaderboard shows the ${board.data.entries.length} runs just played (waited out the 30s cache)`);
const ratings = board.data.entries.map(e => e.rating);
check(ratings.every((r, i) => i === 0 || r <= ratings[i - 1]), `leaderboard is sorted high to low (${ratings.join(', ')})`);
check(board.data.entries.every((e, i) => i === 0 || e.rating !== board.data.entries[i - 1].rating || e.rank === board.data.entries[i - 1].rank), 'tied ratings share a rank');
check(board.data.entries.some(e => e.team_name === 'Smoke Test Squad'), 'a valid team name is stored, tidied, and shown on the leaderboard');
const probeRow = board.data.entries.find(e => e.team_name === 'Smoke Test Squad');
check(probeRow && probeRow.playoff_wins === probe.record.wins && probeRow.playoff_losses === probe.record.losses && probeRow.playoff_rounds === probe.record.rounds,
  `leaderboard rows carry the playoff record (${probeRow && `${probeRow.playoff_wins}-${probeRow.playoff_losses}`})`);
const club = await call('/api/leaderboard?range=perfect');
check(club.status === 200 && club.data.range === 'perfect' && club.data.entries.every(e => e.champion === 1 && e.playoff_losses === 0 && e.playoff_wins === 16),
  `range=perfect (the 16-0 club) lists only titles won without a playoff loss (${club.data.entries.length} so far)`);
const today = new Date().toISOString().slice(0, 10);
const week = await call(`/api/leaderboard?day=${today}&range=week`);
const sixAgo = new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10);
check(week.status === 200 && week.data.range === 'week' && week.data.from === sixAgo, `range=week covers the 7 days ${week.data.from}..${today}`);
check(week.data.entries.length >= board.data.entries.length && week.data.entries.every(e => e.day >= sixAgo && e.day <= today), `the week board holds today's runs and only days in range (${week.data.entries.length} teams)`);
check(week.data.entries.every((e, i) => i === 0 || e.rating <= week.data.entries[i - 1].rating), 'the week board is sorted high to low');
check((await call(`/api/leaderboard?range=year`)).status === 400, 'an unknown range is refused (400)');

// Share pages: /api/share/<run> (data), /api/share/<run>/card.png (the link-preview picture), and on the site /s/<run>.
const sh = await call(`/api/share/${probe.runId}`);
check(sh.status === 200 && sh.data.teamName === 'Smoke Test Squad' && sh.data.ids.length === 5 && sh.data.rank >= 1 && sh.data.of >= 9 && sh.data.rating === probe.rating,
  `a finished run's share data has its team, OVR and rank (#${sh.data.rank} of ${sh.data.of})`);
check(JSON.stringify(sh.data.record) === JSON.stringify(probe.record), `the share data has the run's playoff record (${JSON.stringify(sh.data.record)})`);
const replay = await call(`/api/share/${probe.runId}/playoffs`);
check(replay.status === 200 && JSON.stringify(replay.data.playoffs) === JSON.stringify(probe.playoffs) && replay.data.teamName === 'Smoke Test Squad',
  `a finished run's playoffs can be fetched again, game for game, to watch them (${replay.data.playoffs?.length} rounds)`);
const card = await fetch(`${BASE}/api/share/${probe.runId}/card.png`);
const cardBytes = new Uint8Array(await card.arrayBuffer());
check(card.status === 200 && card.headers.get('content-type') === 'image/png' && cardBytes[1] === 0x50 && cardBytes[2] === 0x4e && cardBytes[3] === 0x47 && cardBytes.length > 5000,
  `the share card is a PNG (${card.status}, ${cardBytes.length} bytes)`);
const w = new DataView(cardBytes.buffer);
check(w.getUint32(16) === 1200 && w.getUint32(20) === 630, `the share card is 1200x630 (${w.getUint32(16)}x${w.getUint32(20)})`);
check((await call(`/api/share/${crypto.randomUUID()}`)).status === 404, 'an unknown run has no share page (404)');
const unfinishedPlayer = crypto.randomUUID();
const unfinished = await call('/api/runs', { playerId: unfinishedPlayer });
check((await call(`/api/share/${unfinished.data.runId}`)).status === 404, 'an unfinished run has no share page (404)');
check((await call(`/api/share/${crypto.randomUUID()}/playoffs`)).status === 404 && (await call(`/api/share/${unfinished.data.runId}/playoffs`)).status === 404,
  'an unknown or unfinished run has no playoffs to watch (404)');
// A player's own history: POST /api/me gives the streak and the finished runs with rank and record.
const mine = await call('/api/me', { playerId: probe.playerId });
const myRun = mine.data.runs?.[0];
check(mine.status === 200 && mine.data.streak === 1 && mine.data.best === 1 && mine.data.playedToday === true && mine.data.runs.length === 1,
  `/api/me has today's run and a 1-day streak (${JSON.stringify({ streak: mine.data.streak, best: mine.data.best, runs: mine.data.runs?.length })})`);
check(myRun && myRun.runId === probe.runId && myRun.rating === probe.rating && myRun.rank === sh.data.rank && myRun.of === sh.data.of
  && JSON.stringify(myRun.record) === JSON.stringify(probe.record) && myRun.teamName === 'Smoke Test Squad',
  `/api/me's run matches its share data (#${myRun?.rank} of ${myRun?.of}, ${myRun && `${myRun.record?.wins}-${myRun.record?.losses}`})`);
const stranger = await call('/api/me', { playerId: crypto.randomUUID() });
check(stranger.status === 200 && stranger.data.streak === 0 && stranger.data.runs.length === 0, 'a player with no finished runs has no streak and no runs');
const unfinishedMe = await call('/api/me', { playerId: unfinishedPlayer });
check(unfinishedMe.status === 200 && unfinishedMe.data.streak === 0 && unfinishedMe.data.runs.length === 0, 'a started but unfinished run is not in /api/me');
check((await call('/api/me', { playerId: 'not-a-uuid' })).status === 400, '/api/me refuses a malformed player id (400)');
// Friend leagues: start one, join it by code, see its standings, leave it.
const owner = probe.playerId, friend = crypto.randomUUID();
const made = await call('/api/leagues', { playerId: owner, name: '  Smoke   League ' });
const code = made.data.code;
check(made.status === 200 && /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/.test(code) && made.data.name === 'Smoke League' && made.data.members === 1,
  `a new league gets a 6-character code without look-alike letters, and a tidied name (${code}, "${made.data.name}")`);
check((await call('/api/leagues', { playerId: owner, name: '' })).status === 400 && (await call('/api/leagues', { playerId: owner, name: 'x'.repeat(25) })).status === 400
  && (await call('/api/leagues', { playerId: owner, name: '<b>hi</b>' })).status === 400, 'a league needs a name: up to 24 letters, numbers and spaces (400)');
const joined = await call('/api/leagues/join', { playerId: friend, code: code.toLowerCase() });
const joinedAgain = await call('/api/leagues/join', { playerId: friend, code });
check(joined.status === 200 && joined.data.members === 2 && joinedAgain.status === 200 && joinedAgain.data.members === 2,
  `a friend joins with the code (lower case works too), and joining twice changes nothing (${joined.data.members}, ${joinedAgain.data.members})`);
check((await call('/api/leagues/join', { playerId: friend, code: 'ZZZZZZ' })).status === 404 && (await call('/api/leagues/join', { playerId: friend, code: 'ABC10O' })).status === 400,
  'an unknown code is a 404, and one with 0, 1 or O in it a 400');
const standing = await call(`/api/leagues/${code}`);
const top = standing.data.entries?.[0];
check(standing.status === 200 && standing.data.name === 'Smoke League' && standing.data.members === 2 && standing.data.entries.length === 1
  && top.team_name === 'Smoke Test Squad' && top.rating === probe.rating && top.rank === 1,
  `a league's Today lists only its members' runs (${standing.data.entries.length} of today's ${board.data.entries.length})`);
check(!JSON.stringify(standing.data).includes(owner) && !JSON.stringify(standing.data).includes(friend), 'league standings never show player ids');
const weekStanding = await call(`/api/leagues/${code}?range=week`);
const weekTop = weekStanding.data.entries?.[0];
check(weekStanding.status === 200 && weekStanding.data.entries.length === 1 && Math.abs(weekTop.total - probe.rating) < 0.051 && weekTop.days === 1 && weekTop.team_name === 'Smoke Test Squad',
  `This week adds up each player's daily OVRs (${weekTop?.total} over ${weekTop?.days} day)`);
check((await call(`/api/leagues/${code}?range=year`)).status === 400 && (await call('/api/leagues/ZZZZZZ')).status === 404 && (await call('/api/leagues/ABC10O')).status === 400,
  'standings refuse an unknown range (400), an unknown league (404) and a malformed code (400)');
const ownerLeagues = await call('/api/leagues/mine', { playerId: owner });
check(ownerLeagues.status === 200 && ownerLeagues.data.leagues.length === 1 && ownerLeagues.data.leagues[0].code === code && ownerLeagues.data.leagues[0].members === 2,
  `a player's leagues are listed with their size (${JSON.stringify(ownerLeagues.data.leagues)})`);
const left = await call('/api/leagues/leave', { playerId: friend, code });
const friendLeagues = await call('/api/leagues/mine', { playerId: friend });
check(left.status === 200 && friendLeagues.data.leagues.length === 0 && (await call(`/api/leagues/${code}`)).data.members === 1, 'leaving takes the player out of the league');
let made5 = [];
for (let i = 0; i < 5; i++) made5.push((await call('/api/leagues', { playerId: owner, name: `Smoke League ${i + 2}` })).status);
check(made5.join() === '200,200,200,200,403', `one player can start up to 5 leagues (${made5.join(', ')})`);
// Google sign-in, locally against a stand-in for Google's token endpoint (.dev.vars points GOOGLE_TOKEN_URL at it).
// It accepts codes "acct-<id>" and answers with an ID token for Google account <id>.
if (LOCAL) {
  const TEST_CLIENT = 'test-client.apps.googleusercontent.com', REDIRECT = 'https://dev.pokehoops.net/auth/google';
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const google = http.createServer((req, res) => {
    let raw = ''; req.on('data', c => { raw += c; });
    req.on('end', () => {
      const f = new URLSearchParams(raw), code = f.get('code') ?? '';
      const ok = req.url === '/token' && f.get('client_id') === TEST_CLIENT && f.get('client_secret') === 'test-secret' && f.get('redirect_uri') === REDIRECT
        && f.get('grant_type') === 'authorization_code' && (f.get('code_verifier') ?? '').length >= 43 && code.startsWith('acct-');
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(ok ? JSON.stringify({ id_token: `${b64({ alg: 'RS256' })}.${b64({ iss: 'https://accounts.google.com', aud: TEST_CLIENT, sub: code.slice(5), exp: Math.floor(Date.now() / 1000) + 600 })}.sig` })
        : '{"error":"invalid_grant"}');
    });
  });
  await new Promise(r => google.listen(8799, r));
  const verifier = 'v'.repeat(43), account = `acct-${Date.now()}`;
  const signIn = (playerId, code = account, extra = {}) => call('/api/auth/google', { playerId, code, verifier, redirectUri: REDIRECT, ...extra });
  check((await signIn(friend, account, { redirectUri: 'https://evil.example/auth/google' })).status === 400 && (await signIn(friend, account, { verifier: 'short' })).status === 400,
    'sign-in refuses a return address that is not ours, or a malformed PKCE verifier (400)');
  check((await signIn(friend, 'nope')).status === 400, 'a code Google rejects is not a sign-in (400)');
  // The first browser to sign in (the probe, which played today and owns a league) becomes the account's main player.
  const first = await signIn(owner);
  check(first.status === 200 && first.data.playerId === owner, `the first browser to sign in keeps its own player id (${first.status})`);
  const meSigned = await call('/api/me', { playerId: owner });
  check(meSigned.data.signedIn === true && (await call('/api/me', { playerId: friend })).data.signedIn === false, '/api/me says which browsers are signed in');
  // A second browser that joined a league on its own signs in to the same account: it switches to the main player.
  const second = crypto.randomUUID();
  await call('/api/leagues/join', { playerId: second, code });
  const switched = await signIn(second);
  check(switched.status === 200 && switched.data.playerId === owner, 'a second browser signing in to the same account is given the main player id');
  const secondMe = await call('/api/me', { playerId: second });
  check(secondMe.data.signedIn === true && secondMe.data.runs.length === 1 && secondMe.data.runs[0].runId === probe.runId && secondMe.data.streak === 1,
    `that browser's history includes the account's runs and streak (${secondMe.data.runs.length} run, streak ${secondMe.data.streak})`);
  check((await call('/api/leagues/mine', { playerId: second })).data.leagues.length === 0 && (await call(`/api/leagues/${code}`)).data.members === 1,
    "its league membership moved to the main player, which was already in (still 1 member)");
  const again = await call('/api/runs', { playerId: second });
  check(again.status === 409 && /another device/.test(again.data.error), `one ranked run a day per account: the second browser can't start another (${again.status})`);
  google.close();
} else console.log('      (skipped sign-in checks: they need the local stand-in for Google)');
// Free-play fives aren't saved: /api/team/<PG>-<SG>-<SF>-<PF>-<C> works out the OVR from the ids alone.
const fiveIds = sh.data.ids.join('-');
const team = await call(`/api/team/${fiveIds}`);
check(team.status === 200 && team.data.free === true && team.data.rating === sh.data.rating,
  `a free-play five gets the same OVR the server gave that lineup in ranked (${team.data.rating} vs ${sh.data.rating})`);
const teamCard = await fetch(`${BASE}/api/team/${fiveIds}/card.png`);
check(teamCard.status === 200 && teamCard.headers.get('content-type') === 'image/png', `a free-play five has a card (${teamCard.status})`);
const dupe = sh.data.ids.slice(0, 4).concat(sh.data.ids[0]).join('-');
check((await call(`/api/team/${dupe}`)).status === 404 && (await call('/api/team/1-2-3-4-99999')).status === 404 && (await call('/api/team/9999-9998-9997-9996-9995')).status === 404,
  'a "five" with a repeat or a Pokémon that does not exist has no card (404)');
const page = await fetch(`${BASE}/s/${probe.runId}`);
if ((page.headers.get('content-type') ?? '').startsWith('text/html')) {  // only the site serves /s/ pages, not the bare API
  const htmlText = await page.text();
  check(page.status === 200 && htmlText.includes(`/s/${probe.runId}.png"`) && htmlText.includes('Smoke Test Squad') && htmlText.includes('summary_large_image'),
    'the share page carries the team and its card as the link-preview image');
  check(/img-src 'self'/.test(page.headers.get('content-security-policy') ?? '') && !/script-src/.test(page.headers.get('content-security-policy') ?? ''),
    `the share page has its own policy: images from this site, no scripts (${page.headers.get('content-security-policy')})`);
  const pic = await fetch(`${BASE}/s/${probe.runId}.png`);
  check(pic.status === 200 && pic.headers.get('content-type') === 'image/png' && pic.headers.get('cross-origin-resource-policy') === 'cross-origin',
    `the site serves the card, embeddable by other sites (${pic.status}, ${pic.headers.get('cross-origin-resource-policy')})`);
  const freePage = await fetch(`${BASE}/f/${fiveIds}`), freeText = await freePage.text();
  check(freePage.status === 200 && freeText.includes(`/f/${fiveIds}.png"`) && freeText.includes(`team OVR of ${sh.data.rating.toFixed(1)}`) && freeText.includes('ref=free-card'),
    'a free-play share page shows the five and its OVR, and its button is tagged free-card');
  const freePic = await fetch(`${BASE}/f/${fiveIds}.png`);
  check(freePic.status === 200 && freePic.headers.get('cross-origin-resource-policy') === 'cross-origin', `the free-play card is served, embeddable (${freePic.status})`);
  check((await fetch(`${BASE}/f/${probe.runId}`)).status === 404 && (await fetch(`${BASE}/s/${fiveIds}`)).status === 404, '/s/ takes only run ids and /f/ only five Pokémon ids');
  const gone = await fetch(`${BASE}/s/${crypto.randomUUID()}`);
  check(gone.status === 404 && (await gone.text()).includes('Play Poké Hoops'), `an unknown share page is a 404 that still links to the game (${gone.status})`);
  const invite = await fetch(`${BASE}/l/${code.toLowerCase()}`), inviteText = await invite.text();
  check(invite.status === 200 && inviteText.includes('<h1>Smoke League</h1>') && inviteText.includes(`/?league=${code}&amp;ref=league`) && inviteText.includes('summary_large_image')
    && inviteText.includes('1 player so far'), 'a league invite page shows the league and its size, and links into the game to join it (tagged ref=league)');
  check(!/script-src/.test(invite.headers.get('content-security-policy') ?? ''), 'the invite page runs no scripts');
  const noLeague = await fetch(`${BASE}/l/ZZZZZZ`);
  check(noLeague.status === 404 && (await noLeague.text()).includes('Play Poké Hoops'), `an unknown league invite is a 404 that still links to the game (${noLeague.status})`);
} else console.log('      (skipped /s/ page checks: this address is the bare API, not the site)');
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
