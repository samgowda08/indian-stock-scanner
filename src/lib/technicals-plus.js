// Extra readings adapted from the nse-trading-skills packs (Bhala-Srinivash, Shubhamkumartrichy):
// RSI divergence (regular = reversal warning, hidden = trend continuation), Fibonacci levels of the
// last major swing, the Chandelier trailing stop, and NSE corporate actions (ex-dates).
// All pure functions on arrays except corporateActions(). Pivots are CONFIRMED only after `k` bars
// on each side, so nothing here peeks at the future.
import path from 'node:path';
import { DATA_DIR, readJson, writeJson } from './util.js';

const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);

/** Confirmed swing highs/lows: a bar higher (lower) than the k bars on each side. */
export function pivots(H, L, k = 3, from = 0) {
  const highs = [], lows = [];
  for (let i = Math.max(from, k); i < H.length - k; i++) {
    let hi = true, lo = true;
    for (let j = 1; j <= k; j++) {
      if (!(H[i] > H[i - j] && H[i] >= H[i + j])) hi = false;
      if (!(L[i] < L[i - j] && L[i] <= L[i + j])) lo = false;
    }
    if (hi) highs.push(i);
    if (lo) lows.push(i);
  }
  return { highs, lows };
}

/**
 * Compare the last two confirmed swing lows/highs (within `lookback` bars) with RSI at the same bars.
 * Returns the most recent divergence, or null.
 */
export function rsiDivergence(H, L, R, { lookback = 60, k = 3, minGapBars = 5 } = {}) {
  const n = H.length;
  const { highs, lows } = pivots(H, L, k, n - lookback);
  const found = [];
  const pair = (arr) => (arr.length >= 2 && arr[arr.length - 1] - arr[arr.length - 2] >= minGapBars ? [arr[arr.length - 2], arr[arr.length - 1]] : null);
  const pl = pair(lows), ph = pair(highs);
  if (pl) {
    const [a, b] = pl;
    if (L[b] < L[a] && R[b] > R[a]) found.push({ type: 'Bullish (regular)', meaning: 'Price made a lower low but RSI a higher low: selling pressure is fading. A possible bottom, but only after a confirming candle.', bias: 1, at: b, price: [r2(L[a]), r2(L[b])], rsi: [r2(R[a]), r2(R[b])] });
    if (L[b] > L[a] && R[b] < R[a]) found.push({ type: 'Bullish (hidden)', meaning: 'Higher low in price with a lower RSI low: a healthy pullback inside an uptrend.', bias: 1, at: b, price: [r2(L[a]), r2(L[b])], rsi: [r2(R[a]), r2(R[b])] });
  }
  if (ph) {
    const [a, b] = ph;
    if (H[b] > H[a] && R[b] < R[a]) found.push({ type: 'Bearish (regular)', meaning: 'Price made a higher high but RSI a lower high: buying pressure is fading. An early warning to tighten stops or book part.', bias: -1, at: b, price: [r2(H[a]), r2(H[b])], rsi: [r2(R[a]), r2(R[b])] });
    if (H[b] < H[a] && R[b] > R[a]) found.push({ type: 'Bearish (hidden)', meaning: 'Lower high in price with a higher RSI high: a rally inside a downtrend.', bias: -1, at: b, price: [r2(H[a]), r2(H[b])], rsi: [r2(R[a]), r2(R[b])] });
  }
  if (!found.length) return null;
  const d = found.sort((x, y) => y.at - x.at)[0];
  return { ...d, barsAgo: n - 1 - d.at };
}

/** Fibonacci retracements of the largest swing in the last `lookback` bars, and where price sits. */
export function fibLevels(H, L, C, { lookback = 120 } = {}) {
  const n = C.length, s = Math.max(0, n - lookback);
  let hiI = s, loI = s;
  for (let i = s; i < n; i++) { if (H[i] > H[hiI]) hiI = i; if (L[i] < L[loI]) loI = i; }
  const hi = H[hiI], lo = L[loI], diff = hi - lo;
  if (!(diff > 0)) return null;
  const up = loI < hiI; // the swing went up (low first): retracements are measured down from the high
  const lvl = (p) => r2(up ? hi - diff * p : lo + diff * p);
  const levels = { '23.6%': lvl(0.236), '38.2%': lvl(0.382), '50%': lvl(0.5), '61.8%': lvl(0.618), '78.6%': lvl(0.786) };
  const c = C[n - 1];
  const retraced = up ? (hi - c) / diff : (c - lo) / diff;
  const move = up ? 'rise' : 'fall';
  const zone = retraced < 0.236 ? `barely retraced: the ${move} is intact` : retraced < 0.382 ? `shallow retracement (23.6–38.2%): the ${move} looks strong` : retraced < 0.5 ? `normal retracement (38.2–50%)`
    : retraced < 0.618 ? `deep retracement (50–61.8%)` : retraced < 0.786 ? `very deep (61.8–78.6%): last stand for the ${move}` : `beyond 78.6%: the ${move} has most likely ended`;
  return { direction: up ? 'up' : 'down', swingHigh: r2(hi), swingLow: r2(lo), retracedPct: r2(retraced * 100), zone, levels,
    extension: up ? { '127.2%': r2(lo + diff * 1.272), '161.8%': r2(lo + diff * 1.618) } : { '127.2%': r2(hi - diff * 1.272), '161.8%': r2(hi - diff * 1.618) } };
}

/** Chandelier exit for a long: highest high of `n` bars minus `mult` × ATR (trailing-stops skill). */
export function chandelier(H, A, { n = 22, mult = 3 } = {}) {
  const i = H.length - 1;
  if (i < n || !(A[i] > 0)) return null;
  return r2(Math.max(...H.slice(i - n + 1, i + 1)) - mult * A[i]);
}

// ---- NSE corporate actions (dividends, bonus, split, buyback, rights) with ex-dates
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const MON = { JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06', JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12' };
export const exDay = (s) => { const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(String(s || '').trim()); return m && MON[m[2].toUpperCase()] ? `${m[3]}-${MON[m[2].toUpperCase()]}-${m[1].padStart(2, '0')}` : null; };
const nseDate = (iso) => iso.split('-').reverse().join('-');

/** Classify an action; price-changing ones (bonus/split/demerger/rights) cancel or distort stop orders. */
export function classifyAction(subject) {
  const s = String(subject || '').toLowerCase();
  if (/bonus|split|sub-?division|consolidation|demerger|scheme of arrangement|rights/.test(s)) return { kind: 'price-adjusting', note: 'Changes the share price/quantity: brokers usually cancel GTT and stop-loss orders. Re-place your stop after the ex-date.' };
  if (/buy ?back/.test(s)) return { kind: 'buyback', note: 'Buyback: can support the price around the record date.' };
  if (/dividend|interest/.test(s)) return { kind: 'dividend', note: 'The price drops by about the dividend on the ex-date (not a loss: you receive it if you hold before the ex-date).' };
  return { kind: 'other', note: '' };
}

/** Upcoming corporate actions for all NSE stocks (next `days`), cached 6 h. Never throws. */
export async function corporateActions({ days = 45, offline = false, nowMs = Date.now(), request = fetch } = {}) {
  const file = path.join(DATA_DIR, 'nse', 'corp-actions.json');
  const cached = await readJson(file);
  if (cached && (offline || nowMs - cached.fetchedAt < 6 * 3600e3)) return cached;
  if (offline) return cached;
  try {
    const from = new Date(nowMs - 2 * 864e5).toISOString().slice(0, 10), to = new Date(nowMs + days * 864e5).toISOString().slice(0, 10);
    const url = `https://www.nseindia.com/api/corporates-corporateActions?index=equities&from_date=${nseDate(from)}&to_date=${nseDate(to)}`;
    const res = await request(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    const rows = (Array.isArray(raw) ? raw : raw?.data || []).map((r) => ({ symbol: r.symbol, company: r.comp, subject: r.subject, exDate: exDay(r.exDate), recordDate: exDay(r.recDate), ...classifyAction(r.subject) }))
      .filter((r) => r.symbol && r.exDate);
    const out = { fetchedAt: nowMs, actions: rows };
    await writeJson(file, out);
    return out;
  } catch {
    return cached;
  }
}
