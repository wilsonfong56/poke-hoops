# Poké Hoops: rules for any Claude session in this repo

Live at https://pokehoops.net; staging (the `dev` branch) at https://dev.pokehoops.net. Read `DEPLOY.md` and `docs/poke-hoops.md` before changing anything.

## Shipping rule (Wilson, 2026-10-14)
**Only merge into `main` when `dev` runs with no errors.** Concretely:
1. Work on `dev`. Never commit or push to `main` directly; `main` auto-deploys to production.
2. Run `bash scripts/ci.sh` locally, push `dev`, and wait for every check on that exact `dev` commit to finish. All must be `success`: none failing, none pending. If the change adds `api/migrations/*`, apply it to STAGING before pushing (`cd api && npx wrangler d1 migrations apply poke-hoops-staging --remote --env staging`).
2b. The push deploys `dev` to https://dev.pokehoops.net (its own Workers and database). Wait until that page serves the new build, then tell Wilson it's ready to try there; he checks it before anything is merged.
3. Open a PR `dev` -> `main`; merge only when every `test` check on the PR is `success`. "Finished" is not "passed".
4. If the change adds `api/migrations/*`, apply it first (`cd api && npm run db:remote`) and confirm `npx wrangler d1 migrations list poke-hoops --remote` shows nothing pending. Never grep-filter that output.
5. After the merge: both "Workers Builds" checks on the main commit succeed (recheck a few minutes later), `bash tests/security_check.sh --live` ends `0 failed`, then fast-forward `dev` to `main`.

GitHub can't enforce this on a private repo on the free plan; once the repo is public, turn on branch protection for `main` (require the `test` check, no direct pushes).

## Never
- Print or write secrets (`IP_SALT`, `GITHUB_TOKEN` on the monitor Worker, `CLAUDE_CODE_OAUTH_TOKEN` in GitHub). Secret-touching commands use the global wrangler, never `npx`.
- Change production (merge, rollback, Cloudflare settings, database writes) without asking Wilson.

## Learnings
- 2026-10-14: `src/game.html` is one file with one global stylesheet, so a short class name on a new element picks up an existing rule. `.top` is the page header (flex, padding, border), and it broke the draft cards' position buttons. Grep `^\.<name>` before reusing a short class name, and check `tools/phone_shots.py` output by eye, because the tests can't see layout. `phone_shots.py` builds game states by hand (`S = {...}`), so update it whenever the shape of `S` changes.
- 2026-10-14: A green "Workers Builds" check and a fresh `wrangler deployments list` entry do not mean pokehoops.net serves the new page yet: after PR #19, the old HTML came back for about 5 minutes after the deploy. Confirm a release by polling the live page for its build stamp (since 2026-10-14 `build.py` writes `<meta name="build" content="<12-char commit>">`; verified on staging): `until curl -s "https://pokehoops.net/?v=$(date +%s)" | grep -q 'content="<sha12>"'; do sleep 15; done`, with a time limit, not one fetch right after the deploy.
- 2026-10-14: The staging Workers' Builds (branch `dev`) also run on pushes to `main` as "preview" builds and fail there (red "Workers Builds: poke-hoops-staging" checks on the main merge commit), deploying nothing. Staging's last deploy stays the `dev` one. They were harmless but noisy. Wilson turned off "Builds for non-production branches" on both staging Workers (Settings -> Builds, "Previews Base" tab) the same day; on the next main merge, confirm no staging checks appear on the merge commit. On a main merge, judge the release by the two production checks (`Workers Builds: poke-hoops`, `poke-hoops-api`) plus `test`.
- 2026-10-14: `data/pokemon.json` is not every Pokémon: well-known names like Pikachu and Onix are missing, and a test or screenshot that looks one up by name gets `undefined` and fails far from the cause. Check names against the data first (`python3 -c "import json; n={m['name'] for m in json.load(open('data/pokemon.json'))['mons']}; print('X' in n)"`). Also: `MONS` and other top-level `const`s in the page aren't `window` properties, so a harness outside the page's script can't read them (`w.eval('MONS')` works in jsdom).
- 2026-10-15: To take a run off the leaderboard (Wilson asked to remove a playtest team, "PokeHoopsTest"), save the rows first, then delete its `spins` (they reference `runs.id`) and then the `runs` row, in one `wrangler d1 execute --remote`. `/api/leaderboard` is cached for 30 s, so the board keeps showing the run for up to half a minute afterwards. Ask playtesters (people or bots) to use free play, which writes nothing to the database.
- 2026-10-15: The page is about 1.28 MB compressed, because all ~570 sprites are built into it as base64. A Grok playtest reported two load timeouts, but loads measured 0.3–0.6 s, and Wilson ruled page size a non-issue. Don't propose splitting the sprites out unless real players report slow loads.
- 2026-10-15: `npm run stats` (and any `wrangler d1 execute --remote`) answering "fetch failed" is a slow network, not a login or data problem. On Wilson's Wi-Fi, TCP connects to api.cloudflare.com sometimes took 5–19 s while DNS took 3 ms, and Wrangler gives up after about 10 s. `stats.mjs` retries "fetch failed" up to 3 times; for a one-off command, just rerun it.
