import test from 'node:test';
import assert from 'node:assert/strict';
import { gradeRanking, recordPredictions } from '../src/lib/scorecard.js';
import { fetchFilings } from '../src/lib/filings.js';
import { replayDaily } from '../src/lib/scanner.js';
import { istToUnix } from '../src/lib/util.js';
import { normalize } from '../src/lib/yahoo.js';
import { parseCloses, verifySnapshot } from '../src/lib/exchange-closes.js';

test('only matching dated EQ closes qualify new entries, while open positions still track exits', async () => {
  const day='2026-12-04';
  const csv='SYMBOL, SERIES, DATE1, CLOSE_PRICE\nA, EQ, 04-Dec-2026, 100\nB, EQ, 04-Dec-2026, 210\nC, BE, 04-Dec-2026, 300\nD, EQ, 03-Dec-2026, 400';
  const prices=parseCloses(csv,day);
  assert.deepEqual(prices,{A:100,B:210});
  const stocks=['A','B','C','D'].map((s,i)=>({s,close:(i+1)*100,date:day}));
  const ideas=stocks.map(s=>({symbol:s.s}));
  const r={plan:{lastComplete:day},stocks,tradePlan:{enter:ideas,active:ideas},swing:{buys:ideas}};
  await verifySnapshot(r,async()=>prices);
  assert.deepEqual(r.closeVerification,{date:day,available:true,compared:2,matched:1,total:4});
  assert.deepEqual(r.tradePlan.enter,[ideas[0]]);
  assert.deepEqual(r.swing.buys,[ideas[0]]);
  assert.equal(r.tradePlan.active.length,4);
  assert.match(stocks[1].closeIssue,/210/);
});

test('a finished daily candle keeps the official close even when the last trade differs', () => {
  const day = '2026-12-04';
  const q = {open:[29290],high:[29560],low:[28940],close:[29105],volume:[2536]};
  const r = {timestamp:[istToUnix(day,555)],indicators:{quote:[q]},
    meta:{regularMarketPrice:29560,regularMarketTime:istToUnix(day,928)}};
  const value = (date, minute) => normalize('HONAUT',r,'1d',istToUnix(date,minute)*1000).candles.at(-1)?.c;
  assert.equal(value(day,929),29560);
  assert.equal(value(day,935),29105);
  assert.equal(value('2026-12-07',600),29105);
  q.close[0]=null;
  assert.equal(value(day,929),29560);
  assert.equal(value(day,935),undefined);
});

test('frozen rankings measure relative winners even when every stock falls', () => {
  const rows = Array.from({length:12}, (_,i) => ({ret:(i-16)/100, p:i<6?.25:.75}));
  const result = gradeRanking(rows);
  assert.equal(result.accuracy,100);
  assert.equal(result.brier,.0625);
  assert.ok(result.top10RetPct<0);
});
test('a ranking submitted after the session opens cannot enter the forward record', async () => {
  assert.equal(await recordPredictions({target:'2000-01-03',ref:'1999-12-31',basis:'1999-12-31',horizon:'h1',items:[{s:'A',p:.5}]}),false);
});
test('cached daily bars from the replay session are available only after settlement', () => {
  const dates=['2026-12-02','2026-12-03','2026-12-04'];
  const result={candles:dates.map(d=>({t:istToUnix(d)}))};
  assert.equal(replayDaily(result,istToUnix(dates[1],900)*1000).candles.length,1);
  assert.equal(replayDaily(result,istToUnix(dates[1],935)*1000).candles.length,2);
  assert.equal(result.candles.length,3);
});
test('issuer filings distinguish an unavailable feed and restrict displayed notices to the issuer and date', async () => {
  const data=await fetchFilings('INFY',Date.parse('2026-12-06T12:00:00+05:30'),async url=>{
    if(url.includes('board-meetings')) return {ok:false};
    const notice={symbol:'INFY',an_dt:'04-Dec-2026 16:05:07',desc:'Results',attchmntFile:'https://nsearchives.nseindia.in/corporate/r.pdf'};
    return {ok:true,json:async()=>[notice,{...notice,symbol:'OTHER'},{...notice,an_dt:'07-Dec-2026'}]};
  });
  assert.equal(data.announcements.rows.length,1);
  assert.equal(data.announcements.rows[0].url,'https://nsearchives.nseindia.in/corporate/r.pdf');
  assert.deepEqual(data.meetings,{available:false,rows:[]});
});
