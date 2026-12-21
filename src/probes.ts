import { FL, OP, clamp, pack3 } from './protocol';
import type { NodeRow } from './engine';

export interface ProbeRow {
  ch: number;
  scout_node: number;
  url: string;
  last_status: number;
  last_ms: number;
  checked_ts: number;
}

export interface ProbeResult {
  ch: number;
  ok: boolean;
  status: number;
  latencyMs: number;
  schemaValid: boolean;
  flippedState: boolean;
}

export async function ensureProbesTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS probe_targets (ch INTEGER PRIMARY KEY, scout_node INTEGER NOT NULL, url TEXT NOT NULL, last_status INTEGER NOT NULL DEFAULT 0, last_ms INTEGER NOT NULL DEFAULT 0, checked_ts INTEGER NOT NULL DEFAULT 0)'
    )
    .run();
}

export function encodeProbeToPacket(res: ProbeResult, scoutId: number): number {
  const srcTag = scoutId & 0xF;
  if (res.ok && res.schemaValid) {
    const score = clamp(Math.round(255 - res.latencyMs / 6), 40, 255);
    const flags = FL.OK | (res.flippedState ? FL.NOVEL | FL.URGENT : 0);
    return pack3(OP.OBS, flags, res.ch, srcTag, score);
  }
  const severity = res.status === 0 || res.status >= 500 ? 240 : 170;
  const flags = res.flippedState ? FL.URGENT | FL.NOVEL : 0;
  return pack3(OP.ERR, flags, res.ch, srcTag, severity);
}

export async function listProbes(db: D1Database): Promise<ProbeRow[]> {
  await ensureProbesTable(db);
  const { results } = await db
    .prepare('SELECT ch, scout_node, url, last_status, last_ms, checked_ts FROM probe_targets ORDER BY ch ASC')
    .all<ProbeRow>();
  return results;
}

export async function upsertProbe(
  db: D1Database,
  ch: number,
  scoutNode: number,
  url: string
): Promise<void> {
  await ensureProbesTable(db);
  await db
    .prepare(
      'INSERT INTO probe_targets (ch, scout_node, url, last_status, last_ms, checked_ts) VALUES (?,?,?,0,0,0) ON CONFLICT(ch) DO UPDATE SET scout_node=excluded.scout_node, url=excluded.url'
    )
    .bind(ch, scoutNode, url)
    .run();
}

export async function deleteProbe(db: D1Database, ch: number): Promise<void> {
  await ensureProbesTable(db);
  await db.prepare('DELETE FROM probe_targets WHERE ch = ?').bind(ch).run();
}

export async function seedStarterProbes(db: D1Database): Promise<number> {
  await ensureProbesTable(db);
  const starters: Array<[number, number, string]> = [
    [0, 0, 'https://www.cloudflare.com/cdn-cgi/trace'],
    [1, 4, 'https://www.githubstatus.com/api/v2/status.json'],
    [2, 8, 'https://api.github.com/zen'],
    [3, 12, 'https://httpbin.org/status/200'],
  ];
  const stmts = starters.map(([ch, scout, url]) =>
    db
      .prepare(
        'INSERT INTO probe_targets (ch, scout_node, url, last_status, last_ms, checked_ts) VALUES (?,?,?,0,0,0) ON CONFLICT(ch) DO UPDATE SET scout_node=excluded.scout_node, url=excluded.url'
      )
      .bind(ch, scout, url)
  );
  await db.batch(stmts);
  return starters.length;
}

export async function ingestScheduledProbes(
  db: D1Database,
  nodes: NodeRow[],
  nowSec: number
): Promise<number> {
  await ensureProbesTable(db);
  const { results } = await db
    .prepare(
      'SELECT ch, scout_node, url, last_status FROM probe_targets ORDER BY checked_ts ASC LIMIT 4'
    )
    .all<{ ch: number; scout_node: number; url: string; last_status: number }>();

  if (results.length === 0) return 0;

  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const updates: D1PreparedStatement[] = [];

  await Promise.all(
    results.map(async (t) => {
      const t0 = Date.now();
      let status = 0;
      let ok = false;
      try {
        const resp = await fetch(t.url, {
          headers: { 'user-agent': 'cf-microworld/2.0' },
          signal: AbortSignal.timeout(4000),
        });
        status = resp.status;
        ok = resp.ok;
      } catch {
        status = 0;
        ok = false;
      }

      const latencyMs = Date.now() - t0;
      const wasOk = t.last_status >= 200 && t.last_status < 300;
      const pkt = encodeProbeToPacket(
        {
          ch: t.ch,
          ok,
          status,
          latencyMs,
          schemaValid: ok,
          flippedState: t.last_status !== 0 && wasOk !== ok,
        },
        t.scout_node
      );
      const node = nodesById.get(t.scout_node);
      if (node) node.inbox_pkt = pkt;

      updates.push(
        db
          .prepare(
            'UPDATE probe_targets SET last_status=?, last_ms=?, checked_ts=? WHERE ch=?'
          )
          .bind(status, latencyMs, nowSec, t.ch)
      );
    })
  );

  if (updates.length > 0) await db.batch(updates);
  return updates.length;
}
