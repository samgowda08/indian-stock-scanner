// Track record of the Orders page, and the R&D lab's pass/fail logic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { settleSwing, settleIntraday, trackSummary } from '../src/lib/order-track.js';
import { evaluate, runOne, prepare, STRATEGIES } from '../src/lib/research-lab.js';
import { randomDaily } from './helpers.js';
import { istToUnix } from '../src/lib/util.js';

const day = (date, o, h, l, c) => ({ t: istToUnix(date, 9 * 60 + 15), o, h, l, c, v: 1000 });
// 25 flat days so the 20-day EMA is ~100, then the order session
const base = Array.from({ length: 25 }, (_, k) => day(`2026-11-${String(k + 1).padStart(2, '0')}`, 100, 101, 99, 100));
const order = { session: '2026-12-01', entry: 102, stop: 98, target: 110, qty: 10, costPct: 0.35 };

test('track: swing orders fill only through the trigger, never on a gap above it', () => {
  assert.equal(settleSwing(order, [...base, day('2026-12-01', 103, 105, 102.5, 104)]).status, 'not filled'); // opened above
  assert.equal(settleSwing(order, [...base, day('2026-12-01', 100, 101.5, 99, 101)]).reason, 'Never reached the trigger');
  assert.equal(settleSwing(order, base).status, 'waiting');
  const stopFillDay = settleSwing(order, [...base, day('2026-12-01', 100, 102.5, 97, 98)]);
  assert.equal(stopFillDay.reason, 'Stop-loss (fill day)');
  assert.equal(stopFillDay.exit, 98);
  assert.ok(stopFillDay.r < -1);          // −1R plus costs
});

test('track: target, gap through the stop and the time exit', () => {
  const win = settleSwing(order, [...base, day('2026-12-01', 101, 103, 100.5, 102.5), day('2026-12-02', 103, 111, 102, 110)]);
  assert.equal(win.reason, 'Target (2R)');
  assert.equal(win.exit, 110);
  assert.equal(win.pnl, Math.round(((110 - 102) - 0.0035 * 102) * 10 * 100) / 100);
  const gap = settleSwing(order, [...base, day('2026-12-01', 101, 103, 100.5, 102.5), day('2026-12-02', 96, 97, 95, 96)]);
  assert.equal(gap.reason, 'Gap below the stop-loss');
  assert.equal(gap.exit, 96);
  const flat = [...base, day('2026-12-01', 101, 102.5, 100.5, 102.2)];
  for (let k = 2; k <= 16; k++) flat.push(day(`2026-12-${String(k).padStart(2, '0')}`, 102.2, 103, 101, 102.4));
  assert.equal(settleSwing(order, flat).reason, 'Time exit (day 15)');
});

test('track: intraday orders, stop first, square-off at 15:15', () => {
  const rec = { session: '2026-12-01', recordedAt: new Date(istToUnix('2026-12-01', 10 * 60) * 1000).toISOString(), side: 1, entry: 101, stop: 99, qty: 10, costPct: 0.15 };
  const bar = (m, o, h, l, c) => ({ t: istToUnix('2026-12-01', m), o, h, l, c, v: 1 });
  const bars = [bar(600, 100.5, 101, 100, 100.8), bar(605, 100.8, 102, 100.6, 101.5)];
  for (let m = 610; m <= 15 * 60 + 10; m += 5) bars.push(bar(m, 101.5, 102, 101, 101.8));
  const r = settleIntraday(rec, bars);
  assert.equal(r.reason, 'Square-off 15:15');
  assert.equal(r.fill, 100.5);
  assert.equal(settleIntraday(rec, [bar(600, 101.5, 102, 101, 101.8)]).status, 'not filled'); // beyond the limit
  assert.equal(settleIntraday(rec, [bar(600, 100.5, 101, 98, 98.5)]).reason, 'Stop-loss');
});

test('track: summary and the "proven" bar', () => {
  const closed = (r, pnl, d) => ({ status: 'closed', r, pnl, exitDate: d, recordedAt: '2026-10-01T00:00:00Z', fill: 1 });
  const few = trackSummary([closed(1, 100, '2026-11-01'), closed(-1, -50, '2026-11-02')]);
  assert.equal(few.ready, false);
  assert.match(few.verdict, /2 of at least 30/);
  const many = trackSummary(Array.from({ length: 40 }, (_, k) => closed(k % 3 ? 1 : -1, k % 3 ? 100 : -100, `2026-11-${String(1 + (k % 28)).padStart(2, '0')}`)));
  assert.equal(many.ready, true);
  assert.ok(many.pf > 1.2 && many.avgR > 0);
});

test('lab: a strategy must pass every test, including beating random entries', () => {
  const mk = (n, r, t0, sym = 'S') => Array.from({ length: n }, (_, k) => ({ r, retPct: r * 3, bars: 10, entryT: t0 + k * 86400, symbol: `${sym}${k % 50}` }));
  const T = (y) => Date.parse(`${y}-01-01`) / 1000;
  const opts = { splitT: T(2025), recentT: T(2025) + 120 * 86400 }; // the later trades run into this window
  const noisy = (n, mean, t0) => mk(n, 0, t0).map((x, k) => ({ ...x, r: mean + (k % 2 ? 1 : -1), retPct: (mean + (k % 2 ? 1 : -1)) * 3 }));
  const good = [...noisy(300, 0.4, T(2022)), ...noisy(300, 0.4, T(2025))];
  const ctrl = noisy(300, 0, T(2025));
  const ok = evaluate(good, ctrl, opts);
  assert.equal(ok.pass, true, ok.reasons.join('; '));
  const drift = evaluate(good, noisy(300, 0.4, T(2025)), opts);   // random entries do just as well
  assert.equal(drift.pass, false);
  assert.match(drift.reasons.join(' '), /beats random entries/);
  const overfit = evaluate([...noisy(300, 0.5, T(2022)), ...noisy(300, -0.1, T(2025))], ctrl, opts);
  assert.equal(overfit.pass, false);                               // great before, fails out-of-sample
});

test('lab: strategies run deterministically on synthetic data', () => {
  const P = prepare(randomDaily(700, 5));
  for (const s of STRATEGIES) {
    const a = runOne(s, P, { costPct: 0.35 }), b = runOne(s, P, { costPct: 0.35 });
    assert.deepEqual(a.real.map((x) => x.r), b.real.map((x) => x.r));
    for (const tr of a.real) assert.ok(tr.entryIdx > tr.sigIdx); // always enters after the signal bar
  }
});
