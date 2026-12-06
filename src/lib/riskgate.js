// Risk gate (adapted from the day-trader-skill pack's Risk Manager for NSE intraday).
// Every ENTER NOW idea gets PASS or BLOCK with the reason, before the user ever acts on it.
// Ideas are checked in score order as if each passed one were taken, so a batch that is fine
// idea by idea but breaks a daily limit together is caught. Exits are never blocked.
// The day's count uses the app's own suggested trades (it cannot see your broker account).
import { istParts } from './util.js';

const r2 = (x) => Math.round(x * 100) / 100;
const OPEN_ENTRIES = 9 * 60 + 30, LAST_ENTRY = 15 * 60;

export function riskLimits(settings) {
  const perTrade = (settings.capital * settings.riskPerTradePct) / 100;
  return {
    perTrade,
    daily: settings.maxDailyLossInr > 0 ? settings.maxDailyLossInr : 3 * perTrade,
    trades: settings.maxTradesPerDay > 0 ? settings.maxTradesPerDay : 3,
    leverage: settings.intradayLeverage || 5,
    capital: settings.capital,
    allowShort: settings.allowShort !== false,
    blocked: new Set(String(settings.blockedSymbols || '').toUpperCase().split(/[\s,]+/).filter(Boolean)),
  };
}

/** Quantity that risks at most `perTrade` at the stop, capped by capital × leverage. */
export function sizeFor(price, stop, L) {
  const per = Math.abs(price - stop);
  if (!(per > 0) || !(price > 0)) return 0;
  return Math.max(0, Math.min(Math.floor(L.perTrade / per), Math.floor((L.capital * L.leverage) / price)));
}

/** Plain order ticket text for the user to place at their broker (nothing is sent anywhere). */
export function ticket(idea, qty) {
  const verb = idea.side === 1 ? 'BUY' : 'SELL (short)';
  const exitVerb = idea.side === 1 ? 'SELL' : 'BUY';
  return [
    `${verb} ${qty} ${idea.symbol} · NSE · Intraday (MIS) · LIMIT ${idea.chase ?? idea.entry} (do not chase beyond it)`,
    `${exitVerb} ${qty} ${idea.symbol} · Stop-loss market (SL-M) · trigger ${idea.stop}`,
    `Square off by 15:15 if the stop has not been hit.${idea.t2 ? ` Optional objectives: ${idea.t1} (1R) / ${idea.t2} (2R).` : ''}`,
  ].join('\n');
}

/**
 * Check ENTER NOW ideas. `takenToday` = the app's suggested trades already entered today (open or closed).
 * Mutates each idea with { risk: { verdict, reasons, qty, maxLoss, measuredFrom, dayBefore }, ticket }.
 */
export function gateIdeas(ideas, { settings, takenToday = [], nowMs = Date.now() }) {
  const L = riskLimits(settings);
  const now = istParts(nowMs).minutes;
  // the full max loss of every entry already taken today counts, win or lose (conservative)
  let trades = takenToday.length;
  let used = takenToday.reduce((s, t) => s + sizeFor(t.entry, t.stop, L) * Math.abs(t.entry - t.stop), 0);
  for (const idea of [...ideas].sort((a, b) => b.score - a.score)) {
    const reasons = [];
    // measure risk from the worse of the tested entry and the latest price (a run-up cannot hide risk)
    const price = idea.side === 1 ? Math.max(idea.entry, idea.ltp ?? idea.entry) : Math.min(idea.entry, idea.ltp ?? idea.entry);
    const per = idea.side * (price - idea.stop);
    const qty = per > 0 ? sizeFor(price, idea.stop, L) : 0;
    const maxLoss = qty * Math.max(per, 0);
    if (L.blocked.has(idea.symbol)) reasons.push(`${idea.symbol} is on your blocked list.`);
    if (idea.side === -1 && !L.allowShort) reasons.push('Short selling is switched off in Settings.');
    if (now < OPEN_ENTRIES || now >= LAST_ENTRY) reasons.push('Outside the entry window (09:30–15:00).');
    if (!(per > 0)) reasons.push('Price is already at or beyond the stop.');
    else if (qty < 1) reasons.push(`One share risks ₹${r2(per)}, more than your ₹${r2(L.perTrade)} max loss per trade.`);
    if (trades >= L.trades) reasons.push(`Already ${trades} of ${L.trades} trades today.`);
    if (used + maxLoss > L.daily + 0.005) reasons.push(`₹${r2(used)} already at risk today + ₹${r2(maxLoss)} would exceed your ₹${r2(L.daily)} daily loss limit.`);
    const verdict = reasons.length ? 'BLOCK' : 'PASS';
    idea.risk = {
      verdict, reasons, qty, maxLoss: r2(maxLoss), measuredFrom: r2(price),
      dayBefore: { trades, of: L.trades, riskUsed: r2(used), dailyLimit: r2(L.daily) },
    };
    idea.ticket = verdict === 'PASS' ? ticket(idea, qty) : null;
    if (verdict === 'PASS') { trades++; used += maxLoss; }
  }
  return ideas;
}
