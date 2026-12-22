import { BIOMES, biomeOf, computeBiomeFertility } from './engine';
import type { EnvState, NodeRow } from './engine';
import { sendNotify } from './notify';
import { broadcastChapterToTg } from './tg-bot';
import { describeGenome } from './genome';
import { classifyBrainRole } from './brain';

export const CHRONICLER_MODELS: Array<{ id: string; label: string }> = [
  { id: '@cf/google/gemma-4-26b-a4b-it', label: 'Gemma 4 26B (лучший русский)' },
  { id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', label: 'Llama 3.3 70B Fast' },
  { id: '@cf/zai-org/glm-4.7-flash', label: 'GLM 4.7 Flash (быстрая)' },
  { id: '@cf/meta/llama-3.1-8b-instruct-fast', label: 'Llama 3.1 8B (лёгкая)' },
];

const DEFAULT_MODEL = '@cf/google/gemma-4-26b-a4b-it';

export interface ChroniclerEnv {
  DB: D1Database;
  AI?: Ai;
  REPORT_WEBHOOK?: string;
  TG_BOT_TOKEN?: string;
  TG_CHAT_ID?: string;
  POP_MAX?: string;
  CHRONICLER_ENABLED?: string;
  CHRONICLER_MODEL?: string;
  CHRONICLER_INTERVAL_SEC?: string;
  CHRONICLER_MIN_COOLDOWN_SEC?: string;
  AI_DAILY_NEURON_LIMIT?: string;
  CHRONICLER_MIN_RESERVE?: string;
  CHRONICLER_EST_COST?: string;
}

export interface EnvStateWithChron extends EnvState {
  last_chron_ts?: number;
  chron_model?: string;
  d1_day?: string;
  d1_writes?: number;
}

type MoodKey = 'alarm' | 'stagnant' | 'restless' | 'calm';
interface QuotaRow { day_utc: string; neurons_used: number; calls: number; exhausted: number; }

const LENSES = [
  'борьба честных альтруистов, обманщиков и детекторов лжи в колонии',
  'соперничество двух кланов и их умение точно предсказывать сигналы',
  'контраст между Оазисом, Фронтиром, Архивом и Штормом',
  'расширение или сжатие численности роя в коридоре 64..256 узлов',
  'влияние реального пинга и сбоев Fortnite, Discord, Twitch и Cloudflare на разведчиков',
  'рождение нового мутировавшего поколения с более точным прогнозом',
];

export function resolveChroniclerModel(state: EnvStateWithChron | null | undefined, envModel?: string): string {
  const saved = typeof state?.chron_model === 'string' ? state.chron_model.trim() : '';
  if (saved && saved !== '@cf/google/gemma-3-12b-it') return saved;
  const fromEnv = typeof envModel === 'string' ? envModel.trim() : '';
  if (fromEnv && fromEnv !== '@cf/google/gemma-3-12b-it') return fromEnv;
  return DEFAULT_MODEL;
}

function utcDay(nowSec: number): string { return new Date(nowSec * 1000).toISOString().slice(0, 10); }
function num(v: string | undefined, fb: number): number { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : fb; }
function isReasoningModel(m: string): boolean { const l = m.toLowerCase(); return l.includes('gemma-4') || l.includes('glm-4') || l.includes('glm-5') || l.includes('qwen3') || l.includes('gpt-oss'); }

function deriveMood(s: { bypassTry: number; bypassOk: number; errRate: number; dormantRatio: number; avgMonotony: number; diversity: number; drerEmitted: number; rebirths: number; speciations: number; probeErrors: number; born: number; culled: number; liesOk: number; liesCaught: number }): { mood: MoodKey; tone: string } {
  const bf = s.bypassTry > 0 ? (s.bypassTry - s.bypassOk) / s.bypassTry : 0;
  if (s.probeErrors >= 2 || s.culled >= 3 || s.liesOk >= 6 || bf >= 0.55 || s.errRate >= 0.25 || s.dormantRatio >= 0.25) {
    return { mood: 'alarm', tone: 'напряжённый, острый, с ощущением скрытой угрозы и охоты на обманщиков' };
  }
  if (s.avgMonotony >= 115 || s.diversity < 0.4) return { mood: 'stagnant', tone: 'вязкий, сонный, тихий перед переменой' };
  if (s.born >= 2 || s.liesCaught >= 4 || s.rebirths >= 4 || s.speciations >= 1 || s.drerEmitted >= 28) {
    return { mood: 'restless', tone: 'живой, подвижный, с чувством эволюционной гонки и новых стратегий' };
  }
  return { mood: 'calm', tone: 'сдержанный, ясный, наблюдательный' };
}

function detectTrigger(nowSec: number, lastChronTs: number, intervalSec: number, minCooldownSec: number, force: boolean, s: { bypassTry: number; drerEmitted: number; diversity: number; dormantCount: number; rebirths: number; speciations: number; probeErrors: number; born: number; culled: number; liesCaught: number; liesOk: number }): string | null {
  if (force) return 'manual';
  const elapsed = nowSec - lastChronTs;
  if (elapsed >= intervalSec) return 'schedule';
  if (elapsed < Math.min(1800, minCooldownSec)) return null;
  if (s.probeErrors >= 1) return 'external_outage';
  if (s.speciations >= 1) return 'new_clan_born';
  if (s.born >= 3) return 'population_boom';
  if (s.culled >= 3) return 'population_cull';
  if (s.liesCaught + s.liesOk >= 10) return 'deception_wave';
  if (elapsed < minCooldownSec) return null;
  if (s.rebirths >= 8) return 'generation_shift';
  if (s.bypassTry >= 24) return 'bypass_spike';
  if (s.drerEmitted >= 45) return 'drer_wave';
  if (s.diversity < 0.35) return 'diversity_drop';
  if (s.dormantCount >= 14) return 'dormancy_wave';
  return null;
}

function extractAiText(raw: unknown): { text: string; totalTokens: number; finishReason: string } {
  if (!raw || typeof raw !== 'object') return { text: '', totalTokens: 0, finishReason: 'invalid_shape' };
  const obj = raw as { response?: unknown; choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }>; usage?: { total_tokens?: unknown } };
  const content = obj.choices?.[0]?.message?.content;
  let text = '';
  if (typeof obj.response === 'string' && obj.response.trim()) text = obj.response.trim();
  else if (typeof content === 'string' && content.trim()) text = content.trim();
  else if (Array.isArray(content)) text = content.map((p) => (typeof p === 'string' ? p : String((p as { text?: unknown })?.text ?? ''))).join('').trim();
  return { text, totalTokens: Number(obj.usage?.total_tokens ?? 0) || 0, finishReason: String(obj.choices?.[0]?.finish_reason ?? '') };
}

export async function maybeRunChronicler(env: ChroniclerEnv, state: EnvStateWithChron, nowSec: number, force: boolean, snapNodes?: NodeRow[]): Promise<Record<string, unknown>> {
  if (!force && env.CHRONICLER_ENABLED !== '1') return { skipped: true, reason: 'disabled' };
  if (!env.AI) return { skipped: true, reason: 'ai_binding_missing' };

  const day = utcDay(nowSec);
  const dailyLimit = num(env.AI_DAILY_NEURON_LIMIT, 10000);
  const minReserve = num(env.CHRONICLER_MIN_RESERVE, 2000);
  const estCost = Math.min(num(env.CHRONICLER_EST_COST, 150), 180);
  const intervalSec = Math.max(1800, num(env.CHRONICLER_INTERVAL_SEC, 7200));
  const minCooldownSec = Math.max(1800, num(env.CHRONICLER_MIN_COOLDOWN_SEC, 3600));
  const model = resolveChroniclerModel(state, env.CHRONICLER_MODEL);
  const lastChronTs = Number(state.last_chron_ts ?? 0);
  const sinceTs = lastChronTs > 0 ? lastChronTs : nowSec - intervalSec;

  const [quotaRes, metricsRes, probesRes, prevChronRes] = await env.DB.batch([
    env.DB.prepare('SELECT day_utc, neurons_used, calls, exhausted FROM ai_quota WHERE day_utc = ?').bind(day),
    env.DB.prepare('SELECT * FROM agg_metrics WHERE bucket_ts >= ? ORDER BY bucket_ts ASC').bind(sinceTs),
    env.DB.prepare('SELECT ch, scout_node, url, last_status, last_ms FROM probe_targets WHERE checked_ts > 0 ORDER BY last_status DESC, last_ms DESC LIMIT 6'),
    env.DB.prepare('SELECT id, mood, trigger_reason FROM chronicles ORDER BY id DESC LIMIT 2'),
  ]);
  const quota = (quotaRes.results[0] as QuotaRow | undefined) ?? { day_utc: day, neurons_used: 0, calls: 0, exhausted: 0 };
  const budget = Math.max(0, dailyLimit - minReserve);
  if (quota.exhausted === 1) return { skipped: true, reason: 'daily_quota_exhausted', day };
  if (!force && quota.neurons_used + estCost > budget) {
    return { skipped: true, reason: 'reserve_threshold_reached', used: quota.neurons_used, budget };
  }

  let rows = metricsRes.results as Array<Record<string, unknown>>;
  if (rows.length === 0) {
    const fb = await env.DB.prepare('SELECT * FROM agg_metrics ORDER BY bucket_ts DESC LIMIT 3').all();
    rows = (fb.results as Array<Record<string, unknown>>).reverse();
  }
  if (rows.length === 0 && !force) return { skipped: true, reason: 'no_metrics' };

  const sum = (k: string) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  let rebirths = 0; let speciations = 0; let maxGen = 1; let born = 0; let culled = 0; let liesOk = 0; let liesCaught = 0; let predAcc = 0;
  for (const r of rows) {
    try {
      const p = JSON.parse(String(r.ch_hist_json ?? '{}')) as { evo?: { rebirths?: number; speciations?: number; max_gen?: number; born?: number; culled?: number }; neu?: { lies_ok?: number; lies_caught?: number; pred_acc?: number } };
      rebirths += Number(p.evo?.rebirths ?? 0); speciations += Number(p.evo?.speciations ?? 0);
      born += Number(p.evo?.born ?? 0); culled += Number(p.evo?.culled ?? 0);
      maxGen = Math.max(maxGen, Number(p.evo?.max_gen ?? 1));
      liesOk += Number(p.neu?.lies_ok ?? 0); liesCaught += Number(p.neu?.lies_caught ?? 0);
      if (p.neu?.pred_acc != null) predAcc = Number(p.neu.pred_acc);
    } catch {}
  }

  const allNodes: NodeRow[] = snapNodes ?? [];
  const fert = computeBiomeFertility(allNodes);
  const biomesSummary = BIOMES.map((b) => {
    const list = allNodes.filter((n) => biomeOf(Number(n.id)).id === b.id);
    const active = list.filter((n) => Number(n.state) === 1).length;
    const avgE = list.reduce((s, n) => s + Number(n.energy), 0) / Math.max(1, list.length);
    return { biome: b.label, active: active + '/' + list.length, avg_energy: Number(avgE.toFixed(1)), fertility: fert[b.id] };
  });
  const roles = { deceiver: 0, altruist: 0, predictor: 0, balanced: 0 };
  const byLin = new Map<number, { count: number; maxGen: number; fitSum: number; sample: string }>();
  for (const n of allNodes) {
    roles[classifyBrainRole(n.brain ?? '')] += 1;
    const cur = byLin.get(n.lineage_id);
    if (!cur) byLin.set(n.lineage_id, { count: 1, maxGen: n.gen, fitSum: n.fitness, sample: n.genome });
    else { cur.count += 1; if (n.gen > cur.maxGen) cur.maxGen = n.gen; cur.fitSum += n.fitness; if (n.fitness > cur.fitSum / cur.count) cur.sample = n.genome; }
  }
  const dominantClans = Array.from(byLin.entries()).sort((a, b) => b[1].count - a[1].count || b[1].fitSum - a[1].fitSum).slice(0, 5).map(([id, c]) => ({ clan: id, members: c.count, max_gen: c.maxGen, avg_fit: Number((c.fitSum / c.count).toFixed(1)), traits: describeGenome(c.sample) }));
  const leaders = allNodes.slice().sort((a, b) => b.fitness - a.fitness).slice(0, 4).map((n) => ({ id: n.id, biome: biomeOf(n.id).label, gen: n.gen, clan: n.lineage_id, role: classifyBrainRole(n.brain ?? ''), fit: Number(n.fitness.toFixed(1)), traits: describeGenome(n.genome) }));
  const fading = allNodes.slice().sort((a, b) => a.state - b.state || a.energy - b.energy).slice(0, 3).map((n) => ({ id: n.id, biome: biomeOf(n.id).label, energy: n.energy, role: classifyBrainRole(n.brain ?? '') }));

  const probeRows = (probesRes.results ?? []) as Array<{ ch: number; scout_node: number; url: string; last_status: number; last_ms: number }>;
  const probeErrors = probeRows.filter((p) => p.last_status === 0 || p.last_status >= 400).length;
  const last = rows[rows.length - 1] ?? {};
  const activeCount = Number(last.active_nodes ?? allNodes.length);
  const dormantCount = Number(last.dormant_nodes ?? 0);
  const totalNodes = Math.max(1, allNodes.length || activeCount + dormantCount);
  const pktTotal = Math.max(1, sum('pkt_total'));
  const stats = {
    windowMin: Math.max(5, Math.round((nowSec - sinceTs) / 60)), ticks: sum('ticks_run'),
    activeCount, dormantCount, dormantRatio: dormantCount / totalNodes,
    avgEnergy: Number(Number(last.avg_energy ?? 0).toFixed(1)), avgMonotony: Number(Number(last.avg_monotony ?? 0).toFixed(1)),
    diversity: Number(Number(last.diversity ?? state.diversity_ema ?? 0.8).toFixed(2)),
    pktOk: sum('pkt_ok'), pktErr: sum('pkt_err'), errRate: sum('pkt_err') / pktTotal,
    bypassTry: sum('bypass_try'), bypassOk: sum('bypass_ok'), drerEmitted: sum('drer_emitted'),
    rebirths, speciations, maxGen, probeErrors, born, culled, liesOk, liesCaught, predAcc,
  };

  const trigger = detectTrigger(nowSec, lastChronTs, intervalSec, minCooldownSec, force, stats);
  if (!trigger) return { skipped: true, reason: 'interval_and_no_shift' };
  const { mood, tone } = deriveMood(stats);
  const prevList = (prevChronRes.results ?? []) as Array<{ id: number }>;
  const lens = LENSES[(state.tick_seq + prevList.length) % LENSES.length];
  const popCap = Math.max(64, Math.min(512, Number(env.POP_MAX ?? 256) || 256));
  const dossier = {
    suggested_lens: lens, mood, biomes: biomesSummary,
    population: { total: allNodes.length, floor: 64, cap: popCap, born: stats.born, culled: stats.culled },
    intelligence: { prediction_accuracy_pct: stats.predAcc, lies_succeeded: stats.liesOk, lies_caught: stats.liesCaught, roles },
    network: { active: stats.activeCount, dormant: stats.dormantCount, avg_energy: stats.avgEnergy, avg_monotony: stats.avgMonotony, diversity: stats.diversity, rebirths: stats.rebirths, new_clans: stats.speciations, max_generation: stats.maxGen },
    dominant_clans: dominantClans, leaders, fading_nodes: fading,
    external_services: probeRows.map((p) => ({ channel: p.ch, url: p.url, status: p.last_status, ms: p.last_ms })),
  };

  const sysPrompt = [
    'Ты — автор коротких документально-художественных заметок о цифровом микромире (Оазис, Фронтир, Архив, Шторм). В каждом узле живёт маленькая нейросеть: одни учатся точно предсказывать сигналы, другие помогают соседям, третьи пытаются обмануть и украсть энергию, а четвёртые их разоблачают.',
    'Настроение главы: ' + tone + '.',
    'Правила:',
    '1. Строго чистый, живой русский язык — без английских слов (кроме названий сервисов и DRER) и без канцеляризмов.',
    '2. НЕ упоминай технические ключи вроде drer_wave, deception_wave, population_boom, ch или имена полей JSON.',
    '3. Начинай сразу с конкретной детали, без штампов вроде «в пространстве узлов».',
    '4. Раскрой один фокус (ориентир: ' + lens + ') в 2–3 коротких абзаца (110–190 слов). Без списков и заголовков.',
  ].join(String.fromCharCode(10));
  const messages = [{ role: 'system', content: sysPrompt }, { role: 'user', content: 'Фактический срез событий:' + String.fromCharCode(10) + JSON.stringify(dossier) }];

  let text = ''; let finishReason = ''; let neuronsEst = estCost;
  try {
    const aiClient = env.AI as unknown as { run(m: string, input: Record<string, unknown>): Promise<unknown> };
    const payload: Record<string, unknown> = { messages, max_tokens: isReasoningModel(model) ? 900 : 480, temperature: 0.85 };
    if (isReasoningModel(model)) payload.chat_template_kwargs = { enable_thinking: false };
    let raw: unknown;
    try { raw = await aiClient.run(model, payload); }
    catch (firstErr) {
      if (payload.chat_template_kwargs) { delete payload.chat_template_kwargs; raw = await aiClient.run(model, payload); }
      else throw firstErr;
    }
    const parsed = extractAiText(raw);
    text = parsed.text; finishReason = parsed.finishReason;
    neuronsEst = parsed.totalTokens > 0 ? Math.max(40, Math.round(parsed.totalTokens * 0.08)) : Math.max(60, Math.round(((sysPrompt.length + text.length) / 4) * 0.08));
  } catch (err) {
    const msg = String(err ?? '');
    if (msg.includes('4006') || msg.toLowerCase().includes('free allocation')) {
      await env.DB.prepare('INSERT INTO ai_quota (day_utc, neurons_used, calls, exhausted, updated_ts) VALUES (?, ?, 0, 1, ?) ON CONFLICT(day_utc) DO UPDATE SET exhausted=1, updated_ts=excluded.updated_ts').bind(day, dailyLimit, nowSec).run();
      return { skipped: true, reason: 'ai_error_4006_exhausted', day };
    }
    return { skipped: true, reason: 'ai_call_failed', model, error: msg.slice(0, 180) };
  }
  if (!text) return { skipped: true, reason: 'empty_ai_response', model, finish_reason: finishReason };

  const tickTo = state.tick_seq; const tickFrom = Math.max(0, tickTo - stats.ticks);
  const focusHint = 'mood=' + mood + ';trigger=' + trigger + ';pop=' + allNodes.length + ';gen=' + stats.maxGen;
  const batchRes = await env.DB.batch([
    env.DB.prepare('INSERT INTO ai_quota (day_utc, neurons_used, calls, exhausted, updated_ts) VALUES (?, ?, 1, 0, ?) ON CONFLICT(day_utc) DO UPDATE SET neurons_used=neurons_used+excluded.neurons_used, calls=calls+1, updated_ts=excluded.updated_ts').bind(day, neuronsEst, nowSec),
    env.DB.prepare('INSERT INTO chronicles (created_ts, tick_from, tick_to, mood, tone_hint, focus_hint, trigger_reason, model, neurons_est, body) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(nowSec, tickFrom, tickTo, mood, tone, focusHint, trigger, model, neuronsEst, text),
    env.DB.prepare('UPDATE env_state SET last_chron_ts = ? WHERE id = 1').bind(nowSec),
    env.DB.prepare('DELETE FROM chronicles WHERE id NOT IN (SELECT id FROM chronicles ORDER BY id DESC LIMIT 120)'),
    env.DB.prepare('DELETE FROM ai_quota WHERE updated_ts < ?').bind(nowSec - 14 * 86400),
  ]);
  state.last_chron_ts = nowSec;
  const insertedId = Number(batchRes[1]?.meta?.last_row_id ?? 0);
  let tgSent = 0;
  if (env.TG_BOT_TOKEN) tgSent = await broadcastChapterToTg(env, { id: insertedId, created_ts: nowSec, tick_from: tickFrom, tick_to: tickTo, mood, trigger_reason: trigger, neurons_est: neuronsEst, body: text }).catch(() => 0);
  if (env.REPORT_WEBHOOK) await sendNotify({ REPORT_WEBHOOK: env.REPORT_WEBHOOK }, '📖 Летописец [' + mood + ' | ' + trigger + ' | pop ' + allNodes.length + ' | gen ' + stats.maxGen + ' | ~' + neuronsEst + 'n]' + String.fromCharCode(10, 10) + text);
  return { ok: true, chapter_id: insertedId, mood, trigger, pop: allNodes.length, pred_acc: stats.predAcc, lies_ok: stats.liesOk, lies_caught: stats.liesCaught, model, neurons_est: neuronsEst, quota_used_today: quota.neurons_used + neuronsEst, quota_budget: budget, tg_sent: tgSent, text };
}
