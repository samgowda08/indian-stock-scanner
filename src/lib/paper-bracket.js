import { istMinutes, round } from './util.js';
import { tradeStats } from './backtest.js';

// On a forming entry candle the time of each extreme relative to the fill is unknown.
export function bracketExit(side, stop, target, bar, entryBar) {
  if (![bar.o, bar.h, bar.l, bar.c].every(p => Number.isFinite(p) && p > 0)) return null;
  if (istMinutes(bar.t) >= 915) return { reason: 'Session exit', exit: bar.o };
  if (!entryBar && side * (bar.o - stop) <= 0) return { reason: 'Stop', exit: bar.o };
  if (!entryBar && side * (bar.o - target) >= 0) return { reason: 'Target', exit: target };
  const adverse = entryBar ? bar.c : side === 1 ? bar.l : bar.h;
  if (side * (adverse - stop) <= 0) return { reason: 'Stop', exit: entryBar ? bar.c : stop };
  const favourable = entryBar ? bar.c : side === 1 ? bar.h : bar.l;
  if (side * (favourable - target) >= 0) return { reason: 'Target', exit: target };
  return null;
}

// Each intraday rule produces at most one entry per symbol per session.
// Reuse the strategy simulator's accepted entries, then follow our own bracket past its exits.
export function paperBracketEvidence(X, entries, costPct) {
  const trades = [];
  let incomplete = 0;
  for (const { side, entry, entryIdx, stop: rawStop } of entries) {
    const stop = round(rawStop, 2);
    const risk = side * (entry - stop);
    const target = round(entry + side * 2 * risk, 2);
    if (!(risk > 0 && target > 0 && side * (target - entry) > entry * costPct / 100)) continue;
    let outcome = null;
    for (let i = entryIdx; i < X.t.length && X.d[i] === X.d[entryIdx]; i++) {
      if (i > entryIdx && X.t[i] !== X.t[i-1] + 300) break;
      const bar = { t: X.t[i], o: X.o[i], h: X.h[i], l: X.l[i], c: X.c[i] };
      if (![bar.o, bar.h, bar.l, bar.c].every(p => Number.isFinite(p) && p > 0)) break;
      outcome = bracketExit(side, stop, target, bar, i === entryIdx);
      if (outcome) break;
    }
    if (!outcome) { incomplete++; continue; }
    trades.push({ retPct: 100 * side * (outcome.exit - entry) / entry - costPct, reason: outcome.reason });
  }
  const stats = tradeStats(trades), recent = tradeStats(trades.slice(Math.floor(trades.length * 2 / 3)));
  return { model: 'paper-bracket-v1', n: stats.n, wins: stats.wins || 0, pf: stats.pf, avg: stats.expectancy,
    targets: trades.filter(t => t.reason === 'Target').length, incomplete, recentN: recent.n, recentAvg: recent.expectancy };
}
