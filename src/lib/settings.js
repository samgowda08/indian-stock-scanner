// User settings: defaults in config/settings.default.json, overrides in DATA_DIR/settings.json.
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT, DATA_DIR, writeJson } from './util.js';
import { UNIVERSES } from './universe.js';

const USER_FILE = path.join(DATA_DIR, 'settings.json');

const LIMITS = {
  capital: [1000, 1e10], riskPerTradePct: [0.1, 5], swingCostPct: [0, 2], intradayCostPct: [0, 1],
  minPrice: [0, 100000], swingMinValueCr: [0, 1000], intradayMinValueCr: [0, 5000],
  intradayCount: [10, 400], historyYears: [3, 10], autoRefreshMin: [0, 60], concurrency: [1, 10], intradayLeverage: [1, 5],
  maxDailyLossInr: [0, 1e9], maxTradesPerDay: [1, 50],
};

function readDefaults() {
  return JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'config', 'settings.default.json'), 'utf8'));
}

export function loadSettings() {
  const defaults = readDefaults();
  let user = {};
  try { user = JSON.parse(fs.readFileSync(USER_FILE, 'utf8')); } catch { /* none yet */ }
  return sanitize({ ...defaults, ...user }, defaults);
}

function sanitize(s, defaults) {
  const out = { ...defaults };
  if (typeof s.universe === 'string' && UNIVERSES[s.universe]) out.universe = s.universe;
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
    const v = Number(s[k]);
    if (Number.isFinite(v)) out[k] = Math.min(hi, Math.max(lo, v));
  }
  if (typeof s.allowShort === 'boolean') out.allowShort = s.allowShort;
  else if (s.allowShort === 'true' || s.allowShort === 'false') out.allowShort = s.allowShort === 'true';
  if (typeof s.blockedSymbols === 'string') {
    out.blockedSymbols = [...new Set(s.blockedSymbols.toUpperCase().split(/[\s,]+/).filter((x) => /^[A-Z0-9&-]{1,20}$/.test(x)))].join(', ');
  }
  out.maxTradesPerDay = Math.round(out.maxTradesPerDay);
  out.intradayCount = Math.round(out.intradayCount);
  out.concurrency = Math.round(out.concurrency);
  out.historyYears = Math.round(out.historyYears);
  return out;
}

export async function saveSettings(patch) {
  const merged = sanitize({ ...loadSettings(), ...patch }, readDefaults());
  await writeJson(USER_FILE, merged, true);
  return merged;
}
