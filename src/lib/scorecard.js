// Live track record: every next-session prediction is frozen the first time it is made, then
// graded once that session's close is known. Nothing is edited after the fact.
import path from 'node:path';
import fsp from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { DATA_DIR, readJson, writeJson } from './util.js';
import { relativeLabels } from './ml.js';

const DIR = path.join(DATA_DIR, 'predictions');
const CACHE = path.join(DATA_DIR, 'results', 'scorecard.json');
const version = 'preopen-relative-v2';
const beforeOpen = (time, target) => time < Date.parse(target + 'T09:15:00+05:30');

/** Save predictions for a target session unless some were already saved for it. */
export async function recordPredictions({ target, ref, basis, horizon, items }) {
  if (!target || !ref || !items?.length) return false;
  const now = Date.now();
  if (!beforeOpen(now, target)) return false;
  const file = path.join(DIR, `${target}__${horizon}.json`);
  try { await fsp.access(file); return false; } catch (err) { if (err.code !== 'ENOENT') throw err; }
  await fsp.mkdir(DIR, { recursive: true });
  const tmp = file + '.' + randomUUID() + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify({ target, ref, basis, horizon, createdAt: new Date(now).toISOString(), items }), { flag: 'wx' });
  try {
    await fsp.link(tmp, file);
    return true;
  } catch (err) {
    if (err.code === 'EEXIST') return false;
    throw err;
  } finally { await fsp.unlink(tmp); }
}

export function gradeRanking(rows) {
  const labels = relativeLabels(rows.map(row => row.ret), new Uint8Array(rows.length), rows.length);
  const mean = (arr, fn) => arr.reduce((sum, r) => sum + fn(r), 0) / arr.length;
  let correct = 0, brier = 0;
  rows.forEach((r, i) => {
    if (Number(r.p >= 0.5) === labels[i]) correct++;
    brier += (r.p - labels[i]) ** 2;
  });
  const ranked = [...rows].sort((a, b) => b.p - a.p);
  const k = Math.min(10, Math.floor(rows.length / 3));
  return { n: rows.length, accuracy: correct / rows.length * 100, brier: brier / rows.length,
    top10RetPct: mean(ranked.slice(0, k), r => r.ret) * 100,
    bottom10RetPct: mean(ranked.slice(-k), r => r.ret) * 100, allRetPct: mean(rows, r => r.ret) * 100 };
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
    const j = await readJson(path.join(DIR, f));
    if (!j?.items || !beforeOpen(Date.parse(j.createdAt), j.target)) continue;
    if (j.target > lastComplete) { out.push({ key, target: j.target, horizon: j.horizon, pending: true, n: j.items.length }); continue; }
    if (cache[key]?.version === version) { out.push(cache[key]); continue; }
    const rows = [];
    for (const it of j.items) {
      const a = await closeOf(it.s, j.ref), b = await closeOf(it.s, j.target);
      if (a > 0 && b > 0 && Number.isFinite(it.p) && it.p >= 0 && it.p <= 1) rows.push({ p: it.p, ret: b / a - 1 });
    }
    if (rows.length < 10) continue;
    const summary = { version, key, target: j.target, ref: j.ref, horizon: j.horizon,
      frozen: j.items.length, ...gradeRanking(rows) };
    cache[key] = summary;
    changed = true;
    out.push(summary);
  }
  if (changed) await writeJson(CACHE, cache);
  return out.sort((a, b) => b.target.localeCompare(a.target) || a.horizon.localeCompare(b.horizon));
}
