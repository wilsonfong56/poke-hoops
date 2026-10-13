// Poke Hoops daily-run API (Cloudflare Worker + D1).
// The server deals every spin and computes the score; the browser only sends choices.
import data from '../../data/pokemon.json';
import { POS, PICKS_PER_SPIN, REROLLS, sample, teamPower, type Mon } from './rules';

export interface Env {
  DB: D1Database;
  ALLOWED_ORIGIN: string;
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
  try { return await req.json(); } catch { throw new HttpError(400, 'Request body must be JSON.'); }
}
function playerIdFrom(b: Record<string, unknown>): string {
  if (typeof b.playerId !== 'string' || !UUID.test(b.playerId)) throw new HttpError(400, 'playerId must be a UUID.');
  return b.playerId;
}
const isUniqueViolation = (e: unknown) => String(e).includes('UNIQUE constraint failed');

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

/* POST /api/runs  {playerId} -> start today's run, or resume one still in progress */
async function startRun(env: Env, req: Request) {
  const playerId = playerIdFrom(await body(req));
  const day = today();
  await env.DB.prepare('INSERT OR IGNORE INTO players (id) VALUES (?)').bind(playerId).run();
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare('INSERT INTO runs (id, player_id, day) VALUES (?, ?, ?)').bind(id, playerId, day).run();
    return { runId: id, day, round: 1, picks: [], rerollsLeft: REROLLS, resumed: false };
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    // The UNIQUE (player_id, day) constraint fired: this player already has a run today.
    const run = await env.DB.prepare('SELECT * FROM runs WHERE player_id = ? AND day = ?').bind(playerId, day).first<Run>();
    if (!run) throw e;
    if (run.status === 'done') throw new HttpError(409, 'You already played today\'s ranked run.');
    const picks = await pickedIds(env, run.id);
    return { runId: run.id, day, round: picks.length + 1, picks, rerollsLeft: await rerollsLeft(env, run.id), resumed: true };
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

/* POST /api/runs/:id/submit  {playerId, lineup: {PG, SG, SF, PF, C}} -> the server's score */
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
  const rating = teamPower(ids.map(id => BY_ID.get(id)!));
  const res = await env.DB.prepare(
    `UPDATE runs SET pg_id = ?, sg_id = ?, sf_id = ?, pf_id = ?, c_id = ?, rating = ?, status = 'done',
       finished_at = datetime('now') WHERE id = ? AND status = 'drafting'`,
  ).bind(...ids, rating, runId).run();
  if (res.meta.changes !== 1) throw new HttpError(409, 'This run is already submitted.');
  const ahead = await env.DB
    .prepare(`SELECT COUNT(*) AS n FROM runs WHERE day = ? AND status = 'done' AND rating > ?`)
    .bind(run.day, rating).first<{ n: number }>();
  return { rating, rank: (ahead?.n ?? 0) + 1 };
}

/* GET /api/leaderboard?day=YYYY-MM-DD -> top 100, ties share a rank. Cached at the edge for 30s. */
async function leaderboard(env: Env, url: URL) {
  const day = url.searchParams.get('day') ?? today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new HttpError(400, 'day must look like 2026-10-09.');
  const { results } = await env.DB.prepare(
    `SELECT RANK() OVER (ORDER BY rating DESC) AS rank, rating, pg_id, sg_id, sf_id, pf_id, c_id
       FROM runs WHERE day = ? AND status = 'done' ORDER BY rating DESC LIMIT 100`,
  ).bind(day).all();
  return { day, entries: results };
}

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const m = url.pathname.match(/^\/api\/runs\/([0-9a-f-]{36})\/(spin|pick|submit)$/);
  if (req.method === 'POST' && url.pathname === '/api/runs') return json(await startRun(env, req));
  if (req.method === 'POST' && m) {
    const handler = { spin, pick, submit }[m[2] as 'spin' | 'pick' | 'submit'];
    return json(await handler(env, req, m[1]));
  }
  if (req.method === 'GET' && url.pathname === '/api/leaderboard') {
    const cache = caches.default;
    const hit = await cache.match(req);
    if (hit) return hit;
    const res = json(await leaderboard(env, url), 200, { 'Cache-Control': 'public, max-age=30' });
    ctx.waitUntil(cache.put(req, res.clone()));
    return res;
  }
  throw new HttpError(404, 'Not found.');
}

function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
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
      res = await route(req, env, ctx);
    } catch (e) {
      if (e instanceof HttpError) res = json({ error: e.message }, e.status);
      else { console.error(e); res = json({ error: 'Something went wrong on our side. Try again.' }, 500); }
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
};
