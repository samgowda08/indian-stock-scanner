// Big-money deals: NSE's daily bulk and block deal files (named buyers/sellers of large blocks).
// The Indian counterpart of the day-trader-skill pack's "who is trading" tracker. Public, free,
// published by NSE after the session. A large buyer is information, not a buy signal.
import path from 'node:path';
import { DATA_DIR, readJson, writeJson } from './util.js';
import { parseCsv } from './universe.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const FILE = path.join(DATA_DIR, 'deals', 'latest.json');
const TTL_MS = 60 * 60e3;
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function isoDate(s) {
  const m = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(String(s).trim());
  return m ? `${m[3]}-${String(MON.indexOf(m[2].toUpperCase()) + 1).padStart(2, '0')}-${m[1]}` : null;
}

export function parseDeals(csv, kind) {
  const [header, ...rows] = parseCsv(csv);
  if (!header) return [];
  const col = Object.fromEntries(header.map((h, i) => [h.trim().toLowerCase(), i]));
  const get = (r, k) => (r[col[k]] ?? '').trim();
  return rows.map((r) => {
    const qty = Number(get(r, 'quantity traded').replace(/,/g, ''));
    const price = Number(get(r, 'trade price / wght. avg. price').replace(/,/g, ''));
    return { kind, date: isoDate(get(r, 'date')), symbol: get(r, 'symbol'), client: get(r, 'client name'),
      side: get(r, 'buy/sell').toUpperCase(), qty, price, valueCr: Math.round((qty * price) / 1e5) / 100 };
  }).filter((d) => d.symbol && d.date && d.qty > 0 && d.price > 0 && (d.side === 'BUY' || d.side === 'SELL'));
}

async function getCsv(name, request) {
  for (const host of ['https://nsearchives.nseindia.com', 'https://archives.nseindia.com']) {
    try {
      const res = await request(`${host}/content/equities/${name}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
      if (res.ok) { const t = await res.text(); if (/^Date,/i.test(t)) return t; }
    } catch { /* next host */ }
  }
  return null;
}

/** Latest NSE bulk + block deals, cached for an hour. Offline: cache only. */
export async function latestDeals({ offline = false, nowMs = Date.now(), request = fetch } = {}) {
  const cached = await readJson(FILE);
  if (cached && (offline || nowMs - cached.fetchedAt < TTL_MS)) return cached;
  if (offline) return null;
  const [bulk, block] = await Promise.all([getCsv('bulk.csv', request), getCsv('block.csv', request)]);
  if (!bulk && !block) return cached || null;
  const deals = [...(block ? parseDeals(block, 'block') : []), ...(bulk ? parseDeals(bulk, 'bulk') : [])]
    .sort((a, b) => b.valueCr - a.valueCr);
  const out = { fetchedAt: nowMs, date: deals[0]?.date || null, deals };
  await writeJson(FILE, out);
  return out;
}

export function dealsFor(all, symbol) {
  return (all?.deals || []).filter((d) => d.symbol === symbol).slice(0, 4);
}
