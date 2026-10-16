// Front door for pokehoops.net. Serves the game page, and forwards /api/* to the API Worker over a
// service binding. The API Worker has no public address of its own: this is the only way in.
import securityHeaders from './headers.json'; // written by build.py (CSP pinned to the page's script hash)

export interface Env {
  ASSETS: Fetcher; // the built page (dist/)
  API: Fetcher;    // service binding to poke-hoops-api (poke-hoops-api-staging on staging)
  CANONICAL: string; // this deployment's own address: pokehoops.net, or dev.pokehoops.net on staging
  STAGING?: string;  // "1" on staging: search engines are told not to index it
}

async function api(req: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const range = url.searchParams.get('range') ?? 'day';
  if (req.method === 'GET' && url.pathname === '/api/leaderboard' && (range === 'day' || range === 'week')) { // any other range goes straight to the API's 400
    // Edge cache on a normalized key, so junk query strings can't force a database read.
    const day = url.searchParams.get('day') ?? new Date().toISOString().slice(0, 10);
    // Keyed on this deployment's own address, so staging and production never share a cached leaderboard.
    const key = new Request(`https://${env.CANONICAL}/api/leaderboard?day=${encodeURIComponent(day)}&range=${range}`);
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
    // One canonical address over HTTPS: http:// and www. both redirect to https://<CANONICAL>.
    const host = url.hostname, ours = host === env.CANONICAL || host === `www.${env.CANONICAL}`;
    if (ours && (url.protocol === 'http:' || host !== env.CANONICAL)) {
      url.protocol = 'https:';
      url.hostname = env.CANONICAL;
      return Response.redirect(url.toString(), 301);
    }
    const res = url.pathname.startsWith('/api/') ? await api(req, env, ctx, url) : await env.ASSETS.fetch(req);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(securityHeaders as Record<string, string>)) out.headers.set(k, v);
    // The link-preview image is shown inside other sites (Reddit, Discord, iMessage), so it must be embeddable.
    if (url.pathname === '/og.png') out.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    if (env.STAGING) out.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return out;
  },
};
