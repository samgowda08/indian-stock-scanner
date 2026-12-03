import test from 'node:test';
import assert from 'node:assert/strict';
import { sma, ema, rsi, atr, trueRange, dmi, macd, bollinger, stdev, supertrend, highest, lowest, vwap, stochastic } from '../src/lib/indicators.js';
import { pivots } from '../src/lib/levels.js';
import { randomDaily } from './helpers.js';

const bars = randomDaily(400, 3);
const o = bars.map((b) => b.o), h = bars.map((b) => b.h), l = bars.map((b) => b.l), c = bars.map((b) => b.c), v = bars.map((b) => b.v);
const close = (a, b, eps = 1e-9) => {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) {
    if (Number.isNaN(b[i])) assert.ok(Number.isNaN(a[i]), `index ${i}: expected NaN, got ${a[i]}`);
    else assert.ok(Math.abs(a[i] - b[i]) <= eps * Math.max(1, Math.abs(b[i])), `index ${i}: ${a[i]} vs ${b[i]}`);
  }
};

// --- independent, naive reference implementations ---
const refSma = (x, n) => x.map((_, i) => (i < n - 1 ? NaN : x.slice(i - n + 1, i + 1).reduce((s, y) => s + y, 0) / n));
function refSmoothed(x, n, alpha) {
  const out = x.map(() => NaN);
  let prev = x.slice(0, n).reduce((s, y) => s + y, 0) / n;
  out[n - 1] = prev;
  for (let i = n; i < x.length; i++) { prev = alpha * x[i] + (1 - alpha) * prev; out[i] = prev; }
  return out;
}
function refRsi(x, n) {
  const out = x.map(() => NaN);
  const g = [], ls = [];
  for (let i = 1; i < x.length; i++) { const d = x[i] - x[i - 1]; g.push(Math.max(d, 0)); ls.push(Math.max(-d, 0)); }
  let ag = g.slice(0, n).reduce((s, y) => s + y, 0) / n, al = ls.slice(0, n).reduce((s, y) => s + y, 0) / n;
  out[n] = 100 - 100 / (1 + ag / al);
  for (let i = n + 1; i < x.length; i++) {
    ag = (ag * (n - 1) + g[i - 1]) / n; al = (al * (n - 1) + ls[i - 1]) / n;
    out[i] = 100 - 100 / (1 + ag / al);
  }
  return out;
}

test('SMA matches naive rolling mean', () => close(sma(c, 20), refSma(c, 20)));
test('EMA is SMA-seeded exponential smoothing', () => close(ema(c, 20), refSmoothed(c, 20, 2 / 21)));
test('RSI(14) matches Wilder definition', () => close(rsi(c, 14), refRsi(c, 14)));
test('RSI edge cases: rising -> 100, flat -> 50', () => {
  const up = Array.from({ length: 30 }, (_, i) => 100 + i);
  assert.equal(rsi(up, 14)[29], 100);
  const flat = Array.from({ length: 30 }, () => 100);
  assert.equal(rsi(flat, 14)[29], 50);
});
test('ATR is Wilder smoothing of true range', () => {
  const tr = c.map((_, i) => (i === 0 ? h[0] - l[0] : Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]))));
  close(trueRange(h, l, c), tr);
  close(atr(h, l, c, 14), refSmoothed(tr, 14, 1 / 14));
});
test('MACD line/signal/hist consistency', () => {
  const m = macd(c);
  const e12 = refSmoothed(c, 12, 2 / 13), e26 = refSmoothed(c, 26, 2 / 27);
  const line = c.map((_, i) => (i < 25 ? NaN : e12[i] - e26[i]));
  close(m.line, line);
  const sig = line.map(() => NaN);
  let prev = line.slice(25, 34).reduce((s, y) => s + y, 0) / 9;
  sig[33] = prev;
  for (let i = 34; i < line.length; i++) { prev = (2 / 10) * line[i] + (1 - 2 / 10) * prev; sig[i] = prev; }
  close(m.signal, sig);
  close(m.hist, line.map((x, i) => x - sig[i]));
});
test('Bollinger uses population stdev', () => {
  const bb = bollinger(c, 20, 2);
  const sd = c.map((_, i) => {
    if (i < 19) return NaN;
    const w = c.slice(i - 19, i + 1), m = w.reduce((s, y) => s + y, 0) / 20;
    return Math.sqrt(w.reduce((s, y) => s + (y - m) ** 2, 0) / 20);
  });
  close(stdev(c, 20), sd);
  close(bb.upper, refSma(c, 20).map((m, i) => m + 2 * sd[i]));
});
test('DMI/ADX follows TradingView ta.dmi', () => {
  const n = 14;
  const len = c.length;
  const tr = c.map(() => NaN), pdm = c.map(() => NaN), mdm = c.map(() => NaN);
  for (let i = 1; i < len; i++) {
    const up = h[i] - h[i - 1], dn = l[i - 1] - l[i];
    pdm[i] = up > dn && up > 0 ? up : 0; mdm[i] = dn > up && dn > 0 ? dn : 0;
    tr[i] = Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
  }
  const rmaFrom = (x, start) => {
    const out = x.map(() => NaN);
    let prev = x.slice(start, start + n).reduce((s, y) => s + y, 0) / n;
    out[start + n - 1] = prev;
    for (let i = start + n; i < len; i++) { prev = (x[i] + (n - 1) * prev) / n; out[i] = prev; }
    return out;
  };
  const str = rmaFrom(tr, 1), sp = rmaFrom(pdm, 1), sm = rmaFrom(mdm, 1);
  const pdi = str.map((s, i) => (100 * sp[i]) / s), mdi = str.map((s, i) => (100 * sm[i]) / s);
  const dx = pdi.map((p, i) => (100 * Math.abs(p - mdi[i])) / (p + mdi[i] || 1));
  const adx = rmaFrom(dx, n);
  const d = dmi(h, l, c, n);
  close(d.pdi, pdi, 1e-8); close(d.mdi, mdi, 1e-8); close(d.adx, adx, 1e-8);
});
test('Highest/lowest windows match naive scan', () => {
  close(highest(h, 20), h.map((_, i) => (i < 19 ? NaN : Math.max(...h.slice(i - 19, i + 1)))));
  close(lowest(l, 20), l.map((_, i) => (i < 19 ? NaN : Math.min(...l.slice(i - 19, i + 1)))));
  close(highest(h, 50, true), h.map((_, i) => Math.max(...h.slice(Math.max(0, i - 49), i + 1))));
});
test('Supertrend: bullish in steady uptrend, bearish in downtrend, line on correct side', () => {
  const N = 120;
  const up = Array.from({ length: N }, (_, i) => 100 + i);
  const st = supertrend(up.map((x) => x + 0.5), up.map((x) => x - 0.5), up, 10, 3);
  assert.equal(st.dir[N - 1], 1);
  assert.ok(st.line[N - 1] < up[N - 1]);
  const dn = Array.from({ length: N }, (_, i) => 300 - i);
  const sd = supertrend(dn.map((x) => x + 0.5), dn.map((x) => x - 0.5), dn, 10, 3);
  assert.equal(sd.dir[N - 1], -1);
  assert.ok(sd.line[N - 1] > dn[N - 1]);
  const s = supertrend(h, l, c, 10, 3);
  for (let i = 0; i < c.length; i++) {
    if (!s.dir[i]) continue;
    if (s.dir[i] === 1) assert.ok(s.line[i] <= Math.max(c[i], h[i]) + 1e-9);
    else assert.ok(s.line[i] >= Math.min(c[i], l[i]) - 1e-9);
  }
});
test('Stochastic stays within 0..100', () => {
  const s = stochastic(h, l, c);
  for (const x of s.k) if (Number.isFinite(x)) assert.ok(x >= 0 && x <= 100);
});
test('VWAP resets every session and equals hand calculation', () => {
  const H = [11, 12, 13, 21, 22], L = [9, 10, 11, 19, 20], C = [10, 11, 12, 20, 21], V = [100, 200, 300, 100, 100];
  const out = vwap(H, L, C, V, ['a', 'a', 'a', 'b', 'b']);
  assert.ok(Math.abs(out[2] - (10 * 100 + 11 * 200 + 12 * 300) / 600) < 1e-12);
  assert.ok(Math.abs(out[3] - 20) < 1e-12);
  assert.ok(Math.abs(out[4] - 20.5) < 1e-12);
});
test('Floor pivots and CPR', () => {
  const p = pivots(110, 90, 105);
  assert.ok(Math.abs(p.P - 101.6666666667) < 1e-9);
  assert.ok(Math.abs(p.R1 - (2 * p.P - 90)) < 1e-12);
  assert.ok(Math.abs(p.S1 - (2 * p.P - 110)) < 1e-12);
  assert.ok(p.TC >= p.BC);
  assert.ok(Math.abs((p.TC + p.BC) / 2 - ((100 + (2 * p.P - 100)) / 2)) < 1e-9);
});
