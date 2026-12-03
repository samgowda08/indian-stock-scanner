// Live forward-test journal of the intraday trade suggestions. The rules were frozen on
// 2026-12-03, so every session from that date on is genuinely out-of-sample. A session's file is
// rewritten during the day (trades are deterministic from completed candles) and is final once
// the session is over.
import path from 'node:path';
import fsp from 'node:fs/promises';
import { DATA_DIR, readJson, writeJson } from './util.js';

export const RULES_FROZEN_ON = '2026-12-03';
const DIR = path.join(DATA_DIR, 'journal', 'intraday');

export async function saveSession(date, { trades, final }) {
  if (!date || date < RULES_FROZEN_ON) return false;
  await writeJson(path.join(DIR, `${date}.json`), { date, final: !!final, updatedAt: new Date().toISOString(), trades });
  return true;
}

/** Per-session summaries of suggested trades (newest first) plus running totals. */
export async function journalSummary(limit = 60) {
  let files = [];
  try { files = (await fsp.readdir(DIR)).filter((f) => f.endsWith('.json')).sort().slice(-limit); } catch { return { days: [], totals: null }; }
  const days = [];
  for (const f of files) {
    const j = await readJson(path.join(DIR, f));
    if (!j?.trades) continue;
    const t = j.trades.filter((x) => x.suggested && x.pnlPct != null && x.closed);
    const wins = t.filter((x) => x.pnlPct > 0).length;
    days.push({
      date: j.date, final: j.final, trades: t.length, wins,
      netR: t.reduce((s, x) => s + (x.r || 0), 0), avgPct: t.length ? t.reduce((s, x) => s + x.pnlPct, 0) / t.length : null,
      best: t.length ? Math.max(...t.map((x) => x.pnlPct)) : null, worst: t.length ? Math.min(...t.map((x) => x.pnlPct)) : null,
      list: j.trades,
    });
  }
  const all = days.flatMap((d) => d.list.filter((x) => x.suggested && x.pnlPct != null && x.closed));
  const totals = all.length ? {
    trades: all.length, wins: all.filter((x) => x.pnlPct > 0).length,
    netR: all.reduce((s, x) => s + (x.r || 0), 0), avgPct: all.reduce((s, x) => s + x.pnlPct, 0) / all.length,
    sessions: days.length,
  } : null;
  return { days: days.reverse(), totals };
}
