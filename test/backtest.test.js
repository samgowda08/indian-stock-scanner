import test from 'node:test';
import assert from 'node:assert/strict';
import { backtest, tradeStats, shrunkR } from '../src/lib/backtest.js';

const mk = (rows) => ({
  o: rows.map((r) => r[0]), h: rows.map((r) => r[1]), l: rows.map((r) => r[2]), c: rows.map((r) => r[3]),
  t: rows.map((_, i) => 1000 + i),
});
const longOpen = (extra = {}) => ({ key: 'T', side: 1, ref: 100, atr: 2, entry: { type: 'open' }, stop: 98, targetR: 2, maxBars: 50, ...extra });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

test('long: enters next open, hits 2R target, costs deducted', () => {
  const bars = mk([[100, 101, 99, 100], [100, 103, 99.5, 102], [102, 105, 101, 104.5]]);
  const { trades } = backtest(bars, [longOpen()], { costPct: 0.3 });
  assert.equal(trades.length, 1);
  const tr = trades[0];
  near(tr.entry, 100); near(tr.exit, 104); assert.equal(tr.reason, 'target');
  near(tr.retPct, 4 - 0.3); near(tr.r, (4 - 0.3) / 2);
});

test('stop and target in the same bar -> stop assumed first', () => {
  const bars = mk([[100, 100, 100, 100], [100, 100.5, 99.5, 100], [100, 105, 97, 101]]);
  const { trades } = backtest(bars, [longOpen()], { costPct: 0 });
  assert.equal(trades[0].reason, 'stop'); near(trades[0].exit, 98);
});

test('gap below the stop exits at the open', () => {
  const bars = mk([[100, 100, 100, 100], [100, 101, 99, 100.5], [96, 97, 95, 96]]);
  const { trades } = backtest(bars, [longOpen()], { costPct: 0 });
  assert.equal(trades[0].reason, 'stop'); near(trades[0].exit, 96);
});

test('gap above target fills at the open (favourable)', () => {
  const bars = mk([[100, 100, 100, 100], [100, 101, 99, 100.5], [106, 107, 105, 106]]);
  const { trades } = backtest(bars, [longOpen()], { costPct: 0 });
  assert.equal(trades[0].reason, 'target'); near(trades[0].exit, 106);
});

test('stop-entry: not triggered -> no trade; triggered intrabar cannot also take target on that bar', () => {
  const sig = { key: 'T', side: 1, ref: 100, atr: 2, entry: { type: 'stop', price: 101, maxGapAtr: 0.5 }, stop: 99, targetR: 2, maxBars: 50 };
  const none = backtest(mk([[100, 100, 100, 100], [100, 100.9, 99.5, 100.5]]), [sig], { costPct: 0 });
  assert.equal(none.trades.length, 0); assert.equal(none.open, null);
  // trades through 101 and 105 (target 101+4) in the same bar: target ignored, position stays open
  const r = backtest(mk([[100, 100, 100, 100], [100, 106, 100, 104], [104, 104.5, 103, 104]]), [sig], { costPct: 0 });
  assert.equal(r.trades.length, 0);
  assert.ok(r.open); near(r.open.entry, 101);
  // intrabar fill and stop in same bar -> stopped
  const s = backtest(mk([[100, 100, 100, 100], [100, 102, 98, 99]]), [sig], { costPct: 0 });
  assert.equal(s.trades[0].reason, 'stop'); near(s.trades[0].exit, 99);
});

test('stop-entry gap beyond maxGap is skipped; small gap fills at open', () => {
  const sig = { key: 'T', side: 1, ref: 100, atr: 2, entry: { type: 'stop', price: 101, maxGapAtr: 0.5 }, stop: 99, targetR: 2, maxBars: 50 };
  const skip = backtest(mk([[100, 100, 100, 100], [102.5, 103, 102, 102.5]]), [sig], { costPct: 0 });
  assert.equal(skip.trades.length + (skip.open ? 1 : 0), 0);
  const fill = backtest(mk([[100, 100, 100, 100], [101.5, 101.8, 101.2, 101.6]]), [sig], { costPct: 0 });
  near(fill.open.entry, 101.5);
});

test('short side mirrors long logic', () => {
  const sig = { key: 'S', side: -1, ref: 100, atr: 2, entry: { type: 'open' }, stop: 102, targetR: 2, maxBars: 50 };
  const { trades } = backtest(mk([[100, 100, 100, 100], [100, 100.5, 98, 99], [99, 99.5, 95, 96]]), [sig], { costPct: 0.1 });
  assert.equal(trades[0].reason, 'target'); near(trades[0].exit, 96); near(trades[0].retPct, 4 - 0.1);
});

test('time exit after maxBars at the close', () => {
  const bars = mk([[100, 100, 100, 100], [100, 101, 99, 100.2], [100.2, 101, 99.5, 100.4], [100.4, 101, 99.8, 100.6]]);
  const { trades } = backtest(bars, [longOpen({ maxBars: 2 })], { costPct: 0 });
  assert.equal(trades[0].reason, 'time'); near(trades[0].exit, 100.4); assert.equal(trades[0].bars, 2);
});

test('rule exit fires at the close of the bar where it becomes true', () => {
  const bars = mk([[100, 100, 100, 100], [100, 101, 99, 100.2], [100.2, 101.5, 99.5, 101.2], [101, 102, 100, 101.5]]);
  const sig = longOpen({ targetR: null, exitRule: (j) => bars.c[j] > 101 });
  const { trades } = backtest(bars, [sig], { costPct: 0 });
  assert.equal(trades[0].reason, 'rule'); near(trades[0].exit, 101.2);
});

test('intraday EOD exit at the open of the 15:15 bar; no entries across sessions', () => {
  const bars = mk([[100, 100, 100, 100], [100, 100.5, 99.5, 100.2], [100.3, 100.6, 100.1, 100.4], [100.5, 100.7, 100.3, 100.6]]);
  const day = ['d1', 'd1', 'd1', 'd1'];
  const { trades } = backtest(bars, [longOpen()], { costPct: 0, sessionKey: (i) => day[i], eodBar: (i) => i === 2 });
  assert.equal(trades[0].reason, 'eod'); near(trades[0].exit, 100.3);
  const cross = backtest(bars, [undefined, longOpen()], { costPct: 0, sessionKey: (i) => (i < 2 ? 'd1' : 'd2') });
  assert.equal(cross.trades.length + (cross.open ? 1 : 0), 0);
});

test('one position at a time; open position and new signal reported', () => {
  const bars = mk([[100, 100, 100, 100], [100, 100.5, 99.5, 100.2], [100.2, 100.8, 99.6, 100.5], [100.5, 100.9, 100, 100.7]]);
  const sigs = [longOpen(), longOpen(), longOpen(), longOpen()];
  const r = backtest(bars, sigs, { costPct: 0 });
  assert.equal(r.trades.length, 0);
  assert.ok(r.open); assert.equal(r.open.entryIdx, 1);
  assert.equal(r.newSignal, null);
  const r2 = backtest(mk([[100, 100, 100, 100], [100, 100, 100, 100]]), [undefined, longOpen()], {});
  assert.ok(r2.newSignal); assert.equal(r2.newSignal.sigIdx, 1);
});

test('stats and shrinkage', () => {
  const s = tradeStats([{ retPct: 2, r: 1, bars: 3 }, { retPct: -1, r: -0.5, bars: 2 }, { retPct: 3, r: 1.5, bars: 4 }]);
  assert.equal(s.n, 3); near(s.winRate, 200 / 3); near(s.pf, 5); near(s.expectancy, 4 / 3); near(s.maxDD, 1);
  near(shrunkR({ n: 10, avgR: 0.5 }, 0.1, 10), 0.3);
  near(shrunkR({ n: 0 }, 0.1, 10), 0.1);
});
