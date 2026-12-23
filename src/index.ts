import { BIOMES, biomeOf, computeBiomeFertility, runTickBatch } from './engine';
import { deleteProbe, ingestScheduledProbes, listProbes, seedStarterProbes, upsertProbe } from './probes';
import { CHRONICLER_MODELS, maybeRunChronicler, resolveChroniclerModel } from './chronicler';
import { renderDashboard } from './ui';
import { sendNotify } from './notify';
import { handleTgWebhook, setupTelegramBot } from './tg-bot';
import { decodeGenome, describeGenome } from './genome';
import { classifyBrainRole } from './brain';
import { loadWorldSnap, saveWorldSnap } from './snap';

const POP_MIN = 64;
const D1_DAILY_SOFT_LIMIT = 72000;

export interface Env {
  DB: D1Database; AI?: Ai; MICRO_TICKS?: string; POP_MAX?: string; REPORT_INTERVAL_SEC?: string; ENABLE_PROBES?: string;
  ADMIN_TOKEN?: string; LLM_WEBHOOK?: string; REPORT_WEBHOOK?: string; TG_BOT_TOKEN?: string; TG_CHAT_ID?: string; TG_SEND_REPORTS?: string;
  CHRONICLER_ENABLED?: string; CHRONICLER_MODEL?: string; CHRONICLER_INTERVAL_SEC?: string; CHRONICLER_MIN_COOLDOWN_SEC?: string;
  AI_DAILY_NEURON_LIMIT?: string; CHRONICLER_MIN_RESERVE?: string; CHRONICLER_EST_COST?: string;
}

async function ensureEnvColumns(db: D1Database): Promise<void> {
  const eInfo = await db.prepare('PRAGMA table_info(env_state)').all<{ name: string }>();
  const cols = new Set((eInfo.results ?? []).map((r) => r.name));
  const alters: D1PreparedStatement[] = [];
  if (!cols.has('last_chron_ts')) alters.push(db.prepare('ALTER TABLE env_state ADD COLUMN last_chron_ts INTEGER NOT NULL DEFAULT 0'));
  if (!cols.has('chron_model')) alters.push(db.prepare("ALTER TABLE env_state ADD COLUMN chron_model TEXT NOT NULL DEFAULT ''"));
  if (!cols.has('d1_day')) alters.push(db.prepare("ALTER TABLE env_state ADD COLUMN d1_day TEXT NOT NULL DEFAULT ''"));
  if (!cols.has('d1_writes')) alters.push(db.prepare('ALTER TABLE env_state ADD COLUMN d1_writes INTEGER NOT NULL DEFAULT 0'));
  if (alters.length > 0) await db.batch(alters);
}

function popMaxOf(env: Env): number { return Math.max(POP_MIN, Math.min(512, Number(env.POP_MAX ?? 256) || 256)); }
function utcDay(nowSec: number): string { return new Date(nowSec * 1000).toISOString().slice(0, 10); }
function isAuthorized(req: Request, env: Env): boolean { return Boolean(env.ADMIN_TOKEN) && req.headers.get('authorization') === 'Bearer ' + env.ADMIN_TOKEN; }
function json(data: unknown, status = 200): Response { return new Response(JSON.stringify(data, null, 2), { status, headers: { 'content-type': 'application/json; charset=utf-8' } }); }

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runCycle(env, Math.floor(controller.scheduledTime / 1000), false));
  },
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/' && req.method === 'GET') return new Response(renderDashboard(), { headers: { 'content-type': 'text/html; charset=utf-8' } });
    if (url.pathname === '/health') return json({ ok: true, service: 'cf-microworld', version: '6.1-civic', ai_bound: Boolean(env.AI), tg_configured: Boolean(env.TG_BOT_TOKEN) });
    if (url.pathname === '/tg/webhook' && req.method === 'POST') return handleTgWebhook(req, env);
    if (!isAuthorized(req, env)) return json({ error: 'unauthorized' }, 401);
    const nowSec = Math.floor(Date.now() / 1000);
    if (url.pathname === '/tg/setup' && req.method === 'POST') { const res = await setupTelegramBot(env, url.origin); return json(res, res.ok ? 200 : 400); }
    if (url.pathname === '/probes' && req.method === 'GET') return json({ ok: true, probes: await listProbes(env.DB) });
    if (url.pathname === '/probes/seed' && req.method === 'POST') { const count = await seedStarterProbes(env.DB); return json({ ok: true, seeded: count, probes: await listProbes(env.DB) }); }
    if (url.pathname === '/probes' && req.method === 'POST') {
      const body = (await req.json().catch(() => null)) as { ch?: unknown; scout_node?: unknown; url?: unknown } | null;
      const ch = Number(body?.ch); const scout = Number(body?.scout_node ?? ((ch * 4) % 64)); const targetUrl = String(body?.url ?? '').trim();
      if (!Number.isInteger(ch) || ch < 0 || ch > 15) return json({ error: 'ch must be integer 0..15' }, 400);
      if (!Number.isInteger(scout) || scout < 0 || scout > 511) return json({ error: 'scout_node must be integer 0..511' }, 400);
      if (!targetUrl.startsWith('https://') && !targetUrl.startsWith('http://')) return json({ error: 'url must start with http:// or https://' }, 400);
      return json({ ok: true, ch, scout_node: scout, url: await upsertProbe(env.DB, ch, scout, targetUrl), probes: await listProbes(env.DB) });
    }
    if (url.pathname === '/probes' && req.method === 'DELETE') {
      const ch = Number(url.searchParams.get('ch')); if (!Number.isInteger(ch) || ch < 0 || ch > 15) return json({ error: 'ch 0..15' }, 400);
      await deleteProbe(env.DB, ch); return json({ ok: true, deleted_ch: ch, probes: await listProbes(env.DB) });
    }
    if (url.pathname === '/chronicle/model' && req.method === 'POST') {
      await ensureEnvColumns(env.DB);
      const body = (await req.json().catch(() => null)) as { model?: unknown } | null;
      const model = String(body?.model ?? '').trim();
      if (model !== '' && (!model.startsWith('@cf/') || model.length > 120 || model.includes(' '))) return json({ error: 'model must start with @cf/' }, 400);
      await env.DB.prepare('UPDATE env_state SET chron_model = ? WHERE id = 1').bind(model).run();
      const snap = await loadWorldSnap(env.DB);
      if (snap) { snap.state.chron_model = model; await saveWorldSnap(env.DB, snap, nowSec); }
      return json({ ok: true, chron_model: model || env.CHRONICLER_MODEL || '@cf/google/gemma-4-26b-a4b-it', saved_override: model, models: CHRONICLER_MODELS });
    }
    if (url.pathname === '/status' && req.method === 'GET') {
      await ensureEnvColumns(env.DB); const day = utcDay(nowSec); const snap = await loadWorldSnap(env.DB);
      const [metricsRes, quotaRes, probesRes] = await env.DB.batch([
        env.DB.prepare('SELECT * FROM agg_metrics ORDER BY bucket_ts DESC LIMIT 24'),
        env.DB.prepare('SELECT * FROM ai_quota WHERE day_utc = ?').bind(day),
        env.DB.prepare('SELECT ch, scout_node, url, last_status, last_ms, checked_ts FROM probe_targets ORDER BY ch ASC'),
      ]);
      const nodes = snap?.nodes ?? []; const edges = snap?.edges ?? []; const pulses = snap?.pulses ?? []; const state = snap?.state ?? null;
      const pools = Array.isArray(state?.biome_pools) && state!.biome_pools.length === 4 ? state!.biome_pools : [0, 0, 0, 0];
      const maxGen = nodes.reduce((m, n) => Math.max(m, Number(n.gen ?? 1)), 1);
      const avgFit = nodes.reduce((s, n) => s + Number(n.fitness ?? 0), 0) / Math.max(1, nodes.length);
      const fert = computeBiomeFertility(nodes);
      const biomeAgg = BIOMES.map((b) => {
        const list = nodes.filter((n) => biomeOf(Number(n.id)).id === b.id);
        return { label: b.label, active: list.filter((n) => Number(n.state) === 1).length, total: list.length, avg_energy: Number((list.reduce((s, n) => s + Number(n.energy), 0) / Math.max(1, list.length)).toFixed(1)), avg_mono: Math.round(list.reduce((s, n) => s + Number(n.monotony), 0) / Math.max(1, list.length)), fertility: fert[b.id], pool: pools[b.id] };
      });
      const roles = { deceiver: 0, altruist: 0, predictor: 0, balanced: 0 };
      const byLin = new Map<number, { count: number; maxGen: number; fitSum: number; sample: string }>();
      let pHits = 0; let pTries = 0; let lOk = 0; let lCaught = 0; let totalRep = 0;
      for (const n of nodes) {
        roles[classifyBrainRole(n.brain ?? '')] += 1;
        pHits += Number(n.pred_hits ?? 0); pTries += Number(n.pred_tries ?? 0); lOk += Number(n.lies_ok ?? 0); lCaught += Number(n.lies_caught ?? 0); totalRep += Number(n.civic_rep ?? 0);
        const cur = byLin.get(n.lineage_id);
        if (!cur) byLin.set(n.lineage_id, { count: 1, maxGen: n.gen, fitSum: n.fitness, sample: n.genome });
        else { cur.count += 1; if (n.gen > cur.maxGen) cur.maxGen = n.gen; cur.fitSum += n.fitness; if (n.fitness > cur.fitSum / cur.count) cur.sample = n.genome; }
      }
      const clans = Array.from(byLin.entries()).sort((a, b) => b[1].count - a[1].count || b[1].fitSum - a[1].fitSum).slice(0, 8).map(([id, c]) => ({ lineage_id: id, members: c.count, max_gen: c.maxGen, avg_fit: Number((c.fitSum / c.count).toFixed(1)), genome: c.sample, traits: describeGenome(c.sample) }));
      const d1Used = state?.d1_day === day ? Number(state.d1_writes ?? 0) : 0;
      const lastM = metricsRes.results?.[0] as { ch_hist_json?: string } | undefined;
      let neuLast: Record<string, unknown> = {}; let civLast: Record<string, unknown> = {};
      try { const p = JSON.parse(String(lastM?.ch_hist_json ?? '{}')) as { neu?: Record<string, unknown>; civic?: Record<string, unknown> }; neuLast = p.neu ?? {}; civLast = p.civic ?? {}; } catch {}
      return json({
        state, nodes: { nodes_count: nodes.length, max_gen: maxGen, avg_fit: Number(avgFit.toFixed(1)) },
        population: { count: nodes.length, min: POP_MIN, max: popMaxOf(env), d1_writes_today: d1Used, d1_soft_limit: D1_DAILY_SOFT_LIMIT, d1_pct: Math.round((d1Used / D1_DAILY_SOFT_LIMIT) * 100), snap_kb: snap ? Number((JSON.stringify(snap).length / 1024).toFixed(1)) : 0 },
        neural: { roles, pred_acc: Number(neuLast.pred_acc ?? (pTries > 0 ? ((pHits / pTries) * 100).toFixed(1) : 0)), lies_ok: lOk, lies_caught: lCaught, last_lies_ok: Number(neuLast.lies_ok ?? 0), last_lies_caught: Number(neuLast.lies_caught ?? 0) },
        civic: { pools, total_rep: totalRep, deposits: Number(civLast.deposits ?? 0), audits: Number(civLast.audits ?? 0), rescues: Number(civLast.rescues ?? 0), births: Number(civLast.births ?? 0) },
        chronicler_model: resolveChroniclerModel(state, env.CHRONICLER_MODEL), chronicler_models: CHRONICLER_MODELS,
        biomes: biomeAgg, clans, probes: probesRes.results ?? [],
        ai_quota_today: quotaRes.results[0] ?? { day_utc: day, neurons_used: 0, calls: 0, exhausted: 0 },
        recent_metrics: metricsRes.results,
        map: {
          nodes: nodes.map((n) => [n.id, n.state, n.energy, n.complexity, decodeGenome(n.genome).hue, n.lineage_id, biomeOf(n.id).id, n.gen, classifyBrainRole(n.brain ?? ''), Number(n.civic_rep ?? 0)]),
          edges: edges.slice().sort((a, b) => (b.kind === 2 ? 1 : 0) - (a.kind === 2 ? 1 : 0) || b.trust - a.trust).slice(0, 180).map((e) => [e.src_id, e.dst_id, e.kind, e.trust]),
          pulses: pulses.slice(0, 24).map((p) => [p.origin_id, p.signed_amp]),
        },
      });
    }
    if (url.pathname === '/chronicles' && req.method === 'GET') return json({ chronicles: (await env.DB.prepare('SELECT id, created_ts, tick_from, tick_to, mood, trigger_reason, model, neurons_est, body FROM chronicles ORDER BY id DESC LIMIT 10').all()).results });
    if (url.pathname === '/chronicle' && req.method === 'POST') {
      await ensureEnvColumns(env.DB); const snap = await loadWorldSnap(env.DB); if (!snap) return json({ ok: false, reason: 'no_world_snap' }, 404);
      const res = await maybeRunChronicler(env, snap.state, nowSec, true, snap.nodes);
      if (res.ok) await saveWorldSnap(env.DB, snap, nowSec);
      return json(res);
    }
    if (url.pathname === '/tick' && req.method === 'POST') return json(await runCycle(env, nowSec, true));
    if (url.pathname === '/report' && req.method === 'POST') return json(await buildAndSendReport(env, nowSec));
    return json({ error: 'not_found' }, 404);
  },
};

async function runCycle(env: Env, nowSec: number, force: boolean): Promise<Record<string, unknown>> {
  await ensureEnvColumns(env.DB); const snap = await loadWorldSnap(env.DB); if (!snap) return { skipped: true, reason: 'no_nodes_seeded' };
  const { state, nodes, edges } = snap; if (!force && nowSec - state.last_run_ts < 120) return { skipped: true, reason: 'idempotency_guard' };
  const day = utcDay(nowSec); const d1UsedBefore = state.d1_day === day ? Number(state.d1_writes ?? 0) : 0;
  const popMax = popMaxOf(env); const canGrow = d1UsedBefore < D1_DAILY_SOFT_LIMIT * 0.9; const mustShrink = d1UsedBefore >= D1_DAILY_SOFT_LIMIT * 0.96;
  let probed = 0; let scoutsReassigned = 0; let protectedIds: number[] = [];
  if (env.ENABLE_PROBES !== 'off') { const pr = await ingestScheduledProbes(env.DB, nodes, nowSec); probed = pr.probed; scoutsReassigned = pr.reassigned; protectedIds = pr.protectedIds; }
  const baseTicks = Math.max(1, Math.min(16, Number(env.MICRO_TICKS ?? 8) || 8));
  const microTicks = nodes.length > 180 ? Math.min(baseTicks, 4) : nodes.length > 120 ? Math.min(baseTicks, 6) : baseTicks;
  const res = runTickBatch(nodes, edges, snap.pulses, state, microTicks, { minNodes: POP_MIN, maxNodes: popMax, canGrow, mustShrink, protectedIds });
  snap.pulses = res.remainingPulses;
  if (snap.edges.length > 900) { snap.edges.sort((a, b) => (b.kind === 2 ? 20 : 0) + b.trust - ((a.kind === 2 ? 20 : 0) + a.trust)); snap.edges.length = 900; }
  const bucketTs = Math.floor(nowSec / 300) * 300; const activeCount = nodes.filter((n) => n.state === 1).length;
  const avgEnergy = nodes.reduce((s, n) => s + n.energy, 0) / Math.max(1, nodes.length);
  const avgMono = nodes.reduce((s, n) => s + n.monotony, 0) / Math.max(1, nodes.length);
  const avgComp = nodes.reduce((s, n) => s + n.complexity, 0) / Math.max(1, nodes.length);
  const divAvg = res.metrics.diversity_sum / res.metrics.ticks_run;
  const d1WritesNew = d1UsedBefore + 3 + probed; state.last_run_ts = nowSec; state.d1_day = day; state.d1_writes = d1WritesNew;
  const chHist = JSON.stringify({
    ok: res.metrics.ch_ok, err: res.metrics.ch_err,
    evo: { rebirths: res.metrics.rebirths, crossovers: res.metrics.crossovers, speciations: res.metrics.speciations, born: res.metrics.born, culled: res.metrics.culled, pop: nodes.length, d1_used: d1WritesNew, max_gen: res.metrics.max_gen, unique_lineages: res.metrics.unique_lineages, top_lineage_id: res.metrics.top_lineage_id, top_lineage_cnt: res.metrics.top_lineage_cnt, avg_fitness: res.metrics.avg_fitness },
    neu: { pred_acc: res.metrics.pred_acc, pred_hits: res.metrics.pred_hits, pred_tries: res.metrics.pred_tries, lies_ok: res.metrics.lies_ok, lies_caught: res.metrics.lies_caught, roles: res.metrics.roles },
    civic: { pools: res.metrics.biome_pools, deposits: res.metrics.civic_deposits, audits: res.metrics.civic_audits, rescues: res.metrics.civic_rescues, births: res.metrics.civic_births },
  });
  await env.DB.batch([
    env.DB.prepare('INSERT INTO world_snap (id, pop, tick_seq, updated_ts, payload) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET pop=excluded.pop, tick_seq=excluded.tick_seq, updated_ts=excluded.updated_ts, payload=excluded.payload').bind(nodes.length, state.tick_seq, nowSec, JSON.stringify(snap)),
    env.DB.prepare('UPDATE env_state SET tick_seq=?, rng_seed=?, diversity_ema=?, last_run_ts=?, d1_day=?, d1_writes=? WHERE id=1').bind(state.tick_seq, state.rng_seed, state.diversity_ema, nowSec, day, d1WritesNew),
    env.DB.prepare('INSERT INTO agg_metrics (bucket_ts, ticks_run, active_nodes, dormant_nodes, avg_energy, avg_monotony, avg_complex, diversity, pkt_total, pkt_ok, pkt_err, bypass_try, bypass_ok, drer_emitted, env_injects, ch_hist_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(bucket_ts) DO UPDATE SET ticks_run=excluded.ticks_run, active_nodes=excluded.active_nodes, dormant_nodes=excluded.dormant_nodes, avg_energy=excluded.avg_energy, avg_monotony=excluded.avg_monotony, avg_complex=excluded.avg_complex, diversity=excluded.diversity, pkt_total=excluded.pkt_total, pkt_ok=excluded.pkt_ok, pkt_err=excluded.pkt_err, bypass_try=excluded.bypass_try, bypass_ok=excluded.bypass_ok, drer_emitted=excluded.drer_emitted, env_injects=excluded.env_injects, ch_hist_json=excluded.ch_hist_json').bind(bucketTs, res.metrics.ticks_run, activeCount, nodes.length - activeCount, avgEnergy, avgMono, avgComp, divAvg, res.metrics.pkt_total, res.metrics.pkt_ok, res.metrics.pkt_err, res.metrics.bypass_try, res.metrics.bypass_ok, res.metrics.drer_emitted, res.metrics.env_injects, chHist),
  ]);
  let snapDirty = false; const repInterval = Math.max(600, Number(env.REPORT_INTERVAL_SEC ?? 3600) || 3600); let reported = false;
  if (nowSec - state.last_rep_ts >= repInterval) { await buildAndSendReport(env, nowSec); state.last_rep_ts = nowSec; reported = true; snapDirty = true; }
  let chronicler: Record<string, unknown> = { skipped: true, reason: 'disabled' };
  if (env.CHRONICLER_ENABLED === '1') {
    const prevChron = Number(state.last_chron_ts ?? 0);
    try { chronicler = await maybeRunChronicler(env, state, nowSec, false, nodes); if (Number(state.last_chron_ts ?? 0) !== prevChron) snapDirty = true; }
    catch (err) { chronicler = { skipped: true, reason: 'exception', error: String(err).slice(0, 120) }; }
  }
  if (snapDirty) await saveWorldSnap(env.DB, snap, nowSec);
  return { ok: true, mode: 'world_snap', tick_seq: state.tick_seq, pop: nodes.length, born: res.metrics.born, culled: res.metrics.culled, civic_births: res.metrics.civic_births, civic_audits: res.metrics.civic_audits, civic_rescues: res.metrics.civic_rescues, pools: res.metrics.biome_pools, pred_acc: res.metrics.pred_acc, d1_writes_today: d1WritesNew, probed, active_nodes: activeCount, reported, chronicler };
}

async function buildAndSendReport(env: Env, nowSec: number): Promise<Record<string, unknown>> {
  const repInterval = Math.max(600, Number(env.REPORT_INTERVAL_SEC ?? 3600) || 3600);
  const [mRes, snap] = await Promise.all([env.DB.prepare('SELECT * FROM agg_metrics WHERE bucket_ts >= ? ORDER BY bucket_ts ASC').bind(nowSec - repInterval).all(), loadWorldSnap(env.DB)]);
  const rows = (mRes.results ?? []) as Array<Record<string, unknown>>; if (rows.length === 0) return { ok: false, reason: 'no_metrics' };
  const sum = (k: string) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  let born = 0; let culled = 0; let maxGen = 1; let liesOk = 0; let liesCaught = 0; let predAcc = 0; let audits = 0; let rescues = 0; let cBirths = 0;
  for (const r of rows) {
    try {
      const p = JSON.parse(String(r.ch_hist_json ?? '{}')) as { evo?: { born?: number; culled?: number; max_gen?: number }; neu?: { lies_ok?: number; lies_caught?: number; pred_acc?: number }; civic?: { audits?: number; rescues?: number; births?: number } };
      born += Number(p.evo?.born ?? 0); culled += Number(p.evo?.culled ?? 0); maxGen = Math.max(maxGen, Number(p.evo?.max_gen ?? 1));
      liesOk += Number(p.neu?.lies_ok ?? 0); liesCaught += Number(p.neu?.lies_caught ?? 0); if (p.neu?.pred_acc != null) predAcc = Number(p.neu.pred_acc);
      audits += Number(p.civic?.audits ?? 0); rescues += Number(p.civic?.rescues ?? 0); cBirths += Number(p.civic?.births ?? 0);
    } catch {}
  }
  const last = rows[rows.length - 1];
  const text = [
    '[Microworld v6.1 ' + Math.round(repInterval / 60) + 'm] pop=' + (snap?.nodes.length ?? 64) + ' (+' + born + '/-' + culled + ') | gen=' + maxGen + ' | ticks=' + sum('ticks_run'),
    'nodes=' + Number(last.active_nodes ?? 0) + '↑/' + Number(last.dormant_nodes ?? 0) + '↓ | E=' + Number(last.avg_energy ?? 0).toFixed(1) + ' | pred=' + predAcc + '% | lies=' + liesOk + '/' + liesCaught,
    'civic: audits=' + audits + ' rescues=' + rescues + ' civic_births=' + cBirths + ' pools=[' + (snap?.state.biome_pools ?? [0, 0, 0, 0]).join(',') + ']',
  ].join(String.fromCharCode(10));
  await sendNotify(env.TG_SEND_REPORTS === '1' ? env : { REPORT_WEBHOOK: env.REPORT_WEBHOOK }, text);
  await env.DB.batch([env.DB.prepare('UPDATE env_state SET last_rep_ts=? WHERE id=1').bind(nowSec), env.DB.prepare('DELETE FROM agg_metrics WHERE bucket_ts < ?').bind(nowSec - 7 * 86400)]);
  return { ok: true, text };
}
