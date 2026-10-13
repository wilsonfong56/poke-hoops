# Deploying Poké Hoops to Cloudflare

Two pieces go up: the **API** (a Worker with a D1 database) and the **site** (a static page on Cloudflare Pages). Everything here fits in Cloudflare's free plan. Run the commands from the `api/` folder unless a step says otherwise.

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

7. **Create and deploy the site:**
   ```bash
   cd api && npx wrangler pages project create poke-hoops --production-branch main
   npx wrangler pages deploy ../dist --project-name poke-hoops
   ```

8. **Check the site's address.** If it is not exactly `https://poke-hoops.pages.dev` (Cloudflare adds a suffix when a name is taken), put the real address in `ALLOWED_ORIGIN` in `api/wrangler.toml` and run `npx wrangler deploy` again. Otherwise browsers will refuse the API's responses.

## Check it worked
- `curl -sI https://poke-hoops.pages.dev | grep -i content-security` shows the security policy.
- Open the site, play **Ranked daily**, and confirm the top-right chip says "Ranked daily" and your run appears on the leaderboard.

## Updating later
- Game change: `POKE_API=<api url> python3 build.py`, then `npx wrangler pages deploy ../dist --project-name poke-hoops` from `api/`.
- API change: `npx wrangler deploy` from `api/`.
- New migration file: `npm run db:remote` before deploying the API.
- Scoring rule change: see "Changing any scoring rule" in `docs/poke-hoops.md`. The game and the API must change together.

## Optional: custom domain
Attaching a domain you own to the Worker turns on its 30-second edge cache for the leaderboard (Cloudflare's cache does nothing on `workers.dev`). Until then, browsers still cache the leaderboard for 30 seconds each.
