import { strict as assert } from 'node:assert';
import test from 'node:test';
import { comparableSessions, direction } from '../public/js/session-outcomes.js';

function sample(closes, netCost, horizon = 'h1') {
  const candles = closes.map((close, i) => ({
    time: new Date(Date.UTC(2025, 0, 1+i)).toISOString().slice(0,10), open: 100, close,
  }));
  const line = value => candles.map(c => ({ time: c.time, value }));
  return comparableSessions({ candles, ema50: line(50), rsi: line(55) }, { basis: candles.at(-1).time, horizon }, netCost);
}
test('rise, fall and flat partition the sample while net targets use strict post-cost returns', () => {
  const s = sample([100, 100, 98, 100.1, 102.15, 105.16, 110.16], .15);
  assert.deepEqual([s.up,s.down,s.flat,s.losses,s.n],[4,1,1,3,6]);
  assert.deepEqual(s.targets, { 2:2, 5:2, 10:1 });
  assert.equal(direction(s), 'Insufficient history');
});
test('h2 validation waits for the target close before adding each observation', () => {
  const s = sample(Array(24).fill(101), 0, 'h2');
  assert.equal(s.validation.tested, 1);
  assert.equal(s.validation.brier, 0);
  assert.equal(direction(s), 'Leans up');
});
