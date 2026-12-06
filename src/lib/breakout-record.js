import { evidenceChecks } from '../../public/js/trade-evidence.js';
import { istDate } from './util.js';

const money = value => Math.round(value * 100) / 100;

export function breakoutPlan(bar, atr) {
  const trigger = money(Math.max(bar.h, bar.c) * 1.001);
  const stop = money(trigger - Math.min(2 * atr, trigger * 0.1));
  return { trigger, stop, stopDist: money(trigger - stop) };
}

/** One position at a time. Signals use the previous completed bar. On an ambiguous
 * entry bar count the stop first. A close-based exit executes at the next open. */
export function breakoutRecord(bars, atr, ema20, { costPct, hold }) {
  if (!Number.isFinite(costPct) || costPct < 0 || !Number.isInteger(hold) || hold < 1) {
    throw new Error('Invalid breakout cost or holding period.');
  }
  const returns = [];
  let trade = null, firstEntry = null, lastExit = null;
  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i];
    if (!trade) {
      if (!(atr[i - 1] > 0 && Number.isFinite(ema20[i - 1]))) continue;
      const plan = breakoutPlan(bars[i - 1], atr[i - 1]);
      if (!(plan.stopDist > 0) || bar.o > plan.trigger || bar.h < plan.trigger) continue;
      trade = { ...plan, start: i, trailing: false, sellNextOpen: false };
    }
    let exit;
    if (trade.start < i && (trade.sellNextOpen || bar.o <= trade.stop)) exit = bar.o;
    else if (bar.l <= trade.stop) exit = trade.stop;
    else if (i - trade.start + 1 >= hold) exit = bar.c;
    if (exit !== undefined) {
      returns.push(Math.round(((exit / trade.trigger - 1) * 100 - costPct) * 1e8) / 1e8);
      firstEntry ??= istDate(bars[trade.start].t);
      lastExit = istDate(bar.t);
      trade = null;
    } else {
      if (bar.h >= trade.trigger + trade.stopDist) trade.trailing = true;
      trade.sellNextOpen = trade.trailing && bar.c < ema20[i];
    }
  }
  const n = returns.length, recentN = Math.ceil(n / 3);
  const sum = values => values.reduce((a, b) => a + b, 0);
  const gains = sum(returns.filter(r => r > 0)), losses = -sum(returns.filter(r => r < 0));
  const pf = losses > 0 ? gains / losses : null;
  const record = { n, firstEntry, lastExit, costPct, pending: !!trade, recentN, pf,
    wins: returns.filter(r => r > 0).length, aboveTwo: returns.filter(r => r > 2).length,
    avg: n ? (gains - losses) / n : null, recentAvg: n ? sum(returns.slice(-recentN)) / recentN : null,
    worst: n ? Math.min(...returns) : null };
  const reasons = evidenceChecks({ ...record, pf: losses === 0 && gains > 0 ? Infinity : pf });
  const passesHistory = reasons.length === 0;
  if (trade) reasons.push('The breakout rule is still tracking an earlier position in this stock');
  return { ...record, passesHistory, pass: reasons.length === 0, reasons };
}
