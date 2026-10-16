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

/* ---------- share pages: /s/<runId> and its card /s/<runId>.png ----------
   What a shared ranked run links to. Link previews (iMessage, Discord, X, Reddit) show the card; a person who taps
   through sees it too, with one button into the game (tagged ?ref=card so stats can count share-card visits). */
const SHARE = /^\/s\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.png)?$/;
const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
// The share page has no script and shows one image from this site, so it gets its own, tighter policy.
const SHARE_CSP = ["default-src 'none'", "img-src 'self'", "style-src 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com', "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; ');
type Share = { day: string; rating: number; teamName: string | null; rank: number; of: number; final: boolean };

async function sharePage(req: Request, env: Env, ctx: ExecutionContext, id: string, png: boolean): Promise<Response> {
  const apiUrl = `https://${env.CANONICAL}/api/share/${id}${png ? '/card.png' : ''}`;
  if (png) {
    const key = new Request(`https://${env.CANONICAL}/s/${id}.png`);
    const hit = await caches.default.match(key);
    if (hit) {
      // As with the leaderboard, cached copies come back with the zone's 4-hour browser TTL; browsers recheck in 5 minutes.
      const out = new Response(hit.body, hit);
      out.headers.set('Cache-Control', 'public, max-age=300');
      return out;
    }
    const res = await env.API.fetch(new Request(apiUrl));
    if (res.ok) ctx.waitUntil(caches.default.put(key, res.clone()));
    return res;
  }
  const res = await env.API.fetch(new Request(apiUrl));
  const site = `https://${env.CANONICAL}`;
  if (!res.ok) {
    return html(res.status === 404 ? 404 : 502, 'Poké Hoops', `
      <h1>That result isn't here</h1><p>The link may be wrong, or the run was never finished.</p>
      <a class="btn" href="/?ref=card">Play Poké Hoops</a>`, '');
  }
  const d = await res.json() as Share;
  const date = new Date(d.day + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const who = d.teamName ?? 'A Poké Hoops five';
  const standing = `#${d.rank} of ${d.of} on the ${date} daily`;
  const title = `${who}: ${standing}`;
  const blurb = `Team OVR ${d.rating.toFixed(1)}. Draft a Pokémon starting five and see if you can beat it.`;
  const meta = `
<meta name="description" content="${esc(blurb)}">
<meta property="og:site_name" content="Poké Hoops">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(blurb)}">
<meta property="og:url" content="${site}/s/${id}">
<meta property="og:image" content="${site}/s/${id}.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(`${who}'s starting five, ${standing}`)}">
<meta name="twitter:card" content="summary_large_image">`;
  return html(200, title, `
    <p class="kick">Poké Hoops daily · ${esc(date)}</p>
    <h1>${esc(who)}</h1>
    <p>${d.final ? 'Finished' : 'Currently'} <b>#${d.rank} of ${d.of}</b> with a team OVR of <b>${d.rating.toFixed(1)}</b>.</p>
    <img src="/s/${id}.png" width="1200" height="630" alt="${esc(`${who}'s starting five`)}">
    <a class="btn" href="/?ref=card">Draft your five</a>
    <p class="note">A new daily every day at midnight UTC. Free to play, no sign-up.</p>`, meta);
}

function html(status: number, title: string, body: string, meta: string): Response {
  return new Response(`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>${meta}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700&family=Graduate&display=swap" rel="stylesheet">
<style>
:root { --paper: #f3ecdf; --ink: #1d2340; --jersey: #c2362f; --gold: #b5852a; --muted: #5d6280; color-scheme: light dark }
@media (prefers-color-scheme: dark) { :root { --paper: #141826; --ink: #f3ecdf; --muted: #a9adc4; --gold: #d9a43a } }
body { margin: 0; background: var(--paper); color: var(--ink); font: 18px/1.45 system-ui, sans-serif }
main { max-width: 640px; margin: 0 auto; padding: 28px 16px 40px }
.kick { font: 600 15px 'Barlow Condensed', sans-serif; letter-spacing: .08em; text-transform: uppercase; color: var(--gold); margin: 0 }
h1 { font: 34px/1.1 Graduate, serif; color: var(--jersey); margin: 6px 0 10px; overflow-wrap: anywhere }
img { display: block; width: 100%; height: auto; border-radius: 10px; margin: 18px 0 }
.btn { display: block; text-align: center; background: var(--jersey); color: #fff8ec; text-decoration: none;
  font: 700 22px 'Barlow Condensed', sans-serif; padding: 14px; border-radius: 10px }
.note { color: var(--muted); font-size: 15px; text-align: center }
</style></head>
<body><main>${body}</main></body></html>`, {
    status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60' },
  });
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
    const sh = req.method === 'GET' || req.method === 'HEAD' ? url.pathname.match(SHARE) : null;
    const res = sh ? await sharePage(req, env, ctx, sh[1], !!sh[2])
      : url.pathname.startsWith('/api/') ? await api(req, env, ctx, url) : await env.ASSETS.fetch(req);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(securityHeaders as Record<string, string>)) out.headers.set(k, v);
    if (sh) out.headers.set('Content-Security-Policy', SHARE_CSP);
    // Link-preview images are shown inside other sites (Reddit, Discord, iMessage), so they must be embeddable.
    if (url.pathname === '/og.png' || sh?.[2]) out.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    if (env.STAGING) out.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return out;
  },
};
