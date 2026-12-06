// Two research pages, separate from everything else:
//  "Track record": the paper results of every order the Orders page has shown.
//  "R&D lab": new strategies tested honestly (walk-forward, year by year, vs random entries).
import { h, fmt, badge, dataTable } from './util.js';

const head = (title, sub) => h('div', { class: 'page-head' }, h('div', null, h('h1', null, title), h('div', { class: 'sub' }, sub)));
const tile = (label, value, sub) => h('div', { class: 'tile' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), sub ? h('div', { class: 'small muted' }, sub) : null);
const card = (title, hint, ...body) => h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, title), hint ? h('span', { class: 'hint' }, hint) : null), ...body);

// ------------------------------------------------------------------ Track record
export function trackPage() {
  const root = h('div', { id: 'track-page' }, head('Track record of the Orders page', 'Every order the Orders page has shown, followed on real prices exactly as its steps say. Paper only: nothing is traded.'),
    h('p', { class: 'muted' }, 'Loading…'));
  fetch('/api/track').then((r) => r.json()).then((d) => root.replaceChildren(root.firstChild, renderTrack(d))).catch((e) => root.replaceChildren(root.firstChild, h('div', { class: 'note bad' }, e.message)));
  return root;
}

function renderTrack({ orders, summary: s }) {
  const status = (o) => {
    if (o.status === 'closed') return badge(`${o.r >= 0 ? '+' : ''}${fmt.num(o.r, 2)}R`, o.r > 0 ? 'buy' : 'sell');
    if (o.status === 'open') return badge(`open ${o.markR >= 0 ? '+' : ''}${fmt.num(o.markR, 2)}R`, 'info');
    if (o.status === 'not filled') return badge('not filled', 'ghost');
    return badge('waiting', 'ghost');
  };
  return h('div', null,
    h('div', { class: `note ${s.ready ? 'good' : 'warn'}` }, h('strong', null, s.verdict),
      h('div', { class: 'small' }, 'Real money only after at least 30 closed orders over 4+ weeks with a positive average and profit factor ≥ 1.2, and then only at the same small size.')),
    h('div', { class: 'rnd-tiles section' },
      tile('Orders recorded', fmt.int(s.recorded), `${s.filled} filled · ${s.notFilled} not filled · ${s.open} open · ${s.waiting} waiting`),
      tile('Closed', fmt.int(s.closed), s.winRate != null ? `${fmt.num(s.winRate, 1)}% winners` : 'none yet'),
      tile('Average per order', s.avgR != null ? fmt.r(s.avgR) : '—', s.pf != null ? `profit factor ${fmt.num(s.pf, 2)}` : 'after costs'),
      tile('Paper P&L', `₹${fmt.int(s.pnl)}`, `worst drawdown ₹${fmt.int(s.maxDrawdown)} · ${fmt.num(s.weeks, 1)} weeks`)),
    card('Every order', 'newest first', dataTable({
      columns: [
        { key: 'status', label: 'Result', render: status },
        { key: 'symbol', label: 'Stock', render: (o) => h('a', { class: 'sym', href: `#/stock/${encodeURIComponent(o.symbol)}` }, o.symbol) },
        { key: 'kind', label: 'Type', render: (o) => `${o.kind} ${o.side === 1 ? 'BUY' : 'SELL'}` },
        { key: 'session', label: 'Session', render: (o) => o.session },
        { key: 'entry', label: 'Entry', num: true, render: (o) => fmt.inr(o.fill ?? o.entry) },
        { key: 'stop', label: 'Stop', num: true, render: (o) => fmt.inr(o.stop) },
        { key: 'exit', label: 'Exit', num: true, render: (o) => (o.exit != null ? h('span', null, fmt.inr(o.exit), h('div', { class: 'small muted' }, `${o.exitDate} · ${o.reason}`)) : o.reason ? h('span', { class: 'small muted' }, o.reason) : '—') },
        { key: 'qty', label: 'Qty', num: true },
        { key: 'pnl', label: 'P&L', num: true, render: (o) => (o.pnl != null ? `₹${fmt.int(o.pnl)}` : '—') },
      ], rows: orders, sortable: false, empty: 'No orders recorded yet. Every order shown on the Orders page is recorded automatically after each scan.',
    })),
    h('p', { class: 'small muted section' }, 'Rules: swing orders fill only if day 1 trades up to the trigger without opening above it; on the fill day only the stop can hit; later days check the stop before the 2R target; after 1R a close below the 20-day EMA exits at the next open; otherwise day 15. Intraday orders fill at the next candle within the limit, stop first, square-off 15:15. Round-trip costs from Settings are deducted.'));
}

// ------------------------------------------------------------------ R&D lab
export function rndPage() {
  const body = h('div', null, h('p', { class: 'muted' }, 'Loading…'));
  const root = h('div', { id: 'rnd-page' }, head('R&D lab: new strategies, tested honestly', 'Ideas from the India trading-skills pack, tested on 5 years of NSE data with Indian costs. Nothing here changes the Orders page.'), body);
  const load = () => fetch('/api/rnd').then((r) => r.json()).then((d) => {
    body.replaceChildren(renderLab(d, run));
    if (d.job.running) setTimeout(load, 2000);
  }).catch((e) => body.replaceChildren(h('div', { class: 'note bad' }, e.message)));
  const run = () => fetch('/api/rnd/run', { method: 'POST' }).then(() => setTimeout(load, 500));
  load();
  return root;
}

function renderLab({ job, report }, run) {
  const btn = h('button', { class: 'btn btn-primary', type: 'button', disabled: job.running, onclick: run }, job.running ? `Running… ${Math.round(job.frac * 100)}% · ${job.msg}` : report ? 'Run the lab again' : 'Run the lab');
  const top = h('div', { class: 'toolbar' }, btn, h('span', { class: 'small muted' }, report ? `Last run ${new Date(report.ranAt).toLocaleString('en-IN')} · ${report.stocks} liquid stocks · ${report.period.from} to ${report.period.to} · costs ${report.costPct}% per round trip` : 'Takes about a minute.'), job.error ? h('span', { class: 'lv-stop small' }, ` ${job.error}`) : null);
  if (!report) return h('div', null, top);
  const R = report.rules;
  const rules = h('details', { class: 'small' }, h('summary', null, 'What a strategy must pass (all of it)'), h('ul', { class: 'plain' },
    h('li', null, `Walk-forward: rules fixed in advance; trades after ${report.period.split} (the last 40%) are out-of-sample and must stand on their own.`),
    h('li', null, `Out-of-sample: at least ${R.minOosTrades} trades on ${R.minOosStocks}+ stocks, ≥ ${R.minOosAvgR}R per trade after costs, profit factor ≥ ${R.minOosPf}, t-statistic ≥ ${R.minOosT} (not luck).`),
    h('li', null, `Beats random entries (same stocks, same exits, same stop distance) by ≥ ${R.minEdgeOverRandomR}R: otherwise the "edge" is just the market going up.`),
    h('li', null, `In-sample also positive; ≥ ${R.minPositiveYears * 100}% of calendar years positive; the last 12 months positive (still working).`),
    h('li', null, 'Known bias: the stock list is today\'s liquid NSE stocks. Companies that collapsed or delisted are missing, which flatters every result. Real results would be a little worse.')));
  const cards = report.strategies.map((s) => {
    const row = (label, x) => (x?.n ? [label, fmt.int(x.n), `${fmt.num(x.winRate, 1)}%`, fmt.r(x.avgR), fmt.num(x.pf, 2), fmt.num(x.tR, 2)] : [label, '0', '—', '—', '—', '—']);
    const rows = [row('Earlier 60% (in-sample)', s.inSample), row('Later 40% (out-of-sample)', s.outOfSample), row('Last 12 months', s.last12m), row('Random entries, later 40%', s.randomOos)];
    return h('section', { class: `card rnd-card ${s.pass ? 'pass' : 'fail'}` },
      h('div', { class: 'card-head' }, h('h2', null, s.name), badge(s.pass ? '✔ PASSED' : '✗ FAILED', s.pass ? 'buy' : 'sell')),
      h('p', { class: 'small' }, s.rule, h('span', { class: 'muted' }, ` (skill: ${s.skill})`)),
      h('table', { class: 'rnd-table' }, h('thead', null, h('tr', null, ...['Period', 'Trades', 'Win rate', 'Avg R', 'Profit factor', 't-stat'].map((x) => h('th', null, x)))),
        h('tbody', null, ...rows.map((r) => h('tr', null, ...r.map((x, k) => h(k ? 'td' : 'th', null, x)))))),
      h('div', { class: 'small' }, `Edge over random entries: ${s.edgeOverRandom != null ? fmt.r(s.edgeOverRandom) : '—'} · positive years ${Math.round(s.positiveYears * 100)}% · ${s.oosStocks} stocks out-of-sample · by year: `,
        Object.entries(s.years).map(([y, v]) => `${y} ${v.n ? fmt.r(v.avgR) : '—'} (${v.n})`).join(' · ')),
      s.pass ? h('div', { class: 'note good small' }, 'Candidate only: paper-track it before it could ever feed the Orders page.')
        : h('ul', { class: 'plain small tm-checks' }, s.reasons.map((x) => h('li', { class: 'lv-stop' }, `✗ ${x}`))));
  });
  const passed = report.strategies.filter((s) => s.pass).length;
  return h('div', null, top,
    h('div', { class: `note ${passed ? 'good' : 'warn'} section` }, h('strong', null, `${passed} of ${report.strategies.length} strategies passed. `),
      passed ? 'Passing is necessary, not sufficient: paper-track before real money.' : 'A strategy that looks great on past data but fails on the data it never saw is the most common way traders lose money. This lab exists to catch that before your money does.'),
    rules, h('div', { class: 'section' }, ...cards));
}
