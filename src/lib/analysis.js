// Per-stock daily analysis: technical rating, trend, patterns, levels, swing backtests.
import { computeDailyIndicators } from './indicators.js';
import { candlePatterns } from './patterns.js';
import { pivots, swingLevels, cprWidthSeries } from './levels.js';
import { SWING_STRATEGIES, swingSignals } from './strategies/swing.js';
import { backtest, tradeStats, targetEvidence } from './backtest.js';
import { istDate } from './util.js';

const fin = Number.isFinite;

export function toArrays(candles) {
  return {
    t: candles.map((b) => b.t), d: candles.map((b) => b.d ?? istDate(b.t)),
    o: candles.map((b) => b.o), h: candles.map((b) => b.h), l: candles.map((b) => b.l),
    c: candles.map((b) => b.c), v: candles.map((b) => b.v),
  };
}

/** TradingView-style summary: votes from moving averages and oscillators. */
export function technicalRating(x, i) {
  const votes = [];
  const add = (name, value, vote, note) => votes.push({ name, value, vote, note });
  const c = x.c[i];
  for (const [k, label] of [['ema10', 'EMA 10'], ['ema20', 'EMA 20'], ['ema50', 'EMA 50'], ['ema100', 'EMA 100'], ['ema200', 'EMA 200']]) {
    if (fin(x[k][i])) add(label, x[k][i], c > x[k][i] ? 1 : c < x[k][i] ? -1 : 0, c > x[k][i] ? 'Price above' : 'Price below');
  }
  if (fin(x.ema50[i])) add('EMA 20 vs 50', x.ema20[i] - x.ema50[i], x.ema20[i] > x.ema50[i] ? 1 : -1, x.ema20[i] > x.ema50[i] ? '20 above 50' : '20 below 50');
  if (fin(x.ema200[i])) add('EMA 50 vs 200', x.ema50[i] - x.ema200[i], x.ema50[i] > x.ema200[i] ? 1 : -1, x.ema50[i] > x.ema200[i] ? 'Golden alignment' : 'Death alignment');
  const r = x.rsi14[i];
  if (fin(r)) add('RSI 14', r, r > 55 && r < 75 ? 1 : r < 45 && r > 25 ? -1 : 0, r >= 75 ? 'Overbought' : r <= 25 ? 'Oversold' : r > 55 ? 'Bullish zone' : r < 45 ? 'Bearish zone' : 'Neutral');
  if (fin(x.macdSig[i])) add('MACD', x.macdHist[i], x.macd[i] > x.macdSig[i] ? 1 : -1, x.macd[i] > x.macdSig[i] ? 'Above signal' : 'Below signal');
  if (fin(x.stochD[i])) {
    const k = x.stochK[i], d = x.stochD[i];
    add('Stochastic', k, k > d && k < 80 ? 1 : k < d && k > 20 ? -1 : 0, k >= 80 ? 'Overbought' : k <= 20 ? 'Oversold' : k > d ? 'Rising' : 'Falling');
  }
  if (fin(x.adx[i])) add('ADX / DMI', x.adx[i], x.adx[i] >= 20 ? (x.pdi[i] > x.mdi[i] ? 1 : -1) : 0, x.adx[i] >= 20 ? (x.pdi[i] > x.mdi[i] ? 'Trending up' : 'Trending down') : 'No trend');
  if (x.stDir[i]) add('Supertrend', x.st[i], x.stDir[i], x.stDir[i] > 0 ? 'Bullish' : 'Bearish');
  if (fin(x.roc20[i])) add('ROC 20', x.roc20[i], x.roc20[i] > 0 ? 1 : x.roc20[i] < 0 ? -1 : 0, `${x.roc20[i] > 0 ? '+' : ''}${x.roc20[i].toFixed(1)}% in 20 days`);
  if (i >= 20) {
    let s = 0; for (let k = i - 19; k <= i; k++) s += x.obv[k];
    const obvAvg = s / 20;
    add('OBV trend', x.obv[i] - obvAvg, x.obv[i] > obvAvg ? 1 : -1, x.obv[i] > obvAvg ? 'Accumulation' : 'Distribution');
  }
  const buys = votes.filter((v) => v.vote > 0).length, sells = votes.filter((v) => v.vote < 0).length;
  const score = votes.length ? ((buys - sells) / votes.length) * 100 : 0;
  const label = score >= 50 ? 'Strong Buy' : score >= 15 ? 'Buy' : score > -15 ? 'Neutral' : score > -50 ? 'Sell' : 'Strong Sell';
  return { score: Math.round(score), label, buys, sells, neutral: votes.length - buys - sells, votes };
}

function trendOf(c, ma, maPrev) {
  if (!fin(ma) || !fin(maPrev)) return 'n/a';
  if (c > ma && ma > maPrev) return 'Up';
  if (c < ma && ma < maPrev) return 'Down';
  return 'Sideways';
}

/**
 * Full daily analysis on COMPLETED bars.
 * opts: { costPct, priors (key -> avgR), detail }
 */
export function analyzeDaily(A, opts = {}) {
  const x = computeDailyIndicators(A);
  x.t = A.t;
  x.d = A.d;
  // market breadth (share of the universe above its 50-EMA) per date, used by the buy filters
  if (opts.breadth) x.breadth = A.d.map((d) => opts.breadth.get(d));
  const n = A.c.length, i = n - 1;
  const c = A.c[i];
  const rating = technicalRating(x, i);
  const trend = {
    short: trendOf(c, x.ema20[i], x.ema20[i - 5]),
    medium: trendOf(c, x.ema50[i], x.ema50[i - 10]),
    long: trendOf(c, x.ema200[i], x.ema200[i - 20]),
  };
  const patterns = candlePatterns(A, i);
  const pv = pivots(A.h[i], A.l[i], A.c[i]);
  const cpr = cprWidthSeries(A.h, A.l, A.c);
  let narrower = 0, cnt = 0;
  for (let k = Math.max(0, n - 60); k < n; k++) { cnt++; if (cpr[k] < cpr[i]) narrower++; }
  const cprRank = cnt > 1 ? narrower / (cnt - 1) : 0.5;
  const sr = swingLevels(A.h, A.l, A.c, x.atr14[i]);
  let val = 0, vol = 0, m = 0;
  for (let k = Math.max(0, n - 20); k < n; k++) { val += A.c[k] * A.v[k]; vol += A.v[k]; m++; }
  // daily log-return volatility (last 60 sessions) for expected ranges
  const lr = [];
  for (let k = Math.max(1, n - 60); k < n; k++) lr.push(Math.log(A.c[k] / A.c[k - 1]));
  const mu = lr.reduce((s, z) => s + z, 0) / (lr.length || 1);
  const sigma = Math.sqrt(lr.reduce((s, z) => s + (z - mu) ** 2, 0) / Math.max(1, lr.length - 1));
  const pct = (k) => (i - k >= 0 ? (c / A.c[i - k] - 1) * 100 : null);

  const swing = {};
  for (const strat of SWING_STRATEGIES) {
    const signals = swingSignals(strat, x);
    const bt = backtest(x, signals, { costPct: opts.costPct ?? 0.35 });
    swing[strat.key] = {
      targetTest: strat.recommended && bt.newSignal ? targetEvidence(x, signals, { costPct: opts.costPct ?? 0.35 }) : null,
      stats: tradeStats(bt.trades),
      open: bt.open,
      newSignal: bt.newSignal,
      trades: opts.detail ? bt.trades : undefined,
      lastTrades: bt.trades.slice(-5),
      tradesForAgg: bt.trades,
    };
  }

  const st = x.stDir;
  const exitFlags = [];
  if (st[i] === -1 && st[i - 1] === 1) exitFlags.push('Supertrend turned bearish');
  if (fin(x.ema50[i - 1]) && c < x.ema50[i] && A.c[i - 1] >= x.ema50[i - 1]) exitFlags.push('Closed below 50-EMA');
  if (fin(x.ema200[i - 1]) && c < x.ema200[i] && A.c[i - 1] >= x.ema200[i - 1]) exitFlags.push('Closed below 200-EMA');
  const entryFlags = [];
  if (st[i] === 1 && st[i - 1] === -1) entryFlags.push('Supertrend turned bullish');
  if (fin(x.ema50[i - 1]) && c > x.ema50[i] && A.c[i - 1] <= x.ema50[i - 1]) entryFlags.push('Closed above 50-EMA');
  if (fin(x.ema200[i - 1]) && c > x.ema200[i] && A.c[i - 1] <= x.ema200[i - 1]) entryFlags.push('Closed above 200-EMA');
  if (x.bbWidthRank[i] <= 0.1) entryFlags.push('Bollinger squeeze (volatility at 6-month low)');

  return {
    x, n, i,
    lastDate: A.d[i],
    last: { o: A.o[i], h: A.h[i], l: A.l[i], c, v: A.v[i], prevClose: A.c[i - 1], chgPct: pct(1) },
    perf: { r1: pct(1), r5: pct(5), r20: pct(20), r60: pct(60), r250: pct(250) },
    ind: {
      ema20: x.ema20[i], ema50: x.ema50[i], ema200: x.ema200[i], sma200: x.sma200[i],
      rsi14: x.rsi14[i], rsi2: x.rsi2[i], macd: x.macd[i], macdSig: x.macdSig[i], macdHist: x.macdHist[i],
      adx: x.adx[i], pdi: x.pdi[i], mdi: x.mdi[i], atr: x.atr14[i], atrPct: (x.atr14[i] / c) * 100,
      bbUpper: x.bbUpper[i], bbLower: x.bbLower[i], bbPctB: x.bbPctB[i], bbWidthRank: x.bbWidthRank[i],
      st: x.st[i], stDir: x.stDir[i], stochK: x.stochK[i], stochD: x.stochD[i],
      volRatio: fin(x.volSma20[i]) && x.volSma20[i] > 0 ? A.v[i] / x.volSma20[i] : null,
      hi52: x.hh252[i], lo52: x.ll252[i],
    },
    rating, trend, patterns,
    levels: { pivots: pv, cprRank, supports: sr.supports, resistances: sr.resistances, pdh: A.h[i], pdl: A.l[i], pdc: c },
    liquidity: { avgVol20: vol / m, avgValCr: val / m / 1e7 },
    sigma,
    swing, exitFlags, entryFlags,
  };
}

/** Plain-language chart read-out for the stock page. */
export function narrative(an) {
  const { ind, trend, rating, patterns, levels, perf, last } = an;
  const f = (v, dp = 2) => (fin(v) ? v.toLocaleString('en-IN', { maximumFractionDigits: dp, minimumFractionDigits: dp }) : '—');
  const lines = [];
  const dist50 = fin(ind.ema50) ? ((last.c / ind.ema50 - 1) * 100) : null;
  lines.push(`Trend: short-term ${trend.short}, medium-term ${trend.medium}, long-term ${trend.long}.`
    + (dist50 != null ? ` Price is ${Math.abs(dist50).toFixed(1)}% ${dist50 >= 0 ? 'above' : 'below'} the 50-day EMA.` : ''));
  const rsiTxt = !fin(ind.rsi14) ? '' : ind.rsi14 >= 70 ? 'overbought' : ind.rsi14 <= 30 ? 'oversold' : ind.rsi14 >= 55 ? 'bullish' : ind.rsi14 <= 45 ? 'bearish' : 'neutral';
  lines.push(`Momentum: RSI(14) ${f(ind.rsi14, 1)} (${rsiTxt}); MACD ${ind.macd > ind.macdSig ? 'above' : 'below'} its signal line${fin(ind.macd) ? ` and ${ind.macd > 0 ? 'above' : 'below'} zero` : ''}.`);
  if (fin(ind.adx)) lines.push(`Trend strength: ADX ${f(ind.adx, 1)} — ${ind.adx >= 25 ? 'strong trend' : ind.adx >= 20 ? 'developing trend' : 'weak / range-bound'}; ${ind.pdi > ind.mdi ? 'buyers' : 'sellers'} in control (+DI ${f(ind.pdi, 1)} vs −DI ${f(ind.mdi, 1)}).`);
  lines.push(`Volatility: ATR ${f(ind.atr)} (${f(ind.atrPct, 2)}% of price)` + (fin(ind.bbWidthRank) && ind.bbWidthRank <= 0.15 ? '; Bollinger Bands are in a squeeze — a large move often follows.' : '.'));
  if (ind.volRatio != null) lines.push(`Volume: ${f(ind.volRatio, 2)}× the 20-day average${ind.volRatio >= 1.5 ? ' — strong participation.' : ind.volRatio < 0.7 ? ' — light participation.' : '.'}`);
  lines.push(`Supertrend(10,3) is ${ind.stDir > 0 ? 'bullish' : 'bearish'} at ${f(ind.st)}.`);
  if (patterns.length) lines.push(`Candles: ${patterns.map((p) => p.name).join(', ')}.`);
  const sup = levels.supports[0], res = levels.resistances[0];
  if (sup || res) lines.push(`Levels: ${sup ? `support ≈ ₹${f(sup.price)} (${sup.touches} touch${sup.touches > 1 ? 'es' : ''})` : 'no nearby support'}; ${res ? `resistance ≈ ₹${f(res.price)} (${res.touches} touch${res.touches > 1 ? 'es' : ''})` : 'no overhead resistance (near highs)'}.`);
  if (fin(ind.hi52)) lines.push(`52-week range ₹${f(ind.lo52)} – ₹${f(ind.hi52)}; ${((1 - last.c / ind.hi52) * 100).toFixed(1)}% below the high. Returns: 1W ${f(perf.r5, 1)}%, 1M ${f(perf.r20, 1)}%, 3M ${f(perf.r60, 1)}%.`);
  lines.push(`Overall technical rating: ${rating.label} (${rating.buys} bullish / ${rating.sells} bearish / ${rating.neutral} neutral signals).`);
  return lines;
}
