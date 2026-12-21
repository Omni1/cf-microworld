import { FL, OP, clamp, pack3 } from './protocol';
import type { NodeRow } from './engine';

export interface ProbeResult {
  ch: number;
  ok: boolean;
  status: number;
  latencyMs: number;
  schemaValid: boolean;
  flippedState: boolean;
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

export async function ingestScheduledProbes(
  db: D1Database,
  nodes: NodeRow[],
  nowSec: number
): Promise<number> {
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
        const resp = await fetch(t.url, { signal: AbortSignal.timeout(4000) });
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
          flippedState: wasOk !== ok,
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
