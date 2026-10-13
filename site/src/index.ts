// Front door for pokehoops.net. Serves the game page, and forwards /api/* to the API Worker over a
// service binding. The API Worker has no public address of its own: this is the only way in.
import securityHeaders from './headers.json'; // written by build.py (CSP pinned to the page's script hash)

export interface Env {
  ASSETS: Fetcher; // the built page (dist/)
  API: Fetcher;    // service binding to poke-hoops-api
}

const CANONICAL = 'pokehoops.net';

async function api(req: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  if (req.method === 'GET' && url.pathname === '/api/leaderboard') {
    // Edge cache on a normalized key, so junk query strings can't force a database read.
    const day = url.searchParams.get('day') ?? new Date().toISOString().slice(0, 10);
    const key = new Request(`https://${CANONICAL}/api/leaderboard?day=${encodeURIComponent(day)}`);
    const cache = caches.default;
    const hit = await cache.match(key);
    if (hit) {
      // Cached copies come back with the zone's default browser TTL (4 hours); keep browsers at 30s.
      const res = new Response(hit.body, hit);
      res.headers.set('Cache-Control', 'public, max-age=30');
      return res;
    }
    const res = await env.API.fetch(req);
    if (res.ok) ctx.waitUntil(cache.put(key, res.clone()));
    return res;
  }
  return env.API.fetch(req);
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    // One canonical address over HTTPS: http:// and www. both redirect to https://pokehoops.net.
    if (url.hostname.endsWith(CANONICAL) && (url.protocol === 'http:' || url.hostname !== CANONICAL)) {
      url.protocol = 'https:';
      url.hostname = CANONICAL;
      return Response.redirect(url.toString(), 301);
    }
    const res = url.pathname.startsWith('/api/') ? await api(req, env, ctx, url) : await env.ASSETS.fetch(req);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(securityHeaders as Record<string, string>)) out.headers.set(k, v);
    // The link-preview image is shown inside other sites (Reddit, Discord, iMessage), so it must be embeddable.
    if (url.pathname === '/og.png') out.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    return out;
  },
};
