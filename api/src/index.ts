// Poke Hoops daily-run API (Cloudflare Worker + D1).
// The server deals every spin and computes the score; the browser only sends choices.
import data from '../../data/pokemon.json';
import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from 'obscenity';
import { POS, PICKS_PER_SPIN, REROLLS, sample, teamPower, type Mon } from './rules';

export interface Env {
  DB: D1Database;
  ALLOWED_ORIGIN: string;       // comma-separated sites allowed to call the API from a browser
  IP_SALT: string;              // secret: `wrangler secret put IP_SALT` (dev value lives in .dev.vars)
  DAILY_RUNS_PER_IP: string;    // ranked runs one network can start per day
  TURNSTILE_SECRET: string;     // secret: Turnstile widget secret (dev: Cloudflare's always-pass test secret in .dev.vars)
  TURNSTILE_HOSTNAMES: string;  // comma-separated hostnames a token may be issued on (prod: pokehoops.net only)
  TURNSTILE_ALLOW_TEST_KEYS?: string; // "true" in .dev.vars only: accept results Cloudflare marks as test-key results
  WRITE_LIMIT: RateLimit;       // every POST, per IP per minute
  START_LIMIT: RateLimit;       // run starts, per IP per minute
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
type Spin = { id: number; run_id: string; round: number; gen: number; offered: string; picked_pokemon_id: number | null };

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
function teamNameFrom(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new HttpError(400, 'The team name must be text.');
  const name = v.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!name) return null;
  if (name.length > 24 || !TEAM_NAME.test(name)) {
    throw new HttpError(400, 'Team names can be up to 24 letters, numbers and spaces.');
  }
  if (profanity.hasMatch(name)) throw new HttpError(400, 'Please pick a different team name.');
  return name;
}
const MAX_BODY_BYTES = 4096; // the largest real request is a run start with a Turnstile token (up to 2048 chars)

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
async function pickedIds(env: Env, runId: string): Promise<number[]> {
  const { results } = await env.DB
    .prepare('SELECT picked_pokemon_id AS id FROM spins WHERE run_id = ? AND picked_pokemon_id IS NOT NULL ORDER BY round')
    .bind(runId).all<{ id: number }>();
  return results.map(r => r.id);
}
const openSpin = (env: Env, runId: string, round: number) => env.DB
  .prepare('SELECT * FROM spins WHERE run_id = ? AND round = ? AND picked_pokemon_id IS NULL AND rerolled = 0')
  .bind(runId, round).first<Spin>();
// Rerolls used is counted from the spins table, never stored as a counter, so it can't drift out of sync.
async function rerollsLeft(env: Env, runId: string): Promise<number> {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM spins WHERE run_id = ? AND rerolled = 1').bind(runId).first<{ n: number }>();
  return REROLLS - (r?.n ?? 0);
}
const spinView = (s: Spin, rerollsLeft: number) =>
  ({ spinId: s.id, round: s.round, gen: s.gen, offered: JSON.parse(s.offered) as number[], rerollsLeft });

/* Turnstile bot check: the browser sends a single-use token; Cloudflare's siteverify must confirm it, for this
   action, issued on one of our hostnames. Any failure, including siteverify being unreachable, refuses (fails closed). */
const TURNSTILE_ACTION = 'ranked_start';
async function verifyTurnstile(env: Env, req: Request, token: unknown): Promise<void> {
  const refuse = () => new HttpError(403, 'The bot check failed. Reload the page and try Ranked daily again.');
  const hostnames = new Set((env.TURNSTILE_HOSTNAMES ?? '').split(',').map(h => h.trim()).filter(Boolean));
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048 || hostnames.size === 0 || !env.TURNSTILE_SECRET) throw refuse();
  let result: { success?: boolean; action?: string; hostname?: string; metadata?: { result_with_testing_key?: boolean } };
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: clientIp(req) }),
    });
    if (!r.ok) throw new Error(`siteverify ${r.status}`);
    result = await r.json();
  } catch {
    throw refuse();
  }
  // Cloudflare's test secrets return no action; only honoured when .dev.vars opts in. A real secret never returns these.
  const testKey = env.TURNSTILE_ALLOW_TEST_KEYS === 'true' && result.metadata?.result_with_testing_key === true;
  if (result.success !== true || (!testKey && result.action !== TURNSTILE_ACTION) || !hostnames.has(result.hostname ?? '')) throw refuse();
}

/* POST /api/runs  {playerId, 'cf-turnstile-response'} -> start today's run, or resume one still in progress */
async function startRun(env: Env, req: Request) {
  const b = await body(req);
  const playerId = playerIdFrom(b);
  await verifyTurnstile(env, req, b['cf-turnstile-response']);
  const day = today();
  const resume = async () => {
    const run = await env.DB.prepare('SELECT * FROM runs WHERE player_id = ? AND day = ?').bind(playerId, day).first<Run>();
    if (!run) return null;
    if (run.status === 'done') throw new HttpError(409, 'You already played today\'s ranked run.');
    const picks = await pickedIds(env, run.id);
    return { runId: run.id, day, round: picks.length + 1, picks, rerollsLeft: await rerollsLeft(env, run.id), resumed: true };
  };
  const existing = await resume();
  if (existing) return existing;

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
    return { runId: id, day, round: 1, picks: [], rerollsLeft: REROLLS, resumed: false };
  } catch (e) {
    // The UNIQUE (player_id, day) constraint fired: a second request for this player won the race.
    if (!isUniqueViolation(e)) throw e;
    const run = await resume();
    if (!run) throw e;
    return run;
  }
}

/* POST /api/runs/:id/spin  {playerId, reroll?: spinId} -> the current round's roster.
   A reroll names the roster it replaces, so duplicate clicks can only reroll it once. */
async function spin(env: Env, req: Request, runId: string) {
  const b = await body(req);
  const run = await loadRun(env, runId, playerIdFrom(b));
  if (run.status !== 'drafting') throw new HttpError(409, 'This run is finished.');
  const picks = await pickedIds(env, runId);
  const round = picks.length + 1;
  if (round > 5) throw new HttpError(409, 'All five picks are in. Submit your lineup.');

  const open = await openSpin(env, runId, round);
  let left = await rerollsLeft(env, runId);
  if (open && !b.reroll) return spinView(open, left); // repeat request: same roster, nothing new dealt
  if (!open && b.reroll) throw new HttpError(409, 'There is no roster to reroll yet.');
  if (open && b.reroll) {
    if (Number(b.reroll) !== open.id) throw new HttpError(409, 'That roster was already rerolled.');
    // One statement checks and spends the reroll, so a double-clicked reroll can only spend one.
    const res = await env.DB.prepare(
      `UPDATE spins SET rerolled = 1 WHERE id = ? AND rerolled = 0 AND picked_pokemon_id IS NULL
         AND (SELECT COUNT(*) FROM spins WHERE run_id = ? AND rerolled = 1) < ?`,
    ).bind(open.id, runId, REROLLS).run();
    if (res.meta.changes !== 1) throw new HttpError(409, left > 0 ? 'That roster was already rerolled.' : 'No rerolls left.');
    left -= 1;
  }

  const gen = Math.floor(rand() * 9) + 1;
  const offered = sample(MONS.filter(m => m.gen === gen), PICKS_PER_SPIN, new Set(picks), rand).map(m => m.id);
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

/* POST /api/runs/:id/pick  {playerId, pokemonId} */
async function pick(env: Env, req: Request, runId: string) {
  const b = await body(req);
  const run = await loadRun(env, runId, playerIdFrom(b));
  if (run.status !== 'drafting') throw new HttpError(409, 'This run is finished.');
  const pokemonId = Number(b.pokemonId);
  const picks = await pickedIds(env, runId);
  const round = picks.length + 1;
  const open = await openSpin(env, runId, round);
  if (!open) throw new HttpError(409, 'Spin before you pick.');
  if (!(JSON.parse(open.offered) as number[]).includes(pokemonId)) throw new HttpError(400, 'That Pokémon was not offered this round.');
  const res = await env.DB
    .prepare('UPDATE spins SET picked_pokemon_id = ? WHERE id = ? AND picked_pokemon_id IS NULL AND rerolled = 0')
    .bind(pokemonId, open.id).run();
  if (res.meta.changes !== 1) throw new HttpError(409, 'This round was already picked.');
  return { round: round + 1, picks: [...picks, pokemonId] };
}

/* POST /api/runs/:id/submit  {playerId, lineup: {PG, SG, SF, PF, C}, teamName?} -> the server's score */
async function submit(env: Env, req: Request, runId: string) {
  const b = await body(req);
  const run = await loadRun(env, runId, playerIdFrom(b));
  if (run.status !== 'drafting') throw new HttpError(409, 'This run is already submitted.');
  const picks = await pickedIds(env, runId);
  if (picks.length !== 5) throw new HttpError(409, 'Finish all five picks first.');
  const lineup = b.lineup as Record<string, unknown> | undefined;
  const ids = POS.map(p => Number(lineup?.[p]));
  if (new Set(ids).size !== 5 || !ids.every(id => picks.includes(id))) {
    throw new HttpError(400, 'The lineup must place each of your five picks at one position.');
  }
  const teamName = teamNameFrom(b.teamName);
  const rating = teamPower(ids.map(id => BY_ID.get(id)!));
  const res = await env.DB.prepare(
    `UPDATE runs SET pg_id = ?, sg_id = ?, sf_id = ?, pf_id = ?, c_id = ?, rating = ?, team_name = ?, status = 'done',
       finished_at = datetime('now') WHERE id = ? AND status = 'drafting'`,
  ).bind(...ids, rating, teamName, runId).run();
  if (res.meta.changes !== 1) throw new HttpError(409, 'This run is already submitted.');
  const ahead = await env.DB
    .prepare(`SELECT COUNT(*) AS n FROM runs WHERE day = ? AND status = 'done' AND rating > ?`)
    .bind(run.day, rating).first<{ n: number }>();
  return { rating, rank: (ahead?.n ?? 0) + 1 };
}

/* POST /api/visit  {playerId} -> count this browser once for today (daily visitors, free play included) */
async function visit(env: Env, req: Request) {
  const playerId = playerIdFrom(await body(req));
  const day = today();
  await env.DB.prepare('INSERT OR IGNORE INTO visits (day, visitor_id, ip_hash) VALUES (?, ?, ?)')
    .bind(day, playerId, await ipHash(env, clientIp(req), day)).run();
  return { ok: true };
}

/* GET /api/leaderboard?day=YYYY-MM-DD -> top 100, ties share a rank. Cacheable for 30s; the site Worker
   (site/src/index.ts) holds it in Cloudflare's edge cache. */
async function leaderboard(env: Env, url: URL) {
  const day = url.searchParams.get('day') ?? today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new HttpError(400, 'day must look like 2026-10-09.');
  const { results } = await env.DB.prepare(
    `SELECT RANK() OVER (ORDER BY rating DESC) AS rank, rating, team_name, pg_id, sg_id, sf_id, pf_id, c_id
       FROM runs WHERE day = ? AND status = 'done' ORDER BY rating DESC LIMIT 100`,
  ).bind(day).all();
  return { day, entries: results };
}

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === 'POST' && !(await env.WRITE_LIMIT.limit({ key: clientIp(req) })).success) {
    throw new HttpError(429, 'Too many requests. Slow down and try again in a minute.');
  }
  const m = url.pathname.match(/^\/api\/runs\/([0-9a-f-]{36})\/(spin|pick|submit)$/);
  if (req.method === 'POST' && url.pathname === '/api/runs') return json(await startRun(env, req));
  if (req.method === 'POST' && url.pathname === '/api/visit') return json(await visit(env, req));
  if (req.method === 'POST' && m) {
    const handler = { spin, pick, submit }[m[2] as 'spin' | 'pick' | 'submit'];
    return json(await handler(env, req, m[1]));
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
};
