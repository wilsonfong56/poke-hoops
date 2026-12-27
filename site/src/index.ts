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
  if (req.method === 'GET' && url.pathname === '/api/leaderboard' && (range === 'day' || range === 'week' || range === 'perfect')) { // any other range goes straight to the API's 400
    // Edge cache on a normalized key, so junk query strings can't force a database read. The 16-0 club has no day.
    const day = range === 'perfect' ? 'all' : url.searchParams.get('day') ?? new Date().toISOString().slice(0, 10);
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

/* ---------- share pages: /s/<runId> (a ranked run) and /f/<PG>-<SG>-<SF>-<PF>-<C> (a free-play five) ----------
   What a shared result links to; each has its card at the same path + .png. Link previews (iMessage, Discord, X,
   Reddit) show the card; a person who taps through sees it too, with one button into the game (tagged ?ref=card or
   ?ref=free-card so stats can count share-card visits). */
const SHARE = /^\/(s|f)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{1,4}(?:-\d{1,4}){4})(\.png)?$/;
const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
// The share page has no script and shows one image from this site, so it gets its own, tighter policy.
const SHARE_CSP = ["default-src 'none'", "img-src 'self'", "style-src 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com', "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; ');
type PlayoffRecord = { wins: number; losses: number; rounds: number; champion: boolean };
type Share = { day: string; rating: number; teamName: string | null; rank: number; of: number; final: boolean; record: PlayoffRecord | null };
const ROUND_NAMES = ['Play-In', 'First Round', 'Second Round', 'Conf Finals', 'Finals'];
// The playoff record in words, the same as the game's (src/game.html recordText); '' for runs from before it was kept.
function recordLine(r: PlayoffRecord | null): string {
  if (!r || !Number.isInteger(r.rounds) || r.rounds < 1 || r.rounds > ROUND_NAMES.length) return '';
  if (r.champion) return r.losses ? `Won the title, going ${r.wins}-${r.losses} in the playoffs.` : `Won the title ${r.wins}-0: a perfect run.`;
  return r.rounds === 1 ? 'Went out in the Play-In.' : `Went ${r.wins}-${r.losses} in the playoffs and lost in the ${ROUND_NAMES[r.rounds - 1]}.`;
}

const notFound = () => html(404, 'Poké Hoops', `
  <h1>That result isn't here</h1><p>The link may be wrong, or the run was never finished.</p>
  <a class="btn" href="/?ref=card">Play Poké Hoops</a>`, '');

async function sharePage(req: Request, env: Env, ctx: ExecutionContext, kind: string, id: string, png: boolean): Promise<Response> {
  const free = kind === 'f';
  if (free !== /^\d{1,4}(?:-\d{1,4}){4}$/.test(id)) return notFound(); // /s/ takes a run id, /f/ five Pokémon ids
  const apiUrl = `https://${env.CANONICAL}/api/${free ? 'team' : 'share'}/${id}${png ? '/card.png' : ''}`;
  if (png) {
    const key = new Request(`https://${env.CANONICAL}/${kind}/${id}.png`);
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
  if (!res.ok) return res.status === 404 ? notFound() : html(502, 'Poké Hoops', '<h1>Something went wrong</h1><a class="btn" href="/">Play Poké Hoops</a>', '');
  const site = `https://${env.CANONICAL}`, ref = free ? 'free-card' : 'card';
  let kicker, who, title, line;
  const ovr = (await res.clone().json() as { rating: number }).rating.toFixed(1);
  if (free) {
    kicker = 'Poké Hoops · free play';
    who = `Team OVR ${ovr}`;
    title = `A Pokémon starting five with a team OVR of ${ovr}`;
    line = `A Pokémon starting five drafted in free play, with a team OVR of <b>${ovr}</b>.`;
  } else {
    const d = await res.json() as Share;
    const date = new Date(d.day + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    kicker = `Poké Hoops daily · ${date}`;
    who = d.teamName ?? 'A Poké Hoops five';
    title = `${who}: #${d.rank} of ${d.of} on the ${date} daily`;
    line = `${d.final ? 'Finished' : 'Currently'} <b>#${d.rank} of ${d.of}</b> with a team OVR of <b>${ovr}</b>. ${esc(recordLine(d.record))}`;
  }
  const blurb = `Team OVR ${ovr}. Draft a Pokémon starting five and see if you can beat it.`;
  const meta = `
<meta name="description" content="${esc(blurb)}">
<meta property="og:site_name" content="Poké Hoops">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(blurb)}">
<meta property="og:url" content="${site}/${kind}/${id}">
<meta property="og:image" content="${site}/${kind}/${id}.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(`${title}: the five Pokémon standing on a court`)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(blurb)}">
<meta name="twitter:image" content="${site}/${kind}/${id}.png">
<meta name="twitter:image:alt" content="${esc(`${title}: the five Pokémon standing on a court`)}">`;
  return html(200, title, `
    <p class="kick">${esc(kicker)}</p>
    <h1>${esc(who)}</h1>
    <p>${line}</p>
    <img src="/${kind}/${id}.png" width="1200" height="630" alt="${esc(`${who}: the starting five`)}">
    <a class="btn" href="/?ref=${ref}">Draft your five</a>
    <p class="note">A new daily every day at midnight UTC. Free to play, no sign-up.</p>`, meta);
}

/* ---------- league invites: /l/<code> ----------
   What a league's invite link opens: the league's name and size, and one button into the game that opens the league
   so the visitor can join (/?league=<code>, tagged ?ref=league so stats can count invite visits). The link preview
   uses the site's own picture. */
const LEAGUE = /^\/l\/([A-Za-z0-9]{6})$/;
async function leaguePage(env: Env, code: string): Promise<Response> {
  const missing = html(404, 'Poké Hoops', `
  <h1>That league isn't here</h1><p>Check the link with the friend who sent it.</p>
  <a class="btn" href="/?ref=league">Play Poké Hoops</a>`, '');
  const res = await env.API.fetch(new Request(`https://${env.CANONICAL}/api/leagues/${code.toUpperCase()}`));
  if (res.status === 400 || res.status === 404) return missing;
  if (!res.ok) return html(502, 'Poké Hoops', '<h1>Something went wrong</h1><a class="btn" href="/">Play Poké Hoops</a>', '');
  const d = await res.json() as { code: string; name: string; members: number };
  const site = `https://${env.CANONICAL}`;
  const title = `Join ${d.name}, a Poké Hoops league`;
  const blurb = `${d.members} player${d.members === 1 ? '' : 's'} so far. Draft a Pokémon starting five on the ranked daily, and the league ranks you against your friends.`;
  const meta = `
<meta name="description" content="${esc(blurb)}">
<meta property="og:site_name" content="Poké Hoops">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(blurb)}">
<meta property="og:url" content="${site}/l/${d.code}">
<meta property="og:image" content="${site}/og.png?v=2">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(blurb)}">
<meta name="twitter:image" content="${site}/og.png?v=2">`;
  return html(200, title, `
    <p class="kick">Poké Hoops league · code ${esc(d.code)}</p>
    <h1>${esc(d.name)}</h1>
    <p>${esc(blurb)}</p>
    <p>Each day, everyone plays the same ranked daily. The league ranks its players by team OVR today, and by their total OVR over the last 7 days.</p>
    <a class="btn" href="/?league=${encodeURIComponent(d.code)}&amp;ref=league">Join the league</a>
    <p class="note">Free to play, no sign-up. A new daily every day at midnight UTC.</p>`, meta);
}

/* ---------- /privacy: what the game keeps (Google's sign-in setup links here) ---------- */
const privacyPage = () => html(200, 'Privacy · Poké Hoops', `
    <p class="kick">Poké Hoops</p>
    <h1>Privacy</h1>
    <p>Poké Hoops is a free fan game. It has no ads and no trackers, and it never sells or shares data.</p>
    <p><b>What it keeps.</b> A random id made by your browser (no name, no email), the ranked runs you play (your five Pokémon, team name, scores and playoff games), the names of leagues you start and which leagues you are in, and, for counting daily visitors, the day of each visit with where the link came from and a salted one-way hash of your network address that changes every day.</p>
    <p><b>Signing in with Google is optional.</b> If you do, Google tells the game only an account number for your Google account. The game never sees your email, name or picture, and keeps that number only to link your browsers together.</p>
    <p><b>Where it lives.</b> On Cloudflare, which hosts the game. Your browser keeps your id and your free-play stats in its own storage.</p>
    <p><b>Removing it.</b> Clearing this site's data in your browser gives you a fresh anonymous id. To have your runs and sign-in removed from the server, open an issue at <a href="https://github.com/wilsonfong56/poke-hoops/issues">github.com/wilsonfong56/poke-hoops/issues</a> with your team name and the day you played.</p>
    <a class="btn" href="/">Play Poké Hoops</a>
    <p class="note">Updated December 27, 2026.</p>`, '<meta name="description" content="What Poké Hoops keeps, and what it never does.">');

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
    const page = req.method === 'GET' || req.method === 'HEAD';
    const sh = page ? url.pathname.match(SHARE) : null, lg = page ? url.pathname.match(LEAGUE) : null;
    const privacy = page && url.pathname === '/privacy';
    const res = sh ? await sharePage(req, env, ctx, sh[1], sh[2], !!sh[3])
      : lg ? await leaguePage(env, lg[1])
      : privacy ? privacyPage()
      // Google sends people back to /auth/google?code=...: that is the game page, which finishes the sign-in.
      : page && url.pathname === '/auth/google' ? await env.ASSETS.fetch(new Request(new URL('/', url), req))
      : url.pathname.startsWith('/api/') ? await api(req, env, ctx, url) : await env.ASSETS.fetch(req);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(securityHeaders as Record<string, string>)) out.headers.set(k, v);
    if (sh || lg || privacy) out.headers.set('Content-Security-Policy', SHARE_CSP);  // the invite page has no script either
    // Link-preview images are shown inside other sites (Reddit, Discord, iMessage), so they must be embeddable.
    if (url.pathname === '/og.png' || sh?.[3]) out.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    if (env.STAGING) out.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return out;
  },
};
