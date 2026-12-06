// Paper outcomes reconstructed from candles. A separate observation records signals
// actually seen during their entry window. Preserve finalized sessions across rule changes.
import path from 'node:path';
import fsp from 'node:fs/promises';
import { DATA_DIR, readJson, writeJson } from './util.js';
import { paperAccounts } from './paper-account.js';

export const RULES_FROZEN_ON = '2026-12-03';
const DIR = path.join(DATA_DIR, 'journal', 'intraday');

export function mergeSession(prior, date, { trades, final, version, observed = [] }) {
  if (prior?.final) return prior;
  const key = t => [t.symbol,t.key,t.sigTime].join('|');
  const firstSeen = new Map((prior?.observations || []).map(t => [key(t),t]));
  for (const t of observed) if (!firstSeen.has(key(t))) firstSeen.set(key(t),t);
  for (const trade of trades) {
    const seen = firstSeen.get(key(trade));
    if (!seen || Number.isFinite(seen.netPct) || !trade.closed || !(trade.exit > 0 && seen.referencePrice > 0)) continue;
    const netPct = seen.side * (trade.exit / seen.referencePrice - 1) * 100 - seen.costPct;
    if (Number.isFinite(netPct)) firstSeen.set(key(trade), { ...seen, exit: trade.exit, exitTime: trade.exitTime, netPct });
  }
  return { date, version, final: !!final, updatedAt: new Date().toISOString(), trades, observations: [...firstSeen.values()] };
}
export async function saveSession(date, payload) {
  if (!date || date < RULES_FROZEN_ON) return false;
  const file = path.join(DIR, `${date}.json`);
  const prior = await readJson(file);
  if (prior?.final) return false;
  await writeJson(file, mergeSession(prior, date, payload));
  return true;
}

/** Per-session summaries of suggested trades (newest first) plus running totals. */
export async function journalSummary(limit = 60) {
  let files = [];
  try { files = (await fsp.readdir(DIR)).filter((f) => f.endsWith('.json')).sort(); } catch { return { days: [], totals: null, trials: [] }; }
  const days = [];
  const trialDays = [];
  for (const [i, f] of files.entries()) {
    const j = await readJson(path.join(DIR, f));
    if (!j?.trades) continue;
    if (j.observations?.length) trialDays.push({ date: j.date, observations: j.observations });
    if (i < files.length - limit) continue;
    const t = j.trades.filter((x) => x.suggested && x.pnlPct != null && x.closed);
    const wins = t.filter((x) => x.pnlPct > 0).length;
    days.push({
      date: j.date, final: j.final, trades: t.length, wins,
      netR: t.reduce((s, x) => s + (x.r || 0), 0), avgPct: t.length ? t.reduce((s, x) => s + x.pnlPct, 0) / t.length : null,
      best: t.length ? Math.max(...t.map((x) => x.pnlPct)) : null, worst: t.length ? Math.min(...t.map((x) => x.pnlPct)) : null,
      list: j.trades,
      observations: j.observations || [], version: j.version || 'legacy',
    });
  }
  const all = days.flatMap((d) => d.list.filter((x) => x.suggested && x.pnlPct != null && x.closed));
  const totals = all.length ? {
    trades: all.length, wins: all.filter((x) => x.pnlPct > 0).length,
    netR: all.reduce((s, x) => s + (x.r || 0), 0), avgPct: all.reduce((s, x) => s + x.pnlPct, 0) / all.length,
    sessions: days.length,
  } : null;
  return { days: days.reverse(), totals, trials: paperAccounts(trialDays) };
}
