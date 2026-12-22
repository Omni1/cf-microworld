export function renderDashboard(): string {
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>cf-microworld v3</title>
  <style>
    :root{color-scheme:dark;--bg:#0f1115;--card:#171a21;--line:#262b36;--txt:#e6e9ef;--mut:#8b95a7;--acc:#5b9dff;--ok:#3ecf8e;--warn:#f5a524;--err:#f26d6d}
    *{box-sizing:border-box}
    body{margin:0;padding:20px;font:14px/1.5 system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--txt)}
    .wrap{max-width:980px;margin:0 auto}
    h1{margin:0 0 4px;font-size:20px}
    .sub{color:var(--mut);font-size:13px;margin-bottom:16px}
    .card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;margin-bottom:14px}
    .row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
    input{flex:1;min-width:160px;background:#0c0e12;color:var(--txt);border:1px solid var(--line);border-radius:8px;padding:9px 12px;font:inherit}
    input.sm{flex:0 0 82px;min-width:72px}
    button{background:#222836;color:var(--txt);border:1px solid var(--line);border-radius:8px;padding:9px 13px;font:inherit;cursor:pointer}
    button:hover{border-color:var(--acc)}
    button.pri{background:var(--acc);color:#06101f;border-color:var(--acc);font-weight:600}
    button.sm{padding:4px 9px;font-size:12px}
    button:disabled{opacity:.5;cursor:wait}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px;margin-bottom:14px}
    .stat{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px}
    .stat .k{color:var(--mut);font-size:12px}
    .stat .v{font-size:20px;font-weight:700;margin-top:4px}
    .stat .s{color:var(--mut);font-size:11px;margin-top:2px}
    .bar{height:8px;background:#0c0e12;border-radius:99px;overflow:hidden;margin-top:8px}
    .bar>div{height:100%;background:var(--ok);width:0%}
    pre{margin:0;white-space:pre-wrap;word-break:break-word;background:#0c0e12;border:1px solid var(--line);border-radius:8px;padding:10px;font:12px/1.45 ui-monospace,monospace;color:#cdd6f4;max-height:220px;overflow:auto}
    table{width:100%;border-collapse:collapse;font-size:12px}
    th,td{padding:6px 8px;border-bottom:1px solid var(--line);text-align:right}
    th:first-child,td:first-child{text-align:left}
    th{color:var(--mut);font-weight:600}
    code{font:11px ui-monospace,monospace;color:#93c5fd}
    .chron{border-top:1px solid var(--line);padding-top:12px;margin-top:12px}
    .chron:first-child{border-top:0;padding-top:0;margin-top:0}
    .meta{display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;color:var(--mut);margin-bottom:6px}
    .badge{padding:2px 8px;border-radius:99px;background:#232a3a;color:var(--txt);font-weight:600}
    .body{white-space:pre-wrap;line-height:1.6}
    .ok{color:var(--ok)}.err{color:var(--err)}.warn{color:var(--warn)}
    .hide{display:none}
    h2{margin:0 0 10px;font-size:15px}
  </style>
</head>
<body>
<div class="wrap">
  <h1>cf-microworld v3</h1>
  <div class="sub">4 биома · компромиссы цены признаков · Statuspage пробы · Летописец без штампов</div>

  <div class="card">
    <div class="row">
      <input id="tok" type="password" placeholder="Вставь ADMIN_TOKEN">
      <button class="pri" id="btnLogin">Подключить</button>
      <button id="btnClear" class="hide">Сбросить токен</button>
    </div>
    <div id="msg" class="sub" style="margin:8px 0 0">Токен хранится только локально в этом браузере.</div>
  </div>

  <div id="panel" class="hide">
    <div class="card row">
      <button id="btnRefresh">Обновить</button>
      <button class="pri" id="btnTick">Запустить такт</button>
      <button id="btnChron">Написать главу</button>
      <button id="btnReport">Собрать отчёт</button>
      <button id="btnTg">Подключить TG-бота</button>
    </div>

    <div class="grid">
      <div class="stat"><div class="k">Всего тактов</div><div class="v" id="sTick">—</div></div>
      <div class="stat"><div class="k">Узлы (акт / спят)</div><div class="v" id="sNodes">—</div></div>
      <div class="stat"><div class="k">Поколение / Кланы</div><div class="v" id="sGen">—</div></div>
      <div class="stat"><div class="k">Энергия / Скука</div><div class="v" id="sEn">—</div></div>
      <div class="stat"><div class="k">Разнообразие</div><div class="v" id="sDiv">—</div></div>
      <div class="stat"><div class="k">Нейроны AI сегодня</div><div class="v" id="sAi">—</div><div class="bar"><div id="aiBar"></div></div></div>
    </div>

    <div class="card">
      <h2>Биомы (Оазис · Фронтир · Архив · Шторм)</h2>
      <div class="grid" id="biomesGrid" style="margin-bottom:0"></div>
    </div>

    <div class="card">
      <h2>Топ-династии (кланы и геном)</h2>
      <div style="overflow:auto">
        <table>
          <thead><tr><th>Клан</th><th>Узлов</th><th>Max Gen</th><th>Avg Fit</th><th>Геном</th><th>Черты</th></tr></thead>
          <tbody id="clansTbl"></tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <h2>Внешние пробы (Сборщик полезностей)</h2>
      <div class="row" style="margin-bottom:10px">
        <input id="pCh" class="sm" type="number" min="0" max="15" placeholder="ch 0..15">
        <input id="pScout" class="sm" type="number" min="0" max="63" placeholder="узел">
        <input id="pUrl" type="url" placeholder="https://status.epicgames.com/api/v2/summary.json">
        <button id="btnProbeAdd">Сохранить</button>
        <button id="btnProbeSeed">Демо-цели</button>
      </div>
      <div style="overflow:auto">
        <table>
          <thead><tr><th>ch</th><th>URL</th><th>Узел</th><th>Статус</th><th>мс</th><th>Проверка</th><th></th></tr></thead>
          <tbody id="probesTbl"></tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <h2>Ответ последнего действия</h2>
      <pre id="out">Нажми любую кнопку выше.</pre>
    </div>

    <div class="card">
      <h2>Последние бакеты метрик (5 мин)</h2>
      <div style="overflow:auto">
        <table>
          <thead><tr><th>Время</th><th>Акт/Спят</th><th>Энерг.</th><th>Скука</th><th>Див.</th><th>Bypass</th><th>DRER</th><th>Рожд./Ген</th></tr></thead>
          <tbody id="tbl"></tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <h2>Архив Летописца</h2>
      <div id="chrons" class="sub" style="margin:0">Глав пока нет.</div>
    </div>
  </div>
</div>

<script>
  const $ = (id) => document.getElementById(id);
  const KEY = 'mw_admin_token';
  let token = localStorage.getItem(KEY) || '';

  function setMsg(text, cls) {
    const el = $('msg');
    el.textContent = text;
    el.className = 'sub ' + (cls || '');
  }

  function fmtTime(sec) {
    if (!sec) return '—';
    return new Date(sec * 1000).toLocaleString('ru-RU', { hour12: false });
  }

  async function api(path, method, body) {
    const headers = { Authorization: 'Bearer ' + token };
    const opts = { method: method || 'GET', headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const r = await fetch(path, opts);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + (data.error || 'ошибка'));
    return data;
  }

  function setBusy(flag) {
    ['btnRefresh', 'btnTick', 'btnChron', 'btnReport', 'btnTg', 'btnProbeAdd', 'btnProbeSeed'].forEach((id) => {
      $(id).disabled = flag;
    });
  }

  function renderBiomes(list) {
    const g = $('biomesGrid');
    g.textContent = '';
    (list || []).forEach((b) => {
      const box = document.createElement('div');
      box.className = 'stat';
      box.style.background = '#101319';
      const k = document.createElement('div'); k.className = 'k'; k.textContent = b.label;
      const v = document.createElement('div'); v.className = 'v'; v.textContent = b.active + '/' + b.total;
      const s = document.createElement('div'); s.className = 's'; s.textContent = 'E=' + b.avg_energy + ' · скука=' + b.avg_mono;
      box.appendChild(k); box.appendChild(v); box.appendChild(s);
      g.appendChild(box);
    });
  }

  function renderProbes(list) {
    const pt = $('probesTbl');
    pt.textContent = '';
    if (!list.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.textContent = 'Цели не заданы — нажми «Демо-цели» или добавь свой URL.';
      td.style.color = '#8b95a7';
      tr.appendChild(td);
      pt.appendChild(tr);
      return;
    }
    list.forEach((p) => {
      const tr = document.createElement('tr');
      const cCh = document.createElement('td'); cCh.textContent = String(p.ch); tr.appendChild(cCh);
      const cUrl = document.createElement('td'); cUrl.textContent = p.url; cUrl.style.textAlign = 'left'; tr.appendChild(cUrl);
      const cSc = document.createElement('td'); cSc.textContent = '#' + p.scout_node; tr.appendChild(cSc);
      const cSt = document.createElement('td');
      cSt.textContent = p.checked_ts ? String(p.last_status || 'ERR') : '—';
      if (p.checked_ts) cSt.className = p.last_status >= 200 && p.last_status < 300 ? 'ok' : p.last_status === 429 ? 'warn' : 'err';
      tr.appendChild(cSt);
      const cMs = document.createElement('td'); cMs.textContent = p.checked_ts ? String(p.last_ms) : '—'; tr.appendChild(cMs);
      const cTm = document.createElement('td'); cTm.textContent = fmtTime(p.checked_ts); tr.appendChild(cTm);
      const cDel = document.createElement('td');
      const btn = document.createElement('button');
      btn.textContent = '×';
      btn.className = 'sm';
      btn.onclick = () => runAction('Удаление ch=' + p.ch, '/probes?ch=' + p.ch, 'DELETE');
      cDel.appendChild(btn);
      tr.appendChild(cDel);
      pt.appendChild(tr);
    });
  }

  function renderStatus(d) {
    const st = d.state || {};
    const nd = d.nodes || {};
    const clans = d.clans || [];
    const m = (d.recent_metrics || [])[0] || {};
    const q = d.ai_quota_today || { neurons_used: 0, exhausted: 0 };
    $('sTick').textContent = st.tick_seq ?? 0;
    $('sNodes').textContent = (m.active_nodes ?? '—') + ' / ' + (m.dormant_nodes ?? '—');
    $('sGen').textContent = 'g' + (nd.max_gen ?? 1) + ' / ' + clans.length + '+';
    $('sEn').textContent = (m.avg_energy != null ? Number(m.avg_energy).toFixed(1) : '—') + ' / ' + (m.avg_monotony != null ? Number(m.avg_monotony).toFixed(0) : '—');
    $('sDiv').textContent = st.diversity_ema != null ? Number(st.diversity_ema).toFixed(2) : '—';
    const used = Number(q.neurons_used || 0);
    $('sAi').textContent = used + ' / 10000' + (q.exhausted ? ' (стоп)' : '');
    $('aiBar').style.width = Math.min(100, (used / 10000) * 100) + '%';

    renderBiomes(d.biomes || []);

    const ct = $('clansTbl');
    ct.textContent = '';
    clans.forEach((c) => {
      const tr = document.createElement('tr');
      const tdId = document.createElement('td'); tdId.textContent = '#' + c.lineage_id; tr.appendChild(tdId);
      const tdM = document.createElement('td'); tdM.textContent = String(c.members); tr.appendChild(tdM);
      const tdG = document.createElement('td'); tdG.textContent = 'g' + c.max_gen; tr.appendChild(tdG);
      const tdF = document.createElement('td'); tdF.textContent = String(c.avg_fit ?? 0); tr.appendChild(tdF);
      const tdGn = document.createElement('td'); const code = document.createElement('code'); code.textContent = c.genome || '—'; tdGn.appendChild(code); tr.appendChild(tdGn);
      const tdTr = document.createElement('td'); tdTr.textContent = c.traits || '—'; tdTr.style.textAlign = 'left'; tr.appendChild(tdTr);
      ct.appendChild(tr);
    });

    renderProbes(d.probes || []);

    const tbody = $('tbl');
    tbody.textContent = '';
    (d.recent_metrics || []).forEach((r) => {
      let evo = {};
      try { evo = (JSON.parse(r.ch_hist_json || '{}') || {}).evo || {}; } catch {}
      const tr = document.createElement('tr');
      const cells = [
        fmtTime(r.bucket_ts),
        r.active_nodes + '/' + r.dormant_nodes,
        Number(r.avg_energy).toFixed(1),
        Number(r.avg_monotony).toFixed(0),
        Number(r.diversity).toFixed(2),
        r.bypass_ok + '/' + r.bypass_try,
        String(r.drer_emitted),
        (evo.rebirths ?? 0) + '/g' + (evo.max_gen ?? 1)
      ];
      cells.forEach((txt) => {
        const td = document.createElement('td');
        td.textContent = txt;
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
  }

  function renderChronicles(d) {
    const box = $('chrons');
    const list = d.chronicles || [];
    box.textContent = '';
    if (!list.length) {
      box.textContent = 'Глав пока нет. Нажми «Написать главу».';
      return;
    }
    list.forEach((c) => {
      const wrap = document.createElement('div');
      wrap.className = 'chron';
      const meta = document.createElement('div');
      meta.className = 'meta';
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = c.mood;
      meta.appendChild(b);
      const info = document.createElement('span');
      info.textContent = '#' + c.id + ' | ' + fmtTime(c.created_ts) + ' | ' + c.trigger_reason + ' | ~' + c.neurons_est + 'n | ticks ' + c.tick_from + '..' + c.tick_to;
      meta.appendChild(info);
      const body = document.createElement('div');
      body.className = 'body';
      body.textContent = c.body;
      wrap.appendChild(meta);
      wrap.appendChild(body);
      box.appendChild(wrap);
    });
  }

  async function refreshAll() {
    const [st, ch] = await Promise.all([api('/status'), api('/chronicles')]);
    renderStatus(st);
    renderChronicles(ch);
    $('panel').classList.remove('hide');
    $('btnClear').classList.remove('hide');
    setMsg('Подключено.', 'ok');
  }

  async function runAction(label, path, method, body) {
    setBusy(true);
    $('out').textContent = label + '...';
    try {
      const res = await api(path, method, body);
      $('out').textContent = res.text ? res.text + String.fromCharCode(10, 10) + JSON.stringify(res, null, 2) : JSON.stringify(res, null, 2);
      await refreshAll();
    } catch (e) {
      $('out').textContent = String(e.message || e);
      setMsg(String(e.message || e), 'err');
    } finally {
      setBusy(false);
    }
  }

  $('btnLogin').onclick = async () => {
    token = $('tok').value.trim();
    if (!token) return setMsg('Введи токен.', 'warn');
    localStorage.setItem(KEY, token);
    try {
      await refreshAll();
    } catch (e) {
      setMsg(String(e.message || e), 'err');
    }
  };

  $('btnClear').onclick = () => {
    localStorage.removeItem(KEY);
    token = '';
    $('tok').value = '';
    $('panel').classList.add('hide');
    $('btnClear').classList.add('hide');
    setMsg('Токен удалён из браузера.', '');
  };

  $('btnRefresh').onclick = () => runAction('Обновление', '/status', 'GET');
  $('btnTick').onclick = () => runAction('Запуск такта', '/tick', 'POST');
  $('btnChron').onclick = () => runAction('Генерация главы', '/chronicle', 'POST');
  $('btnReport').onclick = () => runAction('Сбор отчёта', '/report', 'POST');
  $('btnTg').onclick = () => runAction('Подключение TG-бота', '/tg/setup', 'POST');
  $('btnProbeSeed').onclick = () => runAction('Загрузка демо-целей', '/probes/seed', 'POST');
  $('btnProbeAdd').onclick = () => {
    const ch = Number($('pCh').value);
    const scout = Number($('pScout').value || ((ch * 4) % 64));
    const url = $('pUrl').value.trim();
    runAction('Сохранение пробы ch=' + ch, '/probes', 'POST', { ch, scout_node: scout, url });
  };

  if (token) {
    $('tok').value = token;
    refreshAll().catch((e) => setMsg(String(e.message || e), 'err'));
  }
</script>
</body>
</html>`;
}
