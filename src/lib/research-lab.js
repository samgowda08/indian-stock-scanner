// R&D lab: new swing strategies (from the claude-trading-skills-india pack) tested honestly before
// they can ever be trusted. Nothing here changes the Orders page; it only reports.
//
// Method (all of it must pass):
//  - Same trade simulator as the app (next-bar entry, stop first, gaps fill at the open, costs).
//  - Walk-forward: rules are fixed in advance; trades are split by date into an earlier 60%
//    (in-sample) and a later 40% (out-of-sample). The later part must stand on its own.
//  - Year by year: most calendar years must be positive.
//  - Control: the same exits with RANDOM entries on the same stocks. A strategy must beat
//    random entries, otherwise its "edge" is just the market's drift.
//  - Still working: the last 12 months must be positive.
// Known bias: the universe is today's liquid NSE stocks (survivors), which flatters every result.
import { sma, ema, atr, rsi, highest, lowest, bollinger } from './indicators.js';
import { backtest, tradeStats } from './backtest.js';
import { istDate } from './util.js';

const fin = Number.isFinite;
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);

export const PASS_RULES = { minOosTrades: 100, minOosStocks: 30, minOosAvgR: 0.1, minOosPf: 1.3, minOosT: 2, minPositiveYears: 0.6, minEdgeOverRandomR: 0.05 };

/** Indicators each strategy needs, computed once per stock. */
export function prepare(candles, nifty = null) {
  const o = candles.map((b) => b.o), h = candles.map((b) => b.h), l = candles.map((b) => b.l), c = candles.map((b) => b.c), v = candles.map((b) => b.v), t = candles.map((b) => b.t);
  const d = t.map(istDate);
  let niftyC = null;
  if (nifty) { const m = new Map(nifty.map((b) => [istDate(b.t), b.c])); niftyC = d.map((x) => m.get(x) ?? NaN); }
  return {
    bars: { o, h, l, c, t }, v, d, niftyC,
    sma50: sma(c, 50), sma150: sma(c, 150), sma200: sma(c, 200), ema10: ema(c, 10), ema20: ema(c, 20), ema50: ema(c, 50),
    atr14: atr(h, l, c, 14), rsi2: rsi(c, 2), volSma50: sma(v, 50), volSma10: sma(v, 10),
    hi252: highest(h, 252), lo252: lowest(l, 252), hi20: highest(h, 20), lo20: lowest(l, 20), bb: bollinger(c, 20, 2),
  };
}

const rangePos = (P, i) => (P.bars.h[i] > P.bars.l[i] ? (P.bars.c[i] - P.bars.l[i]) / (P.bars.h[i] - P.bars.l[i]) : 0.5);

/** Each strategy: at bar i (data up to its close), return a signal for the next bar or undefined. */
export const STRATEGIES = [
  {
    key: 'VCP_L', name: 'VCP / flat-base breakout (Stage 2)', skill: 'breakout-planner', maxBars: 60, exit: (P) => (j) => P.bars.c[j] < P.sma50[j],
    rule: 'Stage-2 trend template (close > 50 > 150 > 200-day averages, 200-day rising for a month, within 25% of the 52-week high and 30%+ above the low). A tight 20-day base (range ≤ 12%) with drying volume, then a close above the base on ≥ 1.5× volume in the upper half of the day. Buy next open; stop under the base (max 8%); exit on a close below the 50-day average or after 60 days.',
    signal(P, i) {
      const { c, h, l } = P.bars;
      if (i < 260 || !(P.sma200[i - 20] > 0)) return;
      if (!(c[i] > P.sma50[i] && P.sma50[i] > P.sma150[i] && P.sma150[i] > P.sma200[i] && P.sma200[i] > P.sma200[i - 20])) return;
      if (!(c[i] >= 0.75 * P.hi252[i] && c[i] >= 1.3 * P.lo252[i])) return;
      const bh = P.hi20[i - 1], bl = P.lo20[i - 1];
      if (!((bh - bl) / bh <= 0.12 && P.volSma10[i - 1] < 0.8 * P.volSma50[i - 1])) return;
      if (!(c[i] > bh && P.v[i] >= 1.5 * P.volSma50[i] && rangePos(P, i) >= 0.5)) return;
      const stop = Math.max(bl, c[i] * 0.92);
      return { key: 'VCP_L', side: 1, entry: { type: 'open', maxGapAtr: 0.75 }, ref: c[i], stop, atr: P.atr14[i] };
    },
  },
  {
    key: 'EP_L', name: 'Episodic pivot (gap-up on huge volume)', skill: 'momentum-scanner', maxBars: 20, exit: (P) => (j) => P.bars.c[j] < P.ema20[j],
    rule: 'The day opens ≥ 4% above the previous close on ≥ 3× average volume, closes above its open in the upper half of its range, above the 50-day average. Buy next open; stop under the gap day\'s low; exit on a close below the 20-day EMA or after 20 days.',
    signal(P, i) {
      const { o, c, l } = P.bars;
      if (i < 60) return;
      if (!(o[i] >= c[i - 1] * 1.04 && P.v[i] >= 3 * P.volSma50[i - 1] && c[i] > o[i] && rangePos(P, i) >= 0.5 && c[i] > P.sma50[i])) return;
      return { key: 'EP_L', side: 1, entry: { type: 'open', maxGapAtr: 1 }, ref: c[i], stop: l[i], atr: P.atr14[i] };
    },
  },
  {
    key: 'RSL_L', name: 'Relative-strength leader, 20-day high', skill: 'momentum-scanner / sector-rotation', maxBars: 60, exit: (P) => (j) => P.bars.c[j] < P.ema50[j],
    rule: 'The stock beat NIFTY by ≥ 15 percentage points over 63 trading days, trades above its 200-day average, and closes at a new 20-day high. Buy next open; stop 2 ATR below; exit on a close below the 50-day EMA or after 60 days.',
    signal(P, i) {
      const { c } = P.bars;
      if (i < 210 || !P.niftyC || !(P.niftyC[i] > 0 && P.niftyC[i - 63] > 0)) return;
      const rs = c[i] / c[i - 63] - P.niftyC[i] / P.niftyC[i - 63];
      if (!(rs >= 0.15 && c[i] > P.sma200[i] && c[i] > P.hi20[i - 1])) return;
      return { key: 'RSL_L', side: 1, entry: { type: 'open', maxGapAtr: 0.75 }, ref: c[i], stop: c[i] - 2 * P.atr14[i], atr: P.atr14[i] };
    },
  },
  {
    key: 'WASH_L', name: 'Washout reversal in a long-term uptrend', skill: 'exhaustion-reversal', maxBars: 10, exit: (P) => (j) => P.bars.c[j] > P.ema10[j],
    rule: 'Above the 200-day average, the stock falls ≥ 3 ATR in 5 days to below the lower Bollinger band with 2-day RSI < 5. Buy next open; stop 1 ATR under the washout low; exit on a close above the 10-day EMA or after 10 days.',
    signal(P, i) {
      const { c, l } = P.bars;
      if (i < 210) return;
      if (!(c[i] > P.sma200[i] && c[i - 5] - c[i] >= 3 * P.atr14[i] && c[i] < P.bb.lower[i] && P.rsi2[i] < 5)) return;
      return { key: 'WASH_L', side: 1, entry: { type: 'open', maxGapAtr: 1 }, ref: c[i], stop: l[i] - P.atr14[i], atr: P.atr14[i] };
    },
  },
];

/** Deterministic PRNG for the random-entry control. */
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let x = Math.imul(a ^ (a >>> 15), a | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }; }

/** Run one strategy on one prepared stock: real signals and a random-entry control with the same count. */
export function runOne(strategy, P, { costPct, seed = 7 }) {
  const n = P.bars.c.length;
  const exitRule = strategy.exit(P);
  const signals = new Array(n);
  const riskFracs = [];
  for (let i = 0; i < n - 1; i++) {
    const s = strategy.signal(P, i);
    if (!s) continue;
    signals[i] = { ...s, maxBars: strategy.maxBars, exitRule };
    riskFracs.push((s.ref - s.stop) / s.ref);
  }
  const real = backtest(P.bars, signals, { costPct }).trades;
  // control: the same number of entries on random days, same exit rule, same hold, the stock's
  // median stop distance. If the strategy cannot beat this, its edge is just the market's drift.
  const rand = rng(seed + n);
  const control = new Array(n);
  const eligible = [];
  for (let i = 210; i < n - 1; i++) if (P.atr14[i] > 0) eligible.push(i);
  const sorted = riskFracs.sort((x, y) => x - y);
  const riskFrac = sorted.length ? Math.min(0.15, Math.max(0.01, sorted[Math.floor(sorted.length / 2)])) : 0;
  for (let k = 0; k < riskFracs.length && eligible.length; k++) {
    const i = eligible[Math.floor(rand() * eligible.length)];
    const c = P.bars.c[i];
    control[i] = { key: 'RANDOM', side: 1, entry: { type: 'open', maxGapAtr: 1 }, ref: c, stop: c * (1 - riskFrac), atr: P.atr14[i], maxBars: strategy.maxBars, exitRule };
  }
  const ctrl = backtest(P.bars, control, { costPct }).trades;
  return { real, ctrl };
}

const statsOf = (trades) => {
  const s = tradeStats(trades);
  if (!s.n) return { n: 0 };
  const rs = trades.map((x) => x.r);
  const mean = rs.reduce((a, b) => a + b, 0) / rs.length;
  const sd = Math.sqrt(rs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, rs.length - 1));
  return { n: s.n, winRate: r2(s.winRate), avgR: r2(s.avgR), pf: r2(s.pf), expectancyPct: r2(s.expectancy), tR: r2(sd > 0 ? mean / (sd / Math.sqrt(rs.length)) : 0), avgBars: r2(s.avgBars), maxDDPct: r2(s.maxDD) };
};

/** Judge one strategy from all its trades (each with .symbol, .entryT). Pure (tested). */
export function evaluate(trades, controlTrades, { splitT, recentT, rules = PASS_RULES }) {
  const byT = (a, b) => a.entryT - b.entryT;
  trades = [...trades].sort(byT);
  const ins = trades.filter((x) => x.entryT < splitT), oos = trades.filter((x) => x.entryT >= splitT), recent = trades.filter((x) => x.entryT >= recentT);
  const ctrlOos = controlTrades.filter((x) => x.entryT >= splitT);
  const years = {};
  for (const x of trades) (years[istDate(x.entryT).slice(0, 4)] ||= []).push(x);
  const yearStats = Object.fromEntries(Object.entries(years).sort().map(([y, arr]) => [y, statsOf(arr)]));
  const yearVals = Object.values(yearStats).filter((s) => s.n >= 10);
  const S = { all: statsOf(trades), inSample: statsOf(ins), outOfSample: statsOf(oos), last12m: statsOf(recent), randomOos: statsOf(ctrlOos), years: yearStats,
    oosStocks: new Set(oos.map((x) => x.symbol)).size, positiveYears: yearVals.length ? r2(yearVals.filter((s) => s.avgR > 0).length / yearVals.length) : 0 };
  const o = S.outOfSample, reasons = [];
  if (!(o.n >= rules.minOosTrades)) reasons.push(`only ${o.n || 0} out-of-sample trades (needs ${rules.minOosTrades})`);
  if (!(S.oosStocks >= rules.minOosStocks)) reasons.push(`only ${S.oosStocks} stocks out-of-sample (needs ${rules.minOosStocks})`);
  if (o.n && !(o.avgR >= rules.minOosAvgR)) reasons.push(`out-of-sample ${o.avgR}R per trade after costs (needs ${rules.minOosAvgR})`);
  if (o.n && !(o.pf >= rules.minOosPf)) reasons.push(`out-of-sample profit factor ${o.pf} (needs ${rules.minOosPf})`);
  if (o.n && !(o.tR >= rules.minOosT)) reasons.push(`out-of-sample t-statistic ${o.tR} (needs ${rules.minOosT}: could be luck)`);
  if (!(S.inSample.avgR > 0)) reasons.push(`in-sample ${S.inSample.avgR ?? '—'}R (must also be positive)`);
  if (!(S.positiveYears >= rules.minPositiveYears)) reasons.push(`${Math.round(S.positiveYears * 100)}% of years positive (needs ${rules.minPositiveYears * 100}%)`);
  if (!(S.last12m.avgR > 0)) reasons.push(`last 12 months ${S.last12m.avgR ?? '—'}R (must still be working)`);
  const edge = o.n && S.randomOos.n ? r2(o.avgR - S.randomOos.avgR) : null;
  if (edge == null || !(edge >= rules.minEdgeOverRandomR)) reasons.push(`beats random entries by ${edge ?? '—'}R (needs ${rules.minEdgeOverRandomR})`);
  return { ...S, edgeOverRandom: edge, pass: reasons.length === 0, reasons };
}

/**
 * Run the lab on a list of { symbol, candles } with NIFTY candles. Returns a report per strategy.
 * `onProgress(k, n)` reports stocks done.
 */
export function runLab(stocks, nifty, { costPct = 0.35, onProgress = () => {} } = {}) {
  const pooled = Object.fromEntries(STRATEGIES.map((s) => [s.key, { real: [], ctrl: [] }]));
  let minT = Infinity, maxT = -Infinity;
  stocks.forEach(({ symbol, candles }, k) => {
    if (candles.length < 300) return;
    const P = prepare(candles, nifty);
    minT = Math.min(minT, P.bars.t[0]); maxT = Math.max(maxT, P.bars.t[P.bars.t.length - 1]);
    for (const s of STRATEGIES) {
      const { real, ctrl } = runOne(s, P, { costPct });
      for (const x of real) pooled[s.key].real.push({ ...x, symbol });
      for (const x of ctrl) pooled[s.key].ctrl.push({ ...x, symbol });
    }
    onProgress(k + 1, stocks.length);
  });
  // the first 260 bars are warm-up; split the tradable span 60/40
  const start = minT + 260 * 86400 * 1.45;
  const splitT = start + 0.6 * (maxT - start);
  const recentT = maxT - 365 * 86400;
  return {
    period: { from: istDate(minT), to: istDate(maxT), split: istDate(splitT) }, stocks: stocks.length, costPct, rules: PASS_RULES,
    strategies: STRATEGIES.map((s) => ({ key: s.key, name: s.name, skill: s.skill, rule: s.rule, ...evaluate(pooled[s.key].real, pooled[s.key].ctrl, { splitT, recentT }) })),
  };
}
