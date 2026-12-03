// Swing-trading setups on daily candles. Every detector looks only at bars <= i (the signal bar).
//
// Research on NIFTY 500 (2022-2026, after 0.35% round-trip costs) shaped these rules:
//  * Buy setups only work with a healthy market: >50% of the universe above its 50-day EMA.
//  * Leaders work best: price within 15% of its 52-week high and up over the last 60 sessions.
//  * Trailing exits (Supertrend flip) beat fixed 2R targets by letting winners run.
//  * Short setups and RSI(2) dip-buying lost money after costs in every variant tested, so they
//    are kept only for transparency / exit alerts (recommended: false), never as trade calls.

const ok = Number.isFinite;

/** Stop placed from structure, but kept between minAtr and maxAtr away from the reference price. */
function boundedStop(ref, rawStop, atr, side, minAtr = 1.0, maxAtr = 2.5) {
  const dist = side === 1 ? ref - rawStop : rawStop - ref;
  const d = Math.min(maxAtr * atr, Math.max(minAtr * atr, dist));
  return side === 1 ? ref - d : ref + d;
}
const minOf = (a, from, to) => { let m = Infinity; for (let k = from; k <= to; k++) m = Math.min(m, a[k]); return m; };
const maxOf = (a, from, to) => { let m = -Infinity; for (let k = from; k <= to; k++) m = Math.max(m, a[k]); return m; };

/** Market breadth filter: fraction of the universe above its 50-EMA on the signal date. */
const healthyMarket = (x, i) => !x.breadth || !ok(x.breadth[i]) || x.breadth[i] > 0.5;
/** Leadership filter: near the 52-week high and rising over ~3 months. */
const isLeader = (x, i) => ok(x.hh252[i]) && x.c[i] >= 0.85 * x.hh252[i] && ok(x.roc60[i]) && x.roc60[i] > 0;
/** Trailing exit used by all buy setups: close below the Supertrend line. */
const trailExit = (x) => (j) => x.stDir[j] === -1;
const TRAIL = { targetR: null, maxBars: 60, exitNote: 'Trail with Supertrend(10,3): exit on a daily close below it' };

export const SWING_STRATEGIES = [
  {
    key: 'BRK_L', family: 'Breakout', side: 1, name: 'Volume Breakout', recommended: true,
    rule: 'A market leader (within 15% of its 52-week high, up over 60 days) closes above its prior 20-day high on ≥1.5× average volume, in the upper part of the day\'s range, with close > EMA200 and EMA20 > EMA50, not over-extended (≤3×ATR above EMA20). Only when more than half the universe is above its 50-day EMA. Buy at the next open (skip if it gaps up more than 0.75×ATR); initial stop under the breakout day\'s low (1–2.5×ATR); then trail with Supertrend(10,3).',
    detect(i, x) {
      if (i < 21) return null;
      const { h, l, c, v, ema20, ema50, ema200, hh20prev, volSma20, atr14, clv, rsi14 } = x;
      if (!(ok(ema200[i]) && ok(hh20prev[i]) && ok(volSma20[i - 1]) && ok(atr14[i]))) return null;
      if (!(c[i] > hh20prev[i] && v[i] >= 1.5 * volSma20[i - 1] && clv[i] >= 0.65)) return null;
      if (!(c[i] > ema200[i] && ema20[i] > ema50[i])) return null;
      if (c[i] - ema20[i] > 3 * atr14[i] || rsi14[i] > 82) return null;
      if (!isLeader(x, i) || !healthyMarket(x, i)) return null;
      return {
        entry: { type: 'open', maxGapAtr: 0.75 },
        stop: boundedStop(c[i], l[i] - 0.1 * atr14[i], atr14[i], 1),
        maxRiskAtr: 3.5, exitRule: trailExit(x), ...TRAIL,
      };
    },
  },
  {
    key: 'MOM_L', family: 'Momentum', side: 1, name: 'MACD Momentum', recommended: true,
    rule: 'A market leader (within 15% of its 52-week high, up over 60 days) where MACD crosses above its signal line while above zero, close > EMA50, EMA20 > EMA50, ADX ≥ 20 with +DI > −DI and RSI 50–70. Only when more than half the universe is above its 50-day EMA. Buy at the next open (skip if it gaps up more than 0.75×ATR); initial stop under the 5-day low (1–2.5×ATR); then trail with Supertrend(10,3).',
    detect(i, x) {
      if (i < 6) return null;
      const { l, c, ema20, ema50, macd, macdSig, adx, pdi, mdi, rsi14, atr14 } = x;
      if (!(ok(macdSig[i - 1]) && ok(adx[i]) && ok(atr14[i]) && ok(ema50[i]))) return null;
      if (!(macd[i] > macdSig[i] && macd[i - 1] <= macdSig[i - 1] && macd[i] > 0)) return null;
      if (!(c[i] > ema50[i] && ema20[i] > ema50[i] && adx[i] >= 20 && pdi[i] > mdi[i])) return null;
      if (rsi14[i] < 50 || rsi14[i] > 70) return null;
      if (!isLeader(x, i) || !healthyMarket(x, i)) return null;
      return {
        entry: { type: 'open', maxGapAtr: 0.75 },
        stop: boundedStop(c[i], minOf(l, i - 4, i) - 0.1 * atr14[i], atr14[i], 1),
        maxRiskAtr: 3.5, exitRule: trailExit(x), ...TRAIL,
      };
    },
  },
  {
    key: 'TPB_L', family: 'Pullback', side: 1, name: 'Trend Pullback', recommended: true,
    rule: 'A market leader in an uptrend (close > EMA50 > EMA200, EMA50 rising, ADX ≥ 18) dips to the 20-EMA within 3 sessions with RSI 40–60, then closes above the previous day\'s high on a green candle. Only when more than half the universe is above its 50-day EMA. Buy above the signal-day high next session (skip if it gaps more than 0.5×ATR above); initial stop under the 5-day low (1–2.5×ATR); then trail with Supertrend(10,3).',
    detect(i, x) {
      if (i < 6) return null;
      const { o, h, l, c, ema20, ema50, ema200, adx, rsi14, atr14 } = x;
      if (!(ok(ema200[i]) && ok(ema50[i - 5]) && ok(adx[i]) && ok(atr14[i]))) return null;
      if (!(c[i] > ema50[i] && ema50[i] > ema200[i] && ema50[i] > ema50[i - 5])) return null;
      if (adx[i] < 18 || rsi14[i] < 40 || rsi14[i] > 60) return null;
      if (minOf(l, i - 2, i) > ema20[i] * 1.005) return null;
      if (!(c[i] > h[i - 1] && c[i] > o[i])) return null;
      if (!isLeader(x, i) || !healthyMarket(x, i)) return null;
      const trig = h[i] * 1.001;
      return {
        entry: { type: 'stop', price: trig, maxGapAtr: 0.5 },
        stop: boundedStop(trig, minOf(l, i - 4, i) - 0.1 * atr14[i], atr14[i], 1),
        exitRule: trailExit(x), ...TRAIL,
      };
    },
  },
  {
    key: 'MR_L', family: 'Mean Reversion', side: 1, name: 'RSI(2) Dip Buy', recommended: false,
    why: 'About 60% winners, but the average gain is too small to cover delivery STT + charges (≈0.35% round trip). Shown for research only.',
    rule: 'Long-term uptrend (close > 200-day SMA) with a sharp short-term dip (RSI(2) < 10). Buy at the next open; exit on the first close above the 5-day SMA, after 8 sessions, or at a 2.5×ATR protective stop.',
    detect(i, x) {
      const { c, sma200, rsi2, atr14 } = x;
      if (!(ok(sma200[i]) && ok(rsi2[i]) && ok(atr14[i]))) return null;
      if (!(c[i] > sma200[i] && rsi2[i] < 10)) return null;
      return {
        entry: { type: 'open' }, stop: c[i] - 2.5 * atr14[i], targetR: null, maxBars: 8,
        exitRule: (j) => x.c[j] > x.sma5[j], exitNote: 'Exit on a close above the 5-day SMA',
      };
    },
  },
  {
    key: 'TPB_S', family: 'Pullback', side: -1, name: 'Downtrend Rally Failure', recommended: false,
    why: 'Shorting this pattern lost money after costs in 2022–2026. Used as an EXIT / AVOID alert for holders.',
    rule: 'Downtrend (close < EMA50 < EMA200, EMA50 falling, ADX ≥ 18); price rallied to the 20-EMA within 3 sessions with RSI 40–60, then closed below the previous day\'s low on a red candle.',
    detect(i, x) {
      if (i < 6) return null;
      const { o, h, l, c, ema20, ema50, ema200, adx, rsi14, atr14 } = x;
      if (!(ok(ema200[i]) && ok(ema50[i - 5]) && ok(adx[i]) && ok(atr14[i]))) return null;
      if (!(c[i] < ema50[i] && ema50[i] < ema200[i] && ema50[i] < ema50[i - 5])) return null;
      if (adx[i] < 18 || rsi14[i] < 40 || rsi14[i] > 60) return null;
      if (maxOf(h, i - 2, i) < ema20[i] * 0.995) return null;
      if (!(c[i] < l[i - 1] && c[i] < o[i])) return null;
      const trig = l[i] * 0.999;
      return { entry: { type: 'stop', price: trig, maxGapAtr: 0.5 }, stop: boundedStop(trig, maxOf(h, i - 4, i) + 0.1 * atr14[i], atr14[i], -1), targetR: 2, maxBars: 15 };
    },
  },
  {
    key: 'BRK_S', family: 'Breakout', side: -1, name: 'Volume Breakdown', recommended: false,
    why: 'Shorting breakdowns lost money after costs in every year tested. Used as an EXIT / AVOID alert for holders.',
    rule: 'Close below the prior 20-day low on ≥1.5× average volume, closing in the lower part of the range, with close < EMA200 and EMA20 < EMA50.',
    detect(i, x) {
      if (i < 21) return null;
      const { h, c, v, ema20, ema50, ema200, ll20prev, volSma20, atr14, clv, rsi14 } = x;
      if (!(ok(ema200[i]) && ok(ll20prev[i]) && ok(volSma20[i - 1]) && ok(atr14[i]))) return null;
      if (!(c[i] < ll20prev[i] && v[i] >= 1.5 * volSma20[i - 1] && clv[i] <= 0.35)) return null;
      if (!(c[i] < ema200[i] && ema20[i] < ema50[i])) return null;
      if (ema20[i] - c[i] > 3 * atr14[i] || rsi14[i] < 18) return null;
      return { entry: { type: 'open', maxGapAtr: 0.75 }, stop: boundedStop(c[i], h[i] + 0.1 * atr14[i], atr14[i], -1), targetR: 2, maxBars: 20, maxRiskAtr: 3.5 };
    },
  },
  {
    key: 'MOM_S', family: 'Momentum', side: -1, name: 'Bearish MACD Momentum', recommended: false,
    why: 'Shorting this signal lost money after costs in every year tested. Used as an EXIT / AVOID alert for holders.',
    rule: 'MACD crosses below its signal line while below zero, close < EMA50, EMA20 < EMA50, ADX ≥ 20 with −DI > +DI and RSI 30–50.',
    detect(i, x) {
      if (i < 6) return null;
      const { h, c, ema20, ema50, macd, macdSig, adx, pdi, mdi, rsi14, atr14 } = x;
      if (!(ok(macdSig[i - 1]) && ok(adx[i]) && ok(atr14[i]) && ok(ema50[i]))) return null;
      if (!(macd[i] < macdSig[i] && macd[i - 1] >= macdSig[i - 1] && macd[i] < 0)) return null;
      if (!(c[i] < ema50[i] && ema20[i] < ema50[i] && adx[i] >= 20 && mdi[i] > pdi[i])) return null;
      if (rsi14[i] < 30 || rsi14[i] > 50) return null;
      return { entry: { type: 'open', maxGapAtr: 0.75 }, stop: boundedStop(c[i], maxOf(h, i - 4, i) + 0.1 * atr14[i], atr14[i], -1), targetR: 2, maxBars: 15, maxRiskAtr: 3.5 };
    },
  },
];

export const SWING_BY_KEY = Object.fromEntries(SWING_STRATEGIES.map((s) => [s.key, s]));

/** Build the sparse signal array for one strategy over all bars. */
export function swingSignals(strat, x) {
  const n = x.c.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const s = strat.detect(i, x);
    if (s) {
      s.key = strat.key;
      s.side = strat.side;
      s.ref = x.c[i];
      s.atr = x.atr14[i];
      out[i] = s;
    }
  }
  return out;
}
