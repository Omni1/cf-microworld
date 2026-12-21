-- Env clock and anti-stagnation state
CREATE TABLE IF NOT EXISTS env_state (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  tick_seq      INTEGER NOT NULL DEFAULT 0,
  rng_seed      INTEGER NOT NULL DEFAULT 133742,
  diversity_ema REAL    NOT NULL DEFAULT 1.0,
  last_run_ts   INTEGER NOT NULL DEFAULT 0,
  last_rep_ts   INTEGER NOT NULL DEFAULT 0
);

-- NPC nodes (no secondary indexes to minimize D1 rows written)
CREATE TABLE IF NOT EXISTS nodes (
  id            INTEGER PRIMARY KEY,
  state         INTEGER NOT NULL DEFAULT 1,
  energy        INTEGER NOT NULL DEFAULT 80,
  xp            INTEGER NOT NULL DEFAULT 0,
  complexity    INTEGER NOT NULL DEFAULT 1,
  monotony      INTEGER NOT NULL DEFAULT 0,
  op_mask       INTEGER NOT NULL DEFAULT 65535,
  ch_mask       INTEGER NOT NULL DEFAULT 65535,
  base_thresh   INTEGER NOT NULL DEFAULT 90,
  bypass_thresh INTEGER NOT NULL DEFAULT 165,
  drer_bias     INTEGER NOT NULL DEFAULT 0,
  last_pkt      INTEGER NOT NULL DEFAULT 0,
  last_in_pkt   INTEGER NOT NULL DEFAULT 0,
  inbox_pkt     INTEGER NOT NULL DEFAULT 0,
  silent_ticks  INTEGER NOT NULL DEFAULT 0
);

-- Directed contracted edges (WITHOUT ROWID saves index write per INSERT)
CREATE TABLE IF NOT EXISTS edges (
  src_id        INTEGER NOT NULL,
  dst_id        INTEGER NOT NULL,
  allowed_ops   INTEGER NOT NULL DEFAULT 65535,
  allowed_ch    INTEGER NOT NULL DEFAULT 65535,
  min_trust     INTEGER NOT NULL DEFAULT 10,
  trust         INTEGER NOT NULL DEFAULT 50,
  weight        INTEGER NOT NULL DEFAULT 40,
  energy_cost   INTEGER NOT NULL DEFAULT 1,
  cooldown      INTEGER NOT NULL DEFAULT 0,
  kind          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (src_id, dst_id)
) WITHOUT ROWID;

-- Background DRER pulses (bounded queue)
CREATE TABLE IF NOT EXISTS drer_pulses (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  origin_id     INTEGER NOT NULL,
  ch            INTEGER NOT NULL,
  signed_amp    INTEGER NOT NULL,
  ttl           INTEGER NOT NULL,
  created_tick  INTEGER NOT NULL
);

-- Aggregated 5-minute metrics
CREATE TABLE IF NOT EXISTS agg_metrics (
  bucket_ts     INTEGER PRIMARY KEY,
  ticks_run     INTEGER NOT NULL DEFAULT 0,
  active_nodes  INTEGER NOT NULL DEFAULT 0,
  dormant_nodes INTEGER NOT NULL DEFAULT 0,
  avg_energy    REAL    NOT NULL DEFAULT 0,
  avg_monotony  REAL    NOT NULL DEFAULT 0,
  avg_complex   REAL    NOT NULL DEFAULT 0,
  diversity     REAL    NOT NULL DEFAULT 0,
  pkt_total     INTEGER NOT NULL DEFAULT 0,
  pkt_ok        INTEGER NOT NULL DEFAULT 0,
  pkt_err       INTEGER NOT NULL DEFAULT 0,
  bypass_try    INTEGER NOT NULL DEFAULT 0,
  bypass_ok     INTEGER NOT NULL DEFAULT 0,
  drer_emitted  INTEGER NOT NULL DEFAULT 0,
  env_injects   INTEGER NOT NULL DEFAULT 0,
  ch_hist_json  TEXT    NOT NULL DEFAULT '{}'
);

-- Optional external HTTP probe targets (channels 0..15)
CREATE TABLE IF NOT EXISTS probe_targets (
  ch            INTEGER PRIMARY KEY,
  scout_node    INTEGER NOT NULL,
  url           TEXT    NOT NULL,
  last_status   INTEGER NOT NULL DEFAULT 0,
  last_ms       INTEGER NOT NULL DEFAULT 0,
  checked_ts    INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO env_state (id) VALUES (1);
