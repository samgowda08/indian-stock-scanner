// Stock page: test ANY intraday idea before risking money. Time Machine odds, NSE checks (series,
// circuit band, F&O ban, event news), charges, sizing and a capital-protection verdict.
// The app never sends orders; the ticket is text for you to place yourself.
import { h, fmt } from './util.js';
import { timeMachineBlock, newsBlock } from './trade-checks.js';

const PREFILL_KEY = 'tmPrefill';
const tick = (x) => Math.round(x * 20) / 20; // NSE tick ₹0.05

/** Called from Today's trades: open this stock's Time Machine with the plan's levels filled in. */
export function openInTimeMachine({ symbol, side, entry, stop }) {
  try { sessionStorage.setItem(PREFILL_KEY, JSON.stringify({ symbol, side, entry, stop })); } catch { /* private mode */ }
  location.hash = `#/stock/${encodeURIComponent(symbol)}`;
}

/** Levels the app already planned for this stock today/tomorrow, if any. */
function planned(R, symbol) {
  const tp = R?.tradePlan;
  if (!tp) return null;
  const all = [...(tp.enter || []), ...(tp.watchLong || []), ...(tp.watchShort || []), ...(tp.nextLong || []), ...(tp.nextShort || [])];
  const i = all.find((x) => x.symbol === symbol && (x.entry || x.trigger) && (x.stop || x.estStop));
  return i ? { side: i.side, entry: i.entry ?? i.trigger, stop: i.stop ?? i.estStop, from: 'the app\'s plan for this stock' } : null;
}

const VERDICT = {
  SKIP: ['bad', '⛔ SKIP. Protect your capital.', 'At least one check fails. With the last of your money, no trade is better than this trade.'],
  MARGINAL: ['warn', '⚠ MARGINAL. Skip it, or at most the capital-protection size.', 'Nothing rules it out, but the warnings below are real costs to you.'],
  FAVOURABLE: ['good', '✔ FAVOURABLE BY THE NUMBERS. Still not certain.', 'The odds on this stock\'s past days lean your way. Place the stop-loss the moment the entry fills; size no bigger than shown.'],
};

export function timeMachinePanel(symbol, R, row, card) {
  let pre = null;
  try { const p = JSON.parse(sessionStorage.getItem(PREFILL_KEY) || 'null'); if (p?.symbol === symbol) { pre = { ...p, from: 'Today\'s trades' }; sessionStorage.removeItem(PREFILL_KEY); } } catch { /* ignore */ }
  const plan = pre || planned(R, symbol);
  const close = row?.ltp ?? row?.close;
  const atrPct = row?.atrPct;
  let side = plan?.side ?? 1;
  const defStop = (s, e) => (e && atrPct ? tick(e * (1 - s * atrPct / 200)) : ''); // half a daily ATR
  const entryIn = h('input', { type: 'number', step: '0.05', min: '0', value: plan?.entry ?? (close ? tick(close) : ''), 'aria-label': 'Entry price' });
  const stopIn = h('input', { type: 'number', step: '0.05', min: '0', value: plan?.stop ?? defStop(side, close), 'aria-label': 'Stop price' });
  const timeIn = h('input', { type: 'time', step: '300', min: '09:15', max: '15:00', placeholder: 'auto', 'aria-label': 'Entry time (IST)' });
  const out = h('div', { class: 'tm-out' });
  const sideWrap = h('span');
  const drawSide = () => sideWrap.replaceChildren(
    h('div', { class: 'seg', role: 'group' }, ...[[1, 'BUY'], [-1, 'SHORT SELL']].map(([v, label]) => h('button', {
      type: 'button', class: v === side ? 'on' : null, 'aria-pressed': String(v === side),
      onclick: () => { if (side === v) return; side = v; if (!plan) stopIn.value = defStop(side, Number(entryIn.value)); drawSide(); },
    }, label))));
  drawSide();
  const run = h('button', { class: 'btn btn-primary', type: 'button' }, 'Run Time Machine');
  const go = async () => {
    run.disabled = true;
    out.replaceChildren(h('p', { class: 'muted' }, 'Replaying 10,000 sessions from this stock\'s own 5-minute candles…'));
    try {
      const q = new URLSearchParams({ symbol, side: String(side), entry: entryIn.value, stop: stopIn.value });
      if (timeIn.value) q.set('time', timeIn.value);
      const res = await fetch(`/api/timemachine?${q}`);
      const d = await res.json();
      out.replaceChildren(d.error ? h('div', { class: 'note bad' }, d.error) : result(d));
    } catch (e) {
      out.replaceChildren(h('div', { class: 'note bad' }, `Could not run: ${e.message}`));
    } finally { run.disabled = false; }
  };
  run.addEventListener('click', go);
  const field = (label, input, hint) => h('label', { class: 'tm-field' }, h('span', { class: 'small muted' }, label), input, hint ? h('span', { class: 'small muted' }, hint) : null);
  const section = card('Time Machine: test a trade before you risk money', 'intraday · NSE · 10,000 replays',
    h('p', { class: 'small muted' }, plan
      ? `Levels filled in from ${plan.from}. Change them to test your own idea.`
      : 'Prefilled with the last price and a stop half a daily ATR away. Put in your own levels.'),
    h('div', { class: 'tm-form' }, field('Side', sideWrap), field('Entry ₹', entryIn), field('Stop-loss ₹', stopIn),
      field('Entry time', timeIn, 'IST; empty = next candle or 09:30'), h('div', { class: 'tm-field' }, h('span', { class: 'small' }, ' '), run)),
    out);
  section.id = 'time-machine';
  if (pre) setTimeout(() => { section.scrollIntoView({ behavior: 'smooth', block: 'start' }); go(); }, 50);
  return section;
}

function result(d) {
  const [tone, title, sub] = VERDICT[d.verdict];
  const icon = { stop: '⛔', warn: '⚠', ok: '✔' };
  const s = d.size, c = d.charges, st = d.stress;
  const sideWord = d.side === 1 ? 'BUY' : 'SHORT SELL';
  const breakEven = c && s.protectQty ? c.total / s.protectQty : null;
  const parts = [
    h('div', { class: `note ${tone} tm-verdict` }, h('strong', null, title), h('div', { class: 'small' }, sub)),
    h('div', { class: 'small muted' }, `${sideWord} ${d.symbol} at ${fmt.inr(d.entry)}, stop ${fmt.inr(d.stop)} (${fmt.num(d.riskPct)}% away), entry candle ${d.entryTime} on ${d.date}${d.session.liveToday ? ' (today)' : ' (next session)'}. Previous close ${fmt.inr(d.prevClose)}. History up to ${d.lastCandle || '—'}.`),
    h('ul', { class: 'plain tm-checks' }, d.checks.map((x) => h('li', { class: `lv-${x.level}` }, `${icon[x.level]} `, x.text))),
    timeMachineBlock({ ...d.timeMachine, history: undefined }),
    h('div', { class: 'grid g2' },
      h('div', { class: 'check-box' }, h('strong', null, 'Position size'),
        h('dl', { class: 'kv' },
          h('dt', null, `Capital-protection (${s.protectRiskPct}% risk)`), h('dd', null, h('b', null, `${fmt.int(s.protectQty)} shares`), ` · max loss ₹${fmt.int(s.protectLoss)}`),
          h('dt', null, `Your setting (${s.riskPct}% risk)`), h('dd', null, `${fmt.int(s.qty)} shares · max loss ₹${fmt.int(s.maxLoss)}`),
          h('dt', null, 'Capital · leverage cap'), h('dd', null, `₹${fmt.int(s.capital)} · ${s.leverage}× (MIS)`),
          h('dt', null, 'Objectives'), h('dd', null, `${fmt.inr(d.t1)} (1R) · ${fmt.inr(d.t2)} (2R)`))),
      c ? h('div', { class: 'check-box' }, h('strong', null, `Charges for ${fmt.int(s.protectQty)} shares (estimate)`),
        h('dl', { class: 'kv' },
          h('dt', null, 'Brokerage (assumed ₹20 or 0.03%/order)'), h('dd', null, fmt.inr(c.brokerage)),
          h('dt', null, 'STT 0.025% (sell side)'), h('dd', null, fmt.inr(c.stt)),
          h('dt', null, 'NSE txn + SEBI fee'), h('dd', null, fmt.inr(c.txn + c.sebi)),
          h('dt', null, 'Stamp duty 0.003% (buy)'), h('dd', null, fmt.inr(c.stamp)),
          h('dt', null, 'GST 18%'), h('dd', null, fmt.inr(c.gst)),
          h('dt', null, h('b', null, 'Total round trip')), h('dd', null, h('b', null, `${fmt.inr(c.total)} (${fmt.num(c.pct, 3)}%)`)),
          h('dt', null, 'Break-even move'), h('dd', null, `${fmt.inr(breakEven)} a share before any profit`)),
        h('div', { class: 'small muted' }, 'Your contract note is final; brokerage differs by broker.')) : null),
    st ? h('div', { class: 'check-box' }, h('strong', null, `Run of luck: ${st.trades} trades like this in a row at ${st.riskPct}% risk each`),
      h('div', { class: 'small' },
        `Capital after ${st.trades} trades: median ${fmt.pct(st.medianPct, 1)}, bad case (worst 5%) ${fmt.pct(st.worst5Pct, 1)}, good case (best 5%) ${fmt.pct(st.best5Pct, 1)}. `,
        `${fmt.num(st.dd10, 1)}% of runs fall 10% or more from the peak; ${fmt.num(st.streak4, 1)}% see 4 or more losses in a row.`),
      h('div', { class: 'small muted' }, `${fmt.int(st.runs)} runs drawn from the replays above. Losing streaks are normal: size so a streak cannot end you.`)) : null,
    newsBlock({ news: d.news?.items?.slice(0, 4) || [], eventRisk: d.news?.eventRisk }),
    d.ticket ? ticketBox(d.ticket) : h('div', { class: 'small muted' }, 'No order ticket: the verdict is SKIP.'),
    h('p', { class: 'small muted' }, `NSE lists: ${d.facts.listAvailable ? `series ${d.facts.listing?.series ?? '—'}, band ${d.facts.listing ? (d.facts.listing.band != null ? `${d.facts.listing.band}%` : 'none (F&O)') : '—'}` : 'unavailable'}; F&O ban list ${d.facts.banAvailable ? `for ${d.facts.banDate}: ${d.facts.inBan ? 'IN BAN' : 'not in ban'}` : 'unavailable'}. `,
      'The Time Machine replays this stock\'s normal days; it cannot see news, results or circuit freezes coming. Not investment advice.'),
  ];
  return h('div', null, ...parts);
}

function ticketBox(text) {
  const copy = h('button', { class: 'btn btn-sm', type: 'button', onclick: async (e) => {
    try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied'; } catch { e.target.textContent = 'Select and copy'; }
  } }, 'Copy order ticket');
  return h('div', { class: 'check-box' }, h('strong', null, 'Order ticket at the capital-protection size'), h('pre', { class: 'ticket' }, text),
    h('div', { class: 'toolbar' }, copy, h('span', { class: 'small muted' }, 'Place it yourself at your broker. The app never sends orders.')));
}

