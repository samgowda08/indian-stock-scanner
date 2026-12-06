import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { tradeShortlist, ticketAmounts } from '../../public/js/trade-shortlist.js';
import { DATA_DIR, istDate, round, writeJson } from './util.js';
import { bracketExit } from './paper-bracket.js';
import { PAPER_CAPITAL } from './paper-account.js';
import { alertMessage, channels, sendAlert } from './alert-delivery.js';

const bookPath = path.join(DATA_DIR, 'automatic-paper-orders.json');
export async function loadBook() {
  try { return JSON.parse(await fs.readFile(bookPath, 'utf8')); }
  catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return { enabled: true, initial: PAPER_CAPITAL, orders: [], checkedAt: null };
  }
}
export const saveBook = book => writeJson(bookPath, book);

export function paperPerformance(book) {
  const closed = book.orders.filter(o => o.exitAt != null && Number.isFinite(o.pnl));
  const exits = new Map();
  let wins = 0, overTwo = 0, totalReturn = 0, net = 0;
  for (const o of closed) {
    const pct = 100 * o.pnl / (o.qty * o.entry);
    totalReturn += pct;
    net += o.pnl;
    if (o.pnl > 0) wins++;
    if (pct > 2) overTwo++;
    exits.set(o.exitAt, (exits.get(o.exitAt) || 0) + o.pnl);
  }
  let equity = book.initial, peak = equity, maxDrawdown = 0;
  for (const [, pnl] of [...exits].sort((a, b) => a[0] - b[0])) {
    equity += pnl;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, (peak - equity) / peak * 100);
  }
  return { closed: closed.length, days: new Set(closed.map(o => o.date)).size, wins, overTwo,
    meanPct: closed.length ? totalReturn / closed.length : null,
    accountPct: 100 * net / book.initial, maxDrawdown };
}

export function balances(book) {
  let pnl = 0, reserved = 0, open = 0;
  for (const order of book.orders) {
    if (order.exitAt != null) pnl += order.pnl;
    else { reserved += order.qty * order.entry * (1 + order.costPct / 100); open++; }
  }
  return { pnl, open, cash: book.initial + pnl - reserved, equity: book.initial + pnl };
}

export function openSignals(book, results, now, config) {
  if (!book.enabled || results?.tradePlan?.state !== 'LIVE' || results.simulatedAt) return;
  const { target: date, rows } = tradeShortlist(results, now);
  const known = new Set(book.orders.map(o => o.id));
  const held = new Set(book.orders.filter(o => o.exitAt == null).map(o => o.symbol));
  let { cash, equity } = balances(book);
  for (const { live, idea, reasons } of rows) {
    if (!live || reasons.length || held.has(idea.symbol)) continue;
    const quote = results.intraday.ltps[idea.symbol], entry = quote.ltp;
    const start = Date.parse(date + 'T' + idea.entryTime + ':00+05:30');
    if (!quote.fresh || quote.t * 1000 !== start || !(entry > 0 && idea.side * (entry - idea.chase) <= 0)) continue;
    const id = [date, idea.symbol, idea.key, idea.sigTime, idea.side].join('|');
    if (known.has(id)) continue;
    const costPct = results.settings.intradayCostPct;
    const levels = ticketAmounts(entry, idea.stop, idea.side,
      { ...results.settings, capital: equity, riskPerTradePct: 1, intradayLeverage: 1 }, true);
    if (!levels || levels.gain <= 0) continue;
    const qty = Math.min(levels.qty, Math.floor(cash / (entry * (1 + costPct / 100))));
    const target = round(levels.target, 2);
    if (qty < 1 || idea.side * (target - entry) <= entry * costPct / 100) continue;
    const alerts = Object.fromEntries(channels.map(ch => [ch, { state: config[ch + 'Enabled'] ? 'queued' : 'off' }]));
    book.orders.push({ id, date, symbol: idea.symbol, side: idea.side, rule: idea.key, setup: idea.setup, openedAt: now,
      entry, entryBar: quote.t, stop: idea.stop, target, qty, costPct, validUntil: idea.validUntil, alerts });
    held.add(idea.symbol);
    known.add(id);
    cash -= qty * entry * (1 + costPct / 100);
  }
}

// Entry-bar extremes can predate the observed fill. Only its completed close is
// actionable; subsequent completed bars use gap-aware, stop-first bracket exits.
export function settleOrder(order, candles, now) {
  if (order.exitAt != null) return;
  for (const b of candles) {
    if (b.t < order.entryBar || (b.t + 300) * 1000 > now || istDate(b.t) !== order.date) continue;
    const outcome = bracketExit(order.side, order.stop, order.target, b, b.t === order.entryBar);
    if (!outcome) continue;
    Object.assign(order, { exitAt: (b.t + 300) * 1000, ...outcome,
      pnl: round(order.qty * (order.side * (outcome.exit - order.entry) - order.entry * order.costPct / 100), 2) });
    return;
  }
}

export async function dispatchAlerts(book, config, persist, send = sendAlert, clock = Date.now) {
  for (const order of book.orders) for (const channel of channels) {
    const item = order.alerts[channel];
    if (!['queued','sending'].includes(item.state)) continue;
    const now = clock();
    const expires = Date.parse(order.date + 'T' + order.validUntil + ':00+05:30');
    if (item.state === 'sending' && channel === 'sms') item.state = 'unconfirmed';
    else if (!book.enabled || !config[channel + 'Enabled']) item.state = 'off';
    else if (order.exitAt != null || !(now < expires)) item.state = 'expired';
    else {
      if (item.retryAt > now) continue;
      item.state = 'sending';
      item.attempts = (item.attempts || 0) + 1;
      await persist(book);
      const key = createHash('sha256').update(order.id + '/' + channel).digest('hex');
      try {
        item.providerId = await send(channel, config, alertMessage(order), key);
        item.state = 'accepted';
        delete item.error;
      } catch (err) {
        item.error = err.hint || (err.status ? 'Provider HTTP ' + err.status : 'Provider acceptance unknown');
        const retry = err.status === 429 || (channel === 'email' && (!err.status || err.status >= 500));
        item.state = retry && item.attempts < 4 ? 'queued' : !err.status || err.status >= 500 ? 'unconfirmed' : 'failed';
        item.retryAt = clock() + 30000 * item.attempts;
      }
    }
    await persist(book);
  }
}
