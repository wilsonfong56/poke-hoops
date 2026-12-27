"""Screenshots every screen of the game at phone size in headless Chrome, so layout can be checked by eye.
Usage: python3 build.py && python3 tools/phone_shots.py [out_dir] [--light]   (Google Chrome installed; CHROME=<path> on Linux)
Each screen is the real built page with a small script appended that puts the game in that state."""
import http.server, os, socketserver, subprocess, sys, tempfile, threading

here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out = next((a for a in sys.argv[1:] if not a.startswith('--')), os.path.join(here, 'tools', 'shots'))
theme = 'light' if '--light' in sys.argv else 'dark'
CHROME = os.environ.get('CHROME', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
W, H = 390, 844  # iPhone 14/15

base = open(os.path.join(here, 'dist', 'index.html'), encoding='utf-8').read()
pick5 = "S.slots = ['Greninja','Gengar','Lucario','Garchomp','Snorlax'].map(n => MONS.find(m => m.name === n));"
screens = {
    'home': '',
    'guide': 'openHelp();',
    'draft': "newGame(false).then(() => { S.slots[0] = MONS.find(m => m.name === 'Greninja'); S.slots[4] = MONS.find(m => m.name === 'Snorlax'); render(); document.querySelector('#spin').click(); });",
    'positions': f"S = {{ ranked: null, phase: 'roles', slots: [null, null, null, null, null], rerolls: {{ gen: 1, mons: 2 }}, spin: null, roster: [], lineup: null, round: 0, results: [], opp: null, stats: {{}} }}; {pick5} S.lineup = S.slots.slice(); render();",
    'playoffs': f"S = {{ ranked: null, phase: 'bracket', slots: [null, null, null, null, null], rerolls: {{ gen: 1, mons: 2 }}, spin: null, roster: [], lineup: null, round: 0, results: [], opp: null, stats: {{}} }}; {pick5} S.lineup = S.slots.slice(); S.playoffs = simulatePlayoffs(S.lineup, 7); S.opp = oppFor(0); render(); document.querySelector('#simall').click();",
    'playbyplay': f"S = {{ ranked: null, phase: 'bracket', slots: [null, null, null, null, null], rerolls: {{ gen: 1, mons: 2 }}, spin: null, roster: [], lineup: null, round: 0, results: [], opp: null, stats: {{}} }}; {pick5} S.lineup = S.slots.slice(); S.teamName = 'Galar Embers'; S.playoffs = simulatePlayoffs(S.lineup, 7); S.opp = oppFor(0); render(); document.querySelector('#play1').click(); document.querySelector('#skip').click(); document.querySelector('.pbp').scrollIntoView();",
    'leaderboard': (
        "const ids = n => n.map(x => MONS.find(m => m.name === x).id);"
        "const REC = [[16, 0, 5, 1], [16, 5, 5, 1], [14, 7, 5, 0], [9, 6, 4, 0], [3, 4, 2, 0], [0, 0, 1, 0], [null, null, null, null]];"
        "const row = (rank, rating, name, five) => { const [pg, sg, sf, pf, c] = ids(five), [w, l, r, ch] = REC[rank - 1]; return { rank, rating, team_name: name, day: new Date(Date.now() - (rank % 4) * 864e5).toISOString().slice(0, 10), pg_id: pg, sg_id: sg, sf_id: sf, pf_id: pf, c_id: c, playoff_wins: w, playoff_losses: l, playoff_rounds: r, champion: ch }; };"
        "api = async u => ({ day: utcDay(), entries: ["
        "row(1, 92.4, 'Paldea Monarchs', ['Greninja','Gengar','Lucario','Garchomp','Snorlax']),"
        "row(2, 89.4, null, ['Zacian','Moltres','Xurkitree','Dragonite','Cetitan']),"
        "row(3, 84.0, 'Sample Squad', ['Hawlucha','Magmortar','Chesnaught','Haxorus','Rhyperior']),"
        "row(4, 80.1, 'Wilson Ballers', ['Lucario','Gengar','Garchomp','Snorlax','Wailord']),"
        "row(5, 78.3, 'Pewter Bricks', ['Jolteon','Starmie','Machamp','Golem','Steelix']),"
        "row(6, 76.9, null, ['Weavile','Infernape','Luxray','Rhyperior','Hippowdon']),"
        "row(7, 74.2, 'Cinnabar Heat', ['Talonflame','Delphox','Pyroar','Tyrantrum','Avalugg'])].filter(e => !String(u).includes('range=perfect') || (e.champion === 1 && e.playoff_losses === 0)) });"
        "store.set('lastDaily', { day: utcDay(), rating: 80.1, ids: ids(['Lucario','Gengar','Garchomp','Snorlax','Wailord']), name: 'Wilson Ballers' });"
        "S = { phase: 'board' }; render(); setTimeout(() => document.querySelector('#lb-more').scrollIntoView(), 300);"),
    'profile': (
        "S = { ranked: null, phase: 'bracket', slots: [null, null, null, null, null], rerolls: { gen: 1, mons: 2 }, spin: null, roster: [], lineup: null, round: 0, results: [], opp: null, stats: {} };"
        "S.slots = ['Greninja','Gengar','Lucario','Garchomp','Snorlax'].map(n => MONS.find(m => m.name === n));"
        "S.lineup = S.slots.slice(); S.teamName = 'Paldea Monarchs'; S.playoffs = simulatePlayoffs(S.lineup, 7); S.opp = oppFor(0); render();"
        "setTimeout(() => document.querySelectorAll('.side [data-mon]')[1].click(), 300);"),
    'results': f"S = {{ ranked: null, phase: 'bracket', slots: [null, null, null, null, null], rerolls: {{ gen: 1, mons: 2 }}, spin: null, roster: [], lineup: null, round: 0, results: [], opp: null, stats: {{}} }}; {pick5} S.lineup = S.slots.slice(); S.playoffs = simulatePlayoffs(S.lineup, randomSeed()); S.opp = oppFor(0); render(); for (let k = 0; k < 12 && S.phase !== 'done'; k++) {{ const a = document.querySelector('#simall'); if (a) a.click(); const n = document.querySelector('#next'); if (n) n.click(); }}",
}
# your ranked history (POST /api/me): a 3-day streak and three runs, one from before the server kept playoff records
ME = (
    "const ago = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);"
    "const ME = { streak: 3, best: 5, playedToday: true, runs: ["
    "{ runId: '8d82656d-1d67-4cc8-826d-74b4c1fb29a8', day: utcDay(), rating: 80.1, teamName: 'Wilson Ballers', ids: ids(['Lucario','Gengar','Garchomp','Snorlax','Wailord']), rank: 4, of: 23, record: { wins: 9, losses: 6, rounds: 4, champion: false } },"
    "{ runId: '5f0e1c2a-7b3d-4e8f-9a6b-1c2d3e4f5a6b', day: ago(1), rating: 92.4, teamName: 'Paldea Monarchs', ids: ids(['Greninja','Gengar','Lucario','Garchomp','Snorlax']), rank: 1, of: 19, record: { wins: 16, losses: 0, rounds: 5, champion: true } },"
    "{ runId: '0a1b2c3d-4e5f-4a7b-8c9d-0e1f2a3b4c5d', day: ago(2), rating: 77.0, teamName: null, ids: ids(['Jolteon','Starmie','Machamp','Golem','Steelix']), rank: 12, of: 30, record: null }] };")
screens['home-daily-done'] = (  # home after the ranked daily: your team with its rank, Share and Copy
    "const ids = n => n.map(x => MONS.find(m => m.name === x).id);"
    + ME + "api = async u => u === '/api/me' ? ME : u.startsWith('/api/share/') ? { rank: 4, of: 23 } : { entries: [] };"
    "store.set('daily', utcDay());"
    "store.set('lastDaily', { day: utcDay(), rating: 80.1, ids: ids(['Lucario','Gengar','Garchomp','Snorlax','Wailord']), name: 'Wilson Ballers', runId: '8d82656d-1d67-4cc8-826d-74b4c1fb29a8', record: { wins: 9, losses: 6, rounds: 4, champion: false }, recap: ['🟩 Play-In 1-0', '🟥 First Round 2-4', 'MVP: Garchomp'] });"
    "render(); setTimeout(() => document.querySelector('.mydaily').scrollIntoView(), 300);")
screens['runs'] = (
    "const ids = n => n.map(x => MONS.find(m => m.name === x).id);" + ME +
    "api = async u => u === '/api/me' ? ME : { entries: [] };"
    "S = { phase: 'runs' }; render();")
# friend leagues: your leagues with the start and join forms, and one league's Today and This week
LEAGUE = (
    "const ids = n => n.map(x => MONS.find(m => m.name === x).id);"
    "const lrow = (rank, rating, name, five, rec, extra = {}) => { const [pg, sg, sf, pf, c] = ids(five), [w, l, r, ch] = rec; return { rank, rating, team_name: name, day: utcDay(), pg_id: pg, sg_id: sg, sf_id: sf, pf_id: pf, c_id: c, playoff_wins: w, playoff_losses: l, playoff_rounds: r, champion: ch, ...extra }; };"
    "const LROWS = [lrow(1, 88.2, 'Pallet Hoopers', ['Zacian','Moltres','Xurkitree','Dragonite','Cetitan'], [16, 3, 5, 1], { total: 431.5, days: 5 }),"
    "lrow(2, 80.1, 'Wilson Ballers', ['Lucario','Gengar','Garchomp','Snorlax','Wailord'], [9, 6, 4, 0], { total: 402.9, days: 5 }),"
    "lrow(3, 84.0, null, ['Hawlucha','Magmortar','Chesnaught','Haxorus','Rhyperior'], [14, 7, 5, 0], { total: 251.0, days: 3 }),"
    "lrow(4, 71.6, 'Cerulean Splash', ['Jolteon','Starmie','Machamp','Golem','Steelix'], [3, 4, 2, 0], { total: 71.6, days: 1 })];"
    "store.set('lastDaily', { day: utcDay(), rating: 80.1, ids: ids(['Lucario','Gengar','Garchomp','Snorlax','Wailord']), name: 'Wilson Ballers' });"
    "api = async u => u === '/api/leagues/mine' ? { leagues: [{ code: 'QK7M2P', name: 'Office League', members: 6 }, { code: 'H8XN4T', name: 'USF Hoopers', members: 4 }] }"
    " : u.startsWith('/api/leagues/') ? { code: 'QK7M2P', name: 'Office League', members: 6, entries: u.includes('range=week') ? LROWS.slice().sort((a, b) => b.total - a.total) : LROWS.slice().sort((a, b) => b.rating - a.rating).map((e, i) => ({ ...e, rank: i + 1 })) } : { entries: [] };")
screens['leagues'] = LEAGUE + "S = { phase: 'leagues' }; render();"
screens['league'] = LEAGUE + "S = { phase: 'league', code: 'QK7M2P', view: 'today' }; render(); setTimeout(() => document.querySelector('#lg-actions').scrollIntoView(), 300);"
screens['league-week'] = LEAGUE + "S = { phase: 'league', code: 'QK7M2P', view: 'week' }; render();"
screens['leaderboard-week'] = screens['leaderboard'].replace("S = { phase: 'board' }; render(); setTimeout(() => document.querySelector('#lb-more').scrollIntoView(), 300);", "S = { phase: 'board', view: 'week' }; render();")  # the This week tab, as opened from home
assert screens['leaderboard-week'] != screens['leaderboard']
screens['leaderboard-club'] = screens['leaderboard'].replace("S = { phase: 'board' }; render(); setTimeout(() => document.querySelector('#lb-more').scrollIntoView(), 300);", "S = { phase: 'board', view: 'perfect' }; render();")  # the 16-0 club tab
assert screens['leaderboard-club'] != screens['leaderboard']
# a 16-0 run: playGame re-rolled until it's a win (as in tests/ui.cjs section 6), so the perfect-run banner shows
screens['perfect'] = "{ const orig = playGame; window.playGame = (a, b, r) => { let g; do g = orig(a, b, r); while (!g.win); return g; }; } " + screens['results']
screens['share'] = screens['results'] + " document.querySelector('#share').scrollIntoView();"  # the share text and the Share button, below the stats
os.makedirs(out, exist_ok=True)
site = tempfile.mkdtemp()
for name, js in screens.items():
    html = base.replace('<html', f'<html data-theme="{theme}"', 1) if '<html' in base else base
    html = html.replace('</body>', '') + f'\n<script>document.documentElement.dataset.theme = "{theme}"; window.scrollTo = () => {{}}; {js}</script>\n'
    open(os.path.join(site, f'{name}.html'), 'w', encoding='utf-8').write(html)

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = socketserver.TCPServer(('127.0.0.1', 0), lambda *a: Quiet(*a, directory=site))
threading.Thread(target=srv.serve_forever, daemon=True).start()
port = srv.server_address[1]
# Headless Chrome won't make a window narrower than 500px, so each screen is loaded in a 390px-wide iframe
# (the iframe is its own phone-sized viewport) and the shot is cropped to it.
from PIL import Image
for name in screens:
    open(os.path.join(site, f'frame-{name}.html'), 'w').write(
        f'<!doctype html><body style="margin:0"><iframe src="{name}.html" width="{W}" height="{H}" style="border:0;display:block"></iframe>')
    png = os.path.join(out, f'{name}.png')
    subprocess.run([CHROME, '--headless=new', '--disable-gpu', *(['--no-sandbox'] if sys.platform == 'linux' else []), '--hide-scrollbars', f'--window-size=600,{H}',
                    '--force-device-scale-factor=2', '--virtual-time-budget=4000', f'--screenshot={png}',
                    f'http://127.0.0.1:{port}/frame-{name}.html'], check=True, capture_output=True)
    Image.open(png).crop((0, 0, W * 2, H * 2)).save(png)
    print('wrote', png)
srv.shutdown()
