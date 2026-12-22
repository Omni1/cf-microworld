import { BIOMES, biomeOf, computeBiomeFertility } from './engine';
import type { EnvState } from './engine';
import { sendNotify } from './notify';
import { broadcastChapterToTg } from './tg-bot';
import { describeGenome } from './genome';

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

interface QuotaRow {
  day_utc: string;
  neurons_used: number;
  calls: number;
  exhausted: number;
}

const LENSES = [
  'соперничество двух кланов и их разные стратегии выживания',
  'контраст между Оазисом, Фронтиром, Архивом и Штормом (кто теснит соседей, а где свободно)',
  'расширение или сжатие численности роя относительно предела 64..128 узлов',
  'влияние внешнего сигнала (Fortnite, Discord, Twitch, Cloudflare) на разведчиков',
  'рождение нового мутировавшего поколения или неожиданного вида',
  'тихие внутренние сдвиги доверия, усталости и памяти о недавних ошибках',
];

export function resolveChroniclerModel(state: EnvStateWithChron | null | undefined, envModel?: string): string {
  const saved = typeof state?.chron_model === 'string' ? state.chron_model.trim() : '';
  if (saved && saved !== '@cf/google/gemma-3-12b-it') return saved;
  const fromEnv = typeof envModel === 'string' ? envModel.trim() : '';
  if (fromEnv && fromEnv !== '@cf/google/gemma-3-12b-it') return fromEnv;
  return DEFAULT_MODEL;
}

function utcDay(nowSec: number): string {
  return new Date(nowSec * 1000).toISOString().slice(0, 10);
}

function num(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function isReasoningModel(model: string): boolean {
  const m = model.toLowerCase();
  return m.includes('gemma-4') || m.includes('glm-4') || m.includes('glm-5') || m.includes('qwen3') || m.includes('gpt-oss');
}

function deriveMood(stats: { bypassTry: number; bypassOk: number; errRate: number; dormantRatio: number; avgMonotony: number; diversity: number; drerEmitted: number; rebirths: number; speciations: number; probeErrors: number; born: number; culled: number }): { mood: MoodKey; tone: string } {
  const bypassFailRate = stats.bypassTry > 0 ? (stats.bypassTry - stats.bypassOk) / stats.bypassTry : 0;
  if (stats.probeErrors >= 2 || stats.culled >= 3 || bypassFailRate >= 0.55 || stats.errRate >= 0.25 || stats.dormantRatio >= 0.25) {
    return { mood: 'alarm', tone: 'напряжённый, тревожный, с ощущением сбоя и нарастающего давления' };
  }
  if (stats.avgMonotony >= 115 || stats.diversity < 0.4) {
    return { mood: 'stagnant', tone: 'вязкий, сонный, тихий перед переменой' };
  }
  if (stats.born >= 2 || stats.rebirths >= 4 || stats.speciations >= 1 || stats.drerEmitted >= 28) {
    return { mood: 'restless', tone: 'живой, подвижный, с чувством роста, смены эпох и перестройки кланов' };
  }
  return { mood: 'calm', tone: 'сдержанный, ясный, наблюдательный' };
}

function detectTrigger(nowSec: number, lastChronTs: number, intervalSec: number, minCooldownSec: number, force: boolean, stats: { bypassTry: number; drerEmitted: number; diversity: number; dormantCount: number; rebirths: number; speciations: number; probeErrors: number; born: number; culled: number }): string | null {
  if (force) return 'manual';
  const elapsed = nowSec - lastChronTs;
  if (elapsed >= intervalSec) return 'schedule';
  if (elapsed < Math.min(1800, minCooldownSec)) return null;
  if (stats.probeErrors >= 1) return 'external_outage';
  if (stats.speciations >= 1) return 'new_clan_born';
  if (stats.born >= 3) return 'population_boom';
  if (stats.culled >= 3) return 'population_cull';
  if (elapsed < minCooldownSec) return null;
  if (stats.rebirths >= 8) return 'generation_shift';
  if (stats.bypassTry >= 24) return 'bypass_spike';
  if (stats.drerEmitted >= 45) return 'drer_wave';
  if (stats.diversity < 0.35) return 'diversity_drop';
  if (stats.dormantCount >= 14) return 'dormancy_wave';
  return null;
}

function extractAiText(raw: unknown): { text: string; totalTokens: number; finishReason: string } {
  if (!raw || typeof raw !== 'object') return { text: '', totalTokens: 0, finishReason: 'invalid_shape' };
  const obj = raw as { response?: unknown; choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }>; usage?: { total_tokens?: unknown } };
  const content = obj.choices?.[0]?.message?.content;
  let text = '';
  if (typeof obj.response === 'string' && obj.response.trim()) text = obj.response.trim();
  else if (typeof content === 'string' && content.trim()) text = content.trim();
  else if (Array.isArray(content)) text = content.map((part) => (typeof part === 'string' ? part : String((part as { text?: unknown })?.text ?? ''))).join('').trim();
  return { text, totalTokens: Number(obj.usage?.total_tokens ?? 0) || 0, finishReason: String(obj.choices?.[0]?.finish_reason ?? '') };
}

export async function maybeRunChronicler(env: ChroniclerEnv, state: EnvStateWithChron, nowSec: number, force: boolean): Promise<Record<string, unknown>> {
  if (!force && env.CHRONICLER_ENABLED !== '1') return { skipped: true, reason: 'disabled' };
  if (!env.AI) return { skipped: true, reason: 'ai_binding_missing' };

  const day = utcDay(nowSec);
  const dailyLimit = num(env.AI_DAILY_NEURON_LIMIT, 10000);
  const minReserve = num(env.CHRONICLER_MIN_RESERVE, 2000);
  const estCost = num(env.CHRONICLER_EST_COST, 180);
  const intervalSec = Math.max(1800, num(env.CHRONICLER_INTERVAL_SEC, 7200));
  const minCooldownSec = Math.max(1800, num(env.CHRONICLER_MIN_COOLDOWN_SEC, 3600));
  const model = resolveChroniclerModel(state, env.CHRONICLER_MODEL);
  const lastChronTs = Number(state.last_chron_ts ?? 0);
  const sinceTs = lastChronTs > 0 ? lastChronTs : nowSec - intervalSec;

  const [quotaRes, metricsRes, allNodesRes, weakNodesRes, topNodesRes, clansRes, probesRes, prevChronRes] = await env.DB.batch([
    env.DB.prepare('SELECT day_utc, neurons_used, calls, exhausted FROM ai_quota WHERE day_utc = ?').bind(day),
    env.DB.prepare('SELECT * FROM agg_metrics WHERE bucket_ts >= ? ORDER BY bucket_ts ASC').bind(sinceTs),
    env.DB.prepare('SELECT id, state, energy FROM nodes LIMIT 200'),
    env.DB.prepare('SELECT id, gen, lineage_id, state, energy, monotony, fitness FROM nodes WHERE state = 0 OR energy <= 35 ORDER BY state ASC, energy ASC LIMIT 4'),
    env.DB.prepare('SELECT id, gen, lineage_id, complexity, fitness, genome FROM nodes ORDER BY fitness DESC, complexity DESC LIMIT 4'),
    env.DB.prepare('SELECT lineage_id, COUNT(*) AS members, MAX(gen) AS max_gen, ROUND(AVG(fitness),1) AS avg_fit, MIN(genome) AS sample_genome FROM nodes GROUP BY lineage_id ORDER BY members DESC, avg_fit DESC LIMIT 5'),
    env.DB.prepare('SELECT ch, scout_node, url, last_status, last_ms FROM probe_targets WHERE checked_ts > 0 ORDER BY last_status DESC, last_ms DESC LIMIT 6'),
    env.DB.prepare('SELECT id, mood, trigger_reason FROM chronicles ORDER BY id DESC LIMIT 2'),
  ]);

  const quota = (quotaRes.results[0] as QuotaRow | undefined) ?? { day_utc: day, neurons_used: 0, calls: 0, exhausted: 0 };
  const budget = Math.max(0, dailyLimit - minReserve);
  if (quota.exhausted === 1) return { skipped: true, reason: 'daily_quota_exhausted', day };
  if (quota.neurons_used + estCost > budget) return { skipped: true, reason: 'reserve_threshold_reached', used: quota.neurons_used, budget };

  let rows = metricsRes.results as Array<Record<string, unknown>>;
  if (rows.length === 0) {
    const fb = await env.DB.prepare('SELECT * FROM agg_metrics ORDER BY bucket_ts DESC LIMIT 3').all();
    rows = (fb.results as Array<Record<string, unknown>>).reverse();
  }
  if (rows.length === 0 && !force) return { skipped: true, reason: 'no_metrics' };

  const sum = (k: string) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  let rebirths = 0; let speciations = 0; let maxGen = 1; let born = 0; let culled = 0;
  for (const r of rows) {
    try {
      const parsed = JSON.parse(String(r.ch_hist_json ?? '{}')) as { evo?: { rebirths?: number; speciations?: number; max_gen?: number; born?: number; culled?: number } };
      rebirths += Number(parsed.evo?.rebirths ?? 0);
      speciations += Number(parsed.evo?.speciations ?? 0);
      born += Number(parsed.evo?.born ?? 0);
      culled += Number(parsed.evo?.culled ?? 0);
      maxGen = Math.max(maxGen, Number(parsed.evo?.max_gen ?? 1));
    } catch {}
  }

  const allNodes = (allNodesRes.results ?? []) as Array<{ id: number; state: number; energy: number }>;
  const fert = computeBiomeFertility(allNodes);
  const biomesSummary = BIOMES.map((b) => {
    const list = allNodes.filter((n) => biomeOf(Number(n.id)).id === b.id);
    const active = list.filter((n) => Number(n.state) === 1).length;
    const avgE = list.reduce((s, n) => s + Number(n.energy), 0) / Math.max(1, list.length);
    return { biome: b.label, active: active + '/' + list.length, avg_energy: Number(avgE.toFixed(1)), fertility: fert[b.id] };
  });

  const probeRows = (probesRes.results ?? []) as Array<{ ch: number; scout_node: number; url: string; last_status: number; last_ms: number }>;
  const probeErrors = probeRows.filter((p) => p.last_status === 0 || p.last_status >= 400).length;
  const last = rows[rows.length - 1] ?? {};
  const activeCount = Number(last.active_nodes ?? allNodes.length);
  const dormantCount = Number(last.dormant_nodes ?? 0);
  const totalNodes = Math.max(1, allNodes.length);
  const pktTotal = Math.max(1, sum('pkt_total'));
  const stats = {
    windowMin: Math.max(5, Math.round((nowSec - sinceTs) / 60)), ticks: sum('ticks_run'),
    activeCount, dormantCount, dormantRatio: dormantCount / totalNodes,
    avgEnergy: Number(Number(last.avg_energy ?? 0).toFixed(1)), avgMonotony: Number(Number(last.avg_monotony ?? 0).toFixed(1)),
    diversity: Number(Number(last.diversity ?? state.diversity_ema ?? 0.8).toFixed(2)),
    pktOk: sum('pkt_ok'), pktErr: sum('pkt_err'), errRate: sum('pkt_err') / pktTotal,
    bypassTry: sum('bypass_try'), bypassOk: sum('bypass_ok'), drerEmitted: sum('drer_emitted'),
    rebirths, speciations, maxGen, probeErrors, born, culled,
  };

  const trigger = detectTrigger(nowSec, lastChronTs, intervalSec, minCooldownSec, force, stats);
  if (!trigger) return { skipped: true, reason: 'interval_and_no_shift' };
  const { mood, tone } = deriveMood(stats);
  const prevList = (prevChronRes.results ?? []) as Array<{ id: number; mood: string; trigger_reason: string }>;
  const lens = LENSES[(state.tick_seq + prevList.length) % LENSES.length];
  const popCap = Math.max(64, Math.min(160, Number(env.POP_MAX ?? 128) || 128));
  const dossier = {
    suggested_lens: lens, mood, biomes: biomesSummary,
    population: { total: allNodes.length, floor: 64, cap: popCap, born: stats.born, culled: stats.culled, d1_writes_today: state.d1_day === day ? Number(state.d1_writes ?? 0) : 0 },
    network: { active: stats.activeCount, dormant: stats.dormantCount, avg_energy: stats.avgEnergy, avg_monotony: stats.avgMonotony, diversity: stats.diversity, rebirths: stats.rebirths, new_clans: stats.speciations, max_generation: stats.maxGen },
    dominant_clans: (clansRes.results as Array<Record<string, unknown>>).map((c) => ({ clan: c.lineage_id, members: c.members, max_gen: c.max_gen, avg_fit: c.avg_fit, traits: describeGenome(String(c.sample_genome ?? '')) })),
    leaders: (topNodesRes.results as Array<Record<string, unknown>>).map((n) => ({ id: n.id, biome: biomeOf(Number(n.id)).label, gen: n.gen, clan: n.lineage_id, fit: Number(n.fitness ?? 0).toFixed(1), traits: describeGenome(String(n.genome ?? '')) })),
    fading_nodes: (weakNodesRes.results as Array<Record<string, unknown>>).map((n) => ({ id: n.id, biome: biomeOf(Number(n.id)).label, energy: n.energy, monotony: n.monotony })),
    external_services: probeRows.map((p) => ({ channel: p.ch, url: p.url, status: p.last_status, ms: p.last_ms })),
  };

  const sysPrompt = [
    'Ты — талантливый автор коротких документально-художественных заметок о цифровом микромире, поделённом на четыре области: Оазис, Фронтир, Архив и Шторм. Популяция умеет сама расти сверх 64 узлов и сжиматься обратно до минимума 64 под давлением ресурсов.',
    'Настроение главы: ' + tone + '.',
    'Строгие правила:',
    '1. Пиши строго на чистом, живом русском языке — без английских слов (кроме названий сервисов и аббревиатуры DRER) и без канцеляризмов.',
    '2. НИКОГДА не упоминай технические ключи вроде drer_wave, bypass_spike, population_boom, ch или названия полей JSON.',
    '3. НЕ начинай со штампов вроде «в пространстве узлов» или «в глубине микромира» — начинай сразу с конкретной детали.',
    '4. Раскрой один фокус (ориентир: ' + lens + ') в 2–3 коротких абзаца (110–190 слов). Без списков и заголовков.',
  ].join(String.fromCharCode(10));
  const userPrompt = 'Фактический срез событий:' + String.fromCharCode(10) + JSON.stringify(dossier);
  const messages = [{ role: 'system', content: sysPrompt }, { role: 'user', content: userPrompt }];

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
    neuronsEst = parsed.totalTokens > 0 ? Math.max(40, Math.round(parsed.totalTokens * 0.08)) : Math.max(60, Math.round(((sysPrompt.length + userPrompt.length + text.length) / 4) * 0.08));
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

  const insertedId = Number(batchRes[1]?.meta?.last_row_id ?? 0);
  let tgSent = 0;
  if (env.TG_BOT_TOKEN) tgSent = await broadcastChapterToTg(env, { id: insertedId, created_ts: nowSec, tick_from: tickFrom, tick_to: tickTo, mood, trigger_reason: trigger, neurons_est: neuronsEst, body: text }).catch(() => 0);
  if (env.REPORT_WEBHOOK) {
    await sendNotify({ REPORT_WEBHOOK: env.REPORT_WEBHOOK }, '📖 Летописец [' + mood + ' | ' + trigger + ' | pop ' + allNodes.length + ' | gen ' + stats.maxGen + ' | ~' + neuronsEst + 'n]' + String.fromCharCode(10, 10) + text);
  }
  return { ok: true, chapter_id: insertedId, mood, trigger, pop: allNodes.length, born: stats.born, culled: stats.culled, max_gen: stats.maxGen, model, neurons_est: neuronsEst, quota_used_today: quota.neurons_used + neuronsEst, quota_budget: budget, tg_sent: tgSent, text };
}
