// Live track record: every next-session prediction is frozen the first time it is made, then
// graded once that session's close is known. Nothing is edited after the fact.
import path from 'node:path';
import fsp from 'node:fs/promises';
import { DATA_DIR, readJson, writeJson } from './util.js';

const DIR = path.join(DATA_DIR, 'predictions');
const CACHE = path.join(DATA_DIR, 'results', 'scorecard.json');

/** Save predictions for a target session unless some were already saved for it. */
export async function recordPredictions({ target, ref, basis, horizon, items }) {
  if (!target || !ref || !items?.length) return false;
  const file = path.join(DIR, `${target}__${horizon}.json`);
  try { await fsp.access(file); return false; } catch { /* first time */ }
  await writeJson(file, { target, ref, basis, horizon, createdAt: new Date().toISOString(), items });
  return true;
}

/**
 * Grade all saved predictions whose target session has closed.
 * closeOf(symbol, date) returns that session's close (or undefined).
 */
export async function scorecard(closeOf, lastComplete) {
  let files = [];
  try { files = (await fsp.readdir(DIR)).filter((f) => f.endsWith('.json')); } catch { return []; }
  const cache = await readJson(CACHE, {});
  const out = [];
  let changed = false;
  for (const f of files) {
    const key = f.slice(0, -5);
    if (cache[key]) { out.push(cache[key]); continue; }
    const j = await readJson(path.join(DIR, f));
    if (!j?.items) continue;
    if (j.target > lastComplete) { out.push({ key, target: j.target, horizon: j.horizon, pending: true, n: j.items.length }); continue; }
    const rows = [];
    for (const it of j.items) {
      const a = closeOf(it.s, j.ref), b = closeOf(it.s, j.target);
      if (a > 0 && b > 0) rows.push({ p: it.p, ret: b / a - 1, up: b > a ? 1 : 0 });
    }
    if (rows.length < 10) continue;
    const avg = (arr) => arr.reduce((s, x) => s + x, 0) / (arr.length || 1);
    const acc = (arr) => avg(arr.map((r) => ((r.p >= 0.5 ? 1 : 0) === r.up ? 1 : 0))) * 100;
    const hc = rows.filter((r) => Math.abs(r.p - 0.5) >= 0.05);
    const sorted = [...rows].sort((a, b) => b.p - a.p);
    const k = Math.min(10, Math.floor(rows.length / 3));
    const summary = {
      key, target: j.target, ref: j.ref, horizon: j.horizon, n: rows.length,
      accuracy: acc(rows), upRate: avg(rows.map((r) => r.up)) * 100,
      highConf: { n: hc.length, accuracy: hc.length ? acc(hc) : null },
      top10RetPct: avg(sorted.slice(0, k).map((r) => r.ret)) * 100,
      bottom10RetPct: avg(sorted.slice(-k).map((r) => r.ret)) * 100,
      allRetPct: avg(rows.map((r) => r.ret)) * 100,
    };
    cache[key] = summary;
    changed = true;
    out.push(summary);
  }
  if (changed) await writeJson(CACHE, cache);
  return out.sort((a, b) => b.target.localeCompare(a.target) || a.horizon.localeCompare(b.horizon));
}
