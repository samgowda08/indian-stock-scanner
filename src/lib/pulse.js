// Market pulse (the "market-pulse" / pre-market brief skill, plus the NSE-MCP movers and corporate
// actions tools): one page with the state of the market before you trade. Built mostly from the
// app's own scan, plus NSE flows, the results calendar and corporate actions.
import { fiiDii } from './nse-lists.js';
import { eventCalendar } from './swing-checks.js';
import { latestDeals } from './deals.js';
import { corporateActions } from './technicals-plus.js';
import { addDays, istParts } from './util.js';

const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const pick = (s) => ({ symbol: s.s, name: s.n, sector: s.ind, close: s.ltp ?? s.close, chg: s.chg, vr: s.vr, valCr: s.val, h52: s.h52, rating: s.rl });

/** Movers and breadth from the scan rows. Pure (tested). */
export function marketMovers(stocks, { minValueCr = 10, n = 10 } = {}) {
  const liquid = stocks.filter((s) => !s.stale && Number.isFinite(s.chg) && (s.val ?? 0) >= minValueCr);
  const by = (f, dir = -1) => [...liquid].sort((a, b) => dir * (f(a) - f(b))).slice(0, n).map(pick);
  return {
    liquid: liquid.length,
    gainers: by((s) => s.chg), losers: by((s) => s.chg, 1),
    unusualVolume: by((s) => s.vr ?? 0).filter((s) => s.vr >= 2),
    nearHighs: liquid.filter((s) => s.h52 != null && s.h52 >= -1).sort((a, b) => (b.val ?? 0) - (a.val ?? 0)).slice(0, n).map(pick),
  };
}

/** The headline read of the market, in words. Pure (tested). */
export function marketRead({ regime, breadth, fii }) {
  const lines = [];
  if (regime) lines.push(`Market regime: ${regime.label} (score ${regime.score}). ${regime.buySetupsActive ? 'Swing buy setups are allowed.' : 'Swing buys are paused: fewer than half the NIFTY 500 stocks are above their 50-day average.'}`);
  if (breadth) {
    const ad = breadth.advances + breadth.declines ? breadth.advances / (breadth.advances + breadth.declines) : null;
    lines.push(`Breadth (NIFTY 500): ${breadth.above50}% above the 50-day average, ${breadth.above200}% above the 200-day; last session ${breadth.advances} up vs ${breadth.declines} down${ad != null ? (ad < 0.4 ? ': broad selling' : ad > 0.6 ? ': broad buying' : '') : ''}.`);
  }
  if (regime?.vix) lines.push(`India VIX ${r2(regime.vix.value)} (${regime.vix.chgPct >= 0 ? '+' : ''}${r2(regime.vix.chgPct)}%): ${regime.vix.value >= 20 ? 'high fear, so expect wide swings: smaller size, wider stops' : regime.vix.value <= 12 ? 'very calm, so complacency risk' : 'normal volatility'}.`);
  if (fii) lines.push(`Institutions on ${fii.date}: FII/FPI ${fii.fiiNetCr >= 0 ? 'bought' : 'sold'} ₹${Math.abs(Math.round(fii.fiiNetCr))} Cr net, DII ${fii.diiNetCr >= 0 ? 'bought' : 'sold'} ₹${Math.abs(Math.round(fii.diiNetCr))} Cr net.`);
  return lines;
}

export async function buildPulse(results, { settings, offline = false, nowMs = Date.now() } = {}) {
  const today = istParts(nowMs).date;
  const universe = new Set(results.stocks.map((s) => s.s));
  const liquid = new Set(results.stocks.filter((s) => (s.val ?? 0) >= (settings?.swingMinValueCr ?? 10)).map((s) => s.s));
  const [fii, cal, deals, ca] = await Promise.all([
    fiiDii({ offline, nowMs }).catch(() => null), eventCalendar({ offline, nowMs }).catch(() => null),
    latestDeals({ offline, nowMs }).catch(() => null), corporateActions({ offline, nowMs }).catch(() => null),
  ]);
  const regime = results.market?.regime, breadth = results.market?.breadth;
  const week = addDays(today, 7), month = addDays(today, 30);
  return {
    builtAt: new Date(nowMs).toISOString(), asOf: results.plan?.lastComplete, live: !!breadth?.live,
    read: marketRead({ regime, breadth, fii }),
    regime, breadth, fii,
    indices: (results.market?.indices || []).map((i) => ({ name: i.name, kind: i.kind, ltp: i.ltp, chgPct: i.chgPct, r5: i.r5, r20: i.r20, rating: i.rating, above50: i.above50, above200: i.above200 })),
    sectors: (results.market?.sectors || []).map((s) => ({ name: s.name, count: s.count, r1: s.r1, r5: s.r5, r20: s.r20, above50: s.above50 })),
    movers: marketMovers(results.stocks, { minValueCr: settings?.swingMinValueCr ?? 10 }),
    results: cal ? (cal.events || []).filter((e) => e.date >= today && e.date <= week && universe.has(e.symbol) && /result/i.test(`${e.purpose} ${e.desc}`)).sort((a, b) => a.date.localeCompare(b.date)) : null,
    corporateActions: ca ? (ca.actions || []).filter((a) => a.exDate >= today && a.exDate <= month && liquid.has(a.symbol)).sort((a, b) => a.exDate.localeCompare(b.exDate)) : null,
    deals: deals ? { date: deals.date, top: deals.deals.slice(0, 10) } : null,
  };
}
