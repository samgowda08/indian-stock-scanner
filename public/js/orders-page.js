// "Orders" page: only the stocks to place orders for, with the exact order to type at the broker.
import { h, fmt, badge } from './util.js';
import { orderList, dataAge, MAX_DATA_AGE_MIN } from './order-list.js';

const PHASE = { PRE: 'Pre-market', OPENING: 'Opening range (09:15–09:30): no entries yet', LIVE: 'Market LIVE', CLOSING: 'Closing: no new entries after 15:00, square off by 15:15', POST: 'Market closed', NO_SESSION: 'Last scan ran on a non-trading day' };

/** One line that says whether the data can be trusted right now. */
function statusLine(R) {
  const a = dataAge(R);
  const live = a.state === 'LIVE' || a.state === 'OPENING';
  const stale = live && !(a.ageMin <= MAX_DATA_AGE_MIN);
  const text = `${PHASE[a.state] || a.state || '—'} · ${live ? `prices from ${a.lastBar || '—'} IST (about ${Number.isFinite(a.ageMin) ? a.ageMin : '?'} min old)` : `plan for the ${R.tradePlan?.target || '—'} session, built from the ${R.plan?.lastComplete || '—'} close`} · this page refreshes by itself every 5 minutes`;
  return h('div', { class: `note small ${stale ? 'warn' : ''}` }, stale ? `⚠ ${text}. The data is too old to act on: intraday orders are held back until the next refresh. Check the live price in Groww.` : text);
}

function copyButton(text) {
  return h('button', { class: 'btn btn-sm', type: 'button', onclick: async (e) => {
    try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied'; } catch { e.target.textContent = 'Select the text and copy'; }
  } }, 'Copy order');
}

function orderCard(o, n) {
  const text = o.steps.join('\n');
  return h('article', { class: `order-card ${o.side === 'BUY' ? 'buy' : 'short'}` },
    h('header', null,
      h('span', { class: 'order-n' }, `${n}`),
      h('span', { class: `act ${o.side === 'BUY' ? 'buy' : 'short'}` }, o.side === 'BUY' ? '▲ BUY' : '▼ SELL'),
      h('a', { class: 'order-sym', href: `#/stock/${encodeURIComponent(o.symbol)}` }, o.symbol),
      h('span', { class: 'muted small' }, o.name || ''),
      h('span', { class: 'spacer' }), badge(o.product, o.kind === 'Swing' ? 'info' : 'warn')),
    h('div', { class: 'order-grid' },
      h('div', null, h('div', { class: 't' }, 'Quantity'), h('div', { class: 'v' }, fmt.int(o.qty))),
      h('div', null, h('div', { class: 't' }, `${o.entry.label} price`), h('div', { class: 'v' }, fmt.inr(o.entry.price))),
      h('div', { class: 'bad' }, h('div', { class: 't' }, 'Stop-loss'), h('div', { class: 'v' }, fmt.inr(o.stop))),
      h('div', null, h('div', { class: 't' }, 'Target'), h('div', { class: 'v' }, fmt.inr(o.target))),
      h('div', null, h('div', { class: 't' }, 'Max loss'), h('div', { class: 'v' }, `₹${fmt.int(o.maxLoss)}`)),
      h('div', null, h('div', { class: 't' }, 'Valid'), h('div', { class: 'v small' }, o.validUntil))),
    h('ol', { class: 'order-steps' }, o.steps.map((s) => h('li', null, s))),
    h('div', { class: 'toolbar' }, copyButton(text), h('span', { class: 'small muted' }, `Why: ${o.why}`)));
}

let recheck;
export function ordersPage(R, state, { pageHead }) {
  // re-check every minute even without new data: expired or stale orders must disappear on time
  clearTimeout(recheck);
  recheck = setTimeout(() => { const r = location.hash.replace(/^#\/?/, ''); if (r === '' || r.startsWith('orders')) window.dispatchEvent(new HashChangeEvent('hashchange')); }, 60000);
  const { orders, skipped, totals, note } = orderList(R, { settings: state.settings || R.settings });
  const head = pageHead('Orders to place', 'Only the stocks that passed every check, with the exact order to type at your broker. The app never places orders.');
  if (note) return h('div', null, head, h('div', { class: 'card empty-state' }, note));
  const status = statusLine(R);
  const summary = orders.length
    ? h('div', { class: 'note good order-summary' },
      h('strong', null, `${orders.length} order${orders.length > 1 ? 's' : ''}. `),
      `Total risk if every stop is hit: ₹${fmt.int(totals.maxLoss)}. Capital needed: ₹${fmt.int(totals.capital)} of ₹${fmt.int(totals.capitalAvailable)}. `,
      'Place the stop-loss the moment an entry fills. If an order does not fill, do nothing: no chasing.')
    : h('div', { class: 'card order-empty' },
      h('h2', null, 'No orders right now'),
      h('p', null, 'No stock passed every check for the current session. Not trading is the right decision when there is no edge: cash is a position.'),
      h('p', { class: 'small muted' }, 'Orders appear here automatically: swing buys after the evening scan (place them before 09:15), and intraday entries during market hours when a tested signal fires.'));
  return h('div', null, head, status, summary,
    orders.length ? h('div', { class: 'order-list' }, orders.map((o, k) => orderCard(o, k + 1))) : null,
    skipped.length ? h('details', { class: 'small section' }, h('summary', null, `Left out (${skipped.length}): why`),
      h('ul', { class: 'plain' }, skipped.map((s) => h('li', null, h('a', { href: `#/stock/${encodeURIComponent(s.symbol)}` }, s.symbol), `: ${s.why}`)))) : null,
    h('p', { class: 'small muted section' }, 'Built from the latest scan. Every order has a small, fixed risk; some will hit their stop. That is normal, and it is why the size is small. Not investment advice.'));
}
