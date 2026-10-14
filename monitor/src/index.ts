// Scheduled health check for https://pokehoops.net. The quick check (every 5 minutes) only starts the GitHub
// monitor workflow when something looks wrong; that workflow confirms it, opens the "site-down" issue and wakes
// the incident fixer. Every 6 hours the full GitHub check runs regardless.
export interface Env {
  GITHUB_TOKEN: string;
}

const SITE = 'https://pokehoops.net';
const WORKFLOW = 'https://api.github.com/repos/wilsonfong56/poke-hoops/actions/workflows/monitor.yml/dispatches';

/* Returns a list of problems; empty means healthy. */
async function quickCheck(): Promise<string[]> {
  const problems: string[] = [];
  const get = async (path: string) => {
    try {
      return await fetch(SITE + path, { headers: { 'User-Agent': 'poke-hoops-monitor' }, signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      problems.push(`${path}: unreachable (${(e as Error).name})`);
      return null;
    }
  };
  const page = await get('/');
  if (page) {
    const html = await page.text();
    if (page.status !== 200) problems.push(`/: HTTP ${page.status}`);
    else if (!html.includes('<title>Poké Hoops</title>')) problems.push('/: page is missing its title');
    if (!page.headers.get('content-security-policy')) problems.push('/: security headers missing');
  }
  const board = await get('/api/leaderboard');
  if (board) {
    if (board.status !== 200) problems.push(`/api/leaderboard: HTTP ${board.status}`);
    else {
      const data = (await board.json().catch(() => null)) as { entries?: unknown } | null;
      if (!data || !Array.isArray(data.entries)) problems.push('/api/leaderboard: not a leaderboard');
    }
  }
  return problems;
}

async function startGitHubMonitor(env: Env, reason: string): Promise<void> {
  if (!env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN is not set; cannot start the GitHub monitor.');
  const r = await fetch(WORKFLOW, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'poke-hoops-monitor',
    },
    body: JSON.stringify({ ref: 'main', inputs: { drill: 'false' } }),
  });
  if (r.status !== 204) throw new Error(`GitHub refused to start the monitor (${r.status}): ${(await r.text()).slice(0, 200)}`);
  console.log(`started the GitHub monitor: ${reason}`);
}

export default {
  async scheduled(event: ScheduledController, env: Env): Promise<void> {
    // Any schedule other than the 5-minute quick check means "run the full GitHub check now".
    if (event.cron !== '*/5 * * * *') return startGitHubMonitor(env, `scheduled full check (${event.cron})`);
    const problems = await quickCheck();
    if (problems.length === 0) return console.log('healthy');
    // A failure is re-checked once a minute later before waking GitHub, to skip one-off blips.
    await new Promise(r => setTimeout(r, 60_000));
    const again = await quickCheck();
    if (again.length === 0) return console.log(`recovered on recheck: ${problems.join('; ')}`);
    await startGitHubMonitor(env, again.join('; '));
  },
};
