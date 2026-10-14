# Poké Hoops

**What it is:** a browser game where you draft five Pokémon (spin a generation, pick one of six, five rounds) into a basketball starting five, choosing each pick's position as you draft it, then play four playoff series against random teams. Inspired by 82-0.com and LoLdle's Worlds Mayhem.

**How to run:** `python3 build.py` then open `dist/index.html` (single self-contained file; also published as a claude.ai artifact).
Rebuild data from scratch: `python3 build_data.py` (reads `data/*.csv` from PokéAPI), then `build.py`.

**Stack:** vanilla HTML/CSS/JS, no build tooling beyond a Python inliner (Pillow for sprite cropping).

**Key files**
- `src/game.html` — the whole game (ratings, chemistry, type edges, sim, UI). `/*__DATA__*/` and `/*__SPRITES__*/` are filled by build.py.
- `build_data.py` — PokéAPI CSVs -> `data/pokemon.json` (final-stage, non-baby, default forms: 568 Pokémon + type chart).
- `build.py` — crops sprites, base64-inlines them and the data -> `dist/index.html` (~1.8 MB).

**Tuning knobs (src/game.html, mirrored in api/src/rules.ts):** position weights `W`, OVR map `29 + 0.82*raw`, `ROUNDS` (series length + opponent target power 75/79/82/85), legendary acceptance `.05` in `sample()` (= about 1 in 17 spins), sim spread (`d / 3.2`).

**Legendary abilities** (one per legendary, by main type; decided 2026-10-12, count toward the ranked score, which players see as OVR and the code calls `teamPower`):
- Apex (dragon): rated at least 95 at every position.
- Pressure (psychic/ghost/dark/poison): their defender plays 5 OVR worse, scored as +1.0 team OVR each.
- Weather (fire/water/grass/electric/ice): teammates sharing a type get +3 OVR (max +3 each).
- Fortress (steel/rock/ground/bug): no type disadvantage in the playoffs, in either direction. Not part of the team OVR, because that score has no opponent.
- Captain (normal/fighting/fairy/flying): +2 chemistry each, and cancels the 3+ legendaries penalty.

**Changing any scoring rule:** edit it in BOTH `src/game.html` and `api/src/rules.ts`, then run `python3 build.py && node tests/export_fixture.cjs && (cd api && npm test)`. The test fails if the two disagree.
**Balance check:** `NODE_PATH=api/node_modules node tests/balance.cjs 1200` (after `python3 build.py --prod`). Its bots draft each pick into an open position, like players. Measured 2026-10-14 (opponent targets 75/79/82/85): a bot taking the best open rating and rerolling when that's under 80 (team OVR 85.0) wins the series 86% / 81% / 70% / 53% and the title 26%; the same bot without rerolls (OVR 83.1) 83% / 72% / 61% / 48%, title 17%; random drafting 0%. Legendaries in about 1 in 18 spins. Older numbers (2026-10-12, before positions were drafted and before the difficulty change): greedy drafting 27% titles.

**How it relates:** standalone; not part of the Finance repo. `api/` scores daily runs for the leaderboard. In the game, **Ranked daily** goes through the API. **Play** (free play) never touches it, and if the API can't be reached no ranked run starts: the player stays on the home screen with a message, and Play is still available.

**Run the full game locally:** terminal 1: `cd api && npm run dev`. Terminal 2: `cd dist && python3 -m http.server 8000`, then open http://localhost:8000/ (`ALLOWED_ORIGIN` in `api/wrangler.toml` is a comma-separated allow list: localhost, 127.0.0.1 and [::] on port 8000 for dev). For production, build with `POKE_API=https://<worker url> python3 build.py`.
**UI test:** with the API running, `node tests/ui.cjs` drives the real page headlessly: a full ranked run, rank and score shown, the leaderboard, a refused second run, resume after reload (same roster, so no free reroll), server down (no game starts), and free play. It needs `jsdom` (`npm i -D jsdom` in `tests/` or run it from a folder that has it).
The published claude.ai artifact can't call any outside server, so there the daily always plays unranked.

## api/ (daily leaderboard backend)
**What it is:** a Cloudflare Worker + D1 (SQLite) API that deals ranked daily runs and scores them on the server.
**How to run:** `cd api && npm install && cp .dev.vars.example .dev.vars && npm run db:local && npm run dev` (port 8787). `.dev.vars` holds the local CORS origins, a dev IP salt and a high daily cap; production values live in `wrangler.toml` plus the `IP_SALT` secret. Then `node scripts/smoke.mjs` plays runs and tries each cheat. `npm test` checks the scoring matches the game, and `npm run typecheck` runs the TypeScript checks.
**Stack:** TypeScript, Cloudflare Workers, D1, wrangler 4, vitest.
**Key files**
- `api/src/index.ts`: routes. `POST /api/runs` starts or resumes today's run. `POST /api/runs/:id/spin {playerId, reroll?: spinId, kind?: 'gen'|'mons'}`. `POST /api/runs/:id/pick {playerId, pokemonId, position}`. `POST /api/runs/:id/submit {playerId, lineup}`. `GET /api/leaderboard?day=`, cached 30s in browsers and, on a custom domain only, at Cloudflare's edge (the Cache API is a no-op on workers.dev). The cache key is normalized so junk query strings can't force database reads.
- `api/src/rules.ts`: the scoring rules, ported from `src/game.html`. `test/game_fixture.json` was exported from the game's own code, so `npm test` catches drift. If you change formulas in the game, regenerate the fixture.
- `api/migrations/0001_init.sql`: schema. Database constraints enforce one run per player per day, one pick per round and one live roster per round.
**Team names (2026-10-13):** optional, set on the positions screen, sent with the ranked submit. The API allows 1-24 letters, numbers, spaces and `.'&!?-`, and rejects names the `obscenity` English filter matches (it does block e.g. "Cockpit"; spaced-out letters slip through). Blank names get an automatic "<home region> <nickname>" chosen from the lineup, the same for everyone. Stored in `runs.team_name` (migration 0004).
**Profile cards:** any `[data-mon]` button (leaderboard, playoffs, results) shows the Pokémon's types, height, ability, position ratings and base stats on hover (desktop) or tap (phones). The highlighted rating is the position it plays (`data-pos`), or its best one when it has none.
**Positions are drafted (2026-10-14):** each draft card has a button per position; tapping one picks the Pokémon into that slot for good (no Auto-assign or swapping afterwards). Ranked picks send `position`; the API stores it in `spins.picked_position` (migration 0005, one pick per position per run) and `submit` rejects a lineup that moves a pick off its drafted position. Picks made before this change have a NULL position and are placed in their best open slot on resume.
**Play-by-play (2026-10-14):** Tip off / Play game N reveals four moments (`playByPlay()`: opening tip by the taller C, the biggest type edge, halftime score, and the fourth quarter from the winner's side) then the final score. All of it is read off the already-decided game, so it never contradicts the result. Sim the series skips it.
**Stats:** `npm run stats` (from `api/`) prints ranked players per day (new, finished), 7-day actives, all-time players and players who came back on 2+ days, from the production D1. Free play is not counted.
**Abuse limits (2026-10-13):** `WRITE_LIMIT` 120 POSTs/min per IP, `START_LIMIT` 10 run starts/min per IP (Workers rate-limit bindings, enforced per Cloudflare location), and `DAILY_RUNS_PER_IP` (20) ranked runs per network per day, counted via `runs.ip_hash` = SHA-256(IP_SALT | day | IP). Request bodies over 2 KB get 413. Verified against a local instance: the 4th run from one IP with the cap at 3 got 429 while another IP got 200; 130 POSTs in a few seconds gave 120 then 10x 429.
**Deploy:** see `DEPLOY.md`. Live at https://pokehoops.net. `site/src/index.ts` is the front door: it serves the page, applies `site/src/headers.json` (generated by `build.py --prod`), redirects http and www to https://pokehoops.net, caches the leaderboard at the edge, and forwards `/api/*` to the API Worker over the `API` service binding. The API Worker has no public address (since 2026-10-13: workers.dev, preview URLs and api.pokehoops.net removed) and refuses writes whose Origin isn't https://pokehoops.net. `bash tests/security_check.sh` verifies all of this against production. The site is built to `dist/index.html` plus `dist/_headers` (CSP with the inline script's SHA-256, connect-src limited to `POKE_API`).

## Design decisions (Wilson, 2026-10-09)
- **Leaderboard:** daily ranking by team rating. **Ties are fine**, so no tiebreak rule.
- **Spins differ per player** (an RNG game, luck should matter), so the daily is NOT one shared seed. Each player gets one ranked run per day.
- **Planned anti-cheat:** the server deals each spin and records what it offered. On submit it checks the picks were offered and computes the rating itself. Encoding the score on the client was considered and rejected, because the encoder ships to the browser and can be reused to encode a fake score.
**Two kinds of reroll (2026-10-14):** `REROLLS = { gen: 1, mons: 2 }` per run (Wilson's choice), in both `src/game.html` and `api/src/rules.ts`. A generation reroll redraws the generation and its Pokémon; a Pokémon reroll keeps the generation. Neither re-deals a Pokémon thrown back earlier in the same round (the smallest generation, VI, has 38 Pokémon, so 6 new ones always exist). The kind is stored in `spins.reroll_kind` (migration 0006); rerolls from before the split have NULL and count as generation rerolls. `rerollsLeft` in API responses is now `{gen, mons}`.
**Difficulty (2026-10-14):** Wilson's goal: a player who drafts well wins EVERY series more often than not, with each round harder than the last. Opponent targets went from 73/77/81/85 to 75/79/82/85. `makeOpp()` now improves a random five one swap at a time until its Power is within 0.3 of the target; before, it kept the closest of 40 random fives, which never reached the Final's target (82.6 vs 85), so the Final was no harder than the Semifinal. Measured over 1,200 simulated runs: a bot that drafts the best open rating and rerolls when its best option is under 80 (team OVR about 85) wins the series 86% / 80% / 69% / 54% and the title 26% (about 38% before). Without rerolls (team OVR about 83): 82% / 72% / 61% / 45%, title 16%.
**OVR naming and leaderboard (2026-10-14):** players see the ranked score as **OVR** (code still calls it `teamPower`/`rating`); the plain average of position ratings (`teamOvr`) is labelled **Ratings**. The leaderboard pins your own team (with its rank) above the board, shows the top 5 with a Show all button, and no longer shows how many teams played. If your team is outside the API's top 100, it's pinned as rank 100+ from this browser's copy (`lastDaily`, which now also stores the team name).
