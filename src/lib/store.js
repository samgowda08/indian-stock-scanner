// Disk cache for candles with incremental updates and corporate-action safety checks.
import path from 'node:path';
import { DATA_DIR, readJson, writeJson, istDate, istParts, daysBetween } from './util.js';
import { fetchChart } from './yahoo.js';

export class CandleStore {
  constructor(root = DATA_DIR) { this.root = path.join(root, 'candles'); }
  file(kind, symbol) { return path.join(this.root, kind, `s_${encodeURIComponent(symbol)}.json`); }
  async load(kind, symbol) {
    const j = await readJson(this.file(kind, symbol));
    if (!j || !Array.isArray(j.rows)) return null;
    return { meta: j.meta || {}, savedAt: j.savedAt, candles: j.rows.map((r) => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] })) };
  }
  async save(kind, symbol, candles, meta) {
    await writeJson(this.file(kind, symbol), {
      symbol, kind, savedAt: Date.now(), meta: meta || {},
      rows: candles.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]),
    });
  }
}

/**
 * Merge fresh candles into cached ones. Returns ok=false if overlapping (settled) bars disagree
 * by more than 1%, which signals a split/bonus re-basing; the caller then refetches full history.
 */
export function mergeCandles(old, fresh, keyFn) {
  if (!fresh.length) return { ok: true, candles: old };
  const freshKeys = new Map(fresh.map((b) => [keyFn(b), b]));
  let overlap = 0;
  for (let i = 0; i < old.length - 2; i++) { // skip the last 2 cached bars (may have been partial)
    const f = freshKeys.get(keyFn(old[i]));
    if (!f) continue;
    overlap++;
    if (Math.abs(f.c - old[i].c) / f.c > 0.01) return { ok: false, overlap };
  }
  const firstKey = keyFn(fresh[0]);
  const kept = old.filter((b) => keyFn(b) < firstKey);
  return { ok: true, overlap, candles: kept.concat(fresh) };
}

const dayKey = (b) => istDate(b.t);
const tKey = (b) => b.t;

/** Update daily candles: incremental when the cache is recent, full otherwise. */
export async function updateDaily(store, symbol, { years = 5, offline = false } = {}) {
  const cached = await store.load('d', symbol);
  if (offline) return cached ? { symbol, candles: cached.candles, meta: cached.meta, source: 'cache' } : { symbol, error: 'NO_CACHE' };
  const today = istParts().date;
  if (cached && cached.candles.length > 60) {
    const gap = daysBetween(istDate(cached.candles[cached.candles.length - 1].t), today);
    if (gap <= 60) {
      const r = await fetchChart(symbol, { range: gap <= 7 ? '1mo' : '6mo', interval: '1d' });
      if (r.error) return { symbol, candles: cached.candles, meta: cached.meta, error: r.error, stale: true };
      const m = mergeCandles(cached.candles, r.candles, dayKey);
      if (m.ok && m.overlap > 0) {
        await store.save('d', symbol, m.candles, r.meta);
        return { symbol, candles: m.candles, meta: r.meta, source: 'incremental' };
      }
    }
  }
  const r = await fetchChart(symbol, { range: `${years}y`, interval: '1d' });
  if (r.error) {
    if (cached) return { symbol, candles: cached.candles, meta: cached.meta, error: r.error, stale: true };
    return { symbol, error: r.error };
  }
  if (r.candles.length) await store.save('d', symbol, r.candles, r.meta);
  return { symbol, candles: r.candles, meta: r.meta, source: 'full' };
}

/** Update 5-minute candles. Yahoo serves only ~60 days, so the cache is the archive: it grows each
 * day up to `keepSessions` sessions (~2 years), giving the intraday evidence and Time Machine more history. */
export const KEEP_M5_SESSIONS = 500;
export async function updateIntraday(store, symbol, { keepSessions = KEEP_M5_SESSIONS, offline = false } = {}) {
  const cached = await store.load('m5', symbol);
  if (offline) return cached ? { symbol, candles: cached.candles, meta: cached.meta, source: 'cache' } : { symbol, error: 'NO_CACHE' };
  let candles = null, meta = null, source = 'full';
  if (cached && cached.candles.length) {
    const ageDays = (Date.now() / 1000 - cached.candles[cached.candles.length - 1].t) / 86400;
    if (ageDays < 20) {
      const r = await fetchChart(symbol, { range: ageDays < 4 ? '5d' : '1mo', interval: '5m' });
      if (r.error) return { symbol, candles: cached.candles, meta: cached.meta, error: r.error, stale: true };
      const m = mergeCandles(cached.candles, r.candles, tKey);
      if (m.ok && m.overlap > 0) { candles = m.candles; meta = r.meta; source = 'incremental'; }
    }
  }
  if (!candles) {
    const r = await fetchChart(symbol, { range: '60d', interval: '5m' });
    if (r.error) {
      if (cached) return { symbol, candles: cached.candles, meta: cached.meta, error: r.error, stale: true };
      return { symbol, error: r.error };
    }
    candles = r.candles; meta = r.meta;
    // keep the older archive when the fresh 60 days overlap it and agree (no split/bonus re-basing);
    // with no overlap a split could hide in the gap, so the old candles are dropped (safe side)
    if (cached?.candles?.length) {
      const m = mergeCandles(cached.candles, r.candles, tKey);
      if (m.ok && m.overlap > 0) { candles = m.candles; source = 'full+archive'; }
    }
  }
  const dates = [...new Set(candles.map(dayKey))];
  if (dates.length > keepSessions) {
    const minDate = dates[dates.length - keepSessions];
    candles = candles.filter((b) => dayKey(b) >= minDate);
  }
  if (candles.length) await store.save('m5', symbol, candles, meta);
  return { symbol, candles, meta, source };
}
