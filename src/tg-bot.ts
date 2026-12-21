export interface TgEnv {
  DB: D1Database;
  TG_BOT_TOKEN?: string;
  TG_CHAT_ID?: string;
  AI_DAILY_NEURON_LIMIT?: string;
}

export interface ChronicleItem {
  id: number;
  created_ts: number;
  tick_from: number;
  tick_to: number;
  mood: string;
  trigger_reason: string;
  neurons_est: number;
  body: string;
}

interface TgBtn {
  text: string;
  callback_data: string;
}

interface TgUpdate {
  message?: {
    text?: string;
    chat: { id: number; first_name?: string };
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: { message_id: number; chat: { id: number } };
  };
}

const NL = String.fromCharCode(10);

function fmtDate(sec: number): string {
  if (!sec) return '—';
  return new Date(sec * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

export async function computeTgSecret(token: string): Promise<string> {
  const data = new TextEncoder().encode('cf-microworld-tg:' + token);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 16; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function ensureSubscribersTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS tg_subscribers (chat_id TEXT PRIMARY KEY, first_name TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, joined_ts INTEGER NOT NULL DEFAULT 0)"
    )
    .run();
}

async function tgCall(
  token: string,
  method: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; error_code?: number; description?: string; result?: unknown }> {
  const resp = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await resp.json().catch(() => ({ ok: false }))) as {
    ok?: boolean;
    error_code?: number;
    description?: string;
    result?: unknown;
  };
  return {
    ok: Boolean(data.ok),
    error_code: data.error_code,
    description: data.description,
    result: data.result,
  };
}

function formatChapter(c: ChronicleItem, prefix = ''): string {
  const header =
    prefix +
    '📖 Глава #' + c.id + ' · ' + c.mood + ' · ~' + c.neurons_est + 'n' + NL +
    fmtDate(c.created_ts) + ' | ' + c.trigger_reason + ' | ticks ' + c.tick_from + '..' + c.tick_to + NL + NL;
  return (header + c.body).slice(0, 3950);
}

function chapterKeyboard(id: number): { inline_keyboard: TgBtn[][] } {
  return {
    inline_keyboard: [
      [
        { text: '◀️ Старее', callback_data: 'prev:' + id },
        { text: 'Новее ▶️', callback_data: 'next:' + id },
      ],
      [
        { text: '🆕 Свежая', callback_data: 'latest' },
        { text: '📚 Список', callback_data: 'history' },
        { text: '📊 Статус', callback_data: 'status' },
      ],
    ],
  };
}

function homeKeyboard(): { inline_keyboard: TgBtn[][] } {
  return {
    inline_keyboard: [
      [
        { text: '🆕 Свежая', callback_data: 'latest' },
        { text: '📚 Список', callback_data: 'history' },
        { text: '📊 Статус', callback_data: 'status' },
      ],
    ],
  };
}

async function buildStatusText(env: TgEnv): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const day = new Date(nowSec * 1000).toISOString().slice(0, 10);
  const [stRes, mRes, qRes, cRes] = await env.DB.batch([
    env.DB.prepare('SELECT tick_seq, diversity_ema FROM env_state WHERE id = 1'),
    env.DB.prepare('SELECT active_nodes, dormant_nodes, avg_energy, avg_monotony, bypass_ok, bypass_try, drer_emitted, ch_hist_json FROM agg_metrics ORDER BY bucket_ts DESC LIMIT 1'),
    env.DB.prepare('SELECT neurons_used, exhausted FROM ai_quota WHERE day_utc = ?').bind(day),
    env.DB.prepare('SELECT COUNT(*) AS total FROM chronicles'),
  ]);
  const st = (stRes.results[0] as Record<string, unknown> | undefined) ?? {};
  const m = (mRes.results[0] as Record<string, unknown> | undefined) ?? {};
  const q = (qRes.results[0] as Record<string, unknown> | undefined) ?? {};
  const c = (cRes.results[0] as Record<string, unknown> | undefined) ?? {};
  const limit = Number(env.AI_DAILY_NEURON_LIMIT ?? 10000) || 10000;
  const used = Number(q.neurons_used ?? 0);
  let evoLine = '';
  try {
    const parsed = JSON.parse(String(m.ch_hist_json ?? '{}')) as { evo?: { max_gen?: number; unique_lineages?: number; top_lineage_id?: number; top_lineage_cnt?: number; rebirths?: number } };
    if (parsed.evo) {
      evoLine = 'Эволюция: gen ' + Number(parsed.evo.max_gen ?? 1) + ' | кланов: ' + Number(parsed.evo.unique_lineages ?? 0) + ' | топ #' + Number(parsed.evo.top_lineage_id ?? 0) + ' (' + Number(parsed.evo.top_lineage_cnt ?? 0) + ') | рожд.: ' + Number(parsed.evo.rebirths ?? 0);
    }
  } catch {
    // ignore
  }
  const lines = [
    '📊 Состояние микромира',
    'Такты: ' + Number(st.tick_seq ?? 0) + ' | Глав в архиве: ' + Number(c.total ?? 0),
    'Узлы: ' + Number(m.active_nodes ?? '—') + ' активных / ' + Number(m.dormant_nodes ?? 0) + ' спят',
    'Энергия: ' + (m.avg_energy != null ? Number(m.avg_energy).toFixed(1) : '—') + ' | Скука: ' + (m.avg_monotony != null ? Number(m.avg_monotony).toFixed(0) : '—'),
    'Разнообразие: ' + (st.diversity_ema != null ? Number(st.diversity_ema).toFixed(2) : '—'),
    'Последний бакет: bypass ' + Number(m.bypass_ok ?? 0) + '/' + Number(m.bypass_try ?? 0) + ' | DRER ' + Number(m.drer_emitted ?? 0),
  ];
  if (evoLine) lines.push(evoLine);
  lines.push('Нейроны AI сегодня: ' + used + ' / ' + limit + (Number(q.exhausted ?? 0) === 1 ? ' (исчерпан)' : ''));
  return lines.join(NL);
}

async function buildHistoryView(db: D1Database): Promise<{ text: string; reply_markup: { inline_keyboard: TgBtn[][] } }> {
  const { results } = await db
    .prepare('SELECT id, created_ts, mood, trigger_reason FROM chronicles ORDER BY id DESC LIMIT 8')
    .all<{ id: number; created_ts: number; mood: string; trigger_reason: string }>();
  if (results.length === 0) {
    return {
      text: '📚 Архив пока пуст — первая глава появится после ближайшего срабатывания Летописца.',
      reply_markup: homeKeyboard(),
    };
  }
  const lines = ['📚 Последние главы летописи (нажми кнопку):'];
  const rows: TgBtn[][] = [];
  let buf: TgBtn[] = [];
  for (const r of results) {
    lines.push('#' + r.id + ' · ' + r.mood + ' · ' + fmtDate(r.created_ts).slice(5, 16));
    buf.push({ text: '#' + r.id + ' ' + r.mood, callback_data: 'ch:' + r.id });
    if (buf.length === 2) {
      rows.push(buf);
      buf = [];
    }
  }
  if (buf.length > 0) rows.push(buf);
  rows.push([
    { text: '🆕 Свежая', callback_data: 'latest' },
    { text: '📊 Статус', callback_data: 'status' },
  ]);
  return { text: lines.join(NL), reply_markup: { inline_keyboard: rows } };
}

async function getChapter(db: D1Database, query: string, bind?: number): Promise<ChronicleItem | null> {
  const stmt = bind !== undefined ? db.prepare(query).bind(bind) : db.prepare(query);
  return (await stmt.first()) as ChronicleItem | null;
}

export async function setupTelegramBot(env: TgEnv, origin: string): Promise<Record<string, unknown>> {
  if (!env.TG_BOT_TOKEN) {
    return { ok: false, error: 'TG_BOT_TOKEN is not set in Worker secrets' };
  }
  await ensureSubscribersTable(env.DB);
  const secret = await computeTgSecret(env.TG_BOT_TOKEN);
  const webhookUrl = origin + '/tg/webhook';

  const me = await tgCall(env.TG_BOT_TOKEN, 'getMe', {});
  const wh = await tgCall(env.TG_BOT_TOKEN, 'setWebhook', {
    url: webhookUrl,
    secret_token: secret,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: false,
  });
  const cmds = await tgCall(env.TG_BOT_TOKEN, 'setMyCommands', {
    commands: [
      { command: 'start', description: 'Подписаться и открыть последнюю главу' },
      { command: 'latest', description: 'Последняя глава летописи' },
      { command: 'history', description: 'Список последних глав' },
      { command: 'status', description: 'Краткое состояние микромира' },
      { command: 'stop', description: 'Отключить автодоставку глав' },
    ],
  });
  const botUser = (me.result as { username?: string } | undefined)?.username ?? null;
  return {
    ok: wh.ok,
    bot_username: botUser ? '@' + botUser : null,
    webhook_url: webhookUrl,
    webhook_ok: wh.ok,
    webhook_error: wh.ok ? null : wh.description ?? null,
    commands_ok: cmds.ok,
  };
}

export async function handleTgWebhook(req: Request, env: TgEnv): Promise<Response> {
  if (!env.TG_BOT_TOKEN) {
    return new Response('bot disabled', { status: 200 });
  }
  const expected = await computeTgSecret(env.TG_BOT_TOKEN);
  const got = req.headers.get('x-telegram-bot-api-secret-token') ?? '';
  if (got !== expected) {
    return new Response('forbidden', { status: 403 });
  }

  const update = (await req.json().catch(() => ({}))) as TgUpdate;
  const token = env.TG_BOT_TOKEN;
  const nowSec = Math.floor(Date.now() / 1000);
  await ensureSubscribersTable(env.DB);

  if (update.message) {
    const chatId = String(update.message.chat.id);
    const firstName = String(update.message.chat.first_name ?? '').slice(0, 64);
    const rawText = String(update.message.text ?? '').trim();
    const cmd = rawText.split(' ')[0].split('@')[0].toLowerCase();

    if (cmd === '/stop') {
      await env.DB.prepare('UPDATE tg_subscribers SET active = 0 WHERE chat_id = ?').bind(chatId).run();
      await tgCall(token, 'sendMessage', {
        chat_id: chatId,
        text: 'Автодоставка новых глав поставлена на паузу. Вернуться можно командой /start.',
      });
      return new Response('ok');
    }

    if (cmd === '/history') {
      const view = await buildHistoryView(env.DB);
      await tgCall(token, 'sendMessage', { chat_id: chatId, text: view.text, reply_markup: view.reply_markup });
      return new Response('ok');
    }

    if (cmd === '/status') {
      const text = await buildStatusText(env);
      await tgCall(token, 'sendMessage', { chat_id: chatId, text, reply_markup: homeKeyboard() });
      return new Response('ok');
    }

    if (cmd === '/ch') {
      const id = Number(rawText.split(' ')[1]);
      const chap = Number.isInteger(id) && id > 0
        ? await getChapter(env.DB, 'SELECT id, created_ts, tick_from, tick_to, mood, trigger_reason, neurons_est, body FROM chronicles WHERE id = ?', id)
        : null;
      if (chap) {
        await tgCall(token, 'sendMessage', { chat_id: chatId, text: formatChapter(chap), reply_markup: chapterKeyboard(chap.id) });
      } else {
        await tgCall(token, 'sendMessage', { chat_id: chatId, text: 'Глава не найдена. Попробуй /history.', reply_markup: homeKeyboard() });
      }
      return new Response('ok');
    }

    await env.DB.prepare(
      'INSERT INTO tg_subscribers (chat_id, first_name, active, joined_ts) VALUES (?, ?, 1, ?) ON CONFLICT(chat_id) DO UPDATE SET active=1, first_name=excluded.first_name'
    ).bind(chatId, firstName, nowSec).run();

    const latest = await getChapter(
      env.DB,
      'SELECT id, created_ts, tick_from, tick_to, mood, trigger_reason, neurons_est, body FROM chronicles ORDER BY id DESC LIMIT 1'
    );
    const welcome = cmd === '/start'
      ? 'Ты подписан на летопись cf-microworld. Новые главы будут приходить сами.' + NL + NL
      : '';
    if (latest) {
      await tgCall(token, 'sendMessage', {
        chat_id: chatId,
        text: formatChapter(latest, welcome),
        reply_markup: chapterKeyboard(latest.id),
      });
    } else {
      await tgCall(token, 'sendMessage', {
        chat_id: chatId,
        text: welcome + 'Летопись пока пуста — как только появится первая глава, я сразу её пришлю.',
        reply_markup: homeKeyboard(),
      });
    }
    return new Response('ok');
  }

  if (update.callback_query && update.callback_query.message) {
    const cq = update.callback_query;
    const chatId = String(cq.message!.chat.id);
    const msgId = cq.message!.message_id;
    const data = String(cq.data ?? '');

    let chap: ChronicleItem | null = null;
    if (data === 'latest') {
      chap = await getChapter(
        env.DB,
        'SELECT id, created_ts, tick_from, tick_to, mood, trigger_reason, neurons_est, body FROM chronicles ORDER BY id DESC LIMIT 1'
      );
    } else if (data.startsWith('prev:')) {
      const id = Number(data.slice(5));
      chap = await getChapter(
        env.DB,
        'SELECT id, created_ts, tick_from, tick_to, mood, trigger_reason, neurons_est, body FROM chronicles WHERE id < ? ORDER BY id DESC LIMIT 1',
        id
      );
      if (!chap) {
        await tgCall(token, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Это самая ранняя глава.' });
        return new Response('ok');
      }
    } else if (data.startsWith('next:')) {
      const id = Number(data.slice(5));
      chap = await getChapter(
        env.DB,
        'SELECT id, created_ts, tick_from, tick_to, mood, trigger_reason, neurons_est, body FROM chronicles WHERE id > ? ORDER BY id ASC LIMIT 1',
        id
      );
      if (!chap) {
        await tgCall(token, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Это самая свежая глава.' });
        return new Response('ok');
      }
    } else if (data.startsWith('ch:')) {
      const id = Number(data.slice(3));
      chap = await getChapter(
        env.DB,
        'SELECT id, created_ts, tick_from, tick_to, mood, trigger_reason, neurons_est, body FROM chronicles WHERE id = ?',
        id
      );
    } else if (data === 'history') {
      const view = await buildHistoryView(env.DB);
      await tgCall(token, 'editMessageText', { chat_id: chatId, message_id: msgId, text: view.text, reply_markup: view.reply_markup });
      await tgCall(token, 'answerCallbackQuery', { callback_query_id: cq.id });
      return new Response('ok');
    } else if (data === 'status') {
      const text = await buildStatusText(env);
      await tgCall(token, 'editMessageText', { chat_id: chatId, message_id: msgId, text, reply_markup: homeKeyboard() });
      await tgCall(token, 'answerCallbackQuery', { callback_query_id: cq.id });
      return new Response('ok');
    }

    if (chap) {
      await tgCall(token, 'editMessageText', {
        chat_id: chatId,
        message_id: msgId,
        text: formatChapter(chap),
        reply_markup: chapterKeyboard(chap.id),
      });
      await tgCall(token, 'answerCallbackQuery', { callback_query_id: cq.id });
    } else {
      await tgCall(token, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Глава не найдена.' });
    }
  }

  return new Response('ok');
}

export async function broadcastChapterToTg(env: TgEnv, chap: ChronicleItem): Promise<number> {
  if (!env.TG_BOT_TOKEN) return 0;
  await ensureSubscribersTable(env.DB);
  const targets = new Set<string>();
  if (env.TG_CHAT_ID) targets.add(env.TG_CHAT_ID);

  const { results } = await env.DB.prepare(
    'SELECT chat_id FROM tg_subscribers WHERE active = 1 LIMIT 25'
  ).all<{ chat_id: string }>();
  for (const r of results) targets.add(String(r.chat_id));

  if (targets.size === 0) return 0;
  const text = formatChapter(chap);
  const replyMarkup = chapterKeyboard(chap.id);
  let sent = 0;

  for (const chatId of targets) {
    const res = await tgCall(env.TG_BOT_TOKEN, 'sendMessage', {
      chat_id: chatId,
      text,
      reply_markup: replyMarkup,
      disable_web_page_preview: true,
    });
    if (res.ok) {
      sent += 1;
    } else if (res.error_code === 403 || res.error_code === 400) {
      await env.DB.prepare('UPDATE tg_subscribers SET active = 0 WHERE chat_id = ?').bind(chatId).run();
    }
  }
  return sent;
}
