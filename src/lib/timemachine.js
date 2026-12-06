// Time Machine (adapted from the day-trader-skill pack for NSE and this app's exit rule).
// Before risking money on an intraday idea, replay the rest of the session many times, each
// 5-minute candle drawn at random from the SAME stock's candles at the same time of day over its
// previous sessions, and report the honest odds. Simulation, not prediction: the future can do
// things the last ~60 sessions never did (results, news, circuit limits).
//
// Exit rule simulated = the app's tested rule: stop-loss, otherwise square off at 15:15.
// A candle that touches the stop is counted as stopped even if it also reached an objective.

import { istDate, istMinutes } from './util.js';

export const SEED = 19, REPLAYS = 10000, WINDOW = 2, FLAT_MIN = 15 * 60 + 15;
const MIN_SESSIONS = 20, MIN_SLOT = 20, MIN_BARS = 70; // NSE: 75 five-minute candles a full session

/** Small, fast, seedable PRNG (mulberry32): same seed → same numbers on any machine. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Candle shapes by time of day from complete sessions BEFORE `beforeDate` (never the day itself). */
export const MAX_POOL_SESSIONS = 120; // ~6 months: enough candles, still the stock's current behaviour
export function buildPool(prep, beforeDate, maxSessions = MAX_POOL_SESSIONS) {
  const { X, sessions } = prep;
  const pool = new Map();
  let used = 0;
  const full = sessions.filter((s) => s.date < beforeDate && s.end - s.start + 1 >= MIN_BARS).slice(-maxSessions);
  for (const s of full) {
    used++;
    for (let i = s.start + 1; i <= s.end; i++) {
      const pc = X.c[i - 1];
      if (!(pc > 0)) continue;
      const m = X.mi[i];
      if (!pool.has(m)) pool.set(m, []);
      pool.get(m).push([X.o[i] / pc, X.h[i] / pc, X.l[i] / pc, X.c[i] / pc]);
    }
  }
  return { pool, sessions: used };
}

function candidates(pool, m, window) {
  const out = [];
  for (let k = -window; k <= window; k++) { const arr = pool.get(m + 5 * k); if (arr) out.push(...arr); }
  return out;
}

const pct = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];

/**
 * Replay one intraday trade. entryMin = IST minute of the candle whose OPEN is the entry.
 * Returns null (with a reason) when there is not enough clean history to be fair.
 */
export function replay({ prep, date, entryMin, side, entry, stop, costPct = 0.15, replays = REPLAYS, seed = SEED, window = WINDOW, flatMin = FLAT_MIN, withSamples = false }) {
  const risk = side * (entry - stop);
  if (!(risk > 0) || !(entry > 0)) return { error: 'The stop is on the wrong side of the entry.' };
  if (entryMin >= flatMin) return { error: 'The entry is after the 15:15 square-off.' };
  const { pool, sessions } = buildPool(prep, date);
  if (sessions < MIN_SESSIONS) return { error: `Only ${sessions} full past sessions (needs ${MIN_SESSIONS}).` };
  const slots = [];
  for (let m = entryMin; m < flatMin; m += 5) {
    const c = candidates(pool, m, window);
    if (c.length < MIN_SLOT) return { error: `Too few past candles near ${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}.` };
    slots.push(c);
  }
  const cost = costPct / 100;
  const rand = rng(seed);
  const t1 = entry + side * risk, t2 = entry + 2 * side * risk;
  let stopped = 0, hit1 = 0, hit2 = 0, green = 0, sumR = 0;
  const exits = new Float64Array(replays), rs = new Float64Array(replays);
  for (let r = 0; r < replays; r++) {
    let fav = entry, exit = null, prev = entry;
    for (let k = 0; k < slots.length; k++) {
      const [oR, hR, lR, cR] = slots[k][Math.floor(rand() * slots[k].length)];
      // entry candle: we buy/sell at its open, so scale its shape to the open; later candles to the prior close
      const base = k === 0 ? entry / oR : prev;
      const o = k === 0 ? entry : base * oR, h = base * hR, l = base * lR, c = base * cR;
      if (k > 0 && side * (o - stop) <= 0) { exit = o; break; }          // gapped through the stop
      if (side === 1 ? l <= stop : h >= stop) { exit = stop; break; }      // stop first, conservatively
      fav = side === 1 ? Math.max(fav, h) : Math.min(fav, l);
      prev = c;
    }
    const stoppedNow = exit !== null;
    if (!stoppedNow) exit = prev;                                         // square off at 15:15 ≈ prior close
    if (stoppedNow) stopped++;
    if (side * (fav - t1) >= 0) hit1++;
    if (side * (fav - t2) >= 0) hit2++;
    const R = (side * (exit - entry) - cost * entry) / risk;
    if (R > 0) green++;
    sumR += R;
    exits[r] = exit; rs[r] = R;
  }
  const sortedExit = Array.from(exits).sort((a, b) => a - b);
  const avgR = sumR / replays;
  const p = (x) => Math.round((x / replays) * 1000) / 10;
  const out = {
    replays, seed, sessions, window, entryMin, flatMin,
    stopFirst: p(stopped), reach1R: p(hit1), reach2R: p(hit2), green: p(green),
    avgR: Math.round(avgR * 1000) / 1000,
    close: { p5: round2(pct(sortedExit, 0.05)), median: round2(pct(sortedExit, 0.5)), p95: round2(pct(sortedExit, 0.95)) },
    verdict: verdictFor(avgR),
  };
  if (withSamples) Object.defineProperty(out, 'samples', { value: rs, enumerable: false }); // R of every replay, not serialised
  return out;
}
const round2 = (x) => Math.round(x * 100) / 100;

/** One honest line from the average R of the tested rule (after costs). */
export function verdictFor(avgR) {
  const a = Math.abs(avgR);
  if (a < 0.05) return 'Close to a coin flip';
  const dir = avgR > 0 ? 'a gain' : 'a loss';
  return a < 0.15 ? `Leans toward ${dir}` : `Strongly toward ${dir}`;
}

/** What actually happened every past time this rule fired on this stock (from the backtest). */
export function ruleHistory(trades = []) {
  if (!trades.length) return { n: 0 };
  const n = trades.length;
  return {
    n, wins: trades.filter((t) => t.r > 0).length, stops: trades.filter((t) => t.reason === 'stop').length,
    avgR: Math.round((trades.reduce((s, t) => s + t.r, 0) / n) * 1000) / 1000,
  };
}

/** Only what the Time Machine needs from 5-minute candles (no indicators). */
export function lightPrep(candles) {
  const X = { o: [], h: [], l: [], c: [], mi: [] };
  const sessions = [];
  candles.forEach((b, i) => {
    X.o.push(b.o); X.h.push(b.h); X.l.push(b.l); X.c.push(b.c); X.mi.push(istMinutes(b.t));
    const d = istDate(b.t);
    if (!sessions.length || sessions[sessions.length - 1].date !== d) sessions.push({ date: d, start: i, end: i });
    else sessions[sessions.length - 1].end = i;
  });
  return { X, sessions };
}

/**
 * "Last capital" stress test: take N trades in a row, each drawn from the replayed outcomes, risking
 * riskPct of the CURRENT capital each time (compounding). How bad can a normal run of luck get?
 */
export function stressRun(samples, { riskPct = 1, trades = 20, runs = 5000, seed = SEED } = {}) {
  if (!samples?.length) return null;
  const rand = rng(seed + 1);
  const ends = new Float64Array(runs);
  let dd10 = 0, dd20 = 0, streak4 = 0;
  for (let k = 0; k < runs; k++) {
    let cap = 1, peak = 1, maxDd = 0, streak = 0, longest = 0;
    for (let t = 0; t < trades; t++) {
      const R = samples[Math.floor(rand() * samples.length)];
      cap *= 1 + (riskPct / 100) * R;
      peak = Math.max(peak, cap);
      maxDd = Math.max(maxDd, 1 - cap / peak);
      streak = R < 0 ? streak + 1 : 0;
      longest = Math.max(longest, streak);
    }
    ends[k] = cap;
    if (maxDd >= 0.1) dd10++;
    if (maxDd >= 0.2) dd20++;
    if (longest >= 4) streak4++;
  }
  const sorted = Array.from(ends).sort((a, b) => a - b);
  const p = (x) => Math.round((x / runs) * 1000) / 10;
  const chg = (q) => Math.round((pct(sorted, q) - 1) * 1000) / 10;
  return { trades, runs, riskPct, medianPct: chg(0.5), worst5Pct: chg(0.05), best5Pct: chg(0.95), dd10: p(dd10), dd20: p(dd20), streak4: p(streak4) };
}

/**
 * Swing Time Machine: hold for `hold` trading days with the initial stop, each day drawn at random
 * from this stock's own daily candles (shape relative to the previous close) over its last
 * `lookback` sessions before `beforeDate`. Exit = stop (checked first, gaps exit at the open) or the
 * close of the last day. The real swing exit trails a Supertrend, which this does not simulate,
 * so treat it as a check on volatility vs stop width and drift, not as the strategy's record.
 */
export function replayDays({ candles, beforeDate, side = 1, entry, stop, hold = 20, costPct = 0.35, replays = REPLAYS, seed = SEED, lookback = 500 }) {
  const risk = side * (entry - stop);
  if (!(risk > 0) || !(entry > 0)) return { error: 'The stop is on the wrong side of the entry.' };
  const past = candles.filter((b) => istDate(b.t) < beforeDate).slice(-(lookback + 1));
  const shapes = [];
  for (let i = 1; i < past.length; i++) {
    const pc = past[i - 1].c;
    if (pc > 0 && past[i].o > 0) shapes.push([past[i].o / pc, past[i].h / pc, past[i].l / pc, past[i].c / pc]);
  }
  if (shapes.length < 120) return { error: `Only ${shapes.length} past daily candles (needs 120).` };
  const cost = costPct / 100;
  const rand = rng(seed);
  const t1 = entry + side * risk, t2 = entry + 2 * side * risk;
  let stopped = 0, hit1 = 0, hit2 = 0, green = 0, sumR = 0;
  const exits = new Float64Array(replays);
  for (let r = 0; r < replays; r++) {
    let fav = entry, exit = null, prev = entry;
    for (let k = 0; k < hold; k++) {
      const [oR, hR, lR, cR] = shapes[Math.floor(rand() * shapes.length)];
      const base = k === 0 ? entry / oR : prev;
      const o = k === 0 ? entry : base * oR, h = base * hR, l = base * lR, c = base * cR;
      if (k > 0 && side * (o - stop) <= 0) { exit = o; break; }
      if (side === 1 ? l <= stop : h >= stop) { exit = stop; break; }
      fav = side === 1 ? Math.max(fav, h) : Math.min(fav, l);
      prev = c;
    }
    const wasStopped = exit !== null;
    if (!wasStopped) exit = prev;
    if (wasStopped) stopped++;
    if (side * (fav - t1) >= 0) hit1++;
    if (side * (fav - t2) >= 0) hit2++;
    const R = (side * (exit - entry) - cost * entry) / risk;
    if (R > 0) green++;
    sumR += R;
    exits[r] = exit;
  }
  const sorted = Array.from(exits).sort((a, b) => a - b);
  const avgR = sumR / replays;
  const p = (x) => Math.round((x / replays) * 1000) / 10;
  return {
    replays, seed, days: hold, sessions: shapes.length,
    stopFirst: p(stopped), reach1R: p(hit1), reach2R: p(hit2), green: p(green),
    avgR: Math.round(avgR * 1000) / 1000,
    close: { p5: round2(pct(sorted, 0.05)), median: round2(pct(sorted, 0.5)), p95: round2(pct(sorted, 0.95)) },
    verdict: verdictFor(avgR),
  };
}
