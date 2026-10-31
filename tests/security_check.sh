#!/usr/bin/env bash
# Production security check for pokehoops.net. Read-only except one rate-limit probe (opt-in).
# Usage: bash tests/security_check.sh            # all checks, about 20 seconds
#        bash tests/security_check.sh --live     # live-site checks only (used by the 24/7 monitor)
#        bash tests/security_check.sh --flood    # also fires 125 writes to confirm the rate limit (blocks your IP ~1 min)
set -u
S=https://pokehoops.net
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
pass=0; fail=0
ok()   { echo "PASS  $1"; pass=$((pass+1)); }
bad()  { echo "FAIL  $1$( [ -s "$TMP/last" ] && echo "  [last API reply: $(cat "$TMP/last")]")"; fail=$((fail+1)); }
check(){ : > "$TMP/last"; if eval "$2"; then ok "$1"; else bad "$1"; fi; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$@"; }
post() { local c; c=$(curl -s -o "$TMP/body" -w '%{http_code}' --max-time 15 -X POST "$S$1" -H 'Content-Type: application/json' "${@:2}"); echo "HTTP $c $(head -c 120 "$TMP/body")" > "$TMP/last"; echo "$c"; }

echo "== Only one public address"
check "old site link (workers.dev) is gone"           '[ "$(code https://poke-hoops.wilsonfong56.workers.dev/)" != 200 ]'
check "old API link (workers.dev) is gone"            '[ "$(code https://poke-hoops-api.wilsonfong56.workers.dev/api/leaderboard)" != 200 ]'
check "api.pokehoops.net does not answer"             '[ "$(code https://api.pokehoops.net/api/leaderboard)" != 200 ]'
check "http:// redirects to https://"                 '[ "$(curl -s -o /dev/null -w "%{http_code} %{redirect_url}" http://pokehoops.net/)" = "301 https://pokehoops.net/" ]'
# Resolve www through Cloudflare's DNS so a stale local "does not exist" cache can't fail the check.
WWW_IP="$(dig +short @1.1.1.1 www.pokehoops.net | head -1)"
check "www redirects to pokehoops.net"                '[ "$(curl -s -o /dev/null -w "%{http_code} %{redirect_url}" --resolve www.pokehoops.net:443:$WWW_IP "https://www.pokehoops.net/x?y=1")" = "301 https://pokehoops.net/x?y=1" ]'
check "http://www redirects to https://pokehoops.net" '[ "$(curl -s -o /dev/null -w "%{http_code} %{redirect_url}" --resolve www.pokehoops.net:80:$WWW_IP http://www.pokehoops.net/)" = "301 https://pokehoops.net/" ]'

echo "== Security headers on the page"
curl -s -D "$TMP/h" -o "$TMP/page.html" --max-time 20 "$S/"
H="$(tr 'A-Z' 'a-z' < "$TMP/h")"
for hdr in "content-security-policy: default-src 'none'" "strict-transport-security: max-age=31536000" "x-content-type-options: nosniff" \
           "referrer-policy: no-referrer" "cross-origin-opener-policy: same-origin" "cross-origin-resource-policy: same-origin" \
           "permissions-policy: camera=()" "frame-ancestors 'none'" "connect-src 'self'" "base-uri 'none'"; do
  check "header: $hdr" 'grep -qF "$hdr" <<<"$H"'
done
check "CSP script hash matches the page's only script" 'python3 - "$TMP" <<"EOF"
import re,hashlib,base64,sys
t=sys.argv[1]; html=open(f"{t}/page.html",encoding="utf-8").read(); h=open(f"{t}/h").read()
s=re.findall(r"<script>(.*?)</script>",html,re.S); assert len(s)==1
d=base64.b64encode(hashlib.sha256(s[0].encode()).digest()).decode()
assert f"sha256-{d}" in h and "unsafe-eval" not in h and "script-src *" not in h
EOF'
check "page loads no outside scripts" '! grep -qE "<script[^>]+src=" "$TMP/page.html"'
check "no outside scripts or frames allowed by the CSP" '! grep -qiE "challenges.cloudflare.com|frame-src" <<<"$H"'
check "phones get the mobile layout (viewport tag)"     'grep -q "<meta name=\"viewport\" content=\"width=device-width" "$TMP/page.html"'
check "link preview: Open Graph image tag present"     'grep -q "<meta property=\"og:image\" content=\"https://pokehoops.net/og.png?v=2\">" "$TMP/page.html"'
check "link preview: X card image tag present (X shows no card with og:image alone)" 'grep -q "<meta name=\"twitter:image\" content=\"https://pokehoops.net/og.png?v=[0-9]*\">" "$TMP/page.html"'
check "link preview: a free-play share page names its card for X" 'curl -s "$S/f/1022-492-643-445-799" | grep -q "<meta name=\"twitter:image\" content=\"[^\"]*/f/1022-492-643-445-799.png\">"'
check "search favicon: the page links /favicon-192.png (Google needs a real file, not data:)" 'grep -q "<link rel=\"icon\" href=\"/favicon-192.png\"" "$TMP/page.html"'
check "search: structured data names the site (WebSite) and is valid JSON" 'python3 -c "import re,json,sys; h=open(sys.argv[1]).read(); d=json.loads(re.search(r\"<script type=.application/ld.json.>(.*?)</script>\", h, re.S).group(1)); assert any(o[\"@type\"]==\"WebSite\" and o[\"name\"]==\"Poké Hoops\" for o in d)" "$TMP/page.html"'
check "search favicon: /favicon-192.png and /favicon.ico are served as images" 'curl -sI "$S/favicon-192.png" | tr "A-Z" "a-z" | grep -q "^content-type: image/png" && curl -sI "$S/favicon.ico" | tr "A-Z" "a-z" | grep -q "^content-type: image/"'
check "link preview: og.png may be shown on other sites (CORP cross-origin)" 'curl -sI "$S/og.png" | tr "A-Z" "a-z" | grep -q "cross-origin-resource-policy: cross-origin"'
check "the page itself stays same-origin only (CORP)"   'grep -qF "cross-origin-resource-policy: same-origin" <<<"$H"'
check "link preview: og.png is served as a PNG"          '[ "$(curl -s -o /dev/null -w "%{http_code} %{content_type}" "$S/og.png")" = "200 image/png" ]'
check "an unknown share page is a 404"                 '[ "$(code "$S/s/00000000-0000-4000-8000-000000000000")" = 404 ]'
check "share pages allow no scripts (their own CSP)"    'curl -sI "$S/s/00000000-0000-4000-8000-000000000000" | tr "A-Z" "a-z" | grep "^content-security-policy" | grep -q "img-src .self." && ! curl -sI "$S/s/00000000-0000-4000-8000-000000000000" | tr "A-Z" "a-z" | grep "^content-security-policy" | grep -q script-src'
check "a share page path can't reach other API routes"  '[ "$(code "$S/s/../api/leaderboard.png")" != 200 ] && [ "$(code "$S/s/not-a-run.png")" = 404 ]'
check "page calls the API on its own origin" 'grep -q "const API = \"\";" "$TMP/page.html"'

echo "== API: writes only from the page"
check "POST with no Origin is refused (403)"          '[ "$(post /api/runs --data "{\"playerId\":\"$(uuidgen | tr A-Z a-z)\"}")" = 403 ]'
check "POST from another website is refused (403)"     '[ "$(post /api/runs -H "Origin: https://evil.example" --data "{\"playerId\":\"$(uuidgen | tr A-Z a-z)\"}")" = 403 ]'
check "preflight from another website gets no CORS grant for it" '! curl -s -D - -o /dev/null -X OPTIONS -H "Origin: https://evil.example" $S/api/runs | grep -qi "access-control-allow-origin: https://evil.example"'
check "oversized body is refused (413)"                '[ "$(post /api/runs -H "Origin: $S" --data "{\"playerId\":\"$(head -c 6000 /dev/zero | tr "\0" a)\"}")" = 413 ]'
check "malformed JSON is refused (400)"                '[ "$(post /api/runs -H "Origin: $S" --data "not json")" = 400 ]'
check "bad player id is refused (400)"                 '[ "$(post /api/runs -H "Origin: $S" --data "{\"playerId\":\"1 OR 1=1\"}")" = 400 ]'
check "unknown run is a 404, not an error"             '[ "$(post /api/runs/00000000-0000-0000-0000-000000000000/spin -H "Origin: $S" --data "{\"playerId\":\"00000000-0000-4000-8000-000000000000\"}")" = 404 ]'
check "unknown API path is a 404"                      '[ "$(code "$S/api/admin")" = 404 ]'
check "PUT/DELETE are not accepted"                    '[ "$(code -X PUT "$S/api/runs")" = 404 ] && [ "$(code -X DELETE "$S/api/runs")" = 404 ]'
check "SQL-ish leaderboard day is refused (400)"       '[ "$(code "$S/api/leaderboard?day=1%27%20OR%201=1")" = 400 ]'
check "unknown leaderboard range is refused (400)"    '[ "$(code "$S/api/leaderboard?range=year")" = 400 ]'
check "error replies leak no stack traces or internals" '! curl -s -X POST "$S/api/runs" -H "Origin: $S" --data "not json" | grep -qiE "at |stack|sqlite|d1|worker"'

echo "== Leaderboard"
L="$(curl -s "$S/api/leaderboard")"
check "leaderboard exposes no player or run ids"       '! grep -qiE "player|run_id|ip_hash|\"id\"" <<<"$L"'
curl -s -o /dev/null "$S/api/leaderboard"; LH="$(curl -s -D - -o /dev/null "$S/api/leaderboard" | tr "A-Z" "a-z")"
# The 30s cache can expire between two requests, so allow a few tries before calling it a miss.
check "leaderboard is served from the edge cache"      '(for t in 1 2 3 4; do curl -s -D - -o /dev/null "$S/api/leaderboard" | grep -qi "cf-cache-status: hit" && exit 0; sleep 1; done; exit 1)'
check "browsers keep it 30s, not hours"                'grep -q "cache-control: public, max-age=30" <<<"$LH"'
check "junk query strings don't bypass the cache"      '(for t in 1 2 3 4; do curl -s -o /dev/null "$S/api/leaderboard?day=$(date -u +%F)"; curl -s -D - -o /dev/null "$S/api/leaderboard?day=$(date -u +%F)&junk=$RANDOM" | grep -qi "cf-cache-status: hit" && exit 0; sleep 1; done; exit 1)'

if [[ " $* " != *" --live "* ]]; then
echo "== Repo and dependencies"
check "no secrets or personal info tracked in git"     '! git -C "$ROOT" grep -nIiE "@gmail|/Users/|BEGIN (RSA|OPENSSH)|sk-[A-Za-z0-9]{20}|IP_SALT *= *\"[0-9a-f]{32}" -- . ":!*.lock" ":!*package-lock.json" ":!tests/security_check.sh" >/dev/null'
check "local dev settings (.dev.vars) are not tracked" '! git -C "$ROOT" ls-files --error-unmatch api/.dev.vars >/dev/null 2>&1'
check "npm audit: 0 vulnerabilities"                  '(cd "$ROOT/api" && npm audit --json 2>/dev/null | python3 -c "import json,sys; sys.exit(json.load(sys.stdin)[\"metadata\"][\"vulnerabilities\"][\"total\"])")'

fi  # end of repo checks (skipped with --live: the monitor only tests the live site)

if [[ " $* " == *" --flood "* ]]; then
  echo "== Rate limit (125 writes from this IP; your IP is blocked for about a minute)"
  n429=0; for i in $(seq 1 125); do c=$(post /api/runs/00000000-0000-0000-0000-000000000000/spin -H "Origin: $S" --data '{"playerId":"00000000-0000-4000-8000-000000000000"}'); [ "$c" = 429 ] && n429=$((n429+1)); done
  check "flood gets rate-limited ($n429 of 125 refused)" '[ $n429 -gt 0 ]'
fi

echo; echo "$pass passed, $fail failed"
exit $fail
