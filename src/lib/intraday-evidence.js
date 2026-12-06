import { tradeStats } from './backtest.js';
import { istDate } from './util.js';

export const EVIDENCE_VERSION = 'intraday-forward-v1';
export const PASSED = 'Passed evidence checks';
const avg = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const summary = rows => {
  const stats = tradeStats(rows);
  return { n: stats.n, wins: stats.wins || 0, avg: stats.expectancy ?? null, pf: stats.pf ?? null,
    days: new Set(rows.map(t => istDate(t.exitT))).size };
};

function legacy(stats) {
  if (!stats.n) return 'No data';
  if (stats.pf >= 1.2 && stats.tstat >= 1) return 'Promising';
  return stats.pf >= 1 ? 'Unproven' : 'Losing';
}

function classify(history, shadow) {
  const stats = tradeStats(history);
  const daily = new Map();
  for (const t of history) {
    const date = istDate(t.exitT);
    if (!daily.has(date)) daily.set(date, []);
    daily.get(date).push(t.retPct);
  }
  const dailyReturns = [...daily.values()].map(avg);
  const days = dailyReturns.length;
  const support = summary(shadow);
  const report = { legacy: legacy(stats), n: stats.n, days, support, candidate: false };
  if (stats.n < 30 || days < 20) return { ...report, label: 'Limited history' };
  const recent = avg(dailyReturns.slice(-10)), earlier = avg(dailyReturns.slice(0,-10));
  const mean = avg(dailyReturns);
  const se = Math.sqrt(dailyReturns.reduce((s,x) => s + (x-mean)**2, 0) / (days*(days-1)));
  Object.assign(report, { recent, earlier, dailyMean: mean, daySE: se });
  if (stats.expectancy <= 0 || recent <= 0) return { ...report, label: 'Negative net record' };
  if (earlier <= 0 || stats.pf < 1.2 || mean <= 2*se) return { ...report, label: 'Inconclusive' };
  report.candidate = true;
  if (support.n < 15 || support.days < 5 || !(support.avg > 0 && support.pf > 1)) {
    return { ...report, label: 'Awaiting forward support' };
  }
  return { ...report, label: PASSED };
}

// Label every strategy before reading that day's outcomes. Shadow observations
// accrue for history-screen passes even while the final forward gate withholds entries.
export function auditSignals(tradesByKey, sessionDates, focus) {
  const output = { version: EVIDENCE_VERSION, current: {}, next: {}, buckets: [], first: null, last: null };
  const dates = [...new Set(sessionDates)].filter(d => d <= focus).sort();
  const grouped = new Map();
  function add(scheme, label, trades) {
    if (!trades.length) return;
    const key = scheme + '/' + label;
    if (!grouped.has(key)) grouped.set(key, { scheme, label, rows: [] });
    grouped.get(key).rows.push(...trades);
  }
  for (const [key, trades] of Object.entries(tradesByKey)) {
    const byDay = new Map();
    for (const trade of trades) {
      if (!Number.isFinite(trade.retPct)) continue;
      const d = istDate(trade.exitT);
      if (!byDay.has(d)) byDay.set(d, []);
      byDay.get(d).push(trade);
    }
    const history = [], shadow = [], stockHistory = new Map();
    dates.forEach((date, i) => {
      const evidence = classify(history, shadow);
      if (date === focus) output.current[key] = evidence;
      const closed = byDay.get(date) || [];
      if (i >= 20) {
        output.first ||= date;
        output.last = date;
        add('Previous', evidence.legacy, closed);
        add('Revised', evidence.label, closed);
        const selected = closed.filter(t => evidence.label === PASSED && stockEligible(tradeStats(stockHistory.get(t.symbol) || [])));
        add('Stock and strategy', 'Eligible setups', selected);
      }
      if (evidence.candidate) shadow.push(...closed);
      for (const t of closed) {
        if (!stockHistory.has(t.symbol)) stockHistory.set(t.symbol, []);
        stockHistory.get(t.symbol).push(t);
      }
      history.push(...closed);
    });
    output.next[key] = classify(history, shadow);
  }
  output.buckets = [...grouped.values()].map(({ scheme, label, rows }) => ({
    scheme, label, ...summary(rows),
    overTwo: rows.filter(t => t.retPct > 2).length,
    losses: rows.filter(t => t.retPct < 0).length,
    worst: rows.reduce((value, t) => Math.min(value, t.retPct), Infinity),
  }));
  return output;
}

export function stockEligible(stats) {
  return stats?.n >= 5 && stats.expectancy > 0 && stats.avgR > 0 && stats.pf > 1;
}
