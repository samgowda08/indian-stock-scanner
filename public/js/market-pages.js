// "My portfolio" (review your Groww / Zerodha holdings) and "Market pulse" (the market before you trade).
import { h, fmt, badge, dataTable } from './util.js';

const head = (title, sub) => h('div', { class: 'page-head' }, h('div', null, h('h1', null, title), h('div', { class: 'sub' }, sub)));
const tile = (label, value, sub, cls = '') => h('div', { class: `tile ${cls}` }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), sub ? h('div', { class: 'small muted' }, sub) : null);
const card = (title, hint, ...body) => h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, title), hint ? h('span', { class: 'hint' }, hint) : null), ...body);
const symLink = (s) => h('a', { class: 'sym', href: `#/stock/${encodeURIComponent(s)}` }, s);
const CALL = { EXIT: ['sell', '▼ EXIT'], TRIM: ['warn', '◆ TRIM'], ADD: ['buy', '▲ ADD on trigger'], HOLD: ['info', '• HOLD'] };

// ------------------------------------------------------------------ My portfolio
export function portfolioPage() {
  const body = h('div', null, h('p', { class: 'muted' }, 'Loading…'));
  const root = h('div', { id: 'portfolio-page' }, head('My portfolio', 'Paste or upload your Groww / Zerodha holdings. Each stock gets EXIT / TRIM / HOLD / ADD with the reason and a trailing stop. Stays on this PC; nothing is traded.'), body);
  let timer;
  const load = () => fetch('/api/portfolio').then((r) => r.json()).then((d) => {
    body.replaceChildren(render(d));
    clearTimeout(timer);
    if (d.job.running) timer = setTimeout(load, 2000);
  }).catch((e) => body.replaceChildren(h('div', { class: 'note bad' }, e.message)));
  const post = (payload) => fetch('/api/portfolio', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
    .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j; });

  function input(d) {
    const ta = h('textarea', { class: 'pf-text', rows: 6, placeholder: 'Paste your holdings here (copy the table from the Groww or Zerodha holdings export, including the header row), or choose the CSV file below.' });
    const file = h('input', { type: 'file', accept: '.csv,.txt,.tsv', onchange: (e) => { const f = e.target.files[0]; if (!f) return; const rd = new FileReader(); rd.onload = () => { ta.value = rd.result; }; rd.readAsText(f); } });
    const msg = h('span', { class: 'small' });
    const go = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => {
      msg.textContent = '';
      post(ta.value.trim() ? { text: ta.value } : {}).then((j) => { msg.textContent = `Recognised ${j.recognised} of ${j.holdings} holdings. Analysing…`; load(); }).catch((e) => { msg.textContent = e.message; msg.className = 'small lv-stop'; });
    } }, d.holdings ? 'Review again' : 'Review my portfolio');
    const clear = d.holdings ? h('button', { class: 'btn', type: 'button', onclick: () => post({ clear: true }).then(load) }, 'Remove my portfolio from this PC') : null;
    return card(d.holdings ? 'Update holdings' : 'Add your holdings', 'CSV or pasted table',
      h('details', { class: 'small', open: !d.holdings }, h('summary', null, 'How to export from Groww / Zerodha'), h('ul', { class: 'plain' },
        h('li', null, 'Groww (web): Stocks → Holdings → Download → Holdings statement. Open it in Excel, select the table with its header row (Stock Name, ISIN, Quantity, Average buy price…), copy and paste it here. Or save it as CSV and choose the file.'),
        h('li', null, 'Zerodha Console: Portfolio → Holdings → Download (CSV). Choose the file.'),
        h('li', null, 'Or type it yourself: a header line "Symbol,Quantity,Average price", then one line per stock, e.g. "ITC,50,410".'))),
      ta, h('div', { class: 'toolbar' }, file, go, clear, msg));
  }

  function render(d) {
    const parts = [];
    if (d.job.running) parts.push(h('div', { class: 'note' }, `Reviewing… ${d.job.msg}. Each stock gets the full deep analysis (news, fundamentals, NSE checks), so this takes a few seconds per stock.`));
    if (d.job.error) parts.push(h('div', { class: 'note bad' }, d.job.error));
    const rv = d.review;
    if (rv && !d.job.running) {
      const t = rv.totals, c = rv.counts || {};
      parts.push(h('div', { class: 'rnd-tiles section' },
        tile('Portfolio value', `₹${fmt.int(t.value)}`, `${t.holdings} stocks · closes of ${rv.basis}`),
        tile('Unrealised P&L', `${t.pnl >= 0 ? '+' : '−'}₹${fmt.int(Math.abs(t.pnl))}`, t.pnlPct != null ? `${t.pnlPct >= 0 ? '+' : ''}${fmt.num(t.pnlPct, 1)}% on cost ₹${fmt.int(t.cost)}` : null),
        tile('Act on', `${c.EXIT || 0} exit · ${c.TRIM || 0} trim`, `${c.ADD || 0} add on trigger · ${c.HOLD || 0} hold`)));
      for (const w of rv.warnings) parts.push(h('div', { class: 'note warn small' }, `⚠ ${w}`));
      parts.push(h('div', { class: 'order-list' }, rv.items.map((i) => {
        const [cls, label] = CALL[i.call];
        return h('article', { class: `order-card ${i.call === 'EXIT' ? 'short' : ''} pf-card` },
          h('header', null, badge(label, cls), symLink(i.symbol), h('span', { class: 'muted small' }, `${i.name} · ${i.sector}`), h('span', { class: 'spacer' }),
            h('span', { class: `small ${i.pnl >= 0 ? 'up' : 'down'}` }, i.pnl != null ? `${i.pnl >= 0 ? '+' : '−'}₹${fmt.int(Math.abs(i.pnl))} (${fmt.num(i.pnlPct, 1)}%)` : '')),
          h('div', { class: 'order-grid' },
            h('div', null, h('div', { class: 't' }, 'Quantity'), h('div', { class: 'v' }, fmt.int(i.qty))),
            h('div', null, h('div', { class: 't' }, 'Avg · last close'), h('div', { class: 'v small' }, `${i.avg != null ? fmt.inr(i.avg) : '—'} · ${fmt.inr(i.close)}`)),
            h('div', null, h('div', { class: 't' }, 'Weight'), h('div', { class: 'v' }, `${fmt.num(i.weight, 1)}%`)),
            h('div', { class: 'bad' }, h('div', { class: 't' }, 'Trailing stop'), h('div', { class: 'v' }, i.trailStop != null ? fmt.inr(i.trailStop) : '—'))),
          h('ul', { class: 'plain small tm-checks' }, i.reasons.map((x) => h('li', { class: i.call === 'EXIT' ? 'lv-stop' : '' }, x)), i.notes.map((x) => h('li', { class: 'muted' }, `• ${x}`))),
          i.deepError ? h('div', { class: 'small lv-warn' }, `Deep analysis unavailable: ${i.deepError}`) : null);
      })));
      if (rv.unresolved.length) parts.push(h('p', { class: 'small lv-warn' }, `Not recognised as NSE equities (bonds, ETFs, SME or BSE-only?): ${rv.unresolved.join(', ')}`));
      parts.push(card('Sector weights', 'keep any sector under about 35%', h('div', { class: 'pf-sectors' }, rv.sectors.map((s) => h('div', { class: 'pf-sector' },
        h('span', null, s.name), h('div', { class: 'pf-bar' }, h('div', { style: { width: `${Math.min(100, s.weight)}%` }, class: s.weight > 35 ? 'over' : '' })), h('b', null, `${fmt.num(s.weight, 1)}%`))))));
      parts.push(h('p', { class: 'small muted' }, `Reviewed ${new Date(rv.reviewedAt).toLocaleString('en-IN')}. EXIT = a hard risk (surveillance, red flags, event risk), a close below the trailing stop, or strongly bearish evidence. TRIM = over 20% in one stock, or fading momentum near a top. ADD only on the breakout trigger and at the protected size. Analysis, not investment advice.`));
    }
    parts.push(input(d));
    return h('div', null, ...parts);
  }
  load();
  return root;
}

// ------------------------------------------------------------------ Market pulse
export function pulsePage() {
  const body = h('div', null, h('p', { class: 'muted' }, 'Loading…'));
  const root = h('div', { id: 'pulse-page' }, head('Market pulse', 'The market before you trade: regime, breadth, fear (VIX), institutional flows, sectors, movers, results this week and corporate actions.'), body);
  fetch('/api/pulse').then((r) => r.json()).then((d) => body.replaceChildren(d.error ? h('div', { class: 'note bad' }, d.error) : renderPulse(d))).catch((e) => body.replaceChildren(h('div', { class: 'note bad' }, e.message)));
  return root;
}

function moverTable(rows, empty) {
  return dataTable({ columns: [
    { key: 'symbol', label: 'Stock', render: (s) => symLink(s.symbol) },
    { key: 'chg', label: 'Change', num: true, render: (s) => h('span', { class: s.chg >= 0 ? 'up' : 'down' }, `${s.chg >= 0 ? '+' : ''}${fmt.num(s.chg, 2)}%`) },
    { key: 'vr', label: 'Volume ×', num: true, render: (s) => (s.vr != null ? `${fmt.num(s.vr, 1)}×` : '—') },
    { key: 'close', label: 'Close', num: true, render: (s) => fmt.inr(s.close) },
    { key: 'sector', label: 'Sector', render: (s) => h('span', { class: 'small' }, s.sector) },
  ], rows, sortable: false, empty });
}

function renderPulse(d) {
  const m = d.movers;
  const idx = d.indices.filter((i) => i.kind === 'broad' && Number.isFinite(i.ltp) && Number.isFinite(i.chgPct)).slice(0, 6); // skip indices without data
  return h('div', null,
    h('div', { class: 'note' }, h('ul', { class: 'plain' }, d.read.map((x) => h('li', null, x)))),
    h('div', { class: 'rnd-tiles section' }, idx.map((i) => tile(i.name, fmt.num(i.ltp, 0), h('span', { class: i.chgPct >= 0 ? 'up' : 'down' }, `${i.chgPct >= 0 ? '+' : ''}${fmt.num(i.chgPct, 2)}% · 20d ${fmt.num(i.r20, 1)}% · ${i.rating}`)))),
    h('div', { class: 'grid g2 section' },
      card(`Top gainers (${m.liquid} liquid stocks)`, `session ${d.asOf}`, moverTable(m.gainers, '—')),
      card('Top losers', `session ${d.asOf}`, moverTable(m.losers, '—'))),
    h('div', { class: 'grid g2 section' },
      card('Unusual volume', '2× or more of normal volume', moverTable(m.unusualVolume, 'No stock traded twice its normal volume.')),
      card('At 52-week highs', 'within 1% · most liquid first', moverTable(m.nearHighs, 'No liquid stock is at a 52-week high.'))),
    h('div', { class: 'section' }, card('Sectors', 'sorted by 20-day return', dataTable({ columns: [
      { key: 'name', label: 'Sector' }, { key: 'count', label: 'Stocks', num: true },
      { key: 'r1', label: '1 day', num: true, render: (s) => h('span', { class: s.r1 >= 0 ? 'up' : 'down' }, `${fmt.num(s.r1, 2)}%`) },
      { key: 'r5', label: '5 days', num: true, render: (s) => `${fmt.num(s.r5, 2)}%` },
      { key: 'r20', label: '20 days', num: true, render: (s) => `${fmt.num(s.r20, 2)}%` },
      { key: 'above50', label: '% above 50-day', num: true, render: (s) => `${fmt.num(s.above50, 0)}%` },
    ], rows: d.sectors, sortKey: 'r20', maxHeight: true }))),
    h('div', { class: 'grid g2 section' },
      card('Results this week', 'NSE board meetings · avoid holding through them', d.results == null ? h('p', { class: 'muted small' }, 'NSE event calendar unavailable.')
        : d.results.length ? h('ul', { class: 'plain small' }, d.results.map((e) => h('li', null, `${e.date} · `, symLink(e.symbol), ` · ${e.purpose}`))) : h('p', { class: 'muted small' }, 'No results meetings in the next 7 days.')),
      card('Corporate actions (next 30 days)', 'ex-dates · liquid stocks', d.corporateActions == null ? h('p', { class: 'muted small' }, 'NSE corporate actions unavailable.')
        : d.corporateActions.length ? h('ul', { class: 'plain small' }, d.corporateActions.map((a) => h('li', null, `${a.exDate} · `, symLink(a.symbol), ` · ${a.subject}`, a.kind === 'price-adjusting' ? h('span', { class: 'lv-warn' }, ' (re-place stops after the ex-date)') : null))) : h('p', { class: 'muted small' }, 'None in the next 30 days.'))),
    d.deals ? h('div', { class: 'section' }, card(`Big deals (${d.deals.date})`, 'NSE bulk & block deals', h('ul', { class: 'plain small' }, d.deals.top.map((x) => h('li', null, symLink(x.symbol), ` · ${x.client} ${x.side === 'BUY' ? 'bought' : 'sold'} ${fmt.vol(x.qty)} @ ${fmt.inr(x.price)} (${fmt.cr(x.valueCr)}, ${x.kind})`))))) : null,
    h('p', { class: 'small muted' }, `Built ${new Date(d.builtAt).toLocaleString('en-IN')} from the latest scan and NSE. Insider-trading (PIT) disclosures are not included: NSE only serves them to a browser session, and the app does not get around that.`));
}
