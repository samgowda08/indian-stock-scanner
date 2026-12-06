import test from 'node:test';
import assert from 'node:assert/strict';
import { breakoutPlan, breakoutRecord } from '../src/lib/breakout-record.js';
import { verifySnapshot } from '../src/lib/exchange-closes.js';
import { preOpenBreakout } from '../public/js/trade-evidence.js';
import { protectSize } from '../src/lib/swing-checks.js';

const initial = [99, 100, 98, 99];
const fill = [100, 101, 99, 100.5];
function replay(rows, { hold = 15, costPct = 0.35, emas = rows.map(() => 100) } = {}) {
  const bars = rows.map(([o,h,l,c], i) => ({ o,h,l,c,t: 1767225600 + i * 86400 }));
  return breakoutRecord(bars, rows.map(() => 1), emas, { hold, costPct });
}
const expected = price => (price / 100.10 - 1) * 100 - 0.35;
const near = (a,b) => assert.ok(Math.abs(a-b) < 1e-7, `${a} vs ${b}`);

test('breakout record uses prior levels, skips opening gaps and leaves unresolved fills open', () => {
  assert.deepEqual(breakoutPlan({h:100,c:99}, 1), {trigger:100.10,stop:98.10,stopDist:2});
  assert.equal(replay([initial, [101, 110, 98, 105]]).pending, false);
  assert.equal(replay([initial, fill]).n, 0);
  assert.equal(replay([initial, fill]).pending, true);
});
test('on entry day a touched stop takes priority and subsequent gaps exit at the open', () => {
  const sameDay = replay([initial, [99, 105, 97, 104]], {hold:1});
  near(sameDay.avg, expected(98.10));
  assert.equal(sameDay.wins, 0);
  const overnight = replay([initial, fill, [90,102,88,101]]);
  near(overnight.worst, expected(90));
  assert.equal(overnight.n, 1);
});
test('trail requires 1R and a completed close below the EMA, then sells at next open', () => {
  const rows = [initial, fill, [101,104,100,101], [101,102,99,99.5]];
  assert.equal(replay(rows).pending, true);
  const result = replay([...rows, [105,110,97,100]]);
  assert.equal(result.n, 1);
  near(result.avg, expected(105));
  assert.equal(result.aboveTwo, 1);
  assert.equal(result.recentN, 1);
});
test('holding period includes entry day, net costs count, and an exit day cannot generate a second fill', () => {
  const r = replay([initial, fill, [100.5,102,99,100.3]], {hold:2});
  assert.equal(r.n, 1);
  near(r.avg, expected(100.3));
  assert.equal(r.pending, false);
  assert.equal(r.wins, 0);
  assert.equal(r.pass, false);
});
test('legacy and unverified deep buy alerts are withdrawn when a snapshot is loaded', async () => {
  const basis = '2026-12-04', symbols = ['OLD','MISMATCH','OK'];
  const items = symbols.map(symbol => ({symbol, stance:'BUY', alerts:[{level:'good'}], record:symbol === 'OLD' ? null : {pass:true}}));
  const snapshot = {plan:{lastComplete:basis}, stocks:symbols.map(s=>({s,date:basis,close:100})),
    deep:{items, alerts:symbols.map(symbol=>({symbol,level:'good'}))}};
  await verifySnapshot(snapshot, async()=>({OLD:100,MISMATCH:99,OK:100}));
  assert.deepEqual(items.map(i=>i.stance), ['WATCH','WATCH','BUY']);
  assert.deepEqual(snapshot.deep.alerts.map(a=>a.symbol), ['OK']);
  assert.deepEqual(items[1].alerts, []);
});
test('breakout planning expires at the target open, and costs can make a one-share trade unaffordable', () => {
  const open = Date.parse('2026-12-07T09:15:00+05:30');
  assert.equal(preOpenBreakout('2026-12-07',open - 1), true);
  assert.equal(preOpenBreakout('2026-12-07',open), false);
  assert.equal(preOpenBreakout(null,open), false);
  assert.equal(protectSize(1000,996,{capital:1000,riskPerTradePct:1,swingCostPct:.35}).qty,0);
});
