// NSE facts that decide whether an intraday trade is even possible or safe, from NSE's own files:
//  - sec_list.csv: series (EQ = normal; BE/BZ = trade-for-trade, delivery only, no intraday) and the
//    price band (2/5/10/20% circuit limits; "No Band" = F&O stocks with dynamic limits).
//  - fo_secban.csv: stocks in the F&O ban period (open interest above 95% of the market-wide limit).
import path from 'node:path';
import { DATA_DIR, readJson, writeJson } from './util.js';
import { parseCsv } from './universe.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DIR = path.join(DATA_DIR, 'nse');

async function cachedText(name, url, ttlMs, { offline = false, nowMs = Date.now() } = {}) {
  const file = path.join(DIR, `${name}.json`);
  const cached = await readJson(file);
  if (cached && (offline || nowMs - cached.fetchedAt < ttlMs)) return cached;
  if (offline) return cached;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const out = { fetchedAt: nowMs, text };
    await writeJson(file, out);
    return out;
  } catch {
    return cached; // may be stale or null; callers say so
  }
}

/** sec_list.csv → Map(symbol → { series, band }) ; band is a number (%) or null for "No Band". */
export function parseSecList(csv) {
  const rows = parseCsv(csv);
  const hdr = rows.shift()?.map((x) => x.trim().toUpperCase()) || [];
  const iS = hdr.indexOf('SYMBOL'), iSe = hdr.indexOf('SERIES'), iB = hdr.indexOf('BAND');
  const out = new Map();
  if (iS < 0 || iSe < 0 || iB < 0) return out;
  for (const r of rows) {
    const sym = r[iS]?.trim(), series = r[iSe]?.trim(), b = r[iB]?.trim();
    if (!sym || !series) continue;
    const band = /^\d+(\.\d+)?$/.test(b) ? Number(b) : null;
    // a symbol can be listed in several series; the EQ row is the one intraday trading uses
    if (!out.has(sym) || series === 'EQ') out.set(sym, { series, band });
  }
  return out;
}

/** fo_secban.csv → { date, symbols:Set } */
export function parseBan(csv) {
  const lines = String(csv).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const m = /(\d{2}-[A-Z]{3}-\d{4})/i.exec(lines[0] || '');
  const symbols = new Set(lines.slice(1).map((l) => l.split(',')[1]?.trim()).filter(Boolean));
  return { date: m ? m[1].toUpperCase() : null, symbols };
}

const parsed = { at: null, map: new Map() };
export async function nseFacts(symbol, opts = {}) {
  const [sec, ban] = await Promise.all([
    cachedText('sec_list', 'https://nsearchives.nseindia.com/content/equities/sec_list.csv', 12 * 3600e3, opts),
    cachedText('fo_secban', 'https://nsearchives.nseindia.com/content/fo/fo_secban.csv', 3600e3, opts),
  ]);
  if (sec && parsed.at !== sec.fetchedAt) { parsed.at = sec.fetchedAt; parsed.map = parseSecList(sec.text); } // parse once per download
  const listing = sec ? parsed.map.get(symbol) || null : null;
  const b = ban ? parseBan(ban.text) : null;
  const sv = await surveillance(symbol, opts).catch(() => ({ available: false, entry: null }));
  return {
    listing, listAvailable: !!sec, listAsOf: sec ? new Date(sec.fetchedAt).toISOString() : null,
    banAvailable: !!b, banDate: b?.date || null, inBan: b ? b.symbols.has(symbol) : null,
    survAvailable: sv.available, surveillance: sv.entry,
  };
}

/**
 * Estimated statutory charges for one NSE intraday (MIS) round trip, at rates in force since Oct 2024:
 * STT 0.025% on the sell side, NSE transaction 0.00297% both sides, SEBI ₹10/crore both sides,
 * stamp duty 0.003% on the buy side, GST 18% on brokerage + transaction + SEBI fees.
 * Brokerage is an assumption (typical discount broker: lower of ₹20 and 0.03% per executed order).
 * Your contract note is the final word.
 */
export function intradayCharges(price, qty) {
  const turnover = price * qty;
  if (!(turnover > 0)) return null;
  const leg = turnover;
  const brokerage = 2 * Math.min(20, leg * 0.0003);
  const stt = leg * 0.00025;
  const txn = 2 * leg * 0.0000297;
  const sebi = 2 * leg * 0.000001;
  const stamp = leg * 0.00003;
  const gst = 0.18 * (brokerage + txn + sebi);
  const total = brokerage + stt + txn + sebi + stamp + gst;
  const r = (x) => Math.round(x * 100) / 100;
  return { brokerage: r(brokerage), stt: r(stt), txn: r(txn), sebi: r(sebi), stamp: r(stamp), gst: r(gst), total: r(total), pct: Math.round((total / turnover) * 1e5) / 1e3 };
}

// ---- surveillance (ASM / GSM) and FII/DII flows (claude-trading-skills-india: market structure, flows)
async function cachedJson(name, url, ttlMs, { offline = false, nowMs = Date.now() } = {}) {
  const file = path.join(DIR, `${name}.json`);
  const cached = await readJson(file);
  if (cached && (offline || nowMs - cached.fetchedAt < ttlMs)) return cached;
  if (offline) return cached;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const out = { fetchedAt: nowMs, data: await res.json() };
    await writeJson(file, out);
    return out;
  } catch {
    return cached;
  }
}

/** ASM/GSM payloads → Map(symbol → { list, stage, desc }). Pure. */
export function parseSurveillance(asm, gsm) {
  const out = new Map();
  for (const [kind, label] of [['longterm', 'Long-term ASM'], ['shortterm', 'Short-term ASM']]) {
    for (const r of asm?.[kind]?.data || []) if (r.symbol) out.set(r.symbol, { list: label, stage: r.asmSurvIndicator || '', desc: r.survDesc || '' });
  }
  for (const r of Array.isArray(gsm) ? gsm : []) if (r.symbol) out.set(r.symbol, { list: 'GSM', stage: r.gsmStage || '', desc: r.survDesc || '' });
  return out;
}

const surv = { at: null, map: new Map() };
/** Is the stock under NSE surveillance? { available, entry|null } */
export async function surveillance(symbol, opts = {}) {
  const [a, g] = await Promise.all([
    cachedJson('asm', 'https://www.nseindia.com/api/reportASM', 6 * 3600e3, opts),
    cachedJson('gsm', 'https://www.nseindia.com/api/reportGSM', 6 * 3600e3, opts),
  ]);
  if (!a || !g) return { available: false, entry: null };
  const key = `${a.fetchedAt}/${g.fetchedAt}`;
  if (surv.at !== key) { surv.at = key; surv.map = parseSurveillance(a.data, g.data); }
  return { available: true, entry: surv.map.get(symbol) || null, asOf: new Date(Math.min(a.fetchedAt, g.fetchedAt)).toISOString() };
}

/** Latest FII/FPI and DII net cash buying (₹ crore) from NSE. */
export async function fiiDii(opts = {}) {
  const r = await cachedJson('fiidii', 'https://www.nseindia.com/api/fiidiiTradeReact', 3 * 3600e3, opts);
  if (!r || !Array.isArray(r.data)) return null;
  const pick = (re) => r.data.find((x) => re.test(x.category || ''));
  const fii = pick(/FII|FPI/i), dii = pick(/DII/i);
  const n = (x) => (x ? Number(String(x.netValue).replace(/,/g, '')) : null);
  return { date: fii?.date || dii?.date || null, fiiNetCr: n(fii), diiNetCr: n(dii) };
}
