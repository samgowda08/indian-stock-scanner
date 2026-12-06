// The one list a trader needs: orders to place now, nothing else. Pure (no DOM), so it is tested.
// Sources, strictest first:
//  1) Intraday ENTER NOW signals that passed the risk gate (validated rules, during the session).
//  2) Deep-analysis BUY calls (swing, delivery) — only before 09:15 of the session they were planned for.
// Everything else (watch lists, research, WATCH/AVOID) is left out on purpose.
// The list is capped by your trades-per-day limit and by the capital you have.
import { preOpenBreakout } from './trade-evidence.js';

const tickUp = (x) => Math.ceil(x * 20 - 1e-9) / 20;     // NSE prices in ₹0.05 steps
const tickDown = (x) => Math.floor(x * 20 + 1e-9) / 20;
const r2 = (x) => Math.round(x * 100) / 100;

export function orderList(R, { settings, nowMs = Date.now() } = {}) {
  const out = [], skipped = [];
  const cfg = settings || R?.settings || {};
  if (!R || R.simulatedAt) return { orders: out, skipped, note: 'Replays never produce orders.' };
  const tp = R.tradePlan;

  // 1) intraday, live, validated, risk gate PASS
  for (const i of tp?.state === 'LIVE' ? tp.enter || [] : []) {
    if (i.risk?.verdict !== 'PASS' || !(i.risk.qty >= 1)) { skipped.push({ symbol: i.symbol, why: i.risk?.reasons?.[0] || 'Blocked by your risk rules' }); continue; }
    const buy = i.side === 1;
    out.push({
      key: `intraday|${i.symbol}|${i.key}`, symbol: i.symbol, name: i.name, kind: 'Intraday', product: 'Intraday (MIS)', side: buy ? 'BUY' : 'SELL (short)',
      score: i.score ?? 0, qty: i.risk.qty, maxLoss: i.risk.maxLoss, entryPrice: i.entry,
      steps: [
        `${buy ? 'BUY' : 'SELL'} ${i.risk.qty} × ${i.symbol} · Intraday (MIS) · LIMIT ₹${i.chase ?? i.entry} — do not pay more${buy ? '' : ' / sell lower'} than this`,
        `Right after it fills: ${buy ? 'SELL' : 'BUY'} ${i.risk.qty} · Stop-loss market (SL-M) · trigger ₹${i.stop}`,
        `Book part at ₹${i.t1} (1R). Square off everything by 15:15.`,
      ],
      entry: { label: 'Limit', price: i.chase ?? i.entry }, stop: i.stop, target: i.t1,
      validUntil: i.validUntil ? `today until ${i.validUntil}` : 'today', why: `${i.setup}: tested rule that passed every check`,
    });
  }

  // 2) swing (delivery) BUY calls from the deep analysis, valid only before that session's 09:15
  for (const d of R.deep?.items || []) {
    if (d.stance !== 'BUY') continue;
    if (!(d.qty >= 1)) { skipped.push({ symbol: d.symbol, why: 'One share is more than your risk budget' }); continue; }
    if (!preOpenBreakout(d.nextSession, nowMs)) { skipped.push({ symbol: d.symbol, why: d.nextSession ? `The plan was for the ${d.nextSession} open, which has passed. Wait for the next scan.` : 'No session date for this plan' }); continue; }
    const trig = tickUp(d.trigger), stop = tickDown(d.stop);
    out.push({
      key: `swing|${d.symbol}|${d.nextSession}`, symbol: d.symbol, name: d.name, kind: 'Swing', product: 'Delivery (CNC)', side: 'BUY',
      score: d.score ?? 0, qty: d.qty, maxLoss: d.maxLoss, entryPrice: trig,
      steps: [
        `Before 09:15 on ${d.nextSession}: BUY ${d.qty} × ${d.symbol} · Delivery (CNC) · Stop-limit (SL) order · trigger ₹${trig} · limit ₹${trig}`,
        'It fills only if the price rises to the trigger, and never above it (a gap-up open above it is skipped automatically). If it has not filled by 15:30, cancel it.',
        `After it fills: place a GTT / stop-loss SELL ${d.qty} at ₹${stop}. Target ₹${tickDown(d.t2)} (2R).`,
        'Exit: after 1R of profit, sell at the next open after a daily close below the 20-day EMA; otherwise sell by day 15.',
      ],
      entry: { label: 'Stop-limit', price: trig }, stop, target: tickDown(d.t2),
      validUntil: `${d.nextSession} only`, why: d.top?.[0] || d.headline,
    });
  }

  // 3) the limits a professional keeps: trades per day, and capital actually available
  out.sort((a, b) => (a.kind === b.kind ? b.score - a.score : a.kind === 'Intraday' ? -1 : 1));
  const maxOrders = cfg.maxTradesPerDay > 0 ? cfg.maxTradesPerDay : 3;
  const capital = cfg.capital || 0, leverage = cfg.intradayLeverage || 5;
  const kept = [];
  let used = 0;
  for (const o of out) {
    const need = o.product.startsWith('Delivery') ? o.qty * o.entryPrice : (o.qty * o.entryPrice) / leverage;
    if (kept.length >= maxOrders) { skipped.push({ symbol: o.symbol, why: `Your limit is ${maxOrders} trades a day (Settings); stronger orders come first` }); continue; }
    if (capital && used + need > capital) { skipped.push({ symbol: o.symbol, why: `Not enough capital left (needs ₹${Math.round(need)}, ₹${Math.max(0, Math.round(capital - used))} free)` }); continue; }
    used += need;
    kept.push({ ...o, capitalNeeded: Math.round(need) });
  }
  return {
    orders: kept, skipped,
    totals: { orders: kept.length, maxLoss: r2(kept.reduce((s, o) => s + o.maxLoss, 0)), capital: Math.round(used), capitalAvailable: capital },
  };
}
