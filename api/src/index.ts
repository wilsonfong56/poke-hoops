// Poke Hoops daily-run API (Cloudflare Worker + D1).
// The server deals every spin and computes the score; the browser only sends choices.
import data from '../../data/pokemon.json';
import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from 'obscenity';
import { POS, PICKS_PER_SPIN, REROLLS, sample, teamPower, type Mon, type RerollKind } from './rules';
import { checkBreakout } from './alerts';
import { renderCard } from './card';
import cardAssets from './card_assets.bin';
import { isCrawler } from './crawlers';
import { playoffRecord, simulatePlayoffs, type PlayoffRound } from './playoffs';
import { streakOf } from './streak';
import { GOOGLE_REDIRECTS, GOOGLE_TOKEN_URL, PKCE_VERIFIER, googleSubject } from './google';

export interface Env {
  DB: D1Database;
  ALLOWED_ORIGIN: string;       // comma-separated sites allowed to call the API from a browser
  IP_SALT: string;              // secret: `wrangler secret put IP_SALT` (dev value lives in .dev.vars)
  DAILY_RUNS_PER_IP: string;    // ranked runs one network can start per day
  WRITE_LIMIT: RateLimit;       // every POST, per IP per minute
  START_LIMIT: RateLimit;       // run starts, per IP per minute
  ALERT_EMAIL?: SendEmail;      // production only: breakout-day email (src/alerts.ts)
  ALERT_TO?: string;            // secret: the verified address that email goes to
  GOOGLE_CLIENT_ID?: string;    // Google sign-in (public; wrangler.toml)
  GOOGLE_CLIENT_SECRET?: string; // secret: `wrangler secret put GOOGLE_CLIENT_SECRET`; without it sign-in answers 503
  GOOGLE_TOKEN_URL?: string;    // tests only (.dev.vars): a stand-in for Google's token endpoint
}

const MONS = (data as { mons: Mon[] }).mons;
const BY_ID = new Map(MONS.map(m => [m.id, m]));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const today = () => new Date().toISOString().slice(0, 10); // UTC
const rand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

type Run = { id: string; player_id: string; day: string; status: string; rating: number | null };
type Spin = { id: number; run_id: string; round: number; gen: number; offered: string; picked_pokemon_id: number | null; picked_position: string | null };

async function body(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) throw new HttpError(413, 'Request is too large.');
  let b: unknown;
  try { b = JSON.parse(text); } catch { throw new HttpError(400, 'Request body must be JSON.'); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'Request body must be a JSON object.');
  return b as Record<string, unknown>;
}
function playerIdFrom(b: Record<string, unknown>): string {
  if (typeof b.playerId !== 'string' || !UUID.test(b.playerId)) throw new HttpError(400, 'playerId must be a UUID.');
  return b.playerId;
}
const isUniqueViolation = (e: unknown) => String(e).includes('UNIQUE constraint failed');

/* Team names are public, so: up to 24 letters, numbers, spaces and a little punctuation, and a profanity filter. */
const profanity = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });
const TEAM_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .'&!?-]*$/u;
function teamNameFrom(v: unknown, kind: 'team' | 'league' = 'team'): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new HttpError(400, `The ${kind} name must be text.`);
  const name = v.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!name) return null;
  if (name.length > 24 || !TEAM_NAME.test(name)) {
    throw new HttpError(400, `${kind === 'team' ? 'Team' : 'League'} names can be up to 24 letters, numbers and spaces.`);
  }
  if (profanity.hasMatch(name)) throw new HttpError(400, `Please pick a different ${kind} name.`);
  return name;
}
const MAX_BODY_BYTES = 2048; // the largest real request (a submit with a team name) is about 250 bytes

// Cloudflare sets CF-Connecting-IP itself, so a client can't fake it in production.
const clientIp = (req: Request) => req.headers.get('CF-Connecting-IP') ?? 'unknown';
// Raw IPs are never stored: only a salted hash that also changes every day, so it can't be reversed or used to track anyone.
async function ipHash(env: Env, ip: string, day: string): Promise<string> {
  if (!env.IP_SALT) throw new Error('IP_SALT is not set. Run `wrangler secret put IP_SALT`.');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${env.IP_SALT}|${day}|${ip}`));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function loadRun(env: Env, runId: string, playerId: string): Promise<Run> {
  const run = await env.DB.prepare('SELECT * FROM runs WHERE id = ?').bind(runId).first<Run>();
  if (!run || run.player_id !== playerId) throw new HttpError(404, 'Run not found.');
  return run;
}
// Picks in round order, each with the position it was drafted at (null for picks made before positions existed).
async function picksOf(env: Env, runId: string): Promise<{ id: number; position: string | null }[]> {
  const { results } = await env.DB
    .prepare('SELECT picked_pokemon_id AS id, picked_position AS position FROM spins WHERE run_id = ? AND picked_pokemon_id IS NOT NULL ORDER BY round')
    .bind(runId).all<{ id: number; position: string | null }>();
  return results;
}
const pickedIds = async (env: Env, runId: string) => (await picksOf(env, runId)).map(p => p.id);
const openSpin = (env: Env, runId: string, round: number) => env.DB
  .prepare('SELECT * FROM spins WHERE run_id = ? AND round = ? AND picked_pokemon_id IS NULL AND rerolled = 0')
  .bind(runId, round).first<Spin>();
// Rerolls used are counted from the spins table, never stored as counters, so they can't drift out of sync.
// Rerolls from before the gen/Pokémon split have no kind and count as generation rerolls.
const KIND_SQL = "COALESCE(reroll_kind, 'gen')";
type RerollsLeft = Record<RerollKind, number>;
async function rerollsLeft(env: Env, runId: string): Promise<RerollsLeft> {
  const { results } = await env.DB
    .prepare(`SELECT ${KIND_SQL} AS kind, COUNT(*) AS n FROM spins WHERE run_id = ? AND rerolled = 1 GROUP BY 1`)
    .bind(runId).all<{ kind: RerollKind; n: number }>();
  const used = (k: RerollKind) => results.find(r => r.kind === k)?.n ?? 0;
  return { gen: Math.max(0, REROLLS.gen - used('gen')), mons: Math.max(0, REROLLS.mons - used('mons')) };
}
const spinView = (s: Spin, rerollsLeft: RerollsLeft) =>
  ({ spinId: s.id, round: s.round, gen: s.gen, offered: JSON.parse(s.offered) as number[], rerollsLeft });

/* POST /api/runs  {playerId} -> start today's run, or resume one still in progress.
   No bot check (removed 2026-10-13 to keep starts instant): abuse is bounded by the per-IP rate limits and the
   per-network daily cap below, and the server computes every score, so a script still can't fake one. */
async function startRun(env: Env, req: Request) {
  const playerId = playerIdFrom(await body(req));
  const day = today();
  const resume = async () => {
    const run = await env.DB.prepare('SELECT * FROM runs WHERE player_id = ? AND day = ?').bind(playerId, day).first<Run>();
    if (!run) return null;
    if (run.status === 'done') throw new HttpError(409, 'You already played today\'s ranked run.');
    const picks = await picksOf(env, run.id);
    return {
      runId: run.id, day, round: picks.length + 1, picks: picks.map(p => p.id), positions: picks.map(p => p.position),
      rerollsLeft: await rerollsLeft(env, run.id), resumed: true,
    };
  };
  const existing = await resume();
  if (existing) return existing;
  // A signed-in player gets one ranked run a day across all their browsers, not one per browser.
  const sibling = await env.DB.prepare(
    `SELECT 1 FROM runs WHERE day = ? AND player_id IN (${SAME_PLAYER}) LIMIT 1`,
  ).bind(day, playerId, playerId).first();
  if (sibling) throw new HttpError(409, 'You already played today\'s ranked run on another device.');

  // New run: cap how many anonymous players one network can start per day, so a script can't farm the leaderboard.
  if (!(await env.START_LIMIT.limit({ key: clientIp(req) })).success) throw new HttpError(429, 'Too many new runs at once. Wait a minute and try again.');
  const hash = await ipHash(env, clientIp(req), day);
  const used = await env.DB.prepare('SELECT COUNT(*) AS n FROM runs WHERE day = ? AND ip_hash = ?').bind(day, hash).first<{ n: number }>();
  if ((used?.n ?? 0) >= Number(env.DAILY_RUNS_PER_IP || 20)) {
    throw new HttpError(429, 'Your network has started the most ranked runs allowed today. Free play is still open.');
  }
  await env.DB.prepare('INSERT OR IGNORE INTO players (id) VALUES (?)').bind(playerId).run();
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare('INSERT INTO runs (id, player_id, day, ip_hash) VALUES (?, ?, ?, ?)').bind(id, playerId, day, hash).run();
    return { runId: id, day, round: 1, picks: [], positions: [], rerollsLeft: { ...REROLLS }, resumed: false };
  } catch (e) {
    // The UNIQUE (player_id, day) constraint fired: a second request for this player won the race.
    if (!isUniqueViolation(e)) throw e;
    const run = await resume();
    if (!run) throw e;
    return run;
  }
}

/* POST /api/runs/:id/spin  {playerId, reroll?: spinId, kind?: 'gen' | 'mons'} -> the current round's roster.
   A reroll names the roster it replaces, so duplicate clicks can only reroll it once. A 'mons' reroll keeps the
   generation and never re-offers a Pokémon already thrown back this round. */
async function spin(env: Env, req: Request, runId: string) {
  const b = await body(req);
  const run = await loadRun(env, runId, playerIdFrom(b));
  if (run.status !== 'drafting') throw new HttpError(409, 'This run is finished.');
  const picks = await pickedIds(env, runId);
  const round = picks.length + 1;
  if (round > 5) throw new HttpError(409, 'All five picks are in. Submit your lineup.');

  const open = await openSpin(env, runId, round);
  const left = await rerollsLeft(env, runId);
  const kind: RerollKind = b.kind === 'mons' ? 'mons' : 'gen';
  if (open && !b.reroll) return spinView(open, left); // repeat request: same roster, nothing new dealt
  if (!open && b.reroll) throw new HttpError(409, 'There is no roster to reroll yet.');
  if (open && b.reroll) {
    if (Number(b.reroll) !== open.id) throw new HttpError(409, 'That roster was already rerolled.');
    // One statement checks and spends the reroll, so a double-clicked reroll can only spend one.
    const res = await env.DB.prepare(
      `UPDATE spins SET rerolled = 1, reroll_kind = ? WHERE id = ? AND rerolled = 0 AND picked_pokemon_id IS NULL
         AND (SELECT COUNT(*) FROM spins WHERE run_id = ? AND rerolled = 1 AND ${KIND_SQL} = ?) < ?`,
    ).bind(kind, open.id, runId, kind, REROLLS[kind]).run();
    if (res.meta.changes !== 1) {
      throw new HttpError(409, left[kind] > 0 ? 'That roster was already rerolled.' : `No ${kind === 'gen' ? 'generation' : 'Pokémon'} rerolls left.`);
    }
    left[kind] -= 1;
  }

  const gen = open && b.reroll && kind === 'mons' ? open.gen : Math.floor(rand() * 9) + 1;
  // Never deal a drafted Pokémon, or one thrown back earlier this round.
  const { results: thrown } = await env.DB.prepare('SELECT offered FROM spins WHERE run_id = ? AND round = ? AND rerolled = 1')
    .bind(runId, round).all<{ offered: string }>();
  const used = new Set([...picks, ...thrown.flatMap(t => JSON.parse(t.offered) as number[])]);
  const offered = sample(MONS.filter(m => m.gen === gen), PICKS_PER_SPIN, used, rand).map(m => m.id);
  try {
    const s = await env.DB.prepare('INSERT INTO spins (run_id, round, gen, offered) VALUES (?, ?, ?, ?) RETURNING *')
      .bind(runId, round, gen, JSON.stringify(offered)).first<Spin>();
    return spinView(s!, left);
  } catch (e) {
    // Two requests raced to deal this round; the unique index let only one through. Return the winner.
    if (!isUniqueViolation(e)) throw e;
    const winner = await openSpin(env, runId, round);
    if (!winner) throw e;
    return spinView(winner, left);
  }
}

/* POST /api/runs/:id/pick  {playerId, pokemonId, position} -> the Pokémon plays that position for the whole run */
async function pick(env: Env, req: Request, runId: string) {
  const b = await body(req);
  const run = await loadRun(env, runId, playerIdFrom(b));
  if (run.status !== 'drafting') throw new HttpError(409, 'This run is finished.');
  const pokemonId = Number(b.pokemonId);
  const position = String(b.position);
  if (!(POS as readonly string[]).includes(position)) throw new HttpError(400, 'Pick a position: PG, SG, SF, PF or C.');
  const picks = await picksOf(env, runId);
  const round = picks.length + 1;
  const open = await openSpin(env, runId, round);
  if (!open) throw new HttpError(409, 'Spin before you pick.');
  if (!(JSON.parse(open.offered) as number[]).includes(pokemonId)) throw new HttpError(400, 'That Pokémon was not offered this round.');
  if (picks.some(p => p.position === position)) throw new HttpError(409, `You already drafted your ${position}.`);
  let res;
  try {
    res = await env.DB
      .prepare('UPDATE spins SET picked_pokemon_id = ?, picked_position = ? WHERE id = ? AND picked_pokemon_id IS NULL AND rerolled = 0')
      .bind(pokemonId, position, open.id).run();
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, `You already drafted your ${position}.`);
    throw e;
  }
  if (res.meta.changes !== 1) throw new HttpError(409, 'This round was already picked.');
  return { round: round + 1, picks: [...picks.map(p => p.id), pokemonId] };
}

/* POST /api/runs/:id/submit  {playerId, lineup: {PG, SG, SF, PF, C}, teamName?} -> the server's score */
async function submit(env: Env, req: Request, runId: string) {
  const b = await body(req);
  const run = await loadRun(env, runId, playerIdFrom(b));
  if (run.status !== 'drafting') throw new HttpError(409, 'This run is already submitted.');
  const drafted = await picksOf(env, runId);
  const picks = drafted.map(p => p.id);
  if (picks.length !== 5) throw new HttpError(409, 'Finish all five picks first.');
  const lineup = b.lineup as Record<string, unknown> | undefined;
  const ids = POS.map(p => Number(lineup?.[p]));
  if (new Set(ids).size !== 5 || !ids.every(id => picks.includes(id))) {
    throw new HttpError(400, 'The lineup must place each of your five picks at one position.');
  }
  // Positions are chosen in the draft and can't be rearranged afterwards.
  if (drafted.some(p => p.position && Number(lineup?.[p.position]) !== p.id)) {
    throw new HttpError(400, 'Each Pokémon has to play the position you drafted it at.');
  }
  const teamName = teamNameFrom(b.teamName);
  const lineupMons = ids.map(id => BY_ID.get(id)!);
  const rating = teamPower(lineupMons);
  // The playoffs are played here, from a seed the browser never sees before the lineup is locked.
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];
  const playoffs = simulatePlayoffs(lineupMons, seed);
  const record = playoffRecord(playoffs);
  const res = await env.DB.prepare(
    `UPDATE runs SET pg_id = ?, sg_id = ?, sf_id = ?, pf_id = ?, c_id = ?, rating = ?, team_name = ?, status = 'done',
       finished_at = datetime('now'), playoff_seed = ?, playoff_wins = ?, playoff_losses = ?, playoff_rounds = ?,
       champion = ?, playoffs = ? WHERE id = ? AND status = 'drafting'`,
  ).bind(...ids, rating, teamName, seed, record.wins, record.losses, record.rounds, record.champion ? 1 : 0,
    JSON.stringify(playoffs), runId).run();
  if (res.meta.changes !== 1) throw new HttpError(409, 'This run is already submitted.');
  const ahead = await env.DB
    .prepare(`SELECT COUNT(*) AS n FROM runs WHERE day = ? AND status = 'done' AND rating > ?`)
    .bind(run.day, rating).first<{ n: number }>();
  return { rating, rank: (ahead?.n ?? 0) + 1, record, playoffs };
}

/* POST /api/visit  {playerId, source?} -> count this browser once for today (daily visitors, free play included).
   source is where the visit came from: a ?ref= tag on a link we posted, or the referring site's host name.
   Crawlers that run the page (Googlebot) get the same 200 but aren't counted. */
const SOURCE = /^[a-z0-9][a-z0-9.-]{0,39}$/;
async function visit(env: Env, req: Request) {
  const b = await body(req);
  const playerId = playerIdFrom(b);
  const source = typeof b.source === 'string' && SOURCE.test(b.source) ? b.source : null;
  if (isCrawler(req.headers.get('User-Agent'))) return { ok: true, counted: false };  // see crawlers.ts
  const day = today();
  await env.DB.prepare('INSERT OR IGNORE INTO visits (day, visitor_id, ip_hash, source) VALUES (?, ?, ?, ?)')
    .bind(day, playerId, await ipHash(env, clientIp(req), day), source).run();
  return { ok: true };
}

/* POST /api/runs/today  {playerId} -> this player's finished run for today: its id plus the share data below, so a
   browser that never kept the run id (or lost it) can still show and share its daily team. 404 when there is none. */
async function todaysRun(env: Env, req: Request) {
  const playerId = playerIdFrom(await body(req));
  const run = await env.DB.prepare(`SELECT id FROM runs WHERE player_id = ? AND day = ? AND status = 'done'`)
    .bind(playerId, today()).first<{ id: string }>();
  if (!run) throw new HttpError(404, 'No finished ranked run today.');
  return { runId: run.id, ...(await share(env, run.id)) };
}

/* POST /api/me {playerId} -> this player's ranked history: the streak and best streak (src/streak.ts) and the newest
   30 finished runs, each with its rank among that day's runs and its playoff record. Browsers linked to one account
   by sign-in count as one player. */
const SAME_PLAYER = `SELECT id FROM players WHERE id = ? OR (account_id IS NOT NULL AND account_id = (SELECT account_id FROM players WHERE id = ?))`;
type MyRun = ShareRow & { id: string; rank: number; of: number };
async function me(env: Env, req: Request) {
  const playerId = playerIdFrom(await body(req));
  const [days, runs, linked] = await env.DB.batch([
    env.DB.prepare(`SELECT DISTINCT day FROM runs WHERE status = 'done' AND player_id IN (${SAME_PLAYER})`).bind(playerId, playerId),
    env.DB.prepare(
      `SELECT r.id, r.day, r.rating, r.team_name, r.pg_id, r.sg_id, r.sf_id, r.pf_id, r.c_id,
              r.playoff_wins, r.playoff_losses, r.playoff_rounds, r.champion,
              (SELECT COUNT(*) FROM runs x WHERE x.day = r.day AND x.status = 'done' AND x.rating > r.rating) + 1 AS rank,
              (SELECT COUNT(*) FROM runs x WHERE x.day = r.day AND x.status = 'done') AS of
         FROM runs r WHERE r.status = 'done' AND r.player_id IN (${SAME_PLAYER})
        ORDER BY r.day DESC, r.rating DESC LIMIT 30`,
    ).bind(playerId, playerId),
    env.DB.prepare('SELECT 1 FROM players WHERE id = ? AND account_id IS NOT NULL').bind(playerId),
  ]);
  return {
    signedIn: linked.results.length > 0,
    ...streakOf((days.results as { day: string }[]).map(d => d.day), today()),
    runs: (runs.results as MyRun[]).map(r => ({
      runId: r.id, day: r.day, rating: r.rating, teamName: r.team_name, ids: [r.pg_id, r.sg_id, r.sf_id, r.pf_id, r.c_id],
      rank: r.rank, of: r.of, record: recordOf(r),
    })),
  };
}

/* GET /api/share/:runId -> one finished ranked run, for its share page (pokehoops.net/s/<runId>): the team, its OVR,
   and its rank among that day's runs (still moving until the day ends; `final` says whether it has). */
type ShareRow = {
  day: string; rating: number; team_name: string | null; pg_id: number; sg_id: number; sf_id: number; pf_id: number; c_id: number;
  playoff_wins: number | null; playoff_losses: number | null; playoff_rounds: number | null; champion: number | null;
};
// A run's playoff record, or null for runs finished before the server played the playoffs (2026-12).
const recordOf = (r: { playoff_wins: number | null; playoff_losses: number | null; playoff_rounds: number | null; champion: number | null }) =>
  r.playoff_rounds == null ? null : { wins: r.playoff_wins!, losses: r.playoff_losses!, rounds: r.playoff_rounds, champion: r.champion === 1 };
async function share(env: Env, runId: string) {
  const r = await env.DB.prepare(
    `SELECT day, rating, team_name, pg_id, sg_id, sf_id, pf_id, c_id, playoff_wins, playoff_losses, playoff_rounds, champion
       FROM runs WHERE id = ? AND status = 'done'`,
  ).bind(runId).first<ShareRow>();
  if (!r) throw new HttpError(404, 'No finished ranked run with that id.');
  const n = await env.DB.prepare(
    `SELECT SUM(rating > ?) AS ahead, COUNT(*) AS total FROM runs WHERE day = ? AND status = 'done'`,
  ).bind(r.rating, r.day).first<{ ahead: number; total: number }>();
  return {
    day: r.day, rating: r.rating, teamName: r.team_name, rank: (n?.ahead ?? 0) + 1, of: n?.total ?? 1,
    ids: [r.pg_id, r.sg_id, r.sf_id, r.pf_id, r.c_id], final: r.day < today(), record: recordOf(r),
  };
}

/* GET /api/share/:runId/playoffs -> the run's whole playoffs, so the page can replay them (from home, or a past run).
   Anyone with the share link can watch, like the share page itself. 404 for runs finished before 2026-12. */
async function sharedPlayoffs(env: Env, runId: string) {
  const r = await env.DB.prepare(`SELECT playoffs FROM runs WHERE id = ? AND status = 'done'`).bind(runId).first<{ playoffs: string | null }>();
  if (!r?.playoffs) throw new HttpError(404, 'This run has no saved playoffs.');
  return { ...(await share(env, runId)), playoffs: JSON.parse(r.playoffs) as PlayoffRound[] };
}

/* GET /api/leaderboard?day=YYYY-MM-DD[&range=week] -> top 100, ties share a rank. range=week covers the 7 UTC days
   ending on `day` and says which day each team played. Cacheable for 30s; the site Worker (site/src/index.ts)
   holds it in Cloudflare's edge cache. */
const BOARD_COLUMNS = 'rating, team_name, day, pg_id, sg_id, sf_id, pf_id, c_id, playoff_wins, playoff_losses, playoff_rounds, champion';
async function leaderboard(env: Env, url: URL) {
  const day = url.searchParams.get('day') ?? today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) throw new HttpError(400, 'day must look like 2026-10-09.');
  const range = url.searchParams.get('range') ?? 'day';
  if (range !== 'day' && range !== 'week' && range !== 'perfect') throw new HttpError(400, 'range must be day, week or perfect.');
  if (range === 'perfect') {
    // The 16-0 club: every ranked run that won the title without losing a playoff game, newest first.
    const { results } = await env.DB.prepare(
      `SELECT ROW_NUMBER() OVER (ORDER BY day DESC, rating DESC) AS rank, ${BOARD_COLUMNS}
         FROM runs WHERE champion = 1 AND playoff_losses = 0 AND status = 'done' ORDER BY day DESC, rating DESC LIMIT 100`,
    ).all();
    return { day, range, entries: results };
  }
  const from = range === 'week' ? new Date(Date.parse(day) - 6 * 864e5).toISOString().slice(0, 10) : day;
  const { results } = await env.DB.prepare(
    `SELECT RANK() OVER (ORDER BY rating DESC) AS rank, ${BOARD_COLUMNS}
       FROM runs WHERE day BETWEEN ? AND ? AND status = 'done' ORDER BY rating DESC LIMIT 100`,
  ).bind(from, day).all();
  return { day, range, from, entries: results };
}

/* Friend leagues (migration 0010): a name and an invite code. Members compare their ranked daily runs: today by
   OVR, this week by the total of their daily OVRs, so playing every day counts. Player ids are never sent: a member
   shows up as their team, as on the leaderboard. */
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I/L, so a code read aloud or typed isn't misread
const LEAGUE_CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
const MAX_MEMBERS = 50, MAX_LEAGUES_JOINED = 20, MAX_LEAGUES_CREATED = 5;
function newLeagueCode() {
  let code = '';
  while (code.length < 6) {
    for (const b of crypto.getRandomValues(new Uint8Array(8))) {
      if (b < 248 && code.length < 6) code += CODE_LETTERS[b % 31]; // 248 = 8 x 31, so every letter is equally likely
    }
  }
  return code;
}
function leagueCodeFrom(v: unknown): string {
  const code = typeof v === 'string' ? v.trim().toUpperCase() : '';
  if (!LEAGUE_CODE.test(code)) throw new HttpError(400, 'A league code is 6 letters and numbers.');
  return code;
}
async function leagueCounts(env: Env, playerId: string) {
  return (await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM league_members WHERE player_id = ?) AS joined, (SELECT COUNT(*) FROM leagues WHERE created_by = ?) AS created`,
  ).bind(playerId, playerId).first<{ joined: number; created: number }>())!;
}

/* POST /api/leagues {playerId, name} -> a new league, with this player in it. */
async function createLeague(env: Env, req: Request) {
  const b = await body(req);
  const playerId = playerIdFrom(b);
  const name = teamNameFrom(b.name, 'league');
  if (!name) throw new HttpError(400, 'Give the league a name.');
  const n = await leagueCounts(env, playerId);
  if (n.created >= MAX_LEAGUES_CREATED) throw new HttpError(403, `You can make up to ${MAX_LEAGUES_CREATED} leagues.`);
  if (n.joined >= MAX_LEAGUES_JOINED) throw new HttpError(403, `You can be in up to ${MAX_LEAGUES_JOINED} leagues. Leave one first.`);
  await env.DB.prepare('INSERT OR IGNORE INTO players (id) VALUES (?)').bind(playerId).run();
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newLeagueCode();
    try {
      await env.DB.batch([ // one transaction: a taken code rolls both back
        env.DB.prepare('INSERT INTO leagues (id, name, created_by) VALUES (?, ?, ?)').bind(code, name, playerId),
        env.DB.prepare('INSERT INTO league_members (league_id, player_id) VALUES (?, ?)').bind(code, playerId),
      ]);
      return { code, name, members: 1 };
    } catch (e) {
      if (!isUniqueViolation(e)) throw e; // the code was taken: draw another
    }
  }
  throw new HttpError(503, 'Could not make a league code. Try again.');
}

/* POST /api/leagues/join {playerId, code} -> joins (joining twice is fine) and returns the league. */
async function joinLeague(env: Env, req: Request) {
  const b = await body(req);
  const playerId = playerIdFrom(b), code = leagueCodeFrom(b.code);
  const league = await env.DB.prepare(
    `SELECT name, (SELECT COUNT(*) FROM league_members WHERE league_id = leagues.id) AS members,
            EXISTS (SELECT 1 FROM league_members WHERE league_id = leagues.id AND player_id = ?) AS already
       FROM leagues WHERE id = ?`,
  ).bind(playerId, code).first<{ name: string; members: number; already: number }>();
  if (!league) throw new HttpError(404, 'No league with that code. Check it and try again.');
  if (league.already) return { code, name: league.name, members: league.members };
  if (league.members >= MAX_MEMBERS) throw new HttpError(403, `That league is full (${MAX_MEMBERS} players).`);
  if ((await leagueCounts(env, playerId)).joined >= MAX_LEAGUES_JOINED) {
    throw new HttpError(403, `You can be in up to ${MAX_LEAGUES_JOINED} leagues. Leave one first.`);
  }
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO players (id) VALUES (?)').bind(playerId),
    env.DB.prepare('INSERT OR IGNORE INTO league_members (league_id, player_id) VALUES (?, ?)').bind(code, playerId),
  ]);
  return { code, name: league.name, members: league.members + 1 };
}

/* POST /api/leagues/leave {playerId, code} */
async function leaveLeague(env: Env, req: Request) {
  const b = await body(req);
  const playerId = playerIdFrom(b), code = leagueCodeFrom(b.code);
  await env.DB.prepare('DELETE FROM league_members WHERE league_id = ? AND player_id = ?').bind(code, playerId).run();
  return { left: true };
}

/* POST /api/leagues/mine {playerId} -> the player's leagues, newest joined first. */
async function myLeagues(env: Env, req: Request) {
  const playerId = playerIdFrom(await body(req));
  const { results } = await env.DB.prepare(
    `SELECT l.id AS code, l.name, (SELECT COUNT(*) FROM league_members x WHERE x.league_id = l.id) AS members
       FROM league_members m JOIN leagues l ON l.id = m.league_id WHERE m.player_id = ? ORDER BY m.joined_at DESC, l.id`,
  ).bind(playerId).all();
  return { leagues: results };
}

/* GET /api/leagues/:code?day=&range=day|week -> the league and its standings. Anyone with the code can look: the
   invite page shows them before joining. Week rows carry each member's total, days played and newest team. */
async function leagueStandings(env: Env, code: string, url: URL) {
  const day = url.searchParams.get('day') ?? today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) throw new HttpError(400, 'day must look like 2026-10-09.');
  const range = url.searchParams.get('range') ?? 'day';
  if (range !== 'day' && range !== 'week') throw new HttpError(400, 'range must be day or week.');
  const league = await env.DB.prepare(
    `SELECT name, (SELECT COUNT(*) FROM league_members WHERE league_id = leagues.id) AS members FROM leagues WHERE id = ?`,
  ).bind(code).first<{ name: string; members: number }>();
  if (!league) throw new HttpError(404, 'No league with that code.');
  const from = range === 'week' ? new Date(Date.parse(day) - 6 * 864e5).toISOString().slice(0, 10) : day;
  const MEMBERS = 'SELECT player_id FROM league_members WHERE league_id = ?';
  const { results } = range === 'day'
    ? await env.DB.prepare(
      `SELECT RANK() OVER (ORDER BY rating DESC) AS rank, ${BOARD_COLUMNS}
         FROM runs WHERE day = ? AND status = 'done' AND player_id IN (${MEMBERS}) ORDER BY rating DESC`,
    ).bind(day, code).all()
    : await env.DB.prepare(
      `WITH w AS (SELECT player_id, SUM(rating) AS total, COUNT(*) AS days, MAX(day) AS last_day FROM runs
                   WHERE day BETWEEN ? AND ? AND status = 'done' AND player_id IN (${MEMBERS}) GROUP BY player_id)
       SELECT RANK() OVER (ORDER BY w.total DESC) AS rank, ROUND(w.total, 1) AS total, w.days,
              ${BOARD_COLUMNS.split(', ').map(c => 'r.' + c).join(', ')}
         FROM w JOIN runs r ON r.player_id = w.player_id AND r.day = w.last_day AND r.status = 'done' ORDER BY w.total DESC`,
    ).bind(from, day, code).all();
  return { code, name: league.name, members: league.members, day, range, from, entries: results };
}

/* POST /api/auth/google {playerId, code, verifier, redirectUri} -> {playerId}: signs this browser in with Google.
   The account's main player is the first browser that signed in to it; every browser that signs in later switches
   to that player id (the page stores the one returned), so runs, the streak and leagues follow the person. The
   browser's own earlier runs stay under its old id, linked to the account, so "Your runs" and the streak still count
   them; its league memberships move to the main player. Signing out is the page making a fresh player id. */
async function googleSignIn(env: Env, req: Request) {
  const b = await body(req);
  const playerId = playerIdFrom(b);
  const code = typeof b.code === 'string' && b.code.length > 0 && b.code.length <= 512 ? b.code : '';
  const verifier = typeof b.verifier === 'string' && PKCE_VERIFIER.test(b.verifier) ? b.verifier : '';
  const redirectUri = typeof b.redirectUri === 'string' && GOOGLE_REDIRECTS.has(b.redirectUri) ? b.redirectUri : '';
  if (!code || !verifier || !redirectUri) throw new HttpError(400, 'That sign-in link is broken. Try signing in again.');
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new HttpError(503, 'Sign-in is not set up here yet.');
  let token: Response;
  try {
    token = await fetch(env.GOOGLE_TOKEN_URL || GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, code_verifier: verifier, redirect_uri: redirectUri, grant_type: 'authorization_code',
        client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
      }),
    });
  } catch { throw new HttpError(502, 'Could not reach Google. Try again in a minute.'); }
  if (!token.ok) throw new HttpError(400, 'Google did not accept that sign-in. Try signing in again.');
  const sub = googleSubject(((await token.json().catch(() => ({}))) as { id_token?: unknown }).id_token, env.GOOGLE_CLIENT_ID, Date.now() / 1000);
  if (!sub) throw new HttpError(502, 'Google sent back a sign-in this site cannot use. Try again.');
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO accounts (id, provider, provider_user_id, display_name) VALUES (?, 'google', ?, 'Google account')`)
      .bind(crypto.randomUUID(), sub),
    env.DB.prepare('INSERT OR IGNORE INTO players (id) VALUES (?)').bind(playerId),
  ]);
  const account = (await env.DB.prepare(`SELECT id FROM accounts WHERE provider = 'google' AND provider_user_id = ?`).bind(sub).first<{ id: string }>())!;
  const main = await env.DB.prepare('SELECT id FROM players WHERE account_id = ? ORDER BY created_at, id LIMIT 1').bind(account.id).first<{ id: string }>();
  const mainId = main?.id ?? playerId;
  const steps = [env.DB.prepare('UPDATE players SET account_id = ? WHERE id = ?').bind(account.id, playerId)];
  if (mainId !== playerId) {
    steps.push(
      env.DB.prepare('INSERT OR IGNORE INTO league_members (league_id, player_id, joined_at) SELECT league_id, ?, joined_at FROM league_members WHERE player_id = ?').bind(mainId, playerId),
      env.DB.prepare('DELETE FROM league_members WHERE player_id = ?').bind(playerId),
    );
  }
  await env.DB.batch(steps);
  return { playerId: mainId };
}

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === 'POST' && !(await env.WRITE_LIMIT.limit({ key: clientIp(req) })).success) {
    throw new HttpError(429, 'Too many requests. Slow down and try again in a minute.');
  }
  const m = url.pathname.match(/^\/api\/runs\/([0-9a-f-]{36})\/(spin|pick|submit)$/);
  if (req.method === 'POST' && url.pathname === '/api/runs') return json(await startRun(env, req));
  if (req.method === 'POST' && url.pathname === '/api/runs/today') return json(await todaysRun(env, req));
  if (req.method === 'POST' && url.pathname === '/api/me') return json(await me(env, req));
  if (req.method === 'POST' && url.pathname === '/api/auth/google') return json(await googleSignIn(env, req));
  if (req.method === 'POST' && url.pathname === '/api/leagues') return json(await createLeague(env, req));
  const lg = url.pathname.match(/^\/api\/leagues\/(join|leave|mine)$/);
  if (req.method === 'POST' && lg) return json(await { join: joinLeague, leave: leaveLeague, mine: myLeagues }[lg[1] as 'join' | 'leave' | 'mine'](env, req));
  const ls = url.pathname.match(/^\/api\/leagues\/([A-Za-z0-9]{6})$/);
  if (req.method === 'GET' && ls) return json(await leagueStandings(env, leagueCodeFrom(ls[1]), url)); // not cached: a join or a new run shows at once
  if (req.method === 'POST' && url.pathname === '/api/visit') return json(await visit(env, req));
  if (req.method === 'POST' && m) {
    const handler = { spin, pick, submit }[m[2] as 'spin' | 'pick' | 'submit'];
    return json(await handler(env, req, m[1]));
  }
  const po = url.pathname.match(/^\/api\/share\/([0-9a-f-]{36})\/playoffs$/);
  if (req.method === 'GET' && po) {
    if (!UUID.test(po[1])) throw new HttpError(404, 'Not found.');
    const d = await sharedPlayoffs(env, po[1]);
    // The games never change, but the rank sent with them can until the day ends: cache like the share data.
    return json(d, 200, { 'Cache-Control': `public, max-age=${d.final ? 86400 : 300}` });
  }
  const sh = url.pathname.match(/^\/api\/share\/([0-9a-f-]{36})(\/card\.png)?$/);
  if (req.method === 'GET' && sh) {
    if (!UUID.test(sh[1])) throw new HttpError(404, 'Not found.');
    const d = await share(env, sh[1]);
    // A finished day's card never changes again; today's rank can still move, so its card is re-drawn now and then.
    const cache = { 'Cache-Control': `public, max-age=${d.final ? 86400 : 300}` };
    if (!sh[2]) return json(d, 200, cache);
    return new Response(await renderCard(cardAssets, d), {
      headers: { 'Content-Type': 'image/png', 'X-Content-Type-Options': 'nosniff', ...cache },
    });
  }
  // GET /api/team/<PG>-<SG>-<SF>-<PF>-<C>[/card.png]: a free-play five (never saved), for its share page (/f/...).
  // The server works out the OVR itself, so a link can pick the five but not the score.
  const tm = url.pathname.match(/^\/api\/team\/(\d{1,4}(?:-\d{1,4}){4})(\/card\.png)?$/);
  if (req.method === 'GET' && tm) {
    const ids = tm[1].split('-').map(Number);
    if (new Set(ids).size !== 5 || !ids.every(id => BY_ID.has(id))) throw new HttpError(404, 'That is not a team of five different Pokémon.');
    const d = { free: true as const, ids, rating: teamPower(ids.map(id => BY_ID.get(id)!)) };
    const cache = { 'Cache-Control': 'public, max-age=86400' };
    if (!tm[2]) return json(d, 200, cache);
    return new Response(await renderCard(cardAssets, d), {
      headers: { 'Content-Type': 'image/png', 'X-Content-Type-Options': 'nosniff', ...cache },
    });
  }
  if (req.method === 'GET' && url.pathname === '/api/leaderboard') {
    return json(await leaderboard(env, url), 200, { 'Cache-Control': 'public, max-age=30' });
  }
  throw new HttpError(404, 'Not found.');
}

function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers },
  });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    // Echo the caller's origin back only if it is on the allow list (the header holds a single origin).
    const origin = req.headers.get('Origin') ?? '';
    const allowed = env.ALLOWED_ORIGIN.split(',').map(o => o.trim());
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0],
      'Vary': 'Origin',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let res: Response;
    try {
      // Writes must come from the game page itself. Browsers always send Origin on POST and pages can't fake it,
      // so this blocks other websites and casual scripts (a script can forge it, but still can't cheat: see README).
      if (req.method === 'POST' && !allowed.includes(origin)) throw new HttpError(403, 'Requests must come from pokehoops.net.');
      res = await route(req, env);
    } catch (e) {
      if (e instanceof HttpError) res = json({ error: e.message }, e.status);
      else { console.error(e); res = json({ error: 'Something went wrong on our side. Try again.' }, 500); }
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
  // Hourly (wrangler.toml [triggers]): email Wilson the first time a day's visitors break out.
  async scheduled(_c: ScheduledController, env: Env): Promise<void> {
    console.log(JSON.stringify(await checkBreakout(env)));
  },
};
