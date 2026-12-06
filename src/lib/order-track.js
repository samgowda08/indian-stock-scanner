// Paper track record of the Orders page. Every order the page shows is recorded the moment it
// appears, then settled against real candles exactly as its steps say. This answers the only
// question that matters before real money: did following the Orders page make money?
//
// Settlement rules (conservative, same spirit as the backtests):
//  Swing (delivery, stop-limit at the trigger, valid day 1 only):
//   - fills only if day 1 opens at or below the trigger and trades up to it; a gap above → not filled;
//   - fill day: only the stop can hit (if the low reaches it, the stop is assumed hit);
//   - later days: gap through the stop exits at the open; stop before target inside a bar;
//     target = 2R; after 1R, a close below the 20-day EMA exits at the next open; else close of day 15.
//  Intraday (MIS limit, SL-M stop, square-off 15:15): fills at the next candle open if within the
//   limit; stop first; else exit at the 15:10 candle's close.
//  Costs: the app's round-trip cost settings are deducted from every closed trade.
import path from 'node:path';
import { DATA_DIR, readJson, writeJson, istDate, istMinutes } from './util.js';
import { ema } from './indicators.js';
import { orderList } from '../../public/js/order-list.js';
import { createHash } from 'node:crypto';

const FILE = path.join(DATA_DIR, 'order-track', 'orders.json');
const r2 = (x) => Math.round(x * 100) / 100;
export const SWING_MAX_DAYS = 15;

export async function loadTrack() { return (await readJson(FILE)) || { orders: [] }; }

/** Record every order currently on the Orders page (dedupe by key). Returns the NEW orders (as shown on the page). */
export async function recordOrders(results, settings, nowMs = Date.now()) {
  if (!results || results.simulatedAt) return [];
  const { orders } = orderList(results, { settings, nowMs });
  if (!orders.length) return [];
  const book = await loadTrack();
  const have = new Set(book.orders.map((o) => o.key));
  const added = [];
  for (const o of orders) {
    if (have.has(o.key)) continue;
    const swing = o.kind === 'Swing';
    book.orders.push({
      key: o.key, kind: o.kind, symbol: o.symbol, name: o.name || '', side: o.side.startsWith('BUY') ? 1 : -1,
      session: swing ? o.key.split('|')[2] : istDate(Math.floor(nowMs / 1000)), recordedAt: new Date(nowMs).toISOString(),
      qty: o.qty, entry: o.entry.price, stop: o.stop, target: o.target, maxLoss: o.maxLoss, why: o.why,
      costPct: swing ? settings.swingCostPct ?? 0.35 : settings.intradayCostPct ?? 0.15,
      status: 'waiting',
    });
    added.push(o);
  }
  if (added.length) await writeJson(FILE, book);
  return added;
}

/**
 * The alert text for one new order (email subject = the part before the first " | ").
 * Plain ASCII "Rs" so it also fits an SMS. Pure (tested).
 */
export function orderAlertMessage(o) {
  return [`ORDER TO PLACE: ${o.side} ${o.qty} ${o.symbol} (${o.product})`,
    `${o.entry.label} Rs ${o.entry.price}`, `Stop-loss Rs ${o.stop}`, `Target Rs ${o.target}`, `Max loss Rs ${Math.round(o.maxLoss)}`, `Valid: ${o.validUntil}`,
    ...o.steps.map((s, k) => `${k + 1}) ${s.replace(/₹/g, 'Rs ')}`), 'Check the live price in your broker first. Place it yourself; the app never sends orders.'].join(' | ');
}

/**
 * Send each new order once on every enabled channel (email / SMS). `send` is the app's sendAlert;
 * the idempotency key makes a provider drop accidental repeats. Never throws; returns a log per send.
 */
export async function alertNewOrders(orders, config, send) {
  const out = [];
  for (const o of orders) for (const channel of ['email', 'sms']) {
    if (!config?.[`${channel}Enabled`]) continue;
    const key = createHash('sha256').update(`order|${o.key}|${channel}`).digest('hex');
    try { await send(channel, config, orderAlertMessage(o), key); out.push({ symbol: o.symbol, channel, ok: true }); }
    catch (e) { out.push({ symbol: o.symbol, channel, ok: false, error: e.hint || (e.status ? `provider HTTP ${e.status}` : 'not confirmed') }); }
  }
  return out;
}

/** Settle a swing order against daily candles ({t,o,h,l,c}). Pure (tested). */
export function settleSwing(order, candles) {
  const idx = candles.findIndex((b) => istDate(b.t) === order.session);
  if (idx < 0) return candles.length && istDate(candles[candles.length - 1].t) > order.session
    ? { status: 'not filled', reason: 'No trading on the planned session' } : { status: 'waiting' };
  const d1 = candles[idx], side = 1, trig = order.entry, stop = order.stop;
  if (d1.o > trig) return { status: 'not filled', reason: 'Opened above the trigger (gap-up skipped)' };
  if (d1.h < trig) return { status: 'not filled', reason: 'Never reached the trigger' };
  const risk = trig - stop;
  const E = ema(candles.map((b) => b.c), 20);
  const target = order.target ?? trig + 2 * risk;
  const done = (k, price, reason) => {
    const gross = side * (price - trig);
    const net = gross - (order.costPct / 100) * trig;
    return { status: 'closed', fillDate: order.session, fill: trig, exitDate: istDate(candles[k].t), exit: r2(price), reason,
      r: r2(net / risk), pnl: r2(net * order.qty), days: k - idx + 1 };
  };
  if (d1.l <= stop) return done(idx, stop, 'Stop-loss (fill day)');
  let reached1R = d1.h >= trig + risk, sellNextOpen = false;
  if (reached1R && d1.c < E[idx]) sellNextOpen = true;
  for (let k = idx + 1; k < candles.length; k++) {
    const b = candles[k];
    if (sellNextOpen) return done(k, b.o, 'Close below the 20-day EMA after 1R');
    if (b.o <= stop) return done(k, b.o, 'Gap below the stop-loss');
    if (b.l <= stop) return done(k, stop, 'Stop-loss');
    if (b.o >= target) return done(k, b.o, 'Target (2R), gap');
    if (b.h >= target) return done(k, target, 'Target (2R)');
    if (b.h >= trig + risk) reached1R = true;
    if (k - idx + 1 >= SWING_MAX_DAYS) return done(k, b.c, `Time exit (day ${SWING_MAX_DAYS})`);
    if (reached1R && b.c < E[k]) sellNextOpen = true;
  }
  const last = candles[candles.length - 1];
  return { status: 'open', fillDate: order.session, fill: trig, mark: last.c, markR: r2((last.c - trig) / risk), days: candles.length - idx };
}

/** Settle an intraday order against that day's 5-minute candles. Pure (tested). */
export function settleIntraday(order, candles5m) {
  const recordedSec = Date.parse(order.recordedAt) / 1000;
  const day = candles5m.filter((b) => istDate(b.t) === order.session && b.t >= recordedSec - 300);
  if (!day.length) return { status: 'waiting' };
  const side = order.side, lim = order.entry, stop = order.stop;
  const first = day.find((b) => b.t > recordedSec - 300);
  if (!first) return { status: 'waiting' };
  if (side * (first.o - lim) > 0) return { status: 'not filled', reason: 'Opened beyond the limit (no chasing)' };
  const fill = first.o, risk = side * (fill - stop);
  if (!(risk > 0)) return { status: 'not filled', reason: 'Price already at the stop' };
  const done = (b, price, reason) => {
    const net = side * (price - fill) - (order.costPct / 100) * fill;
    return { status: 'closed', fillDate: order.session, fill: r2(fill), exitDate: order.session, exit: r2(price), reason, r: r2(net / risk), pnl: r2(net * order.qty), days: 1 };
  };
  for (const b of day.slice(day.indexOf(first))) {
    if (side === 1 ? b.l <= stop : b.h >= stop) return done(b, stop, 'Stop-loss');
    if (istMinutes(b.t) >= 15 * 60 + 10) return done(b, b.c, 'Square-off 15:15');
  }
  const last = day[day.length - 1];
  return { status: 'open', fillDate: order.session, fill: r2(fill), mark: last.c, markR: r2((side * (last.c - fill)) / risk), days: 1 };
}

/** Settle every unfinished order with the cached candles. */
export async function settleAll(store) {
  const book = await loadTrack();
  let changed = false;
  for (const o of book.orders) {
    if (o.status === 'closed' || o.status === 'not filled') continue;
    const data = await store.load(o.kind === 'Swing' ? 'd' : 'm5', o.symbol).catch(() => null);
    if (!data?.candles?.length) continue;
    const res = o.kind === 'Swing' ? settleSwing(o, data.candles) : settleIntraday(o, data.candles);
    if (JSON.stringify({ ...o, ...res }) !== JSON.stringify(o)) { Object.assign(o, res); changed = true; }
  }
  if (changed) await writeJson(FILE, book);
  return book;
}

/** Summary and the readiness verdict. Pure (tested). */
export function trackSummary(orders) {
  const closed = orders.filter((o) => o.status === 'closed').sort((a, b) => a.exitDate.localeCompare(b.exitDate));
  const wins = closed.filter((o) => o.r > 0);
  const sumR = closed.reduce((s, o) => s + o.r, 0);
  const gw = wins.reduce((s, o) => s + o.pnl, 0), gl = -closed.filter((o) => o.r <= 0).reduce((s, o) => s + o.pnl, 0);
  let eq = 0, peak = 0, dd = 0;
  const curve = closed.map((o) => { eq += o.pnl; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); return { date: o.exitDate, value: r2(eq) }; });
  const first = orders.length ? orders.map((o) => o.recordedAt).sort()[0] : null;
  const weeks = first ? (Date.now() - Date.parse(first)) / (7 * 864e5) : 0;
  const s = {
    recorded: orders.length, filled: orders.filter((o) => o.fill != null).length, notFilled: orders.filter((o) => o.status === 'not filled').length,
    open: orders.filter((o) => o.status === 'open').length, waiting: orders.filter((o) => o.status === 'waiting').length,
    closed: closed.length, wins: wins.length, winRate: closed.length ? r2((wins.length / closed.length) * 100) : null,
    avgR: closed.length ? r2(sumR / closed.length) : null, pf: gl > 0 ? r2(gw / gl) : gw > 0 ? 99 : null,
    pnl: r2(closed.reduce((s2, o) => s2 + o.pnl, 0)), maxDrawdown: r2(dd), curve, weeks: r2(weeks),
    best: closed.length ? closed.reduce((a, b) => (b.r > a.r ? b : a)) : null, worst: closed.length ? closed.reduce((a, b) => (b.r < a.r ? b : a)) : null,
  };
  const reasons = [];
  if (s.closed < 30) reasons.push(`${s.closed} of at least 30 closed orders`);
  if (weeks < 4) reasons.push(`${r2(weeks)} of at least 4 weeks of tracking`);
  if (s.closed && !(s.avgR > 0)) reasons.push(`average ${s.avgR}R per order (needs above 0 after costs)`);
  if (s.closed && !(s.pf >= 1.2)) reasons.push(`profit factor ${s.pf ?? 0} (needs 1.2 or more)`);
  s.ready = reasons.length === 0;
  s.verdict = s.ready ? 'The Orders page has a positive paper record. Real money only at the same small size.' : `Not proven yet: ${reasons.join('; ')}.`;
  return s;
}
