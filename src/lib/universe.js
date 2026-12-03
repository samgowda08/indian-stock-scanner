// Stock universes from NSE's public index-constituent CSVs (cached weekly, with bundled fallback).
import fsp from 'node:fs/promises';
import path from 'node:path';
import { APP_ROOT, DATA_DIR } from './util.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export const UNIVERSES = {
  NIFTY50: { label: 'NIFTY 50', file: 'ind_nifty50list.csv' },
  NIFTY100: { label: 'NIFTY 100', file: 'ind_nifty100list.csv' },
  NIFTY200: { label: 'NIFTY 200', file: 'ind_nifty200list.csv' },
  NIFTY500: { label: 'NIFTY 500', file: 'ind_nifty500list.csv' },
  MIDCAP150: { label: 'NIFTY Midcap 150', file: 'ind_niftymidcap150list.csv' },
  SMALLCAP250: { label: 'NIFTY Smallcap 250', file: 'ind_niftysmallcap250list.csv' },
  TOTAL: { label: 'NIFTY Total Market (~750)', file: 'ind_niftytotalmarket_list.csv' },
  ALL: { label: 'All NSE equities (EQ series, ~2,000+)', file: 'EQUITY_L.csv', equityList: true },
};

const sourcesFor = (file) => (file === 'EQUITY_L.csv'
  ? [`https://nsearchives.nseindia.com/content/equities/${file}`, `https://archives.nseindia.com/content/equities/${file}`]
  : file === 'fo_mktlots.csv'
    ? [`https://nsearchives.nseindia.com/content/fo/${file}`, `https://archives.nseindia.com/content/fo/${file}`]
    : [`https://nsearchives.nseindia.com/content/indices/${file}`, `https://archives.nseindia.com/content/indices/${file}`,
      `https://niftyindices.com/IndexConstituent/${file}`]);

/** Minimal RFC-4180 CSV parser (handles quoted fields with commas/quotes). */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); if (row.some((x) => x.trim() !== '')) rows.push(row); }
  return rows;
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/csv,text/plain,*/*' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const t = await res.text();
  if (t.length < 50 || /<html/i.test(t.slice(0, 200))) throw new Error('Unexpected content');
  return t;
}

/** Load an NSE CSV: fresh cache (<7 days) → network → stale cache → bundled copy. */
async function loadCsvFile(file) {
  const cacheFile = path.join(DATA_DIR, 'universe', file);
  const bundled = path.join(APP_ROOT, 'assets', 'universe', file);
  try {
    const st = await fsp.stat(cacheFile);
    if (Date.now() - st.mtimeMs < 7 * 86400000) return { text: await fsp.readFile(cacheFile, 'utf8'), source: 'cache' };
  } catch { /* no cache */ }
  for (const url of sourcesFor(file)) {
    try {
      const text = await fetchText(url);
      await fsp.mkdir(path.dirname(cacheFile), { recursive: true });
      await fsp.writeFile(cacheFile, text);
      return { text, source: 'nse' };
    } catch { /* try next */ }
  }
  for (const f of [cacheFile, bundled]) {
    try { return { text: await fsp.readFile(f, 'utf8'), source: f === bundled ? 'bundled' : 'stale-cache' }; } catch { /* next */ }
  }
  throw new Error(`Could not load ${file} from NSE or local copies`);
}

function parseIndexList(text) {
  const rows = parseCsv(text);
  const hdr = rows[0].map((x) => x.trim().toLowerCase());
  const iSym = hdr.indexOf('symbol'), iName = hdr.indexOf('company name'), iInd = hdr.indexOf('industry');
  return rows.slice(1)
    .filter((r) => r[iSym] && r[iSym].trim())
    .map((r) => ({ symbol: r[iSym].trim(), name: (r[iName] || '').trim(), industry: (r[iInd] || 'Other').trim() || 'Other' }));
}

function parseEquityList(text) {
  const rows = parseCsv(text);
  const hdr = rows[0].map((x) => x.trim().toUpperCase());
  const iSym = hdr.indexOf('SYMBOL'), iName = hdr.indexOf('NAME OF COMPANY'), iSeries = hdr.indexOf('SERIES');
  return rows.slice(1)
    .filter((r) => (r[iSeries] || '').trim() === 'EQ')
    .map((r) => ({ symbol: r[iSym].trim(), name: (r[iName] || '').trim(), industry: 'Other' }));
}

/** Returns { key, label, stocks: [{symbol,name,industry}], source }. */
export async function loadUniverse(key = 'NIFTY500') {
  const u = UNIVERSES[key] || UNIVERSES.NIFTY500;
  const { text, source } = await loadCsvFile(u.file);
  let stocks = u.equityList ? parseEquityList(text) : parseIndexList(text);
  if (u.equityList) {
    // borrow industry names from the broad-market list where available
    try {
      const tm = parseIndexList((await loadCsvFile(UNIVERSES.TOTAL.file)).text);
      const ind = new Map(tm.map((s) => [s.symbol, s.industry]));
      stocks = stocks.map((s) => ({ ...s, industry: ind.get(s.symbol) || 'Other' }));
    } catch { /* keep Other */ }
  }
  const seen = new Set();
  stocks = stocks.filter((s) => s.symbol && !seen.has(s.symbol) && seen.add(s.symbol));
  return { key: UNIVERSES[key] ? key : 'NIFTY500', label: u.label, stocks, source };
}

/** Symbols with stock futures & options (can be shorted overnight via F&O). */
export async function loadFnoSet() {
  try {
    const { text } = await loadCsvFile('fo_mktlots.csv');
    const rows = parseCsv(text);
    const set = new Set();
    for (const r of rows) {
      const s = (r[1] || '').trim();
      if (s && s.toUpperCase() !== 'SYMBOL') set.add(s);
    }
    return set;
  } catch { return new Set(); }
}
