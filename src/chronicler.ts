import type { EnvState } from './engine';
import { sendNotify } from './notify';
import { broadcastChapterToTg } from './tg-bot';
import { describeGenome } from './genome';

export interface ChroniclerEnv {
  DB: D1Database;
  AI?: Ai;
  REPORT_WEBHOOK?: string;
  TG_BOT_TOKEN?: string;
  TG_CHAT_ID?: string;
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
  rebirths: number;
  speciations: number;
  probeErrors: number;
}): { mood: MoodKey; tone: string } {
  const bypassFailRate =
    stats.bypassTry > 0 ? (stats.bypassTry - stats.bypassOk) / stats.bypassTry : 0;

  if (stats.probeErrors >= 2 || bypassFailRate >= 0.55 || stats.errRate >= 0.25 || stats.dormantRatio >= 0.2) {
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
  if (stats.rebirths >= 4 || stats.speciations >= 1 || stats.bypassOk >= 3 || stats.drerEmitted >= 20 || stats.envInjects >= 4) {
    return {
      mood: 'restless',
      tone: 'взбудораженный, эволюционный, полный смены поколений и новых кланов',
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
    rebirths: number;
    speciations: number;
    probeErrors: number;
  }
): string | null {
  if (force) return 'manual';
  const elapsed = nowSec - lastChronTs;
  if (elapsed >= intervalSec) return 'schedule';
  if (elapsed < minCooldownSec) return null;

  if (stats.probeErrors >= 2) return 'external_outage';
  if (stats.speciations >= 1) return 'new_clan_born';
  if (stats.rebirths >= 6) return 'generation_shift';
  if (stats.bypassTry >= 18) return 'bypass_spike';
  if (stats.drerEmitted >= 32) return 'drer_wave';
  if (stats.diversity < 0.3) return 'diversity_drop';
  if (stats.dormantCount >= 10) return 'dormancy_wave';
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

  const [
    quotaRes,
    metricsRes,
    weakNodesRes,
    topNodesRes,
    boredNodesRes,
    drerRes,
    clansRes,
    probesRes,
    prevChronRes,
  ] = await env.DB.batch([
    env.DB.prepare('SELECT day_utc, neurons_used, calls, exhausted FROM ai_quota WHERE day_utc = ?').bind(day),
    env.DB.prepare('SELECT * FROM agg_metrics WHERE bucket_ts >= ? ORDER BY bucket_ts ASC').bind(sinceTs),
    env.DB.prepare('SELECT id, gen, lineage_id, state, energy, monotony, fitness FROM nodes WHERE state = 0 OR energy <= 30 ORDER BY state ASC, energy ASC LIMIT 4'),
    env.DB.prepare('SELECT id, gen, lineage_id, complexity, fitness, genome FROM nodes ORDER BY fitness DESC, complexity DESC LIMIT 4'),
    env.DB.prepare('SELECT id, gen, lineage_id, monotony, energy FROM nodes ORDER BY monotony DESC LIMIT 3'),
    env.DB.prepare('SELECT origin_id, ch, COUNT(*) AS pulses, MAX(ABS(signed_amp)) AS peak_amp FROM drer_pulses GROUP BY origin_id, ch ORDER BY peak_amp DESC LIMIT 3'),
    env.DB.prepare('SELECT lineage_id, COUNT(*) AS members, MAX(gen) AS max_gen, ROUND(AVG(fitness),1) AS avg_fit, MIN(genome) AS sample_genome FROM nodes GROUP BY lineage_id ORDER BY members DESC, avg_fit DESC LIMIT 5'),
    env.DB.prepare('SELECT ch, scout_node, url, last_status, last_ms FROM probe_targets WHERE checked_ts > 0 ORDER BY last_status DESC, last_ms DESC LIMIT 6'),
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
  let rebirths = 0;
  let speciations = 0;
  let maxGen = 1;
  for (const r of rows) {
    try {
      const parsed = JSON.parse(String(r.ch_hist_json ?? '{}')) as { evo?: { rebirths?: number; speciations?: number; max_gen?: number } };
      rebirths += Number(parsed.evo?.rebirths ?? 0);
      speciations += Number(parsed.evo?.speciations ?? 0);
      maxGen = Math.max(maxGen, Number(parsed.evo?.max_gen ?? 1));
    } catch {
      // ignore
    }
  }

  const probeRows = (probesRes.results ?? []) as Array<{ ch: number; scout_node: number; url: string; last_status: number; last_ms: number }>;
  const probeErrors = probeRows.filter((p) => p.last_status === 0 || p.last_status >= 400).length;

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
    rebirths,
    speciations,
    maxGen,
    probeErrors,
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

  const dominantClans = (clansRes.results as Array<Record<string, unknown>>).map((c) => ({
    clan: c.lineage_id,
    members: c.members,
    max_gen: c.max_gen,
    avg_fit: c.avg_fit,
    traits: describeGenome(String(c.sample_genome ?? '')),
  }));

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
      rebirths: stats.rebirths,
      new_clans_speciated: stats.speciations,
      max_generation: stats.maxGen,
      external_probe_errors: stats.probeErrors,
    },
    evolution: {
      dominant_clans: dominantClans,
      fitness_leaders: (topNodesRes.results as Array<Record<string, unknown>>).map((n) => ({
        id: n.id,
        gen: n.gen,
        clan: n.lineage_id,
        complexity: n.complexity,
        fit: Number(n.fitness ?? 0).toFixed(1),
        traits: describeGenome(String(n.genome ?? '')),
      })),
      fading_nodes: weakNodesRes.results,
      bored_nodes: boredNodesRes.results,
      drer_hotspots: drerRes.results,
      external_probes: probeRows,
    },
    previous_chapter: prev
      ? {
          mood: prev.mood,
          excerpt: String(prev.body).slice(0, 180),
        }
      : null,
  };

  const sysPrompt = [
    'Ты — Летописец эволюционирующего цифрового микромира: узлы имеют 16-символьный геном (грамматику реакций, кооперацию, риск, чувствительность к DRER и метку рода hue), сменяют поколения, скрещиваются, образуют кланы и слушают сигналы внешнего мира (external_probes).',
    'Тон этой главы: ' + tone + '.',
    'Правила:',
    '1. НЕ пересказывай все цифры подряд и НЕ пиши списки.',
    '2. САМ выбери ОДИН самый яркий фокус: возвышение или вымирание клана, рождение нового вида, реакцию разведчиков на сбой/задержку внешнего канала, судьбу лидера по fitness или вспышку DRER.',
    '3. Напиши живую, атмосферную хронику ровно в 2–3 коротких абзаца на русском языке (120–220 слов). Без Markdown-заголовков.',
    '4. Не повторяй сюжет прошлой главы — покажи эволюционный сдвиг.',
  ].join(String.fromCharCode(10));

  const userPrompt = 'Срез событий и кланов (JSON):' + String.fromCharCode(10) + JSON.stringify(dossier);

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
  const focusHint = 'mood=' + mood + ';trigger=' + trigger + ';gen=' + stats.maxGen;

  const batchRes = await env.DB.batch([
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

  const insertedId = Number(batchRes[1]?.meta?.last_row_id ?? 0);
  let tgSent = 0;
  if (env.TG_BOT_TOKEN) {
    tgSent = await broadcastChapterToTg(env, {
      id: insertedId,
      created_ts: nowSec,
      tick_from: tickFrom,
      tick_to: tickTo,
      mood,
      trigger_reason: trigger,
      neurons_est: neuronsEst,
      body: text,
    }).catch(() => 0);
  }

  if (env.REPORT_WEBHOOK) {
    const msg =
      '📖 Летописец [' + mood + ' | ' + trigger + ' | gen ' + stats.maxGen + ' | ~' + neuronsEst + 'n]' +
      String.fromCharCode(10, 10) +
      text;
    await sendNotify({ REPORT_WEBHOOK: env.REPORT_WEBHOOK }, msg);
  }

  return {
    ok: true,
    chapter_id: insertedId,
    mood,
    trigger,
    max_gen: stats.maxGen,
    rebirths: stats.rebirths,
    speciations: stats.speciations,
    model,
    neurons_est: neuronsEst,
    quota_used_today: quota.neurons_used + neuronsEst,
    quota_budget: budget,
    tg_sent: tgSent,
    text,
  };
}
