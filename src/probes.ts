import { FL, OP, clamp, pack3 } from './protocol';
import { biomeOf } from './engine';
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

export function unwrapProbeUrl(raw: string): string {
  const trimmed = raw.trim();
  try {
    const u = new URL(trimmed);
    if (u.hostname.endsWith('google.com') && u.pathname === '/url') {
      const target = u.searchParams.get('q') || u.searchParams.get('url');
      if (target && (target.startsWith('https://') || target.startsWith('http://'))) return target;
    }
  } catch {}
  return trimmed;
}

export async function ensureProbesTable(db: D1Database): Promise<void> {
  await db.prepare('CREATE TABLE IF NOT EXISTS probe_targets (ch INTEGER PRIMARY KEY, scout_node INTEGER NOT NULL, url TEXT NOT NULL, last_status INTEGER NOT NULL DEFAULT 0, last_ms INTEGER NOT NULL DEFAULT 0, checked_ts INTEGER NOT NULL DEFAULT 0)').run();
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
  const { results } = await db.prepare('SELECT ch, scout_node, url, last_status, last_ms, checked_ts FROM probe_targets ORDER BY ch ASC').all<ProbeRow>();
  return results;
}

export async function upsertProbe(db: D1Database, ch: number, scoutNode: number, url: string): Promise<string> {
  await ensureProbesTable(db);
  const cleanUrl = unwrapProbeUrl(url);
  await db.prepare('INSERT INTO probe_targets (ch, scout_node, url, last_status, last_ms, checked_ts) VALUES (?,?,?,0,0,0) ON CONFLICT(ch) DO UPDATE SET scout_node=excluded.scout_node, url=excluded.url').bind(ch, scoutNode, cleanUrl).run();
  return cleanUrl;
}

export async function deleteProbe(db: D1Database, ch: number): Promise<void> {
  await ensureProbesTable(db);
  await db.prepare('DELETE FROM probe_targets WHERE ch = ?').bind(ch).run();
}

export async function seedStarterProbes(db: D1Database): Promise<number> {
  await ensureProbesTable(db);
  const starters: Array<[number, number, string]> = [
    [0, 0, 'https://status.epicgames.com/api/v2/summary.json'],
    [1, 4, 'https://discordstatus.com/api/v2/summary.json'],
    [2, 8, 'https://status.twitch.com/api/v2/status.json'],
    [3, 12, 'https://www.cloudflare.com/cdn-cgi/trace'],
  ];
  const stmts = starters.map(([ch, scout, url]) => db.prepare('INSERT INTO probe_targets (ch, scout_node, url, last_status, last_ms, checked_ts) VALUES (?,?,?,0,0,0) ON CONFLICT(ch) DO UPDATE SET scout_node=excluded.scout_node, url=excluded.url').bind(ch, scout, url));
  await db.batch(stmts);
  return starters.length;
}

function pickUniqueScout(nodes: NodeRow[], oldScoutId: number, usedScouts: Set<number>): number {
  const targetBiome = biomeOf(oldScoutId).id;
  const freeSame = nodes.filter((n) => n.state === 1 && !usedScouts.has(n.id) && biomeOf(n.id).id === targetBiome);
  const freeAny = nodes.filter((n) => n.state === 1 && !usedScouts.has(n.id));
  const fallback = nodes.filter((n) => n.state === 1);
  const pool = freeSame.length > 0 ? freeSame : freeAny.length > 0 ? freeAny : fallback;
  if (pool.length === 0) return oldScoutId;
  pool.sort((a, b) => b.fitness - a.fitness || b.energy - a.energy);
  return pool[0].id;
}

export async function ingestScheduledProbes(db: D1Database, nodes: NodeRow[], nowSec: number): Promise<{ probed: number; reassigned: number; protectedIds: number[] }> {
  await ensureProbesTable(db);
  const allRes = await db.prepare('SELECT ch, scout_node, url, last_status, checked_ts FROM probe_targets ORDER BY checked_ts ASC').all<{ ch: number; scout_node: number; url: string; last_status: number; checked_ts: number }>();
  const allRows = allRes.results ?? [];
  if (allRows.length === 0) return { probed: 0, reassigned: 0, protectedIds: [] };

  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const usedScouts = new Set<number>();
  for (const r of allRows) {
    const nd = nodesById.get(r.scout_node);
    if (nd && nd.state === 1 && !usedScouts.has(r.scout_node)) usedScouts.add(r.scout_node);
  }

  const batchTargets = allRows.slice(0, 4);
  let reassigned = 0;
  const assigned: Array<{ ch: number; scoutId: number; cleanUrl: string; last_status: number }> = [];
  const claimedThisTick = new Set<number>();

  for (const t of batchTargets) {
    const cleanUrl = unwrapProbeUrl(t.url);
    let scoutId = t.scout_node;
    const curScout = nodesById.get(scoutId);
    const dup = claimedThisTick.has(scoutId);
    if (!curScout || curScout.state === 0 || dup) {
      const nextId = pickUniqueScout(nodes, scoutId, usedScouts);
      if (nextId !== scoutId) { scoutId = nextId; reassigned += 1; }
    }
    usedScouts.add(scoutId);
    claimedThisTick.add(scoutId);
    assigned.push({ ch: t.ch, scoutId, cleanUrl, last_status: t.last_status });
  }

  const updates: D1PreparedStatement[] = [];
  await Promise.all(
    assigned.map(async (t) => {
      const t0 = Date.now();
      let status = 0; let ok = false;
      try {
        const resp = await fetch(t.cleanUrl, { headers: { 'user-agent': 'cf-microworld/5.0' }, signal: AbortSignal.timeout(4000) });
        status = resp.status; ok = resp.ok;
        if (ok && (resp.headers.get('content-type') ?? '').includes('json')) {
          const body = (await resp.json().catch(() => null)) as { status?: { indicator?: string } } | null;
          const ind = body?.status?.indicator;
          if (ind === 'major' || ind === 'critical') { status = 503; ok = false; }
          else if (ind === 'minor' || ind === 'maintenance') { status = 429; ok = false; }
        }
      } catch { status = 0; ok = false; }
      const latencyMs = Date.now() - t0;
      const wasOk = t.last_status >= 200 && t.last_status < 300;
      const pkt = encodeProbeToPacket({ ch: t.ch, ok, status, latencyMs, schemaValid: ok, flippedState: t.last_status !== 0 && wasOk !== ok }, t.scoutId);
      const node = nodesById.get(t.scoutId);
      if (node) node.inbox_pkt = pkt;
      updates.push(db.prepare('UPDATE probe_targets SET scout_node=?, url=?, last_status=?, last_ms=?, checked_ts=? WHERE ch=?').bind(t.scoutId, t.cleanUrl, status, latencyMs, nowSec, t.ch));
    })
  );

  if (updates.length > 0) await db.batch(updates);
  return { probed: updates.length, reassigned, protectedIds: Array.from(usedScouts) };
}
