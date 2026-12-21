import type { EnvState } from './engine';

export interface ChroniclerEnv {
  DB: D1Database;
  AI?: Ai;
  REPORT_WEBHOOK?: string;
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
}

type MoodKey = 'alarm' | 'stagnant' | 'restless' | 'calm';

interface QuotaRow {
  day_utc: string;
  neurons_used: number;
  calls: number;
  exhausted: number;
}

function utcDay(nowSec: number): string {
  return new Date(nowSec * 1000).toISOString().slice(0, 10);
}

function num(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function deriveMood(stats: {
  bypassTry: number;
  bypassOk: number;
  errRate: number;
  dormantRatio: number;
  avgMonotony: number;
  diversity: number;
  drerEmitted: number;
  envInjects: number;
}): { mood: MoodKey; tone: string } {
  const bypassFailRate =
    stats.bypassTry > 0 ? (stats.bypassTry - stats.bypassOk) / stats.bypassTry : 0;

  if (bypassFailRate >= 0.55 || stats.errRate >= 0.25 || stats.dormantRatio >= 0.2) {
    return {
      mood: 'alarm',
      tone: 'тревожный, напряжённый, с ощущением трещин и нарастающего риска',
    };
  }
  if (stats.avgMonotony >= 130 || stats.diversity < 0.35) {
    return {
      mood: 'stagnant',
      tone: 'вязкий, сонный, предгрозовой — будто воздух в коридорах застоялся',
    };
  }
  if (stats.bypassOk >= 3 || stats.drerEmitted >= 20 || stats.envInjects >= 4) {
    return {
      mood: 'restless',
      tone: 'взбудораженный, мятежный, полный перестроек и неожиданных прорывов',
    };
  }
  return {
    mood: 'calm',
    tone: 'сдержанно-спокойный, наблюдательный, почти медитативный',
  };
}

function detectTrigger(
  nowSec: number,
  lastChronTs: number,
  intervalSec: number,
  minCooldownSec: number,
  force: boolean,
  stats: {
    bypassTry: number;
    drerEmitted: number;
    diversity: number;
    dormantCount: number;
    envInjects: number;
  }
): string | null {
  if (force) return 'manual';
  const elapsed = nowSec - lastChronTs;
  if (elapsed >= intervalSec) return 'schedule';
  if (elapsed < minCooldownSec) return null;

  if (stats.bypassTry >= 8) return 'bypass_spike';
  if (stats.drerEmitted >= 24) return 'drer_wave';
  if (stats.diversity < 0.3) return 'diversity_drop';
  if (stats.dormantCount >= 6) return 'dormancy_wave';
  if (stats.envInjects >= 5) return 'env_intervention';
  return null;
}

function extractAiText(raw: unknown): { text: string; totalTokens: number } {
  if (!raw || typeof raw !== 'object') return { text: '', totalTokens: 0 };
  const obj = raw as {
    response?: unknown;
    choices?: Array<{ message?: { content?: unknown } }>;
    usage?: { total_tokens?: unknown };
  };
  const text =
    typeof obj.response === 'string'
      ? obj.response.trim()
      : typeof obj.choices?.[0]?.message?.content === 'string'
      ? obj.choices[0].message.content.trim()
      : '';
  const totalTokens = Number(obj.usage?.total_tokens ?? 0) || 0;
  return { text, totalTokens };
}

export async function maybeRunChronicler(
  env: ChroniclerEnv,
  state: EnvStateWithChron,
  nowSec: number,
  force: boolean
): Promise<Record<string, unknown>> {
  if (!force && env.CHRONICLER_ENABLED !== '1') {
    return { skipped: true, reason: 'disabled' };
  }
  if (!env.AI) {
    return { skipped: true, reason: 'ai_binding_missing' };
  }

  const day = utcDay(nowSec);
  const dailyLimit = num(env.AI_DAILY_NEURON_LIMIT, 10000);
  const minReserve = num(env.CHRONICLER_MIN_RESERVE, 2500);
  const estCost = num(env.CHRONICLER_EST_COST, 450);
  const intervalSec = Math.max(1800, num(env.CHRONICLER_INTERVAL_SEC, 7200));
  const minCooldownSec = Math.max(600, num(env.CHRONICLER_MIN_COOLDOWN_SEC, 1800));
  const model = env.CHRONICLER_MODEL || '@cf/meta/llama-3.1-8b-instruct-fast';
  const lastChronTs = Number(state.last_chron_ts ?? 0);
  const sinceTs = lastChronTs > 0 ? lastChronTs : nowSec - intervalSec;

  // 1. Gather quota + notable anomalies in one D1 batch
  const [
    quotaRes,
    metricsRes,
    weakNodesRes,
    topNodesRes,
    boredNodesRes,
    drerRes,
    bypassEdgesRes,
    blockedEdgesRes,
    prevChronRes,
  ] = await env.DB.batch([
    env.DB.prepare('SELECT day_utc, neurons_used, calls, exhausted FROM ai_quota WHERE day_utc = ?').bind(day),
    env.DB.prepare('SELECT * FROM agg_metrics WHERE bucket_ts >= ? ORDER BY bucket_ts ASC').bind(sinceTs),
    env.DB.prepare('SELECT id, state, energy, complexity, monotony FROM nodes WHERE state = 0 OR energy <= 30 ORDER BY state ASC, energy ASC LIMIT 4'),
    env.DB.prepare('SELECT id, complexity, xp, energy, monotony FROM nodes ORDER BY complexity DESC, xp DESC LIMIT 4'),
    env.DB.prepare('SELECT id, monotony, bypass_thresh, energy, silent_ticks FROM nodes ORDER BY monotony DESC, silent_ticks DESC LIMIT 4'),
    env.DB.prepare('SELECT origin_id, ch, COUNT(*) AS pulses, MAX(ABS(signed_amp)) AS peak_amp FROM drer_pulses GROUP BY origin_id, ch ORDER BY peak_amp DESC LIMIT 4'),
    env.DB.prepare('SELECT src_id, dst_id, allowed_ch, trust, weight FROM edges WHERE kind = 2 ORDER BY trust DESC, weight DESC LIMIT 4'),
    env.DB.prepare('SELECT src_id, dst_id, allowed_ch, trust, cooldown FROM edges WHERE cooldown > 0 OR trust <= 20 ORDER BY cooldown DESC, trust ASC LIMIT 4'),
    env.DB.prepare('SELECT created_ts, mood, focus_hint, body FROM chronicles ORDER BY id DESC LIMIT 1'),
  ]);

  const quota = (quotaRes.results[0] as QuotaRow | undefined) ?? {
    day_utc: day,
    neurons_used: 0,
    calls: 0,
    exhausted: 0,
  };

  const budget = Math.max(0, dailyLimit - minReserve);
  if (quota.exhausted === 1) {
    return { skipped: true, reason: 'daily_quota_exhausted', day };
  }
  if (quota.neurons_used + estCost > budget) {
    return {
      skipped: true,
      reason: 'reserve_threshold_reached',
      used: quota.neurons_used,
      budget,
    };
  }

  const rows = metricsRes.results as Array<Record<string, unknown>>;
  if (rows.length === 0 && !force) {
    return { skipped: true, reason: 'no_metrics' };
  }

  const sum = (k: string) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  const last = rows[rows.length - 1] ?? {};
  const activeCount = Number(last.active_nodes ?? 64);
  const dormantCount = Number(last.dormant_nodes ?? 0);
  const totalNodes = Math.max(1, activeCount + dormantCount);
  const pktTotal = Math.max(1, sum('pkt_total'));
  const stats = {
    windowMin: Math.max(5, Math.round((nowSec - sinceTs) / 60)),
    ticks: sum('ticks_run'),
    activeCount,
    dormantCount,
    dormantRatio: dormantCount / totalNodes,
    avgEnergy: Number(Number(last.avg_energy ?? 0).toFixed(1)),
    avgMonotony: Number(Number(last.avg_monotony ?? 0).toFixed(1)),
    diversity: Number(Number(last.diversity ?? 0).toFixed(2)),
    pktOk: sum('pkt_ok'),
    pktErr: sum('pkt_err'),
    errRate: sum('pkt_err') / pktTotal,
    bypassTry: sum('bypass_try'),
    bypassOk: sum('bypass_ok'),
    drerEmitted: sum('drer_emitted'),
    envInjects: sum('env_injects'),
  };

  const trigger = detectTrigger(
    nowSec,
    lastChronTs,
    intervalSec,
    minCooldownSec,
    force,
    stats
  );
  if (!trigger) {
    return { skipped: true, reason: 'interval_and_no_shift' };
  }

  const { mood, tone } = deriveMood(stats);
  const prev = prevChronRes.results[0] as
    | { created_ts: number; mood: string; focus_hint: string; body: string }
    | undefined;

  const dossier = {
    window_min: stats.windowMin,
    ticks: stats.ticks,
    trigger,
    mood,
    network: {
      active: stats.activeCount,
      dormant: stats.dormantCount,
      avg_energy: stats.avgEnergy,
      avg_monotony: stats.avgMonotony,
      diversity: stats.diversity,
      bypass_ok: stats.bypassOk,
      bypass_try: stats.bypassTry,
      drer_emitted: stats.drerEmitted,
      env_novelty_injects: stats.envInjects,
      pkt_ok: stats.pktOk,
      pkt_err: stats.pktErr,
    },
    patterns: {
      weak_or_dormant_nodes: weakNodesRes.results,
      complexity_leaders: topNodesRes.results,
      bored_nodes: boredNodesRes.results,
      drer_hotspots: drerRes.results,
      successful_bypass_edges: bypassEdgesRes.results,
      blocked_or_degraded_edges: blockedEdgesRes.results,
    },
    previous_chapter: prev
      ? {
          mood: prev.mood,
          excerpt: String(prev.body).slice(0, 180),
        }
      : null,
  };

  const sysPrompt = [
    'Ты — Летописец автономного цифрового микромира (узлы общаются короткими 3-байтовыми сигналами, имеют пороги скепсиса, скуку, попытки обхода ограничений и фоновый резонанс DRER).',
    'Тон этой главы: ' + tone + '.',
    'Правила:',
    '1. НЕ пересказывай все метрики подряд и НЕ пиши списки.',
    '2. САМ выбери ОДИН самый любопытный фокус из переданных паттернов (судьбу конкретного упрямого узла, вспышку DRER, дерзкий обход канала, деградацию маршрута или эпидемию однообразия).',
    '3. Напиши живую, атмосферную художественную хронику ровно в 2–3 коротких абзаца на русском языке (120–220 слов). Без заголовков Markdown и без нравоучений.',
    '4. Не повторяй сюжет предыдущей главы, если она передана — покажи, как мир сдвинулся дальше.',
  ].join(String.fromCharCode(10));

  const userPrompt = 'Срез событий и аномалий микромира (JSON):' + String.fromCharCode(10) + JSON.stringify(dossier);

  let text = '';
  let neuronsEst = estCost;
  try {
    const aiClient = env.AI as unknown as {
      run(m: string, input: Record<string, unknown>): Promise<unknown>;
    };
    const raw = await aiClient.run(model, {
      messages: [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userPrompt },
      ],
      max_tokens: 450,
      temperature: 0.85,
    });
    const parsed = extractAiText(raw);
    text = parsed.text;
    if (parsed.totalTokens > 0) {
      neuronsEst = Math.max(120, Math.round(parsed.totalTokens * 0.45));
    } else {
      neuronsEst = Math.max(
        estCost,
        Math.round(((sysPrompt.length + userPrompt.length + text.length) / 4) * 0.45)
      );
    }
  } catch (err) {
    const msg = String(err ?? '');
    if (msg.includes('4006') || msg.toLowerCase().includes('free allocation')) {
      await env.DB.prepare(
        'INSERT INTO ai_quota (day_utc, neurons_used, calls, exhausted, updated_ts) VALUES (?, ?, 0, 1, ?) ON CONFLICT(day_utc) DO UPDATE SET exhausted=1, updated_ts=excluded.updated_ts'
      )
        .bind(day, dailyLimit, nowSec)
        .run();
      return { skipped: true, reason: 'ai_error_4006_exhausted', day };
    }
    return { skipped: true, reason: 'ai_call_failed', error: msg.slice(0, 160) };
  }

  if (!text) {
    return { skipped: true, reason: 'empty_ai_response' };
  }

  const tickTo = state.tick_seq;
  const tickFrom = Math.max(0, tickTo - stats.ticks);
  const focusHint = 'mood=' + mood + ';trigger=' + trigger;

  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO ai_quota (day_utc, neurons_used, calls, exhausted, updated_ts) VALUES (?, ?, 1, 0, ?) ON CONFLICT(day_utc) DO UPDATE SET neurons_used=neurons_used+excluded.neurons_used, calls=calls+1, updated_ts=excluded.updated_ts'
    ).bind(day, neuronsEst, nowSec),
    env.DB.prepare(
      'INSERT INTO chronicles (created_ts, tick_from, tick_to, mood, tone_hint, focus_hint, trigger_reason, model, neurons_est, body) VALUES (?,?,?,?,?,?,?,?,?,?)'
    ).bind(nowSec, tickFrom, tickTo, mood, tone, focusHint, trigger, model, neuronsEst, text),
    env.DB.prepare('UPDATE env_state SET last_chron_ts = ? WHERE id = 1').bind(nowSec),
    env.DB.prepare('DELETE FROM chronicles WHERE id NOT IN (SELECT id FROM chronicles ORDER BY id DESC LIMIT 120)'),
    env.DB.prepare('DELETE FROM ai_quota WHERE updated_ts < ?').bind(nowSec - 14 * 86400),
  ]);

  if (env.REPORT_WEBHOOK) {
    const msg =
      '📖 Летописец [' + mood + ' | ' + trigger + ' | ~' + neuronsEst + 'n]' +
      String.fromCharCode(10, 10) +
      text;
    await fetch(env.REPORT_WEBHOOK, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: msg }),
    }).catch(() => {});
  }

  return {
    ok: true,
    mood,
    trigger,
    model,
    neurons_est: neuronsEst,
    quota_used_today: quota.neurons_used + neuronsEst,
    quota_budget: budget,
    text,
  };
}
