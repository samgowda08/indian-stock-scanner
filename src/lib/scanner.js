// Scan pipeline: data refresh -> per-stock analysis -> strategy backtests -> ML predictions ->
// intraday signals -> ranked lists. Writes DATA_DIR/results/latest.json for the web app.
import path from 'node:path';
import { DATA_DIR, mapPool, istDate, istHHMM, istParts, isNum, round, clamp, readJson, writeJson, log, prettyDate } from './util.js';
import { CandleStore, updateDaily, updateIntraday } from './store.js';
import { loadUniverse, loadFnoSet } from './universe.js';
import { TradingCalendar, loadHolidayConfig, sessionPlan, SETTLE_MIN } from './calendar.js';
import { toArrays, analyzeDaily, technicalRating } from './analysis.js';
import { computeDailyIndicators } from './indicators.js';
import { SWING_STRATEGIES, SWING_BY_KEY } from './strategies/swing.js';
import { INTRADAY_STRATEGIES, INTRADAY_BY_KEY, prepareIntraday, analyzeIntraday } from './strategies/intraday.js';
import { tradeStats, shrunkR } from './backtest.js';
import { pivots } from './levels.js';
import { marketContext, stockFeatures, stockLabels, trainHorizon, predictRow, relativeLabels, FEATURES, D, RS_RANK_IDX, WARMUP } from './ml.js';
import { ema } from './indicators.js';
import { yahooStats } from './yahoo.js';
import { recordPredictions, scorecard } from './scorecard.js';
import { buildTradePlan, strategyStatus } from './tradeplan.js';
import { enrichTradePlan } from './trade-checks.js';
import { auditSignals, PASSED, stockEligible, EVIDENCE_VERSION } from './intraday-evidence.js';
import { saveSession, journalSummary } from './journal.js';
import { comparableSessions } from '../../public/js/session-outcomes.js';
import { researchMarket, chartResearch } from './chart-research.js';
import { trialKey } from './paper-account.js';
import { applySwingChecks, swingEvidence } from './swing-checks.js';
import { deepPicks } from './deep-picks.js';
import { verifySnapshot } from './exchange-closes.js';

export const RESULTS_FILE = path.join(DATA_DIR, 'results', 'latest.json');
export const MODEL_FILE = path.join(DATA_DIR, 'results', 'model.json');
const INTRA_CTX_FILE = path.join(DATA_DIR, 'results', 'intraday-context.json');
const MODEL_VERSION = 3;

export const INDICES = [
  { sym: '^NSEI', name: 'NIFTY 50', kind: 'broad' },
  { sym: '^NSEBANK', name: 'NIFTY BANK', kind: 'broad' },
  { sym: '^INDIAVIX', name: 'INDIA VIX', kind: 'vix' },
  { sym: 'NIFTY_MIDCAP_100.NS', name: 'NIFTY MIDCAP 100', kind: 'broad' },
  { sym: '^CNXSC', name: 'NIFTY SMALLCAP 100', kind: 'broad' },
  { sym: '^CNXIT', name: 'NIFTY IT', kind: 'sector' },
  { sym: '^CNXAUTO', name: 'NIFTY AUTO', kind: 'sector' },
  { sym: '^CNXFMCG', name: 'NIFTY FMCG', kind: 'sector' },
  { sym: '^CNXPHARMA', name: 'NIFTY PHARMA', kind: 'sector' },
  { sym: '^CNXMETAL', name: 'NIFTY METAL', kind: 'sector' },
  { sym: '^CNXREALTY', name: 'NIFTY REALTY', kind: 'sector' },
  { sym: '^CNXENERGY', name: 'NIFTY ENERGY', kind: 'sector' },
  { sym: '^CNXPSUBANK', name: 'NIFTY PSU BANK', kind: 'sector' },
  { sym: 'NIFTY_FIN_SERVICE.NS', name: 'NIFTY FIN SERVICE', kind: 'sector' },
  { sym: '^CNXINFRA', name: 'NIFTY INFRA', kind: 'sector' },
  { sym: '^CNXMEDIA', name: 'NIFTY MEDIA', kind: 'sector' },
];

const r2 = (x) => round(x, 2);
const r1 = (x) => round(x, 1);
const r3 = (x) => round(x, 3);
const withDates = (candles) => candles.map((b) => ({ ...b, d: istDate(b.t) }));
const yieldLoop = () => new Promise((r) => setImmediate(r));

export function replayDaily(result, nowMs) {
  if (!result?.candles) return result;
  const {date, minutes} = istParts(nowMs);
  return { ...result, candles: result.candles.filter(b => {
    const day = istDate(b.t);
    return day < date || (day === date && minutes >= SETTLE_MIN);
  }) };
}

function compactStats(s) {
  if (!s || !s.n) return { n: 0 };
  return { n: s.n, win: r1(s.winRate), pf: r2(s.pf), exp: r2(s.expectancy), avgR: r2(s.avgR), dd: r1(s.maxDD), t: r2(s.tstat), bars: r1(s.avgBars), tot: r1(s.totalRet) };
}
const grade = (score) => (score >= 75 ? 'A' : score >= 62 ? 'B' : score >= 50 ? 'C' : 'D');
/** Universe-wide intraday track record → plain label (60 sessions of data, so be modest). */

/** Split a daily series into completed bars and today's in-progress bar (if any). */
function splitLive(bars, plan) {
  if (plan.partialToday && bars.length && bars[bars.length - 1].d === plan.status.date) {
    return { complete: bars.slice(0, -1), live: bars[bars.length - 1] };
  }
  return { complete: bars, live: null };
}

function indexSummary(ix, res, plan) {
  if (!res?.candles?.length) return { ...ix, error: res?.error || 'NO_DATA' };
  const { complete, live } = splitLive(withDates(res.candles), plan);
  if (complete.length < 30) return { ...ix, error: 'SHORT_HISTORY' };
  const A = toArrays(complete);
  const x = computeDailyIndicators(A);
  const i = A.c.length - 1;
  const rating = technicalRating(x, i);
  const ltp = live ? live.c : A.c[i];
  const prevClose = live ? A.c[i] : A.c[i - 1];
  const spark = A.c.slice(-60).map(r2);
  if (live) spark.push(r2(live.c));
  return {
    ...ix, ltp: r2(ltp), prevClose: r2(prevClose), chg: r2(ltp - prevClose), chgPct: r2((ltp / prevClose - 1) * 100),
    live: !!live, asOf: live ? live.d : A.d[i],
    r5: r2((A.c[i] / A.c[Math.max(0, i - 5)] - 1) * 100), r20: r2((A.c[i] / A.c[Math.max(0, i - 20)] - 1) * 100),
    rating: rating.label, ratingScore: rating.score, rsi: r1(x.rsi14[i]),
    above50: A.c[i] > x.ema50[i], above200: A.c[i] > x.ema200[i], stDir: x.stDir[i],
    spark, _x: x, _A: A,
  };
}

/**
 * Share of stocks trading above their own 50-day EMA, per date (needs ≥ 20 stocks that day).
 * The buy filter was researched on NIFTY 500 breadth, so only NIFTY 500 members are counted
 * whenever enough of them are in the scanned universe (small caps would drag the number down).
 */
function breadthByDate(dres, plan, stocks, members) {
  const above = new Map(), total = new Map();
  const inBasis = (k) => !members || members.has(stocks[k].symbol);
  for (let k = 0; k < dres.length; k++) {
    const res = dres[k];
    if (!res?.candles?.length || !inBasis(k)) continue;
    const { complete } = splitLive(withDates(res.candles), plan);
    const c = complete.map((b) => b.c);
    const e = ema(c, 50);
    for (let i = 0; i < c.length; i++) {
      if (!Number.isFinite(e[i])) continue;
      const d = complete[i].d;
      total.set(d, (total.get(d) || 0) + 1);
      if (c[i] > e[i]) above.set(d, (above.get(d) || 0) + 1);
    }
  }
  const out = new Map();
  for (const [d, n] of total) if (n >= 20) out.set(d, (above.get(d) || 0) / n);
  return out;
}

function processStock(meta, res, plan, mkt, settings, fno, breadth, benchmarks) {
  const base = { symbol: meta.symbol, name: meta.name, industry: meta.industry, fno: fno.has(meta.symbol) };
  if (!res || !res.candles?.length) return { ...base, error: res?.error || 'NO_DATA' };
  const { complete, live } = splitLive(withDates(res.candles), plan);
  if (complete.length < 60) return { ...base, error: 'SHORT_HISTORY' };
  const A = toArrays(complete);
  const an = analyzeDaily(A, { costPct: settings.swingCostPct, breadth });
  const { F, r20 } = stockFeatures(an.x, A.d, mkt);
  const labels = stockLabels(A.c);
  const s0 = Math.max(0, A.c.length - 80);
  const x = an.x;
  const series = {
    candles: complete.slice(-750).map(bar => ({ time: bar.d, open: bar.o, close: bar.c })),
    ema50: [], rsi: [],
  };
  for (let i = Math.max(0, A.d.length - 750); i < A.d.length; i++) {
    series.ema50.push({ time: A.d[i], value: r2(x.ema50[i]) });
    series.rsi.push({ time: A.d[i], value: r2(x.rsi14[i]) });
  }
  const outcomes = Object.fromEntries(['today', 'tomorrow'].map(key => [key,
    plan.dataLag || plan.lastComplete !== A.d.at(-1) ? null : comparableSessions(series, plan[key], settings.intradayCostPct)]));
  const dailyCtx = {
    d: A.d.slice(s0), h: A.h.slice(s0), l: A.l.slice(s0), c: A.c.slice(s0),
    atr14: x.atr14.slice(s0), ema20: x.ema20.slice(s0), ema50: x.ema50.slice(s0),
  };
  delete an.x;
  const lastD = A.d[A.d.length - 1];
  return {
    ...base, an, live, dates: A.d, closes: A.c, F, r20, labels, dailyCtx, outcomes,
    research: chartResearch(A, meta.industry, benchmarks, an, settings),
    stale: lastD < plan.lastComplete, lastDate: lastD, fetchError: res.error || null,
    shortHistory: A.c.length < 252,
  };
}

/** Cross-sectional momentum rank (0..1 -> stored as -0.5..0.5) for every date. */
function fillRsRank(recs, dateIndex) {
  const buckets = new Map();
  recs.forEach((rec, ri) => {
    for (let i = 0; i < rec.dates.length; i++) {
      const v = rec.r20[i];
      if (!isNum(v)) continue;
      const k = dateIndex.get(rec.dates[i]);
      if (k === undefined) continue;
      let b = buckets.get(k);
      if (!b) buckets.set(k, (b = []));
      b.push([ri, i, v]);
    }
  });
  for (const b of buckets.values()) {
    b.sort((p, q) => p[2] - q[2]);
    const m = b.length;
    for (let j = 0; j < m; j++) {
      const [ri, i] = b[j];
      const rank = m > 1 ? j / (m - 1) : 0.5;
      recs[ri].F[i * D + RS_RANK_IDX] = rank - 0.5;
      if (i === recs[ri].dates.length - 1) recs[ri].rsRank = rank;
    }
  }
}

async function getModels(recs, masterDates, plan, uniKey, progress, simulate = false) {
  const cached = await readJson(MODEL_FILE);
  const compatible = cached && cached.version === MODEL_VERSION && cached.universe === uniKey && cached.D === D;
  if (compatible && cached.basis === plan.lastComplete) {
    return { ...cached, fromCache: true };
  }
  const dateIndex = new Map(masterDates.map((d, k) => [d, k]));
  const nDates = masterDates.length;
  const minK = nDates - 1 - (750 + 252 + 30);
  const okRow = (rec, i) => {
    const off = i * D;
    for (let k = 0; k < D; k++) if (!Number.isFinite(rec.F[off + k])) return false;
    return true;
  };
  let N = 0;
  for (const rec of recs) {
    for (let i = WARMUP; i < rec.dates.length; i++) {
      const k = dateIndex.get(rec.dates[i]);
      if (k !== undefined && k >= minK && okRow(rec, i)) N++;
    }
  }
  if (N < 20000) throw new Error(`Not enough clean history to train the model (${N} rows). Try a larger universe.`);
  const F = new Float32Array(N * D), dateIdx = new Int32Array(N);
  const yAbs = { h1: new Float32Array(N), h2: new Float32Array(N), h5: new Float32Array(N) };
  const r = { h1: new Float32Array(N), h2: new Float32Array(N), h5: new Float32Array(N) };
  let q = 0;
  for (const rec of recs) {
    for (let i = WARMUP; i < rec.dates.length; i++) {
      const k = dateIndex.get(rec.dates[i]);
      if (k === undefined || k < minK || !okRow(rec, i)) continue;
      F.set(rec.F.subarray(i * D, i * D + D), q * D);
      dateIdx[q] = k;
      for (const h of ['h1', 'h2', 'h5']) { yAbs[h][q] = rec.labels.y[h][i]; r[h][q] = rec.labels.r[h][i]; }
      q++;
    }
  }
  // the model learns "beats the median stock" (see ml.js header for why)
  const y = { h1: relativeLabels(r.h1, dateIdx, N), h2: relativeLabels(r.h2, dateIdx, N), h5: relativeLabels(r.h5, dateIdx, N) };
  const data = { F, dateIdx, y, yAbs, r, N, nDates };
  const models = {
    version: MODEL_VERSION, basis: plan.lastComplete, universe: uniKey, D, trainedAt: new Date().toISOString(),
    rows: N, features: FEATURES.map((f) => f[0]), horizons: {},
  };
  const hs = ['h1', 'h2', 'h5'];
  for (let k = 0; k < hs.length; k++) {
    progress(0.62 + 0.12 * (k / hs.length), `Training ${hs[k]} prediction model (${N.toLocaleString('en-IN')} samples)`);
    await yieldLoop();
    models.horizons[hs[k]] = trainHorizon(data, hs[k]);
  }
  if (!simulate) await writeJson(MODEL_FILE, models);
  return models;
}

function rowFor(rec, date) {
  for (let i = rec.dates.length - 1; i >= 0; i--) {
    if (rec.dates[i] === date) return i;
    if (rec.dates[i] < date) return -1;
  }
  return -1;
}

function predictFor(rec, models, date, h, steps) {
  if (!date || !models?.horizons?.[h]) return null;
  const i = rowFor(rec, date);
  if (i < 0) return null;
  const pr = predictRow(models.horizons[h], rec.F.subarray(i * D, i * D + D));
  const c = rec.closes[i];
  const s = rec.an.sigma * Math.sqrt(steps);
  return { p: r3(pr.p), drivers: pr.drivers, basis: date, basisClose: r2(c), lo: r2(c * Math.exp(-1.2816 * s)), hi: r2(c * Math.exp(1.2816 * s)) };
}

function marketRegime(niftySum, breadth) {
  const x = niftySum._x, i = niftySum._A.c.length - 1;
  const rating = technicalRating(x, i).score;
  const score = clamp(0.6 * rating + 0.4 * (breadth.above50 - 50) * 2, -100, 100);
  const label = score >= 35 ? 'Bullish' : score >= 10 ? 'Mildly Bullish' : score > -10 ? 'Neutral' : score > -35 ? 'Mildly Bearish' : 'Bearish';
  return { score: Math.round(score), label, niftyRating: rating };
}

function swingRow(rec, key, sig, prior, regime) {
  const strat = SWING_BY_KEY[key];
  const st = rec.an.swing[key].stats;
  const side = strat.side;
  const edgeR = shrunkR(st, prior?.avgR ?? 0, 10);
  const ref = sig.entry.type === 'stop' ? sig.entry.price : rec.an.last.c;
  const risk = Math.abs(ref - sig.stop);
  const target = sig.targetR ? ref + side * sig.targetR * risk : null;
  const t1 = ref + side * risk, t2 = ref + side * 2 * risk;
  const p5rank = rec.pred?.p5?.rank ?? 0.5;
  const comps = {
    edge: clamp(edgeR / 0.4, -1, 1),
    ml: clamp(side * (p5rank - 0.5) * 2, -1, 1),
    rating: clamp((side * rec.an.rating.score) / 100, -1, 1),
    rs: side * ((rec.rsRank ?? 0.5) - 0.5) * 2,
    regime: (side * regime.score) / 100,
    liq: (Math.min(rec.an.liquidity.avgValCr, 50) / 50) * 2 - 1,
  };
  const score = clamp(50 + 50 * (0.4 * comps.edge + 0.2 * comps.ml + 0.15 * comps.rating + 0.1 * comps.rs + 0.1 * comps.regime + 0.05 * comps.liq), 0, 100);
  const validated = (st.n || 0) >= 6 && st.pf >= 1.2 && st.avgR > 0 && edgeR > 0;
  return {
    symbol: rec.symbol, name: rec.name, industry: rec.industry, fno: rec.fno,
    key, strategy: strat.name, family: strat.family, side,
    entryType: sig.entry.type, entry: r2(ref), maxEntry: sig.entry.maxGapAtr != null ? r2(ref + side * sig.entry.maxGapAtr * sig.atr) : null,
    stop: r2(sig.stop), target: r2(target), t1: r2(t1), t2: r2(t2), riskPct: r2((risk / ref) * 100), exitNote: sig.exitNote || null, maxBars: sig.maxBars, trail: r2(rec.an.ind.st),
    close: r2(rec.an.last.c), ltp: r2(rec.live?.c ?? rec.an.last.c), setupDate: rec.an.lastDate, atr: r2(sig.atr),
    stats: compactStats(st), targetTest: rec.an.swing[key].targetTest, edgeR: r2(edgeR), validated, score: Math.round(score), grade: grade(score),
    comps: Object.fromEntries(Object.entries(comps).map(([k, v]) => [k, r2(v)])),
    p5: rec.pred?.p5?.p ?? null, p5r: r2(rec.pred?.p5?.rank), pTom: rec.pred?.tomorrow?.p ?? null, pTomR: r2(rec.pred?.tomorrow?.rank), rating: rec.an.rating.label, ratingScore: rec.an.rating.score,
    rsRank: r2(rec.rsRank), valCr: r1(rec.an.liquidity.avgValCr),
  };
}

function computeRvol(prep, focus) {
  const { X, sessions } = prep;
  const fi = sessions.findIndex((s) => s.date === focus);
  if (fi < 1) return null;
  const fs = sessions[fi];
  const lastMin = X.mi[fs.end];
  let today = 0;
  for (let i = fs.start; i <= fs.end; i++) today += X.v[i];
  let tot = 0, cnt = 0;
  for (const s of sessions.slice(Math.max(0, fi - 10), fi)) {
    let cum = 0;
    for (let i = s.start; i <= s.end && X.mi[i] <= lastMin; i++) cum += X.v[i];
    tot += cum; cnt++;
  }
  return cnt && tot > 0 ? today / (tot / cnt) : null;
}

/** The most liquid names that get 5-minute data. */
export function pickIntradayCands(recs, settings) {
  return recs
    .filter((r) => !r.error && !r.stale && r.an.last.c >= settings.minPrice && r.an.liquidity.avgValCr >= settings.intradayMinValueCr)
    .sort((a, b) => b.an.liquidity.avgValCr - a.an.liquidity.avgValCr)
    .slice(0, settings.intradayCount);
}

/** Just the fields the intraday stage needs, so intraday-only refreshes can skip daily analysis. */
function compactRec(r) {
  const an = r.an;
  return {
    symbol: r.symbol, name: r.name, industry: r.industry, fno: r.fno, stale: r.stale, dailyCtx: r.dailyCtx,
    an: {
      liquidity: { avgValCr: an.liquidity.avgValCr }, last: { c: an.last.c, chgPct: an.last.chgPct },
      rating: { score: an.rating.score, label: an.rating.label },
      ind: { atr: an.ind.atr, atrPct: an.ind.atrPct, ema20: an.ind.ema20, ema50: an.ind.ema50 },
      levels: { pivots: an.levels.pivots, cprRank: an.levels.cprRank, pdh: an.levels.pdh, pdl: an.levels.pdl },
      patterns: an.patterns.map((p) => ({ name: p.name })),
    },
    pred: { today: r.pred?.today ? { p: r.pred.today.p, rank: r.pred.today.rank } : null, nextSession: r.pred?.nextSession ? { p: r.pred.nextSession.p, rank: r.pred.nextSession.rank } : null },
  };
}

/** Intraday stage: fetch 5-minute data for the most liquid names, evaluate setups, build the trade plan. */
export async function intradayStage({ cands, plan, settings, store, nowMs, offline, progress, regime, simulate = false }) {
  const nowSec = Math.floor(nowMs / 1000);
  const liveDate = plan.today.state === 'LIVE' ? plan.status.date : null;
  const niftyRes = await updateIntraday(store, '^NSEI', { offline });
  let niftyIntra = null;
  if (niftyRes?.candles?.length) {
    const nb = niftyRes.candles.filter((b) => b.t + 300 <= nowSec);
    const lastD = nb.length ? istDate(nb.at(-1).t) : null;
    const today = nb.filter((b) => istDate(b.t) === lastD);
    const prevDayBars = nb.filter((b) => istDate(b.t) < lastD);
    const prevClose = prevDayBars.length ? prevDayBars[prevDayBars.length - 1].c : null;
    if (today.length && prevClose) {
      niftyIntra = { date: lastD, ltp: r2(today[today.length - 1].c), chgPct: r2((today[today.length - 1].c / prevClose - 1) * 100), time: istHHMM(today[today.length - 1].t), bars: today.map((b) => [b.t, r2(b.c)]) };
    }
  }
  const res = await mapPool(cands, settings.concurrency, (rec) => updateIntraday(store, rec.symbol, { offline }),
    (d, n) => progress(0.78 + 0.14 * (d / n), `5-minute candles ${d}/${n}`));
  const per = [];
  for (let k = 0; k < cands.length; k++) {
    const rec = cands[k], r = res[k];
    if (!r?.candles?.length) continue;
    // completed candles drive every signal; the candle in progress only supplies the entry
    // open, the latest price and a live stop check (in a replay only its open is "known")
    const completed = r.candles.filter((b) => b.t + 300 <= nowSec);
    if (completed.length < 40) continue;
    const inProgress = r.candles.find((b) => b.t <= nowSec && b.t + 300 > nowSec) || null;
    const forming = inProgress && simulate ? { t: inProgress.t, o: inProgress.o, h: inProgress.o, l: inProgress.o, c: inProgress.o } : inProgress;
    const prep = prepareIntraday(completed, rec.dailyCtx);
    const ia = analyzeIntraday(prep, { costPct: settings.intradayCostPct, liveDate });
    const lastBar = forming || completed[completed.length - 1];
    per.push({ rec, prep, ia, ltp: lastBar.c, ltpT: lastBar.t, rvol: computeRvol(prep, ia.focus), forming,
      fresh: !!forming && !offline && !simulate && !r.error && !r.stale });
    if (k % 10 === 0) await yieldLoop();
  }
  const focusCounts = new Map();
  for (const p of per) focusCounts.set(p.ia.focus, (focusCounts.get(p.ia.focus) || 0) + 1);
  const focus = [...focusCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;

  const tradesByKey = Object.fromEntries(INTRADAY_STRATEGIES.map(s => [s.key, per.flatMap(p => {
    const run = p.ia.results[s.key];
    return [...run.trades, ...run.todayTrades].map(t => ({ ...t, symbol: p.rec.symbol }));
  })]));
  const audit = auditSignals(tradesByKey, per.flatMap(p => p.prep.sessions.map(session => session.date)), focus);
  const priors = {};
  for (const s of INTRADAY_STRATEGIES) priors[s.key] = {
    ...tradeStats(tradesByKey[s.key].filter(t => istDate(t.exitT) < focus)), evidence: audit.current[s.key],
  };
  const nextPriors = Object.fromEntries(INTRADAY_STRATEGIES.map(s => [s.key, {
    ...tradeStats(tradesByKey[s.key].filter(t => istDate(t.exitT) <= focus)), evidence: audit.next[s.key],
  }]));

  const rows = [];
  const niftyDir = niftyIntra && niftyIntra.date === focus ? clamp(niftyIntra.chgPct / 0.8, -1, 1) : 0;
  for (const p of per) {
    if (p.ia.focus !== focus) continue;
    const { rec, prep } = p;
    const X = prep.X;
    for (const s of INTRADAY_STRATEGIES) {
      const R = p.ia.results[s.key];
      const edgeR = shrunkR(R.stats, priors[s.key].avgR ?? 0, 15);
      const items = [];
      for (const tr of R.todayTrades) {
        items.push({ status: tr.reason === 'stop' ? 'STOP HIT' : 'DAY-END EXIT', sigT: X.t[tr.sigIdx], entryT: tr.entryT, exitT: tr.exitT, entry: tr.entry, stop: tr.stop, exit: tr.exit, pnlPct: tr.retPct, r: tr.r });
      }
      if (R.open) items.push({ status: 'ACTIVE', sigT: X.t[R.open.sigIdx], entryT: R.open.entryT, entry: R.open.entry, stop: R.open.stop, pnlPct: R.open.unrealPct, r: (s.side * (p.ltp - R.open.entry)) / R.open.risk });
      if (R.pending) {
        const ref = R.pending.ref, risk = Math.abs(ref - R.pending.stop);
        items.push({ status: 'PENDING', sigT: X.t[R.pending.sigIdx], entry: ref, stop: R.pending.stop, pnlPct: null, r: null });
      }
      for (const it of items) {
        const risk = Math.abs(it.entry - it.stop);
        const movedR = it.status === 'ACTIVE' ? Math.max(0, (s.side * (p.ltp - it.entry)) / risk) : 0;
        const tRank = rec.pred?.today?.rank ?? rec.pred?.nextSession?.rank ?? 0.5;
        const comps = {
          edge: clamp(edgeR / 0.3, -1, 1),
          daily: clamp((s.side * rec.an.rating.score) / 100, -1, 1),
          ml: clamp(s.side * (tRank - 0.5) * 2, -1, 1),
          market: s.side * niftyDir * 0.5 + (s.side * regime.score) / 200,
          rvol: p.rvol != null ? clamp(p.rvol - 1, -1, 1) : 0,
          timing: 1 - clamp(movedR, 0, 2),
        };
        const score = clamp(50 + 50 * (0.35 * comps.edge + 0.15 * comps.daily + 0.15 * comps.ml + 0.1 * comps.market + 0.1 * comps.rvol + 0.15 * comps.timing), 0, 100);
        rows.push({
          symbol: rec.symbol, name: rec.name, industry: rec.industry, fno: rec.fno,
          key: s.key, strategy: s.name, side: s.side, status: it.status,
          sigTime: istHHMM(it.sigT), entryTime: it.entryT ? istHHMM(it.entryT) : null, exitTime: it.exitT ? istHHMM(it.exitT) : null,
          entry: r2(it.entry), stop: r2(it.stop), t1: r2(it.entry + s.side * risk), t2: r2(it.entry + s.side * 2 * risk), exit: r2(it.exit), riskPct: r2((risk / it.entry) * 100),
          pnlPct: r2(it.pnlPct), r: r2(it.r), ltp: r2(p.ltp), ltpTime: istHHMM(p.ltpT), rvol: r2(p.rvol),
          stats: compactStats(R.stats), edgeR: r2(edgeR), validated: stockEligible(R.stats),
          stratStatus: strategyStatus(priors[s.key]), stratPf: r2(priors[s.key].pf),
          eligible: strategyStatus(priors[s.key]) === PASSED && stockEligible(R.stats),
          score: Math.round(score), grade: grade(score), comps: Object.fromEntries(Object.entries(comps).map(([k, v]) => [k, r2(v)])),
          rating: rec.an.rating.label, pToday: rec.pred?.today?.p ?? null, pTodayR: r2(tRank),
        });
      }
    }
  }
  const order = { ACTIVE: 0, PENDING: 1, 'DAY-END EXIT': 2, 'STOP HIT': 3 };
  rows.sort((a, b) => order[a.status] - order[b.status] || b.score - a.score);

  // Session watchlist (levels for the next session after the last completed daily bar).
  const watch = [];
  for (const rec of cands) {
    const an = rec.an, A = an.ind.atr, pv = an.levels.pivots;
    const pT = rec.pred?.nextSession?.p ?? 0.5, pRank = rec.pred?.nextSession?.rank ?? 0.5;
    const biasScore = 0.5 * (an.rating.score / 100) + 0.5 * (pRank - 0.5) * 2;
    const bias = biasScore > 0.2 ? 'LONG' : biasScore < -0.2 ? 'SHORT' : 'NEUTRAL';
    const p = per.find((q) => q.rec === rec);
    const sideKey = bias === 'SHORT' ? ['ORB_S', 'PDL_S', 'VWP_S'] : ['ORB_L', 'PDH_L', 'VWP_L'];
    let bestEdge = -Infinity, bestKey = null;
    if (p) for (const k of sideKey) { const e = shrunkR(p.ia.results[k].stats, priors[k].avgR ?? 0, 15); if (e > bestEdge) { bestEdge = e; bestKey = k; } }
    const narrowCpr = an.levels.cprRank <= 0.25;
    const compress = an.patterns.some((q) => q.name === 'NR7' || q.name === 'Inside Bar');
    const comps = {
      vol: clamp((an.ind.atrPct - 1) / 1.5, -1, 1),
      cpr: (0.5 - an.levels.cprRank) * 2,
      compress: compress ? 1 : -0.2,
      trend: clamp(Math.abs(an.rating.score) / 50 - 1, -1, 1),
      ml: clamp(Math.abs(pRank - 0.5) * 4 - 1, -1, 1),
      edge: isFinite(bestEdge) ? clamp(bestEdge / 0.3, -1, 1) : 0,
    };
    // a NEUTRAL bias has no direction to trade, so it cannot rank as a top idea
    const score = clamp(50 + 50 * (0.15 * comps.vol + 0.15 * comps.cpr + 0.1 * comps.compress + 0.15 * comps.trend + 0.15 * comps.ml + 0.3 * comps.edge) - (bias === 'NEUTRAL' ? 15 : 0), 0, bias === 'NEUTRAL' ? 74 : 100);
    const lr = clamp(0.3 * A, 0.002 * an.levels.pdh, 0.6 * A);
    const sr = clamp(0.3 * A, 0.002 * an.levels.pdl, 0.6 * A);
    watch.push({
      symbol: rec.symbol, name: rec.name, industry: rec.industry, fno: rec.fno, bias, score: Math.round(score), grade: grade(score),
      close: r2(an.last.c), ltp: p ? r2(p.ltp) : null, atr: r2(A), atrPct: r2(an.ind.atrPct),
      longAbove: r2(an.levels.pdh), longStop: r2(an.levels.pdh - lr), longTarget: r2(an.levels.pdh + 2 * lr),
      shortBelow: r2(an.levels.pdl), shortStop: r2(an.levels.pdl + sr), shortTarget: r2(an.levels.pdl - 2 * sr),
      pivots: Object.fromEntries(Object.entries(pv).map(([k, v]) => [k, r2(v)])),
      narrowCpr, cprRank: r2(an.levels.cprRank), compress, patterns: an.patterns.map((q) => q.name),
      pNext: pT, pNextR: r2(pRank), rating: an.rating.label, ratingScore: an.rating.score,
      bestKey, bestEdge: isFinite(bestEdge) ? r2(bestEdge) : null, rvol: p ? r2(p.rvol) : null,
      valCr: r1(an.liquidity.avgValCr),
    });
  }
  watch.sort((a, b) => b.score - a.score);

  const tradePlan = buildTradePlan({ per, cands, plan, nowMs, settings, priorsFull: priors, nextPriors, focus, niftyIntra, regime });
  // Time Machine odds, risk gate, news and big deals (day-trader-skill pack, adapted for NSE)
  await enrichTradePlan(tradePlan, per, { settings, nowMs, offline, simulate });
  if (!simulate && !offline && focus) {
    const closedSt = new Set(['STOP HIT', 'DAY-END EXIT']);
    const recordedAt = Date.now();
    await saveSession(focus, {
      final: focus < plan.status.date || ['POST', 'NO_SESSION'].includes(tradePlan.state), version: EVIDENCE_VERSION,
      observed: focus !== plan.status.date || tradePlan.state !== 'LIVE' ? [] :
        [...tradePlan.enter, ...tradePlan.enterResearch].filter(t => {
          const start = Date.parse(focus + 'T' + t.entryTime + ':00+05:30');
          return recordedAt >= start && recordedAt < start + 300000;
        }).map(t => ({ symbol: t.symbol, key: t.key, sigTime: t.sigTime, entryTime: t.entryTime, suggested: t.suggested,
          label: t.evidence.strategyStatus, version: EVIDENCE_VERSION, observedAt: new Date(recordedAt).toISOString(),
          referencePrice: t.ltp, side: t.side, stop: t.stop, costPct: settings.intradayCostPct,
          legacyLabel: audit.current[t.key]?.legacy, paperTrial: trialKey(settings, EVIDENCE_VERSION) })),
      trades: rows.map((x) => ({
        symbol: x.symbol, key: x.key, strategy: x.strategy, side: x.side, status: x.status, closed: closedSt.has(x.status),
        suggested: x.eligible, label: x.stratStatus, sigTime: x.sigTime, entryTime: x.entryTime, exitTime: x.exitTime,
        entry: x.entry, stop: x.stop, exit: x.exit, pnlPct: x.pnlPct, r: x.r, score: x.score,
      })),
    });
  }

  return {
    focus, focusIsToday: focus === plan.status.date, live: !!liveDate, universeSize: cands.length, analyzed: per.length,
    nifty: niftyIntra, tradePlan, audit,
    ltps: Object.fromEntries(per.map((p) => [p.rec.symbol, { ltp: r2(p.ltp), t: p.ltpT, fresh: p.fresh }])),
    priors: Object.fromEntries(Object.entries(priors).map(([k, v]) => [k, compactStats(v)])),
    signals: rows, watch,
    // per-symbol strategy stats (for the stock page)
    stockStats: Object.fromEntries(per.map((p) => [p.rec.symbol, Object.fromEntries(INTRADAY_STRATEGIES.map((s) => [s.key, compactStats(p.ia.results[s.key].stats)]))])),
  };
}

/**
 * Full scan. mode 'full' refreshes everything; 'intraday' reuses cached daily candles and only
 * refreshes 5-minute data (fast enough for 5-minute auto refresh during market hours).
 */
export async function runScan({ settings, mode = 'full', onProgress = () => {}, nowMs = Date.now(), offline = false, simulate = false } = {}) {
  const t0 = Date.now();
  const store = new CandleStore();
  const progress = (frac, msg) => onProgress({ frac: Math.min(1, Math.max(0, frac)), msg });
  if (simulate) offline = true; // a replay must only use data that is already cached
  if (mode === 'intraday' && !simulate) {
    const fast = await intradayRefresh({ settings, nowMs, progress, simulate, offline, t0 });
    if (fast) return fast;
    log('Intraday refresh needs a full scan first (new session or settings changed).');
  }
  const dailyOffline = offline || mode === 'intraday';
  yahooStats.requests = 0; yahooStats.retries = 0; yahooStats.failures = 0;

  progress(0.01, 'Loading stock universe from NSE');
  const uni = await loadUniverse(settings.universe);
  const fno = await loadFnoSet();

  progress(0.03, 'Updating NIFTY, sector indices and India VIX');
  const dailyData = async symbol => {
    const result = await updateDaily(store, symbol, { years: settings.historyYears, offline: dailyOffline });
    return simulate ? replayDaily(result, nowMs) : result;
  };
  const idxRes = await mapPool(INDICES, 4, ix => dailyData(ix.sym));
  const niftyRes = idxRes[0];
  if (!niftyRes?.candles?.length) throw new Error(`Could not load NIFTY 50 data (${niftyRes?.error || 'no data'}). Check your internet connection.`);
  const niftyBars = withDates(niftyRes.candles);
  const cal = new TradingCalendar({ holidays: loadHolidayConfig(), sessionDates: niftyBars.map((b) => b.d) });
  if (!dailyOffline) cal.learnNextSession(niftyRes.meta?.sessionStart, nowMs);
  const plan = sessionPlan(cal, niftyBars[niftyBars.length - 1].d, nowMs);

  const indices = INDICES.map((ix, k) => indexSummary(ix, idxRes[k], plan));
  const niftySum = indices[0];
  if (niftySum.error) throw new Error('NIFTY 50 history too short');
  const vixSum = indices[2];
  const masterDates = niftySum._A.d;
  const benchmarks = researchMarket(indices, cal.nextTradingDay(masterDates.at(-1)));
  const vixBars = vixSum._A ? vixSum._A.d.map((d, k) => ({ d, c: vixSum._A.c[k] })) : [];
  const mkt = marketContext(niftySum._x, masterDates, vixBars);

  progress(0.05, `Updating daily candles for ${uni.stocks.length} stocks`);
  const dres = await mapPool(uni.stocks, settings.concurrency, s => dailyData(s.symbol),
    (d, n) => progress(0.05 + 0.4 * (d / n), `Daily candles ${d}/${n}`));

  progress(0.46, 'Analysing charts and backtesting swing strategies');
  // breadth basis = NIFTY 500 members (as in the research) when ≥ 150 of them are scanned
  let members = null;
  try {
    const n500 = new Set((await loadUniverse('NIFTY500')).stocks.map((s) => s.symbol));
    if (uni.stocks.filter((s) => n500.has(s.symbol)).length >= 150) members = n500;
  } catch { /* fall back to the whole universe */ }
  const breadthBasis = members ? 'NIFTY 500' : uni.label;
  const breadthMap = breadthByDate(dres, plan, uni.stocks, members);
  const recs = [], failed = [];
  for (let k = 0; k < uni.stocks.length; k++) {
    const rec = processStock(uni.stocks[k], dres[k], plan, mkt, settings, fno, breadthMap, benchmarks);
    if (rec.error) failed.push({ symbol: rec.symbol, error: rec.error });
    else recs.push(rec);
    if (k % 25 === 0) { progress(0.46 + 0.14 * (k / uni.stocks.length), `Analysing ${k}/${uni.stocks.length}`); await yieldLoop(); }
  }
  if (recs.length < 10) throw new Error(`Only ${recs.length} stocks have usable data. Check the internet connection and try again.`);

  const dateIndex = new Map(masterDates.map((d, k) => [d, k]));
  fillRsRank(recs, dateIndex);

  // strategy priors (universe-wide performance of each swing setup), incl. the last 12 months
  const swingAgg = {};
  const recentFrom = Date.parse(plan.lastComplete) / 1000 - 365 * 86400;
  for (const s of SWING_STRATEGIES) {
    const all = recs.flatMap((r) => r.an.swing[s.key].tradesForAgg);
    const byYear = {};
    for (const tr of all) { const y = istDate(tr.entryT).slice(0, 4); (byYear[y] ||= []).push(tr); }
    const recent = tradeStats(all.filter((tr) => tr.entryT >= recentFrom));
    swingAgg[s.key] = {
      stats: tradeStats(all), recent,
      byYear: Object.fromEntries(Object.entries(byYear).sort().map(([y, arr]) => [y, compactStats(tradeStats(arr))])),
      status: !recent.n ? 'No recent trades' : recent.pf >= 1.2 ? 'Working' : recent.pf >= 0.95 ? 'Mixed' : 'Struggling',
    };
  }
  for (const r of recs) for (const s of SWING_STRATEGIES) delete r.an.swing[s.key].tradesForAgg;

  progress(0.6, 'Training / loading prediction models');
  const models = await getModels(recs, masterDates, plan, uni.key, progress, simulate);

  progress(0.75, 'Predicting today, tomorrow and 5-day direction');
  const tomSteps = plan.tomorrow.horizon === 'h2' ? 2 : 1;
  for (const rec of recs) {
    rec.pred = {
      today: plan.today.basis ? predictFor(rec, models, plan.today.basis, 'h1', 1) : null,
      tomorrow: predictFor(rec, models, plan.tomorrow.basis, plan.tomorrow.horizon, tomSteps),
      nextSession: predictFor(rec, models, plan.lastComplete, 'h1', 1),
      p5: predictFor(rec, models, plan.lastComplete, 'h5', 5),
    };
    if (plan.today.state === 'CLOSED' && rec.pred.today) {
      const iT = rowFor(rec, plan.today.date), iB = rowFor(rec, plan.today.basis);
      if (iT >= 0 && iB >= 0) rec.pred.today.actualPct = r2((rec.closes[iT] / rec.closes[iB] - 1) * 100);
    }
  }
  // Rank each prediction within the day's universe (0 = weakest, 1 = strongest): the validated
  // use of the model is ranking (top vs bottom decile), so labels are rank-based.
  for (const key of ['today', 'tomorrow', 'nextSession', 'p5']) {
    const arr = recs.filter((r) => r.pred[key]?.p != null && !r.stale).sort((a, b) => a.pred[key].p - b.pred[key].p);
    arr.forEach((r, j) => { r.pred[key].rank = arr.length > 1 ? j / (arr.length - 1) : 0.5; });
  }

  // breadth & regime
  const valid = recs.filter((r) => !r.stale);
  const core = members ? valid.filter((r) => members.has(r.symbol)) : valid; // same basis as the buy filter
  const pctOf = (f, arr = core) => (arr.length ? (arr.filter(f).length / arr.length) * 100 : 0);
  const liveChg = (r) => (r.live ? (r.live.c / r.an.last.c - 1) * 100 : r.an.last.chgPct);
  const mapAbove50 = breadthMap.get(plan.lastComplete);
  const breadth = {
    basis: breadthBasis, count: core.length,
    above20: r1(pctOf((r) => r.an.last.c > r.an.ind.ema20)),
    // exactly the number the swing buy filter sees for the latest session
    above50: r1(Number.isFinite(mapAbove50) ? mapAbove50 * 100 : pctOf((r) => r.an.last.c > r.an.ind.ema50)),
    above200: r1(pctOf((r) => isNum(r.an.ind.ema200) && r.an.last.c > r.an.ind.ema200)),
    advances: core.filter((r) => liveChg(r) > 0).length,
    declines: core.filter((r) => liveChg(r) < 0).length,
    newHighs: core.filter((r) => r.an.last.c >= r.an.ind.hi52 * 0.999).length,
    newLows: core.filter((r) => r.an.last.c <= r.an.ind.lo52 * 1.001).length,
    all: { count: valid.length, above50: r1(pctOf((r) => r.an.last.c > r.an.ind.ema50, valid)), advances: valid.filter((r) => liveChg(r) > 0).length, declines: valid.filter((r) => liveChg(r) < 0).length },
    live: !!plan.partialToday,
  };
  const regime = marketRegime(niftySum, breadth);
  regime.vix = vixSum.error ? null : { value: vixSum.ltp, chgPct: vixSum.chgPct };
  regime.notes = [];
  if (regime.vix?.value >= 20) regime.notes.push('India VIX is elevated (≥ 20): expect wider swings — consider smaller position sizes.');
  if (regime.vix?.value && regime.vix.value < 12) regime.notes.push('India VIX is very low: complacency; breakouts can fail more often.');
  regime.buySetupsActive = breadth.above50 > 50;
  if (!regime.buySetupsActive) regime.notes.push(`Only ${breadth.above50}% of ${breadth.basis} stocks are above their 50-day EMA (needs > 50%). Swing BUY setups are paused — historically they lost money in weak markets. Protect profits and respect EXIT alerts.`);
  else if (breadth.above50 > 65) regime.notes.push('Strong breadth: most stocks are above their 50-day EMA. Buy setups have the wind behind them.');

  // sectors from universe members
  const secMap = new Map();
  for (const r of valid) {
    const s = r.industry || 'Other';
    if (!secMap.has(s)) secMap.set(s, []);
    secMap.get(s).push(r);
  }
  const sectors = [...secMap.entries()].filter(([, arr]) => arr.length >= 2).map(([name, arr]) => ({
    name, count: arr.length,
    r1: r2(arr.reduce((s, r) => s + liveChg(r), 0) / arr.length),
    r5: r2(arr.reduce((s, r) => s + (r.an.perf.r5 ?? 0), 0) / arr.length),
    r20: r2(arr.reduce((s, r) => s + (r.an.perf.r20 ?? 0), 0) / arr.length),
    above50: r1((arr.filter((r) => r.an.last.c > r.an.ind.ema50).length / arr.length) * 100),
    rating: Math.round(arr.reduce((s, r) => s + r.an.rating.score, 0) / arr.length),
  })).sort((a, b) => b.r20 - a.r20);

  // swing lists: BUY setups (validated strategies only), running trades, EXIT / AVOID alerts
  const eligible = (r) => !r.stale && r.an.last.c >= settings.minPrice && r.an.liquidity.avgValCr >= settings.swingMinValueCr;
  const buys = [], running = [], exits = [];
  for (const r of recs) {
    if (!eligible(r)) continue;
    const bearish = [];
    for (const s of SWING_STRATEGIES) {
      const sw = r.an.swing[s.key];
      if (s.recommended && sw.newSignal && !SWING_STRATEGIES.some((other) => other.recommended && r.an.swing[other.key].open)) {
        const row = swingRow(r, s.key, sw.newSignal, swingAgg[s.key].stats, regime);
        row.strategyStatus = swingAgg[s.key].status;
        row.recent = compactStats(swingAgg[s.key].recent);
        buys.push(row);
      }
      if (!s.recommended && s.side === -1 && sw.newSignal) bearish.push(s.name);
      if (s.recommended && sw.open) {
        const mark = r.live?.c ?? sw.open.mark;
        running.push({
          symbol: r.symbol, name: r.name, key: s.key, strategy: s.name, side: s.side, fno: r.fno,
          entryDate: istDate(sw.open.entryT), entry: r2(sw.open.entry), stop: r2(sw.open.stop),
          trail: r2(r.an.ind.st), trailOk: r.an.ind.stDir === 1,
          ltp: r2(mark), pnlPct: r2(((mark - sw.open.entry) / sw.open.entry) * 100),
          rNow: r2((mark - sw.open.entry) / sw.open.risk), barsHeld: sw.open.barsHeld,
        });
      }
    }
    const flags = [...r.an.exitFlags, ...bearish.map((b) => `${b} signal`)];
    if (flags.length) {
      exits.push({ symbol: r.symbol, name: r.name, industry: r.industry, flags, close: r2(r.an.last.c), ltp: r2(r.live?.c ?? r.an.last.c), chgPct: r2(liveChg(r)), rating: r.an.rating.label, ratingScore: r.an.rating.score, trend: r.an.trend, fno: r.fno, pTom: r.pred?.tomorrow?.p ?? null, pTomR: r2(r.pred?.tomorrow?.rank), p5: r.pred?.p5?.p ?? null, severity: flags.length + (r.an.rating.score < -15 ? 1 : 0) });
    }
  }
  buys.sort((a, b) => b.score - a.score);
  // only rules that still work and picks that are safe to hold stay picks; the rest is research
  progress(0.77, 'Checking swing picks (rule record, results dates, circuit bands)');
  const swingChecked = await applySwingChecks(buys, { aggByKey: swingAgg, store, settings, today: istParts(nowMs).date, offline, simulate, nowMs });
  buys.length = 0; buys.push(...swingChecked.picks);
  const swingResearch = swingChecked.research;
  running.sort((a, b) => b.rNow - a.rNow);
  exits.sort((a, b) => b.severity - a.severity || a.ratingScore - b.ratingScore);

  progress(0.78, 'Intraday: fetching 5-minute candles');
  const cands = pickIntradayCands(recs, settings);
  const intraday = await intradayStage({ cands, plan, settings, store, nowMs, offline, progress, regime, simulate });
  if (!simulate) {
    await writeJson(INTRA_CTX_FILE, { universe: uni.key, basis: plan.lastComplete, today: plan.today.date, savedAt: new Date().toISOString(), recs: cands.map(compactRec) });
  }

  // per-stock rows
  const stocks = recs.map((r) => {
    const an = r.an;
    const pvLive = r.live ? pivots(r.live.h, r.live.l, r.live.c) : null;
    return {
      s: r.symbol, n: r.name, ind: r.industry, fno: r.fno,
      ltp: r2(r.live?.c ?? an.last.c), chg: r2(liveChg(r)), live: !!r.live, close: r2(an.last.c), date: r.lastDate,
      r5: r1(an.perf.r5), r20: r1(an.perf.r20), r60: r1(an.perf.r60), r250: r1(an.perf.r250),
      rsi: r1(an.ind.rsi14), adx: r1(an.ind.adx), atrPct: r2(an.ind.atrPct), vr: r2(an.ind.volRatio), val: r1(an.liquidity.avgValCr),
      rt: an.rating.score, rl: an.rating.label, tr: an.trend, st: an.ind.stDir,
      a50: an.last.c > an.ind.ema50, a200: isNum(an.ind.ema200) ? an.last.c > an.ind.ema200 : null,
      h52: isNum(an.ind.hi52) ? r1((an.last.c / an.ind.hi52 - 1) * 100) : null,
      rs: r2(r.rsRank),
      outcomes: r.outcomes, research: r.research, pT: r.pred.today?.p ?? null, pTr: r2(r.pred.today?.rank), aT: r.pred.today?.actualPct ?? null,
      loT: r.pred.today?.lo ?? null, hiT: r.pred.today?.hi ?? null,
      pN: r.pred.tomorrow?.p ?? null, pNr: r2(r.pred.tomorrow?.rank), lo: r.pred.tomorrow?.lo ?? null, hi: r.pred.tomorrow?.hi ?? null,
      p5: r.pred.p5?.p ?? null, p5r: r2(r.pred.p5?.rank), drv: r.pred.tomorrow?.drivers?.slice(0, 3) ?? [],
      pv: Object.fromEntries(Object.entries(an.levels.pivots).map(([k, v]) => [k, r2(v)])),
      pvLive: pvLive ? Object.fromEntries(Object.entries(pvLive).map(([k, v]) => [k, r2(v)])) : null,
      sig: buys.filter((setup) => setup.symbol === r.symbol).map((setup) => setup.key),
      run: SWING_STRATEGIES.filter((s) => s.recommended && an.swing[s.key].open).map((s) => s.key),
      exit: an.exitFlags.length > 0 || SWING_STRATEGIES.some((s) => s.side === -1 && an.swing[s.key].newSignal),
      pat: an.patterns.map((p) => p.name),
      stale: r.stale, short: r.shortHistory,
    };
  });

  // freeze predictions for the live scorecard
  const freeze = async (tgt, refDate, basis, horizon, key) => {
    const items = recs.filter((r) => r.pred[key]?.p != null && !r.stale).map((r) => ({ s: r.symbol, p: r.pred[key].p }));
    if (items.length >= 10) await recordPredictions({ target: tgt, ref: refDate, basis, horizon, items });
  };
  if (!dailyOffline && !simulate && !plan.dataLag) {
    if (plan.today.basis && plan.today.state !== 'CLOSED') await freeze(plan.today.date, plan.today.basis, plan.today.basis, 'h1', 'today');
    if (plan.tomorrow.horizon === 'h1') await freeze(plan.tomorrow.date, plan.tomorrow.basis, plan.tomorrow.basis, 'h1', 'tomorrow');
  }
  const closeIdx = new Map(recs.map((r) => [r.symbol, r]));
  const otherCloses = new Map();
  const card = simulate ? [] : await scorecard(async (sym, date) => {
    const r = closeIdx.get(sym);
    if (r) return r.closes[rowFor(r, date)];
    // A frozen ranking may cover a different universe than today's scan.
    if (!otherCloses.has(sym)) {
      const cached = await store.load('d', sym);
      otherCloses.set(sym, new Map((cached?.candles || []).map(b => [istDate(b.t), b.c])));
    }
    return otherCloses.get(sym).get(date);
  }, plan.lastComplete);

  const results = {
    version: 1, generatedAt: new Date(nowMs).toISOString(), durationSec: r1((Date.now() - t0) / 1000), mode,
    settings,
    universe: { key: uni.key, label: uni.label, source: uni.source, total: uni.stocks.length, analyzed: recs.length, failed, fnoCount: fno.size },
    plan: {
      ...plan, status: { ...plan.status }, learnedHolidays: cal.learned,
      todayLabel: prettyDate(plan.today.date), tomorrowLabel: prettyDate(plan.tomorrow.date), lastCompleteLabel: prettyDate(plan.lastComplete),
    },
    market: {
      indices: indices.map(({ _x, _A, ...rest }) => rest), regime, breadth, sectors,
      breadthHistory: (() => {
        const ds = masterDates.filter((d) => breadthMap.has(d));
        return { dates: ds, values: ds.map((d) => r3(breadthMap.get(d))) };
      })(),
    },
    model: {
      basis: models.basis, trainedAt: models.trainedAt, rows: models.rows, fromCache: !!models.fromCache, label: 'beats-median',
      horizons: Object.fromEntries(Object.entries(models.horizons).map(([h, m]) => [h, { validation: m.validation, trainRows: m.trainRows,
        coefs: FEATURES.map(([k, label], j) => ({ k, label, w: r3(m.w[j]) })).sort((a, b) => Math.abs(b.w) - Math.abs(a.w)) }])),
    },
    strategies: {
      swing: SWING_STRATEGIES.map((s) => ({
        key: s.key, name: s.name, family: s.family, side: s.side, rule: s.rule, recommended: !!s.recommended, why: s.why || null,
        stats: compactStats(swingAgg[s.key].stats), recent: compactStats(swingAgg[s.key].recent), status: swingAgg[s.key].status, byYear: swingAgg[s.key].byYear, evidence: swingEvidence(swingAgg[s.key]),
      })),
      intraday: INTRADAY_STRATEGIES.map((s) => ({ key: s.key, name: s.name, family: s.family, side: s.side, rule: s.rule, stats: intraday.priors[s.key], status: intraday.audit.current[s.key]?.label || 'Limited history' })),
    },
    swing: { buys, running, exits, research: swingResearch },
    intraday,
    stocks,
    scorecard: card,
    tradePlan: intraday.tradePlan,
    journal: simulate ? {days:[], totals:null, trials:[]} : await journalSummary(30),
    simulatedAt: simulate ? new Date(nowMs).toISOString() : null,
    fetch: { ...yahooStats },
  };
  // deep analysis of the strongest candidates: news, fundamentals, NSE lists, odds → suggestions and alerts
  progress(0.97, 'Deep analysis: news, fundamentals and NSE checks for the strongest stocks');
  await verifySnapshot(results, undefined, { offline });
  results.deep = await deepPicks(results, { store, settings, offline, simulate, nowMs, progress: (k, n) => progress(0.97 + 0.02 * (k / n), `Deep analysis ${k + 1}/${n}`) }).catch(() => null);
  await writeJson(RESULTS_FILE, results);
  log(`Scan complete in ${results.durationSec}s: ${recs.length} stocks, ${buys.length} buy setups, ${exits.length} exit alerts, ${intraday.signals.length} intraday signals.`);
  progress(1, 'Done');
  return results;
}

/**
 * Intraday-only refresh (every 5-minute candle during market hours): reuses the last full scan's
 * daily analysis and only fetches fresh 5-minute data for the intraday universe.
 * Returns null when a full scan is needed instead (new session, settings changed, no cache).
 */
async function intradayRefresh({ settings, nowMs, progress, simulate, offline, t0 }) {
  const prev = await readJson(RESULTS_FILE);
  const ctx = await readJson(INTRA_CTX_FILE);
  if (!prev || !ctx?.recs?.length || ctx.universe !== settings.universe || prev.universe?.key !== settings.universe) return null;
  const store = new CandleStore();
  const nifty = await store.load('d', '^NSEI');
  if (!nifty?.candles?.length) return null;
  const nb = withDates(nifty.candles);
  const cal = new TradingCalendar({ holidays: [...loadHolidayConfig(), ...(prev.plan.learnedHolidays || [])], sessionDates: nb.map((b) => b.d) });
  const plan = sessionPlan(cal, nb[nb.length - 1].d, nowMs);
  // the cached daily analysis must describe the same sessions; otherwise do a full scan
  if (plan.lastComplete !== ctx.basis || plan.today.date !== ctx.today || plan.today.date !== prev.plan.today.date) return null;
  yahooStats.requests = 0; yahooStats.retries = 0; yahooStats.failures = 0;
  progress(0.05, 'Intraday refresh: 5-minute candles');
  const intraday = await intradayStage({
    cands: ctx.recs, plan, settings, store, nowMs, offline, simulate, regime: prev.market.regime,
    progress: (f, m) => progress(clamp(0.05 + (f - 0.78) * 6, 0.05, 0.95), m),
  });
  const liveNow = plan.partialToday || plan.today.state === 'LIVE';
  const stocks = prev.stocks.map((s) => {
    const q = intraday.ltps[s.s];
    if (!q || !liveNow) return s;
    return { ...s, ltp: q.ltp, chg: r2((q.ltp / s.close - 1) * 100), live: true };
  });
  const results = {
    ...prev,
    generatedAt: new Date(nowMs).toISOString(), durationSec: r1((Date.now() - t0) / 1000), mode: 'intraday',
    plan: { ...prev.plan, status: { ...plan.status }, today: plan.today, tomorrow: plan.tomorrow, partialToday: plan.partialToday },
    intraday, tradePlan: intraday.tradePlan, stocks,
    strategies: { ...prev.strategies, intraday: prev.strategies.intraday.map(s => ({ ...s, stats: intraday.priors[s.key], status: intraday.audit.current[s.key]?.label || 'Limited history' })) },
    journal: simulate ? prev.journal : await journalSummary(30),
    simulatedAt: simulate ? new Date(nowMs).toISOString() : null,
    fetch: { ...yahooStats },
  };
  await writeJson(RESULTS_FILE, results);
  const tp = intraday.tradePlan;
  log(`Intraday refresh in ${results.durationSec}s: ${tp.enter.length} to enter, ${tp.active.length} in trade, ${tp.watchLong.length + tp.watchShort.length} watching.`);
  progress(1, 'Done');
  return results;
}
