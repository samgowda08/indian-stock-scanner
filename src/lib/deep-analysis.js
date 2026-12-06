// Deep analysis of one NSE stock, the way an experienced Indian investor/trader works through it
// (claude-trading-skills-india "india-market-analyst" workflow): market context → trend on several
// timeframes → momentum and relative strength → news and events → fundamentals and governance →
// surveillance and structure → odds (Time Machine) → a decision with explicit triggers, stop, size.
//
// Honesty rules built in:
//  - every reading is shown with its source; nothing missing is silently treated as good;
//  - hard vetoes (surveillance, results inside the hold, event risk, weak governance) override any score;
//  - the only probability shown is the ML model's, with its measured accuracy, plus Time Machine odds.
//    The combined score is a weight of evidence, not a probability, and is labelled that way.
import { ema, atr, rsi } from './indicators.js';
import { istDate, istParts, addDays } from './util.js';
import { replayDays } from './timemachine.js';
import { stockNews } from './news.js';
import { stockFundamentals } from './fundamentals.js';
import { nseFacts, fiiDii } from './nse-lists.js';
import { eventCalendar, protectSize, holdCalendarDays } from './swing-checks.js';
import { latestDeals, dealsFor } from './deals.js';
import { analyzeIdea } from './idea-check.js';
import { breakoutPlan, breakoutRecord } from './breakout-record.js';
import { preOpenBreakout } from '../../public/js/trade-evidence.js';
import { rsiDivergence, fibLevels, chandelier, corporateActions } from './technicals-plus.js';

const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
export const SWING_HOLD_DAYS = 15;

/**
 * Combine readings into a stance. Pure (tested).
 * components: [{ key, label, signal −1…+1 | null (unknown), weight, reading }]
 * vetoes: [text] → AVOID regardless of the score.
 */
export function combine(components, vetoes = [], { tmAvgR = null, record, blockers = [] } = {}) {
  const known = components.filter((c) => c.signal != null && Number.isFinite(c.signal));
  const wsum = known.reduce((s, c) => s + c.weight, 0);
  const score = wsum ? known.reduce((s, c) => s + c.weight * c.signal, 0) / wsum : 0;
  const voting = known.filter((c) => Math.abs(c.signal) >= 0.15);
  const agree = voting.length ? voting.filter((c) => Math.sign(c.signal) === Math.sign(score)).length / voting.length : 0;
  const coverage = components.length ? known.length / components.length : 0;
  // a professional does not buy against a strongly negative forecast or odds, however good the chart
  const strongNo = known.find((c) => (c.key === 'model' || c.key === 'timemachine' || c.key === 'news') && c.signal <= -0.6);
  let stance, headline;
  if (vetoes.length) { stance = 'AVOID'; headline = 'Avoid: a hard risk check fails'; }
  else if (score >= 0.35 && agree >= 0.6 && !strongNo) {
    const reason = blockers[0] || (!record?.pass && (record?.reasons?.[0] || 'Stock-specific breakout evidence is unavailable'))
      || (!(Number.isFinite(tmAvgR) && tmAvgR >= 0) && 'The simulation lacks a non-negative net return')
      || (coverage < 0.6 && 'Fewer than 60% of indicator readings are available');
    stance = reason ? 'WATCH' : 'BUY';
    headline = reason ? `Watch only. ${reason}.` : 'Conditional buy at the breakout trigger. Skip an opening gap above it.';
  }
  else if (score >= 0.35 && strongNo) { stance = 'WATCH'; headline = `Leaning bullish, but ${strongNo.label.toLowerCase()} strongly disagrees: watch only`; }
  else if (score >= 0.15) { stance = 'WATCH'; headline = 'Watch only. Indicator agreement is too weak for an entry.'; }
  else if (score <= -0.3) { stance = 'AVOID'; headline = 'Bearish: avoid buying; if you hold it, tighten the stop or exit'; }
  else { stance = 'WAIT'; headline = 'No edge either way: wait'; }
  const confidence = vetoes.length ? 'High (risk check)' : coverage < 0.6 ? 'Low (missing data)'
    : Math.abs(score) >= 0.45 && agree >= 0.75 ? 'High' : Math.abs(score) >= 0.25 && agree >= 0.6 ? 'Medium' : 'Low';
  return { stance, headline, score: r2(score), agree: Math.round(agree * 100), coverage: Math.round(coverage * 100), confidence };
}

const trendSignal = (tr) => {
  if (!tr) return null;
  const v = { Up: 1, Down: -1 };
  return ((v[tr.short] || 0) * 0.3 + (v[tr.medium] || 0) * 0.35 + (v[tr.long] || 0) * 0.35);
};

/** Full deep analysis. `row` = the stock's scan row; `results` = latest scan results. */
export async function analyzeDeep(symbol, { store, results, settings, offline = false, nowMs = Date.now(), calendar = null }) {
  const row = results?.stocks?.find((s) => s.s === symbol);
  if (!row) return { error: 'Unknown stock (not in the latest scan).' };
  if (results.simulatedAt) return { error: 'Current news and financials cannot be used to grade a historical scan.' };
  const d = await store.load('d', symbol);
  if (!d?.candles?.length || d.candles.length < 60) return { error: 'Not enough daily history.' };
  const today = istParts(nowMs).date;
  // completed daily candles only: today's candle is dropped while the session is still running
  const basis = results.plan?.lastComplete;
  const bars = d.candles.filter(b => istDate(b.t) <= basis);
  if (bars.length < 60 || istDate(bars.at(-1).t) !== basis) return { error: 'Completed daily history is missing for this scan date.' };
  const H = bars.map((b) => b.h), L = bars.map((b) => b.l), C = bars.map((b) => b.c);
  const n = C.length;
  const atr14 = atr(H, L, C, 14), ema20 = ema(C, 20);
  const A = atr14[n - 1], E20 = ema20[n - 1], E50 = ema(C, 50)[n - 1], R14 = rsi(C, 14)[n - 1];
  const close = C[n - 1], lastHigh = H[n - 1], lastLow = L[n - 1];
  const hi20 = Math.max(...H.slice(-20)), lo20 = Math.min(...L.slice(-20));
  const session = [results.plan.today, results.plan.tomorrow].find(s => s?.basis === basis && s.horizon === 'h1' && !s.provisional);
  const nextSession = session?.date ?? null;
  const isTodayPlan = session != null && session === results.plan.today;

  // ---- gather (each source optional; failures are reported, never silently "good")
  const [news, fund, facts, flows, deals, cal] = await Promise.all([
    stockNews(symbol, row.n, { offline, nowMs, days: 7, max: 15, show: 10 }).catch(() => null),
    stockFundamentals(symbol, { offline, nowMs, industry: row.ind }).catch(() => null),
    nseFacts(symbol, { offline, nowMs }).catch(() => null),
    fiiDii({ offline, nowMs }).catch(() => null),
    latestDeals({ offline, nowMs }).catch(() => null),
    calendar ? Promise.resolve(calendar) : eventCalendar({ offline, nowMs }).catch(() => null),
  ]);
  const stockDeals = dealsFor(deals, symbol);

  // ---- swing plan: buy above the last day's high, stop 2 ATR below (≤ 10%), targets 2R/3R
  const { trigger, stopDist, stop } = breakoutPlan(bars.at(-1), A);
  const record = breakoutRecord(bars, atr14, ema20, { costPct: settings.swingCostPct, hold: SWING_HOLD_DAYS });
  const swingTm = replayDays({ candles: bars, beforeDate: addDays(istDate(bars[n - 1].t), 1), side: 1, entry: trigger, stop, hold: SWING_HOLD_DAYS, costPct: settings.swingCostPct });
  const size = protectSize(trigger, stop, settings);

  // ---- intraday plan for the next session (same checks as the Time Machine panel)
  const side = E20 > E50 && close > E50 ? 1 : E20 < E50 && close < E50 ? -1 : 0;
  let intraday = null;
  if (side && nextSession) {
    const lvl = side === 1 ? lastHigh : lastLow;
    const risk = clamp(0.3 * A, 0.002 * lvl, 0.6 * A);
    intraday = await analyzeIdea({ symbol, name: row.n, side, entry: r2(lvl), stop: r2(lvl - side * risk), entryMin: 9 * 60 + 45, date: nextSession, prevSession: istDate(bars[n - 1].t) },
      { store, settings, offline, nowMs, news: false }).catch((e) => ({ error: e.message }));
  }

  // ---- readings
  const fScore = fund?.score;
  const sh = fund?.data?.shareholding;
  const mood = news?.sentiment;
  const relative = row.research?.relative?.[0];
  const ext = (close - E20) / A; // ATRs above the 20-EMA
  const components = [
    { key: 'trend', label: 'Trend (daily, weekly, long-term)', weight: 2, signal: trendSignal(row.tr),
      reading: row.tr ? `short ${row.tr.short} · medium ${row.tr.medium} · long ${row.tr.long}${row.research?.weekly ? ` · weekly close ${row.research.weekly.close > row.research.weekly.sma50 ? 'above' : 'below'} its 50-week average` : ''}` : 'unknown' },
    { key: 'rs', label: 'Relative strength vs the market', weight: 1.5, signal: row.rs != null ? clamp((row.rs - 0.5) * 2, -1, 1) : null,
      reading: row.rs != null ? `stronger than ${Math.round(row.rs * 100)}% of stocks${relative ? ` · 20 days ${r2(relative.stock)}% vs NIFTY ${r2(relative.nifty)}%` : ''}` : 'unknown' },
    { key: 'model', label: 'Prediction model (5 trading days)', weight: 1.5, signal: row.p5r != null ? clamp((row.p5r - 0.5) * 2, -1, 1) : null,
      reading: row.p5 != null ? `${Math.round(row.p5 * 100)}% chance to beat the median stock over 5 days (rank ${Math.round((row.p5r ?? 0.5) * 100)}/100)` : 'unknown' },
    { key: 'rating', label: 'Technical indicators (rating)', weight: 1, signal: row.rt != null ? clamp(row.rt / 100, -1, 1) : null, reading: row.rl ? `${row.rl} (${row.rt})` : 'unknown' },
    { key: 'timemachine', label: `Time Machine (${SWING_HOLD_DAYS}-day hold from the trigger)`, weight: 1.5, signal: swingTm.error ? null : clamp(swingTm.avgR / 0.2, -1, 1),
      reading: swingTm.error ? `not run: ${swingTm.error}` : `${swingTm.avgR >= 0 ? '+' : ''}${swingTm.avgR}R average · ${swingTm.stopFirst}% stopped · ${swingTm.reach2R}% reach 2R` },
    { key: 'news', label: 'News sentiment (7 days)', weight: 1, signal: mood && mood.total ? clamp(mood.score, -1, 1) : null,
      reading: mood ? `${mood.label} (${mood.positive} positive, ${mood.negative} negative of ${mood.total})` : 'news unavailable' },
    { key: 'fundamentals', label: 'Fundamentals (Screener.in)', weight: 1, signal: fScore ? { Quality: 1, Fair: 0.3, Weak: -0.5, 'Avoid for holding': -1 }[fScore.tag] ?? null : null,
      reading: fScore ? `${fScore.tag}: passes ${fScore.passed} of ${fScore.of} quality checks` : 'unavailable' },
    { key: 'smartmoney', label: 'Institutions (FII + DII, 4 quarters)', weight: 0.75,
      signal: sh && sh.fiis4q != null && sh.diis4q != null ? clamp((sh.fiis4q + sh.diis4q) / 3, -1, 1) : null,
      reading: sh ? `FII ${sh.fiis4q > 0 ? '+' : ''}${sh.fiis4q ?? '—'} pp · DII ${sh.diis4q > 0 ? '+' : ''}${sh.diis4q ?? '—'} pp · promoters ${sh.promoters4q > 0 ? '+' : ''}${sh.promoters4q ?? '—'} pp (${sh.asOf || '—'})` : 'unavailable' },
    { key: 'market', label: 'Market regime and breadth', weight: 1, signal: results.market?.regime ? clamp(results.market.regime.score / 60, -1, 1) : null,
      reading: results.market?.regime ? `${results.market.regime.label} (score ${results.market.regime.score})${results.market.regime.vix ? ` · India VIX ${r2(results.market.regime.vix.value)}` : ''}${flows ? ` · FII ${flows.fiiNetCr >= 0 ? '+' : ''}₹${Math.round(flows.fiiNetCr)} Cr, DII ${flows.diiNetCr >= 0 ? '+' : ''}₹${Math.round(flows.diiNetCr)} Cr (${flows.date})` : ''}` : 'unknown' },
    { key: 'stretch', label: 'Over-extension (chasing risk)', weight: 1, signal: ext > 3 || R14 > 78 ? -1 : ext > 2 || R14 > 70 ? -0.4 : ext < -2.5 && R14 < 30 ? -0.3 : 0.2,
      reading: `${r2(ext)} ATRs from the 20-EMA · RSI ${r2(R14)}` },
  ];

  // ---- hard vetoes and cautions
  const vetoes = [], cautions = [];
  if (facts?.surveillance) vetoes.push(`Under NSE surveillance: ${facts.surveillance.list} ${facts.surveillance.stage}.`);
  if (facts?.listing && facts.listing.series !== 'EQ') vetoes.push(`Series ${facts.listing.series}: trade-for-trade, illiquid.`);
  if (facts?.listing?.band != null && facts.listing.band <= 5) vetoes.push(`${facts.listing.band}% circuit band: can lock at the limit and trap you.`);
  if (facts?.inBan) cautions.push(`In the F&O ban period (${facts.banDate}).`);
  if (!facts?.listAvailable) cautions.push('NSE securities list unavailable: series and circuit band unchecked.');
  if (!facts?.survAvailable) cautions.push('NSE surveillance lists unavailable: ASM/GSM status unchecked.');
  const holdUntil = addDays(today, holdCalendarDays(SWING_HOLD_DAYS));
  const upcoming = (cal?.events || []).filter((e) => e.symbol === symbol && e.date >= today && e.date <= holdUntil);
  const results_ = upcoming.find((e) => /result/i.test(`${e.purpose} ${e.desc}`));
  if (results_) vetoes.push(`Results board meeting on ${results_.date}, inside a ${SWING_HOLD_DAYS}-day hold.`);
  for (const e of upcoming.filter((x) => x !== results_)) cautions.push(`Board meeting on ${e.date}: ${e.purpose || 'other business'}.`);
  if (!cal) cautions.push('NSE event calendar unavailable: results dates unchecked.');
  if (news?.eventRisk) vetoes.push(`Event risk: ${news.eventRisk}.`);
  if (mood && mood.score <= -0.5 && mood.negative >= 2) vetoes.push(`Strongly negative news flow (${mood.negative} negative headlines).`);
  if (fScore?.tag === 'Avoid for holding') vetoes.push(`Fundamental red flags: ${[...fScore.flags, ...fScore.cautions].join(' ')}`);
  else for (const f of [...(fScore?.flags || []), ...(fScore?.cautions || [])]) cautions.push(f);
  if (ext > 3) cautions.push(`Price is ${r2(ext)} ATRs above its 20-EMA: stretched, pullbacks are common. Do not chase; if you hold it, book part.`);
  if (stopDist / trigger > 0.08) cautions.push(`A 2-ATR stop is ${r2((stopDist / trigger) * 100)}% away: volatile, keep the size small.`);
  // extra readings from the nse-trading-skills packs (informational; they never raise a stance)
  const rsi14 = rsi(C, 14);
  const divergence = rsiDivergence(H, L, rsi14, { lookback: 60 });
  const fib = fibLevels(H, L, C, { lookback: 120 });
  const chandelierStop = chandelier(H, atr14);
  if (divergence && divergence.bias < 0 && divergence.barsAgo <= 15) cautions.push(`RSI ${divergence.type.toLowerCase()} divergence ${divergence.barsAgo} bars ago: momentum is fading. Tighten stops or book part if held.`);
  const ca = await corporateActions({ offline, nowMs }).catch(() => null);
  const actions = (ca?.actions || []).filter((a) => a.symbol === symbol && a.exDate >= today && a.exDate <= holdUntil);
  for (const a of actions) cautions.push(`${a.subject} (ex-date ${a.exDate}). ${a.note}`);
  if (stockDeals.length) cautions.push(`Big deals: ${stockDeals.map((x) => `${x.client} ${x.side === 'BUY' ? 'bought' : 'sold'} (${x.kind}, ${x.date})`).join('; ')}.`);

  const blockers = [];
  if (results.plan.dataLag || row.stale || row.date !== basis || row.closeIssue || !results.closeVerification?.available ||
      results.closeVerification.date !== basis || r2(close) !== r2(row.close)) blockers.push('The chart lacks a matching current NSE close');
  if (!preOpenBreakout(nextSession, nowMs)) blockers.push('A fresh pre-open plan is required to verify this trigger');
  if (!(row.val >= settings.swingMinValueCr && row.close >= settings.minPrice)) blockers.push('Price or turnover is below your swing screening threshold');
  const capped = results.deep?.items?.find(i => i.symbol === symbol && i.sectorCapped);
  if (capped) blockers.push(capped.headline);
  if (!cal?.events || !facts?.listing || !facts.survAvailable) blockers.push('NSE listing, surveillance or results-calendar checks are incomplete');
  const verdict = combine(components, vetoes, { tmAvgR: swingTm.error ? null : swingTm.avgR, record, blockers });
  // a BUY must be affordable at the capital-protection risk: never tell anyone to "buy 0 shares"
  if (verdict.stance === 'BUY' && !(size.qty >= 1)) {
    const budget = Math.round((settings.capital * size.riskPct) / 100);
    verdict.stance = 'WATCH';
    verdict.headline = `Watch only. One share exceeds the ₹${budget} risk budget or available capital after estimated costs.`;
    cautions.unshift(verdict.headline);
  }
  const model = results.model?.horizons;
  const auc = (h) => (model?.[h]?.validation?.auc != null ? r2(model[h].validation.auc) : null);

  // ---- alerts: what to act on, in plain words
  const alerts = [];
  if (verdict.stance === 'BUY') alerts.push({ level: 'good', text: `${symbol} conditional long on ${nextSession} at ₹${trigger}. Skip an open above the trigger. Stop ₹${stop}, 2R objective ₹${r2(trigger + 2 * stopDist)}, ${size.qty} shares. Estimated loss at the stop ₹${Math.round(size.maxLoss)}. A gap can increase the loss.` });
  if (verdict.stance === 'WATCH') alerts.push({ level: 'info', text: `Watch: a move above ₹${trigger} would confirm strength. Re-check before buying.` });
  if (verdict.stance === 'AVOID' && !vetoes.length) alerts.push({ level: 'bad', text: `Bearish alert: if you hold ${symbol}, exit on a close below ₹${r2(Math.min(lo20, E20))} (20-day low / 20-EMA) or tighten the stop.` });
  for (const v of vetoes) alerts.push({ level: 'bad', text: v });
  if (R14 > 78) alerts.push({ level: 'warn', text: `RSI ${r2(R14)}: overbought. Book partial profits if held; do not start a fresh position here.` });
  if (close < lo20 * 1.005) alerts.push({ level: 'warn', text: `Trading at its 20-day low (₹${r2(lo20)}): support break risk.` });
  if (close > hi20 * 0.995 && verdict.stance !== 'AVOID') alerts.push({ level: 'info', text: `At its 20-day high (₹${r2(hi20)}): breakout zone.` });

  return {
    symbol, name: row.n, industry: row.ind, fno: row.fno, asOf: istDate(bars[n - 1].t), nextSession,
    price: { close: r2(close), atr: r2(A), atrPct: r2((A / close) * 100), ema20: r2(E20), ema50: r2(E50), rsi: r2(R14), hi20: r2(hi20), lo20: r2(lo20),
      typicalRange: [r2(close - A), r2(close + A)] },
    verdict, components, vetoes, cautions, alerts,
    probability: {
      nextSession: session && (isTodayPlan ? row.pT : row.pN) != null ? { p: r2(isTodayPlan ? row.pT : row.pN), rank: r2(isTodayPlan ? row.pTr : row.pNr), auc: auc('h1') } : null,
      fiveDay: row.p5 != null ? { p: r2(row.p5), rank: r2(row.p5r), auc: auc('h5') } : null,
    },
    swing: { trigger, stop, t2: r2(trigger + 2 * stopDist), t3: r2(trigger + 3 * stopDist), riskPct: r2((stopDist / trigger) * 100),
      qty: size.qty, maxLoss: size.maxLoss, riskPctCapital: size.riskPct, holdDays: SWING_HOLD_DAYS, timeMachine: swingTm, record,
      exit: 'Keep the protective stop. After price reaches 1R, sell at the next open following a close below the 20-day EMA. Otherwise exit by the close of session 15. Review material news separately.' },
    intraday,
    news: news ? { items: news.items, sentiment: news.sentiment, eventRisk: news.eventRisk } : null,
    fundamentals: fund ? { source: fund.source, fetchedAt: new Date(fund.fetchedAt).toISOString(), stale: !!fund.stale, data: fund.data, score: fund.score } : null,
    facts, flows, deals: stockDeals, events: upcoming,
    technicals: { divergence, fib, chandelierStop, corporateActions: actions, corporateActionsChecked: !!ca },
  };
}
