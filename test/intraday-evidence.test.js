import assert from 'node:assert/strict';
import test from 'node:test';
import { auditSignals, PASSED, stockEligible } from '../src/lib/intraday-evidence.js';
import { mergeSession } from '../src/lib/journal.js';
import { addDays, istToUnix } from '../src/lib/util.js';

const dates = Array.from({ length: 40 }, (_, i) => addDays('2026-08-01', i));
function trades(date, returns) {
  return returns.map((retPct, i) => ({ symbol: 'S' + i, exitT: istToUnix(date, 900), retPct, r: retPct, bars: 2 }));
}
const good = dates.flatMap(date => trades(date, [1, 1, 1, -1]));
const audit = (rows, day) => auditSignals({ rule: rows }, dates, dates[day]);

test('strategy labels and stock selection use only previous sessions', () => {
  assert.equal(audit(good, 19).current.rule.label, 'Limited history');
  assert.equal(audit(good, 20).current.rule.label, 'Awaiting forward support');
  assert.equal(audit(good, 24).current.rule.support.days, 4);
  const report = audit(good, 25);
  assert.equal(report.current.rule.label, PASSED);
  const selected = report.buckets.find(b => b.scheme === 'Stock and strategy');
  assert.equal(selected.n, 3);
  assert.equal(selected.wins, 3);
  assert.equal(selected.overTwo, 0);
  assert.equal(selected.losses, 0);
  const threshold = audit([...good.slice(0,100), ...trades(dates[25], [2, 2.001, -1, 1])], 25);
  const bucket = threshold.buckets.find(b => b.scheme === 'Stock and strategy');
  assert.deepEqual([bucket.overTwo, bucket.worst, bucket.losses], [1, -1, 1]);
  assert.equal(report.buckets.find(b => b.label === 'Promising').n, 24);
  const changed = audit([...good.slice(0, 100), ...trades(dates[25], [-100, -100, -100, 100])], 25);
  assert.deepEqual(changed.current.rule, report.current.rule);
  assert.equal(changed.buckets.find(b => b.scheme === 'Stock and strategy').wins, 0);
  assert.equal(changed.next.rule.label, 'Negative net record');
});

test('one busy day cannot substitute for independent sessions and a recent losing period blocks a rule', () => {
  const oneDay = trades(dates[0], Array(100).fill(1));
  assert.equal(audit(oneDay, 39).current.rule.label, 'Limited history');
  const losses = dates.slice(30).flatMap(date => trades(date, [-1, -1, -1, -1]));
  assert.equal(audit([...good.slice(0, 120), ...losses], 39).current.rule.label, 'Negative net record');
  assert.equal(stockEligible({ n: 5, expectancy: -0.1, avgR: 1, pf: 2 }), false);
});

test('the journal preserves the entry-time decision, quote and cost through settlement', () => {
  const date = dates[0], id = { symbol: 'A', key: 'rule', sigTime: '10:30' };
  const first = { ...id, version: 'v1', referencePrice: 100, costPct: 0.15, side: -1, suggested: false, label: 'Inconclusive' };
  const open = mergeSession(null, date, { observed: [first], trades: [], version: 'v1' });
  const final = mergeSession(open, date, { observed: [{ ...first, suggested: true, referencePrice: 98 }],
    trades: [{ ...id, closed: true, exit: 99 }], version: 'v1', final: true });
  assert.equal(final.observations.length, 1);
  assert.equal(final.observations[0].suggested, false);
  assert.ok(Math.abs(final.observations[0].netPct - 0.85) < 1e-10);
  assert.equal(mergeSession(final, date, { trades: [], version: 'v2' }), final);
  const previous = { date, final: true, trades: [] };
  assert.equal(mergeSession(previous, date, { trades: [] }), previous);
});
