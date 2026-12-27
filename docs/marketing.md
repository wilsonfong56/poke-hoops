# Marketing playbook

**What it is:** how comparable one-page games got their players, and which of those moves fit Poké Hoops. The growth agent (`.github/workflows/growth.yml`, `.claude/agents/marketing.md`) reads this before drafting anything.

**How to run it:**
- Automatic: every merge into `main` drafts a changelog and at most one community post, as a comment on the open `growth-draft` issue (GitHub emails it). Nothing is posted.
- On demand: GitHub → Actions → Growth → Run workflow, with a task ("weekly plan", "draft an r/stunfisk post"). Or, in a Claude Code session in this repo: "use the marketing agent to …".
- Measure: `cd api && npm run stats` shows "Where visitors came from" by `?ref=` tag (from 2026-10-16); `npm run stats -- --since <launch day>` compares the weeks before and after a launch or post.

**Stack / key files:** `.github/workflows/growth.yml` (Claude drafting job with a read-only token + a no-AI job that comments on the issue), `.claude/agents/marketing.md` (local agent), `docs/team/growth.md` (charter), `?ref=` tracking in `src/game.html` + `api/migrations/0008_visit_source.sql`.

**How it relates:** uses the product lead's numbers (`npm run stats`); proposes product changes as issues for the engineer; never touches code or production.

## Baseline (2026-10-16, `npm run stats`)

126 visitors and 25 ranked players in the four days since launch (Oct 13–16); busiest day 63 visitors (Oct 14); 5 players came back on 2+ days.

## What the comparable games did (sourced)

| Game | What got it its players | Source |
|---|---|---|
| **82-0** (NBA all-time five, Jun 2026) | The game is a challenge in its name: build a five that goes 82-0. Took off when an NBA player posted about it: *"I think after Tyrese Haliburton (posted about playing it)… everything started to go viral."* Then team accounts (Bulls, Bucks, Heat) posted lineups and the Heat asked fans to pick theirs. The creators' explanation: *"it took the most classic debate in basketball… Who are your top-five players?"* | [DNVR interview](https://thednvr.com/nuggets/82-0-nba-game-starting-lineup-viral-interview/), [ESPN](https://www.espn.com/nba/story/_/id/48976391/82-0-viral-game-tyrese-haliburton-milwaukee-bucks-trey-murphy) |
| **All-22** (Pokémon football draft, Oct 2026: the closest match to us) | Creator ColeThereum posted a challenge on X on Oct 8, launched the site Oct 9 ("Draft your lineup, save the image, share it"), 724k+ views on the launch post. Then a **17-0 challenge** post passed 1.4M views: *"turns a static lineup picture into a result you can be beaten at."* Dexerto covered it the next day; a 49ers player posted his lineup. Added a leaderboard and every generation after it took off. | [Dexerto](https://www.dexerto.com/pokemon/pokemon-browser-game-lets-fans-draft-fantasy-football-teams-and-play-full-seasons-3417793/), [Held Games](https://heldgames.com/guides/all22-pokemon-football-game-handhelds) |
| **Wordle** | Players invented the emoji grid on NZ Twitter; Wardle then added a share button that made it (Dec 2021). He left the link out on purpose: he thought a link looked "trashy" and liked that the grid "piqued people's interest". 90 players on Nov 1 → 300,000+ on Jan 2. | [Slate](https://slate.com/culture/2022/01/wordle-game-creator-wardle-twitter-scores-strategy-stats.html), [NYT via Boston.com](https://www.boston.com/news/national-news/2022/01/04/he-made-wordle-for-his-partner-now-its-an-online-hit/) |
| **Immaculate Grid** (MLB, Apr 2023) | Brother → friends → one Reddit post → **Foolish Baseball (150k X followers)** found it. A **rarity score** ("the lower your rarity score, the better") gives people something to brag about; the official account asks "Retweet or reply with your score!" 200 plays a day → 100,000+ by grid #100. | [Action Network](https://www.actionnetwork.com/mlb/the-story-behind-immaculate-grid-the-game-thats-captivated-baseball-fans) |
| **LoLdle** (League, Jul 2022) | One launch post by the dev in r/leagueoflegends: "Wow this really blew up!!" Players added it to a daily routine of other -dle games. | [Gfinity](https://www.gfinityesports.com/article/champion-wordle) |
| **GeoGuessr** | Streamers: Twitch watch hours went ~200k a quarter → 7.9M (Q1 2021) → 9.3M (Q1 2025). | [Hatchet](https://hatchet.gg/blog/the-rise-of-geoguessr-on-live-streaming/) |

Same pattern every time: **(1) a challenge with one famous target number or a score to brag about, (2) a result people post, (3) one launch post by the maker in the right place (X for All-22, r/leagueoflegends for LoLdle), (4) one big account finding it, then press.** None of them grew from ads. Poké Hoops already has (2) and a daily ranked score; Immaculate Grid's rarity idea is close to our "points scale with difficulty" rule.

Name clash to know about: a GitHub project called **"PokéHoops 82"** (`JasonTTG/Poke82`, 0 stars, live at poke82-beta.vercel.app) is a Pokémon 82-game-season basketball game. Lead with "pokehoops.net" in posts so search lands here.

## What fits Poké Hoops, in order

1. **One famous target.** 82-0 and 17-0 are numbers you can fail at. Ours: **"16-0"**: since 2026-10-16 the playoffs follow the NBA (Play-In, then four best-of-7 rounds), so a perfect run is 16-0, a number basketball fans already know: no NBA team has gone undefeated in the playoffs, and the 2017 Warriors' 16-1 is the best ever ([ESPN](https://africa.espn.com/nba/story/_/id/44820233/what-best-nba-playoff-record-season-history)). The results banner and share text say it. Every post should ask "can you go 16-0?" or "beat today's #1 OVR".
2. **A result image per run.** Live since 2026-10-16 (PR #30, `api/src/card.ts`): a 1200×630 card per ranked run at `/s/<runId>`, and per free-play five at `/f/<PG>-<SG>-<SF>-<PF>-<C>`. This is the "save the image, share it" piece; use it in the X push.
3. **Wilson's own X post, challenge-first, with the card.** All-22's first post did 724k views from one account. Format: lineup image + "I drafted a Pokémon starting five. Can you beat a team OVR of <my real OVR>? pokehoops.net". Post it in daytime US hours, in NBA opening week (season tips **Tue Oct 20, 2026**), tying in "who's your Pokémon point guard?"
4. **Seed the debate, not the ad.** Posts that ask a question ("Which Pokémon is the best center?") get replies; the game is the place to settle it. The comparable we can copy is the Heat's "pick the lineup" post.
5. **Big-account amplification.** We can't make an athlete post, but we can make it easy for Pokémon and NBA-meme creators who already post lineup games: a short personal email with their team pre-built (agent: creator outreach, Gmail drafts only).
6. **Press after traction, not before.** Dexerto, PokeQuery and Held Games wrote up All-22 within 1–3 days of its viral post. Pitch them only once a post has real numbers to quote.
7. **Reddit, one community at a time, by its rules** (below). Good for the first few hundred players and for feedback; doesn't give X-style reach. Four subs were already posted on Oct 13 (r/pokemonbrowsergames, r/WebGames, r/playmygame, r/pokemon); the last two removed the post. Next is r/IndieGaming (with the AI note), and only after the account has some comment karma.
8. **Retention: already built** (ranked daily, leaderboard, next-daily countdown). Watch "came back on 2+ days".

## Community rules (re-check on the day; rules change)

Checked 2026-10-16 (Reddit blocks direct fetches; read from Wayback snapshots dated Aug 2026, r/stunfisk wiki Sep 2024).

| Community | Verdict | Rule text |
|---|---|---|
| **r/pokemonbrowsergames** | **Posted Oct 13, best result (356 views).** Rules page not checked yet; check before posting again. | |
| **r/playmygame** | **Posted Oct 13, removed.** Find the reason in the post's comments before trying again. | |
| **r/WebGames** | **Posted Oct 13** (84 views). Next post only after 3 months or a "substantial update". | "The first words of your post title must be that of the game's name"; "link as directly to the game as possible"; "must not have to sign up" (free play needs none); repost only after "three months" unless a "substantial update"; account "at least 7 days old and … 10 comment karma". |
| **r/pokemon** | **Posted Oct 13 as a link post, removed.** Only again after modmail says yes, as a 50+ word text post. | Rule 11: "No advertisement or self-promotion"; exception: "OC submitters may include one self-promotional top-level comment or mention… keep self-promotion out of post titles". Text posts "must be 50+ words". Links from accounts under 5,000 karma are manually reviewed. No links Fri 5pm UTC – Mon 9am UTC except inside text posts. "OC rules further apply to AI generated content." |
| **r/IndieGaming** | OK, once every two weeks. **Must say AI was used** (it was). | "please make only one submission every two weeks"; "If GenAI was involved in any aspect of your game's development or promotion, you MUST declare its usage." |
| **r/nba** | **Closed.** Don't post. | Rule 3: personal content "only in the Friday Self-Promotion thread" (account 6+ months, flair, <10% self-promo); rule 2a: "Posts about… video games… will usually be removed." |
| **r/stunfisk** | Skip. Competitive battling only. | "Advertising w/o permission", "No Irrelevant Content". |
| **X** | No rules against it. This is where All-22 and 82-0 spread. | |

## Post log

Kept outside the repo, at `~/.claude/poke-hoops-marketing-log.md` on Wilson's Mac, because it names his personal accounts. The local marketing agent reads and updates it; the GitHub workflow uses the `growth-draft` issue's history instead.
