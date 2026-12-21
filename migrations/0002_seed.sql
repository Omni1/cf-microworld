-- Seed 64 NPC nodes with 4 EgoMask archetypes (0=scout, 1=filter, 2=conservative, 3=mutator)
WITH RECURSIVE cnt(id) AS (
  SELECT 0
  UNION ALL
  SELECT id + 1 FROM cnt WHERE id < 63
)
INSERT OR IGNORE INTO nodes (
  id, state, energy, xp, complexity, monotony,
  op_mask, ch_mask, base_thresh, bypass_thresh, drer_bias,
  last_pkt, last_in_pkt, inbox_pkt, silent_ticks
)
SELECT
  id,
  1,
  CASE id % 4 WHEN 0 THEN 95 WHEN 1 THEN 80 WHEN 2 THEN 90 ELSE 75 END,
  0,
  1,
  0,
  65535,
  CASE id % 4
    WHEN 1 THEN (1 << (id % 16)) | (1 << ((id + 4) % 16)) | (1 << ((id + 8) % 16)) | (1 << ((id + 12) % 16))
    ELSE 65535
  END,
  CASE id % 4 WHEN 0 THEN 65 WHEN 1 THEN 115 WHEN 2 THEN 135 ELSE 75 END,
  CASE id % 4 WHEN 0 THEN 150 WHEN 1 THEN 175 WHEN 2 THEN 200 ELSE 130 END,
  0,
  0,
  0,
  0,
  0
FROM cnt;

-- Seed 192 directed edges: ring +1, ring -1, chord +7 (small diameter, fully connected)
WITH RECURSIVE cnt(id) AS (
  SELECT 0
  UNION ALL
  SELECT id + 1 FROM cnt WHERE id < 63
)
INSERT OR IGNORE INTO edges (src_id, dst_id, allowed_ops, allowed_ch, min_trust, trust, weight, energy_cost, cooldown, kind)
SELECT id, (id + 1) % 64, 65535, 65535, 10, 55, 48, 1, 0, 0 FROM cnt
UNION ALL
SELECT id, (id + 63) % 64, 65535, 65535, 10, 50, 42, 1, 0, 0 FROM cnt
UNION ALL
SELECT id, (id + 7) % 64, 65535, 65535, 15, 45, 36, 1, 0, 0 FROM cnt;

-- Example external probe targets (enable via ENABLE_PROBES=1 in wrangler.toml):
-- INSERT OR IGNORE INTO probe_targets (ch, scout_node, url) VALUES (0, 0, 'https://example.com/health');
-- INSERT OR IGNORE INTO probe_targets (ch, scout_node, url) VALUES (1, 4, 'https://example.org/health');
