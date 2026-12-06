// Checks applied to every trade plan (ideas adapted from the day-trader-skill pack):
// Time Machine odds + the rule's real record for each ENTER NOW idea, the risk gate (PASS/BLOCK +
// order ticket), recent news with event-risk flags, and NSE bulk/block deals.
import { replay, ruleHistory } from './timemachine.js';
import { gateIdeas } from './riskgate.js';
import { newsFor } from './news.js';
import { latestDeals, dealsFor } from './deals.js';
import { buildWatchlist } from './watchlist.js';
import { judge, PROTECT_RISK_PCT } from './idea-check.js';
import { riskLimits, sizeFor } from './riskgate.js';
import { nseFacts, intradayCharges } from './nse-lists.js';
import { eventCalendar } from './swing-checks.js';
import { istDate } from './util.js';

/** Median traded value of one 5-minute candle over the last 10 sessions before `date`. */
function medianCandleValue(prep, date) {
  const { X, sessions } = prep;
  const keep = sessions.filter((s) => s.date < date).slice(-10);
  const vals = [];
  for (const s of keep) for (let i = s.start; i <= s.end; i++) { const v = X.c[i] * X.v[i]; if (v > 0) vals.push(v); }
  vals.sort((a, b) => a - b);
  return vals.length ? vals[Math.floor(vals.length / 2)] : null;
}

const VERDICT_ORDER = { FAVOURABLE: 0, MARGINAL: 1, SKIP: 2 };
const minutesOfEntry = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };

/** Watchlist, not proven: build it, then judge every idea with the same rules as the Time Machine panel. */
async function addWatchlist(tp, per, { settings, nowMs, offline, simulate, regime }) {
  const list = buildWatchlist({ per, state: tp.state, target: tp.target || tp.today, settings, regime: regime || tp.regime, nowMs });
  const bySym = new Map(per.map((p) => [p.rec.symbol, p]));
  const calendar = simulate ? null : await eventCalendar({ offline, nowMs }).catch(() => null);
  const L = riskLimits(settings);
  const protectL = { ...L, perTrade: (settings.capital * Math.min(settings.riskPerTradePct, PROTECT_RISK_PCT)) / 100 };
  for (const w of list) {
    const p = bySym.get(w.symbol);
    const qty = sizeFor(w.trigger, w.stop, protectL);
    const riskPerShare = Math.abs(w.trigger - w.stop);
    const facts = simulate ? { listAvailable: false, banAvailable: false, inBan: null } : await nseFacts(w.symbol, { offline, nowMs }).catch(() => ({ listAvailable: false, banAvailable: false, inBan: null }));
    const j = judge({
      symbol: w.symbol, side: w.side, entry: w.trigger, stopPx: w.stop, entryMin: minutesOfEntry(w.entryTime), tm: w.timeMachine, stress: null,
      facts, prevClose: w.prevClose, charges: qty >= 1 ? intradayCharges(w.trigger, qty) : null, qty, riskPerShare,
      liquidity: { medianValue: p ? medianCandleValue(p.prep, w.date) : null }, news: w.eventRisk ? { eventRisk: w.eventRisk } : null, settings,
    });
    const results = calendar?.events?.find((e) => e.symbol === w.symbol && e.date === w.date && /result/i.test(`${e.purpose} ${e.desc}`));
    if (results) j.checks.push({ level: 'stop', text: `Results board meeting on ${results.date}: the stock can gap through any stop.` });
    if (!simulate && !calendar) j.checks.push({ level: 'warn', text: "NSE's board-meeting calendar could not be loaded, so results dates are unchecked." });
    j.verdict = j.checks.some((c) => c.level === 'stop') ? 'SKIP' : j.checks.some((c) => c.level === 'warn') ? 'MARGINAL' : 'FAVOURABLE';
    Object.assign(w, { verdict: j.verdict, checks: j.checks, qty, maxLoss: Math.round(qty * riskPerShare * 100) / 100, protectRiskPct: Math.min(settings.riskPerTradePct, PROTECT_RISK_PCT) });
  }
  list.sort((a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || b.score - a.score);
  tp.watchlist = { date: tp.target || tp.today, state: tp.state, builtAt: istDate(Math.floor(nowMs / 1000)), items: list };
}


const minutesOf = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };
const CLOSED = new Set(['STOP HIT', 'DAY-END EXIT']);

export async function enrichTradePlan(tp, per, { settings, nowMs = Date.now(), offline = false, simulate = false }) {
  if (!tp) return tp;
  const bySym = new Map(per.map((p) => [p.rec.symbol, p]));
  // 1) Time Machine for each idea you could enter right now
  for (const idea of [...tp.enter, ...(tp.enterResearch || [])]) {
    const p = bySym.get(idea.symbol);
    if (!p) continue;
    const tm = replay({ prep: p.prep, date: tp.today, entryMin: minutesOf(idea.entryTime), side: idea.side,
      entry: idea.entry, stop: idea.stop, costPct: settings.intradayCostPct });
    idea.timeMachine = { ...tm, history: ruleHistory(p.ia.results[idea.key]?.trades) };
  }
  // 2) Risk gate: count the app's suggested trades already entered today
  const takenToday = [...tp.active.filter((a) => a.suggested !== false),
    ...tp.done.filter((d) => d.suggested && CLOSED.has(d.status) && d.entryTime)];
  gateIdeas(tp.enter, { settings, takenToday, nowMs });
  tp.riskSummary = tp.enter[0]?.risk?.dayBefore || null;
  await addWatchlist(tp, per, { settings, nowMs, offline, simulate });
  // 3) News and 4) big deals for the ideas on screen (a few requests per refresh, cached)
  // priority order: what you can enter now, what you hold, then the watch lists
  const shown = [...tp.enter, ...tp.active, ...tp.watchLong.slice(0, 3), ...tp.watchShort.slice(0, 3),
    ...tp.nextLong.slice(0, 3), ...tp.nextShort.slice(0, 3),
    ...(tp.watchlist?.items || []).filter((w) => w.verdict !== 'SKIP').slice(0, 4)];
  const names = new Map();
  for (const i of shown) if (!names.has(i.symbol)) names.set(i.symbol, i.name);
  // a replay of a past moment must not show news or deals from today, so it shows none
  if (simulate) { tp.deals = null; return tp; }
  const news = await newsFor([...names], { offline, nowMs });
  const deals = await latestDeals({ offline, nowMs }).catch(() => null);
  for (const i of shown) {
    const n = news.get(i.symbol);
    if (n) { i.news = n.items.slice(0, 3); i.eventRisk = n.eventRisk; }
    const d = dealsFor(deals, i.symbol);
    if (d.length) i.deals = d;
  }
  tp.deals = deals ? { date: deals.date, top: deals.deals.slice(0, 15) } : null;
  // fresh results / regulator news overrides a watchlist verdict (same rule as the Time Machine panel)
  const wl = tp.watchlist?.items || [];
  for (const w of wl) {
    if (!w.eventRisk || w.verdict === 'SKIP') continue;
    w.checks.push({ level: 'stop', text: `Event risk: ${w.eventRisk}. Results or regulator news can gap the stock through any stop.` });
    w.verdict = 'SKIP';
  }
  wl.sort((a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || b.score - a.score);
  return tp;
}
