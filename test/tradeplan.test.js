// Trade-plan decisions must mirror the backtest exactly. A hand-built opening-range breakout is
// replayed at 09:41 IST with different "candle in progress" values.
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareIntraday, analyzeIntraday } from '../src/lib/strategies/intraday.js';
import { buildTradePlan, tradeState, strategyStatus } from '../src/lib/tradeplan.js';
import { istToUnix, addDays, dayOfWeek } from '../src/lib/util.js';

const TODAY = '2026-12-03'; // Thursday
const M = (hh, mm) => hh * 60 + mm;

function weekdaysBefore(date, n) {
  const out = [];
  let d = date;
  while (out.length < n) { d = addDays(d, -1); if (![0, 6].includes(dayOfWeek(d))) out.unshift(d); }
  return out;
}

/** 12 quiet sessions, then today: heavy opening volume and a breakout close at 09:35. */
function scenario({ pdh = 131 } = {}) {
  const prevDays = weekdaysBefore(TODAY, 12);
  const bars = [];
  for (const d of prevDays) {
    for (let k = 0; k < 75; k++) {
      const t = istToUnix(d, M(9, 15) + 5 * k);
      bars.push({ t, o: 130, h: 130.3, l: 129.7, c: 130, v: 1000 });
    }
  }
  const today = [
    [M(9, 15), 130.0, 130.6, 129.8, 130.3, 3000],
    [M(9, 20), 130.3, 130.5, 129.9, 130.1, 3000],
    [M(9, 25), 130.1, 130.4, 129.9, 130.2, 3000],
    [M(9, 30), 130.2, 130.55, 130.1, 130.5, 1000],
    [M(9, 35), 130.5, 131.0, 130.4, 130.9, 5000], // first close above the range high (130.6) → ORB long
  ];
  for (const [mi, o, h, l, c, v] of today) bars.push({ t: istToUnix(TODAY, mi), o, h, l, c, v });
  // daily context: steady uptrend (EMA20 > EMA50), previous day high 131 / low 129, ATR 2
  const ctxDays = weekdaysBefore(TODAY, 60);
  const dailyCtx = {
    d: ctxDays, h: ctxDays.map(() => pdh), l: ctxDays.map(() => 129), c: ctxDays.map(() => 130),
    atr14: ctxDays.map(() => 2), ema20: ctxDays.map(() => 129), ema50: ctxDays.map(() => 125),
  };
  return { bars, dailyCtx };
}

const PRIOR_GOOD = { n: 100, pf: 1.5, tstat: 1.6, avgR: 0.3, winRate: 42, expectancy: 0.27, evidence: { label: 'Passed evidence checks' } };
const PRIOR_BAD = { n: 100, pf: 0.8, tstat: -2, avgR: -0.2, winRate: 35, expectancy: -0.1, evidence: { label: 'Negative net record' } };
const plan = { status: { isTradingDay: true, date: TODAY }, today: { date: TODAY, state: 'LIVE' }, tomorrow: { date: '2026-12-04' } };

function run(forming, { priors, nextPriors, dayPlan = plan, stockStats = PRIOR_GOOD, pdh, at = M(9, 41) } = {}) {
  const { bars, dailyCtx } = scenario({ pdh });
  const nowMs = istToUnix(TODAY, at) * 1000;
  const prep = prepareIntraday(bars, dailyCtx);
  const ia = analyzeIntraday(prep, { costPct: 0.15, liveDate: TODAY });
  for (const result of Object.values(ia.results)) result.stats = stockStats;
  const rec = {
    symbol: 'TEST', name: 'Test Ltd', industry: 'Test', fno: true, dailyCtx,
    an: { rating: { score: 50, label: 'Buy' }, ind: { atr: 2, atrPct: 1.5, ema20: 129, ema50: 125 }, levels: { pdh: 131, pdl: 129, cprRank: 0.5, pivots: { P: 130, R1: 131, S1: 129, TC: 130.1, BC: 129.9 } }, patterns: [], last: { c: 130 }, liquidity: { avgValCr: 100 } },
    pred: { today: { p: 0.55, rank: 0.9 }, nextSession: { p: 0.55, rank: 0.9 } },
  };
  const priorsFull = Object.fromEntries(['ORB_L', 'ORB_S', 'VWP_L', 'VWP_S', 'PDH_L', 'PDL_S'].map((k) => [k, PRIOR_GOOD]));
  Object.assign(priorsFull, priors || {});
  const fBar = forming ? { t: istToUnix(TODAY, M(9, 40)), ...forming } : null;
  const per = [{ rec, prep, ia, ltp: fBar ? fBar.c : 130.9, ltpT: fBar?.t, rvol: 2, forming: fBar }];
  return { tp: buildTradePlan({ per, cands: [rec], plan: dayPlan, nowMs, settings: { intradayCostPct: 0.15 }, priorsFull,
    focus: ia.focus, nextPriors: { ...priorsFull, ...nextPriors }, niftyIntra: null, regime: { label: 'Bullish', score: 40 } }), ia };
}

test('the scenario really produces an ORB long signal on the 09:35 candle', () => {
  const { ia } = run(null);
  const p = ia.results.ORB_L.pending;
  assert.ok(p, 'expected a pending ORB_L signal');
  assert.equal(p.ref, 130.9);
  assert.ok(Math.abs(p.stop - 130.2) < 1e-9, `stop ${p.stop}`); // range midpoint (0.35 ATR away)
});

test('ENTER NOW at the open of the next candle when it is inside the chase limit', () => {
  const { tp } = run({ o: 131.0, h: 131.1, l: 130.9, c: 131.05 });
  assert.equal(tp.state, 'LIVE');
  const e = tp.enter.find((i) => i.key === 'ORB_L');
  assert.ok(e, 'expected an ENTER NOW idea');
  assert.equal(e.action, 'BUY');
  assert.equal(e.entry, 131); // tested entry = 09:40 open
  assert.equal(e.chase, 131.4); // signal close 130.9 + 0.25 × ATR 2
  assert.equal(e.stop, 130.2);
  assert.equal(e.entryTime, '09:40');
  assert.equal(e.validUntil, '09:45');
});

test('SKIPPED when the next candle opens beyond the chase limit (same as the backtest)', () => {
  const { tp } = run({ o: 131.6, h: 131.7, l: 131.5, c: 131.6 });
  assert.equal(tp.enter.length, 0);
  assert.equal(tp.done.find((i) => i.key === 'ORB_L')?.status, 'SKIPPED');
});

test('MISSED when price has already run past the chase limit', () => {
  const { tp } = run({ o: 131.0, h: 131.8, l: 130.95, c: 131.7 });
  assert.equal(tp.enter.length, 0);
  assert.equal(tp.done.find((i) => i.key === 'ORB_L')?.status, 'MISSED');
});

test('STOP HIT when the entry candle already traded through the stop', () => {
  const { tp } = run({ o: 131.0, h: 131.1, l: 130.1, c: 130.3 });
  assert.equal(tp.enter.length, 0);
  assert.equal(tp.done.find((i) => i.key === 'ORB_L')?.status, 'STOP HIT');
});

test('a strategy with a losing record is never suggested', () => {
  const { tp } = run({ o: 131.0, h: 131.1, l: 130.9, c: 131.05 }, { priors: { ORB_L: PRIOR_BAD } });
  assert.equal(tp.enter.length, 0);
  assert.equal(tp.enterResearch.length, 1);
  assert.equal(strategyStatus(PRIOR_BAD), 'Negative net record');
  assert.equal(strategyStatus(PRIOR_GOOD), 'Passed evidence checks');
});

test('a passing rule with insufficient stock history stays research-only', () => {
  const { tp } = run({ o: 131, h: 131.1, l: 130.9, c: 131.05 }, { stockStats: { ...PRIOR_GOOD, n: 4 } });
  assert.equal(tp.enter.length, 0);
  assert.equal(tp.enterResearch[0].suggested, false);
});

test('a missing or expired entry candle never creates an actionable entry', () => {
  assert.equal(run(null).tp.done[0].status, 'AWAITING PRICE');
  assert.equal(run(null, { at: M(9, 45) }).tp.done[0].status, 'EXPIRED');
});

test('session states follow the NSE clock', () => {
  const at = (hh, mm) => istToUnix(TODAY, M(hh, mm)) * 1000;
  assert.equal(tradeState(plan, at(8, 50)).state, 'PRE');
  assert.equal(tradeState(plan, at(9, 20)).state, 'OPENING');
  assert.equal(tradeState(plan, at(11, 0)).state, 'LIVE');
  assert.equal(tradeState(plan, at(15, 5)).state, 'CLOSING');
  const post = tradeState(plan, at(16, 0));
  assert.equal(post.state, 'POST');
  assert.equal(post.target, '2026-12-04');
  assert.equal(tradeState({ ...plan, status: { isTradingDay: false, date: '2026-12-05' } }, at(11, 0)).state, 'NO_SESSION');
});

test('two rules firing on one stock give ONE entry; the other is noted', () => {
  // yesterday's high 130.7: the 09:35 close (130.9) also breaks it → ORB and PDH both signal
  const { tp, ia } = run({ o: 131.0, h: 131.1, l: 130.9, c: 131.05 }, { pdh: 130.7 });
  assert.ok(ia.results.ORB_L.pending && ia.results.PDH_L.pending, 'expected both rules to signal');
  const longs = tp.enter.filter((i) => i.symbol === 'TEST' && i.side === 1);
  assert.equal(longs.length, 1);
  assert.equal(longs[0].alsoSignals.length, 1);
});

test('pre-market plan only offers triggers of rules that are allowed', () => {
  const ok = run(null, { at: M(8, 50) }).tp;
  assert.equal(ok.state, 'PRE');
  const idea = ok.nextLong.find((i) => i.symbol === 'TEST');
  assert.ok(idea, 'expected a BUY candidate for an uptrending stock');
  assert.equal(idea.trigger, 131); // yesterday's high
  assert.equal(idea.allow.pd, true);
  const bad = run(null, { at: M(8, 50), priors: { PDH_L: PRIOR_BAD } }).tp.nextLong.find((i) => i.symbol === 'TEST');
  assert.equal(bad.allow.pd, false);
  assert.equal(bad.trigger, null); // never "buy above yesterday's high" when that rule is losing
  assert.equal(bad.allow.orb, true);
});

test('the next-session plan incorporates the latest close without relabeling the completed session', () => {
  const dayPlan = { ...plan, today: { ...plan.today, state: 'CLOSED' } };
  const { tp } = run(null, { at: M(16, 0), dayPlan, nextPriors: { PDH_L: PRIOR_BAD } });
  assert.equal(tp.target, plan.tomorrow.date);
  assert.equal(tp.status.PDH_L, 'Passed evidence checks');
  assert.equal(tp.nextLong[0].allow.pd, false);
  assert.equal(tp.nextLong[0].allow.orb, true);
});
