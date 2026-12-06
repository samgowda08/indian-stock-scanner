// Portfolio review (idea from jitu2611/indian-stock-analyst and the portfolio-review skill), powered by
// this app's own deep analysis instead of an LLM agent: paste or upload a Groww / Zerodha holdings
// export and get, per stock, EXIT / TRIM / HOLD / ADD-on-trigger with the reason and a trailing stop,
// plus portfolio-level concentration warnings. Research only: nothing is ever traded.
import path from 'node:path';
import { DATA_DIR, readJson } from './util.js';
import { parseCsv } from './universe.js';
import fs from 'node:fs/promises';

const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const norm = (s) => String(s || '').toLowerCase().replace(/&amp;/g, '&').replace(/\b(limited|ltd\.?|ltd)\b/g, '').replace(/[^a-z0-9&]+/g, ' ').trim();
const num = (s) => { const m = /-?\d+(\.\d+)?/.exec(String(s ?? '').replace(/,|₹/g, '')); return m ? Number(m[0]) : null; };

const SYMBOL_COLS = ['symbol', 'trading symbol', 'tradingsymbol', 'instrument', 'ticker', 'scrip', 'stock symbol'];
const NAME_COLS = ['stock name', 'company name', 'name', 'security', 'stock', 'security name'];
const ISIN_COLS = ['isin', 'isin code', 'isin number'];
const QTY_COLS = ['quantity', 'qty', 'qty.', 'shares', 'available quantity', 'quantity available', 'net qty'];
const AVG_COLS = ['average buy price', 'avg. cost', 'avg cost', 'average price', 'avg price', 'avg. price', 'buy average', 'average cost', 'buy price'];

/**
 * Parse a holdings export: CSV or tab-separated text pasted from Excel. Finds the header row itself
 * (Groww statements have title rows above it). Returns { rows:[{symbol?,isin?,name?,qty,avg}], error }.
 */
export function parseHoldings(text) {
  const raw = String(text || '').replace(/\r/g, '');
  if (!raw.trim()) return { rows: [], error: 'Nothing to read.' };
  const tsv = raw.split('\n').some((l) => l.includes('\t'));
  const rows = tsv ? raw.split('\n').filter((l) => l.trim()).map((l) => l.split('\t')) : parseCsv(raw);
  const find = (hdr, cols) => hdr.findIndex((h) => cols.includes(h));
  let hi = -1, idx = null;
  for (let k = 0; k < Math.min(rows.length, 30); k++) {
    const hdr = rows[k].map((c) => String(c).trim().toLowerCase());
    const q = find(hdr, QTY_COLS), s = find(hdr, SYMBOL_COLS), n = find(hdr, NAME_COLS), i = find(hdr, ISIN_COLS);
    if (q >= 0 && (s >= 0 || n >= 0 || i >= 0)) { hi = k; idx = { q, s, n, i, a: find(hdr, AVG_COLS) }; break; }
  }
  if (hi < 0) return { rows: [], error: 'Could not find a header row with a stock column (Symbol / Instrument / Stock Name / ISIN) and a Quantity column.' };
  const out = [];
  for (const r of rows.slice(hi + 1)) {
    const qty = num(r[idx.q]);
    if (!(qty > 0)) continue;
    const symbol = idx.s >= 0 ? String(r[idx.s] || '').trim().toUpperCase().replace(/^(NSE|BSE):/, '').replace(/-(EQ|BE|BZ)$/, '') : '';
    const name = idx.n >= 0 ? String(r[idx.n] || '').trim() : '';
    const isin = idx.i >= 0 ? String(r[idx.i] || '').trim().toUpperCase() : '';
    if (!symbol && !name && !isin) continue;
    out.push({ symbol: symbol || null, name: name || null, isin: /^IN[A-Z0-9]{10}$/.test(isin) ? isin : null, qty, avg: idx.a >= 0 ? num(r[idx.a]) : null });
  }
  return { rows: out, error: out.length ? null : 'No holdings with a positive quantity were found.' };
}

/** Resolve each holding to an NSE symbol: exact symbol, then ISIN (NSE equity list), then company name. */
export function resolveHoldings(rows, { stocks, isinMap = new Map() }) {
  const bySym = new Map(stocks.map((s) => [s.s, s]));
  const byName = new Map(stocks.map((s) => [norm(s.n), s.s]));
  return rows.map((h) => {
    const sym = (h.symbol && bySym.has(h.symbol) && h.symbol) || (h.isin && isinMap.get(h.isin)) || (h.name && byName.get(norm(h.name))) || null;
    return { ...h, resolved: sym && bySym.has(sym) ? sym : null };
  });
}

/** ISIN → NSE symbol from the cached NSE equity list. */
export async function loadIsinMap() {
  try {
    const text = await fs.readFile(path.join(DATA_DIR, 'universe', 'EQUITY_L.csv'), 'utf8');
    const rows = parseCsv(text);
    const hdr = rows[0].map((x) => x.trim().toUpperCase());
    const iS = hdr.indexOf('SYMBOL'), iI = hdr.indexOf('ISIN NUMBER');
    return new Map(rows.slice(1).map((r) => [String(r[iI] || '').trim(), String(r[iS] || '').trim()]).filter(([i, s]) => i && s));
  } catch { return new Map(); }
}

/**
 * The call for one holding. Pure (tested). `deep` = deep-analysis result; `weight` = % of portfolio.
 * Exits come first: a professional protects capital before looking for more upside.
 */
export function holdingCall({ deep, close, weight, pnlPct }) {
  const reasons = [], notes = [];
  const tx = deep?.technicals || {};
  const vetoes = deep?.vetoes || [];
  const trail = tx.chandelierStop;
  let call = 'HOLD';
  const severe = vetoes.filter((v) => /surveillance|red flag|Event risk|negative news|circuit band|Series/i.test(v));
  if (severe.length) { call = 'EXIT'; reasons.push(...severe); }
  if (trail != null && close < trail) { call = 'EXIT'; reasons.push(`Closed at ₹${close}, below its trailing stop ₹${trail} (22-day high − 3 ATR): the uptrend has broken.`); }
  if (call !== 'EXIT' && deep?.verdict?.stance === 'AVOID' && deep.verdict.score <= -0.3) { call = 'EXIT'; reasons.push(`The evidence is bearish (${deep.verdict.score} on a −1…+1 scale): ${deep.verdict.headline}.`); }
  if (call !== 'EXIT') {
    if (weight > 20) { call = 'TRIM'; reasons.push(`${r2(weight)}% of your portfolio in one stock: one bad result can hurt badly. Keep any single stock under 20%.`); }
    const dv = tx.divergence;
    if (dv && dv.bias < 0 && dv.barsAgo <= 15 && (deep?.price?.rsi ?? 0) >= 65) { call = 'TRIM'; reasons.push(`${dv.type} RSI divergence with RSI ${deep.price.rsi}: momentum is fading near the top. Book part of the profit.`); }
    if (call === 'HOLD' && deep?.verdict?.stance === 'BUY' && weight < 15) { call = 'ADD'; reasons.push(`Bullish with every check passed: add only if it trades above ₹${deep.swing.trigger}, at most ${deep.swing.qty} shares (keeps the added risk at ₹${Math.round(deep.swing.maxLoss)}).`); }
    if (call === 'HOLD') reasons.push(deep?.verdict ? `No exit signal. ${deep.verdict.headline}` : 'No exit signal.');
  }
  if (trail != null && call !== 'EXIT') notes.push(`Keep a stop-loss (or GTT) at ₹${trail}; raise it as the 22-day high rises, never lower it.`);
  for (const e of deep?.events || []) if (/result/i.test(`${e.purpose} ${e.desc}`)) notes.push(`Results board meeting on ${e.date}: expect a big move either way.`);
  for (const a of tx.corporateActions || []) notes.push(`${a.subject} (ex-date ${a.exDate}). ${a.note}`);
  if (pnlPct != null && pnlPct <= -20 && call === 'HOLD') notes.push(`Down ${Math.abs(r2(pnlPct))}% from your buy price. Hold only on the evidence, not to "get back to even".`);
  return { call, reasons, notes };
}

/** Review all holdings. `deepFn(symbol)` returns the deep analysis (cached by the caller). */
export async function reviewPortfolio(holdings, { results, deepFn, onProgress = () => {}, pauseMs = 800 }) {
  const rowBy = new Map(results.stocks.map((s) => [s.s, s]));
  const known = holdings.filter((h) => h.resolved);
  const priced = known.map((h) => { const row = rowBy.get(h.resolved); const close = row.ltp ?? row.close; return { ...h, row, close, value: close * h.qty }; });
  const total = priced.reduce((s, h) => s + h.value, 0);
  const items = [];
  for (let k = 0; k < priced.length; k++) {
    const h = priced[k];
    onProgress(k, priced.length, h.resolved);
    const deep = await deepFn(h.resolved).catch((e) => ({ error: e.message }));
    const cost = h.avg != null ? h.avg * h.qty : null;
    const pnl = cost != null ? h.value - cost : null, pnlPct = cost ? (pnl / cost) * 100 : null;
    const weight = total ? (h.value / total) * 100 : 0;
    const c = holdingCall({ deep: deep?.error ? null : deep, close: h.close, weight, pnlPct });
    items.push({
      symbol: h.resolved, name: h.row.n, sector: h.row.ind || 'Other', qty: h.qty, avg: r2(h.avg), close: r2(h.close), value: r2(h.value), pnl: r2(pnl), pnlPct: r2(pnlPct), weight: r2(weight),
      ...c, stance: deep?.verdict?.stance || null, score: deep?.verdict?.score ?? null, trailStop: deep?.technicals?.chandelierStop ?? null, deepError: deep?.error || null,
    });
    if (k < priced.length - 1) await new Promise((r) => setTimeout(r, pauseMs));
  }
  const sectors = {};
  for (const i of items) sectors[i.sector] = r2((sectors[i.sector] || 0) + i.weight);
  const warnings = [];
  for (const [s, w] of Object.entries(sectors)) if (w > 35) warnings.push(`${w}% of the portfolio is in ${s}: a sector-wide fall would hit most of it. Keep a sector under about 35%.`);
  if (items.length && items.length < 5) warnings.push(`Only ${items.length} stock${items.length > 1 ? 's' : ''}: one bad result moves the whole portfolio.`);
  const order = { EXIT: 0, TRIM: 1, ADD: 2, HOLD: 3 };
  items.sort((a, b) => order[a.call] - order[b.call] || b.weight - a.weight);
  const cost = items.reduce((s, i) => s + (i.avg != null ? i.avg * i.qty : 0), 0);
  return {
    reviewedAt: new Date().toISOString(), basis: results.plan?.lastComplete, items,
    unresolved: holdings.filter((h) => !h.resolved).map((h) => h.symbol || h.name || h.isin),
    totals: { value: r2(total), cost: r2(cost), pnl: r2(total - cost), pnlPct: cost ? r2(((total - cost) / cost) * 100) : null, holdings: items.length },
    sectors: Object.entries(sectors).sort((a, b) => b[1] - a[1]).map(([name, weight]) => ({ name, weight })), warnings,
    counts: items.reduce((m, i) => ((m[i.call] = (m[i.call] || 0) + 1), m), {}),
  };
}

export const PORTFOLIO_DIR = path.join(DATA_DIR, 'portfolio');
export const loadPortfolio = async () => ({ holdings: await readJson(path.join(PORTFOLIO_DIR, 'holdings.json')), review: await readJson(path.join(PORTFOLIO_DIR, 'review.json')) });
