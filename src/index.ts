import { BIOMES, biomeOf, computeBiomeFertility, runTickBatch } from './engine';
import type { EdgeRow, NodeRow, PulseRow } from './engine';
import {
  deleteProbe,
  ingestScheduledProbes,
  listProbes,
  seedStarterProbes,
  upsertProbe,
} from './probes';
import { maybeRunChronicler } from './chronicler';
import type { EnvStateWithChron } from './chronicler';
import { renderDashboard } from './ui';
import { sendNotify } from './notify';
import { handleTgWebhook, setupTelegramBot } from './tg-bot';
import { decodeGenome, describeGenome } from './genome';

export interface Env {
  DB: D1Database;
  AI?: Ai;
  MICRO_TICKS?: string;
  REPORT_INTERVAL_SEC?: string;
  ENABLE_PROBES?: string;
  ADMIN_TOKEN?: string;
  LLM_WEBHOOK?: string;
  REPORT_WEBHOOK?: string;
  TG_BOT_TOKEN?: string;
  TG_CHAT_ID?: string;
  TG_SEND_REPORTS?: string;
  CHRONICLER_ENABLED?: string;
  CHRONICLER_MODEL?: string;
  CHRONICLER_INTERVAL_SEC?: string;
  CHRONICLER_MIN_COOLDOWN_SEC?: string;
  AI_DAILY_NEURON_LIMIT?: string;
  CHRONICLER_MIN_RESERVE?: string;
  CHRONICLER_EST_COST?: string;
}

const EVO_COLUMNS: Array<[string, string]> = [
  ['gen', 'INTEGER NOT NULL DEFAULT 1'],
  ['parent_id', 'INTEGER NOT NULL DEFAULT -1'],
  ['lineage_id', 'INTEGER NOT NULL DEFAULT -1'],
  ['age_ticks', 'INTEGER NOT NULL DEFAULT 0'],
  ['dormant_streak', 'INTEGER NOT NULL DEFAULT 0'],
  ['fitness', 'REAL NOT NULL DEFAULT 0'],
  ['genome', "TEXT NOT NULL DEFAULT ''"],
  ['mem4', 'INTEGER NOT NULL DEFAULT 0'],
];

async function ensureEvolutionColumns(db: D1Database): Promise<void> {
  const info = await db.prepare('PRAGMA table_info(nodes)').all<{ name: string }>();
  const existing = new Set((info.results ?? []).map((r) => r.name));
  const alters: D1PreparedStatement[] = [];
  for (const [col, def] of EVO_COLUMNS) {
    if (!existing.has(col)) {
      alters.push(db.prepare('ALTER TABLE nodes ADD COLUMN ' + col + ' ' + def));
    }
  }
  if (alters.length > 0) {
    await db.batch(alters);
  }
}

function isAuthorized(req: Request, env: Env): boolean {
  if (!env.ADMIN_TOKEN) return false;
  return req.headers.get('authorization') === 'Bearer ' + env.ADMIN_TOKEN;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export default {
  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    const nowSec = Math.floor(controller.scheduledTime / 1000);
    ctx.waitUntil(runCycle(env, nowSec, false));
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === '/' && req.method === 'GET') {
      return new Response(renderDashboard(), {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }

    if (url.pathname === '/health') {
      return json({
        ok: true,
        service: 'cf-microworld',
        version: '4.0-ecosystem',
        ai_bound: Boolean(env.AI),
        tg_configured: Boolean(env.TG_BOT_TOKEN),
      });
    }

    if (url.pathname === '/tg/webhook' && req.method === 'POST') {
      return handleTgWebhook(req, env);
    }

    if (!isAuthorized(req, env)) {
      return json({ error: 'unauthorized' }, 401);
    }

    const nowSec = Math.floor(Date.now() / 1000);

    if (url.pathname === '/tg/setup' && req.method === 'POST') {
      const res = await setupTelegramBot(env, url.origin);
      return json(res, res.ok ? 200 : 400);
    }

    if (url.pathname === '/probes' && req.method === 'GET') {
      const probes = await listProbes(env.DB);
      return json({ ok: true, probes });
    }

    if (url.pathname === '/probes/seed' && req.method === 'POST') {
      const count = await seedStarterProbes(env.DB);
      const probes = await listProbes(env.DB);
      return json({ ok: true, seeded: count, probes });
    }

    if (url.pathname === '/probes' && req.method === 'POST') {
      const body = (await req.json().catch(() => null)) as {
        ch?: unknown;
        scout_node?: unknown;
        url?: unknown;
      } | null;
      const ch = Number(body?.ch);
      const scout = Number(body?.scout_node ?? ((ch * 4) % 64));
      const targetUrl = String(body?.url ?? '').trim();
      if (!Number.isInteger(ch) || ch < 0 || ch > 15) {
        return json({ error: 'ch must be integer 0..15' }, 400);
      }
      if (!Number.isInteger(scout) || scout < 0 || scout > 127) {
        return json({ error: 'scout_node must be integer 0..127' }, 400);
      }
      if (!targetUrl.startsWith('https://') && !targetUrl.startsWith('http://')) {
        return json({ error: 'url must start with http:// or https://' }, 400);
      }
      const savedUrl = await upsertProbe(env.DB, ch, scout, targetUrl);
      const probes = await listProbes(env.DB);
      return json({ ok: true, ch, scout_node: scout, url: savedUrl, probes });
    }

    if (url.pathname === '/probes' && req.method === 'DELETE') {
      const ch = Number(url.searchParams.get('ch'));
      if (!Number.isInteger(ch) || ch < 0 || ch > 15) {
        return json({ error: 'ch query param must be 0..15' }, 400);
      }
      await deleteProbe(env.DB, ch);
      const probes = await listProbes(env.DB);
      return json({ ok: true, deleted_ch: ch, probes });
    }

    if (url.pathname === '/status' && req.method === 'GET') {
      await ensureEvolutionColumns(env.DB);
      const day = new Date(nowSec * 1000).toISOString().slice(0, 10);
      const [envRes, metricsRes, nodesAllRes, quotaRes, clansRes, probesRes, edgesRes, pulsesRes] = await env.DB.batch([
        env.DB.prepare('SELECT * FROM env_state WHERE id = 1'),
        env.DB.prepare('SELECT * FROM agg_metrics ORDER BY bucket_ts DESC LIMIT 24'),
        env.DB.prepare('SELECT id, state, energy, complexity, monotony, gen, lineage_id, fitness, genome FROM nodes ORDER BY id ASC LIMIT 128'),
        env.DB.prepare('SELECT * FROM ai_quota WHERE day_utc = ?').bind(day),
        env.DB.prepare('SELECT lineage_id, COUNT(*) AS members, MAX(gen) AS max_gen, ROUND(AVG(fitness),1) AS avg_fit, MIN(genome) AS sample_genome FROM nodes GROUP BY lineage_id ORDER BY members DESC, avg_fit DESC LIMIT 8'),
        env.DB.prepare('SELECT ch, scout_node, url, last_status, last_ms, checked_ts FROM probe_targets ORDER BY ch ASC'),
        env.DB.prepare('SELECT src_id, dst_id, kind, trust FROM edges WHERE kind = 2 OR trust >= 70 ORDER BY trust DESC LIMIT 120'),
        env.DB.prepare('SELECT origin_id, signed_amp FROM drer_pulses ORDER BY id DESC LIMIT 24'),
      ]);
      const nodeRows = (nodesAllRes.results ?? []) as Array<{
        id: number; state: number; energy: number; complexity: number; monotony: number;
        gen: number; lineage_id: number; fitness: number; genome: string;
      }>;
      const maxGen = nodeRows.reduce((m, n) => Math.max(m, Number(n.gen ?? 1)), 1);
      const avgFit = nodeRows.reduce((s, n) => s + Number(n.fitness ?? 0), 0) / Math.max(1, nodeRows.length);
      const fert = computeBiomeFertility(nodeRows);
      const biomeAgg = BIOMES.map((b) => {
        const list = nodeRows.filter((n) => biomeOf(Number(n.id)).id === b.id);
        const active = list.filter((n) => Number(n.state) === 1).length;
        const avgE = list.reduce((s, n) => s + Number(n.energy), 0) / Math.max(1, list.length);
        const avgM = list.reduce((s, n) => s + Number(n.monotony), 0) / Math.max(1, list.length);
        return {
          label: b.label,
          active,
          total: list.length,
          avg_energy: Number(avgE.toFixed(1)),
          avg_mono: Math.round(avgM),
          fertility: fert[b.id],
        };
      });
      const clans = (clansRes.results as Array<Record<string, unknown>>).map((c) => ({
        lineage_id: c.lineage_id,
        members: c.members,
        max_gen: c.max_gen,
        avg_fit: c.avg_fit,
        genome: c.sample_genome,
        traits: describeGenome(String(c.sample_genome ?? '')),
      }));
      const mapNodes = nodeRows.map((n) => [
        n.id,
        n.state,
        n.energy,
        n.complexity,
        decodeGenome(String(n.genome ?? '')).hue,
        n.lineage_id,
        biomeOf(n.id).id,
        n.gen,
      ]);
      const mapEdges = (edgesRes.results as Array<{ src_id: number; dst_id: number; kind: number; trust: number }>).map((e) => [
        e.src_id, e.dst_id, e.kind, e.trust,
      ]);
      const mapPulses = (pulsesRes.results as Array<{ origin_id: number; signed_amp: number }>).map((p) => [
        p.origin_id, p.signed_amp,
      ]);
      return json({
        state: envRes.results[0] ?? null,
        nodes: { nodes_count: nodeRows.length, max_gen: maxGen, avg_fit: Number(avgFit.toFixed(1)) },
        biomes: biomeAgg,
        clans,
        probes: probesRes.results ?? [],
        ai_quota_today: quotaRes.results[0] ?? { day_utc: day, neurons_used: 0, calls: 0, exhausted: 0 },
        recent_metrics: metricsRes.results,
        map: { nodes: mapNodes, edges: mapEdges, pulses: mapPulses },
      });
    }

    if (url.pathname === '/chronicles' && req.method === 'GET') {
      const { results } = await env.DB.prepare(
        'SELECT id, created_ts, tick_from, tick_to, mood, trigger_reason, model, neurons_est, body FROM chronicles ORDER BY id DESC LIMIT 10'
      ).all();
      return json({ chronicles: results });
    }

    if (url.pathname === '/chronicle' && req.method === 'POST') {
      await ensureEvolutionColumns(env.DB);
      const envRow = (await env.DB.prepare('SELECT * FROM env_state WHERE id = 1').first()) as EnvStateWithChron | null;
      if (!envRow) return json({ ok: false, reason: 'no_env_state' }, 404);
      const res = await maybeRunChronicler(env, envRow, nowSec, true);
      return json(res);
    }

    if (url.pathname === '/tick' && req.method === 'POST') {
      const result = await runCycle(env, nowSec, true);
      return json(result);
    }

    if (url.pathname === '/report' && req.method === 'POST') {
      const report = await buildAndSendReport(env, nowSec);
      return json(report);
    }

    return json({ error: 'not_found' }, 404);
  },
};

async function runCycle(
  env: Env,
  nowSec: number,
  force: boolean
): Promise<Record<string, unknown>> {
  await ensureEvolutionColumns(env.DB);
  const [envRes, nodesRes, edgesRes, pulsesRes] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM env_state WHERE id = 1'),
    env.DB.prepare('SELECT * FROM nodes ORDER BY id ASC LIMIT 128'),
    env.DB.prepare('SELECT * FROM edges LIMIT 512'),
    env.DB.prepare(
      'SELECT origin_id, ch, signed_amp, ttl, created_tick FROM drer_pulses ORDER BY id DESC LIMIT 48'
    ),
  ]);

  const state = (envRes.results[0] as EnvStateWithChron | undefined) ?? {
    tick_seq: 0,
    rng_seed: 133742,
    diversity_ema: 1,
    last_run_ts: 0,
    last_rep_ts: 0,
    last_chron_ts: 0,
  };

  if (!force && nowSec - state.last_run_ts < 120) {
    return { skipped: true, reason: 'idempotency_guard' };
  }

  const nodes = nodesRes.results as unknown as NodeRow[];
  const edges = edgesRes.results as unknown as EdgeRow[];
  const pulses = pulsesRes.results as unknown as PulseRow[];

  if (nodes.length === 0) {
    return { skipped: true, reason: 'no_nodes_seeded' };
  }

  let probed = 0;
  let scoutsReassigned = 0;
  if (env.ENABLE_PROBES !== 'off') {
    const pr = await ingestScheduledProbes(env.DB, nodes, nowSec);
    probed = pr.probed;
    scoutsReassigned = pr.reassigned;
  }

  const microTicks = Math.max(1, Math.min(16, Number(env.MICRO_TICKS ?? 8) || 8));
  const res = runTickBatch(nodes, edges, pulses, state, microTicks);

  const bucketTs = Math.floor(nowSec / 300) * 300;
  const activeCount = nodes.filter((n) => n.state === 1).length;
  const avgEnergy =
    nodes.reduce((s, n) => s + n.energy, 0) / Math.max(1, nodes.length);
  const avgMono =
    nodes.reduce((s, n) => s + n.monotony, 0) / Math.max(1, nodes.length);
  const avgComp =
    nodes.reduce((s, n) => s + n.complexity, 0) / Math.max(1, nodes.length);
  const divAvg = res.metrics.diversity_sum / res.metrics.ticks_run;

  const stmts: D1PreparedStatement[] = [];
  stmts.push(
    env.DB.prepare(
      'UPDATE env_state SET tick_seq=?, rng_seed=?, diversity_ema=?, last_run_ts=? WHERE id=1'
    ).bind(state.tick_seq, state.rng_seed, state.diversity_ema, nowSec)
  );

  for (const n of res.dirtyNodes) {
    stmts.push(
      env.DB.prepare(
        'UPDATE nodes SET state=?, energy=?, xp=?, complexity=?, monotony=?, base_thresh=?, ch_mask=?, bypass_thresh=?, drer_bias=?, last_pkt=?, last_in_pkt=?, inbox_pkt=?, silent_ticks=?, gen=?, parent_id=?, lineage_id=?, age_ticks=?, dormant_streak=?, fitness=?, genome=?, mem4=? WHERE id=?'
      ).bind(
        n.state,
        n.energy,
        n.xp,
        n.complexity,
        n.monotony,
        n.base_thresh,
        n.ch_mask,
        n.bypass_thresh,
        n.drer_bias,
        n.last_pkt,
        n.last_in_pkt,
        n.inbox_pkt,
        n.silent_ticks,
        n.gen,
        n.parent_id,
        n.lineage_id,
        n.age_ticks,
        n.dormant_streak,
        Number(n.fitness.toFixed(2)),
        n.genome,
        n.mem4,
        n.id
      )
    );
  }

  for (const e of res.dirtyEdges) {
    stmts.push(
      env.DB.prepare(
        'UPDATE edges SET trust=?, weight=?, cooldown=? WHERE src_id=? AND dst_id=?'
      ).bind(e.trust, e.weight, e.cooldown, e.src_id, e.dst_id)
    );
  }

  for (const e of res.newEdges) {
    stmts.push(
      env.DB.prepare(
        'INSERT OR IGNORE INTO edges (src_id, dst_id, allowed_ops, allowed_ch, min_trust, trust, weight, energy_cost, cooldown, kind) VALUES (?,?,?,?,?,?,?,?,?,?)'
      ).bind(
        e.src_id,
        e.dst_id,
        e.allowed_ops,
        e.allowed_ch,
        e.min_trust,
        e.trust,
        e.weight,
        e.energy_cost,
        e.cooldown,
        e.kind
      )
    );
  }

  stmts.push(env.DB.prepare('DELETE FROM drer_pulses'));
  for (const p of res.remainingPulses.slice(0, 24)) {
    stmts.push(
      env.DB.prepare(
        'INSERT INTO drer_pulses (origin_id, ch, signed_amp, ttl, created_tick) VALUES (?,?,?,?,?)'
      ).bind(p.origin_id, p.ch, p.signed_amp, p.ttl, p.created_tick)
    );
  }

  const chHist = JSON.stringify({
    ok: res.metrics.ch_ok,
    err: res.metrics.ch_err,
    evo: {
      rebirths: res.metrics.rebirths,
      crossovers: res.metrics.crossovers,
      speciations: res.metrics.speciations,
      max_gen: res.metrics.max_gen,
      unique_lineages: res.metrics.unique_lineages,
      top_lineage_id: res.metrics.top_lineage_id,
      top_lineage_cnt: res.metrics.top_lineage_cnt,
      avg_fitness: res.metrics.avg_fitness,
    },
  });
  stmts.push(
    env.DB.prepare(
      'INSERT INTO agg_metrics (bucket_ts, ticks_run, active_nodes, dormant_nodes, avg_energy, avg_monotony, avg_complex, diversity, pkt_total, pkt_ok, pkt_err, bypass_try, bypass_ok, drer_emitted, env_injects, ch_hist_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(bucket_ts) DO UPDATE SET ticks_run=excluded.ticks_run, active_nodes=excluded.active_nodes, dormant_nodes=excluded.dormant_nodes, avg_energy=excluded.avg_energy, avg_monotony=excluded.avg_monotony, avg_complex=excluded.avg_complex, diversity=excluded.diversity, pkt_total=excluded.pkt_total, pkt_ok=excluded.pkt_ok, pkt_err=excluded.pkt_err, bypass_try=excluded.bypass_try, bypass_ok=excluded.bypass_ok, drer_emitted=excluded.drer_emitted, env_injects=excluded.env_injects, ch_hist_json=excluded.ch_hist_json'
    ).bind(
      bucketTs,
      res.metrics.ticks_run,
      activeCount,
      nodes.length - activeCount,
      avgEnergy,
      avgMono,
      avgComp,
      divAvg,
      res.metrics.pkt_total,
      res.metrics.pkt_ok,
      res.metrics.pkt_err,
      res.metrics.bypass_try,
      res.metrics.bypass_ok,
      res.metrics.drer_emitted,
      res.metrics.env_injects,
      chHist
    )
  );

  await env.DB.batch(stmts);

  const repInterval = Math.max(
    600,
    Number(env.REPORT_INTERVAL_SEC ?? 3600) || 3600
  );
  let reported = false;
  if (nowSec - state.last_rep_ts >= repInterval) {
    await buildAndSendReport(env, nowSec);
    reported = true;
  }

  let chronicler: Record<string, unknown> = { skipped: true, reason: 'disabled' };
  if (env.CHRONICLER_ENABLED === '1') {
    try {
      chronicler = await maybeRunChronicler(env, state, nowSec, false);
    } catch (err) {
      chronicler = { skipped: true, reason: 'exception', error: String(err).slice(0, 120) };
    }
  }

  return {
    ok: true,
    tick_seq: state.tick_seq,
    probed,
    scouts_reassigned: scoutsReassigned,
    dirty_nodes: res.dirtyNodes.length,
    dirty_edges: res.dirtyEdges.length,
    new_edges: res.newEdges.length,
    active_nodes: activeCount,
    diversity: Number(divAvg.toFixed(3)),
    rebirths: res.metrics.rebirths,
    speciations: res.metrics.speciations,
    max_gen: res.metrics.max_gen,
    unique_lineages: res.metrics.unique_lineages,
    top_lineage: res.metrics.top_lineage_id + ' (' + res.metrics.top_lineage_cnt + ')',
    reported,
    chronicler,
  };
}

async function buildAndSendReport(
  env: Env,
  nowSec: number
): Promise<Record<string, unknown>> {
  const repInterval = Math.max(
    600,
    Number(env.REPORT_INTERVAL_SEC ?? 3600) || 3600
  );
  const since = nowSec - repInterval;
  const [mRes, topEdges] = await env.DB.batch([
    env.DB.prepare(
      'SELECT * FROM agg_metrics WHERE bucket_ts >= ? ORDER BY bucket_ts ASC'
    ).bind(since),
    env.DB.prepare(
      'SELECT src_id, dst_id, allowed_ch, trust, weight, kind FROM edges ORDER BY trust DESC, weight DESC LIMIT 8'
    ),
  ]);

  const rows = mRes.results as Array<Record<string, unknown>>;
  if (rows.length === 0) {
    return { ok: false, reason: 'no_metrics' };
  }

  const sum = (k: string) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  let rebirths = 0;
  let speciations = 0;
  let maxGen = 1;
  let uniqueLin = 0;
  for (const r of rows) {
    try {
      const parsed = JSON.parse(String(r.ch_hist_json ?? '{}')) as { evo?: { rebirths?: number; speciations?: number; max_gen?: number; unique_lineages?: number } };
      rebirths += Number(parsed.evo?.rebirths ?? 0);
      speciations += Number(parsed.evo?.speciations ?? 0);
      maxGen = Math.max(maxGen, Number(parsed.evo?.max_gen ?? 1));
      uniqueLin = Number(parsed.evo?.unique_lineages ?? uniqueLin);
    } catch {
      // ignore
    }
  }

  const last = rows[rows.length - 1];
  const summary = {
    window_min: Math.round(repInterval / 60),
    ticks: sum('ticks_run'),
    active: Number(last.active_nodes ?? 0),
    dormant: Number(last.dormant_nodes ?? 0),
    avg_energy: Number(last.avg_energy ?? 0).toFixed(1),
    avg_monotony: Number(last.avg_monotony ?? 0).toFixed(1),
    diversity: Number(last.diversity ?? 0).toFixed(2),
    pkt_ok: sum('pkt_ok'),
    pkt_err: sum('pkt_err'),
    bypass: sum('bypass_ok') + '/' + sum('bypass_try'),
    drer: sum('drer_emitted'),
    env_injects: sum('env_injects'),
    max_gen: maxGen,
    rebirths,
    speciations,
    unique_lineages: uniqueLin,
    top_edges: topEdges.results,
  };

  const text = [
    '[Microworld v4 ' + summary.window_min + 'm] ticks=' + summary.ticks +
      ' | nodes=' + summary.active + '↑/' + summary.dormant + '↓' +
      ' | E=' + summary.avg_energy + ' mono=' + summary.avg_monotony +
      ' div=' + summary.diversity,
    'evo: gen=' + summary.max_gen + ' rebirths=' + summary.rebirths +
      ' new_clans=' + summary.speciations + ' clans=' + summary.unique_lineages,
    'pkts: ok=' + summary.pkt_ok + ' err=' + summary.pkt_err +
      ' | bypass=' + summary.bypass + ' | DRER=' + summary.drer +
      ' | env_nov=' + summary.env_injects,
  ].join(String.fromCharCode(10));

  let outText = text;
  if (env.LLM_WEBHOOK) {
    try {
      const r = await fetch(env.LLM_WEBHOOK, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: 'Дай 3 коротких вывода и аномалии по JSON-срезу:',
          data: summary,
        }),
      });
      if (r.ok) outText = await r.text();
    } catch {
      // fallback
    }
  }

  await sendNotify(
    env.TG_SEND_REPORTS === '1' ? env : { REPORT_WEBHOOK: env.REPORT_WEBHOOK },
    outText
  );

  await env.DB.batch([
    env.DB.prepare('UPDATE env_state SET last_rep_ts=? WHERE id=1').bind(nowSec),
    env.DB.prepare('DELETE FROM edges WHERE kind IN (1,2) AND trust <= 5'),
    env.DB.prepare('DELETE FROM agg_metrics WHERE bucket_ts < ?').bind(
      nowSec - 7 * 86400
    ),
  ]);

  return { ok: true, text: outText, summary };
}
