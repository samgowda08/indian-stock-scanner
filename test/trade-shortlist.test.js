import test from 'node:test';
import assert from 'node:assert/strict';
import { ticketAmounts, evidenceChecks, tradeShortlist } from '../public/js/trade-shortlist.js';
import { targetEvidence } from '../src/lib/backtest.js';

const settings = { capital:100000, riskPerTradePct:1, swingCostPct:0.35, intradayCostPct:0.15, intradayLeverage:3 };

test('ticket sizing includes costs on long and short fills and keeps the 2R target on the profitable side', () => {
  for (const side of [1,-1]) {
    const t = ticketAmounts(100,100-side*5,side,settings,false);
    assert.equal(t.target,100+side*10);
    assert.equal(t.qty,186);
    assert.ok(t.loss <= 1000 && (t.qty+1)*5.35>1000);
    assert.equal(t.gain,t.qty*9.65);
  }
  assert.equal(ticketAmounts(100,105,1,settings,false),null);
});

test('fixed target replay counts a target exit and charges round-trip costs', () => {
  const bars={o:[100,100],h:[101,111],l:[99,97],c:[100,108],t:[1,2]};
  const sig={entry:{type:'open'},side:1,ref:100,stop:95,atr:2,maxBars:60};
  const evidence=targetEvidence(bars,[sig,null],{costPct:.35});
  assert.equal(evidence.targets,1);
  assert.equal(evidence.n,1);
  assert.ok(Math.abs(evidence.avg-9.65)<1e-9);
  assert.ok(evidenceChecks(evidence).length>0);
  bars.l[1]=94;
  assert.equal(targetEvidence(bars,[sig,null],{costPct:.35}).targets,0);
});

test('qualified swing tickets require a future entry window and pass all stock and market checks', () => {
  const stats={n:21,avg:1.1,pf:1.5,recentAvg:.4};
  const s={s:'ABC',date:'2026-12-03',rt:40,outcomes:{tomorrow:{n:80,up:42,down:38}}};
  const idea={side:1,symbol:s.s,setupDate:s.date,entry:100,stop:95,targetTest:stats,recent:{n:100,exp:.1}};
  const r={stocks:[s],settings,market:{regime:{buySetupsActive:true}},swing:{buys:[idea]},
    plan:{today:{date:s.date},tomorrow:{date:'2026-12-04',basis:s.date}},
    tradePlan:{target:'2026-12-04',state:'POST',planReady:true}};
  const now=Date.parse('2026-12-03T19:00:00+05:30');
  assert.deepEqual(tradeShortlist(r,now).rows[0].reasons,[]);
  r.market.regime.buySetupsActive=false;
  assert.ok(tradeShortlist(r,now).rows[0].reasons.length);
  assert.equal(tradeShortlist(r,Date.parse('2026-12-04T09:16:00+05:30')).rows.length,0);
});
