-- The position a Pokémon was drafted at (PG, SG, SF, PF, C). Picks are locked to it, so submit enforces it.
-- NULL on picks made before positions were chosen in the draft.
ALTER TABLE spins ADD COLUMN picked_position TEXT;
-- At most one pick per position in a run, so two fast requests can't both take the same position.
CREATE UNIQUE INDEX spins_one_pick_per_position ON spins (run_id, picked_position) WHERE picked_position IS NOT NULL;
