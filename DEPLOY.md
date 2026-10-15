# Deploying Poké Hoops to Cloudflare

Two pieces go up, both as Cloudflare Workers: the **API** (`api/`, with a D1 database) and the **site** (`site/`, the built page served as static files).

**Live:** https://pokehoops.net. The site Worker (`site/`) owns pokehoops.net and www (custom domains, created on deploy) and forwards `/api/*` to the API Worker over a service binding. The API Worker has no public address: `workers_dev = false`, `preview_urls = false`, no routes. Steps 1-4 below are already done for this account.

## One-time setup

1. **Log in** (opens your browser):
   ```bash
   cd api && npm install && npx wrangler login
   ```

2. **Create the database**, then copy the `database_id` it prints into `api/wrangler.toml` (replacing the zeros):
   ```bash
   npx wrangler d1 create poke-hoops
   ```

3. **Create the tables** in the real database:
   ```bash
   npm run db:remote
   ```

4. **Set the IP salt.** This secret makes the stored IP hashes impossible to reverse. Generate it and never commit it:
   ```bash
   openssl rand -hex 32 | npx wrangler secret put IP_SALT
   ```

5. **Deploy the API.** On first deploy, wrangler may ask you to pick a `workers.dev` subdomain. It prints the API's URL at the end, something like `https://poke-hoops-api.<you>.workers.dev`:
   ```bash
   npx wrangler deploy
   ```

6. **Build the site for production** (from the project root). The page calls `/api` on its own origin, and the security headers (CSP pinned to the script's hash, HSTS and the rest) go to `site/src/headers.json` for the site Worker to apply:
   ```bash
   cd .. && python3 build.py --prod
   ```

7. **Deploy the site** (after the API, since it binds to it by name):
   ```bash
   cd site && ../api/node_modules/.bin/wrangler deploy
   ```
   Don't use `wrangler pages project create`: in wrangler 4.149 it deploys whatever Worker config is in the current folder.

## Bot check (removed 2026-10-13)
Ranked starts used to require a Cloudflare Turnstile token. It was removed because its checkbox sometimes appeared on page load, and starting a run should never wait. Abuse is bounded by the per-IP rate limits, the 20 ranked runs per network per day, and server-side scoring. The widget (sitekey `0x4AAAAAAFV2TETIP1OcM0sE`) and the `TURNSTILE_SECRET` Worker secret are unused. To bring it back, see commit history and `.claude/skills/turnstile-spin/SKILL.md`.

## 24/7 monitoring and incident fixer
- **Timer: the `poke-hoops-monitor` Cloudflare Worker (`monitor/`)** runs a quick check every 5 minutes (page loads with its title and security headers, leaderboard answers). If it fails twice a minute apart, it starts the GitHub monitor through the API; every 6 hours it starts the full check anyway. It needs the Worker secret `GITHUB_TOKEN`: a fine-grained token for this repo only, with "Actions: read and write". Deploy changes by hand: `cd monitor && ../api/node_modules/.bin/wrangler deploy` (it is not connected to Workers Builds). GitHub's own cron was dropped: in 3.5 hours after setup it never fired once.
- `.github/workflows/monitor.yml` runs `tests/security_check.sh --live` against https://pokehoops.net when started. A failure must repeat 60 seconds later to count. Then it opens one GitHub issue labelled `site-down` (GitHub emails you) and wakes the fixer; when checks pass again it closes the issue.
- `.github/workflows/incident-fixer.yml` runs Claude (claude-code-action) on the incident: it re-checks, reads the code and recent changes, and either opens a pull request into `main` (only if `scripts/ci.sh` passes) or comments the manual fix. It never merges or pushes to `main`; a guard step fails loudly if `main` changes during its run. Pull requests opened by a workflow don't trigger CI, so the fixer runs `scripts/ci.sh` itself.
- Needs the repo secret `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`, uses your Claude plan; reported to last about a year).
- Fire drill: Actions -> Site monitor -> Run workflow -> tick "Fire drill". It opens a `[Drill]` issue, the fixer comments, and the next real check closes it.
- Minutes: about 4 runs a day (~120 a month) plus incidents, far inside the private-repo free 2,000.

## Breakout-day email (added 2026-10-15)
The API Worker runs `src/alerts.ts` every hour at :05 (`[triggers]` in `api/wrangler.toml`). When today's visitors so far reach **at least 100 and at least 2x the average of the previous 7 days with visits**, it emails Wilson once (the `alerts` table, migration 0007, records each send). Production only: staging has no `send_email` binding and `crons = []`.
- Needs Email Routing on pokehoops.net with Wilson's address as a verified destination (the binding can only send to verified addresses, which is free), and the secret `ALERT_TO` set to that address: `cd api && wrangler secret put ALERT_TO` (global wrangler). Without the secret it skips quietly.
- Sends from `alerts@pokehoops.net` (the binding allows no other sender). Thresholds: `BREAKOUT_MIN_VISITORS`, `BREAKOUT_MULTIPLE` in `src/alerts.ts`.
- Each run logs its counts as one JSON line (`wrangler tail poke-hoops-api`). Test locally: `npx wrangler dev --test-scheduled --var ALERT_TO:you@example.com`, then `curl "http://localhost:8787/__scheduled?cron=5+*+*+*+*"` (local sends are simulated and written under `.wrangler/tmp/email`).

## Engineer and QA workflows (added 2026-10-14)
The engineer and QA from `docs/team/` run as GitHub Actions, not as desktop bots, because a token stored on the Grok bot computer is readable by every bot there. Credentials stay in GitHub and each job declares its own permissions.
- **Start:** label an issue `ready` (only Wilson's label counts). `.github/workflows/engineer.yml`: Claude builds the change in a job with a **read-only** token, then a job with no AI checks that `scripts/ci.sh` passed and nothing under `.github/` changed, pushes branch `agent/issue-<n>-<run>`, opens a PR into `dev` labelled `needs-review`, starts CI on it and wakes QA.
- **QA:** `.github/workflows/qa.yml` (event `qa-review`). Claude reviews the diff (read-only) while CI runs; a no-AI job merges into `dev` only if CI passed, the review passed, and the PR adds no migration, no `scripts/ci.sh` change and nothing under `.github/` (those wait for Wilson). It then waits for dev.pokehoops.net to serve the merge commit, runs the smoke, UI, balance and phone-screenshot checks against staging, and Claude reads the results. The last job posts the report, labels the PR `qa-passed`/`qa-failed`, and marks the issue `ready-to-ship` with a mention for Wilson.
- **Redo:** label the issue `ready` again. With the PR still open, the engineer adds commits to its branch after reading QA's report.
- **What can't happen:** neither workflow can merge into `main` or deploy production. Claude never holds a token that can write, and the merge job only merges PRs whose base is `dev`. Each engineer run checks `main` didn't move.
- Re-run QA by hand: `gh api repos/wilsonfong56/poke-hoops/dispatches -f event_type=qa-review -F "client_payload[pr]=<n>"`.
- Pushes, merges and PRs made with a workflow's token don't start other workflows, so both start `ci.yml` themselves (`workflow_dispatch`).
- **Build stamp:** `build.py` puts `<meta name="build" content="<first 12 of the commit>">` in the page (from Workers Builds' `WORKERS_CI_COMMIT_SHA`, else `git rev-parse HEAD`). To confirm a deploy, poll the live page for it: `curl -s "https://pokehoops.net/?v=$(date +%s)" | grep -o '<meta name="build"[^>]*>'`.

## Staging: dev.pokehoops.net (added 2026-10-14)
The `dev` branch runs at https://dev.pokehoops.net, so a change can be tried on a phone before it reaches production. It's a separate copy of everything: Workers `poke-hoops-staging` (site) and `poke-hoops-api-staging` (API, no public address), D1 database `poke-hoops-staging`, its own `IP_SALT` secret and rate-limit namespaces (1003/1004). Configured as `[env.staging]` in `site/wrangler.toml` and `api/wrangler.toml`. It shows a "Staging" badge in the bottom-left corner (any hostname starting with `dev.`), answers `X-Robots-Tag: noindex`, and its daily ranked cap is 100 per network instead of 20.
- Deploy by hand: `python3 build.py --prod`, then `npx wrangler deploy --env staging` from `api/`, then `../api/node_modules/.bin/wrangler deploy --env staging` from `site/`.
- Automatic deploys come from Workers Builds on each staging Worker, connected to branch `dev`: API root `api`, build `npm ci`, deploy `npx wrangler deploy --env staging`; site root `/`, build `pip install pillow && python3 build.py --prod && cd api && npm ci`, deploy `cd site && ../api/node_modules/.bin/wrangler deploy --env staging`.
- End-to-end against staging (writes only to the staging database): `node api/scripts/smoke.mjs https://dev.pokehoops.net https://dev.pokehoops.net` and `SITE=https://dev.pokehoops.net/ NODE_PATH=api/node_modules node tests/ui.cjs`. Run them before merging anything that changes the API or the page.
- Fake leaderboard data: `node scripts/seed_staging.mjs` (from `api/`) adds 12 finished ranked runs a day for yesterday (the home screen shows yesterday's #1), today and the next 20 days, from 40 fake players, scored by the server's own `rules.ts`. Re-run it every few weeks to keep the board filled; `--days N --teams N` change the amounts and `--clear` removes them all. Fake ids start with `5eed0000-` and the script only ever targets `poke-hoops-staging`, so real runs and production are never touched.
- Migrations: `npx wrangler d1 migrations apply poke-hoops-staging --remote --env staging` (from `api/`), before pushing a `dev` commit that needs them.
- `site/src/index.ts` reads its own address from the `CANONICAL` var, which drives the http/www redirect and the leaderboard cache key. A hard-coded `pokehoops.net` would redirect staging to production and serve it production's cached leaderboard.

## Branches and CI/CD
- Work on **`dev`**. Every push runs `.github/workflows/ci.yml` (= `scripts/ci.sh`). Merge `dev` into **`main`** through a pull request once CI is green; `main` is what production runs.
- Branch protection (require CI before merging into `main`) needs the repo to be public on a free GitHub plan.
- Cloudflare Workers Builds (connected in the dashboard) should deploy from `main` only, with non-production branch builds off. Suggested settings:
  - **poke-hoops-api**: root directory `api`, build command `npm ci`, deploy command `npx wrangler deploy`.
  - **poke-hoops** (site): root directory `/`, build command `pip install pillow && python3 build.py --prod && cd api && npm ci`, deploy command `cd site && ../api/node_modules/.bin/wrangler deploy`. Check the first build log: the site build needs Python 3 with Pillow.
- If Cloudflare's "Workers Builds" checks turn red on `main` while the deploys themselves happened (compare `wrangler deployments list` with the merge times), Cloudflare lost its link to GitHub after deploying (dashboard banner: "Error fetching GitHub User or Organization details"). Disconnecting and reconnecting the repo under each Worker's Settings -> Builds fixed it on 2026-10-14; it doesn't touch the running site.
- D1 migrations are not applied by CI/CD. Run `npm run db:remote` from `api/` before merging a change that adds a migration, then confirm `npx wrangler d1 migrations list poke-hoops --remote` shows nothing pending. Merging first means the new code queries a column that doesn't exist yet (this broke the leaderboard for ~5 minutes on 2026-10-13).

## Check it worked
- `bash tests/security_check.sh` runs 40 checks against the live site and must end with `0 failed`.
- Open the site, play **Ranked daily**, and confirm the top-right chip says "Ranked daily" and your run appears on the leaderboard.

## Updating later
- Game change: `python3 build.py --prod`, then `../api/node_modules/.bin/wrangler deploy` from `site/`, then `python3 build.py` to put your local copy back in dev mode.
- API change: `npx wrangler deploy` from `api/`.
- New migration file: `npm run db:remote` before deploying the API.
- Scoring rule change: see "Changing any scoring rule" in `docs/poke-hoops.md`. The game and the API must change together.

## Custom domain notes
- `routes` must sit at the top level of `wrangler.toml`, above any `[section]`. Placed after a section header, TOML files it under that section and wrangler silently deploys without the domain.
- Removing a custom domain from `wrangler.toml` does NOT delete it. Delete it through the API: list with `GET /accounts/<id>/workers/domains` and remove with `DELETE /accounts/<id>/workers/domains/<domain id>`, authenticating with `npx wrangler auth token`. (That is how api.pokehoops.net was removed on 2026-10-13.)
- Copies served from Cloudflare's edge cache come back with the zone's default browser TTL (4 hours), so the site Worker resets the leaderboard's `Cache-Control` to 30s on cache hits.
- `wrangler dev` presents requests with the route's hostname, so run the site locally with `--local-upstream localhost:<port>` or the http-to-https redirect fires.

## Local test of the production setup
```bash
cd site && ../api/node_modules/.bin/wrangler dev -c wrangler.toml -c ../api/wrangler.toml --port 8790 --local-upstream localhost:8790
node ../api/scripts/smoke.mjs http://localhost:8790 http://localhost:8790
SITE=http://localhost:8790/ node ../tests/ui.cjs
```
Build with `python3 build.py --prod` first. `http://localhost:8790` is in `.dev.vars.example`'s allowed origins.
