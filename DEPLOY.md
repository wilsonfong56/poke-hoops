# Deploying Poké Hoops to Cloudflare

Two pieces go up, both as Cloudflare Workers: the **API** (`api/`, with a D1 database) and the **site** (`site/`, the built page served as static files).

**Live (deployed 2026-10-13):** site https://poke-hoops.wilsonfong56.workers.dev, API https://poke-hoops-api.wilsonfong56.workers.dev. Steps 1-4 below are already done for this account. Everything here fits in Cloudflare's free plan. Run the commands from the `api/` folder unless a step says otherwise.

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

6. **Build the site against that API** (from the project root). This also writes `dist/_headers`, whose security policy only allows calls to this API:
   ```bash
   cd .. && POKE_API=https://poke-hoops-api.<you>.workers.dev python3 build.py
   ```

7. **Deploy the site** (from `site/`, which serves `dist/` including the `_headers` security policy):
   ```bash
   cd site && ../api/node_modules/.bin/wrangler deploy
   ```
   Don't use `wrangler pages project create`: in wrangler 4.149 it deploys whatever Worker config is in the current folder (run from `api/` it published a second copy of the API).

8. **Allow the site in the API.** Put the site's address from step 7 in `ALLOWED_ORIGIN` in `api/wrangler.toml` and run `npx wrangler deploy` from `api/` again. Otherwise browsers will refuse the API's responses.

## Check it worked
- `curl -sI https://poke-hoops.wilsonfong56.workers.dev | grep -i content-security` shows the security policy.
- Open the site, play **Ranked daily**, and confirm the top-right chip says "Ranked daily" and your run appears on the leaderboard.

## Updating later
- Game change: `POKE_API=https://poke-hoops-api.wilsonfong56.workers.dev python3 build.py`, then `../api/node_modules/.bin/wrangler deploy` from `site/`.
- API change: `npx wrangler deploy` from `api/`.
- New migration file: `npm run db:remote` before deploying the API.
- Scoring rule change: see "Changing any scoring rule" in `docs/poke-hoops.md`. The game and the API must change together.

## Optional: custom domain
Attaching a domain you own to the Worker turns on its 30-second edge cache for the leaderboard (Cloudflare's cache does nothing on `workers.dev`). Until then, browsers still cache the leaderboard for 30 seconds each.
