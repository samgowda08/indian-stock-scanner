import test from 'node:test';
import assert from 'node:assert/strict';
import { assess, comparableSessions } from '../public/js/signal-analysis.js';

const time = Date.parse('2026-12-03T19:00:00+05:30');
const basis = '2026-12-03';
const stats = { n: 20, pf: 1.5, exp: .25 };
const sample = { n:40, up:21, down:19 };
const targetTest = { n:21, avg:1, pf:1.5, recentAvg:.4 };
const stock = { s: 'ABC', date: basis, pN: .56, pNr: .95, pT: .48, pTr: .4, rt:40, outcomes:{today:sample,tomorrow:sample} };
function snapshot() {
  return {
    stocks:[stock], settings:{capital:100000,riskPerTradePct:1,swingCostPct:.35,intradayCostPct:.15,intradayLeverage:1},
    generatedAt: new Date(time).toISOString(),
    plan: { today: { date: basis, state: 'CLOSED', basis: '2026-12-02' },
      tomorrow: { date: '2026-12-04', basis, horizon: 'h1' } },
    tradePlan: { today: basis, target:'2026-12-04', planReady:true, state: 'POST', done: [], active: [], enter: [] },
    intraday: { ltps: { ABC: { t: Date.parse(basis + 'T15:25:00+05:30') / 1000 } } },
    market: { regime: { buySetupsActive: true } },
    strategies: { swing: [{ key: 'BRK_L', recent: stats }] },
    swing: { buys: [{ symbol: 'ABC', setupDate: basis, key: 'BRK_L', strategy: 'Breakout',
      side:1, entry: 100, stop: 90, stats, recent:stats, targetTest:{...targetTest}, score: 80 }], exits: [], running: [] },
  };
}
test('strong conditional setup requires evidence and stays on the intended session', () => {
  const r = snapshot();
  assert.equal(assess(r, stock, 'tomorrow', time).label, 'Must buy');
  assert.equal(assess(r, stock, 'today', time).label, 'Hold');
  assert.equal(assess(r, { ...stock, pN: null }, 'tomorrow', time).label, 'Unavailable');
  assert.equal(assess(r, stock, 'tomorrow', time + 86400000).label, 'Unavailable');
  r.swing.buys[0].stats = { ...stats, n: 19 };
  assert.equal(assess(r, stock, 'tomorrow', time).label, 'Buy');
  r.swing.buys[0].targetTest.recentAvg = -.1;
  assert.equal(assess(r, stock, 'tomorrow', time).label, 'Hold');
  r.plan.tomorrow.provisional = true;
  assert.equal(assess(r, stock, 'tomorrow', time).label, 'Hold');
});
test('exit rule precedes a bullish setup and a completed long stop is tagged for review', () => {
  const r = snapshot();
  r.swing.exits.push({ symbol: 'ABC', flags: ['Closed below 50-EMA'] });
  r.tradePlan.done.push({ symbol: 'ABC', side: 1, suggested: true, setup: 'Breakout', stop: 90, status: 'STOP HIT', exitTime: '11:25' });
  assert.equal(assess(r, stock, 'tomorrow', time).label, 'Sell');
  const reviewed = assess(r, stock, 'today', time);
  assert.equal(reviewed.label, 'Immediately sell');
  assert.equal(reviewed.review, true);
  assert.equal(assess(r, { ...stock, stale: true }, 'tomorrow', time).label, 'Unavailable');
});
test('expired and delayed intraday entries cannot earn a buy label', () => {
  const r = snapshot(), instant = Date.parse(basis + 'T10:23:00+05:30');
  r.plan.today.state = 'LIVE';
  r.generatedAt = new Date(instant).toISOString();
  r.intraday = { ltps: { ABC: { t: instant / 1000 } } };
  Object.assign(r.tradePlan, { state: 'LIVE', target:basis, nifty:{chgPct:.2}, delayMin: 0, enter: [{ symbol: 'ABC', side: 1, suggested: true,
    status:'ENTER NOW', evidence:{strategy:stats}, targetTest:{...targetTest,model:'paper-bracket-v1'},
    setup: 'Breakout', entryTime: '10:20', validUntil: '10:25', entry: 100, stop: 90 }] });
  const s = { ...stock, date: r.plan.today.basis };
  r.stocks = [s];
  assert.equal(assess(r, s, 'today', instant).label, 'Buy');
  assert.equal(assess(r, s, 'today', instant + 120000).label, 'Hold');
  assert.equal(assess(r, s, 'today', instant + 360000).label, 'Unavailable');
});
test('matched returns use the target open and close, cost and data through the basis only', () => {
  const candles = [100,102,99,999].map((close,i) => ({ time: '2026-12-0' + (i+1), open: 100, close }));
  const series = { candles, rsi: candles.map(({time}) => ({time,value:52})), ema50: candles.map(({time}) => ({time,value:90})) };
  const s = { basis: '2026-12-03', horizon: 'h2' };
  const r = comparableSessions(series,s,.15);
  assert.equal(r.n,1);
  assert.equal(r.wins,0);
  assert.ok(Math.abs(r.mean + 1.15) < 1e-8);
  assert.deepEqual(r, comparableSessions({ ...series, candles: candles.slice(0,3) },s,.15));
});
