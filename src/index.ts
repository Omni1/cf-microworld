import { runTickBatch } from './engine';
import type { EdgeRow, EnvState, NodeRow, PulseRow } from './engine';
import { ingestScheduledProbes } from './probes';

export interface Env {
  DB: D1Database;
  MICRO_TICKS?: string;
  REPORT_INTERVAL_SEC?: string;
  ENABLE_PROBES?: string;
  ADMIN_TOKEN?: string;
  LLM_WEBHOOK?: string;
  REPORT_WEBHOOK?: string;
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

    if (url.pathname === '/health') {
      return json({ ok: true, service: 'cf-microworld' });
    }

    if (!isAuthorized(req, env)) {
      return json({ error: 'unauthorized' }, 401);
    }

    const nowSec = Math.floor(Date.now() / 1000);

    if (url.pathname === '/status' && req.method === 'GET') {
      const [envRes, metricsRes, countRes] = await env.DB.batch([
        env.DB.prepare('SELECT * FROM env_state WHERE id = 1'),
        env.DB.prepare('SELECT * FROM agg_metrics ORDER BY bucket_ts DESC LIMIT 12'),
        env.DB.prepare('SELECT COUNT(*) AS nodes_count FROM nodes'),
      ]);
      return json({
        state: envRes.results[0] ?? null,
        nodes: countRes.results[0] ?? null,
        recent_metrics: metricsRes.results,
      });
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
  const [envRes, nodesRes, edgesRes, pulsesRes] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM env_state WHERE id = 1'),
    env.DB.prepare('SELECT * FROM nodes ORDER BY id ASC LIMIT 128'),
    env.DB.prepare('SELECT * FROM edges LIMIT 512'),
    env.DB.prepare(
      'SELECT origin_id, ch, signed_amp, ttl, created_tick FROM drer_pulses ORDER BY id DESC LIMIT 48'
    ),
  ]);

  const state = (envRes.results[0] as EnvState | undefined) ?? {
    tick_seq: 0,
    rng_seed: 133742,
    diversity_ema: 1,
    last_run_ts: 0,
    last_rep_ts: 0,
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
  if (env.ENABLE_PROBES === '1') {
    probed = await ingestScheduledProbes(env.DB, nodes, nowSec);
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
        'UPDATE nodes SET state=?, energy=?, xp=?, complexity=?, monotony=?, ch_mask=?, bypass_thresh=?, drer_bias=?, last_pkt=?, last_in_pkt=?, inbox_pkt=?, silent_ticks=? WHERE id=?'
      ).bind(
        n.state,
        n.energy,
        n.xp,
        n.complexity,
        n.monotony,
        n.ch_mask,
        n.bypass_thresh,
        n.drer_bias,
        n.last_pkt,
        n.last_in_pkt,
        n.inbox_pkt,
        n.silent_ticks,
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

  const chHist = JSON.stringify({ ok: res.metrics.ch_ok, err: res.metrics.ch_err });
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

  return {
    ok: true,
    tick_seq: state.tick_seq,
    probed,
    dirty_nodes: res.dirtyNodes.length,
    dirty_edges: res.dirtyEdges.length,
    new_edges: res.newEdges.length,
    active_nodes: activeCount,
    diversity: Number(divAvg.toFixed(3)),
    reported,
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
    top_edges: topEdges.results,
  };

  let text = [
    '[Microworld ' + summary.window_min + 'm] ticks=' + summary.ticks +
      ' | nodes=' + summary.active + '↑/' + summary.dormant + '↓' +
      ' | E=' + summary.avg_energy + ' mono=' + summary.avg_monotony +
      ' div=' + summary.diversity,
    'pkts: ok=' + summary.pkt_ok + ' err=' + summary.pkt_err +
      ' | bypass=' + summary.bypass + ' | DRER=' + summary.drer +
      ' | env_nov=' + summary.env_injects,
  ].join(String.fromCharCode(10));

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
      if (r.ok) text = await r.text();
    } catch {
      // fallback to deterministic summary
    }
  }

  if (env.REPORT_WEBHOOK) {
    await fetch(env.REPORT_WEBHOOK, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    }).catch(() => {});
  }

  await env.DB.batch([
    env.DB.prepare('UPDATE env_state SET last_rep_ts=? WHERE id=1').bind(nowSec),
    env.DB.prepare('DELETE FROM edges WHERE kind IN (1,2) AND trust <= 5'),
    env.DB.prepare('DELETE FROM agg_metrics WHERE bucket_ts < ?').bind(
      nowSec - 7 * 86400
    ),
  ]);

  return { ok: true, text, summary };
}
