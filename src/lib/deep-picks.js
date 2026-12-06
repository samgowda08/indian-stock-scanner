// After each full scan: run the deep analysis on the strongest candidates (swing picks + the best
// trend leaders) and turn the results into suggestions and alerts. Sequential and paced, because
// news and fundamentals come from public sites that must not be hammered.
import { analyzeDeep } from './deep-analysis.js';
import { eventCalendar } from './swing-checks.js';
import { addDays, istParts } from './util.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const DEEP_MAX = 12;
const ORDER = { BUY: 0, WATCH: 1, WAIT: 2, AVOID: 3 };
export const MAX_BUYS_PER_SECTOR = 2; // a professional does not stack one sector: they fall together

/** Keep at most MAX_BUYS_PER_SECTOR BUY calls per industry (best evidence first); the rest become WATCH. Pure. */
export function capSectors(items, max = MAX_BUYS_PER_SECTOR) {
  const count = new Map();
  for (const i of [...items].sort((a, b) => b.score - a.score)) {
    if (i.stance !== 'BUY') continue;
    const k = i.industry || 'Unknown';
    const n = (count.get(k) || 0) + 1;
    count.set(k, n);
    if (n > max) {
      i.stance = 'WATCH';
      i.sectorCapped = true;
      i.headline = `Bullish, but already ${max} BUY calls in ${k}: watch only (sector concentration)`;
      i.alerts = i.alerts.filter((a) => a.level !== 'good');
      i.cautions = [`Sector cap: ${max} stronger ${k} stocks already have BUY calls. Buying more of the same sector stacks one risk.`, ...i.cautions];
    }
  }
  return items;
}

/** Which stocks deserve a deep look: picks first, then liquid leaders in a clean uptrend. Pure. */
export function deepCandidates(results, settings, max = DEEP_MAX) {
  const out = [];
  const add = (s) => { if (s && !out.includes(s)) out.push(s); };
  for (const b of results.swing?.buys || []) add(b.symbol);
  const leaders = (results.stocks || []).filter((s) => !s.stale && !s.closeIssue && s.tr?.short === 'Up' && s.tr?.medium === 'Up' && s.tr?.long === 'Up'
    && (s.rs ?? 0) >= 0.8 && (s.rt ?? 0) >= 40 && (s.val ?? 0) >= (settings.swingMinValueCr ?? 0) && (s.close ?? 0) >= (settings.minPrice ?? 0))
    .sort((a, b) => (b.p5r ?? 0) - (a.p5r ?? 0));
  for (const s of leaders) { if (out.length >= max) break; add(s.s); }
  return out.slice(0, max);
}

const summary = (r) => ({
  symbol: r.symbol, name: r.name, industry: r.industry, stance: r.verdict.stance, headline: r.verdict.headline, score: r.verdict.score,
  agree: r.verdict.agree, confidence: r.verdict.confidence, close: r.price.close,
  record: r.swing.record, nextSession: r.nextSession,
  trigger: r.swing.trigger, stop: r.swing.stop, t2: r.swing.t2, qty: r.swing.qty, maxLoss: r.swing.maxLoss, riskPct: r.swing.riskPct,
  tmAvgR: r.swing.timeMachine.error ? null : r.swing.timeMachine.avgR, p5: r.probability.fiveDay?.p ?? null,
  news: r.news?.sentiment?.label || null, fundamentals: r.fundamentals?.score?.tag || null,
  vetoes: r.vetoes, cautions: r.cautions.slice(0, 3), alerts: r.alerts,
  top: r.components.filter((c) => c.signal != null).sort((a, b) => Math.abs(b.signal * b.weight) - Math.abs(a.signal * a.weight)).slice(0, 3)
    .map((c) => `${c.signal > 0 ? '▲' : c.signal < 0 ? '▼' : '•'} ${c.label}: ${c.reading}`),
});

export async function deepPicks(results, { store, settings, offline = false, simulate = false, nowMs = Date.now(), pauseMs = 1200, progress = () => {} }) {
  if (simulate) return null; // a replay must not use today's news, filings or fundamentals
  const symbols = deepCandidates(results, settings);
  const calendar = await eventCalendar({ offline, nowMs }).catch(() => null);
  const items = [];
  for (let k = 0; k < symbols.length; k++) {
    progress(k, symbols.length);
    try {
      const r = await analyzeDeep(symbols[k], { store, results, settings, offline, nowMs, calendar });
      if (!r.error) items.push(summary(r));
    } catch { /* one stock failing must not stop the rest */ }
    if (!offline && k < symbols.length - 1) await sleep(pauseMs);
  }
  capSectors(items);
  items.sort((a, b) => ORDER[a.stance] - ORDER[b.stance] || b.score - a.score);
  // alerts must be actionable: BUY triggers, and hard risks only on stocks you may act on or hold
  // (swing picks and open swing positions); open positions also get results-date warnings
  const relevant = new Set([...(results.swing?.buys || []), ...(results.swing?.running || [])].map((x) => x.symbol));
  const alerts = [];
  for (const i of items) {
    for (const a of i.alerts) {
      if (a.level === 'good' || (a.level === 'bad' && relevant.has(i.symbol))) alerts.push({ id: `${i.symbol}|${a.text}`, symbol: i.symbol, level: a.level, text: a.text });
    }
  }
  const today = istParts(nowMs).date, soon = addDays(today, 7);
  for (const p of results.swing?.running || []) {
    const ev = (calendar?.events || []).find((e) => e.symbol === p.symbol && e.date >= today && e.date <= soon && /result/i.test(`${e.purpose} ${e.desc}`));
    if (ev) alerts.push({ id: `${p.symbol}|results|${ev.date}`, symbol: p.symbol, level: 'bad', text: `${p.symbol} (open swing trade, ${p.pnlPct >= 0 ? '+' : ''}${p.pnlPct}%): results on ${ev.date}. Results can gap the price through the stop: consider booking or tightening before then.` });
  }
  return { builtAt: new Date(nowMs).toISOString(), analysed: symbols.length, items, alerts, calendarChecked: !!calendar };
}
