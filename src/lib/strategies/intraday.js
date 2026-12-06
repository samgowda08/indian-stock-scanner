// Intraday setups on 5-minute candles (NSE session 09:15–15:30 IST). Positions are always
// squared off the same day: new entries stop at 15:00 and open trades exit at 15:15.
//
// Research on 60 sessions × the 120 most liquid NIFTY 500 names (after 0.15% costs): plain
// breakouts lose money. Restricting to "stocks in play" (first-15-minute volume ≥ 1.5× its
// 10-session average) traded in the direction of the daily trend and held to 15:15 turned
// the opening-range breakout positive. Free data only covers ~60 sessions, so these results are
// promising but NOT statistically proven — the app shows the live track record for each stock.
import { ema, rsi, sma, vwap } from '../indicators.js';
import { pivots } from '../levels.js';
import { backtest, tradeStats } from '../backtest.js';
import { paperBracketEvidence } from '../paper-bracket.js';
import { istDate, istMinutes } from '../util.js';

const M = (hh, mm) => hh * 60 + mm;
const OR_END = M(9, 30), ORB_LAST = M(12, 30), VWP_FIRST = M(10, 0), VWP_LAST = M(14, 0), PDB_LAST = M(13, 30);
export const NO_ENTRY_FROM = M(15, 0), EOD_EXIT = M(15, 15);
export const MIN_RVOL_OR = 1.5;

function bounded(ref, rawStop, atrD, side, minA, maxA) {
  const dist = side === 1 ? ref - rawStop : rawStop - ref;
  const d = Math.min(maxA * atrD, Math.max(minA * atrD, dist));
  return side === 1 ? ref - d : ref + d;
}

const COMMON = 'Only "stocks in play" (first-15-minute volume ≥ 1.5× its 10-session average), only in the direction of the daily trend (EMA20 vs EMA50). Hold until 15:15 unless the stop is hit.';
export const INTRADAY_STRATEGIES = [
  { key: 'ORB_L', family: 'Opening Range Breakout', side: 1, name: 'ORB Breakout (in play)',
    rule: `15-minute opening range (09:15–09:30) between 0.1× and 0.7× daily ATR. A 5-min close above the range high, above VWAP, on ≥1.2× average 5-min volume (until 12:30). Buy at the next bar open; stop at the range midpoint. ${COMMON}` },
  { key: 'ORB_S', family: 'Opening Range Breakout', side: -1, name: 'ORB Breakdown (in play)',
    rule: `Mirror of the ORB breakout: a 5-min close below the opening-range low and below VWAP with volume. Short (intraday MIS) at the next bar open; stop at the range midpoint. ${COMMON}` },
  { key: 'VWP_L', family: 'VWAP Pullback', side: 1, name: 'VWAP Pullback (in play)',
    rule: `Between 10:00 and 14:00: EMA9 > EMA21 > VWAP and the stock is above yesterday's close. A bar dips to the 21-EMA and closes green back above it (RSI 45–70). Buy at the next bar open; stop under the pullback low. ${COMMON}` },
  { key: 'VWP_S', family: 'VWAP Pullback', side: -1, name: 'VWAP Pullback Short (in play)',
    rule: `Between 10:00 and 14:00: EMA9 < EMA21 < VWAP and the stock is below yesterday's close. A bar pops to the 21-EMA and closes red back below it (RSI 30–55). Short at the next bar open; stop above the pullback high. ${COMMON}` },
  { key: 'PDH_L', family: 'Prev-Day High/Low Break', side: 1, name: 'Prev-Day High Breakout (in play)',
    rule: `Stock opened below yesterday's high, then (09:30–13:30) a 5-min close above it, above VWAP and above the CPR top, with ≥1.2× volume. Buy at the next bar open; stop just under the breakout level. ${COMMON}` },
  { key: 'PDL_S', family: 'Prev-Day High/Low Break', side: -1, name: 'Prev-Day Low Breakdown (in play)',
    rule: `Stock opened above yesterday's low, then (09:30–13:30) a 5-min close below it, below VWAP and below the CPR bottom, with ≥1.2× volume. Short at the next bar open; stop just above the breakdown level. ${COMMON}` },
];
export const INTRADAY_BY_KEY = Object.fromEntries(INTRADAY_STRATEGIES.map((s) => [s.key, s]));

/** Prepare 5-minute arrays, sessions, indicators and per-session daily context. */
export function prepareIntraday(candles, daily) {
  const n = candles.length;
  const X = {
    o: candles.map((b) => b.o), h: candles.map((b) => b.h), l: candles.map((b) => b.l),
    c: candles.map((b) => b.c), v: candles.map((b) => b.v), t: candles.map((b) => b.t),
  };
  X.d = X.t.map(istDate);
  X.mi = X.t.map(istMinutes);
  X.ema9 = ema(X.c, 9);
  X.ema21 = ema(X.c, 21);
  X.rsi14 = rsi(X.c, 14);
  X.volSma20 = sma(X.v, 20);
  X.vwap = vwap(X.h, X.l, X.c, X.v, X.d);
  const sessions = [];
  X.sessEnd = new Array(n);
  for (let i = 0; i < n; i++) {
    if (i === 0 || X.d[i] !== X.d[i - 1]) sessions.push({ date: X.d[i], start: i, end: i });
    sessions[sessions.length - 1].end = i;
  }
  for (const s of sessions) for (let i = s.start; i <= s.end; i++) X.sessEnd[i] = s.end;
  // opening-range (09:15–09:30) volume per session, for the "in play" relative-volume filter
  const orVol = sessions.map((s) => { let v = 0; for (let k = s.start; k <= s.end && X.mi[k] < OR_END; k++) v += X.v[k]; return v; });
  // daily context: previous completed session's levels for each intraday session
  const ctxByDate = new Map();
  sessions.forEach((s, si) => {
    let p = -1;
    for (let k = daily.d.length - 1; k >= 0; k--) if (daily.d[k] < s.date) { p = k; break; }
    if (p < 1 || !Number.isFinite(daily.atr14[p])) return;
    const pv = pivots(daily.h[p], daily.l[p], daily.c[p]);
    const prev = orVol.slice(Math.max(0, si - 10), si);
    const avgOr = prev.length >= 5 ? prev.reduce((a, b) => a + b, 0) / prev.length : NaN;
    ctxByDate.set(s.date, {
      prevDate: daily.d[p], pdh: daily.h[p], pdl: daily.l[p], pdc: daily.c[p], atrD: daily.atr14[p],
      tc: pv.TC, bc: pv.BC, pivots: pv,
      trendUp: daily.ema20[p] > daily.ema50[p], trendDown: daily.ema20[p] < daily.ema50[p],
      rvolOR: avgOr > 0 ? orVol[si] / avgOr : NaN,
    });
  });
  return { X, sessions, ctxByDate };
}

function detectSession(key, s, ctx, X, out) {
  const { o, h, l, c, v, mi, vwap: vw, ema9, ema21, rsi14, volSma20 } = X;
  const A = ctx.atrD;
  const side = INTRADAY_BY_KEY[key].side;
  // "in play" + daily-trend alignment filters (see research note at the top)
  if (!(ctx.rvolOR >= MIN_RVOL_OR)) return;
  if (side === 1 ? !ctx.trendUp : !ctx.trendDown) return;
  const put = (i, setup) => {
    // targetR null = hold to the 15:15 exit unless stopped; 1R/2R levels are shown as objectives only
    out[i] = { minRiskAtr: 0.1, ...setup, targetR: null, key, side, ref: c[i], atr: A, maxBars: 999, rvolOR: ctx.rvolOR };
  };
  if (key === 'ORB_L' || key === 'ORB_S') {
    let orh = -Infinity, orl = Infinity, cnt = 0, k = s.start;
    for (; k <= s.end && mi[k] < OR_END; k++) { orh = Math.max(orh, h[k]); orl = Math.min(orl, l[k]); cnt++; }
    if (cnt < 2) return;
    const range = orh - orl;
    if (!(range >= 0.1 * A && range <= 0.7 * A)) return;
    const mid = (orh + orl) / 2;
    // The FIRST 5-min close beyond the range (and VWAP) decides; without volume it is skipped.
    for (let i = k; i <= s.end && mi[i] <= ORB_LAST; i++) {
      const brk = key === 'ORB_L' ? c[i] > orh && c[i] > vw[i] : c[i] < orl && c[i] < vw[i];
      if (!brk) continue;
      if (Number.isFinite(volSma20[i]) && v[i] >= 1.2 * volSma20[i]) {
        put(i, { entry: { type: 'open', maxGapAtr: 0.25 }, stop: bounded(c[i], mid, A, side, 0.2, 0.6), maxRiskAtr: 0.7, levels: { orh, orl } });
      }
      return;
    }
    return;
  }
  if (key === 'VWP_L' || key === 'VWP_S') {
    for (let i = s.start + 1; i <= s.end; i++) {
      if (mi[i] < VWP_FIRST) continue;
      if (mi[i] > VWP_LAST) break;
      if (!(Number.isFinite(ema21[i]) && Number.isFinite(rsi14[i]))) continue;
      if (key === 'VWP_L' && ema9[i] > ema21[i] && ema21[i] > vw[i] && c[i] > vw[i] && c[i - 1] > vw[i - 1]
        && l[i] <= ema21[i] && c[i] > ema21[i] && c[i] > o[i] && rsi14[i] >= 45 && rsi14[i] <= 70 && c[i] > ctx.pdc) {
        put(i, { entry: { type: 'open', maxGapAtr: 0.25 }, stop: bounded(c[i], Math.min(l[i], l[i - 1]) - 0.03 * A, A, 1, 0.15, 0.5), maxRiskAtr: 0.6 });
        return;
      }
      if (key === 'VWP_S' && ema9[i] < ema21[i] && ema21[i] < vw[i] && c[i] < vw[i] && c[i - 1] < vw[i - 1]
        && h[i] >= ema21[i] && c[i] < ema21[i] && c[i] < o[i] && rsi14[i] >= 30 && rsi14[i] <= 55 && c[i] < ctx.pdc) {
        put(i, { entry: { type: 'open', maxGapAtr: 0.25 }, stop: bounded(c[i], Math.max(h[i], h[i - 1]) + 0.03 * A, A, -1, 0.15, 0.5), maxRiskAtr: 0.6 });
        return;
      }
    }
    return;
  }
  if (key === 'PDH_L' || key === 'PDL_S') {
    const dayOpen = o[s.start];
    if (key === 'PDH_L' && !(dayOpen < ctx.pdh)) return;
    if (key === 'PDL_S' && !(dayOpen > ctx.pdl)) return;
    for (let i = s.start; i <= s.end; i++) {
      if (mi[i] < OR_END) continue;
      if (mi[i] > PDB_LAST) break;
      if (!Number.isFinite(volSma20[i])) continue;
      const volOk = v[i] >= 1.2 * volSma20[i];
      if (key === 'PDH_L' && c[i] > ctx.pdh && c[i] > vw[i] && c[i] > ctx.tc && volOk) {
        put(i, { entry: { type: 'open', maxGapAtr: 0.25 }, stop: bounded(c[i], Math.min(l[i], ctx.pdh) - 0.05 * A, A, 1, 0.2, 0.6), maxRiskAtr: 0.7, levels: { pdh: ctx.pdh } });
        return;
      }
      if (key === 'PDL_S' && c[i] < ctx.pdl && c[i] < vw[i] && c[i] < ctx.bc && volOk) {
        put(i, { entry: { type: 'open', maxGapAtr: 0.25 }, stop: bounded(c[i], Math.max(h[i], ctx.pdl) + 0.05 * A, A, -1, 0.2, 0.6), maxRiskAtr: 0.7, levels: { pdl: ctx.pdl } });
        return;
      }
    }
  }
}

/**
 * Backtest every intraday strategy over the cached sessions and report today's activity.
 * liveDate: the session currently in progress (its last bar is not the real session end).
 */
export function analyzeIntraday(prep, { costPct = 0.15, liveDate = null, focusDate = null } = {}) {
  const { X, sessions, ctxByDate } = prep;
  const n = X.c.length;
  const focus = focusDate || (sessions.length ? sessions[sessions.length - 1].date : null);
  const results = {};
  for (const strat of INTRADAY_STRATEGIES) {
    const signals = new Array(n);
    for (const s of sessions) {
      const ctx = ctxByDate.get(s.date);
      if (ctx) detectSession(strat.key, s, ctx, X, signals);
    }
    const options = {
      costPct,
      sessionKey: (i) => X.d[i],
      noEntry: (i) => X.mi[i] >= NO_ENTRY_FROM,
      eodBar: (i) => X.mi[i] >= EOD_EXIT,
      lastOfSession: (i) => i === X.sessEnd[i] && X.d[i] !== liveDate,
    };
    const bt = backtest(X, signals, options);
    const hist = bt.trades.filter((tr) => X.d[tr.exitIdx] < focus);
    const todayTrades = bt.trades.filter((tr) => X.d[tr.entryIdx] === focus);
    let todaySignal = null;
    // a signal on the focus session that has not been entered yet (pending next bar)
    if (bt.newSignal && X.d[bt.newSignal.sigIdx] === focus) todaySignal = bt.newSignal;
    // a signal whose entry was skipped (gap/risk filters) still shows as "skipped" for transparency
    const sigIdxToday = [];
    for (let i = 0; i < n; i++) if (signals[i] && X.d[i] === focus) sigIdxToday.push(i);
    results[strat.key] = {
      targetTest: todaySignal ? paperBracketEvidence(X, hist, costPct) : null,
      stats: tradeStats(hist), trades: hist, todayTrades,
      open: bt.open && X.d[bt.open.entryIdx] === focus ? bt.open : null,
      pending: todaySignal, todaySignalIdx: sigIdxToday, signals,
    };
  }
  return { focus, results };
}
