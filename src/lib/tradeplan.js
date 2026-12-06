// Today's trade plan: turns the backtested intraday rules into concrete, session-aware actions.
//
//   PRE      (before 09:15)  → watch-lists for today: who to BUY / SHORT SELL if triggered
//   OPENING  (09:15–09:30)   → same, with the opening range forming live
//   LIVE     (09:30–15:00)   → ENTER NOW / IN TRADE / WATCHING / DONE, from completed 5-min candles
//   CLOSING  (15:00–15:30)   → no new entries; open trades are squared off at 15:15
//   POST / NO_SESSION        → today's review + the plan for the next session
//
// Every decision mirrors the backtest exactly: entry at the open of the 5-minute candle after
// the signal; skipped if that open is beyond the chase limit (0.25× daily ATR past the signal
// close) or if the risk falls outside the tested range; stop first; exit 15:15.
import { istParts, istHHMM, clamp, round } from './util.js';
import { INTRADAY_STRATEGIES, INTRADAY_BY_KEY, MIN_RVOL_OR, NO_ENTRY_FROM, EOD_EXIT } from './strategies/intraday.js';
import { shrunkR, tradeStats } from './backtest.js';
import { PASSED, stockEligible } from './intraday-evidence.js';

const r2 = (x) => round(x, 2);
const M = (hh, mm) => hh * 60 + mm;
const OPEN = M(9, 15), OR_DONE = M(9, 30), ORB_LAST = M(12, 30), PDB_LAST = M(13, 30), VWP_FIRST = M(10, 0), VWP_LAST = M(14, 0), CLOSE = M(15, 30);
const grade = (s) => (s >= 75 ? 'A' : s >= 62 ? 'B' : s >= 50 ? 'C' : 'D');

/** Universe-wide track record → label. Losing strategies never produce trade ideas. */
export function strategyStatus(st) {
  return st?.evidence?.label || 'Limited history';
}

export function tradeState(plan, nowMs) {
  const p = istParts(nowMs);
  if (!plan.status.isTradingDay) return { state: 'NO_SESSION', target: plan.tomorrow.date };
  if (p.minutes < OPEN) return { state: 'PRE', target: plan.today.date };
  if (p.minutes < OR_DONE) return { state: 'OPENING', target: plan.today.date };
  if (p.minutes < NO_ENTRY_FROM) return { state: 'LIVE', target: plan.today.date };
  if (p.minutes < CLOSE) return { state: 'CLOSING', target: plan.today.date };
  return { state: 'POST', target: plan.tomorrow.date };
}

/** Conviction 0–100 from evidence that was actually validated (see README / strategy lab). */
export function ideaScore({ prior, stock, side, outlookRank, ratingScore, rvolOR, niftyChgPct, setupBonus = 0 }) {
  const comps = {
    strategy: clamp((prior?.avgR ?? 0) / 0.3, -1, 1),                 // universe-wide edge of the rule
    stock: clamp(shrunkR(stock, prior?.avgR ?? 0, 15) / 0.3, -1, 1),   // this stock's record, shrunk
    outlook: clamp(side * ((outlookRank ?? 0.5) - 0.5) * 2, -1, 1),      // model rank (validated)
    trend: clamp((side * (ratingScore ?? 0)) / 100, -1, 1),              // daily technical rating
    inPlay: rvolOR ? clamp((rvolOR - MIN_RVOL_OR) / 1.5, 0, 1) : 0,      // stronger "in play"
    market: niftyChgPct != null ? clamp((side * niftyChgPct) / 0.8, -1, 1) : 0,
    setup: clamp(setupBonus, -1, 1),
  };
  const s = 50 + 50 * (0.28 * comps.strategy + 0.14 * comps.stock + 0.2 * comps.outlook + 0.14 * comps.trend + 0.1 * comps.inPlay + 0.06 * comps.market + 0.08 * comps.setup);
  const score = Math.round(clamp(s, 0, 100));
  return { score, grade: grade(score), comps: Object.fromEntries(Object.entries(comps).map(([k, v]) => [k, r2(v)])) };
}

/** Opening range, VWAP/EMAs and first-breakout facts for one session (completed bars only). */
export function sessionFacts(prep, date) {
  const { X, sessions } = prep;
  const si = sessions.findIndex((s) => s.date === date);
  if (si < 0) return null;
  const s = sessions[si];
  let orh = -Infinity, orl = Infinity, orVol = 0, orBars = 0;
  for (let k = s.start; k <= s.end && X.mi[k] < OR_DONE; k++) { orh = Math.max(orh, X.h[k]); orl = Math.min(orl, X.l[k]); orVol += X.v[k]; orBars++; }
  const last = s.end;
  return {
    si, s, orh, orl, orVol, orBars, orComplete: X.mi[last] >= OR_DONE - 5, dayOpen: X.o[s.start],
    vwap: X.vwap[last], ema9: X.ema9[last], ema21: X.ema21[last], lastClose: X.c[last], lastMin: X.mi[last], lastT: X.t[last],
    firstBreakout(side) {
      // the ORB rule only takes the FIRST 5-min close beyond the range (and VWAP)
      for (let k = s.start; k <= last; k++) {
        if (X.mi[k] < OR_DONE || X.mi[k] > ORB_LAST) continue;
        if (side === 1 && X.c[k] > orh && X.c[k] > X.vwap[k]) return k;
        if (side === -1 && X.c[k] < orl && X.c[k] < X.vwap[k]) return k;
      }
      return -1;
    },
  };
}

/** Mean opening-range volume over the sessions before `beforeDate` (up to 10). */
export function avgOrVolume(prep, beforeDate) {
  const { X, sessions } = prep;
  const prev = sessions.filter((s) => s.date < beforeDate).slice(-10);
  if (prev.length < 5) return null;
  let tot = 0;
  for (const s of prev) for (let k = s.start; k <= s.end && X.mi[k] < OR_DONE; k++) tot += X.v[k];
  return tot / prev.length;
}

const ACTION = (side) => (side === 1 ? 'BUY' : 'SHORT SELL');

function baseIdea(p, s, side) {
  const rec = p.rec;
  return {
    symbol: rec.symbol, name: rec.name, industry: rec.industry, fno: rec.fno,
    key: s.key, setup: s.name, side, action: ACTION(side), product: 'Intraday (MIS)',
  };
}

/**
 * Build the plan. per: [{ rec, prep, ia, ltp, ltpT, rvol, forming }], cands: intraday universe recs.
 */
export function buildTradePlan({ per, cands, plan, nowMs, settings, priorsFull, nextPriors, focus, niftyIntra, regime }) {
  const { state, target } = tradeState(plan, nowMs);
  const now = istParts(nowMs);
  const today = plan.status.date;
  const status = Object.fromEntries(INTRADAY_STRATEGIES.map((s) => [s.key, strategyStatus(priorsFull[s.key])]));
  const qualifies = (key, p) => status[key] === PASSED && stockEligible(p?.ia.results[key]?.stats);
  const cost = (settings.intradayCostPct ?? 0.15) / 100;
  const niftyChg = niftyIntra && niftyIntra.date === today ? niftyIntra.chgPct : null;
  const enter = [], enterResearch = [], active = [], done = [], watchLong = [], watchShort = [];
  let lastBarT = null, inPlayCount = 0, scanned = 0;
  const byScoreDesc = (a, b) => b.score - a.score;

  // ------------------------------------------------ live session (today's 5-minute data)
  const liveish = state === 'OPENING' || state === 'LIVE' || state === 'CLOSING' || state === 'POST';
  if (liveish) {
    for (const p of per) {
      const usable = key => qualifies(key, p);
      if (p.ia.focus !== today) continue;
      scanned++;
      const { rec, prep } = p;
      const X = prep.X;
      const ctx = prep.ctxByDate.get(today);
      const facts = sessionFacts(prep, today);
      if (!ctx || !facts) continue;
      if (!lastBarT || facts.lastT > lastBarT) lastBarT = facts.lastT;
      const inPlay = ctx.rvolOR >= MIN_RVOL_OR;
      if (inPlay) inPlayCount++;
      const ltp = p.ltp;
      const forming = p.forming || null;
      const outlookRank = rec.pred?.today?.rank ?? rec.pred?.nextSession?.rank ?? 0.5;
      const touched = { 1: false, '-1': false };
      const stockEnter = [], stockActive = [];
      for (const s of INTRADAY_STRATEGIES) {
        const R = p.ia.results[s.key];
        const prior = priorsFull[s.key];
        const sc = (extra = {}) => ideaScore({ prior, stock: R.stats, side: s.side, outlookRank, ratingScore: rec.an.rating.score, rvolOR: ctx.rvolOR, niftyChgPct: niftyChg, ...extra });
        const evidence = { strategyStatus: status[s.key], strategy: compact(prior), stock: compact(R.stats), outlookRank: r2(outlookRank), rvolOR: r2(ctx.rvolOR), rating: rec.an.rating.label };
        // closed today
        for (const tr of R.todayTrades) {
          touched[s.side] = true;
          done.push({
            ...baseIdea(p, s, s.side), status: tr.reason === 'stop' ? 'STOP HIT' : 'DAY-END EXIT',
            sigTime: istHHMM(X.t[tr.sigIdx]), entryTime: istHHMM(tr.entryT), exitTime: istHHMM(tr.exitT),
            entry: r2(tr.entry), stop: r2(tr.stop), exit: r2(tr.exit), pnlPct: r2(tr.retPct), r: r2(tr.r),
            suggested: usable(s.key), evidence,
          });
        }
        // open position
        if (R.open) {
          touched[s.side] = true;
          const o = R.open;
          let st = 'IN TRADE', exit = null;
          if (forming && (s.side === 1 ? forming.l <= o.stop : forming.h >= o.stop)) { st = 'STOP HIT'; exit = o.stop; }
          else if (now.minutes >= EOD_EXIT) st = 'EXIT NOW';
          const mark = exit ?? ltp;
          const pnl = ((s.side * (mark - o.entry) - cost * o.entry) / o.entry) * 100;
          const idea = {
            ...baseIdea(p, s, s.side), status: st, sigTime: istHHMM(X.t[o.sigIdx]), entryTime: istHHMM(o.entryT),
            entry: r2(o.entry), stop: r2(o.stop), t1: r2(o.entry + s.side * o.risk), t2: r2(o.entry + s.side * 2 * o.risk),
            ltp: r2(ltp), pnlPct: r2(pnl), r: r2((s.side * (mark - o.entry) - cost * o.entry) / o.risk), exitBy: '15:15',
            suggested: usable(s.key), evidence, ...sc(),
          };
          if (st === 'STOP HIT') done.push(idea);
          else if (idea.suggested) stockActive.push(idea); // never show trades of losing rules as "in trade"
        }
        // fresh signal on the last completed candle → enter at the next candle's open
        if (R.pending) {
          touched[s.side] = true;
          const sig = R.pending;
          const sigT = X.t[sig.sigIdx];
          const nextT = sigT + 300;
          const f = forming && forming.t === nextT ? forming : null;
          const chase = sig.ref + s.side * sig.entry.maxGapAtr * sig.atr;
          const entryRef = f ? f.o : sig.ref;
          const risk = s.side * (entryRef - sig.stop);
          let st = 'ENTER NOW', note = null;
          const nextMin = istParts(nextT * 1000).minutes;
          if (nextMin >= NO_ENTRY_FROM) { st = 'TOO LATE'; note = 'Signal came after the 15:00 cut-off.'; }
          else if (nowMs >= (nextT + 300) * 1000) { st = 'EXPIRED'; note = 'The feed is behind the entry window.'; }
          else if (!f) { st = 'AWAITING PRICE'; note = 'Waiting for a price from the entry candle.'; }
          else if (f && s.side * (f.o - chase) > 0) { st = 'SKIPPED'; note = 'The next candle opened beyond the chase limit — the tested rule skips it.'; }
          else if (!(risk > 0) || risk < (sig.minRiskAtr ?? 0.1) * sig.atr || (sig.maxRiskAtr && risk > sig.maxRiskAtr * sig.atr)) { st = 'SKIPPED'; note = 'Risk to the stop is outside the tested range at this price.'; }
          else if (f && (s.side === 1 ? f.l <= sig.stop : f.h >= sig.stop)) { st = 'STOP HIT'; note = 'Price already touched the stop in the entry candle.'; }
          else if (s.side * (ltp - chase) > 0) { st = 'MISSED'; note = 'Price has already moved past the chase limit; do not chase.'; }
          const idea = {
            ...baseIdea(p, s, s.side), status: st, note,
            sigTime: istHHMM(sigT), entryTime: istHHMM(nextT), validUntil: istHHMM(nextT + 300),
            targetTest: R.targetTest, signalClose: r2(sig.ref), entry: r2(entryRef), chase: r2(chase), stop: r2(sig.stop),
            t1: r2(entryRef + s.side * Math.abs(entryRef - sig.stop)), t2: r2(entryRef + s.side * 2 * Math.abs(entryRef - sig.stop)),
            riskPct: r2((Math.abs(entryRef - sig.stop) / entryRef) * 100), ltp: r2(ltp), exitBy: '15:15',
            suggested: usable(s.key), evidence, ...sc(),
          };
          if (st === 'ENTER NOW') (idea.suggested ? stockEnter : enterResearch).push(idea);
          else done.push({ ...idea, pnlPct: null });
        }
      }
      // one position per stock per side: keep the earliest open trade, otherwise the best new signal
      for (const sd of [1, -1]) {
        const act = stockActive.filter((i) => i.side === sd).sort((a, b) => a.entryTime.localeCompare(b.entryTime));
        const ent = stockEnter.filter((i) => i.side === sd).sort(byScoreDesc);
        if (act.length) {
          active.push({ ...act[0], alsoSignals: act.slice(1).map((x) => x.setup) });
          for (const e of ent) done.push({ ...e, status: 'ALREADY IN TRADE', note: 'One position per stock: this stock is already in a trade on this side — do not add.', pnlPct: null });
        } else if (ent.length) {
          enter.push({ ...ent[0], alsoSignals: ent.slice(1).map((x) => x.setup) });
        }
      }
      // waiting for a trigger: in play, trend-aligned, nothing yet on that side today
      if (state !== 'LIVE' && state !== 'OPENING') continue;
      const side = ctx.trendUp ? 1 : ctx.trendDown ? -1 : 0;
      if (!side || touched[side]) continue;
      if (state === 'LIVE' && !inPlay) continue;
      const triggers = [];
      const keyFor = (fam) => INTRADAY_STRATEGIES.find((x) => x.family === fam && x.side === side).key;
      const orbKey = keyFor('Opening Range Breakout'), pdKey = keyFor('Prev-Day High/Low Break'), vwKey = keyFor('VWAP Pullback');
      const A = ctx.atrD;
      if (usable(orbKey) && now.minutes <= ORB_LAST) {
        if (state === 'OPENING' || facts.firstBreakout(side) < 0) {
          const level = side === 1 ? facts.orh : facts.orl;
          const mid = (facts.orh + facts.orl) / 2;
          const range = facts.orh - facts.orl;
          const rangeOk = range >= 0.1 * A && range <= 0.7 * A;
          if (state === 'OPENING' || rangeOk) {
            triggers.push({ key: orbKey, level: r2(level), stop: r2(side === 1 ? Math.min(mid, level - 0.2 * A) : Math.max(mid, level + 0.2 * A)), until: '12:30',
              text: state === 'OPENING' ? `Opening range is still forming (so far ${r2(facts.orl)} – ${r2(facts.orh)}).` : `First 5-min close ${side === 1 ? 'above' : 'below'} the opening range (${r2(level)}) and ${side === 1 ? 'above' : 'below'} VWAP (${r2(facts.vwap)}), on above-average volume.` });
          }
        }
      }
      if (usable(pdKey) && now.minutes <= PDB_LAST && (side === 1 ? facts.dayOpen < ctx.pdh : facts.dayOpen > ctx.pdl)) {
        const level = side === 1 ? ctx.pdh : ctx.pdl;
        triggers.push({ key: pdKey, level: r2(level), stop: r2(level - side * 0.25 * A), until: '13:30',
          text: `5-min close ${side === 1 ? 'above yesterday\'s high' : 'below yesterday\'s low'} (${r2(level)}), ${side === 1 ? 'above' : 'below'} VWAP and the CPR ${side === 1 ? 'top' : 'bottom'} (${r2(side === 1 ? ctx.tc : ctx.bc)}), on above-average volume.` });
      }
      if (usable(vwKey) && now.minutes <= VWP_LAST && Number.isFinite(facts.ema21)) {
        const aligned = side === 1 ? facts.ema9 > facts.ema21 && facts.ema21 > facts.vwap : facts.ema9 < facts.ema21 && facts.ema21 < facts.vwap;
        if (aligned) triggers.push({ key: vwKey, level: r2(facts.ema21), stop: null, until: '14:00', text: `Trend intact (EMA9 ${side === 1 ? '>' : '<'} EMA21 ${side === 1 ? '>' : '<'} VWAP): ${side === 1 ? 'buy' : 'short'} when a candle ${side === 1 ? 'dips to' : 'pops to'} the 21-EMA (${r2(facts.ema21)}) and closes back ${side === 1 ? 'above' : 'below'} it${now.minutes < VWP_FIRST ? ' (from 10:00)' : ''}.` });
      }
      if (!triggers.length) continue;
      const priceTrig = triggers.filter((t) => t.key !== vwKey && Number.isFinite(t.level));
      const nearest = priceTrig.sort((a, b) => Math.abs(a.level - ltp) - Math.abs(b.level - ltp))[0] || triggers[0];
      const best = INTRADAY_BY_KEY[nearest.key];
      const sc = ideaScore({ prior: priorsFull[nearest.key], stock: p.ia.results[nearest.key].stats, side, outlookRank, ratingScore: rec.an.rating.score, rvolOR: ctx.rvolOR, niftyChgPct: niftyChg });
      const idea = {
        ...baseIdea(p, best, side), status: 'WATCH', triggers, trigger: nearest.level, estStop: nearest.stop,
        distancePct: nearest.level ? r2(((nearest.level - ltp) / ltp) * 100) : null, ltp: r2(ltp), vwap: r2(facts.vwap),
        orh: Number.isFinite(facts.orh) ? r2(facts.orh) : null, orl: Number.isFinite(facts.orl) ? r2(facts.orl) : null,
        inPlay, rvolOR: r2(ctx.rvolOR),
        evidence: { strategyStatus: status[nearest.key], strategy: compact(priorsFull[nearest.key]), stock: compact(p.ia.results[nearest.key].stats), outlookRank: r2(outlookRank), rvolOR: r2(ctx.rvolOR), rating: rec.an.rating.label },
        ...sc,
      };
      (side === 1 ? watchLong : watchShort).push(idea);
    }
  }

  // ------------------------------------------------ plan for the next session (daily data)
  const nextLong = [], nextShort = [];
  const planReady = state === 'PRE' || state === 'OPENING' || state === 'NO_SESSION' || (state === 'POST' && plan.today.state === 'CLOSED');
  if (planReady) {
    const perBySym = new Map(per.map((p) => [p.rec.symbol, p]));
    const planningPriors = focus && focus < target && nextPriors ? nextPriors : priorsFull;
    for (const rec of cands) {
      const an = rec.an;
      const side = an.ind.ema20 > an.ind.ema50 ? 1 : an.ind.ema20 < an.ind.ema50 ? -1 : 0;
      if (!side) continue;
      const p = perBySym.get(rec.symbol);
      if (!p || (focus && p.ia.focus !== focus)) continue;
      const stockStats = Object.fromEntries(Object.entries(p.ia.results).map(([key, run]) => [
        key, p.ia.focus < target && run.todayTrades.length ? tradeStats([...run.trades, ...run.todayTrades]) : run.stats,
      ]));
      const usable = key => strategyStatus(planningPriors[key]) === PASSED && stockEligible(stockStats[key]);
      const keys = INTRADAY_STRATEGIES.filter((s) => s.side === side && usable(s.key)).map((s) => s.key);
      if (!keys.length) continue;
      // best rule for this stock by shrunk edge
      let bestKey = keys[0], bestEdge = -Infinity;
      for (const k of keys) {
        const e = shrunkR(stockStats[k], planningPriors[k].avgR ?? 0, 15);
        if (e > bestEdge) { bestEdge = e; bestKey = k; }
      }
      const outlookRank = (state === 'POST' || state === 'NO_SESSION' ? rec.pred?.nextSession?.rank : rec.pred?.today?.rank ?? rec.pred?.nextSession?.rank) ?? 0.5;
      const narrow = an.levels.cprRank <= 0.25;
      const compress = (an.patterns || []).some((q) => q.name === 'NR7' || q.name === 'Inside Bar');
      const sc = ideaScore({ prior: planningPriors[bestKey], stock: stockStats[bestKey], side, outlookRank, ratingScore: an.rating.score, rvolOR: null, niftyChgPct: null, setupBonus: (narrow ? 0.5 : 0) + (compress ? 0.5 : 0) - (!narrow && !compress ? 0.2 : 0) });
      const A = an.ind.atr;
      // only offer triggers of rules that are allowed for this side (losing rules never trade)
      const fam = (f) => INTRADAY_STRATEGIES.find((x) => x.family === f && x.side === side).key;
      const allow = { orb: usable(fam('Opening Range Breakout')), pd: usable(fam('Prev-Day High/Low Break')), vwp: usable(fam('VWAP Pullback')) };
      const lvl = allow.pd ? (side === 1 ? an.levels.pdh : an.levels.pdl) : null;
      const estRisk = lvl ? clamp(0.3 * A, 0.002 * lvl, 0.6 * A) : null;
      const avgOr = p ? avgOrVolume(p.prep, target) : null;
      const idea = {
        symbol: rec.symbol, name: rec.name, industry: rec.industry, fno: rec.fno, side, action: ACTION(side), product: 'Intraday (MIS)',
        key: bestKey, setup: INTRADAY_BY_KEY[bestKey].name, status: 'PLAN', close: r2(an.last.c), allow,
        pdh: r2(an.levels.pdh), pdl: r2(an.levels.pdl), pivots: { P: r2(an.levels.pivots.P), R1: r2(an.levels.pivots.R1), S1: r2(an.levels.pivots.S1), TC: r2(an.levels.pivots.TC), BC: r2(an.levels.pivots.BC) },
        trigger: lvl ? r2(lvl) : null, estStop: lvl ? r2(lvl - side * estRisk) : null, t1: lvl ? r2(lvl + side * estRisk) : null, t2: lvl ? r2(lvl + side * 2 * estRisk) : null,
        inPlayVolume: avgOr ? Math.round(avgOr * MIN_RVOL_OR) : null, atrPct: r2(an.ind.atrPct), narrowCpr: narrow, compress,
        evidence: { strategyStatus: strategyStatus(planningPriors[bestKey]), strategy: compact(planningPriors[bestKey]), stock: compact(stockStats[bestKey]), outlookRank: r2(outlookRank), rating: an.rating.label },
        ...sc,
      };
      (side === 1 ? nextLong : nextShort).push(idea);
    }
  }

  const byScore = (a, b) => b.score - a.score;
  enter.sort(byScore); active.sort((a, b) => (b.pnlPct ?? 0) - (a.pnlPct ?? 0));
  watchLong.sort(byScore); watchShort.sort(byScore); nextLong.sort(byScore); nextShort.sort(byScore);
  done.sort((a, b) => (a.entryTime || a.sigTime || '').localeCompare(b.entryTime || b.sigTime || ''));
  // realised results (closed trades) are kept apart from open, mark-to-market positions
  const closedSuggested = done.filter((d) => d.suggested && d.pnlPct != null && (d.status === 'STOP HIT' || d.status === 'DAY-END EXIT'));
  const openSuggested = active.filter((a) => a.suggested);
  const lastBar = lastBarT ? istHHMM(lastBarT) : null;
  const delayMin = lastBarT ? Math.max(0, Math.round((nowMs / 1000 - (lastBarT + 300)) / 60)) : null;
  return {
    state, target, today, now: now.iso, lastBar, delayMin,
    status, scanned, inPlayCount, regime: { label: regime?.label, score: regime?.score, buySetupsActive: regime?.buySetupsActive },
    nifty: niftyIntra && niftyIntra.date === today ? { ltp: niftyIntra.ltp, chgPct: niftyIntra.chgPct, time: niftyIntra.time } : null,
    enter, enterResearch,
    active, done, watchLong: watchLong.slice(0, 15), watchShort: watchShort.slice(0, 15),
    nextLong: nextLong.slice(0, 15), nextShort: nextShort.slice(0, 15), planReady,
    day: {
      closed: closedSuggested.length, wins: closedSuggested.filter((d) => d.pnlPct > 0).length,
      netR: r2(closedSuggested.reduce((s, d) => s + (d.r || 0), 0)),
      avgPct: closedSuggested.length ? r2(closedSuggested.reduce((s, d) => s + d.pnlPct, 0) / closedSuggested.length) : null,
      open: openSuggested.length, openR: r2(openSuggested.reduce((s, d) => s + (d.r || 0), 0)),
    },
  };
}

function compact(s) {
  if (!s || !s.n) return { n: 0 };
  return { n: s.n, win: r2(s.winRate), pf: r2(s.pf), exp: r2(s.expectancy), avgR: r2(s.avgR) };
}
