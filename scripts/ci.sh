#!/usr/bin/env bash
# Everything that must pass before code reaches main. Runs the same on a laptop and in GitHub Actions.
# Usage: bash scripts/ci.sh        (needs node, python3 with Pillow; run `npm ci` in api/ first)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
export NODE_PATH="$ROOT/api/node_modules"     # jsdom for the browser tests
WRANGLER="$ROOT/api/node_modules/.bin/wrangler"
PORT=8790
step() { echo; echo "== $1"; }

step "Typecheck the API"
(cd api && npx tsc --noEmit)

step "Build the page for production (also writes the site's security headers)"
python3 build.py --prod

step "Typecheck the site gateway"
(cd site && ../api/node_modules/.bin/tsc -p .)

step "Server scoring matches the game (re-export the game's numbers; they must equal the committed fixture)"
node tests/export_fixture.cjs
git diff --exit-code -- api/test/game_fixture.json || { echo "The game's rules changed but api/test/game_fixture.json and api/src/rules.ts were not updated."; exit 1; }
(cd api && npx vitest run)

step "Start the site + API locally (fresh database, Cloudflare's Turnstile test keys)"
[ -f api/.dev.vars ] || cp api/.dev.vars.example api/.dev.vars
DB="$(mktemp -d)"
(cd api && "$WRANGLER" d1 migrations apply poke-hoops --local --persist-to "$DB" >/dev/null)
(cd site && "$WRANGLER" dev -c wrangler.toml -c ../api/wrangler.toml --port $PORT --local-upstream localhost:$PORT --persist-to "$DB" > "$DB/dev.log" 2>&1) &
DEV_PID=$!
trap 'kill $DEV_PID 2>/dev/null; pkill -f "wrangler dev .*--port $PORT" 2>/dev/null || true' EXIT
for i in $(seq 1 90); do [ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:$PORT/ || true)" = 200 ] && break; sleep 1; done
[ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:$PORT/)" = 200 ] || { cat "$DB/dev.log"; exit 1; }

step "Cheat attempts against the API"
node api/scripts/smoke.mjs http://localhost:$PORT http://localhost:$PORT

step "The real page, driven headlessly"
SITE=http://localhost:$PORT/ node tests/ui.cjs 2>&1 | grep -v "Not implemented"
test "${PIPESTATUS[0]}" -eq 0

step "Dependencies"
(cd api && npm audit --audit-level=high)

echo; echo "CI passed."
