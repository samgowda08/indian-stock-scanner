// UI helpers: safe DOM building (text is always inserted as text nodes), formatting, tables.

export const $ = (sel, root = document) => root.querySelector(sel);

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false || c === '') continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

/** h('div', { class: 'x', onclick }, 'text', child, [more]) */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'value') el.value = v;
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
  }
  append(el, children);
  return el;
}

export const SVGNS = 'http://www.w3.org/2000/svg';
export function sv(tag, attrs, ...children) {
  const el = document.createElementNS(SVGNS, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  append(el, children);
  return el;
}

const nfCache = {};
const nf = (dp) => (nfCache[dp] ||= new Intl.NumberFormat('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp }));
const ok = (x) => typeof x === 'number' && Number.isFinite(x);

export const fmt = {
  inr: (x, dp = 2) => (ok(x) ? `₹${nf(dp).format(x)}` : '—'),
  num: (x, dp = 2) => (ok(x) ? nf(dp).format(x) : '—'),
  int: (x) => (ok(x) ? nf(0).format(Math.round(x)) : '—'),
  pct: (x, dp = 2) => (ok(x) ? `${x > 0 ? '+' : ''}${nf(dp).format(x)}%` : '—'),
  pctPlain: (x, dp = 1) => (ok(x) ? `${nf(dp).format(x)}%` : '—'),
  prob: (p, dp = 1) => (ok(p) ? `${nf(dp).format(p * 100)}%` : '—'),
  cr: (x) => (ok(x) ? `₹${nf(x >= 100 ? 0 : 1).format(x)} Cr` : '—'),
  vol: (x) => (!ok(x) ? '—' : x >= 1e7 ? `${nf(2).format(x / 1e7)} Cr` : x >= 1e5 ? `${nf(2).format(x / 1e5)} L` : nf(0).format(x)),
  r: (x) => (ok(x) ? `${x > 0 ? '+' : ''}${nf(2).format(x)}R` : '—'),
};

/** Signed change with arrow + colour (colour is never the only cue). */
export function delta(x, { dp = 2, suffix = '%', plain = false, invert = false } = {}) {
  if (!ok(x)) return h('span', { class: 'flat' }, '—');
  // invert: for series where "up" is bad news (e.g. India VIX = fear)
  const good = invert ? x < 0 : x > 0, bad = invert ? x > 0 : x < 0;
  const cls = good ? 'pos' : bad ? 'neg' : 'flat';
  const arrow = x > 0 ? '▲' : x < 0 ? '▼' : '■';
  const txt = `${x > 0 ? '+' : ''}${nf(dp).format(x)}${suffix}`;
  return h('span', { class: `${cls} num` }, plain ? txt : `${arrow} ${txt}`);
}

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function dateLabel(d, withYear = false) {
  if (!d) return '—';
  const x = new Date(d + 'T00:00:00Z');
  return `${DOW[x.getUTCDay()]} ${x.getUTCDate()} ${MON[x.getUTCMonth()]}${withYear ? ' ' + x.getUTCFullYear() : ''}`;
}
/** IST wall-clock string for an ISO timestamp. */
export function istTime(iso) {
  if (!iso) return '—';
  const d = new Date(Date.parse(iso) + 19800000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} IST, ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
}

/** Outlook label from the stock's rank among the universe for that day (0 weakest … 1 strongest). */
export function outlook(rank) {
  if (!ok(rank)) return { label: '—', cls: 'ghost', icon: '' };
  if (rank >= 0.9) return { label: 'Top 10%', cls: 'buy', icon: '▲▲' };
  if (rank >= 0.7) return { label: 'Above avg', cls: 'buy', icon: '▲' };
  if (rank > 0.3) return { label: 'Neutral', cls: 'ghost', icon: '■' };
  if (rank > 0.1) return { label: 'Below avg', cls: 'sell', icon: '▼' };
  return { label: 'Bottom 10%', cls: 'sell', icon: '▼▼' };
}
export function outlookBadge(rank, p) {
  const o = outlook(rank);
  const title = ok(p) ? `Probability of beating the median stock: ${fmt.prob(p)} · rank ${ok(rank) ? Math.round(rank * 100) : '—'} / 100` : '';
  return h('span', { class: `badge ${o.cls}`, title }, o.icon ? `${o.icon} ${o.label}` : o.label);
}

export function ordinal(n) {
  const v = Math.round(n), t = v % 100;
  if (t >= 11 && t <= 13) return `${v}th`;
  return `${v}${({ 1: 'st', 2: 'nd', 3: 'rd' })[v % 10] || 'th'}`;
}
export function badge(text, cls = '', title) { return h('span', { class: `badge ${cls}`, title }, text); }
export function gradeBadge(g, score) { return h('span', { class: `grade ${g}`, title: `Score ${score}/100` }, g); }
export function sideBadge(side) { return side === 1 ? badge('BUY', 'buy') : badge('SELL', 'sell'); }
export function statusBadge(status) {
  const map = { Working: ['✔ Working', 'buy'], Mixed: ['≈ Mixed', 'warn'], Struggling: ['✖ Struggling', 'sell'], Promising: ['✔ Promising', 'buy'], Unproven: ['? Unproven', 'warn'], Losing: ['✖ Losing', 'sell'], 'No recent trades': ['— No recent trades', ''], 'No data': ['— No data', ''] };
  const colors = { 'Passed evidence checks': 'buy', 'Negative net record': 'sell', 'Awaiting forward support': 'warn', Inconclusive: 'warn', 'Limited history': 'ghost' };
  const [t, c] = map[status] || [status, colors[status] || ''];
  return badge(t, c, 'Universe-wide track record of this strategy');
}

// ---------------------------------------------------------------- tooltip
const tipEl = () => document.getElementById('tooltip');
export function showTip(evt, ...content) {
  const t = tipEl();
  t.replaceChildren();
  append(t, content);
  t.hidden = false;
  const pad = 14, w = t.offsetWidth, hh = t.offsetHeight;
  let x = evt.clientX + pad, y = evt.clientY + pad;
  if (x + w > window.innerWidth - 8) x = evt.clientX - w - pad;
  if (y + hh > window.innerHeight - 8) y = evt.clientY - hh - pad;
  t.style.left = `${Math.max(4, x)}px`;
  t.style.top = `${Math.max(4, y)}px`;
}
export function hideTip() { tipEl().hidden = true; }
export function tipLine(value, label) { return h('div', null, h('span', { class: 'tv' }, value), ' ', h('span', { class: 'tl' }, label)); }

// ---------------------------------------------------------------- tables
/**
 * Sortable table. columns: [{ key, label, num, render(row), sort(row), title, sortable }]
 */
export function dataTable({ columns, rows, sortKey = null, sortDir = 'desc', onRow, empty = 'Nothing to show.', maxHeight = false, limit = 0, rowTitle, sortable: allSortable = true }) {
  const wrap = h('div', { class: `table-wrap${maxHeight ? ' scroll-y' : ''}` });
  let key = sortKey, dir = sortDir;
  const colByKey = Object.fromEntries(columns.map((c) => [c.key, c]));
  function render() {
    let data = rows.slice();
    if (key && colByKey[key]) {
      const getter = colByKey[key].sort || ((r) => r[key]);
      data.sort((a, b) => {
        const va = getter(a), vb = getter(b);
        const na = va == null || (typeof va === 'number' && !Number.isFinite(va));
        const nb = vb == null || (typeof vb === 'number' && !Number.isFinite(vb));
        if (na && nb) return 0; if (na) return 1; if (nb) return -1;
        const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
        return dir === 'asc' ? cmp : -cmp;
      });
    }
    if (limit) data = data.slice(0, limit);
    const thead = h('thead', null, h('tr', null, columns.map((c) => {
      const sortable = allSortable && c.sortable !== false;
      const th = h('th', { class: `${c.num ? 'num ' : ''}${sortable ? 'sortable' : ''}`, title: c.title || null, scope: 'col', 'aria-sort': key === c.key ? (dir === 'asc' ? 'ascending' : 'descending') : null },
        c.label, key === c.key ? h('span', { class: 'arrow' }, dir === 'asc' ? '▲' : '▼') : null);
      if (sortable) th.addEventListener('click', () => { if (key === c.key) dir = dir === 'asc' ? 'desc' : 'asc'; else { key = c.key; dir = c.num ? 'desc' : 'asc'; } render(); });
      return th;
    })));
    const tbody = h('tbody');
    if (!data.length) tbody.appendChild(h('tr', null, h('td', { colspan: columns.length, class: 'muted', style: { textAlign: 'center', padding: '18px' } }, empty)));
    for (const r of data) {
      const tr = h('tr', { class: onRow ? 'click' : null, title: rowTitle ? rowTitle(r) : null, tabindex: onRow ? '0' : null });
      if (onRow) {
        tr.addEventListener('click', (e) => { if (e.target.closest('a,button,input,select')) return; onRow(r); });
        tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') onRow(r); });
      }
      for (const c of columns) {
        const v = c.render ? c.render(r) : r[c.key];
        tr.appendChild(h('td', { class: c.num ? 'num' : null }, v ?? '—'));
      }
      tbody.appendChild(tr);
    }
    wrap.replaceChildren(h('table', { class: 'data' }, thead, tbody));
  }
  render();
  return wrap;
}

export function symCell(symbol, name) {
  return h('div', null, h('a', { class: 'sym', href: `#/stock/${encodeURIComponent(symbol)}` }, symbol), name ? h('span', { class: 'name', title: name }, name) : null);
}

/** Risk-based position size. leverage: 1 for delivery, up to 5 for intraday MIS. */
export function sizePosition(entry, stop, settings, leverage = 1) {
  const per = Math.abs(entry - stop);
  if (!(per > 0) || !(entry > 0) || !settings) return null;
  const riskAmt = (settings.capital * settings.riskPerTradePct) / 100;
  let qty = Math.floor(riskAmt / per);
  const maxQty = Math.floor((settings.capital * leverage) / entry);
  const capped = qty > maxQty;
  qty = Math.min(qty, maxQty);
  return { qty, value: qty * entry, risk: qty * per, capped };
}
export function qtyCell(entry, stop, settings, leverage = 1) {
  const s = sizePosition(entry, stop, settings, leverage);
  if (!s) return '—';
  return h('span', { class: 'num', title: `Value ${fmt.inr(s.value, 0)} · risk ${fmt.inr(s.risk, 0)}${s.capped ? ' · capped by capital' : ''}` }, fmt.int(s.qty), s.capped ? '*' : '');
}

export function segmented(options, value, onChange) {
  const wrap = h('div', { class: 'seg', role: 'group' });
  for (const [v, label] of options) {
    const b = h('button', { class: v === value ? 'on' : null, type: 'button', 'aria-pressed': v === value ? 'true' : 'false' }, label);
    b.addEventListener('click', () => onChange(v));
    wrap.appendChild(b);
  }
  return wrap;
}
