// "Watchlist, not proven": when no intraday rule has a profitable record after costs, a professional
// still walks in with a written plan. This builds the best-aligned stocks for the session with a
// complete if-then plan (trigger, don't-chase limit, stop, 1R/2R, time stop, square-off, size) and
// the Time Machine odds of that exact trigger. It is NOT a validated signal: the verdict per idea
// (added later by the checks) is what decides whether it is even worth considering.
import { replay } from './timemachine.js';
import { clamp, istParts } from './util.js';

export const WATCH = {
  perSide: 10,            // ideas per side that get a Time Machine run
  entryMin: 9 * 60 + 45,  // a typical first breakout candle after the opening range
  lastTrigger: 13 * 60 + 30, // prev-day high/low breakouts are only taken until 13:30 (same as the app's rule)
  chaseAtr: 0.25,         // skip if the price is already this far beyond the trigger
};
const r2 = (x) => Math.round(x * 100) / 100;

/** Daily trend side: +1 up, −1 down, 0 none. */
export function trendSide(an) {
  const { ema20, ema50 } = an.ind, c = an.last.c;
  if (ema20 > ema50 && c > ema50) return 1;
  if (ema20 < ema50 && c < ema50) return -1;
  return 0;
}

/** Confluence score 0–100 and the plain reasons behind it (pure; tested). */
export function watchScore({ side, an, outlookRank = 0.5, regimeScore = 0, distanceAtr = null }) {
  const why = [];
  const atrPct = an.ind.atrPct;
  const trend = clamp((side * (an.ind.ema20 / an.ind.ema50 - 1) * 100) / Math.max(atrPct, 0.5), -1, 1);
  const outlook = clamp(side * (outlookRank - 0.5) * 2, -1, 1);
  const rating = clamp((side * an.rating.score) / 100, -1, 1);
  const narrow = an.levels.cprRank <= 0.25;
  const compress = (an.patterns || []).some((p) => p.name === 'NR7' || p.name === 'Inside Bar');
  const regime = clamp((side * regimeScore) / 100, -1, 1);
  const volFit = atrPct >= 1.2 && atrPct <= 4 ? 1 : atrPct < 0.8 || atrPct > 6 ? -1 : 0;
  const dist = distanceAtr == null ? 0 : clamp(-Math.max(0, distanceAtr - 0.5), -1, 0);
  why.push(side === 1 ? 'Daily uptrend: 20-EMA above 50-EMA, close above the 50-EMA' : 'Daily downtrend: 20-EMA below 50-EMA, close below the 50-EMA');
  if (outlook > 0.3) why.push(`Model outlook in the top ${Math.round((1 - (side === 1 ? outlookRank : 1 - outlookRank)) * 100)}% for this direction`);
  else if (outlook < -0.3) why.push('Model outlook leans the other way (lowers the score)');
  if (rating > 0.3) why.push(`Technical rating: ${an.rating.label}`);
  if (narrow) why.push('Narrow central pivot range: trend days are more likely');
  if (compress) why.push('NR7 / inside bar: compressed range, expansion likely');
  if (regime > 0.2) why.push('Market regime agrees with this direction');
  else if (regime < -0.2) why.push('Against the market regime (lowers the score)');
  if (volFit < 0) why.push(`Daily range ${r2(atrPct)}% is ${atrPct < 0.8 ? 'too small to beat costs easily' : 'very wide: stops get hit on noise'}`);
  const score = clamp(50 + 50 * (0.3 * outlook + 0.2 * rating + 0.15 * trend + 0.1 * ((narrow ? 0.5 : 0) + (compress ? 0.5 : 0)) + 0.15 * regime + 0.1 * volFit) + 20 * dist, 0, 100);
  return { score: Math.round(score), why };
}

/**
 * Build the watchlist. `per` = intraday stage rows ({ rec, prep, ltp }), `target` = session date,
 * `state` = trade-plan state. Returns [] when no new entries are possible (after 13:30 / close).
 */
export function buildWatchlist({ per, state, target, settings, regime, nowMs = Date.now() }) {
  if (!['PRE', 'OPENING', 'LIVE', 'NO_SESSION', 'POST'].includes(state)) return [];
  const live = state === 'LIVE' || state === 'OPENING';
  const nowMin = istParts(nowMs).minutes;
  if (state === 'LIVE' && nowMin >= WATCH.lastTrigger) return [];
  const entryMin = live ? Math.max(WATCH.entryMin, Math.ceil((nowMin + 1) / 5) * 5) : WATCH.entryMin;
  const rows = [];
  for (const p of per) {
    const { rec } = p;
    const an = rec.an;
    const side = trendSide(an);
    if (!side || (side === -1 && settings.allowShort === false)) continue;
    const A = an.ind.atr;
    const trigger = side === 1 ? an.levels.pdh : an.levels.pdl;
    if (!(A > 0) || !(trigger > 0)) continue;
    const risk = clamp(0.3 * A, 0.002 * trigger, 0.6 * A);
    const stop = trigger - side * risk;
    const ltp = live ? p.ltp : null;
    const distanceAtr = ltp ? (side * (trigger - ltp)) / A : null; // >0: still below a long trigger
    if (ltp && side * (ltp - trigger) > WATCH.chaseAtr * A) continue; // already ran past: don't chase
    const outlookRank = (live ? rec.pred?.today?.rank : rec.pred?.nextSession?.rank) ?? rec.pred?.nextSession?.rank ?? 0.5;
    const sc = watchScore({ side, an, outlookRank, regimeScore: regime?.score ?? 0, distanceAtr });
    rows.push({ p, side, trigger, stop, risk, A, ltp, distanceAtr, ...sc });
  }
  const pick = (s) => rows.filter((r) => r.side === s).sort((a, b) => b.score - a.score).slice(0, WATCH.perSide);
  return [...pick(1), ...pick(-1)].map(({ p, side, trigger, stop, risk, A, ltp, distanceAtr, score, why }) => {
    const rec = p.rec;
    const tm = replay({ prep: p.prep, date: target, entryMin, side, entry: trigger, stop, costPct: settings.intradayCostPct });
    return {
      symbol: rec.symbol, name: rec.name, fno: rec.fno, side, action: side === 1 ? 'BUY' : 'SHORT SELL',
      trigger: r2(trigger), chase: r2(trigger + side * WATCH.chaseAtr * A), stop: r2(stop),
      t1: r2(trigger + side * risk), t2: r2(trigger + side * 2 * risk), riskPct: r2((risk / trigger) * 100),
      prevClose: r2(rec.an.last.c), ltp: ltp != null ? r2(ltp) : null, distancePct: ltp ? r2((side * (trigger - ltp) / ltp) * 100) : null,
      triggered: ltp != null && distanceAtr <= 0,
      entryTime: `${String(Math.floor(entryMin / 60)).padStart(2, '0')}:${String(entryMin % 60).padStart(2, '0')}`,
      date: target, score, why, timeMachine: tm,
      plan: [
        side === 1
          ? `BUY only if a 5-minute candle closes above yesterday's high ₹${r2(trigger)} after 09:30, with above-average volume and price above VWAP.`
          : `SHORT SELL only if a 5-minute candle closes below yesterday's low ₹${r2(trigger)} after 09:30, with above-average volume and price below VWAP.`,
        `Do not chase: skip if the next candle opens beyond ₹${r2(trigger + side * WATCH.chaseAtr * A)}.`,
        `Stop-loss ₹${r2(stop)} (SL-M) placed the moment the entry fills. Never move it further away.`,
        `Book part at ₹${r2(trigger + side * risk)} (1R), trail the rest; ₹${r2(trigger + side * 2 * risk)} is 2R.`,
        'No trigger by 13:30 → cancel the idea. Square off everything by 15:15.',
      ],
    };
  });
}
