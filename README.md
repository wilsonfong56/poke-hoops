# Poké Hoops

Draft five Pokémon into a basketball starting five, one pick per position, and get through an NBA-style playoff run (a Play-In, then four best-of-7 rounds) against random teams. A perfect run is 16-0. A ranked daily mode puts your team on a global leaderboard.

**Play it:** https://pokehoops.net

Inspired by [82-0](https://www.82-0.com/) and LoLdle's Worlds Mayhem. Unofficial fan game: Pokémon names and sprites belong to Nintendo, Game Freak and The Pokémon Company. Stats come from [PokéAPI](https://pokeapi.co/).

## How it plays
1. **Draft:** spin a generation (I to IX) and take one of six Pokémon from it. Five rounds, one generation reroll and two Pokémon rerolls (same generation, new faces). Legendaries are rare (about 1 in 17 spins) and each has an ability.
2. **Positions:** each Pokémon gets a rating at PG, SG, SF, PF and C from its base stats and height. You draft each pick straight into an open position, and it stays there. Chemistry rewards type variety and teammates from the same region.
3. **Playoffs:** a single-game Play-In, then four best-of-7 rounds (First Round, Second Round, Conference Finals, Finals) against opponents that get stronger each round. Type matchups at each position matter. Tip off plays a game out move by move; Sim the series skips to the results.

## Architecture
| Part | What it does | Stack |
|---|---|---|
| `src/game.html` | The whole game: ratings, chemistry, abilities, simulation, UI | Vanilla JS, one self-contained page |
| `build.py`, `build_data.py` | Turn PokéAPI CSVs and sprites into one ~1.8 MB HTML file | Python, Pillow |
| `api/` | Ranked daily runs and the leaderboard | TypeScript, Cloudflare Workers, D1 (SQLite) |
| `site/` | Front door for pokehoops.net: serves the page, adds security headers, redirects http and www, and forwards `/api/*` to the API | TypeScript, Cloudflare Workers static assets + a service binding |

**The server never trusts the browser.** In ranked mode the server deals every spin and records what it offered, accepts a pick only if it was offered, and computes the score itself from the lineup. A score sent by the browser is ignored.

**Database constraints instead of code checks.** One run per player per day, one pick per round, and one live roster per round are unique constraints, so two requests arriving at the same moment cannot sneak past a check.

**Requests are safe to repeat.** Repeating a spin returns the same roster, and a reroll must name the roster it replaces, so a double-click or a page reload can't get a free reroll. A test fires three rerolls at once and checks that exactly one is spent.

**The game survives an API outage.** Free play runs entirely in the browser. If the API is down, ranked mode says so and doesn't start, and nothing else breaks. The leaderboard is cached at Cloudflare's edge for 30 seconds, so most reads never reach the database.

## Security
- **The API has no public address.** It is reachable only from the site Worker over an internal service binding, at `pokehoops.net/api`. Writes are refused unless they come from the pokehoops.net page (Origin check).
- **One canonical address over HTTPS:** `http://` and `www.` redirect to `https://pokehoops.net`, with HSTS.
- **Abuse limits:** per-IP rate limits on every write, plus a daily cap on ranked runs per network, so a script can't farm the leaderboard with throwaway players. Raw IPs are never stored, only a salted hash that changes daily.
- **Input handling:** every query is parameterized, request bodies are size-capped and type-checked, and text from the network is escaped before it reaches the page.
- **Content Security Policy:** the site allows only its own script (pinned by its SHA-256 hash), Google Fonts, inline sprites, and calls to its own origin; no outside scripts or frames. It cannot be framed, and cross-origin isolation headers are set.
- **No secrets in the repo:** the IP salt is a Cloudflare secret; player IDs never appear on the leaderboard.
- **Known limit:** players are anonymous, so a new browser profile is a new player (within the per-network cap). Sign-in would close that gap.

## Run it locally
```bash
python3 build.py                                  # builds dist/index.html (needs Pillow)
cd api && npm install && cp .dev.vars.example .dev.vars && npm run db:local && npm run dev   # API on :8787
cd dist && python3 -m http.server 8000            # open http://localhost:8000/
```

## Tests
`bash scripts/ci.sh` runs everything below plus typechecks, the production build and a dependency audit. GitHub Actions runs it on every push to `dev` and `main` and on pull requests into `main`.

- `cd api && npm test`: the server's scoring matches the game's for all 568 Pokémon and 1,000 random lineups.
- `node api/scripts/smoke.mjs`: plays full ranked runs against the API and tries each cheat (unoffered picks, fake scores, double submits, racing rerolls).
- `node tests/ui.cjs`: drives the real page headlessly through ranked play, the leaderboard, resume after reload, and an API outage.
- `node tests/balance.cjs`: auto-plays hundreds of runs to check difficulty.
- `bash tests/security_check.sh`: 40 checks against the live site (only one public address, headers, CSP hash, Origin enforcement, input handling, cache behaviour, no leaked ids, repo secrets, npm audit). Add `--flood` to also confirm the rate limit.

Deploying: [DEPLOY.md](DEPLOY.md). More detail: [docs/poke-hoops.md](docs/poke-hoops.md).
