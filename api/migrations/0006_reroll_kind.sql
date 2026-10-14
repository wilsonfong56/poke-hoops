-- Which reroll threw a roster back: 'gen' (new generation and new Pokémon) or 'mons' (same generation, new Pokémon).
-- NULL on rerolls made before the split; those count as 'gen', since they also redrew the generation.
ALTER TABLE spins ADD COLUMN reroll_kind TEXT;
