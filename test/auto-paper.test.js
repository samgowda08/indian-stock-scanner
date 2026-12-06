import test from 'node:test';
import assert from 'node:assert/strict';
import { openSignals, balances, paperPerformance, settleOrder, dispatchAlerts } from '../src/lib/auto-paper.js';
import { paperBracketEvidence } from '../src/lib/paper-bracket.js';
import { configure, visibleConfig, alertMessage, sendAlert } from '../src/lib/alert-delivery.js';

const day = '2026-12-04', basis = '2026-12-03';
const at = hm => Date.parse(day+'T'+hm+':00+05:30');
const now = at('10:21');
const cfg = { emailEnabled:true, smsEnabled:true };
const blank = () => ({ enabled:true, initial:100000, orders:[] });
function scan(side=1) {
  const idea={key:'TEST', setup:'Test breakout', sigTime:'10:15',symbol:'ABC',side,entry:100,stop:100-side*5,
    chase:100+side, status:'ENTER NOW', suggested:true,entryTime:'10:20',validUntil:'10:25',
    targetTest:{model:'paper-bracket-v1',n:21,avg:1,pf:1.5,recentAvg:.5},evidence:{strategy:{n:40,exp:.2}}};
  return { tradePlan:{state:'LIVE',target:day,enter:[idea],nifty:{chgPct:side}}, generatedAt:new Date(now).toISOString(),
    plan:{today:{date:day,basis},tomorrow:{date:'2026-12-07'}},settings:{capital:100000,riskPerTradePct:1,intradayCostPct:.15,intradayLeverage:3},
    intraday:{ltps:{ABC:{t:at('10:20')/1000,ltp:100+.5*side,fresh:true}}},
    stocks:[{s:'ABC',date:basis,rt:side*40,outcomes:{today:{n:40,up:20,down:20}}}] };
}
function order(side=1) {
  const book=blank();
  openSignals(book,scan(side),now,cfg);
  return book.orders[0];
}
const bar=(hm,o,h,l,c)=>({t:at(hm)/1000,o,h,l,c});
test('observed fills determine the price, target and quantity for both sides; repeats preserve one position',()=>{
  for(const side of [1,-1]) {
    const book=blank(), data=scan(side);
    openSignals(book,data,now,cfg);openSignals(book,data,now+1000,cfg);
    const o=book.orders[0];
    assert.equal(book.orders.length,1);
    assert.equal(o.target,o.entry+side*11);
    assert.ok(o.qty*(5.5+o.entry*.0015)<=1000);
    assert.ok(balances(book).cash>=0);
    const message=alertMessage(o);
    for(const term of [side===1?'LONG ABC':'SHORT ABC','Entry INR '+o.entry.toFixed(2),'Target '+o.target.toFixed(2),'Stop '+o.stop.toFixed(2),'10:25 IST']) assert.ok(message.includes(term));
  }
});
test('paper entries refuse cached, expired, paused, low-evidence, chased and replayed signals',()=>{
  for (const change of [r=>r.intraday.ltps.ABC.fresh=false,r=>r.simulatedAt='replay',r=>r.tradePlan.enter[0].targetTest.n=3,
    r=>delete r.tradePlan.enter[0].targetTest.model,r=>r.tradePlan.enter[0].targetTest.incomplete=1,
    r=>r.intraday.ltps.ABC.ltp=104,r=>r.tradePlan.enter[0].suggested=false]) {
    const r=scan(),book=blank();change(r);openSignals(book,r,now,cfg);assert.equal(book.orders.length,0);
  }
  const b=blank();openSignals(b,scan(),at('10:25'),cfg);assert.equal(b.orders.length,0);
  b.enabled=false;openSignals(b,scan(),now,cfg);assert.equal(b.orders.length,0);
});
test('bracket replay follows the same exits as observed paper fills and flags missing bars',()=>{
  for (const side of [1,-1]) {
    const bars=[bar('10:20',100,115,85,100),bar('10:25',100,115,85,100)];
    const X=Object.fromEntries(['o','h','l','c','t'].map(k=>[k,bars.map(b=>b[k])]));
    X.d=[day,day];
    const trade={entryIdx:0,entry:100,stop:100-side*5,side};
    const paper={...trade,entryBar:bars[0].t,target:100+side*10,qty:1,costPct:.15,date:day};
    settleOrder(paper,bars,at('10:30'));
    const replay=paperBracketEvidence(X,[trade],.15);
    assert.equal(replay.n,1);assert.equal(replay.avg,paper.pnl);assert.equal(replay.targets,0);
    X.t[1]+=300;
    assert.equal(paperBracketEvidence(X,[trade],.15).incomplete,1);
  }
});
test('paper performance counts closed trades and groups simultaneous exits for drawdown',()=>{
  const book=blank();
  assert.equal(paperPerformance(book).meanPct,null);
  const row={date:day,entry:100,qty:10};
  book.orders=[{...row,exitAt:2,pnl:-100},{...row,exitAt:1,pnl:21},{...row,exitAt:2,pnl:50},{...row}];
  const p=paperPerformance(book);
  assert.deepEqual([p.closed,p.days,p.wins,p.overTwo],[3,1,2,2]);
  assert.ok(Math.abs(p.accountPct+.029)<1e-9);
  assert.ok(Math.abs(p.maxDrawdown-5000/100021)<1e-9);
});
test('entry-bar highs before the fill are ignored; subsequent ambiguous bars stop first and gaps use the open',()=>{
  const first=bar('10:20',100,130,80,100);
  for(const side of [1,-1]) {
    const o=order(side);
    settleOrder(o,[first],at('10:25'));assert.equal(o.exitAt,undefined);
    settleOrder(o,[first,bar('10:25',100,130,80,100)],at('10:29'));assert.equal(o.exitAt,undefined);
    settleOrder(o,[first,bar('10:25',100,130,80,100)],at('10:30'));assert.equal(o.exit,o.stop);assert.ok(o.pnl<0);
    const gap=order(side),open=gap.stop-side*2;
    settleOrder(gap,[bar('10:25',open,open+1,open-1,open)],at('10:30'));assert.equal(gap.exit,open);
    const target=order(side);
    settleOrder(target,[bar('10:25',target.target,target.target+1,target.target-1,target.target)],at('10:30'));assert.equal(target.reason,'Target');
    const eod=order(side);
    settleOrder(eod,[bar('15:15',100,110,90,103)],at('15:20'));assert.equal(eod.reason,'Session exit');assert.equal(eod.exit,100);
  }
});
test('channel attempts are saved before sending and independently deduplicated across restarts',async()=>{
  const b=blank();b.orders=[order()];
  const calls=[],saved=[];
  const save=async b=>saved.push(structuredClone(b.orders[0].alerts));
  await dispatchAlerts(b,cfg,save,async ch=>{calls.push(ch);if(ch==='sms')throw new Error('timeout');return 'id'},()=>now);
  assert.equal(saved[0].email.state,'sending');
  assert.equal(b.orders[0].alerts.email.state,'accepted');
  assert.equal(b.orders[0].alerts.sms.state,'unconfirmed');
  await dispatchAlerts(b,cfg,save,async ch=>calls.push(ch),()=>now);
  assert.deepEqual(calls,['email','sms']);
  b.orders[0].alerts.sms.state='sending';
  await dispatchAlerts(b,cfg,save,async()=>assert.fail(),()=>now);
  assert.equal(b.orders[0].alerts.sms.state,'unconfirmed');
});
test('rate-limit retries stop when the signal expires',async()=>{
  const b=blank();b.orders=[order()];
  await dispatchAlerts(b,cfg,async()=>{},async()=>{throw Object.assign(new Error(),{status:429})},()=>now);
  assert.equal(b.orders[0].alerts.sms.state,'queued');
  await dispatchAlerts(b,cfg,async()=>{},async()=>assert.fail(),()=>at('10:25'));
  assert.equal(b.orders[0].alerts.sms.state,'expired');
});
test('settings preserve saved secrets and provider requests carry the same paper alert',async()=>{
  assert.throws(()=>configure({}, {smsEnabled:true}));
  assert.throws(()=>configure({}, {emailEnabled:true}));
  const all=configure({}, {...cfg,smsAccount:'AC'+'a'.repeat(32),smsToken:'test-token',smsFrom:'MG'+'b'.repeat(32),
    smsTo:'+910000000000',emailFrom:'sender@example.com',emailTo:'recipient@example.com',emailKey:'re_test-key'});
  const c=configure(all,{emailKey:'',smsToken:''});
  assert.equal(c.smsToken,all.smsToken);assert.equal(visibleConfig(c).smsToken,undefined);assert.equal(visibleConfig(c).emailKey,undefined);
  const msg=alertMessage(order(-1));
  for(const ch of ['email','sms']) {
    const accepted=await sendAlert(ch,c,msg,'paper-id',async(url,opts)=>{
      if(ch==='email'){assert.equal(opts.headers['Idempotency-Key'],'paper-id');assert.equal(JSON.parse(opts.body).text,msg);}
      else {assert.equal(opts.body.get('MessagingServiceSid'),c.smsFrom);assert.equal(opts.body.get('Body'),msg);assert.ok(url.endsWith('/Messages.json'));}
      return {ok:true,json:async()=>({id:'mail-id',sid:'sms-id'})};
    });
    assert.equal(accepted,ch==='email'?'mail-id':'sms-id');
  }
});

test('legacy bad email secrets are flagged without blocking SMS or sending the secret',async()=>{
  const legacy={emailEnabled:true,emailTo:'a@example.com',emailFrom:'onboarding@resend.dev',emailKey:'wrong-secret'};
  assert.match(visibleConfig(legacy).emailIssue,/re_/);
  assert.doesNotMatch(JSON.stringify(visibleConfig(legacy)),/wrong-secret/);
  assert.doesNotThrow(()=>configure(legacy,{smsEnabled:false}));
  assert.throws(()=>configure(legacy,{emailKey:''}),/re_/);
  await assert.rejects(sendAlert('email',legacy,'test','id',async()=>assert.fail('unexpected network call')),/re_/);
  const draft=configure(legacy,{emailKey:'re_replacement'});
  assert.equal(visibleConfig(draft).emailIssue,'');
  const refused=async()=>({ok:false,status:403,json:async()=>({message:'You can only send testing emails to your own email address (private@example.com).'})});
  await assert.rejects(sendAlert('email',draft,'test','id',refused),err=>err.status===403 && /signup inbox/.test(err.message) && !err.message.includes('private@'));
  assert.equal(legacy.emailKey,'wrong-secret');
});
