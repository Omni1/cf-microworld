import type { EdgeRow, NodeRow, PulseRow } from './engine';
import type { EnvStateWithChron } from './chronicler';

export interface WorldSnap {
  v: number;
  state: EnvStateWithChron;
  nodes: NodeRow[];
  edges: EdgeRow[];
  pulses: PulseRow[];
}

export async function ensureSnapTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS world_snap (id INTEGER PRIMARY KEY CHECK (id = 1), pop INTEGER NOT NULL DEFAULT 0, tick_seq INTEGER NOT NULL DEFAULT 0, updated_ts INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL DEFAULT "")'
    )
    .run();
}

async function ensureSnapTableClean(db: D1Database): Promise<void> {
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS world_snap (id INTEGER PRIMARY KEY CHECK (id = 1), pop INTEGER NOT NULL DEFAULT 0, tick_seq INTEGER NOT NULL DEFAULT 0, updated_ts INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL DEFAULT '')"
    )
    .run();
}

export async function loadWorldSnap(db: D1Database): Promise<WorldSnap | null> {
  await ensureSnapTableClean(db);
  const row = (await db
    .prepare('SELECT payload FROM world_snap WHERE id = 1')
    .first()) as { payload?: string } | null;

  if (row && typeof row.payload === 'string' && row.payload.length > 20) {
    try {
      const parsed = JSON.parse(row.payload) as WorldSnap;
      if (Array.isArray(parsed.nodes) && parsed.nodes.length > 0) {
        return {
          v: Number(parsed.v ?? 6),
          state: parsed.state,
          nodes: parsed.nodes,
          edges: Array.isArray(parsed.edges) ? parsed.edges : [],
          pulses: Array.isArray(parsed.pulses) ? parsed.pulses : [],
        };
      }
    } catch {}
  }

  // One-time seamless migration from legacy row-per-node tables (preserves all history)
  const [envRes, nodesRes, edgesRes, pulsesRes] = await db.batch([
    db.prepare('SELECT * FROM env_state WHERE id = 1'),
    db.prepare('SELECT * FROM nodes ORDER BY id ASC LIMIT 256'),
    db.prepare('SELECT * FROM edges LIMIT 1024'),
    db.prepare('SELECT origin_id, ch, signed_amp, ttl, created_tick FROM drer_pulses ORDER BY id DESC LIMIT 48'),
  ]);
  const nodes = (nodesRes.results ?? []) as unknown as NodeRow[];
  if (nodes.length === 0) return null;
  const state = (envRes.results[0] as EnvStateWithChron | undefined) ?? {
    tick_seq: 0,
    rng_seed: 133742,
    diversity_ema: 1,
    last_run_ts: 0,
    last_rep_ts: 0,
    last_chron_ts: 0,
    chron_model: '',
    d1_day: '',
    d1_writes: 0,
  };
  return {
    v: 6,
    state,
    nodes,
    edges: (edgesRes.results ?? []) as unknown as EdgeRow[],
    pulses: (pulsesRes.results ?? []) as unknown as PulseRow[],
  };
}

export async function saveWorldSnap(db: D1Database, snap: WorldSnap, nowSec: number): Promise<void> {
  await ensureSnapTableClean(db);
  const payload = JSON.stringify(snap);
  await db
    .prepare(
      'INSERT INTO world_snap (id, pop, tick_seq, updated_ts, payload) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET pop=excluded.pop, tick_seq=excluded.tick_seq, updated_ts=excluded.updated_ts, payload=excluded.payload'
    )
    .bind(snap.nodes.length, Number(snap.state.tick_seq ?? 0), nowSec, payload)
    .run();
}
