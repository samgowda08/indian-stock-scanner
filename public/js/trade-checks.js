// UI for the checks adapted from the day-trader-skill pack: Time Machine odds, risk PASS/BLOCK with
// an order ticket to copy (the app never places orders), news with event-risk flags, big deals.
import { h, fmt, badge, dataTable, dateLabel } from './util.js';

const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function timeMachineBlock(tm) {
  if (!tm) return null;
  if (tm.error) return h('div', { class: 'check-box' }, h('strong', null, 'Time Machine: '), h('span', { class: 'muted' }, `not run — ${tm.error}`));
  const hist = tm.history;
  const tone = tm.avgR >= 0.05 ? 'good' : tm.avgR <= -0.05 ? 'bad' : '';
  return h('div', { class: `check-box ${tone}` },
    h('div', null, h('strong', null, `Time Machine: ${tm.verdict}`), h('span', { class: 'muted small' },
      ` — ${fmt.int(tm.replays)} replays of ${hhmm(tm.entryMin)}–15:15 from this stock's own candles over ${tm.sessions} past sessions (seed ${tm.seed})`)),
    h('div', { class: 'tm-odds' },
      odd('stopped out', tm.stopFirst), odd('reaches 1R', tm.reach1R), odd('reaches 2R', tm.reach2R), odd('in profit at 15:15', tm.green),
      h('span', null, h('b', null, fmt.r(tm.avgR)), ' average after costs')),
    h('div', { class: 'small muted' },
      `Price at the 15:15 exit: median ${fmt.inr(tm.close.median)}, 90% between ${fmt.inr(tm.close.p5)} and ${fmt.inr(tm.close.p95)}. `,
      !hist ? '' : hist.n ? `Real record of this rule on this stock: fired ${hist.n}×, ${hist.wins} in profit, ${hist.stops} stopped, average ${fmt.r(hist.avgR)}.` : 'This rule has not fired on this stock in the cached history.',
      ' A simulation of normal days, not a prediction.'));
}
const odd = (label, v) => h('span', null, h('b', null, `${fmt.num(v, 1)}%`), ` ${label}`);

export function riskBlock(i) {
  const r = i.risk;
  if (!r) return null;
  const d = r.dayBefore;
  const day = `Today before this: ${d.trades} of ${d.of} trades, ₹${fmt.int(d.riskUsed)} of ₹${fmt.int(d.dailyLimit)} daily loss limit.`;
  if (r.verdict === 'BLOCK') {
    return h('div', { class: 'check-box bad' }, h('strong', null, '⛔ BLOCKED by your risk rules — do not enter'),
      h('ul', { class: 'plain small' }, r.reasons.map((x) => h('li', null, x))), h('div', { class: 'small muted' }, day));
  }
  const pre = h('pre', { class: 'ticket' }, i.ticket);
  const copy = h('button', { class: 'btn btn-sm', type: 'button', onclick: async (e) => {
    try { await navigator.clipboard.writeText(i.ticket); e.target.textContent = 'Copied'; } catch { e.target.textContent = 'Select and copy'; }
  } }, 'Copy order ticket');
  return h('div', { class: 'check-box good' },
    h('div', null, h('strong', null, '✔ PASS risk check'), h('span', { class: 'small muted' },
      ` — ${fmt.int(r.qty)} shares, max loss ₹${fmt.int(r.maxLoss)} at the stop (measured from ${fmt.inr(r.measuredFrom)}). ${day}`)),
    pre, h('div', { class: 'toolbar' }, copy, h('span', { class: 'small muted' }, 'Place it yourself at your broker. The app never sends orders.')));
}

export function newsBlock(i) {
  const items = i.news || [];
  const deals = i.deals || [];
  if (!items.length && !deals.length && !i.eventRisk) return null;
  return h('div', { class: 'check-news' },
    i.eventRisk ? h('div', { class: 'note warn small' }, `⚠ ${i.eventRisk[0].toUpperCase()}${i.eventRisk.slice(1)}: the move can be far bigger than the backtest's normal days. Consider skipping or sizing down.`) : null,
    items.length ? h('ul', { class: 'plain small' }, items.map((n) => h('li', null,
      h('a', { href: n.link, target: '_blank', rel: 'noopener noreferrer' }, n.title),
      h('span', { class: 'muted' }, ` · ${n.source || 'news'} · ${n.ageHours < 1 ? 'under 1 h' : `${Math.round(n.ageHours)} h`} ago`),
      ...n.tags.map((t) => [' ', badge(t, t === 'results' || t === 'regulatory' ? 'warn' : 'ghost')])))) : null,
    deals.length ? h('div', { class: 'small' }, h('strong', null, 'Big deals: '), deals.map((d, k) => [k ? ' · ' : '',
      `${d.client} ${d.side === 'BUY' ? 'bought' : 'sold'} ${fmt.vol(d.qty)} @ ${fmt.inr(d.price)} (${d.kind}, ${dateLabel(d.date)})`])) : null);
}

export function dealsCard(tp, card, goStock) {
  if (!tp.deals?.top?.length) return null;
  return card(`Big-money deals · NSE ${dateLabel(tp.deals.date)}`, 'bulk & block deals: who bought or sold large blocks',
    dataTable({
      columns: [
        { key: 'symbol', label: 'Stock', render: (d) => h('a', { class: 'sym', href: `#/stock/${encodeURIComponent(d.symbol)}` }, d.symbol) },
        { key: 'client', label: 'Buyer / seller', render: (d) => h('span', { class: 'small' }, d.client) },
        { key: 'side', label: 'Side', render: (d) => badge(d.side, d.side === 'BUY' ? 'buy' : 'sell') },
        { key: 'qty', label: 'Shares', num: true, render: (d) => fmt.vol(d.qty) },
        { key: 'price', label: 'Price', num: true, render: (d) => fmt.inr(d.price) },
        { key: 'valueCr', label: 'Value', num: true, render: (d) => fmt.cr(d.valueCr) },
        { key: 'kind', label: 'Type' },
      ], rows: tp.deals.top, sortKey: 'valueCr', onRow: (d) => goStock(d.symbol),
    }),
    h('p', { class: 'small muted' }, 'Information, not a signal: a big buyer can still be wrong, and some deals are internal transfers.'));
}
