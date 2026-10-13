"""Build data/pokemon.json: final-stage species (default form) with stats, types, size, generation."""
import csv, json
D = 'data/'
rows = lambda f: list(csv.DictReader(open(D + f, encoding='utf8')))
species = {int(r['id']): r for r in rows('pokemon_species.csv')}
has_child = {int(r['evolves_from_species_id']) for r in species.values() if r['evolves_from_species_id']}
names = {int(r['pokemon_species_id']): r['name'] for r in rows('pokemon_species_names.csv') if r['local_language_id'] == '9'}
types = {int(r['id']): r['identifier'] for r in rows('types.csv')}
poke = {int(r['id']): r for r in rows('pokemon.csv') if r['is_default'] == '1'}
STAT = {1: 'hp', 2: 'atk', 3: 'def', 4: 'spa', 5: 'spd', 6: 'spe'}
stats, ptypes = {}, {}
for r in rows('pokemon_stats.csv'):
    stats.setdefault(int(r['pokemon_id']), {})[STAT[int(r['stat_id'])]] = int(r['base_stat'])
for r in rows('pokemon_types.csv'):
    ptypes.setdefault(int(r['pokemon_id']), []).append((int(r['slot']), types[int(r['type_id'])]))
out = []
for pid, p in poke.items():
    sid = int(p['species_id'])
    s = species[sid]
    if sid in has_child or s['is_baby'] == '1':
        continue
    out.append({'id': pid, 'name': names.get(sid, p['identifier'].title()), 'gen': int(s['generation_id']),
                'types': [t for _, t in sorted(ptypes[pid])], 'h': int(p['height']), 'w': int(p['weight']),
                'leg': 1 if s['is_legendary'] == '1' or s['is_mythical'] == '1' else 0, **stats[pid]})
eff = {}
for r in rows('type_efficacy.csv'):
    if r['damage_factor'] != '100':
        eff.setdefault(types[int(r['damage_type_id'])], {})[types[int(r['target_type_id'])]] = int(r['damage_factor']) / 100
json.dump({'mons': out, 'eff': eff}, open(D + 'pokemon.json', 'w'), separators=(',', ':'))
from collections import Counter
print(len(out), Counter(m['gen'] for m in out), sum(m['leg'] for m in out), 'legendary')
