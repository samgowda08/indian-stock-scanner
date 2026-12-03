import { assess, comparableSessions, definitions } from './signal-analysis.js';
import { direction } from './session-outcomes.js';
import { h, fmt, dateLabel, badge, symCell, dataTable, segmented } from './util.js';

const priority = ['Immediately sell', 'Must buy', 'Buy', 'Sell', 'Hold', 'Unavailable'];
const palette = { 'Immediately sell': 'sell', Sell: 'warn', Buy: 'buy', 'Must buy': 'buy', Hold: 'ghost' };
const tag = a => badge(a.label, palette[a.label], definitions[a.label]);
const titles = { today: 'Today', tomorrow: 'Next session' };
function directionalRecord(sample) {
  const v = sample?.validation;
  if (!v || v.tested < 20) return 'Too few earlier forecasts to assess directional accuracy.';
  return 'Across ' + v.tested + ' historical forecasts made using only earlier outcomes, the rise estimate scored ' +
    fmt.num(v.brier, 3) + ' versus ' + fmt.num(v.baseline, 3) + ' for this stock’s overall rise rate. Lower Brier scores indicate smaller probability errors.';
}
const rate = (sample, count) => sample?.n >= 20 && Number.isFinite(count) ? fmt.prob(count / sample.n) : '—';
function probabilityColumns() {
  const column = (key, label, numerator) => ({ key, label, num: true, render: row => rate(row.sample, row.sample && numerator(row.sample)) });
  return [
    column('up', 'Rise', s => s.up), column('down', 'Fall', s => s.down), column('flat', 'Flat', s => s.flat),
    column('loss', 'Net loss', s => s.losses),
    ...[2,5,10].map(v => column('target' + v, 'Net >' + v + '%', s => s.targets[v])),
    { key: 'matches', label: 'Matches', num: true, render: row => fmt.int(row.sample?.n) },
  ];
}
function method(cost) {
  return 'Rise, fall and flat compare the session close with its open. Net outcomes assume buying at the open, selling at the close and paying ' +
    fmt.pctPlain(cost, 2) + ' in round-trip costs. Rates count earlier sessions for this stock with similar trend and momentum. At least 20 matches are required.';
}

// The app clock dispatches an update only at a boundary that changes the displayed assessment.
function setNextBoundary(node, results) {
  if (results.simulatedAt) return;
  const tp = results.tradePlan;
  const today = results.plan.today.date;
  const boundaries = [Date.parse(today + 'T09:15:00+05:30'), Date.parse(today + 'T00:00:00+05:30') + 86400000];
  if (tp?.state === 'LIVE' || tp?.state === 'CLOSING' || tp?.state === 'OPENING') {
    boundaries.push(Date.parse(results.generatedAt) + (6 - (tp.delayMin ?? 6)) * 60000);
    for (const s of tp.enter) {
      boundaries.push(Date.parse(today + 'T' + s.validUntil + ':00+05:30'), Date.parse(today + 'T' + s.entryTime + ':00+05:30'));
    }
  }
  const future = boundaries.filter(time => time > Date.now());
  if (future.length) node.dataset.signalBoundary = Math.min(...future);
  else delete node.dataset.signalBoundary;
}

function record(stats) {
  if (!stats?.n) return 'No completed trade sample for this signal.';
  return [fmt.int(stats.n) + ' completed trades on this stock', fmt.pctPlain(stats.win) + ' won',
    'average net return ' + fmt.pct(stats.exp), 'profit factor ' + (stats.pf === 99 ? 'unbounded or capped' : fmt.num(stats.pf))].join(' · ');
}
function validation(results, horizon, prob) {
  if (!Number.isFinite(prob)) return '';
  const v = results.model?.horizons?.[results.plan[horizon].horizon]?.validation;
  const key = prob >= .60 ? 'strongUp' : prob >= .55 ? 'up' : prob >= .45 ? 'neutral' : prob >= .40 ? 'down' : 'strongDown';
  const band = v?.bands?.[key];
  return band?.n ? 'In walk-forward testing, ' + fmt.pctPlain(band.upRate) + ' of ' + fmt.int(band.n) +
    ' stock forecasts in this probability band beat the median. Their average return before costs was ' + fmt.pct(band.avgRetPct) + '.' : '';
}
function sessionType(r, horizon) {
  const s = r.plan[horizon];
  if (s.state === 'CLOSED') return 'Completed session · model estimate reconstructed at scan time';
  if (s.state === 'MARKET_CLOSED') return 'Non-trading day';
  if (s.provisional) return 'Preliminary · refresh after the final close';
  return 'Forecast based on the ' + dateLabel(s.basis) + ' close';
}
export function glossary() {
  const terms = {
    ...definitions,
    'Beat the median': 'Finish with a higher return than the middle stock in the scanned universe. This can happen even when the price falls.',
    'Win rate': 'Percentage of completed simulated trades with a positive return after the configured costs.',
    'Profit factor': 'Gross gains divided by the absolute value of gross losses across tested trades. Above 1 means gains exceeded losses in that sample.',
    'Stop / skip above': 'The stop is the planned protective exit. The skip price is the highest permitted entry. Gaps can produce a worse fill.',
    'EMA / Supertrend': 'An exponential moving average gives recent prices more weight. Supertrend uses price and volatility to track trend direction and trailing exits.',
    'RSI / ATR': 'The relative strength index measures recent upward versus downward momentum on a 0–100 scale. Average true range measures typical price movement, including gaps.',
    'Walk-forward test': 'The model trains on earlier dates and is checked on later sessions. Stocks on the same day can move together, so the observations are correlated.',
  };
  return h('details', { class: 'signal-glossary' }, h('summary', null, 'Signal definitions and trading terms'),
    h('dl', null, Object.entries(terms).map(([term, meaning]) => [h('dt', null, term), h('dd', null, meaning)])));
}
function historyNote(series, session, cost) {
  const sample = comparableSessions(series, session, cost);
  if (!sample) return null;
  return h('details', { class: 'signal-glossary' }, h('summary', null, 'How this stock behaved in comparable sessions'),
    h('p', null, 'Matched earlier closes ' + sample.trend + ' the 50-day EMA with RSI ' + sample.momentum + '. Measured a hypothetical long from open to close ' +
      (session.horizon === 'h2' ? 'two sessions later' : 'the next session') + ', after ' + fmt.pctPlain(cost,2) + ' round-trip costs.'),
    sample.n < 20 ? h('p', null, 'Only ' + sample.n + ' matches. At least 20 are required to display rates.') :
      h('p', null, sample.wins + ' of ' + sample.n + ' matched sessions made money (' + fmt.pctPlain(100 * sample.wins / sample.n) +
        '). Across all ' + sample.total + ' eligible observations the rate was ' + fmt.pctPlain(100 * sample.allWins / sample.total) +
        '. Average net return ' + fmt.pct(sample.mean) + '. Lower tenth percentile ' + fmt.pct(sample.low) + '.'),
    h('p', { class: 'small muted' }, 'This historical comparison assumes open and close fills. The signal strategy uses its own entry and stop rules.'));
}

function sessionTrades(results, stock) {
  const tp = results.tradePlan;
  if (tp?.today !== results.plan.today.date) return null;
  const trades = tp.done.filter(s => s.symbol === stock.s && s.suggested &&
    ['STOP HIT','DAY-END EXIT'].includes(s.status)).slice()
    .sort((a,b) => (a.entryTime || '').localeCompare(b.entryTime || ''));
  if (!trades.length) return null;
  return h('details', { class: 'signal-glossary' }, h('summary', null, 'Completed intraday signals (' + trades.length + ')'),
    h('ul', { class: 'plain' }, trades.map(s => h('li', null,
      (s.side === 1 ? 'Buy' : 'Short sell') + ' · ' + s.setup + ' · ' + (s.entryTime || 'entry') + ' at ' + fmt.inr(s.entry) +
      ' · ' + (s.status === 'STOP HIT' ? 'stop hit' : 'day-end exit') + (s.exitTime ? ' at ' + s.exitTime : '') + '. ' +
      (Number.isFinite(s.pnlPct) ? 'Net model return ' + fmt.pct(s.pnlPct) + '.' : 'Final fill unavailable.')))));
}
export function stockAssessments(results, stock, series) {
  const section = h('section', { class: 'card section' }, h('h2', null, 'Signal analysis'),
    h('div', { class: 'signal-pair' }, Object.entries(titles).map(([key, title]) => {
      const a = assess(results, stock, key);
      const sample = results.plan.dataLag || stock.stale ? null : stock.outcomes?.[key] ?? comparableSessions(series, results.plan[key], results.settings.intradayCostPct);
      return h('article', null, h('h3', null, title + ' · ' + dateLabel(a.date)), h('p', { class: 'small muted' }, sessionType(results, key)),
        h('h4', null, 'Open-to-close forecast · ' + direction(sample)),
        dataTable({ rows: [{ sample }], columns: probabilityColumns(), sortable: false }),
        h('p', { class: 'small muted' }, method(results.settings.intradayCostPct)),
        h('p', { class: 'small' }, directionalRecord(sample)),
        tag(a), a.review ? ' · session review' : '', h('p', null, a.reason), h('p', null, a.condition),
        Number.isFinite(a.prob) ? h('p', null, h('strong', null, fmt.prob(a.prob)), ' estimated chance of beating the median.') : null,
        h('p', { class: 'small' }, validation(results, key, a.prob)),
        a.stats ? h('p', { class: 'small' }, record(a.stats)) : null,
        a.broad?.n ? h('p', { class: 'small' }, a.broadPeriod + ' · ' + fmt.int(a.broad.n) + ' completed trades · ' +
          fmt.pctPlain(a.broad.win) + ' won · average net return ' + fmt.pct(a.broad.exp) + '.') : null,
        Number.isFinite(a.riskPct) ? h('p', { class: 'small' }, 'The planned stop is ' + fmt.pctPlain(a.riskPct,2) +
          ' below the reference entry. A gap through it can increase the loss.') : null,
        key === 'today' ? sessionTrades(results, stock) : null,
        historyNote(series, results.plan[key], results.settings.intradayCostPct));
    })), glossary());
  setNextBoundary(section, results);
  section.addEventListener('refresh-signals', () => section.replaceWith(stockAssessments(results, stock, series)));
  return section;
}

export function signalBoard(results, ui) {
  const state = ui.signals ||= { horizon: ['CLOSED', 'MARKET_CLOSED'].includes(results.plan.today.state) ? 'tomorrow' : 'today', filter: '', query: '', page: 0 };
  const header = h('div', { class: 'selection-controls' });
  const body = h('div');
  const query = h('input', { type: 'search', placeholder: 'Find a stock', 'aria-label': 'Find a stock in signals', value: state.query });
  const filter = h('select', { 'aria-label': 'Filter signal' }, h('option', { value: '' }, 'All signals'),
    priority.map(v => h('option', { value: v, selected: v === state.filter }, v)));
  const sort = h('select', { 'aria-label': 'Rank forecasts' }, [['signal','Signal priority'],['up','Highest rise frequency'],
    ['down','Highest fall frequency'],['2','Highest net >2% frequency'],['5','Highest net >5% frequency'],['10','Highest net >10% frequency']]
    .map(([value,label]) => h('option', { value, selected: value === (state.sort || 'signal') }, label)));
  let rows;
  function calculate() {
    const metric = s => {
      if (!s || s.n < 20) return -1;
      return (s[state.sort] ?? s.targets[state.sort]) / s.n;
    };
    rows = results.stocks.map(stock => ({ stock, sample: results.plan.dataLag || stock.stale ? null : stock.outcomes?.[state.horizon], ...assess(results, stock, state.horizon) }))
      .sort((a,b) => (state.sort && state.sort !== 'signal' ? metric(b.sample) - metric(a.sample) : 0) ||
        priority.indexOf(a.label) - priority.indexOf(b.label) || b.score - a.score || a.stock.s.localeCompare(b.stock.s));
    header.replaceChildren(h('h2', null, 'Stock price forecasts'), segmented(Object.entries(titles).map(([key, title]) =>
      [key, title + ' · ' + dateLabel(results.plan[key].date)]), state.horizon, next => {
        state.horizon = next; state.page = 0; calculate();
      }));
    draw();
  }
  function draw() {
    const needle = state.query.trim().toUpperCase();
    const filtered = rows.filter(r => (!state.filter || r.label === state.filter) &&
      (!needle || (r.stock.s + ' ' + r.stock.n).toUpperCase().includes(needle)));
    const pages = Math.max(1, Math.ceil(filtered.length / 25));
    state.page = Math.min(state.page, pages - 1);
    body.replaceChildren(h('p', { class: 'small muted' }, sessionType(results, state.horizon) + ' · select a stock for supporting evidence'),
      dataTable({ rows: filtered.slice(state.page * 25, state.page * 25 + 25), empty: 'No stocks match these filters.', sortable: false,
        columns: [
          { key: 'stock', label: 'Stock', render: r => symCell(r.stock.s, r.stock.n) },
          { key: 'direction', label: 'Direction', render: r => direction(r.sample) },
          ...probabilityColumns(),
          { key: 'label', label: 'Strategy signal', render: r => h('div', null, tag(r), r.review ? h('div', { class: 'small muted' }, 'Review') : null) },
        ] }),
      h('div', { class: 'signal-pager' }, h('span', { role: 'status' }, fmt.int(filtered.length) + ' stocks · Page ' + (state.page + 1) + ' of ' + pages),
        h('button', { class: 'btn', disabled: !state.page, onclick: () => { state.page--; draw(); } }, 'Previous'),
        h('button', { class: 'btn', disabled: state.page + 1 >= pages, onclick: () => { state.page++; draw(); } }, 'Next')));
  }
  query.addEventListener('input', () => { state.query = query.value; state.page = 0; draw(); });
  filter.addEventListener('change', () => { state.filter = filter.value; state.page = 0; draw(); });
  sort.addEventListener('change', () => { state.sort = sort.value; state.page = 0; calculate(); });
  const section = h('section', { class: 'card selection-panel' }, header,
    h('p', null, method(results.settings.intradayCostPct)), h('div', { class: 'note warn' },
      h('strong', null, 'Zero-loss requirement: no trade. '), 'Every equity order carries loss risk. Even zero losses in a historical sample cannot establish a guaranteed return.'),
    h('div', { class: 'toolbar' }, filter, sort, query), body, glossary());
  setNextBoundary(section, results);
  section.addEventListener('refresh-signals', () => { calculate(); setNextBoundary(section, results); });
  calculate();
  return section;
}
