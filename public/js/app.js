// India Stock Scanner — single-page UI (no build step). Data comes from the local server only.
import {
  $, h, fmt, delta, dateLabel, istTime, outlook, outlookBadge, badge, gradeBadge, sideBadge, statusBadge,
  dataTable, symCell, qtyCell, segmented, showTip, hideTip, tipLine, ordinal,
} from './util.js';
import { sparkline, thresholdLine, divergingBars, calibrationPlot, yearBars } from './charts.js';
import { renderStock, destroyCharts } from './stock.js';
import { pageTrades } from './trades.js';
import { ordersPage } from './orders-page.js';
import { orderList } from './order-list.js';
import { trackPage, rndPage } from './rnd-pages.js';
import { portfolioPage, pulsePage } from './market-pages.js';
import { swingChecksCell, swingResearchCard } from './trade-checks.js';
import { selectionPage } from './selection.js';
import { paperPage } from './paper.js';
import { profitabilityCard, observedCard, accountsCard } from './signal-profitability.js';
import { preOpenBreakout } from './trade-evidence.js';

const app = $('#app');
export const state = {
  results: null, etag: null, status: null, settings: null, universes: [],
  ui: {
    sectorMetric: 'r20', sectorView: 'chart', todaySide: 'all', todayHideLosing: true, watchBias: 'all',
    screener: { q: '', sector: '', rating: '', signal: '', outlook: '' }, swingValidatedOnly: false,
    accH: 'h1', labTab: 'swing',
  },
};

// ---------------------------------------------------------------- data
async function getJSON(url, opts = {}) {
  const res = await fetch(url, opts);
  if (res.status === 401) { location.href = '/login'; throw new Error('Please sign in'); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 404 && res.status !== 409 && res.status !== 202) throw new Error(body.message || body.error || `HTTP ${res.status}`);
  return { status: res.status, body };
}
async function loadResults() {
  const res = await fetch('/api/results', { headers: state.etag ? { 'If-None-Match': state.etag } : {} });
  if (res.status === 401) { location.href = '/login'; return false; }
  if (res.status === 304) return false;
  if (!res.ok) { state.results = null; return true; }
  state.results = await res.json();
  state.etag = res.headers.get('ETag');
  const dl = $('#symbolList');
  dl.replaceChildren(...state.results.stocks.map((s) => h('option', { value: s.s }, s.n)));
  return true;
}

// ---------------------------------------------------------------- header / status
const PHASE = { OPEN: ['Market open', 'open'], PRE_OPEN: ['Pre-open', 'pre'], PRE_MARKET: ['Pre-market', 'pre'], CLOSED: ['Closed', ''], WEEKEND: ['Weekend', ''], HOLIDAY: ['Holiday', ''] };
function renderHeader() {
  const st = state.status;
  if (!st) return;
  const m = st.market;
  const pill = $('#marketPill');
  const [txt, cls] = m ? PHASE[m.phase] || [m.phase, ''] : ['—', ''];
  pill.className = `market-pill ${cls}`;
  $('#marketText').textContent = `NSE · ${txt}`;
  const job = st.job;
  const ss = $('#scanStatus');
  ss.className = `scan-status${job.error && !job.running ? ' err' : ''}`;
  if (job.running) ss.textContent = `${job.mode === 'intraday' ? 'Intraday refresh' : 'Updating'}: ${job.msg}`;
  else if (job.error) ss.textContent = `Last refresh failed: ${job.error}`;
  else if (st.results) ss.textContent = `Data updated ${istTime(st.results.generatedAt)}${st.settings.autoRefreshMin ? ' · auto-refresh on' : ''}`;
  else ss.textContent = '';
  const bar = $('#progressBar');
  bar.hidden = !job.running;
  bar.firstElementChild.style.width = `${Math.round((job.frac || 0) * 100)}%`;
  $('#btnScan').disabled = job.running;
  $('#btnIntraday').disabled = job.running || !st.results;
}
function updateClock() {
  for (const node of document.querySelectorAll('[data-signal-boundary]')) {
    if (Date.now() >= Number(node.dataset.signalBoundary)) node.dispatchEvent(new Event('refresh-signals'));
  }
  const d = new Date(Date.now() + 19800000);
  $('#istClock').textContent = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')} IST`;
}
let lastGen = null, pollTimer = null;
async function poll() {
  clearTimeout(pollTimer);
  try {
    const { body } = await getJSON('/api/status');
    state.status = body;
    state.settings = body.settings;
    document.getElementById('paper-page')?.dispatchEvent(new Event('paper-refresh'));
    renderHeader();
    const gen = body.results?.generatedAt || null;
    if (gen !== lastGen) {
      if (await loadResults()) { render(true); checkNewSignals(); }
      if (state.results) lastGen = gen;
    } else if (!state.results) render(true);
  } catch (e) {
    $('#scanStatus').textContent = `Cannot reach the local server (${e.message}). Is it running?`;
  }
  pollTimer = setTimeout(poll, state.status?.job?.running ? 1500 : 15000);
}
// ---------------------------------------------------------------- new-signal alerts
const seen = new Set();
let alertsPrimed = false;
const ideaId = (i) => `${i.symbol}|${i.key}|${i.sigTime}`;
function toast(node, onClick) {
  const t = h('div', { class: 'toast', role: 'alert' }, node, h('button', { class: 'toast-x', 'aria-label': 'Dismiss', onclick: (e) => { e.stopPropagation(); t.remove(); } }, '×'));
  if (onClick) t.addEventListener('click', () => { onClick(); t.remove(); });
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), 60000);
}
function checkNewSignals() {
  const tp = state.results?.tradePlan;
  const live = tp && tp.state === 'LIVE' && !state.results.simulatedAt;
  document.title = live && tp.enter.length ? `(${tp.enter.length}) Enter now · India Stock Scanner` : 'India Stock Scanner — Intraday & Swing';
  if (!tp) return;
  const dp = state.results.deep;
  const deepAlerts = state.results.simulatedAt ? [] : (dp?.alerts || []).filter(a => a.level !== 'good' ||
    dp.items.some(i => i.symbol === a.symbol && i.stance === 'BUY' && preOpenBreakout(i.nextSession)));
  const freshDeep = deepAlerts.filter((a) => !seen.has(a.id));
  for (const a of deepAlerts) seen.add(a.id);
  // ★ Orders: notify once for every new order that passed every check (the main thing to act on)
  const ordersNow = state.results.simulatedAt ? [] : orderList(state.results, { settings: state.settings || state.results.settings }).orders;
  const freshOrders = ordersNow.filter((o) => !seen.has(`order|${o.key}`));
  for (const o of ordersNow) seen.add(`order|${o.key}`);
  const fresh = (live ? tp.enter : []).filter((i) => !seen.has(ideaId(i)));
  for (const i of tp.enter) seen.add(ideaId(i));
  if (!alertsPrimed) { alertsPrimed = true; return; } // signals already on screen at load are not "new"
  for (const o of freshOrders) {
    toast(h('div', null, h('strong', null, `★ ORDER: ${o.side} ${o.qty} ${o.symbol}`), h('div', { class: 'small' }, `${o.product} · ${o.entry.label} ${fmt.inr(o.entry.price)} · stop ${fmt.inr(o.stop)} · valid ${o.validUntil}`)), () => { location.hash = '#/orders'; });
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification(`★ Order to place: ${o.side} ${o.symbol}`, { body: `${o.qty} shares · ${o.entry.label} ₹${o.entry.price} · stop ₹${o.stop} · valid ${o.validUntil}`, tag: `order|${o.key}`, requireInteraction: true }); } catch { /* ignore */ }
    }
  }
  for (const a of freshDeep) {
    toast(h('div', null, h('strong', null, `${a.level === 'good' ? '▲' : '⛔'} ${a.symbol}`), h('div', { class: 'small' }, a.text)), () => { location.hash = `#/stock/${encodeURIComponent(a.symbol)}`; });
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification(`${a.level === 'good' ? 'BUY alert' : 'Risk alert'}: ${a.symbol}`, { body: a.text, tag: a.id }); } catch { /* ignore */ }
    }
  }
  for (const i of fresh) {
    toast(h('div', null, h('strong', null, `${i.action} ${i.symbol}`), h('div', { class: 'small' }, `${i.setup} · entry ≈ ${fmt.inr(i.entry)} · stop ${fmt.inr(i.stop)} · valid until ${i.validUntil}`)), () => { location.hash = '#/trades'; });
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification(`${i.action} ${i.symbol}`, { body: `${i.setup}: entry ≈ ₹${i.entry}, stop ₹${i.stop}, valid until ${i.validUntil}`, tag: ideaId(i) }); } catch { /* ignore */ }
    }
  }
}
function enableAlertsButton() {
  if (!('Notification' in window)) return null;
  if (Notification.permission === 'granted') return badge('🔔 Desktop alerts on', 'buy', 'You will get a desktop notification for every new ENTER NOW signal while this page is open');
  if (Notification.permission === 'denied') return badge('Desktop alerts blocked in browser settings', 'ghost');
  return h('button', { class: 'btn', onclick: () => Notification.requestPermission().then(() => render(true)) }, '🔔 Enable desktop alerts');
}

async function triggerScan(mode) {
  const { status, body } = await getJSON('/api/scan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) });
  if (status === 409) $('#scanStatus').textContent = 'A refresh is already running…';
  state.status = { ...(state.status || {}), job: body.job };
  renderHeader();
  poll();
}

// ---------------------------------------------------------------- routing
function route() {
  const hash = location.hash.replace(/^#\/?/, '');
  const [name, arg] = hash.split('/');
  return { name: name || 'orders', arg: arg ? decodeURIComponent(arg) : null };
}
let lastRouteKey = null;
async function render(dataChanged = false) {
  const r = route();
  const key = `${r.name}/${r.arg || ''}`;
  const sameRoute = key === lastRouteKey;
  lastRouteKey = key;
  document.querySelectorAll('#tabs a[data-route]').forEach((a) => a.classList.toggle('active', a.dataset.route === r.name));
  const scrollY = sameRoute ? window.scrollY : 0;
  if (!sameRoute) destroyCharts();
  if (r.name === 'portfolio' || r.name === 'pulse') {
    const id = `${r.name}-page`;
    if (!sameRoute || !document.getElementById(id)) app.replaceChildren(r.name === 'portfolio' ? portfolioPage() : pulsePage());
    return;
  }
  if (r.name === 'track' || r.name === 'rnd') {
    const id = r.name === 'track' ? 'track-page' : 'rnd-page';
    if (!sameRoute || !document.getElementById(id)) app.replaceChildren(r.name === 'track' ? trackPage() : rndPage());
    return;
  }
  if (r.name === 'paper') {
    if (!sameRoute || !document.getElementById('paper-page')) app.replaceChildren(paperPage());
    return;
  }
  if (r.name === 'settings') {
    if (sameRoute && dataChanged) return;
    const settings = await pageSettings();
    if (lastRouteKey === key) app.replaceChildren(settings);
    return;
  }
  const R = state.results;
  if (!R) { app.replaceChildren(firstRun()); return; }
  if (r.name === 'stock' && r.arg) {
    if (sameRoute && !dataChanged) return;
    await renderStock(app, r.arg, R, state);
    if (sameRoute) window.scrollTo(0, scrollY);
    return;
  }
  const pages = {
    orders: (res) => ordersPage(res, state, { pageHead }),
    selection: (res) => selectionPage(res, state.ui),
    trades: (res) => pageTrades(res, state, { pageHead, card, goStock, enableAlertsButton }),
    dashboard: pageDashboard, today: pageToday, tomorrow: pageTomorrow, swing: pageSwing, screener: pageScreener, lab: pageLab, accuracy: pageAccuracy,
  };
  const fn = pages[r.name] || pages.trades;
  try {
    app.replaceChildren(fn(R));
  } catch (e) {
    console.error(e);
    app.replaceChildren(h('div', { class: 'note bad' }, `Could not render this page: ${e.message}`));
  }
  window.scrollTo(0, scrollY);
}
const rerender = () => render(true);

function firstRun() {
  const job = state.status?.job;
  return h('div', { class: 'card', style: { maxWidth: '720px', margin: '40px auto' } },
    h('h2', null, 'Preparing your first scan'),
    h('p', { class: 'muted' }, 'Downloading 5 years of daily candles for every stock in the universe, 60 days of 5-minute candles for the most liquid names, backtesting every strategy and training the prediction model. The first run takes about 2–3 minutes; later refreshes are much faster.'),
    job?.running ? h('p', null, h('strong', null, `${Math.round((job.frac || 0) * 100)}% — `), job.msg) : h('p', null, job?.error ? `Last attempt failed: ${job.error}` : 'Waiting for the server…'),
    !job?.running ? h('button', { class: 'btn btn-primary', onclick: () => triggerScan('full') }, 'Start scan') : null);
}

// ---------------------------------------------------------------- shared bits
const card = (title, hint, ...body) => h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, title), hint ? h('span', { class: 'hint' }, hint) : null), ...body);
function pageHead(title, sub, right) {
  return h('div', { class: 'page-head' }, h('div', null, h('h1', null, title), sub ? h('div', { class: 'sub' }, sub) : null), right || null);
}
function dataLine(R) {
  return `Data to ${dateLabel(R.plan.lastComplete, true)} close · ${R.universe.label} (${R.universe.analyzed} stocks) · updated ${istTime(R.generatedAt)}`;
}
const goStock = (sym) => { location.hash = `#/stock/${encodeURIComponent(sym)}`; };
const rsTxt = (x) => (x == null ? '—' : `${Math.round(x * 100)}`);
function statsTxt(s) {
  if (!s || !s.n) return h('span', { class: 'muted' }, 'no trades');
  return h('span', { class: 'num', title: `${s.n} trades · win ${fmt.pctPlain(s.win)} · profit factor ${fmt.num(s.pf)} · avg ${fmt.pct(s.exp)} per trade · avg ${fmt.r(s.avgR)}` },
    `${s.n} · ${fmt.pctPlain(s.win, 0)} · PF ${fmt.num(s.pf, 2)}`);
}
function regimeNote(R) {
  const reg = R.market.regime;
  return reg.buySetupsActive
    ? h('div', { class: 'note good' }, `✔ Buy setups are active — ${fmt.pctPlain(R.market.breadth.above50)} of ${R.market.breadth.basis || ''} stocks are above their 50-day EMA (needs > 50%).`)
    : h('div', { class: 'note warn' }, `⚠ Buy setups paused — only ${fmt.pctPlain(R.market.breadth.above50)} of ${R.market.breadth.basis || ''} stocks are above their 50-day EMA (needs > 50%). In 2022–2026 testing, breakout and momentum buys lost money in such weak markets.`);
}
function stateBadge(stateName) {
  const map = { LIVE: ['● LIVE', 'buy'], UPCOMING: ['Opens 09:15', 'info'], CLOSED: ['Session closed', ''], AWAITING_DATA: ['Closed · awaiting final data', 'warn'], MARKET_CLOSED: ['Market closed today', ''] };
  const [t, c] = map[stateName] || [stateName, ''];
  return badge(t, c);
}

// ---------------------------------------------------------------- dashboard
function pageDashboard(R) {
  const { market, plan, swing, intraday, stocks } = R;
  const reg = market.regime;
  const knobColor = reg.score >= 10 ? 'var(--up)' : reg.score <= -10 ? 'var(--down)' : 'var(--muted)';
  const regimeCard = card('Market regime', `NIFTY trend + breadth · ${dateLabel(plan.lastComplete)}`,
    h('div', { class: 'hero', style: { color: 'var(--ink)' } }, reg.label),
    h('div', { class: 'meter', role: 'meter', 'aria-label': 'Regime score', 'aria-valuemin': '-100', 'aria-valuemax': '100', 'aria-valuenow': String(reg.score) },
      h('div', { class: 'mid' }), h('div', { class: 'knob', style: { left: `${(reg.score + 100) / 2}%`, background: knobColor } })),
    h('div', { class: 'meter-scale' }, h('span', null, 'Bearish −100'), h('span', null, `Score ${reg.score > 0 ? '+' : ''}${reg.score}`), h('span', null, '+100 Bullish')),
    h('div', { class: 'section' }, regimeNote(R)),
    reg.notes.filter((n) => !n.startsWith('Only')).map((n) => h('div', { class: 'note', style: { marginTop: '8px' } }, n)),
  );
  const sessions = card('Sessions', null,
    h('dl', { class: 'kv' },
      h('dt', null, 'Today'), h('dd', null, dateLabel(plan.today.date, true), ' ', stateBadge(plan.today.state)),
      h('dt', null, 'Next session'), h('dd', null, dateLabel(plan.tomorrow.date, true), plan.tomorrow.provisional ? ' (preliminary outlook)' : ''),
      h('dt', null, 'Last complete data'), h('dd', null, dateLabel(plan.lastComplete, true)),
      h('dt', null, 'Swing buy setups'), h('dd', null, h('a', { href: '#/swing' }, `${swing.buys.length} new`), ` · ${swing.running.length} running · `, h('a', { href: '#/swing' }, `${swing.exits.length} exit alerts`)),
      h('dt', null, 'Intraday'), h('dd', null, h('a', { href: '#/today' }, `${intraday.signals.length} signals`), ` on ${dateLabel(intraday.focus)} · ${intraday.watch.length} on watchlist`),
    ),
    plan.dataLag ? h('div', { class: 'note warn', style: { marginTop: '10px' } }, 'Data for the most recent session may be incomplete — run a full refresh after 15:40 IST.') : null,
  );
  const broad = market.indices.filter((i) => i.kind !== 'sector' && !i.error);
  const tiles = h('div', { class: 'tiles' }, broad.map((ix) => h('div', { class: 'tile' },
    h('div', { class: 'label' }, h('span', null, ix.name), ix.live ? badge('LIVE', 'buy') : h('span', { class: 'muted small' }, dateLabel(ix.asOf))),
    h('div', { class: 'value' }, fmt.num(ix.ltp)),
    h('div', { class: 'delta' }, delta(ix.chgPct, { invert: ix.kind === 'vix' }), h('span', { class: 'muted' }, `  1M ${fmt.pct(ix.r20, 1)}`)),
    sparkline(ix.spark, { color: ix.kind === 'vix' ? 'var(--s4)' : undefined }),
    ix.kind !== 'vix' ? h('div', { class: 'small muted' }, `${ix.rating} · RSI ${fmt.num(ix.rsi, 0)}`) : h('div', { class: 'small muted' }, ix.ltp >= 20 ? 'Elevated fear' : ix.ltp < 12 ? 'Very calm' : 'Normal range'),
  )));
  // breadth
  const b = market.breadth;
  const bh = market.breadthHistory;
  const chartBox = h('div');
  const breadthCard = card('Market breadth', `${b.basis || ''} · ${b.count} stocks${b.live ? ' · live' : ''}${b.all ? ` · all ${b.all.count}: ${b.all.above50}% above 50-EMA` : ''}`,
    h('div', { class: 'tiles', style: { gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))' } },
      [['Above 20-EMA', b.above20], ['Above 50-EMA', b.above50], ['Above 200-EMA', b.above200]].map(([l, v]) => h('div', { class: 'tile' }, h('div', { class: 'label' }, l), h('div', { class: 'value' }, fmt.pctPlain(v)))),
      h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Advance / Decline'), h('div', { class: 'value' }, `${b.advances} / ${b.declines}`)),
      h('div', { class: 'tile' }, h('div', { class: 'label' }, '52-wk highs / lows'), h('div', { class: 'value' }, `${b.newHighs} / ${b.newLows}`)),
    ),
    h('h4', { style: { margin: '12px 0 4px' } }, 'Share of stocks above their 50-day EMA (last 12 months)'),
    chartBox,
    h('p', { class: 'small muted', style: { marginTop: '4px' } }, 'Dashed line = 50%. Swing buy setups are only taken while breadth is above it.'));
  if (bh?.dates?.length) {
    const n = Math.min(250, bh.dates.length);
    thresholdLine(chartBox, { dates: bh.dates.slice(-n), values: bh.values.slice(-n), threshold: 0.5, label: 'stocks above 50-EMA', fmtVal: (v) => `${(v * 100).toFixed(0)}%` });
  }
  // sectors
  const metricName = { r1: 'Today / last session', r5: '1 week', r20: '1 month' };
  const secs = [...market.sectors].sort((a, z) => z[state.ui.sectorMetric] - a[state.ui.sectorMetric]);
  const secBody = state.ui.sectorView === 'chart'
    ? divergingBars(secs, { valueKey: state.ui.sectorMetric, tip: (s) => [tipLine(fmt.pct(s[state.ui.sectorMetric]), `${s.name} · ${metricName[state.ui.sectorMetric]}`), h('div', { class: 'tl' }, `${s.count} stocks · ${fmt.pctPlain(s.above50, 0)} above 50-EMA · avg rating ${s.rating}`)] })
    : dataTable({
      columns: [
        { key: 'name', label: 'Sector' }, { key: 'count', label: 'Stocks', num: true },
        { key: 'r1', label: '1D', num: true, render: (s) => delta(s.r1) }, { key: 'r5', label: '1W', num: true, render: (s) => delta(s.r5) },
        { key: 'r20', label: '1M', num: true, render: (s) => delta(s.r20) }, { key: 'above50', label: '> 50-EMA', num: true, render: (s) => fmt.pctPlain(s.above50, 0) },
        { key: 'rating', label: 'Avg rating', num: true },
      ], rows: secs, sortKey: state.ui.sectorMetric, maxHeight: true,
    });
  const sectorCard = card('Sector strength', `average return of ${R.universe.label} members`,
    h('div', { class: 'toolbar' },
      segmented([['r1', '1D'], ['r5', '1W'], ['r20', '1M']], state.ui.sectorMetric, (v) => { state.ui.sectorMetric = v; rerender(); }),
      segmented([['chart', 'Chart'], ['table', 'Table']], state.ui.sectorView, (v) => { state.ui.sectorView = v; rerender(); })),
    secBody);
  const secIdx = market.indices.filter((i) => i.kind === 'sector' && !i.error);
  const sectorIdxCard = card('Sector indices', null, dataTable({
    columns: [
      { key: 'name', label: 'Index' }, { key: 'ltp', label: 'Level', num: true, render: (i) => fmt.num(i.ltp) },
      { key: 'chgPct', label: 'Chg', num: true, render: (i) => delta(i.chgPct) }, { key: 'r5', label: '1W', num: true, render: (i) => delta(i.r5, { plain: true }) },
      { key: 'r20', label: '1M', num: true, render: (i) => delta(i.r20, { plain: true }) }, { key: 'ratingScore', label: 'Rating', num: true, render: (i) => i.rating },
    ], rows: secIdx, sortKey: 'r20',
  }));
  // quick lists
  const topBuys = card('Top swing buy setups', 'next session', R.swing.buys.length
    ? dataTable({ columns: [{ key: 'grade', label: '', sortable: false, render: (r) => gradeBadge(r.grade, r.score) }, { key: 'symbol', label: 'Stock', render: (r) => symCell(r.symbol) }, { key: 'strategy', label: 'Setup' }, { key: 'entry', label: 'Entry', num: true, render: (r) => fmt.inr(r.entry) }, { key: 'stop', label: 'Stop', num: true, render: (r) => fmt.inr(r.stop) }], rows: R.swing.buys.slice(0, 6), onRow: (r) => goStock(r.symbol) })
    : h('div', { class: 'empty-state' }, reg.buySetupsActive ? 'No stock passed every buy filter today.' : 'Paused: market breadth is below 50%.'));
  const intraList = intraday.focusIsToday ? intraday.signals.filter(s => s.eligible === true).slice(0, 6) : [];
  const topIntra = card(intraday.focusIsToday ? 'Intraday signals today' : 'Today’s intraday watchlist', null,
    intraday.focusIsToday
      ? dataTable({ columns: [{ key: 'status', label: 'Status', render: (r) => badge(r.status, r.status === 'ACTIVE' ? 'info' : r.status === 'STOP HIT' ? 'sell' : '') }, { key: 'symbol', label: 'Stock', render: (r) => symCell(r.symbol) }, { key: 'side', label: '', render: (r) => sideBadge(r.side) }, { key: 'entry', label: 'Entry', num: true, render: (r) => fmt.inr(r.entry) }, { key: 'pnlPct', label: 'P&L', num: true, render: (r) => delta(r.pnlPct) }], rows: intraList, onRow: (r) => goStock(r.symbol), empty: 'No signals yet today.' })
      : dataTable({ columns: [{ key: 'grade', label: '', sortable: false, render: (r) => gradeBadge(r.grade, r.score) }, { key: 'symbol', label: 'Stock', render: (r) => symCell(r.symbol) }, { key: 'bias', label: 'Bias', render: (r) => badge(r.bias, r.bias === 'LONG' ? 'buy' : r.bias === 'SHORT' ? 'sell' : '') }, { key: 'longAbove', label: 'Buy above', num: true, render: (r) => fmt.inr(r.longAbove) }, { key: 'shortBelow', label: 'Sell below', num: true, render: (r) => fmt.inr(r.shortBelow) }], rows: intraday.watch.slice(0, 6), onRow: (r) => goStock(r.symbol) }));
  const tomRows = stocks.filter((s) => s.pN != null && !s.stale && !s.short).sort((a, z) => z.pN - a.pN).slice(0, 6);
  const topTom = card(`Strongest outlook · ${dateLabel(plan.tomorrow.date)}`, plan.tomorrow.provisional ? 'preliminary' : null, dataTable({
    columns: [{ key: 'pNr', label: 'Outlook', render: (s) => outlookBadge(s.pNr, s.pN) }, { key: 's', label: 'Stock', render: (s) => symCell(s.s) }, { key: 'ltp', label: 'Last', num: true, render: (s) => fmt.inr(s.ltp) }, { key: 'pN', label: 'P(beat mkt)', num: true, render: (s) => fmt.prob(s.pN) }],
    rows: tomRows, onRow: (s) => goStock(s.s),
  }));
  return h('div', null,
    pageHead('Market dashboard', dataLine(R)),
    h('div', { class: 'grid g-side' }, regimeCard, sessions),
    h('div', { class: 'section' }, tiles),
    h('div', { class: 'grid g2 section' }, breadthCard, sectorCard),
    h('div', { class: 'grid g3 section' }, topBuys, topIntra, topTom),
    h('div', { class: 'section' }, sectorIdxCard),
  );
}

// ---------------------------------------------------------------- today (intraday)
function pageToday(R) {
  const { plan, intraday, stocks, settings } = R;
  const st = plan.today.state;
  const intro = {
    UPCOMING: `Market opens at 09:15. Below: the session plan (key levels for today) and the model's outlook. Intraday signals start after 09:30 — during market hours this page refreshes automatically every ${state.settings?.autoRefreshMin || 5} minutes.`,
    LIVE: 'Market is live. Signals use completed 5-minute candles only (Yahoo data can lag a few minutes). Entries are at the next 5-minute open; every trade is squared off by 15:15.',
    CLOSED: "Today's session is over. Review today's signals and how the model's outlook played out.",
    AWAITING_DATA: "The session has closed; waiting for Yahoo to publish today's final daily candle. Run a full refresh after 15:40 IST.",
    MARKET_CLOSED: `No trading today (${dateLabel(plan.today.date)}). Showing the plan for the next session, ${dateLabel(plan.tomorrow.date)}.`,
  }[st] || '';
  const ni = intraday.nifty;
  const right = ni ? h('div', { class: 'tile', style: { minWidth: '220px' } }, h('div', { class: 'label' }, h('span', null, `NIFTY 50 · ${dateLabel(ni.date)} ${ni.time}`)), h('div', { class: 'value' }, fmt.num(ni.ltp)), h('div', { class: 'delta' }, delta(ni.chgPct))) : null;
  // signals
  let sig = intraday.signals;
  if (state.ui.todaySide !== 'all') sig = sig.filter((s) => (state.ui.todaySide === 'long' ? s.side === 1 : s.side === -1));
  if (state.ui.todayHideLosing) sig = sig.filter(s => s.eligible === true);
  const sigTitle = intraday.focusIsToday ? `Intraday signals · ${dateLabel(intraday.focus)}` : `Last session's signals · ${dateLabel(intraday.focus)} (review)`;
  const sigCard = card(sigTitle, `${intraday.analyzed} liquid stocks scanned · position size uses ${fmt.pctPlain(settings.riskPerTradePct, 1)} risk of ₹${fmt.int(settings.capital)} (≤ 5× intraday leverage)`,
    h('div', { class: 'toolbar' },
      segmented([['all', 'All'], ['long', 'Long'], ['short', 'Short']], state.ui.todaySide, (v) => { state.ui.todaySide = v; rerender(); }),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: state.ui.todayHideLosing, onchange: (e) => { state.ui.todayHideLosing = e.target.checked; rerender(); } }), 'Only setups that pass strategy and stock checks'),
      h('a', { href: '#/accuracy' }, 'Compare signal profitability'),
    ),
    dataTable({
      columns: [
        { key: 'status', label: 'Status', render: (r) => badge(r.status, r.status === 'ACTIVE' ? 'info' : r.status === 'PENDING' ? 'warn' : r.status === 'STOP HIT' ? 'sell' : '') },
        { key: 'score', label: 'Score', num: true, render: (r) => h('span', null, gradeBadge(r.grade, r.score), ' ', h('span', { class: 'num' }, r.score)) },
        { key: 'symbol', label: 'Stock', render: (r) => symCell(r.symbol, r.name) },
        { key: 'strategy', label: 'Setup', render: (r) => h('div', null, r.eligible ? sideBadge(r.side) : badge(r.side === 1 ? 'Research long' : 'Research short', 'ghost'), ' ', r.strategy, h('div', { class: 'small muted' }, statusBadge(r.stratStatus), ` · Stock check ${r.validated ? 'passed' : 'insufficient or negative'}`)) },
        { key: 'sigTime', label: 'Signal', render: (r) => r.sigTime },
        { key: 'entry', label: 'Entry', num: true, render: (r) => h('div', null, fmt.inr(r.entry), h('div', { class: 'small muted' }, r.entryTime ? `at ${r.entryTime}` : 'next 5-min open')) },
        { key: 'stop', label: 'Stop', num: true, render: (r) => h('div', null, fmt.inr(r.stop), h('div', { class: 'small muted' }, `risk ${fmt.pctPlain(r.riskPct, 2)}`)) },
        { key: 't1', label: '1R / 2R', num: true, sortable: false, title: 'Optional profit objectives. The tested rule holds to 15:15 unless stopped.', render: (r) => h('div', { class: 'small' }, `${fmt.inr(r.t1)} / ${fmt.inr(r.t2)}`) },
        { key: 'ltp', label: 'LTP / Exit', num: true, render: (r) => r.exit != null ? h('div', null, fmt.inr(r.exit), h('div', { class: 'small muted' }, `exit ${r.exitTime}`)) : fmt.inr(r.ltp) },
        { key: 'pnlPct', label: 'P&L', num: true, render: (r) => h('div', null, delta(r.pnlPct), h('div', { class: 'small muted' }, fmt.r(r.r))) },
        { key: 'rvol', label: 'Rel. vol', num: true, title: 'Volume so far vs the same time on the last 10 sessions', render: (r) => (r.rvol ? `${fmt.num(r.rvol, 1)}×` : '—') },
        { key: 'stats', label: 'This stock (60d)', sort: (r) => r.edgeR, render: (r) => statsTxt(r.stats) },
        { key: 'qty', label: 'Qty', num: true, sortable: false, render: (r) => qtyCell(r.entry, r.stop, state.settings, state.settings?.intradayLeverage || 5) },
      ],
      rows: sig, onRow: (r) => goStock(r.symbol), maxHeight: true,
      empty: state.ui.todayHideLosing ? 'No qualifying setups for this session and side. Clear the evidence filter to inspect research signals.' : 'No matching signals for this session and side.',
    }));
  // watchlist
  let watch = intraday.watch;
  if (state.ui.watchBias !== 'all') watch = watch.filter((w) => w.bias === state.ui.watchBias);
  const planDate = plan.today.state === 'CLOSED' ? plan.tomorrow.date : plan.today.state === 'MARKET_CLOSED' ? plan.tomorrow.date : plan.today.date;
  const watchCard = card(`Technical watch levels · ${dateLabel(planDate)}`, 'research only',
    h('p', { class: 'small muted' }, 'These reference levels use the previous session’s range and volatility. The trade plan shows entries that pass the profitability checks.'),
    h('div', { class: 'toolbar' }, segmented([['all', 'All'], ['LONG', 'Long bias'], ['SHORT', 'Short bias'], ['NEUTRAL', 'Neutral']], state.ui.watchBias, (v) => { state.ui.watchBias = v; rerender(); })),
    dataTable({
      columns: [
        { key: 'score', label: 'Score', num: true, render: (r) => h('span', null, gradeBadge(r.grade, r.score), ' ', r.score) },
        { key: 'symbol', label: 'Stock', render: (r) => symCell(r.symbol, r.name) },
        { key: 'bias', label: 'Bias', render: (r) => badge(r.bias, r.bias === 'LONG' ? 'buy' : r.bias === 'SHORT' ? 'sell' : '') },
        { key: 'close', label: 'Last close', num: true, render: (r) => fmt.inr(r.close) },
        { key: 'longAbove', label: 'Buy above · stop · obj.', num: true, sortable: false, render: (r) => h('div', { class: 'small' }, h('strong', null, fmt.inr(r.longAbove)), ` · ${fmt.inr(r.longStop)} · ${fmt.inr(r.longTarget)}`) },
        { key: 'shortBelow', label: 'Sell below · stop · obj.', num: true, sortable: false, render: (r) => h('div', { class: 'small' }, h('strong', null, fmt.inr(r.shortBelow)), ` · ${fmt.inr(r.shortStop)} · ${fmt.inr(r.shortTarget)}`) },
        { key: 'pivots', label: 'Pivot · R1 · S1', sortable: false, render: (r) => h('span', { class: 'small num' }, `${fmt.num(r.pivots.P)} · ${fmt.num(r.pivots.R1)} · ${fmt.num(r.pivots.S1)}`) },
        { key: 'cprRank', label: 'CPR', num: true, title: 'Central Pivot Range width vs the last 60 sessions (narrow = trend day more likely)', render: (r) => (r.narrowCpr ? badge('Narrow', 'info') : h('span', { class: 'muted' }, `${ordinal(r.cprRank * 100)} pct`)) },
        { key: 'patterns', label: 'Pattern', sortable: false, render: (r) => r.patterns.filter((p) => ['NR7', 'Inside Bar', 'Bullish Engulfing', 'Bearish Engulfing', 'Hammer', 'Shooting Star'].includes(p)).join(', ') || '—' },
        { key: 'atrPct', label: 'ATR %', num: true, render: (r) => fmt.pctPlain(r.atrPct, 2) },
        { key: 'pNextR', label: 'Outlook', render: (r) => outlookBadge(r.pNextR, r.pNext) },
        { key: 'qty', label: 'Qty (long)', num: true, sortable: false, render: (r) => qtyCell(r.longAbove, r.longStop, state.settings, state.settings?.intradayLeverage || 5) },
      ],
      rows: watch, onRow: (r) => goStock(r.symbol), maxHeight: true,
    }));
  // model outlook for today
  const outRows = stocks.filter((s) => s.pT != null && !s.stale && !s.short);
  const closed = st === 'CLOSED';
  const top = [...outRows].sort((a, z) => z.pT - a.pT).slice(0, 12);
  const bot = [...outRows].sort((a, z) => a.pT - z.pT).slice(0, 12);
  const avg = (arr) => arr.reduce((s, x) => s + (x.aT ?? 0), 0) / (arr.length || 1);
  const outCols = [
    { key: 'pTr', label: 'Outlook', render: (s) => outlookBadge(s.pTr, s.pT) },
    { key: 's', label: 'Stock', render: (s) => symCell(s.s) },
    { key: 'pT', label: 'P(beat mkt)', num: true, render: (s) => fmt.prob(s.pT) },
    { key: 'loT', label: 'Likely close range', num: true, sortable: false, title: '80% range from recent volatility', render: (s) => h('span', { class: 'small' }, `${fmt.num(s.loT)} – ${fmt.num(s.hiT)}`) },
    closed ? { key: 'aT', label: 'Actual today', num: true, render: (s) => delta(s.aT) } : { key: 'rl', label: 'Rating', render: (s) => s.rl },
  ];
  const outlookCard = plan.today.basis ? card(`Model outlook for today · ${dateLabel(plan.today.date)}`, `based on ${dateLabel(plan.today.basis)} close`,
    h('p', { class: 'small muted' }, "The model ranks stocks by their chance of beating the median stock of the universe. It is a ranking tool: tested on the last 252 sessions, its top 10% beat its bottom 10% by about ", fmt.pct(R.model.horizons.h1?.validation?.spreadPct, 2), ' per day on average — a small edge, best used together with a setup.'),
    closed ? h('div', { class: 'note', style: { marginBottom: '10px' } }, `Result today: top-12 picks averaged ${fmt.pct(avg(top))}, bottom-12 averaged ${fmt.pct(avg(bot))}.`) : null,
    h('div', { class: 'grid g2' },
      h('div', null, h('h4', { style: { marginBottom: '6px' } }, 'Most likely to outperform'), dataTable({ columns: outCols, rows: top, onRow: (s) => goStock(s.s) })),
      h('div', null, h('h4', { style: { marginBottom: '6px' } }, 'Most likely to underperform'), dataTable({ columns: outCols, rows: bot, sortDir: 'asc', onRow: (s) => goStock(s.s) })),
    )) : null;
  return h('div', null,
    pageHead(`Today · ${dateLabel(plan.today.date, true)}`, h('span', null, stateBadge(st), ' ', intro), right),
    h('div', { class: 'grid' }, sigCard, watchCard, outlookCard));
}

// ---------------------------------------------------------------- tomorrow
function pageTomorrow(R) {
  const { plan, stocks, model } = R;
  const t = plan.tomorrow;
  const v = model.horizons[t.horizon]?.validation;
  const rows = stocks.filter((s) => s.pN != null && !s.stale);
  const ranked = rows.filter((s) => !s.short); // limited history: model inputs incomplete
  const top = [...ranked].sort((a, z) => z.pN - a.pN).slice(0, 15);
  const bot = [...ranked].sort((a, z) => a.pN - z.pN).slice(0, 15);
  const pv = (s) => (t.horizon === 'h1' ? s.pv : s.pvLive);
  const cols = [
    { key: 'pNr', label: 'Outlook', render: (s) => outlookBadge(s.pNr, s.pN) },
    { key: 's', label: 'Stock', render: (s) => symCell(s.s, s.n) },
    { key: 'pN', label: 'P(beat mkt)', num: true, render: (s) => fmt.prob(s.pN) },
    { key: 'ltp', label: 'Last', num: true, render: (s) => fmt.inr(s.ltp) },
    { key: 'lo', label: 'Likely close (80%)', num: true, sortable: false, render: (s) => h('span', { class: 'small' }, `${fmt.num(s.lo)} – ${fmt.num(s.hi)}`) },
    { key: 'pv', label: 'Pivot · R1 · S1', sortable: false, render: (s) => (pv(s) ? h('span', { class: 'small num' }, `${fmt.num(pv(s).P)} · ${fmt.num(pv(s).R1)} · ${fmt.num(pv(s).S1)}`) : h('span', { class: 'small muted' }, 'after close')) },
    { key: 'sig', label: 'Setup', sortable: false, render: (s) => (s.sig.length ? badge('Swing BUY', 'buy') : s.exit ? badge('Exit alert', 'sell') : '') },
  ];
  const reliability = card(`How reliable is this outlook?`, `${t.horizon === 'h1' ? 'next-session' : 'two-sessions-ahead'} model, last 252 sessions out-of-sample`,
    v ? h('div', { class: 'tiles' },
      h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Top 10% picks (avg/day)'), h('div', { class: 'value' }, delta(v.topDecile?.avgRetPct, { dp: 3 }))),
      h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Bottom 10% picks (avg/day)'), h('div', { class: 'value' }, delta(v.bottomDecile?.avgRetPct, { dp: 3 }))),
      h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Spread & significance'), h('div', { class: 'value' }, `${fmt.pct(v.spreadPct, 3)}`), h('div', { class: 'small muted' }, `t-stat ${fmt.num(v.spreadT, 2)} ${Math.abs(v.spreadT) >= 2 ? '(statistically significant)' : '(not significant)'}`)),
      h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Days top beat bottom'), h('div', { class: 'value' }, fmt.pctPlain(v.topBeatsBottomPct, 0))),
    ) : h('div', { class: 'muted' }, 'No validation data.'),
    t.provisional ? h('div', { class: 'note warn', style: { marginTop: '10px' } }, `Preliminary: today's session is not finished, so this is a two-sessions-ahead forecast from ${dateLabel(t.basis)}'s close — the weakest horizon. The final next-session outlook (stronger) is produced after today's close (~15:40 IST).`) : null,
  );
  return h('div', null,
    pageHead(`Tomorrow · ${dateLabel(t.date, true)}`, `Outlook for the next session, based on the ${dateLabel(t.basis)} close${t.provisional ? ' (preliminary)' : ''}. Probabilities are the chance of beating the median NIFTY stock — use them to rank, not as certainties.`),
    reliability,
    h('div', { class: 'grid g2 section' },
      card('Most likely to outperform', null, dataTable({ columns: cols, rows: top, onRow: (s) => goStock(s.s) })),
      card('Most likely to underperform', 'avoid / exit candidates', dataTable({ columns: cols, rows: bot, sortDir: 'asc', onRow: (s) => goStock(s.s) }))),
    h('div', { class: 'section' }, card('All stocks', `${rows.length} stocks · click a column to sort`, dataTable({ columns: [...cols, { key: 'p5r', label: '5-day', render: (s) => outlookBadge(s.p5r, s.p5) }, { key: 'rt', label: 'Rating', num: true, render: (s) => s.rl }], rows, sortKey: 'pN', onRow: (s) => goStock(s.s), maxHeight: true }))),
  );
}

// ---------------------------------------------------------------- swing
function pageSwing(R) {
  const { swing, strategies } = R;
  const strat = Object.fromEntries(strategies.swing.map((s) => [s.key, s]));
  let buys = swing.buys;
  if (state.ui.swingValidatedOnly) buys = buys.filter((b) => b.validated);
  const buyCols = [
    { key: 'score', label: 'Score', num: true, render: (r) => h('span', null, gradeBadge(r.grade, r.score), ' ', r.score) },
    { key: 'symbol', label: 'Stock', render: (r) => symCell(r.symbol, r.name) },
    { key: 'strategy', label: 'Setup', render: (r) => h('div', null, r.strategy, h('div', { class: 'small' }, statusBadge(r.strategyStatus), r.validated ? badge('✔ validated on this stock', 'buy') : null,
      r.alreadyRunning ? badge(`already held via ${r.alreadyRunning.name} since ${dateLabel(r.alreadyRunning.entryDate)}`, 'warn', 'The tested rules are already in this stock through another setup — do not add a second position') : null)) },
    { key: 'entry', label: 'Entry plan', num: true, render: (r) => h('div', null, h('strong', null, fmt.inr(r.entry)), h('div', { class: 'small muted' }, r.entryType === 'stop' ? 'buy above (next session)' : `at next open · skip above ${fmt.inr(r.maxEntry)}`)) },
    { key: 'stop', label: 'Initial stop', num: true, render: (r) => h('div', null, fmt.inr(r.stop), h('div', { class: 'small muted' }, `risk ${fmt.pctPlain(r.riskPct, 1)}`)) },
    { key: 'trail', label: 'Exit rule', sortable: false, render: (r) => h('div', { class: 'small' }, 'Trail: close below Supertrend', h('div', { class: 'muted' }, `now ${fmt.inr(r.trail)} · objectives ${fmt.inr(r.t1)} / ${fmt.inr(r.t2)}`)) },
    { key: 'stats', label: 'This stock (5y)', sort: (r) => r.edgeR, render: (r) => statsTxt(r.stats) },
    { key: 'p5r', label: '5-day outlook', render: (r) => outlookBadge(r.p5r, r.p5) },
    { key: 'valCr', label: 'Avg value/day', num: true, render: (r) => fmt.cr(r.valCr) },
    { key: 'checks', label: 'Checks', sortable: false, render: (r) => swingChecksCell(r) },
    { key: 'qty', label: 'Qty', num: true, sortable: false, render: (r) => (r.protect ? h('div', null, h('strong', null, fmt.int(r.protect.qty)), h('div', { class: 'small muted' }, `${r.protect.riskPct}% risk · max loss ₹${fmt.int(r.protect.maxLoss)}`)) : qtyCell(r.entry, r.stop, state.settings, 1)) },
  ];
  const howTo = h('details', { class: 'small', style: { marginTop: '10px' } }, h('summary', null, 'How to trade these setups'),
    h('ul', { class: 'plain' },
      h('li', null, 'Entry: "buy above" setups need the price to trade above that level in the next session; "at next open" setups are bought at the opening price unless it gaps too far up.'),
      h('li', null, 'Place the initial stop-loss immediately. Quantity is sized so that hitting the stop costs about your chosen risk per trade (Settings).'),
      h('li', null, 'Exit when a daily candle closes below the Supertrend line (shown on the stock chart). The research behind these rules found trailing exits beat fixed targets; the 1R/2R objectives are only for partial profit-booking.'),
      h('li', null, 'Typical winners are held 3–5 weeks. About 30% of trades win, but winners are several times larger than losers — stick to the stop and expect strings of small losses.'),
    ));
  const running = dataTable({
    columns: [
      { key: 'symbol', label: 'Stock', render: (r) => symCell(r.symbol, r.name) },
      { key: 'strategy', label: 'Setup' },
      { key: 'entryDate', label: 'Entered', render: (r) => dateLabel(r.entryDate) },
      { key: 'entry', label: 'Entry', num: true, render: (r) => fmt.inr(r.entry) },
      { key: 'ltp', label: 'LTP', num: true, render: (r) => fmt.inr(r.ltp) },
      { key: 'pnlPct', label: 'P&L', num: true, render: (r) => delta(r.pnlPct) },
      { key: 'rNow', label: 'R', num: true, render: (r) => fmt.r(r.rNow) },
      { key: 'trail', label: 'Trailing stop', num: true, render: (r) => h('div', null, fmt.inr(Math.max(r.trail || 0, r.stop)), h('div', { class: 'small muted' }, r.trailOk ? 'Supertrend' : 'initial stop')) },
      { key: 'barsHeld', label: 'Days', num: true },
    ], rows: swing.running, sortKey: 'pnlPct', onRow: (r) => goStock(r.symbol), maxHeight: true, empty: 'No open positions under the tested rules.',
  });
  const exits = dataTable({
    columns: [
      { key: 'severity', label: 'Severity', num: true, render: (r) => badge(r.severity >= 3 ? 'High' : r.severity === 2 ? 'Medium' : 'Low', r.severity >= 3 ? 'sell' : r.severity === 2 ? 'warn' : '') },
      { key: 'symbol', label: 'Stock', render: (r) => symCell(r.symbol, r.name) },
      { key: 'flags', label: 'Why', sortable: false, render: (r) => h('div', { class: 'small', style: { whiteSpace: 'normal', maxWidth: '420px' } }, r.flags.join(' · ')) },
      { key: 'ltp', label: 'LTP', num: true, render: (r) => fmt.inr(r.ltp) },
      { key: 'chgPct', label: 'Chg', num: true, render: (r) => delta(r.chgPct) },
      { key: 'ratingScore', label: 'Rating', num: true, render: (r) => r.rating },
      { key: 'pTomR', label: 'Next session', render: (r) => outlookBadge(r.pTomR, r.pTom) },
      { key: 'fno', label: 'F&O', render: (r) => (r.fno ? badge('F&O', 'ghost', 'Shorting overnight is only possible via futures/options') : '') },
    ], rows: swing.exits, onRow: (r) => goStock(r.symbol), maxHeight: true, empty: 'No exit alerts.',
  });
  const rec = strategies.swing.filter((s) => s.recommended);
  return h('div', null,
    pageHead('Swing trades', `Positional trades held days to weeks (delivery). ${dataLine(R)}`),
    regimeNote(R),
    h('div', { class: 'section' }, card(`BUY setups for the next session (${buys.length})`, 'rules still working · no results during the hold · capital-protection size',
      h('div', { class: 'toolbar' }, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: state.ui.swingValidatedOnly, onchange: (e) => { state.ui.swingValidatedOnly = e.target.checked; rerender(); } }), 'Only setups that were profitable on this particular stock'),
        h('span', { class: 'small muted' }, rec.map((s) => `${s.name}: PF ${fmt.num(s.stats.pf)} (5y) / ${fmt.num(s.recent.pf)} (12m)${s.evidence ? (s.evidence.pass ? ' ✔ gives picks' : ` ✗ research only (${s.evidence.reasons.join('; ')})`) : ''}`).join(' · '))),
      dataTable({ columns: buyCols, rows: buys, sortKey: 'score', onRow: (r) => goStock(r.symbol), empty: R.market.regime.buySetupsActive ? (swing.research?.length ? `No pick passed every check for the next session. ${swing.research.length} setup${swing.research.length > 1 ? 's' : ''} fired but failed a hard check: see "Research only" below. No trade is better than a bad trade.` : 'No stock passed every filter for the next session. That is normal — quality setups are rare.') : 'Buy setups are paused while market breadth is below 50%.' }),
      howTo)),
    swingResearchCard(swing.research, card, goStock),
    h('div', { class: 'grid g2 section' },
      card(`Running trades (${swing.running.length})`, 'positions the tested rules would currently hold', running),
      card(`EXIT / AVOID alerts (${swing.exits.length})`, 'trend breaks and bearish signals', h('p', { class: 'small muted' }, "If you hold one of these, consider exiting or tightening the stop. Short-selling these signals lost money in testing, and cash-market shorts can't be carried overnight in India."), exits)),
    h('div', { class: 'section note' }, `Strategy rules and full backtests are in the `, h('a', { href: '#/lab' }, 'Strategy lab'), '.'),
  );
}

// ---------------------------------------------------------------- screener
function pageScreener(R) {
  const f = state.ui.screener;
  const sectors = [...new Set(R.stocks.map((s) => s.ind))].sort();
  let rows = R.stocks;
  if (f.q) { const q = f.q.toUpperCase(); rows = rows.filter((s) => s.s.includes(q) || (s.n || '').toUpperCase().includes(q)); }
  if (f.sector) rows = rows.filter((s) => s.ind === f.sector);
  if (f.rating) rows = rows.filter((s) => s.rl === f.rating);
  if (f.signal === 'buy') rows = rows.filter((s) => s.sig.length);
  if (f.signal === 'run') rows = rows.filter((s) => s.run.length);
  if (f.signal === 'exit') rows = rows.filter((s) => s.exit);
  if (f.signal === 'a200') rows = rows.filter((s) => s.a200);
  if (f.signal === 'leader') rows = rows.filter(s => !s.stale && s.research?.relative[1]?.nifty > 0 && s.research?.relative[1]?.sector > 0);
  if (f.signal === 'warnings') rows = rows.filter(s => s.research?.risks.length);
  if (f.outlook === 'top') rows = rows.filter((s) => s.pNr >= 0.9);
  if (f.outlook === 'bottom') rows = rows.filter((s) => s.pNr <= 0.1);
  const set = (k) => (e) => { state.ui.screener[k] = e.target.value; rerender(); };
  const cols = [
    { key: 's', label: 'Stock', render: (s) => symCell(s.s, s.n) },
    { key: 'ind', label: 'Sector', render: (s) => h('span', { class: 'small' }, s.ind) },
    { key: 'ltp', label: 'LTP', num: true, render: (s) => fmt.inr(s.ltp) },
    { key: 'chg', label: 'Chg', num: true, render: (s) => delta(s.chg) },
    { key: 'r5', label: '1W', num: true, render: (s) => delta(s.r5, { dp: 1, plain: true }) },
    { key: 'r20', label: '1M', num: true, render: (s) => delta(s.r20, { dp: 1, plain: true }) },
    { key: 'r60', label: '3M', num: true, render: (s) => delta(s.r60, { dp: 1, plain: true }) },
    { key: 'relative', label: '3M vs NIFTY', num: true, sort: s => s.research?.relative[1]?.nifty, render: s => delta(s.research?.relative[1]?.nifty, { suffix: ' pp' }) },
    { key: 'h52', label: 'vs 52w high', num: true, render: (s) => fmt.pct(s.h52, 1) },
    { key: 'rsi', label: 'RSI', num: true, render: (s) => fmt.num(s.rsi, 0) },
    { key: 'adx', label: 'ADX', num: true, render: (s) => fmt.num(s.adx, 0) },
    { key: 'vr', label: 'Vol×', num: true, render: (s) => (s.vr != null ? `${fmt.num(s.vr, 1)}×` : '—') },
    { key: 'val', label: 'Value/day', num: true, render: (s) => fmt.cr(s.val) },
    { key: 'rt', label: 'Rating', num: true, render: (s) => badge(s.rl, s.rt >= 15 ? 'buy' : s.rt <= -15 ? 'sell' : '') },
    { key: 'tr', label: 'Trend S/M/L', sortable: false, render: (s) => h('span', { class: 'small' }, [s.tr.short, s.tr.medium, s.tr.long].map((x) => (x === 'Up' ? '▲' : x === 'Down' ? '▼' : '■')).join(' ')) },
    { key: 'rs', label: 'RS rank', num: true, title: '20-day momentum rank in the universe (100 = strongest)', render: (s) => rsTxt(s.rs) },
    { key: 'pNr', label: 'Next session', render: (s) => outlookBadge(s.pNr, s.pN) },
    { key: 'p5r', label: '5-day', render: (s) => outlookBadge(s.p5r, s.p5) },
    { key: 'sig', label: 'Signals', sort: (s) => s.sig.length * 2 + s.run.length - (s.exit ? 1 : 0), render: (s) => h('span', null, s.sig.length ? badge('BUY setup', 'buy') : null, s.run.length ? badge('Running', 'info') : null, s.exit ? badge('Exit alert', 'sell') : null) },
  ];
  return h('div', null,
    pageHead('Screener', `${rows.length} of ${R.stocks.length} stocks · ${dataLine(R)}`),
    h('div', { class: 'card' },
      h('div', { class: 'toolbar' },
        h('input', { type: 'text', placeholder: 'Filter by symbol or name', value: f.q, oninput: (e) => { state.ui.screener.q = e.target.value; clearTimeout(pageScreener.t); pageScreener.t = setTimeout(() => { rerender(); const el = document.querySelector('.toolbar input[type=text]'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 250); } }),
        h('select', { onchange: set('sector'), 'aria-label': 'Sector' }, h('option', { value: '' }, 'All sectors'), sectors.map((s) => h('option', { value: s, selected: f.sector === s }, s))),
        h('select', { onchange: set('rating'), 'aria-label': 'Rating' }, h('option', { value: '' }, 'Any rating'), ['Strong Buy', 'Buy', 'Neutral', 'Sell', 'Strong Sell'].map((s) => h('option', { value: s, selected: f.rating === s }, s))),
        h('select', { onchange: set('signal'), 'aria-label': 'Signals' }, [['', 'Any signal'], ['buy', 'Has BUY setup'], ['run', 'Running trade'], ['exit', 'Exit alert'], ['a200', 'Above 200-EMA'], ['leader', 'Beating NIFTY and sector over 3M'], ['warnings', 'Has chart or turnover warning']].map(([v, l]) => h('option', { value: v, selected: f.signal === v }, l))),
        h('select', { onchange: set('outlook'), 'aria-label': 'Outlook' }, [['', 'Any outlook'], ['top', 'Next session: top 10%'], ['bottom', 'Next session: bottom 10%']].map(([v, l]) => h('option', { value: v, selected: f.outlook === v }, l))),
      ),
      dataTable({ columns: cols, rows, sortKey: 'rt', onRow: (s) => goStock(s.s), maxHeight: true })),
  );
}

// ---------------------------------------------------------------- strategy lab
function pageLab(R) {
  const tab = state.ui.labTab;
  const sw = R.strategies.swing, it = R.strategies.intraday;
  const statTable = (rows) => dataTable({
    columns: [
      { key: 'label', label: '' }, { key: 'n', label: 'Trades', num: true, render: (r) => fmt.int(r.s.n) },
      { key: 'win', label: 'Win rate', num: true, render: (r) => fmt.pctPlain(r.s.win) }, { key: 'pf', label: 'Profit factor', num: true, render: (r) => fmt.num(r.s.pf) },
      { key: 'exp', label: 'Avg / trade', num: true, render: (r) => delta(r.s.exp, { plain: true }) }, { key: 'avgR', label: 'Avg R', num: true, render: (r) => fmt.r(r.s.avgR) },
      { key: 't', label: 't-stat', num: true, render: (r) => fmt.num(r.s.t) }, { key: 'bars', label: 'Avg hold', num: true, render: (r) => `${fmt.num(r.s.bars, 1)} ${tab === 'swing' ? 'days' : 'bars'}` },
    ], rows, sortable: false,
  });
  const swingCards = sw.map((s) => card(`${s.name}`, `${s.side === 1 ? 'Buy' : 'Sell'} · ${s.family}`,
    h('div', { class: 'toolbar' }, s.recommended ? badge('✔ Used for trade calls', 'buy') : badge('✖ Research only — not recommended', 'sell'), statusBadge(s.status)),
    s.why ? h('div', { class: 'note bad', style: { marginBottom: '8px' } }, s.why) : null,
    h('p', { class: 'small' }, s.rule),
    statTable([{ label: 'All years (5y)', s: s.stats }, { label: 'Last 12 months', s: s.recent }]),
    h('h4', { style: { margin: '10px 0 4px' } }, 'Average return per trade by year (after costs)'),
    yearBars(s.byYear)));
  const intraCards = it.map((s) => card(s.name, `${s.side === 1 ? 'Long' : 'Short'} · ${s.family}`,
    h('div', { class: 'toolbar' }, statusBadge(s.status)),
    h('p', { class: 'small' }, s.rule),
    R.intraday.audit?.current[s.key] ? h('p', { class: 'small muted' },
      `Through the previous close: ${R.intraday.audit.current[s.key].days} active sessions. Average net return per active day across the latest ten: ${fmt.pct(R.intraday.audit.current[s.key].recent)}. Prior history-screen passes: ${R.intraday.audit.current[s.key].support.n} trades, averaging ${fmt.pct(R.intraday.audit.current[s.key].support.avg)}.`) : null,
    statTable([{ label: `Last ~60 sessions (${R.intraday.analyzed} stocks)`, s: s.stats || { n: 0 } }])));
  return h('div', null,
    pageHead('Strategy lab', `Every rule is backtested on ${R.universe.label} with realistic Indian costs (swing ${R.settings.swingCostPct}% / intraday ${R.settings.intradayCostPct}% round trip), entering on the bar after the signal, stop assumed hit first when stop and target share a bar.`),
    h('div', { class: 'note', style: { marginBottom: '12px' } }, 'Reading the numbers: win rate alone means little. Profit factor (gross wins ÷ gross losses) above 1.3 with a t-stat above 2 suggests a real edge; recent months can differ from the long-run average, so the 12-month row matters. Intraday data from free sources only covers ~60 sessions, so intraday results are indicative, not proven.'),
    h('div', { class: 'toolbar' }, segmented([['swing', `Swing (${sw.length})`], ['intraday', `Intraday (${it.length})`]], tab, (v) => { state.ui.labTab = v; rerender(); })),
    h('div', { class: 'grid g2' }, tab === 'swing' ? swingCards : intraCards));
}

// ---------------------------------------------------------------- accuracy
function pageAccuracy(R) {
  const hk = state.ui.accH;
  const m = R.model.horizons[hk];
  const v = m?.validation;
  const names = { h1: 'Next session', h2: 'Session after next', h5: 'Next 5 sessions' };
  const tile = (label, value, sub) => h('div', { class: 'tile' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), sub ? h('div', { class: 'small muted' }, sub) : null);
  const valid = v ? h('div', null,
    h('div', { class: 'tiles' },
      tile('Beat-median accuracy', fmt.pctPlain(v.accuracy, 2), fmt.int(v.n) + ' stock predictions across ' + v.days + ' sessions'),
      tile('Probability error', fmt.num(v.brier, 4), 'Brier score · a constant 50% forecast scores 0.2500'),
      tile('Top 10% picks', delta(v.topDecile?.avgRetPct, { dp: 3 }), `before costs per ${hk === 'h5' ? '5 days' : 'day'}`),
      tile('Bottom 10% picks', delta(v.bottomDecile?.avgRetPct, { dp: 3 }), 'avg return'),
      tile('Universe average', delta(v.universeAvgRetPct, { dp: 3 }), 'all stocks'),
      tile('Spread t-stat', fmt.num(v.spreadT, 2), Math.abs(v.spreadT) >= 2 ? 'statistically significant' : 'not significant'),
      tile('AUC (beat median)', fmt.num(v.auc, 3), '0.5 = coin flip'),
      tile('AUC (up vs down)', fmt.num(v.aucAbs, 3), 'absolute direction'),
    ),
    h('div', { class: 'grid g2 section' },
      card('Calibration', 'predicted vs observed, by decile', calibrationPlot(v.calib, { label: 'beat the median' }),
        h('p', { class: 'small muted' }, 'Points on the dashed diagonal mean the probabilities are honest: when the model says 53%, about 53% of those stocks beat the median.')),
      card('By decile (table view)', `${fmt.int(v.n)} predictions over ${v.days} sessions`, dataTable({
        columns: [
          { key: 'i', label: 'Decile', render: (r) => `${r.i}` }, { key: 'p', label: 'Predicted', num: true, render: (r) => fmt.prob(r.p) },
          { key: 'freq', label: 'Observed', num: true, render: (r) => fmt.prob(r.freq) }, { key: 'ret', label: 'Avg return', num: true, render: (r) => delta(r.ret, { dp: 3 }) },
          { key: 'n', label: 'Samples', num: true, render: (r) => fmt.int(r.n) },
        ], rows: v.calib.map((c, i) => ({ ...c, i: i + 1 })), sortKey: 'i', sortDir: 'asc',
      })))) : h('div', { class: 'muted' }, 'No validation data yet.');
  const sc = R.scorecard || [];
  const done = sc.filter((s) => !s.pending);
  const scTable = dataTable({
    columns: [
      { key: 'target', label: 'Session', render: (s) => dateLabel(s.target, true) },
      { key: 'horizon', label: 'Made', render: (s) => (s.pending ? badge('awaiting result', 'warn') : `from ${dateLabel(s.ref)}`) },
      { key: 'n', label: 'Stocks graded', num: true, render: s => s.pending ? '—' : s.frozen ? s.n + ' / ' + s.frozen : s.n },
      { key: 'accuracy', label: 'Beat-median accuracy', num: true, render: s => s.version === 'preopen-relative-v2' ? fmt.pctPlain(s.accuracy) : '—' },
      { key: 'brier', label: 'Brier score', num: true, render: s => s.version === 'preopen-relative-v2' ? fmt.num(s.brier, 4) : '—' },
      { key: 'top10RetPct', label: 'Top 10 picks', num: true, render: (s) => (s.pending ? '—' : delta(s.top10RetPct)) },
      { key: 'bottom10RetPct', label: 'Bottom 10', num: true, render: (s) => (s.pending ? '—' : delta(s.bottom10RetPct)) },
      { key: 'allRetPct', label: 'All stocks', num: true, render: (s) => (s.pending ? '—' : delta(s.allRetPct)) },
      { key: 'spread', label: 'Top − bottom', num: true, sort: (s) => (s.pending ? null : s.top10RetPct - s.bottom10RetPct), render: (s) => (s.pending ? '—' : delta(s.top10RetPct - s.bottom10RetPct)) },
    ], rows: sc, sortKey: 'target', empty: 'The live record starts with the first saved prediction. Keep the app running (or refresh once a day) to build it.',
  });
  const wins = done.filter((s) => s.top10RetPct > s.bottom10RetPct).length;
  const J = R.journal || { days: [], totals: null };
  const jt = J.totals;
  const journalCard = card('Session replay journal', 'paper outcomes for setups eligible under each saved scan’s rules',
    jt ? h('div', { class: 'tiles', style: { marginBottom: '10px' } },
      h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Trades'), h('div', { class: 'value' }, fmt.int(jt.trades)), h('div', { class: 'small muted' }, `${jt.sessions} sessions`)),
      h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Win rate'), h('div', { class: 'value' }, fmt.pctPlain((jt.wins / jt.trades) * 100, 0))),
      h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Net result'), h('div', { class: 'value' }, fmt.r(jt.netR)), h('div', { class: 'small muted' }, 'sum of R (1R = planned risk)')),
      h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Avg per trade'), h('div', { class: 'value' }, delta(jt.avgPct)), h('div', { class: 'small muted' }, 'after costs')),
    ) : h('p', { class: 'muted' }, 'No completed eligible paper trades in the saved sessions.'),
    dataTable({
      columns: [
        { key: 'date', label: 'Session', render: (d) => h('span', null, dateLabel(d.date, true), d.final ? '' : h('span', { class: 'muted small' }, ' (in progress)')) },
        { key: 'trades', label: 'Trades', num: true }, { key: 'wins', label: 'Won', num: true },
        { key: 'netR', label: 'Net R', num: true, render: (d) => (d.trades ? fmt.r(d.netR) : '—') },
        { key: 'avgPct', label: 'Avg / trade', num: true, render: (d) => delta(d.avgPct) },
        { key: 'best', label: 'Best / worst', num: true, sortable: false, render: (d) => (d.trades ? h('span', { class: 'small' }, `${fmt.pct(d.best)} / ${fmt.pct(d.worst)}`) : '—') },
      ], rows: J.days, sortKey: 'date', empty: 'The journal fills in as sessions are traded.',
    }));
  return h('div', null,
    pageHead('Prediction accuracy', 'Out-of-sample validation (walk-forward, the model never saw these days) plus a live record of predictions frozen before each session.'),
    R.closeVerification ? card('NSE closing-price check', dateLabel(R.closeVerification.date, true),
      h('p', null, R.closeVerification.available ?
        R.closeVerification.matched + ' of ' + R.closeVerification.compared + ' comparable closing prices agree to the paisa. ' +
        (R.closeVerification.total - R.closeVerification.compared) + ' stocks have no comparable price.' :
        'The official daily closing-price file is unavailable.'),
      h('p', {class:'small muted'}, 'A new trade requires a matching NSE EQ close for the forecast basis.')) : null,
    profitabilityCard(R.intraday.audit, R.intraday.stockStats),
    h('div', { class: 'section' }, accountsCard(J)),
    h('div', { class: 'section' }, observedCard(J)),
    h('div', { class: 'toolbar' }, segmented(Object.entries(names), hk, (x) => { state.ui.accH = x; rerender(); })),
    card(`${names[hk]} · walk-forward test on the last 252 sessions`, `trained on ${fmt.int(m?.trainRows)} samples`, valid),
    h('div', { class: 'section' }, card('Live track record', done.length ? `top 10 beat bottom 10 on ${wins} of ${done.length} sessions` : null,
      h('p', { class: 'small muted' }, 'Only rankings saved before the session open qualify. Accuracy counts correct calls on beating the median close-to-close return among graded stocks. Brier score measures probability error. Lower is better and a constant 50% forecast scores 0.2500. Basket returns are before trading costs.'),
      scTable)),
    h('div', { class: 'section' }, journalCard),
    h('div', { class: 'section' }, card('What drives the model', `${names[hk]} · top weights (standardised)`, dataTable({
      columns: [{ key: 'label', label: 'Feature' }, { key: 'w', label: 'Weight', num: true, render: (c) => h('span', { class: c.w > 0 ? 'pos' : 'neg' }, `${c.w > 0 ? '▲ +' : '▼ '}${fmt.num(c.w, 3)}`) }],
      rows: (m?.coefs || []).slice(0, 14), sortable: false,
    }))),
  );
}

// ---------------------------------------------------------------- settings
/** Public link (Cloudflare tunnel) + password for phones / other devices. */
async function remoteAccessCard() {
  const { body: ra } = await getJSON('/api/remote');
  const msg = h('span', { class: 'small', role: 'status' });
  const pw = h('input', { type: 'password', placeholder: 'New password (min 8 characters)', autocomplete: 'new-password', style: { width: '260px' } });
  const save = async () => {
    try {
      await getJSON('/api/remote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
      msg.className = 'small pos';
      msg.textContent = 'Password saved. Other devices can now sign in (all earlier sign-ins were logged out).';
    } catch (e) { msg.className = 'small neg'; msg.textContent = e.message; }
    pw.value = '';
  };
  return card('Remote access (phone & other devices)', 'free link to this PC',
    ra.url
      ? h('p', null, 'Public link: ', h('a', { href: ra.url, target: '_blank', rel: 'noopener' }, ra.url), h('span', { class: 'muted small' }, ra.permanent ? ' — permanent: it stays the same after restarts. Bookmark it on your phone.' : ' — it changes when the PC restarts; the current one is always in OneDrive\\Documents\\STOCK-SCANNER-LINK.txt.'))
      : h('p', { class: 'muted' }, 'The public link is not up yet (the tunnel starts at log-on). It will appear here and in OneDrive\\Documents\\STOCK-SCANNER-LINK.txt.'),
    ra.remote
      ? h('p', null, 'You are signed in from another device. ', h('a', { href: '/logout' }, 'Sign out'), h('span', { class: 'muted small' }, ' · the password can only be changed on the PC.'))
      : h('div', null,
        h('p', { class: ra.hasPassword ? 'small muted' : 'note warn' }, ra.hasPassword
          ? 'A password is set. Other devices must sign in with it; this PC never needs it.'
          : 'Set a password before using the public link — until then other devices only see a "no password set" page.'),
        h('div', { class: 'toolbar' }, pw, h('button', { class: 'btn btn-primary', type: 'button', onclick: save }, ra.hasPassword ? 'Change password' : 'Set password'), msg)),
    h('p', { class: 'small muted' }, 'The app still runs on this PC: it must be on and awake for the link to work. Free cloud hosts cannot run it — a full scan of ~2,400 stocks needs 1–2 GB of memory, a permanent data cache and an always-on scheduler.'));
}

async function pageSettings() {
  const { body } = await getJSON('/api/settings');
  const s = body.settings;
  const field = (key, label, hint, input) => h('div', { style: { display: 'grid', gridTemplateColumns: '260px 220px 1fr', gap: '12px', alignItems: 'center', padding: '8px 0', borderBottom: '1px solid var(--grid)' } },
    h('label', { for: `f-${key}` }, label), input, h('span', { class: 'small muted' }, hint));
  const num = (key, step = 'any') => h('input', { type: 'number', id: `f-${key}`, name: key, value: s[key], step });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const TEXT = new Set(['universe', 'blockedSymbols']);
    const patch = Object.fromEntries([...fd.entries()].filter(([k]) => k !== 'allowShort').map(([k, v]) => [k, TEXT.has(k) ? v : Number(v)]));
    patch.allowShort = !!e.target.elements.allowShort?.checked;
    const { body: res } = await getJSON('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    msg.textContent = res.rescan ? 'Saved. A full refresh has started with the new settings.' : 'Saved.';
    poll();
  } },
  field('universe', 'Stock universe', 'Bigger universes take longer to scan. NIFTY 500 is a good balance of coverage and liquidity.',
    h('select', { id: 'f-universe', name: 'universe' }, body.universes.map((u) => h('option', { value: u.key, selected: u.key === s.universe }, u.label)))),
  field('capital', 'Trading capital (₹)', 'Used for position sizing only.', num('capital', '1000')),
  field('riskPerTradePct', 'Risk per trade (%)', 'Loss if the stop is hit. 0.5–1% is common.', num('riskPerTradePct', '0.1')),
  field('swingCostPct', 'Swing round-trip cost (%)', 'Delivery: STT 0.1% each side + exchange/SEBI/stamp/GST/DP + slippage ≈ 0.35%.', num('swingCostPct', '0.01')),
  field('intradayCostPct', 'Intraday round-trip cost (%)', 'MIS: brokerage + 0.025% STT (sell) + charges + slippage ≈ 0.15%.', num('intradayCostPct', '0.01')),
  field('minPrice', 'Minimum price (₹)', 'Ignore very low-priced stocks.', num('minPrice', '1')),
  field('swingMinValueCr', 'Swing: min avg traded value (₹ Cr/day)', 'Liquidity filter for swing setups.', num('swingMinValueCr', '0.5')),
  field('intradayMinValueCr', 'Intraday: min avg traded value (₹ Cr/day)', 'Intraday needs deep liquidity.', num('intradayMinValueCr', '1')),
  field('intradayCount', 'Intraday: number of stocks', 'Most liquid names that get 5-minute data.', num('intradayCount', '10')),
  field('maxDailyLossInr', 'Daily loss limit (₹)', '0 = 3 × your max loss per trade. Once the day\'s trades could lose this much at their stops, new ENTER NOW ideas are BLOCKED.', num('maxDailyLossInr', '100')),
  field('maxTradesPerDay', 'Max intraday trades per day', 'Further ENTER NOW ideas are BLOCKED once this many have been suggested and entered today.', num('maxTradesPerDay', '1')),
  field('allowShort', 'Allow intraday short selling', 'Off = every SHORT SELL entry is BLOCKED. Intraday (MIS) only; check your broker allows it.', h('input', { type: 'checkbox', id: 'f-allowShort', name: 'allowShort', checked: s.allowShort !== false })),
  field('blockedSymbols', 'Never trade these stocks', 'Comma-separated NSE symbols, e.g. YESBANK, IDEA. Their entries are BLOCKED.', h('input', { type: 'text', id: 'f-blockedSymbols', name: 'blockedSymbols', value: s.blockedSymbols || '', placeholder: 'e.g. YESBANK, IDEA' })),
  field('intradayLeverage', 'Intraday leverage cap (×)', 'Brokers allow up to 5× (MIS) on liquid stocks; some allow less. Quantity is still sized by your risk %.', num('intradayLeverage', '1')),
  field('autoRefreshMin', 'Auto-refresh during market hours (min)', '0 turns it off. Full refresh runs every 30 minutes and after the close.', num('autoRefreshMin', '1')),
  field('historyYears', 'History for backtests (years)', '5 years gives more trades per stock.', num('historyYears', '1')),
  h('div', { style: { marginTop: '14px', display: 'flex', gap: '12px', alignItems: 'center' } }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save settings')));
  const msg = h('span', { class: 'muted', role: 'status' });
  form.lastElementChild.appendChild(msg);
  const cb = document.documentElement.dataset.candles === 'cb';
  return h('div', null,
    pageHead('Settings', `Data folder: ${state.status?.dataDir || ''}`),
    await remoteAccessCard(),
    h('div', { class: 'section' }, card('Scanner', null, form)),
    h('div', { class: 'section' }, card('Display', null,
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: cb, onchange: (e) => { const on = e.target.checked; if (on) document.documentElement.dataset.candles = 'cb'; else delete document.documentElement.dataset.candles; localStorage.setItem('iss-candles', on ? 'cb' : ''); } }), 'Colour-blind friendly up/down colours (blue up, red down)'))),
  );
}

// ---------------------------------------------------------------- boot
function initTheme() {
  const c = localStorage.getItem('iss-candles');
  if (c) document.documentElement.dataset.candles = c;
  $('#btnTheme').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('iss-theme', next);
    lastRouteKey = null;
    render(true);
  });
}
$('#btnScan').addEventListener('click', () => triggerScan('full'));
$('#btnIntraday').addEventListener('click', () => triggerScan('intraday'));
$('#searchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#searchInput').value.trim().toUpperCase();
  if (v) { goStock(v); $('#searchInput').value = ''; }
});
$('#searchInput').addEventListener('change', (e) => {
  const v = e.target.value.trim().toUpperCase();
  if (state.results?.stocks.some((s) => s.s === v)) { goStock(v); e.target.value = ''; }
});
window.addEventListener('hashchange', () => render(false));
document.addEventListener('scroll', hideTip, { passive: true });
initTheme();
updateClock();
setInterval(updateClock, 1000);
poll();
