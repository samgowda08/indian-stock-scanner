// Shared helpers: IST time handling, math, file IO, concurrency.
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Cache lives outside OneDrive by default (OneDrive locks files while syncing).
export const DATA_DIR = process.env.ISS_DATA_DIR
  || (process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'IndiaStockScanner')
    : path.join(os.homedir(), '.india-stock-scanner'));

// ---------- IST time (India has no DST, so a fixed +05:30 offset is exact) ----------
export const IST_OFFSET_SEC = 19800;

/** Wall-clock parts of a unix-ms instant in IST. */
export function istParts(ms = Date.now()) {
  const d = new Date(ms + IST_OFFSET_SEC * 1000);
  return {
    date: d.toISOString().slice(0, 10),
    hh: d.getUTCHours(),
    mm: d.getUTCMinutes(),
    ss: d.getUTCSeconds(),
    dow: d.getUTCDay(),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    iso: d.toISOString().slice(0, 19).replace('T', ' '),
  };
}
/** IST calendar date (YYYY-MM-DD) of a unix-seconds timestamp. */
export function istDate(unixSec) {
  return new Date((unixSec + IST_OFFSET_SEC) * 1000).toISOString().slice(0, 10);
}
/** Minutes since IST midnight of a unix-seconds timestamp. */
export function istMinutes(unixSec) {
  const s = (unixSec + IST_OFFSET_SEC) % 86400;
  return Math.floor((s < 0 ? s + 86400 : s) / 60);
}
export function istHHMM(unixSec) {
  const m = istMinutes(unixSec);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
/** Unix seconds for an IST date + minutes-after-midnight. */
export function istToUnix(dateStr, minutes = 0) {
  return Date.parse(dateStr + 'T00:00:00Z') / 1000 - IST_OFFSET_SEC + minutes * 60;
}
export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function dayOfWeek(dateStr) { return new Date(dateStr + 'T00:00:00Z').getUTCDay(); }
export function daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function prettyDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr + 'T00:00:00Z');
  return `${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

// ---------- math ----------
export const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export function round(x, dp = 2) {
  if (!isNum(x)) return null;
  const f = 10 ** dp;
  return Math.round(x * f) / f;
}
export function mean(a) {
  let s = 0, n = 0;
  for (const x of a) if (isNum(x)) { s += x; n++; }
  return n ? s / n : NaN;
}
export function std(a) {
  const m = mean(a);
  let s = 0, n = 0;
  for (const x of a) if (isNum(x)) { s += (x - m) ** 2; n++; }
  return n > 1 ? Math.sqrt(s / (n - 1)) : NaN;
}
export function quantile(sortedAsc, q) {
  if (!sortedAsc.length) return NaN;
  const pos = (sortedAsc.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
}
export function last(a, k = 1) { return a[a.length - k]; }

// ---------- async ----------
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run fn over items with at most `limit` concurrent calls. Preserves order of results. */
export async function mapPool(items, limit, fn, onProgress) {
  const results = new Array(items.length);
  let next = 0, done = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      try { results[i] = await fn(items[i], i); }
      catch (e) { results[i] = { error: e?.message || String(e) }; }
      done++;
      if (onProgress) onProgress(done, items.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// ---------- files ----------
export async function readJson(file, fallback = null) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); }
  catch { return fallback; }
}
/** Write JSON atomically (tmp + rename) with retries for transient Windows file locks. */
export async function writeJson(file, obj, pretty = false) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await fsp.writeFile(tmp, pretty ? JSON.stringify(obj, null, 2) : JSON.stringify(obj));
  for (let attempt = 0; ; attempt++) {
    try { await fsp.rename(tmp, file); return; }
    catch (e) {
      if (attempt >= 6) { await fsp.rm(tmp, { force: true }); throw e; }
      await sleep(150 * (attempt + 1));
    }
  }
}

export function log(...args) {
  const t = istParts().iso;
  console.log(`[${t} IST]`, ...args);
}
