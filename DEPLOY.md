# Deploying Poké Hoops to Cloudflare

Two pieces go up, both as Cloudflare Workers: the **API** (`api/`, with a D1 database) and the **site** (`site/`, the built page served as static files).

**Live (deployed 2026-10-13):** site https://pokehoops.net (also www.pokehoops.net and the old https://poke-hoops.wilsonfong56.workers.dev), API https://api.pokehoops.net. The domains are `routes` with `custom_domain = true` in each `wrangler.toml`; Cloudflare creates their DNS records and certificates on deploy. Steps 1-4 below are already done for this account. Everything here fits in Cloudflare's free plan. Run the commands from the `api/` folder unless a step says otherwise.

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
- `curl -sI https://pokehoops.net | grep -i content-security` shows the security policy.
- Open the site, play **Ranked daily**, and confirm the top-right chip says "Ranked daily" and your run appears on the leaderboard.

## Updating later
- Game change: `POKE_API=https://api.pokehoops.net python3 build.py`, then `../api/node_modules/.bin/wrangler deploy` from `site/`.
- API change: `npx wrangler deploy` from `api/`.
- New migration file: `npm run db:remote` before deploying the API.
- Scoring rule change: see "Changing any scoring rule" in `docs/poke-hoops.md`. The game and the API must change together.

## Custom domain notes
- `routes` must sit at the top level of `wrangler.toml`, above any `[section]`. Placed after a section header, TOML files it under that section and wrangler silently deploys without the domain.
- Adding `routes` turns off the Worker's `workers.dev` address unless `workers_dev = true` is set (the site keeps it so old links work; the API doesn't need it).
- The custom domain turns on the leaderboard's 30-second edge cache. Copies served from that cache come back with the zone's default browser TTL (4 hours), so the API resets `Cache-Control` to 30s on cache hits.
