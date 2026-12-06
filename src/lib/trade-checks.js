// Checks applied to every trade plan (ideas adapted from the day-trader-skill pack):
// Time Machine odds + the rule's real record for each ENTER NOW idea, the risk gate (PASS/BLOCK +
// order ticket), recent news with event-risk flags, and NSE bulk/block deals.
import { replay, ruleHistory } from './timemachine.js';
import { gateIdeas } from './riskgate.js';
import { newsFor } from './news.js';
import { latestDeals, dealsFor } from './deals.js';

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
  // 3) News and 4) big deals for the ideas on screen (a few requests per refresh, cached)
  // priority order: what you can enter now, what you hold, then the watch lists
  const shown = [...tp.enter, ...tp.active, ...tp.watchLong.slice(0, 3), ...tp.watchShort.slice(0, 3),
    ...tp.nextLong.slice(0, 3), ...tp.nextShort.slice(0, 3)];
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
  return tp;
}
