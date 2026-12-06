// Swing picks must earn their place, like intraday ideas do:
//  1) the RULE must still work: last-12-month record across the universe (enough trades, positive
//     average R, profit factor ≥ 1.2) and a positive 5-year record;
//  2) the PICK must be safe to hold: no results / board meeting inside the typical holding period,
//     EQ series, circuit band wider than 5%;
//  3) a multi-day Time Machine on the stock's own daily candles (warning only: it cannot simulate
//     the trailing exit) and the capital-protection size.
// Anything failing 1 or 2 moves to `research` with the reason; it is never shown as a pick.
import path from 'node:path';
import { DATA_DIR, readJson, writeJson, addDays, istDate } from './util.js';
import { replayDays } from './timemachine.js';
import { nseFacts } from './nse-lists.js';
import { fetchFilings } from './filings.js';
import { PROTECT_RISK_PCT } from './idea-check.js';

export const SWING_EVIDENCE = { minRecentTrades: 100, minRecentPf: 1.2 };
const r2 = (x) => Math.round(x * 100) / 100;
const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };

/** Does the strategy still work? `agg` = { stats, recent } from the scan (recent = last 12 months). */
export function swingEvidence(agg) {
  const reasons = [];
  const rc = agg?.recent || {}, all = agg?.stats || {};
  if (!(rc.n >= SWING_EVIDENCE.minRecentTrades)) reasons.push(`only ${rc.n || 0} trades in the last 12 months (needs ${SWING_EVIDENCE.minRecentTrades})`);
  else {
    if (!(rc.avgR > 0)) reasons.push(`average ${r2(rc.avgR)}R per trade in the last 12 months (needs above 0)`);
    if (!(rc.pf >= SWING_EVIDENCE.minRecentPf)) reasons.push(`profit factor ${Number(rc.pf).toFixed(3)} in the last 12 months (needs at least ${SWING_EVIDENCE.minRecentPf.toFixed(2)})`);
  }
  if (!(all.avgR > 0)) reasons.push(`average ${r2(all.avgR)}R over 5 years`);
  return { pass: reasons.length === 0, reasons };
}

/** "07-Dec-2026" → "2026-12-07" */
export function nseDay(s) {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})/.exec(String(s || ''));
  const mo = m && MONTHS[m[2].toUpperCase()];
  return mo ? `${m[3]}-${String(mo).padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}

/** NSE event calendar (all companies' upcoming board meetings), cached 6 h. */
export async function eventCalendar({ offline = false, nowMs = Date.now(), request = fetch } = {}) {
  const file = path.join(DATA_DIR, 'nse', 'events.json');
  const cached = await readJson(file);
  if (cached && (offline || nowMs - cached.fetchedAt < 6 * 3600e3)) return cached;
  if (offline) return cached;
  try {
    const res = await request('https://www.nseindia.com/api/event-calendar', { headers: { 'User-Agent': 'IndiaStockScanner/1.0', Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    if (!Array.isArray(raw)) throw new Error('bad payload');
    const events = raw.map((e) => ({ symbol: e.symbol, date: nseDay(e.date), purpose: e.purpose || '', desc: e.bm_desc || '' })).filter((e) => e.symbol && e.date);
    const out = { fetchedAt: nowMs, events };
    await writeJson(file, out);
    return out;
  } catch {
    return cached;
  }
}

const isResults = (e) => /financial result|results/i.test(`${e.purpose} ${e.desc}`);

/** Calendar days covering `bars` trading days (5 a week, plus a little for holidays). */
export const holdCalendarDays = (bars) => Math.ceil((Math.max(1, bars) * 7) / 5) + 2;

/**
 * Pure judgement of one swing pick. Returns { verdict: 'PICK'|'RESEARCH', checks:[{level,text}] }.
 * level 'stop' → research only; 'warn' → still a pick, shown with the warning.
 */
export function judgeSwing({ row, evidence, facts, events = [], eventsAvailable = true, today, holdBars, replay }) {
  const out = [];
  const stop = (text) => out.push({ level: 'stop', text });
  const warn = (text) => out.push({ level: 'warn', text });
  const ok = (text) => out.push({ level: 'ok', text });
  if (evidence.pass) ok(`${row.strategy} still works: profitable over the last 12 months and 5 years.`);
  else stop(`${row.strategy} is not working lately: ${evidence.reasons.join('; ')}.`);

  const until = addDays(today, holdCalendarDays(holdBars));
  const ahead = events.filter((e) => e.symbol === row.symbol && e.date >= today && e.date <= until).sort((a, b) => a.date.localeCompare(b.date));
  const res = ahead.find(isResults);
  if (res) stop(`Board meeting for results on ${res.date}, inside the typical ${holdBars}-day hold. Results can gap the stock through the stop.`);
  if (!eventsAvailable) warn("NSE's board-meeting calendar could not be loaded, so upcoming results are unchecked. Check the company's filings before buying.");
  for (const e of ahead.filter((x) => x !== res)) warn(`Board meeting on ${e.date} (${e.purpose || 'other business'}) during the typical hold.`);

  if (facts) {
    if (facts.listAvailable && !facts.listing) stop('Not on NSE\'s current securities list.');
    else if (facts.listing && facts.listing.series !== 'EQ') warn(`Series ${facts.listing.series}: trade-for-trade, delivery only. Fine for a swing buy, but it can be illiquid.`);
    const band = facts.listing?.band;
    if (band != null && band <= 5) stop(`${band}% circuit band: a held stock can lock at the lower circuit for days with no buyers, so the stop cannot execute.`);
    else if (band != null) warn(`${band}% circuit band: a limit move can freeze the stock and your stop may not fill.`);
    if (facts.surveillance) stop(`Under NSE surveillance: ${facts.surveillance.list} ${facts.surveillance.stage}. Higher margins and exits that can take days.`);
    if (facts.inBan) warn('In the F&O ban period: heavy speculation in this stock right now (delivery buying is still allowed).');
    if (!facts.listAvailable) warn('NSE\'s securities list could not be loaded, so the series and circuit band are unchecked.');
  }
  if (row.riskPct > 10) warn(`The stop is ${r2(row.riskPct)}% away. One gap down costs a lot, so keep to the capital-protection size.`);

  if (replay && !replay.error) {
    if (replay.avgR < 0) warn(`Time Machine (${replay.days}-day hold, initial stop only): ${replay.avgR}R average on this stock's own last 2 years. Its drift and volatility do not favour this stop. The real exit trails, so this is a warning, not a veto.`);
    else ok(`Time Machine (${replay.days}-day hold, initial stop only): +${replay.avgR}R average.`);
  }
  return { verdict: out.some((x) => x.level === 'stop') ? 'RESEARCH' : 'PICK', checks: out };
}

/** Delivery position size risking the capital-protection share of capital (no leverage). */
export function protectSize(entry, stop, settings) {
  const risk = Math.abs(entry - stop);
  if (!(risk > 0) || !(entry > 0)) return { qty: 0, maxLoss: 0, riskPct: 0 };
  const per = risk + entry * (settings.swingCostPct ?? 0) / 100;
  const riskPct = Math.min(settings.riskPerTradePct, PROTECT_RISK_PCT);
  const qty = Math.max(0, Math.min(Math.floor((settings.capital * riskPct) / 100 / per), Math.floor(settings.capital / entry)));
  return { qty, maxLoss: r2(qty * per), riskPct };
}

/**
 * Split the scan's swing buy setups into real picks and research-only ideas.
 * `aggByKey` = universe-wide strategy records; `store` gives the daily candles for the replay.
 */
export async function applySwingChecks(buys, { aggByKey, store, settings, today, offline = false, simulate = false, nowMs = Date.now() }) {
  const picks = [], research = [];
  // replays of a past moment must not use today's NSE lists or calendar
  const calendar = simulate ? null : await eventCalendar({ offline, nowMs }).catch(() => null);
  for (const row of buys) {
    const agg = aggByKey[row.key];
    const evidence = swingEvidence(agg);
    const holdBars = Math.max(5, Math.min(40, Math.round(agg?.stats?.bars || 20)));
    let facts = null, events = calendar?.events || [], eventsAvailable = !!calendar;
    if (!simulate) {
      facts = await nseFacts(row.symbol, { offline, nowMs }).catch(() => null);
      if (!offline) {
        const f = await fetchFilings(row.symbol, nowMs).catch(() => null);
        if (f?.meetings?.available) eventsAvailable = true;
        if (f?.meetings?.available) events = events.concat(f.meetings.rows.map((m) => ({ symbol: row.symbol, date: m.date, purpose: m.subject || '', desc: m.text || '' })));
      }
    }
    const d = await store.load('d', row.symbol).catch(() => null);
    const replay = d?.candles?.length
      ? replayDays({ candles: d.candles, beforeDate: today, side: row.side, entry: row.entry, stop: row.stop, hold: holdBars, costPct: settings.swingCostPct })
      : { error: 'No daily history.' };
    const j = judgeSwing({ row, evidence, facts, events, eventsAvailable: simulate || eventsAvailable, today, holdBars, replay });
    const ps = protectSize(row.entry, row.stop, settings);
    if (!(ps.qty >= 1)) {
      j.checks.push({ level: 'stop', text: `Not even 1 share fits your risk budget: one share risks ₹${Math.round(Math.abs(row.entry - row.stop))}, more than ${ps.riskPct || PROTECT_RISK_PCT}% of your ₹${settings.capital} capital.` });
      j.verdict = 'RESEARCH';
    }
    const enriched = {
      ...row, checks: j.checks, timeMachine: replay, holdBars,
      protect: protectSize(row.entry, row.stop, settings),
      eventsChecked: simulate ? 'not checked in a replay' : calendar ? `NSE event calendar ${istDate(Math.floor((calendar.fetchedAt || nowMs) / 1000))}` : 'NSE event calendar unavailable',
    };
    (j.verdict === 'PICK' ? picks : research).push(enriched);
  }
  return { picks, research };
}
