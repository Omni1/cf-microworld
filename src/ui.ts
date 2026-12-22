export function renderDashboard(): string {
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>cf-microworld v6</title>
  <style>
    :root{color-scheme:dark;--bg:#0f1115;--card:#171a21;--sub:#11141a;--line:#262b36;--txt:#e6e9ef;--mut:#8b95a7;--acc:#5b9dff;--ok:#3ecf8e;--warn:#f5a524;--err:#f26d6d}
    *{box-sizing:border-box}
    body{margin:0;padding:16px;font:14px/1.5 system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--txt)}
    .wrap{max-width:980px;margin:0 auto}
    h1{margin:0 0 4px;font-size:20px}
    h2{margin:0 0 10px;font-size:15px}
    .sub{color:var(--mut);font-size:13px;margin-bottom:14px}
    .card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;margin-bottom:12px}
    .row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
    input,select{flex:1;min-width:150px;background:#0c0e12;color:var(--txt);border:1px solid var(--line);border-radius:8px;padding:9px 12px;font:inherit}
    input.sm{flex:0 0 82px;min-width:72px}
    button{background:#222836;color:var(--txt);border:1px solid var(--line);border-radius:8px;padding:9px 13px;font:inherit;cursor:pointer}
    button:hover{border-color:var(--acc)}
    button.pri{background:var(--acc);color:#06101f;border-color:var(--acc);font-weight:600}
    button.sm{padding:4px 9px;font-size:12px}
    button:disabled{opacity:.5;cursor:wait}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:8px;margin-bottom:12px}
    .sparks{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px}
    .stat{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:11px}
    .stat.inner{background:var(--sub)}
    .stat .k{color:var(--mut);font-size:11px}
    .stat .v{font-size:19px;font-weight:700;margin-top:3px}
    .stat .s{color:var(--mut);font-size:11px;margin-top:2px}
    .bar{height:7px;background:#0c0e12;border-radius:99px;overflow:hidden;margin-top:7px}
    .bar>div{height:100%;background:var(--ok);width:0%}
    pre{margin:0;white-space:pre-wrap;word-break:break-word;background:#0c0e12;border:1px solid var(--line);border-radius:8px;padding:10px;font:12px/1.45 ui-monospace,monospace;color:#cdd6f4;max-height:220px;overflow:auto}
    .mapwrap{display:flex;flex-direction:column;align-items:center;gap:8px}
    svg.map{width:100%;max-width:440px;height:auto;background:#0c0e12;border:1px solid var(--line);border-radius:12px}
    .nodeinfo{width:100%;font:12px ui-monospace,monospace;color:#cdd6f4;background:var(--sub);border:1px solid var(--line);border-radius:8px;padding:8px 10px;text-align:center}
    .legend{display:flex;flex-wrap:wrap;gap:10px;justify-content:center;font-size:11px;color:var(--mut)}
    .list{display:flex;flex-direction:column;gap:8px}
    .item{background:var(--sub);border:1px solid var(--line);border-radius:10px;padding:10px}
    .itemTop{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
    .itemSub{font-size:12px;color:var(--mut);margin-top:4px;word-break:break-word}
    code{font:11px ui-monospace,monospace;color:#93c5fd;word-break:break-all}
    table{width:100%;border-collapse:collapse;font-size:12px}
    th,td{padding:6px 7px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap}
    th:first-child,td:first-child{text-align:left}
    th{color:var(--mut);font-weight:600}
    .chron{border-top:1px solid var(--line);padding-top:12px;margin-top:12px}
    .chron:first-child{border-top:0;padding-top:0;margin-top:0}
    .meta{display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;color:var(--mut);margin-bottom:6px}
    .badge{padding:2px 8px;border-radius:99px;background:#232a3a;color:var(--txt);font-weight:600;font-size:11px}
    .badge.ok{background:#123326;color:var(--ok)}
    .badge.warn{background:#382a10;color:var(--warn)}
    .badge.err{background:#3a1919;color:var(--err)}
    .body{white-space:pre-wrap;line-height:1.6}
    .ok{color:var(--ok)}.err{color:var(--err)}.warn{color:var(--warn)}
    .hide{display:none}
  </style>
</head>
<body>
<div class="wrap">
  <h1>cf-microworld v6</h1>
  <div class="sub">Нейросети 4→4→4 · снапшот (1 строка D1) · прогнозы · обман/детекторы</div>

  <div class="card">
    <div class="row">
      <input id="tok" type="password" placeholder="Вставь ADMIN_TOKEN">
      <button class="pri" id="btnLogin">Подключить</button>
      <button id="btnClear" class="hide">Сбросить</button>
    </div>
    <div id="msg" class="sub" style="margin:8px 0 0">Токен хранится только локально в этом браузере.</div>
  </div>

  <div id="panel" class="hide">
    <div class="card row">
      <button id="btnRefresh">Обновить</button>
      <button class="pri" id="btnTick">Запустить такт</button>
      <button id="btnChron">Написать главу</button>
      <button id="btnReport">Отчёт</button>
      <button id="btnTg">TG-бот</button>
    </div>

    <div class="grid">
      <div class="stat"><div class="k">Популяция</div><div class="v" id="sPop">—</div><div class="s" id="sPopSub">64..256</div></div>
      <div class="stat"><div class="k">Узлы (акт / спят)</div><div class="v" id="sNodes">—</div><div class="s" id="sTick">—</div></div>
      <div class="stat"><div class="k">Поколение / Кланы</div><div class="v" id="sGen">—</div></div>
      <div class="stat"><div class="k">Энергия / Скука</div><div class="v" id="sEn">—</div><div class="s" id="sDiv">—</div></div>
      <div class="stat"><div class="k">Записи D1</div><div class="v" id="sD1">—</div><div class="bar"><div id="d1Bar"></div></div></div>
      <div class="stat"><div class="k">Нейроны AI</div><div class="v" id="sAi">—</div><div class="bar"><div id="aiBar"></div></div></div>
    </div>

    <div class="card">
      <h2>Нейросеть, прогнозы и обман</h2>
      <div class="grid" style="margin-bottom:0" id="neuralGrid"></div>
    </div>

    <div class="card">
      <h2 id="mapTitle">Карта роя (4 биома)</h2>
      <div class="mapwrap">
        <svg id="ecoMap" class="map" viewBox="0 0 420 420"></svg>
        <div class="legend">
          <span>Цвет = клан</span>
          <span>Красное кольцо = обманщик</span>
          <span>Пунктир = bypass</span>
          <span>Белая точка = разведчик</span>
        </div>
        <div id="nodeInfo" class="nodeinfo">Нажми на любой узел, чтобы посмотреть его данные и роль мозга.</div>
      </div>
    </div>

    <div class="card">
      <h2>Графики (последние 2 часа)</h2>
      <div class="sparks" id="sparks"></div>
    </div>

    <div class="card">
      <h2>Биомы (население · плодородие)</h2>
      <div class="grid" id="biomesGrid" style="margin-bottom:0"></div>
    </div>

    <div class="card">
      <h2>Топ-династии (кланы и геном)</h2>
      <div class="list" id="clansList"></div>
    </div>

    <div class="card">
      <h2>Внешние пробы (Сборщик полезностей)</h2>
      <div class="row" style="margin-bottom:10px">
        <input id="pCh" class="sm" type="number" min="0" max="15" placeholder="ch">
        <input id="pScout" class="sm" type="number" min="0" max="511" placeholder="узел">
        <input id="pUrl" type="url" placeholder="https://status.epicgames.com/api/v2/summary.json">
        <button id="btnProbeAdd">Сохранить</button>
        <button id="btnProbeSeed">Демо-цели</button>
      </div>
      <div class="list" id="probesList"></div>
    </div>

    <div class="card">
      <h2>Ответ последнего действия</h2>
      <pre id="out">Нажми любую кнопку выше.</pre>
    </div>

    <div class="card">
      <h2>Последние бакеты метрик (5 мин)</h2>
      <div style="overflow:auto">
        <table>
          <thead><tr><th>Время</th><th>Акт/Сп</th><th>Эн.</th><th>Пр%</th><th>Ложь</th><th>+/-</th><th>Ген</th></tr></thead>
          <tbody id="tbl"></tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <h2>Архив Летописца</h2>
      <div class="row" style="margin-bottom:6px">
        <select id="chronModel"></select>
        <button id="btnSaveModel">Сохранить модель</button>
      </div>
      <div class="sub" style="margin:0 0 12px">Активна: <code id="activeModel">—</code></div>
      <div id="chrons" class="sub" style="margin:0">Глав пока нет.</div>
    </div>
  </div>
</div>

<script>
  const $ = (id) => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const KEY = 'mw_admin_token';
  const HUE_PAL = ['#60a5fa','#34d399','#fbbf24','#f87171','#a78bfa','#22d3ee','#fb923c','#f472b6','#4ade80','#818cf8','#facc15','#e879f9','#2dd4bf','#fda4af','#93c5fd','#a3e635'];
  const B_CENTER = [[110,110,'Оазис','#3ecf8e'],[310,110,'Фронтир','#f5a524'],[110,310,'Архив','#5b9dff'],[310,310,'Шторм','#f472b6']];
  const ROLE_RU = { altruist: 'альтруист', deceiver: 'обманщик', predictor: 'предиктор', balanced: 'баланс' };
  let token = localStorage.getItem(KEY) || '';

  function svgEl(tag, attrs) { const el = document.createElementNS(NS, tag); for (const k in attrs) el.setAttribute(k, String(attrs[k])); return el; }
  function setMsg(text, cls) { const el = $('msg'); el.textContent = text; el.className = 'sub ' + (cls || ''); }
  function fmtTime(sec) { return sec ? new Date(sec * 1000).toLocaleString('ru-RU', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12: false }) : '—'; }
  function fmtK(v) { return v >= 1000 ? (v / 1000).toFixed(1) + 'k' : String(v); }
  function fmtUrlShort(raw) { try { const u = new URL(raw); const p = u.pathname === '/' ? '' : (u.pathname.length > 26 ? u.pathname.slice(0, 24) + '…' : u.pathname); return u.hostname + p; } catch { return raw; } }
  async function api(path, method, body) {
    const headers = { Authorization: 'Bearer ' + token }; const opts = { method: method || 'GET', headers };
    if (body !== undefined) { headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const r = await fetch(path, opts); const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + (data.error || 'ошибка')); return data;
  }
  function setBusy(flag) { ['btnRefresh', 'btnTick', 'btnChron', 'btnReport', 'btnTg', 'btnProbeAdd', 'btnProbeSeed', 'btnSaveModel'].forEach((id) => { $(id).disabled = flag; }); }
  function renderModelSelector(active, models) {
    const sel = $('chronModel'); sel.textContent = '';
    const list = Array.isArray(models) ? models.slice() : [];
    if (active && !list.some((m) => m.id === active)) list.unshift({ id: active, label: active + ' (текущая)' });
    list.forEach((m) => { const opt = document.createElement('option'); opt.value = m.id; opt.textContent = m.label || m.id; sel.appendChild(opt); });
    if (active) sel.value = active; $('activeModel').textContent = active || '—';
  }
  function renderNeural(neu) {
    const g = $('neuralGrid'); g.textContent = ''; const r = (neu && neu.roles) || {};
    const tiles = [
      ['Точность прогноза', (neu?.pred_acc ?? 0) + '%', '#3ecf8e', 'угадывание след. сигнала'],
      ['Обманы (усп/пойманы)', (neu?.lies_ok ?? 0) + ' / ' + (neu?.lies_caught ?? 0), '#f26d6d', 'за бакет: ' + (neu?.last_lies_ok ?? 0) + '/' + (neu?.last_lies_caught ?? 0)],
      ['Альтруисты', String(r.altruist ?? 0), '#5b9dff', 'делятся энергией'],
      ['Предикторы', String(r.predictor ?? 0), '#a78bfa', 'точная модель среды'],
      ['Обманщики', String(r.deceiver ?? 0), '#f87171', 'подделывают OK'],
      ['Баланс', String(r.balanced ?? 0), '#8b95a7', 'гибридные стратегии'],
    ];
    tiles.forEach((t) => {
      const box = document.createElement('div'); box.className = 'stat inner';
      const k = document.createElement('div'); k.className = 'k'; k.textContent = t[0];
      const v = document.createElement('div'); v.className = 'v'; v.style.color = t[2]; v.textContent = t[1];
      const s = document.createElement('div'); s.className = 's'; s.textContent = t[3];
      box.appendChild(k); box.appendChild(v); box.appendChild(s); g.appendChild(box);
    });
  }
  function renderMap(map, probes) {
    const svg = $('ecoMap'); svg.textContent = '';
    const nodes = (map && map.nodes) || []; const edges = (map && map.edges) || []; const pulses = (map && map.pulses) || [];
    $('mapTitle').textContent = 'Карта роя (' + nodes.length + ' узлов · 4 биома)';
    const scoutSet = new Set((probes || []).map((p) => Number(p.scout_node)));
    const pulseMap = new Map();
    pulses.forEach((p) => pulseMap.set(p[0], Math.max(pulseMap.get(p[0]) || 0, Math.abs(p[1]))));
    B_CENTER.forEach((bc) => {
      svg.appendChild(svgEl('circle', { cx: bc[0], cy: bc[1], r: 86, fill: bc[3], 'fill-opacity': '0.05', stroke: bc[3], 'stroke-opacity': '0.28', 'stroke-width': '1' }));
      const lbl = svgEl('text', { x: bc[0], y: bc[1] - 4, 'text-anchor': 'middle', fill: bc[3], 'font-size': '11', 'font-weight': '700', opacity: '0.85' });
      lbl.textContent = bc[2]; svg.appendChild(lbl);
    });
    const byBiome = [[], [], [], []]; nodes.forEach((n) => byBiome[n[6] & 3].push(n));
    const pos = new Map();
    byBiome.forEach((list, bid) => {
      const bc = B_CENTER[bid]; const len = list.length;
      const rings = len > 42 ? [Math.ceil(len * 0.45), Math.ceil(len * 0.35), len] : len > 18 ? [Math.ceil(len * 0.6), len] : [len];
      const radii = rings.length === 3 ? [74, 53, 31] : rings.length === 2 ? [69, 41] : [62];
      let offset = 0;
      rings.forEach((endIdx, ri) => {
        const slice = ri === rings.length - 1 ? list.slice(offset) : list.slice(offset, offset + endIdx);
        offset += slice.length;
        slice.forEach((n, i) => {
          const ang = (i / Math.max(1, slice.length)) * Math.PI * 2 - Math.PI / 2;
          pos.set(n[0], [bc[0] + Math.cos(ang) * radii[ri], bc[1] + Math.sin(ang) * radii[ri]]);
        });
      });
    });
    edges.slice(0, 140).forEach((e) => {
      const a = pos.get(e[0]); const b = pos.get(e[1]); if (!a || !b) return; const isByp = e[2] === 2;
      svg.appendChild(svgEl('line', { x1: a[0].toFixed(1), y1: a[1].toFixed(1), x2: b[0].toFixed(1), y2: b[1].toFixed(1), stroke: isByp ? '#f5a524' : '#5b9dff', 'stroke-opacity': isByp ? '0.42' : '0.13', 'stroke-width': isByp ? '1.2' : '0.7', 'stroke-dasharray': isByp ? '3,3' : 'none' }));
    });
    nodes.forEach((n) => {
      const p = pos.get(n[0]); if (!p) return;
      const id = n[0], st = n[1], en = n[2], comp = n[3], hue = n[4], lin = n[5], bid = n[6], gen = n[7], role = n[8] || 'balanced';
      const col = HUE_PAL[hue & 15] || '#60a5fa';
      const r = (nodes.length > 140 ? 2.6 : nodes.length > 90 ? 3.3 : 4.1) + Math.min(7, comp) * 0.35;
      if (pulseMap.get(id) > 0) svg.appendChild(svgEl('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: (r + 4).toFixed(1), fill: 'none', stroke: '#fde68a', 'stroke-opacity': '0.6', 'stroke-width': '1.2' }));
      if (role === 'deceiver') svg.appendChild(svgEl('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: (r + 2).toFixed(1), fill: 'none', stroke: '#f87171', 'stroke-opacity': '0.85', 'stroke-width': '1.1', 'stroke-dasharray': '2,2' }));
      const c = svgEl('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: r.toFixed(1), fill: st === 1 ? col : '#0c0e12', 'fill-opacity': st === 1 ? String(0.35 + (en / 255) * 0.65) : '1', stroke: col, 'stroke-width': '1.0', style: 'cursor:pointer' });
      c.onclick = () => { $('nodeInfo').textContent = 'Узел #' + id + (id >= 64 ? ' (новый)' : '') + ' · ' + B_CENTER[bid & 3][2] + ' · клан #' + lin + ' · g' + gen + ' · ' + (ROLE_RU[role] || role) + ' · E=' + en + ' · C=' + comp + (st === 1 ? ' · акт' : ' · спит') + (scoutSet.has(id) ? ' · разведчик' : ''); };
      svg.appendChild(c);
      if (scoutSet.has(id)) svg.appendChild(svgEl('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: '1.8', fill: '#ffffff', 'pointer-events': 'none' }));
    });
  }
  function renderSparklines(metrics, popMax) {
    const box = $('sparks'); box.textContent = '';
    const rows = (metrics || []).slice().reverse().map((r) => {
      let pred = 0; try { pred = Number((JSON.parse(r.ch_hist_json || '{}').neu || {}).pred_acc || 0); } catch {}
      return Object.assign({}, r, { pop_total: Number(r.active_nodes || 0) + Number(r.dormant_nodes || 0), pred_acc: pred });
    });
    if (!rows.length) return;
    const maxPop = Math.max(popMax || 256, ...rows.map((r) => r.pop_total));
    const defs = [
      { title: 'Популяция', key: 'pop_total', max: maxPop, col: '#a78bfa', fmt: (v) => String(v) },
      { title: 'Энергия (ср.)', key: 'avg_energy', max: 255, col: '#3ecf8e', fmt: (v) => Number(v).toFixed(1) },
      { title: 'Прогноз (%)', key: 'pred_acc', max: 100, col: '#5b9dff', fmt: (v) => Number(v).toFixed(1) + '%' },
      { title: 'Скука (ср.)', key: 'avg_monotony', max: 255, col: '#f5a524', fmt: (v) => Number(v).toFixed(0) },
    ];
    defs.forEach((d) => {
      const card = document.createElement('div'); card.className = 'stat inner';
      const top = document.createElement('div'); top.className = 'itemTop';
      const k = document.createElement('div'); k.className = 'k'; k.textContent = d.title;
      const v = document.createElement('div'); v.style.fontWeight = '700'; v.style.color = d.col; v.textContent = d.fmt(rows[rows.length - 1][d.key]);
      top.appendChild(k); top.appendChild(v); card.appendChild(top);
      const svg = svgEl('svg', { viewBox: '0 0 200 44', style: 'width:100%;height:44px;margin-top:6px' });
      const pts = rows.map((r, i) => { const x = rows.length === 1 ? 100 : (i / (rows.length - 1)) * 196 + 2; const val = Math.max(0, Math.min(d.max, Number(r[d.key] || 0))); const y = 40 - (val / d.max) * 36; return x.toFixed(1) + ',' + y.toFixed(1); }).join(' ');
      svg.appendChild(svgEl('polyline', { fill: 'none', stroke: d.col, 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', points: pts }));
      card.appendChild(svg); box.appendChild(card);
    });
  }
  function renderBiomes(list) {
    const g = $('biomesGrid'); g.textContent = '';
    (list || []).forEach((b) => {
      const box = document.createElement('div'); box.className = 'stat inner';
      const k = document.createElement('div'); k.className = 'k'; k.textContent = b.label;
      const v = document.createElement('div'); v.className = 'v'; v.textContent = b.active + '/' + b.total;
      const s = document.createElement('div'); s.className = 's'; s.textContent = 'E=' + b.avg_energy + ' · ск=' + b.avg_mono + ' · плод=' + (b.fertility ?? 1);
      box.appendChild(k); box.appendChild(v); box.appendChild(s); g.appendChild(box);
    });
  }
  function renderClans(clans) {
    const box = $('clansList'); box.textContent = '';
    (clans || []).forEach((c) => {
      const item = document.createElement('div'); item.className = 'item';
      const top = document.createElement('div'); top.className = 'itemTop';
      const left = document.createElement('div'); left.style.fontWeight = '700'; left.textContent = 'Клан #' + c.lineage_id + ' · ' + c.members + ' узл.';
      const right = document.createElement('div'); right.className = 'meta'; right.style.margin = '0';
      const bg = document.createElement('span'); bg.className = 'badge'; bg.textContent = 'g' + c.max_gen;
      const bf = document.createElement('span'); bf.className = 'badge'; bf.textContent = 'fit ' + (c.avg_fit ?? 0);
      right.appendChild(bg); right.appendChild(bf); top.appendChild(left); top.appendChild(right);
      const sub = document.createElement('div'); sub.className = 'itemSub';
      const code = document.createElement('code'); code.textContent = c.genome || '—';
      sub.appendChild(code); sub.appendChild(document.createTextNode('  ·  ' + (c.traits || '—')));
      item.appendChild(top); item.appendChild(sub); box.appendChild(item);
    });
  }
  function renderProbes(list) {
    const box = $('probesList'); box.textContent = '';
    if (!list.length) { const d = document.createElement('div'); d.className = 'sub'; d.style.margin = '0'; d.textContent = 'Цели не заданы — нажми «Демо-цели» или добавь свой URL.'; box.appendChild(d); return; }
    list.forEach((p) => {
      const item = document.createElement('div'); item.className = 'item';
      const top = document.createElement('div'); top.className = 'itemTop';
      const left = document.createElement('div'); left.style.fontWeight = '600'; left.textContent = 'ch ' + p.ch + ' · ' + fmtUrlShort(p.url);
      const right = document.createElement('div'); right.className = 'row'; right.style.gap = '6px';
      const st = document.createElement('span'); st.className = 'badge ' + (!p.checked_ts ? '' : (p.last_status >= 200 && p.last_status < 300 ? 'ok' : p.last_status === 429 ? 'warn' : 'err'));
      st.textContent = p.checked_ts ? ((p.last_status || 'ERR') + ' · ' + p.last_ms + 'мс') : 'ожидает';
      const del = document.createElement('button'); del.textContent = '×'; del.className = 'sm'; del.onclick = () => runAction('Удаление ch=' + p.ch, '/probes?ch=' + p.ch, 'DELETE');
      right.appendChild(st); right.appendChild(del); top.appendChild(left); top.appendChild(right);
      const sub = document.createElement('div'); sub.className = 'itemSub'; sub.textContent = 'разведчик #' + p.scout_node + ' · ' + fmtTime(p.checked_ts); item.appendChild(top); item.appendChild(sub); box.appendChild(item);
    });
  }
  function renderStatus(d) {
    const st = d.state || {}; const nd = d.nodes || {}; const clans = d.clans || [];
    const pop = d.population || { count: nd.nodes_count || 64, min: 64, max: 256, d1_writes_today: 0, d1_soft_limit: 72000, snap_kb: 0 };
    const m = (d.recent_metrics || [])[0] || {}; const q = d.ai_quota_today || { neurons_used: 0, exhausted: 0 };
    $('sPop').textContent = String(pop.count); $('sPopSub').textContent = pop.min + '..' + pop.max + (pop.snap_kb ? ' · ' + pop.snap_kb + ' КБ' : '');
    $('sNodes').textContent = (m.active_nodes ?? '—') + ' / ' + (m.dormant_nodes ?? '—'); $('sTick').textContent = 'тактов: ' + (st.tick_seq ?? 0);
    $('sGen').textContent = 'g' + (nd.max_gen ?? 1) + ' / ' + clans.length + '+';
    $('sEn').textContent = (m.avg_energy != null ? Number(m.avg_energy).toFixed(1) : '—') + ' / ' + (m.avg_monotony != null ? Number(m.avg_monotony).toFixed(0) : '—');
    $('sDiv').textContent = 'диверс: ' + (st.diversity_ema != null ? Number(st.diversity_ema).toFixed(2) : '—');
    const d1u = Number(pop.d1_writes_today || 0); const d1l = Number(pop.d1_soft_limit || 72000); const d1pct = Math.min(100, (d1u / Math.max(1, d1l)) * 100);
    $('sD1').textContent = fmtK(d1u) + ' / ' + fmtK(d1l); $('d1Bar').style.width = d1pct + '%'; $('d1Bar').style.background = d1pct > 85 ? 'var(--err)' : d1pct > 65 ? 'var(--warn)' : 'var(--ok)';
    const used = Number(q.neurons_used || 0); $('sAi').textContent = used + ' / 10000' + (q.exhausted ? ' (стоп)' : ''); $('aiBar').style.width = Math.min(100, (used / 10000) * 100) + '%';
    renderModelSelector(d.chronicler_model || '', d.chronicler_models || []);
    renderNeural(d.neural); renderMap(d.map, d.probes || []); renderSparklines(d.recent_metrics || [], pop.max); renderBiomes(d.biomes || []); renderClans(clans); renderProbes(d.probes || []);
    const tbody = $('tbl'); tbody.textContent = '';
    (d.recent_metrics || []).forEach((r) => {
      let evo = {}; let neu = {}; try { const p = JSON.parse(r.ch_hist_json || '{}') || {}; evo = p.evo || {}; neu = p.neu || {}; } catch {}
      const tr = document.createElement('tr');
      [fmtTime(r.bucket_ts), r.active_nodes + '/' + r.dormant_nodes, Number(r.avg_energy).toFixed(1), (neu.pred_acc ?? '—') + '%', (neu.lies_ok ?? 0) + '/' + (neu.lies_caught ?? 0), '+' + (evo.born ?? 0) + '/-' + (evo.culled ?? 0), 'g' + (evo.max_gen ?? 1)].forEach((txt) => { const td = document.createElement('td'); td.textContent = txt; tr.appendChild(td); });
      tbody.appendChild(tr);
    });
  }
  function renderChronicles(d) {
    const box = $('chrons'); const list = d.chronicles || []; box.textContent = '';
    if (!list.length) { box.textContent = 'Глав пока нет. Нажми «Написать главу».'; return; }
    list.forEach((c) => {
      const wrap = document.createElement('div'); wrap.className = 'chron'; const meta = document.createElement('div'); meta.className = 'meta';
      const b = document.createElement('span'); b.className = 'badge'; b.textContent = c.mood; meta.appendChild(b);
      const shortModel = String(c.model || '').split('/').pop() || 'ai';
      const info = document.createElement('span'); info.textContent = '#' + c.id + ' | ' + fmtTime(c.created_ts) + ' | ' + c.trigger_reason + ' | ' + shortModel + ' | ~' + c.neurons_est + 'n | ticks ' + c.tick_from + '..' + c.tick_to;
      meta.appendChild(info); const body = document.createElement('div'); body.className = 'body'; body.textContent = c.body; wrap.appendChild(meta); wrap.appendChild(body); box.appendChild(wrap);
    });
  }
  async function refreshAll() { const [st, ch] = await Promise.all([api('/status'), api('/chronicles')]); renderStatus(st); renderChronicles(ch); $('panel').classList.remove('hide'); $('btnClear').classList.remove('hide'); setMsg('Подключено.', 'ok'); }
  async function runAction(label, path, method, body) { setBusy(true); $('out').textContent = label + '...'; try { const res = await api(path, method, body); $('out').textContent = res.text ? res.text + String.fromCharCode(10, 10) + JSON.stringify(res, null, 2) : JSON.stringify(res, null, 2); await refreshAll(); } catch (e) { $('out').textContent = String(e.message || e); setMsg(String(e.message || e), 'err'); } finally { setBusy(false); } }
  $('btnLogin').onclick = async () => { token = $('tok').value.trim(); if (!token) return setMsg('Введи токен.', 'warn'); localStorage.setItem(KEY, token); try { await refreshAll(); } catch (e) { setMsg(String(e.message || e), 'err'); } };
  $('btnClear').onclick = () => { localStorage.removeItem(KEY); token = ''; $('tok').value = ''; $('panel').classList.add('hide'); $('btnClear').classList.add('hide'); setMsg('Токен удалён из браузера.', ''); };
  $('btnRefresh').onclick = () => runAction('Обновление', '/status', 'GET');
  $('btnTick').onclick = () => runAction('Запуск такта', '/tick', 'POST');
  $('btnChron').onclick = () => runAction('Генерация главы', '/chronicle', 'POST');
  $('btnReport').onclick = () => runAction('Сбор отчёта', '/report', 'POST');
  $('btnTg').onclick = () => runAction('Подключение TG-бота', '/tg/setup', 'POST');
  $('btnSaveModel').onclick = () => runAction('Сохранение модели', '/chronicle/model', 'POST', { model: $('chronModel').value });
  $('btnProbeSeed').onclick = () => runAction('Загрузка демо-целей', '/probes/seed', 'POST');
  $('btnProbeAdd').onclick = () => { const ch = Number($('pCh').value); const scout = Number($('pScout').value || ((ch * 4) % 64)); const url = $('pUrl').value.trim(); runAction('Сохранение пробы ch=' + ch, '/probes', 'POST', { ch, scout_node: scout, url }); };
  if (token) { $('tok').value = token; refreshAll().catch((e) => setMsg(String(e.message || e), 'err')); }
</script>
</body>
</html>`;
}
