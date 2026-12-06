// Stock page: trade plan, interactive chart, analysis, levels, backtests, model outlook.
import { h, fmt, delta, dateLabel, istTime, outlookBadge, badge, gradeBadge, sideBadge, statusBadge, dataTable, qtyCell, segmented } from './util.js';
import { priceChart, equityChart, colors } from './charts.js';
import { stockAssessments } from './signal-view.js';
import { timeMachinePanel } from './timemachine-panel.js';
import { deepPanel } from './deep-panel.js';

let charts = [];
const view = { tf: 'daily', ema: true, st: true, bb: false, strat: null };
let detailController;
export function destroyCharts() {
  detailController?.abort();
  charts.forEach((c) => { try { c.destroy(); } catch { /* already gone */ } });
  charts = [];
}
const card = (title, hint, ...body) => h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, title), hint ? h('span', { class: 'hint' }, hint) : null), ...body);
const lvl = (t, v, sub) => h('div', { class: 'level' }, h('div', { class: 't' }, t), h('div', { class: 'v' }, v), sub ? h('div', { class: 't' }, sub) : null);

function filingsPanel(symbol, signal) {
  const content = h('div', { 'aria-live':'polite' }, 'Checking exchange disclosures…');
  const section = card('Company filings and event risk', 'NSE equity filings', content);
  const query = '?symbol=' + encodeURIComponent(symbol) + '&tabIndex=equity';
  function group(title, source, kind, empty) {
    return h('div', null, h('h3', null, title),
      source.available && source.rows.length ? h('ul', null, source.rows.map(r => h('li', null,
        h('strong', null, dateLabel(r.date) + ' · ' + (r.subject || 'Company disclosure')), h('p', null, r.text),
        r.url ? h('a', {href:r.url, target:'_blank', rel:'noopener noreferrer'}, 'Original filing') : null))) :
        h('p', null, source.available ? empty : 'Exchange feed unavailable. Coverage is unknown.'),
      h('a', {href:'https://www.nseindia.com/companies-listing/corporate-filings-' + kind + query,
        target:'_blank', rel:'noopener noreferrer'}, 'Check the NSE register'));
  }
  fetch('/api/stock/filings?symbol=' + encodeURIComponent(symbol), {signal}).then(async res => {
    if (!res.ok) throw new Error();
    const data = await res.json();
    if (signal.aborted) return;
    content.replaceChildren(h('p',{class:'small muted'}, 'Checked ' + istTime(data.checkedAt) +
      '. Scheduled results and other decisions can move the price through a stop. Event dates and filing text come from NSE.'),
      group('Upcoming board meetings', data.meetings, 'board-meetings', 'The returned feed lists no upcoming meeting.'),
      group('Latest company announcements', data.announcements, 'announcements', 'The returned feed contains no announcements.'));
  }).catch(() => { if (!signal.aborted) content.textContent = 'Disclosures could not be loaded.'; });
  return section;
}

export async function renderStock(app, symbol, R, state) {
  destroyCharts();
  detailController = new AbortController();
  const { signal } = detailController;
  app.replaceChildren(h('div', { class: 'empty-state' }, `Loading ${symbol}…`));
  let d;
  try {
    const res = await fetch(`/api/stock?symbol=${encodeURIComponent(symbol)}`, { signal });
    d = await res.json();
    if (signal.aborted) return;
    if (!res.ok) throw new Error(d.message || `HTTP ${res.status}`);
  } catch (e) {
    if (signal.aborted) return;
    app.replaceChildren(h('div', { class: 'card' }, h('h2', null, symbol), h('p', null, e.message), h('a', { href: '#/screener' }, '← Back to the screener')));
    return;
  }
  const row = d.row || {};
  const an = d.analysis;
  const settings = state.settings;
  const research = row.research;
  const chartReview = research ? card('Chart and risk review', 'Last completed daily candle · ' + dateLabel(research.asOf, true),
    h('div', { class: 'levels-grid' },
      lvl('20-session structure', research.structure, 'Close against the preceding 20-session range'),
      lvl('Volume vs previous 20 sessions', research.volume == null ? '—' : fmt.num(research.volume) + '×'),
      lvl('Weekly close', fmt.inr(research.weekly.close), dateLabel(research.weekly.date)),
      lvl('50-week / 200-week average', fmt.inr(research.weekly.sma50) + ' / ' + fmt.inr(research.weekly.sma200)),
      lvl('Next range high / low', fmt.inr(research.upper) + ' / ' + fmt.inr(research.lower), 'Chart reference levels')),
    h('h3', null, 'Relative strength'),
    dataTable({ sortable: false, rows: research.relative.map((r, i) => ({ ...r, sessions: [20, 60, 250][i] })), columns: [
      { key: 'sessions', label: 'Sessions', num: true }, { key: 'stock', label: 'Stock return', num: true, render: r => delta(r.stock) },
      { key: 'nifty', label: 'vs NIFTY 50', num: true, render: r => delta(r.nifty, { suffix: ' pp' }) },
      { key: 'sector', label: research.sector ? 'vs ' + research.sector : 'Sector proxy unavailable', num: true, render: r => delta(r.sector, { suffix: ' pp' }) },
    ] }),
    h('p', { class: 'small muted' }, 'Differences are in percentage points using the same start and end dates. Missing prices or an unmatched sector appear as a dash.'),
    h('h3', null, 'Downside checks'),
    research.risks.length ? h('ul', null, research.risks.map(risk => h('li', null, risk))) : h('p', null, 'No measured chart or turnover warning triggered.'),
    h('p', { class: 'small muted' }, 'These checks use cached market prices and volume. Promoter pledges, auditor reports, debt and regulatory filings require separate verification.'))
    : card('Chart and risk review', null, h('p', { class: 'muted' }, 'A full scan is needed to calculate the weekly and benchmark comparisons.'));
  const ltp = d.live?.price ?? an.last.c;
  const chg = d.live ? (d.live.price / an.last.c - 1) * 100 : an.last.chgPct;
  if (!view.strat || !d.strategies.some((s) => s.key === view.strat)) {
    view.strat = (d.swingSignals[0]?.key) || (d.running[0]?.key) || 'BRK_L';
  }

  // ---------------- header
  const head = h('div', { class: 'stock-head' },
    h('div', null,
      h('div', { class: 'small muted' }, h('a', { href: '#/screener' }, '← Screener'), ` · ${d.industry || ''}`),
      h('h1', null, `${d.symbol} `, h('span', { class: 'muted', style: { fontWeight: 400, fontSize: '16px' } }, d.name)),
      h('div', { class: 'toolbar', style: { marginTop: '6px' } },
        badge(an.rating.label, an.rating.score >= 15 ? 'buy' : an.rating.score <= -15 ? 'sell' : '', `${an.rating.buys} bullish / ${an.rating.sells} bearish / ${an.rating.neutral} neutral indicator votes`),
        badge(`Trend ${an.trend.short} / ${an.trend.medium} / ${an.trend.long}`, '', 'short / medium / long-term trend'),
        d.fno ? badge('F&O', 'ghost', 'Has stock futures & options') : null,
        row.stale ? badge('Data stale', 'warn') : null)),
    h('div', { style: { textAlign: 'right' } },
      h('div', { class: 'price num' }, fmt.inr(ltp)),
      h('div', null, delta(chg), h('span', { class: 'muted small' }, d.live ? ' · live' : ` · close ${dateLabel(an.lastDate)}`)),
      h('div', { class: 'toolbar', style: { justifyContent: 'flex-end', marginTop: '6px' } },
        h('span', { class: 'small muted' }, 'Today'), outlookBadge(row.pTr, row.pT),
        h('span', { class: 'small muted' }, dateLabel(R.plan.tomorrow.date)), outlookBadge(row.pNr, row.pN),
        h('span', { class: 'small muted' }, '5-day'), outlookBadge(row.p5r, row.p5))),
  );

  // ---------------- trade plan
  const plans = [];
  for (const s of d.swingSignals) {
    plans.push(h('section', { class: 'card plan-card buy' },
      h('div', { class: 'card-head' }, h('h2', null, 'Swing strategy setup · next session'), h('span', null, gradeBadge(s.grade, s.score), ' ', statusBadge(s.strategyStatus))),
      h('p', null, h('strong', null, s.strategy), ` — ${s.entryType === 'stop' ? `buy only if price trades above ${fmt.inr(s.entry)}` : `buy at the next open (skip if it opens above ${fmt.inr(s.maxEntry)})`}.`),
      h('div', { class: 'levels-grid' },
        lvl('Entry', fmt.inr(s.entry)), lvl('Initial stop', fmt.inr(s.stop), `risk ${fmt.pctPlain(s.riskPct, 1)}`),
        lvl('Trailing exit', 'Close < Supertrend', `now ${fmt.inr(s.trail)}`), lvl('Objectives', `${fmt.inr(s.t1)} / ${fmt.inr(s.t2)}`, '1R / 2R (optional)'),
        lvl('Quantity', qtyCell(s.entry, s.stop, settings, 1), `risk ${fmt.pctPlain(settings.riskPerTradePct, 1)} of capital`),
        lvl('This setup on this stock', s.stats.n ? `${s.stats.n} trades · PF ${fmt.num(s.stats.pf)}` : 'no past trades', s.stats.n ? `win ${fmt.pctPlain(s.stats.win, 0)} · avg ${fmt.pct(s.stats.exp)}` : 'relies on the universe-wide record')),
    ));
  }
  for (const r of d.running) {
    plans.push(card(`Running trade · ${r.strategy}`, `since ${dateLabel(r.entryDate)}`,
      h('div', { class: 'levels-grid' }, lvl('Entry', fmt.inr(r.entry)), lvl('Now', fmt.inr(r.ltp), fmt.pct(r.pnlPct)), lvl('R multiple', fmt.r(r.rNow)),
        lvl('Exit if close below', fmt.inr(Math.max(r.trail || 0, r.stop)), r.trailOk ? 'Supertrend' : 'initial stop'), lvl('Days held', String(r.barsHeld)))));
  }
  if (d.exitAlert) {
    plans.push(h('section', { class: 'card plan-card exit' }, h('div', { class: 'card-head' }, h('h2', null, 'EXIT / AVOID alert')),
      h('ul', { class: 'plain' }, d.exitAlert.flags.map((f) => h('li', null, f))),
      h('p', { class: 'small muted' }, 'If you hold this stock, consider exiting or tightening your stop. Short-selling these signals was unprofitable in testing.')));
  }
  const intraSig = d.intraday?.signals || [];
  if (intraSig.length) {
    plans.push(card(`Intraday · ${dateLabel(d.intraday.focus)}`, null, dataTable({
      columns: [
        { key: 'status', label: 'Status', render: (s) => badge(s.status, s.status === 'ACTIVE' ? 'info' : s.status === 'STOP HIT' ? 'sell' : '') },
        { key: 'strategy', label: 'Setup', render: (s) => h('span', null, sideBadge(s.side), ' ', s.strategy) },
        { key: 'sigTime', label: 'Signal' }, { key: 'entry', label: 'Entry', num: true, render: (s) => fmt.inr(s.entry) },
        { key: 'stop', label: 'Stop', num: true, render: (s) => fmt.inr(s.stop) }, { key: 'pnlPct', label: 'P&L', num: true, render: (s) => delta(s.pnlPct) },
        { key: 'qty', label: 'Qty', num: true, sortable: false, render: (s) => qtyCell(s.entry, s.stop, settings, settings?.intradayLeverage || 5) },
      ], rows: intraSig,
    })));
  }
  if (!plans.length) {
    plans.push(card('No active setup', null, h('p', { class: 'muted' }, 'None of the tested strategies has a signal on this stock right now. Use the levels below for planning, and check back after the next refresh.')));
  }

  // ---------------- chart
  const chartBox = h('div', { class: 'chart-wrap' });
  const eqBox = h('div', { class: 'chart-wrap' });
  const tradesBox = h('div');
  const stratSel = h('select', { 'aria-label': 'Show trades of strategy', onchange: (e) => { view.strat = e.target.value; drawChart(); drawBacktest(); } },
    d.strategies.map((s) => h('option', { value: s.key, selected: s.key === view.strat }, `${s.name}${s.recommended ? '' : ' (research only)'}`)));
  const toggles = h('div', { class: 'toolbar' },
    segmented([['daily', 'Daily'], ['intraday', '5-min']], view.tf, (v) => { view.tf = v; rebuildToolbar(); drawChart(); }),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: view.ema, onchange: (e) => { view.ema = e.target.checked; drawChart(); } }), 'EMAs'),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: view.st, onchange: (e) => { view.st = e.target.checked; drawChart(); } }), 'Supertrend'),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: view.bb, onchange: (e) => { view.bb = e.target.checked; drawChart(); } }), 'Bollinger'),
    h('span', { class: 'small muted' }, 'Trades:'), stratSel);
  const tbWrap = h('div', null, toggles);
  function rebuildToolbar() { tbWrap.replaceChildren(toggles); toggles.firstElementChild.replaceWith(segmented([['daily', 'Daily'], ['intraday', '5-min']], view.tf, (v) => { view.tf = v; rebuildToolbar(); drawChart(); })); }

  function drawChart() {
    charts.filter((c) => c.kind === 'price').forEach((c) => c.destroy());
    charts = charts.filter((c) => c.kind !== 'price');
    const c = colors();
    if (view.tf === 'intraday') {
      if (!d.intraday) { chartBox.replaceChildren(h('div', { class: 'empty-state' }, '5-minute data is only fetched for the most liquid stocks (see Settings → Intraday: number of stocks).')); return; }
      const iv = d.intraday;
      const markers = [];
      for (const s of iv.signals) {
        const t = (hm) => Date.parse(`${iv.focus}T${hm}:00Z`) / 1000;
        if (s.entryTime) markers.push({ time: t(s.entryTime), position: s.side === 1 ? 'belowBar' : 'aboveBar', shape: s.side === 1 ? 'arrowUp' : 'arrowDown', color: s.eligible ? (s.side === 1 ? c.up : c.down) : c.muted, text: s.eligible ? (s.side === 1 ? 'Buy' : 'Short') : 'Research' });
        if (s.exitTime) markers.push({ time: t(s.exitTime), position: s.side === 1 ? 'aboveBar' : 'belowBar', shape: 'circle', color: c.muted, text: 'Exit' });
      }
      markers.sort((a, b) => a.time - b.time);
      const ch = priceChart(chartBox, {
        candles: iv.candles,
        lines: [{ label: 'VWAP', color: c.s3, data: iv.vwap }, { label: 'EMA 9', color: c.s1, data: iv.ema9 }, { label: 'EMA 21', color: c.s2, data: iv.ema21 }],
      }, { markers, height: 460, intraday: true });
      charts.push({ ...ch, kind: 'price' });
      return;
    }
    const s = d.series;
    const lines = [];
    if (view.ema) lines.push({ label: 'EMA 20', color: c.s1, data: s.ema20 }, { label: 'EMA 50', color: c.s2, data: s.ema50 }, { label: 'EMA 200', color: c.s7, data: s.ema200 });
    if (view.bb) lines.push({ label: 'BB upper', color: c.muted, data: s.bbUpper, width: 1 }, { label: 'BB lower', color: c.muted, data: s.bbLower, width: 1 });
    const strat = d.strategies.find((x) => x.key === view.strat);
    const markers = [];
    if (strat) {
      for (const t of strat.trades) {
        if (t.entryDate < d.firstTime) continue;
        const long = strat.side === 1;
        markers.push({ time: t.entryDate, position: long ? 'belowBar' : 'aboveBar', shape: long ? 'arrowUp' : 'arrowDown', color: long ? c.up : c.down, text: long ? 'B' : 'S' });
        markers.push({ time: t.exitDate, position: long ? 'aboveBar' : 'belowBar', shape: 'circle', color: t.retPct >= 0 ? c.up : c.down, text: `${t.retPct >= 0 ? '+' : ''}${t.retPct.toFixed(1)}%` });
      }
      if (strat.open && strat.open.entryDate >= d.firstTime) markers.push({ time: strat.open.entryDate, position: 'belowBar', shape: 'arrowUp', color: c.up, text: 'Open' });
    }
    markers.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    const priceLines = [];
    const sig = d.swingSignals[0];
    if (sig) {
      priceLines.push({ price: sig.entry, color: c.s1, title: 'Entry', solid: true }, { price: sig.stop, color: c.down, title: 'Stop' });
    } else if (d.running[0]) {
      priceLines.push({ price: d.running[0].entry, color: c.s1, title: 'Entry', solid: true }, { price: Math.max(d.running[0].trail || 0, d.running[0].stop), color: c.down, title: 'Trail' });
    }
    const ch = priceChart(chartBox, {
      candles: s.candles, lines, supertrend: view.st ? s.supertrend : null, rsi: s.rsi,
      macd: { line: s.macd, signal: s.macdSignal, hist: s.macdHist },
    }, { markers, priceLines, height: 620 });
    charts.push({ ...ch, kind: 'price' });
  }

  function drawBacktest() {
    charts.filter((c) => c.kind === 'eq').forEach((c) => c.destroy());
    charts = charts.filter((c) => c.kind !== 'eq');
    const strat = d.strategies.find((x) => x.key === view.strat);
    if (!strat || !strat.trades.length) { eqBox.replaceChildren(h('div', { class: 'empty-state' }, 'No trades for this strategy on this stock.')); tradesBox.replaceChildren(); return; }
    const ch = equityChart(eqBox, strat.equity, 200);
    charts.push({ ...ch, kind: 'eq' });
    tradesBox.replaceChildren(dataTable({
      columns: [
        { key: 'entryDate', label: 'Entry', render: (t) => dateLabel(t.entryDate, true) }, { key: 'entry', label: 'Price', num: true, render: (t) => fmt.inr(t.entry) },
        { key: 'exitDate', label: 'Exit', render: (t) => dateLabel(t.exitDate, true) }, { key: 'exit', label: 'Price', num: true, render: (t) => fmt.inr(t.exit) },
        { key: 'reason', label: 'Why', render: (t) => ({ stop: 'Stop', target: 'Target', rule: 'Trailing exit', time: 'Time limit', eod: 'End of day' }[t.reason] || t.reason) },
        { key: 'bars', label: 'Days', num: true }, { key: 'retPct', label: 'Return', num: true, render: (t) => delta(t.retPct) }, { key: 'r', label: 'R', num: true, render: (t) => fmt.r(t.r) },
      ], rows: strat.trades, sortKey: 'entryDate', maxHeight: true,
    }));
  }

  // ---------------- analysis, levels, rating, model
  const pv = an.levels.pivots;
  const levelsCard = card('Key levels', `for the session after ${dateLabel(an.lastDate)}`,
    h('div', { class: 'levels-grid' },
      lvl('R2', fmt.num(pv.R2)), lvl('R1', fmt.num(pv.R1)), lvl('Pivot', fmt.num(pv.P)), lvl('S1', fmt.num(pv.S1)), lvl('S2', fmt.num(pv.S2)),
      lvl('CPR (top–bottom)', `${fmt.num(pv.TC)} – ${fmt.num(pv.BC)}`, `${fmt.num(pv.cprWidthPct, 2)}% wide${an.levels.cprRank <= 0.25 ? ' · narrow' : ''}`),
      lvl('Prev. high / low', `${fmt.num(an.levels.pdh)} / ${fmt.num(an.levels.pdl)}`),
      lvl('52-week range', `${fmt.num(an.ind.lo52)} – ${fmt.num(an.ind.hi52)}`)),
    h('h4', { style: { margin: '12px 0 6px' } }, 'Support & resistance (swing pivots, last ~150 sessions)'),
    h('div', { class: 'levels-grid' },
      an.levels.resistances.map((r) => lvl('Resistance', fmt.num(r.price), `${r.touches} touch${r.touches > 1 ? 'es' : ''}`)),
      an.levels.supports.map((r) => lvl('Support', fmt.num(r.price), `${r.touches} touch${r.touches > 1 ? 'es' : ''}`))));
  const ratingCard = card('Technical rating', `${an.rating.label} (${an.rating.score > 0 ? '+' : ''}${an.rating.score})`, dataTable({
    columns: [
      { key: 'name', label: 'Indicator' }, { key: 'value', label: 'Value', num: true, render: (v) => fmt.num(v.value) },
      { key: 'vote', label: 'Vote', render: (v) => (v.vote > 0 ? badge('▲ Bullish', 'buy') : v.vote < 0 ? badge('▼ Bearish', 'sell') : badge('■ Neutral')) },
      { key: 'note', label: 'Reading' },
    ], rows: an.rating.votes, sortable: false,
  }));
  const drv = (row.drv || []);
  const modelCard = card('Model outlook', 'probability of beating the median stock', h('dl', { class: 'kv' },
    h('dt', null, `Today (${dateLabel(R.plan.today.date)})`), h('dd', null, row.pT != null ? `${fmt.prob(row.pT)} · ` : '— ', outlookBadge(row.pTr, row.pT), row.aT != null ? h('span', null, ' · actual ', delta(row.aT)) : null),
    h('dt', null, `Next session (${dateLabel(R.plan.tomorrow.date)})`), h('dd', null, `${fmt.prob(row.pN)} · `, outlookBadge(row.pNr, row.pN), R.plan.tomorrow.provisional ? ' (preliminary)' : ''),
    h('dt', null, 'Likely close range'), h('dd', null, `${fmt.inr(row.lo)} – ${fmt.inr(row.hi)} (80%)`),
    h('dt', null, 'Next 5 sessions'), h('dd', null, `${fmt.prob(row.p5)} · `, outlookBadge(row.p5r, row.p5))),
    drv.length ? h('div', { class: 'section' }, h('h4', null, 'Biggest drivers of the next-session outlook'),
      h('ul', { class: 'plain drivers' }, drv.map((x) => h('li', null, h('span', null, x.label), h('span', { class: x.effect === 'up' ? 'pos' : 'neg' }, x.effect === 'up' ? '▲ raises' : '▼ lowers'))))) : null,
    h('p', { class: 'small muted', style: { marginTop: '8px' } }, 'A small statistical edge for ranking stocks — not a certainty. See the Accuracy page for how it has performed.'));
  const narrativeCard = card('Chart analysis', `as of ${dateLabel(an.lastDate)} close`, h('ul', { class: 'plain' }, d.narrative.map((t) => h('li', null, t))),
    an.patterns.length ? h('div', { class: 'toolbar', style: { marginTop: '8px' } }, an.patterns.map((p) => badge(p.name, p.bias === 'bullish' ? 'buy' : p.bias === 'bearish' ? 'sell' : '', p.note))) : null);
  const btTable = dataTable({
    columns: [
      { key: 'name', label: 'Strategy', render: (s) => h('span', null, s.name, s.recommended ? null : h('span', { class: 'small muted' }, ' (research only)')) },
      { key: 'n', label: 'Trades', num: true, sort: (s) => s.stats.n || 0, render: (s) => fmt.int(s.stats.n || 0) },
      { key: 'win', label: 'Win', num: true, sort: (s) => s.stats.winRate, render: (s) => fmt.pctPlain(s.stats.winRate) },
      { key: 'pf', label: 'PF', num: true, sort: (s) => s.stats.pf, render: (s) => fmt.num(s.stats.pf) },
      { key: 'exp', label: 'Avg/trade', num: true, sort: (s) => s.stats.expectancy, render: (s) => delta(s.stats.expectancy, { plain: true }) },
      { key: 'dd', label: 'Max DD', num: true, sort: (s) => s.stats.maxDD, render: (s) => fmt.pctPlain(s.stats.maxDD) },
      { key: 'open', label: 'Now', sortable: false, render: (s) => (s.open ? badge('In trade', 'info') : s.newSignal ? badge('New signal', 'buy') : '') },
    ], rows: d.strategies, sortable: false, onRow: (s) => { view.strat = s.key; stratSel.value = s.key; drawChart(); drawBacktest(); },
  });
  const intraStats = d.intraday?.stats ? dataTable({
    columns: [{ key: 'k', label: 'Intraday setup' }, { key: 'n', label: 'Trades', num: true }, { key: 'win', label: 'Win', num: true, render: (r) => fmt.pctPlain(r.win) }, { key: 'pf', label: 'PF', num: true, render: (r) => fmt.num(r.pf) }, { key: 'exp', label: 'Avg/trade', num: true, render: (r) => delta(r.exp, { plain: true }) }],
    rows: Object.entries(d.intraday.stats).map(([k, s]) => ({ k, ...s, n: s.n || 0 })), sortable: false,
  }) : h('p', { class: 'muted' }, 'Not in the intraday universe (5-minute data is fetched for the most liquid stocks only).');

  app.replaceChildren(h('div', null,
    head,
    stockAssessments(R, row, d.series),
    h('div', { class: 'section' }, chartReview),
    R.simulatedAt ? null : h('div', { class: 'section' }, deepPanel(symbol, card)),
    R.simulatedAt ? null : h('div', { class: 'section' }, timeMachinePanel(symbol, R, row, card)),
    R.simulatedAt ? null : h('div', {class:'section'}, filingsPanel(symbol, signal)),
    h('div', { class: 'grid g2 section' }, ...plans),
    h('div', { class: 'section' }, card('Chart', 'scroll to zoom · drag to pan · click a backtest row to show its trades', tbWrap, chartBox)),
    h('div', { class: 'grid g-side section' }, narrativeCard, modelCard),
    h('div', { class: 'grid g2 section' }, levelsCard, ratingCard),
    h('div', { class: 'section' }, card('Backtests on this stock', `after ${R.settings.swingCostPct}% costs per round trip · 5 years`, btTable,
      h('h4', { style: { margin: '12px 0 4px' } }, 'Cumulative return of the selected strategy (sum of trade %)'), eqBox, h('div', { class: 'section' }, tradesBox))),
    h('div', { class: 'section' }, card('Intraday track record (all saved sessions, up to ~2 years)', null, intraStats)),
  ));
  drawChart();
  drawBacktest();
}
