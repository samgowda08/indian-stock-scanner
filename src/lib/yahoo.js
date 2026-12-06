// Yahoo Finance chart API client (free, no key). NSE symbols use the ".NS" suffix.
// Handles retries, 429 back-off, Yahoo's null bars, and the null close on the latest daily bar.
import { istDate, istParts, isNum, sleep } from './util.js';
import { OPEN_MIN, CLOSE_MIN } from './calendar.js';

const HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export const toYahoo = (sym) => (sym.startsWith('^') || sym.includes('.') ? sym : `${sym}.NS`);

/** Concurrency + pacing limiter shared by all requests in this process. */
class Limiter {
  constructor(max = 6, gapMs = 70) {
    this.max = max; this.baseGap = gapMs; this.gap = gapMs;
    this.active = 0; this.queue = []; this.lastStart = 0; this.timer = null; this.calmUntil = 0;
  }
  acquire() { return new Promise((res) => { this.queue.push(res); this.pump(); }); }
  release() { this.active--; this.pump(); }
  penalize() { this.gap = Math.min(this.gap * 2, 3000); this.calmUntil = Date.now() + 30000; }
  relax() { if (Date.now() > this.calmUntil) this.gap = Math.max(this.baseGap, this.gap * 0.85); }
  pump() {
    if (this.timer) return;
    while (this.queue.length && this.active < this.max) {
      const wait = this.lastStart + this.gap - Date.now();
      if (wait > 0) { this.timer = setTimeout(() => { this.timer = null; this.pump(); }, wait); return; }
      this.active++; this.lastStart = Date.now();
      this.queue.shift()();
    }
  }
}
const limiter = new Limiter();
export const yahooStats = { requests: 0, retries: 0, failures: 0 };

const r4 = (x) => Math.round(x * 1e4) / 1e4;

/**
 * Fetch candles. opts: { range: '5y' | '60d' | ..., interval: '1d' | '5m' | ... }
 * Returns { symbol, meta, candles: [{t,o,h,l,c,v}] } or { symbol, error }.
 */
export async function fetchChart(symbol, { range = '1y', interval = '1d' } = {}) {
  const ysym = toYahoo(symbol);
  let lastErr = 'FETCH_FAILED';
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt > 0) yahooStats.retries++;
    await limiter.acquire();
    let res, text;
    try {
      yahooStats.requests++;
      const params = new URLSearchParams({ range, interval, includePrePost: 'false', events: 'div,split' });
      const url = `${HOSTS[attempt % HOSTS.length]}/v8/finance/chart/${encodeURIComponent(ysym)}?${params}`;
      res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*' },
        signal: AbortSignal.timeout(25000),
      });
      text = await res.text();
    } catch (e) {
      lastErr = e?.cause?.code || e?.message || String(e);
      limiter.release();
      await sleep(600 * 2 ** attempt);
      continue;
    }
    limiter.release();
    if (res.status === 429 || res.status >= 500) {
      lastErr = `HTTP ${res.status}`;
      limiter.penalize();
      await sleep(1200 * 2 ** attempt + Math.random() * 500);
      continue;
    }
    let json;
    try { json = JSON.parse(text); } catch { lastErr = `Bad response (HTTP ${res.status})`; await sleep(500 * 2 ** attempt); continue; }
    const result = json?.chart?.result?.[0];
    if (!result) {
      const err = json?.chart?.error;
      if (res.status === 404 || err?.code === 'Not Found') { yahooStats.failures++; return { symbol, error: 'NOT_FOUND' }; }
      lastErr = err?.description || `HTTP ${res.status}`;
      await sleep(500 * 2 ** attempt);
      continue;
    }
    limiter.relax();
    return normalize(symbol, result, interval);
  }
  yahooStats.failures++;
  return { symbol, error: lastErr };
}

export function normalize(symbol, r, interval, nowMs = Date.now()) {
  const meta = r.meta || {};
  const ts = r.timestamp || [];
  const q = r.indicators?.quote?.[0] || {};
  const daily = /^(1d|5d|1wk|1mo|3mo)$/.test(interval);
  const now = istParts(nowMs);
  const rows = [];
  for (let i = 0; i < ts.length; i++) {
    let o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i], v = q.volume?.[i];
    if (interval === '1d' && i === ts.length - 1 && isNum(meta.regularMarketPrice) && isNum(meta.regularMarketTime)
      && now.minutes >= OPEN_MIN && now.minutes < CLOSE_MIN && meta.regularMarketTime * 1000 <= nowMs
      && istDate(ts[i]) === now.date && istDate(meta.regularMarketTime) === now.date) {
      // The last trade can differ from the exchange close. It only marks today's forming candle.
      c = meta.regularMarketPrice;
      if (isNum(meta.regularMarketDayHigh)) h = isNum(h) ? Math.max(h, meta.regularMarketDayHigh) : meta.regularMarketDayHigh;
      if (isNum(meta.regularMarketDayLow)) l = isNum(l) ? Math.min(l, meta.regularMarketDayLow) : meta.regularMarketDayLow;
      if (isNum(meta.regularMarketVolume) && (!isNum(v) || meta.regularMarketVolume > v)) v = meta.regularMarketVolume;
      if (!isNum(o)) o = null;
    }
    if (!isNum(o) || !isNum(h) || !isNum(l) || !isNum(c) || o <= 0 || h <= 0 || l <= 0 || c <= 0) continue;
    h = Math.max(h, o, c);
    l = Math.min(l, o, c);
    rows.push({ t: ts[i], o: r4(o), h: r4(h), l: r4(l), c: r4(c), v: isNum(v) && v > 0 ? v : 0 });
  }
  rows.sort((a, b) => a.t - b.t);
  const candles = [];
  for (const row of rows) {
    const prev = candles[candles.length - 1];
    if (prev && (daily ? istDate(prev.t) === istDate(row.t) : prev.t === row.t)) candles[candles.length - 1] = row;
    else candles.push(row);
  }
  const ctp = meta.currentTradingPeriod?.regular;
  return {
    symbol,
    meta: {
      name: meta.longName || meta.shortName || symbol,
      price: isNum(meta.regularMarketPrice) ? meta.regularMarketPrice : null,
      priceTime: meta.regularMarketTime || null,
      prevClose: meta.chartPreviousClose ?? meta.previousClose ?? null,
      high52: meta.fiftyTwoWeekHigh ?? null,
      low52: meta.fiftyTwoWeekLow ?? null,
      sessionStart: ctp?.start ?? null,
      sessionEnd: ctp?.end ?? null,
    },
    candles,
  };
}
