// Time Machine, risk gate, news and deals (adapted from the day-trader-skill pack).
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareIntraday } from '../src/lib/strategies/intraday.js';
import { replay, buildPool, verdictFor, ruleHistory, rng } from '../src/lib/timemachine.js';
import { gateIdeas, riskLimits, sizeFor } from '../src/lib/riskgate.js';
import { parseFeed, searchName, mentions } from '../src/lib/news.js';
import { parseDeals } from '../src/lib/deals.js';
import { randomIntraday } from './helpers.js';
import { istDate, istToUnix } from '../src/lib/util.js';

const bars = randomIntraday(30, 5, '2026-10-01', 500);
const dates = [...new Set(bars.map((b) => istDate(b.t)))];
const TODAY = dates[dates.length - 1];
const dailyCtx = { d: ['2026-09-30'], h: [510], l: [490], c: [500], atr14: [10], ema20: [499], ema50: [495] };
const prep = prepareIntraday(bars, dailyCtx);
const base = { prep, date: TODAY, entryMin: 10 * 60, side: 1, entry: 500, stop: 497 };

test('time machine: same seed, same numbers; probabilities are sane', () => {
  const a = replay(base), b = replay(base);
  assert.equal(a.error, undefined);
  assert.deepEqual(a, b);
  assert.equal(a.seed, 19);
  assert.equal(a.sessions, 29); // every full session BEFORE the trade date, never the day itself
  for (const k of ['stopFirst', 'reach1R', 'reach2R', 'green']) assert.ok(a[k] >= 0 && a[k] <= 100, k);
  assert.ok(a.reach2R <= a.reach1R);
  assert.ok(a.close.p5 <= a.close.median && a.close.median <= a.close.p95);
});

test('time machine: a stop at the entry price is hit in every replay', () => {
  const r = replay({ ...base, stop: 499.999 });
  assert.ok(r.stopFirst > 95, `stopFirst ${r.stopFirst}`);
  assert.equal(replay({ ...base, stop: 501 }).error, 'The stop is on the wrong side of the entry.');
});

test('time machine: refuses without enough history, ignores same-day and later sessions', () => {
  assert.match(replay({ ...base, date: dates[10] }).error, /full past sessions/);
  assert.equal(buildPool(prep, dates[25]).sessions, 25);
  assert.equal(buildPool(prep, dates[25], 10).sessions, 10); // only the most recent sessions are used
});

test('time machine: verdict, history and PRNG', () => {
  assert.equal(verdictFor(0.02), 'Close to a coin flip');
  assert.equal(verdictFor(0.1), 'Leans toward a gain');
  assert.equal(verdictFor(-0.3), 'Strongly toward a loss');
  assert.deepEqual(ruleHistory([{ r: 1, reason: 'eod' }, { r: -1, reason: 'stop' }]), { n: 2, wins: 1, stops: 1, avgR: 0 });
  const g = rng(19), h = rng(19);
  assert.equal(g(), h());
});

const settings = { capital: 100000, riskPerTradePct: 1, intradayLeverage: 5, maxDailyLossInr: 0, maxTradesPerDay: 3, allowShort: true, blockedSymbols: '' };
const at = (hh, mm) => istToUnix('2026-12-07', hh * 60 + mm) * 1000;
const idea = (o = {}) => ({ symbol: 'BEL', side: 1, entry: 426.95, ltp: 426.95, stop: 423.58, chase: 429.11, t1: 430.32, t2: 433.69, score: 80, ...o });

test('risk gate: PASS sizes to the max loss and writes a ticket', () => {
  const [i] = gateIdeas([idea()], { settings, nowMs: at(10, 6) });
  assert.equal(i.risk.verdict, 'PASS');
  assert.equal(i.risk.qty, 296);                 // ₹1,000 / 3.37 risk a share
  assert.ok(i.risk.maxLoss <= 1000);
  assert.match(i.ticket, /BUY 296 BEL .*MIS/);
  assert.match(i.ticket, /SL-M\) · trigger 423.58/);
});

test('risk gate: risk is measured from the latest price after a run-up', () => {
  const [i] = gateIdeas([idea({ ltp: 428.6 })], { settings, nowMs: at(10, 9) });
  assert.equal(i.risk.measuredFrom, 428.6);
  assert.equal(i.risk.qty, sizeFor(428.6, 423.58, riskLimits(settings)));
  assert.ok(i.risk.qty < 296);
});

test('risk gate: blocks over the daily loss limit, trades per day, window, shorts and blocked list', () => {
  const taken = [idea(), idea({ symbol: 'A' }), idea({ symbol: 'B' })]; // three full-risk trades already today
  assert.equal(gateIdeas([idea({ symbol: 'C' })], { settings, takenToday: taken, nowMs: at(11, 0) })[0].risk.verdict, 'BLOCK');
  const two = gateIdeas([idea({ symbol: 'X', score: 90 }), idea({ symbol: 'Y', score: 50 })], { settings: { ...settings, maxTradesPerDay: 1 }, nowMs: at(11, 0) });
  assert.equal(two.find((i) => i.symbol === 'X').risk.verdict, 'PASS');      // best score goes first
  assert.match(two.find((i) => i.symbol === 'Y').risk.reasons.join(' '), /trades today/);
  assert.match(gateIdeas([idea()], { settings, nowMs: at(15, 5) })[0].risk.reasons.join(' '), /entry window/);
  assert.match(gateIdeas([idea({ side: -1, stop: 430, chase: 424.8 })], { settings: { ...settings, allowShort: false }, nowMs: at(11, 0) })[0].risk.reasons.join(' '), /Short selling/);
  assert.match(gateIdeas([idea()], { settings: { ...settings, blockedSymbols: 'bel, tcs' }, nowMs: at(11, 0) })[0].risk.reasons.join(' '), /blocked list/);
  assert.equal(gateIdeas([idea()], { settings, nowMs: at(15, 5) })[0].ticket, null);
});

test('news: feed parsing, tags and the search name', () => {
  const xml = `<rss><channel><item><title>BEL bags Rs 500 crore order from Army - Moneycontrol</title><link>https://x/a</link><pubDate>Sun, 06 Dec 2026 08:00:00 GMT</pubDate><source url="https://m">Moneycontrol</source></item>
  <item><title><![CDATA[Bharat Electronics Q2 results: net profit rises 12%]]></title><link>https://x/b</link><pubDate>Sun, 06 Dec 2026 10:00:00 GMT</pubDate><source url="https://e">ET</source></item></channel></rss>`;
  const items = parseFeed(xml, Date.parse('2026-12-06T11:00:00Z'));
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Bharat Electronics Q2 results: net profit rises 12%');
  assert.deepEqual(items[0].tags, ['results']);
  assert.equal(items[1].title, 'BEL bags Rs 500 crore order from Army');
  assert.deepEqual(items[1].tags, ['deal']);
  assert.equal(searchName('Bharat Electronics Limited', 'BEL'), 'Bharat Electronics');
});

test('deals: NSE bulk/block CSV parsing', () => {
  const csv = 'Date,Symbol,Security Name,Client Name,Buy/Sell,Quantity Traded,Trade Price / Wght. Avg. Price\n04-DEC-2026,CORONA,CORONA Remedies Limited,HDFC MUTUAL FUND,BUY,1155926,2216.50\n';
  const [d] = parseDeals(csv, 'block');
  assert.deepEqual({ ...d }, { kind: 'block', date: '2026-12-04', symbol: 'CORONA', client: 'HDFC MUTUAL FUND', side: 'BUY', qty: 1155926, price: 2216.5, valueCr: 256.21 });
});

test('news: only headlines that name the company count (no false event risk)', () => {
  const xml = `<rss><channel><item><title>Nestle India, ACC, Dr Lal Pathlabs Q1 Results Today - NDTV Profit</title><link>l</link><pubDate>Sat, 05 Dec 2026 20:15:07 GMT</pubDate><source url="n">NDTV Profit</source></item>
  <item><title>BEL shares rise after defence order</title><link>m</link><pubDate>Sat, 05 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>`;
  const items = parseFeed(xml, Date.parse('2026-12-06T00:00:00Z'), { name: 'Bharat Electronics', symbol: 'BEL' });
  assert.deepEqual(items.map((i) => i.title), ['BEL shares rise after defence order']);
  assert.equal(mentions('Label maker gains', null, 'BEL'), false); // whole word only
  assert.equal(mentions('M&M shares jump', null, 'M&M'), true);
});

// ---- on-demand Time Machine with capital-protection checks
import { lightPrep, stressRun } from '../src/lib/timemachine.js';
import { judge, parseTime } from '../src/lib/idea-check.js';
import { parseSecList, parseBan, intradayCharges } from '../src/lib/nse-lists.js';

test('time machine: light prep gives the same odds as the full intraday prep', () => {
  const a = replay(base), b = replay({ ...base, prep: lightPrep(bars) });
  assert.deepEqual(a, b);
  const s = replay({ ...base, withSamples: true });
  assert.equal(s.samples.length, 10000);
  assert.equal(JSON.stringify(s).includes('samples'), false); // never sent to the browser
});

test('stress run: all-loss and all-win samples give exact compounding', () => {
  const loss = stressRun(new Float64Array([-1]), { riskPct: 1, trades: 20, runs: 50 });
  assert.equal(loss.medianPct, Math.round((0.99 ** 20 - 1) * 1000) / 10); // -18.2%
  assert.equal(loss.dd10, 100);
  assert.equal(loss.streak4, 100);
  const win = stressRun(new Float64Array([1]), { riskPct: 1, trades: 20, runs: 50 });
  assert.equal(win.dd10, 0);
  assert.ok(win.medianPct > 0);
});

test('news: results tag needs a real results event, not an opinion about earnings', () => {
  const tag = (t) => parseFeed(`<rss><item><title>${t}</title><link>l</link><pubDate>Sun, 06 Dec 2026 08:00:00 GMT</pubDate></item></rss>`, Date.parse('2026-12-06T09:00:00Z'))[0].tags;
  assert.deepEqual(tag('TCS Stock May Be Undervalued On Earnings Strength'), []);
  assert.deepEqual(tag('Bharat Electronics Q2 results: net profit rises 12%'), ['results']);
  assert.deepEqual(tag('Nestle India Q1 Results Today'), ['results']);
  assert.deepEqual(tag('Infosys Q3 FY27 earnings beat estimates'), ['results']);
  assert.deepEqual(tag('BEL board meeting on Dec 10 to consider results'), ['results']);
  assert.deepEqual(tag('Revenue growth story intact, says analyst'), []);
});

test('NSE lists: series, band and F&O ban parsing', () => {
  const sec = parseSecList('Symbol,Series,Security Name,Band,Remarks\nAGASTYAEN,BE,"AGASTYA ENERGY, LTD",2,"-"\nBEL,EQ,BHARAT ELECTRONICS LIMITED,No Band,"-"\nXYZ,BE,X,5,"-"\nXYZ,EQ,X,20,"-"\n');
  assert.deepEqual(sec.get('AGASTYAEN'), { series: 'BE', band: 2 });
  assert.deepEqual(sec.get('BEL'), { series: 'EQ', band: null });
  assert.deepEqual(sec.get('XYZ'), { series: 'EQ', band: 20 }); // the EQ row wins
  const ban = parseBan('Securities in Ban For Trade Date 07-DEC-2026:\n1,AMBUJACEM\n2,KAYNES\n');
  assert.equal(ban.date, '07-DEC-2026');
  assert.ok(ban.symbols.has('KAYNES') && !ban.symbols.has('BEL'));
});

test('charges: NSE intraday statutory charges on a ₹1,00,000 round trip', () => {
  const c = intradayCharges(500, 200); // ₹1,00,000 each way
  assert.equal(c.brokerage, 40);     // ₹20 cap per order
  assert.equal(c.stt, 25);           // 0.025% sell side
  assert.equal(c.txn, 5.94);         // 0.00297% × 2
  assert.equal(c.stamp, 3);          // 0.003% buy side
  assert.equal(c.gst, 8.31);         // 18% on 40 + 5.94 + 0.2
  assert.equal(c.total, 82.45);
  assert.equal(intradayCharges(500, 0), null);
});

test('judge: capital-protection verdicts', () => {
  const good = {
    symbol: 'BEL', side: 1, entry: 427, stopPx: 423.6, entryMin: 600, prevClose: 424, qty: 147, riskPerShare: 3.4,
    tm: { avgR: 0.2, stopFirst: 35, sessions: 60 }, stress: { dd10: 5, trades: 20, riskPct: 0.5 },
    facts: { listAvailable: true, listing: { series: 'EQ', band: null }, banAvailable: true, inBan: false },
    charges: intradayCharges(427, 147), liquidity: { medianValue: 4e7 }, news: { eventRisk: null }, settings: { allowShort: true, blockedSymbols: '' },
  };
  assert.equal(judge(good).verdict, 'FAVOURABLE');
  const v = (o) => judge({ ...good, ...o });
  assert.equal(v({ tm: { ...good.tm, avgR: -0.01 } }).verdict, 'SKIP');
  assert.equal(v({ tm: { error: 'Only 5 full past sessions (needs 20).' } }).verdict, 'SKIP');
  assert.equal(v({ tm: { ...good.tm, avgR: 0.05 } }).verdict, 'MARGINAL');
  assert.equal(v({ facts: { ...good.facts, listing: { series: 'BE', band: 5 } } }).verdict, 'SKIP');
  assert.equal(v({ facts: { ...good.facts, listing: { series: 'EQ', band: 5 } } }).verdict, 'SKIP');   // can lock at circuit
  assert.equal(v({ facts: { ...good.facts, listing: { series: 'EQ', band: 20 } } }).verdict, 'MARGINAL');
  assert.equal(v({ facts: { ...good.facts, listing: { series: 'EQ', band: 20 } }, entry: 520, stopPx: 515 }).verdict, 'SKIP'); // beyond +20% limit
  assert.equal(v({ facts: { ...good.facts, inBan: true } }).verdict, 'SKIP');
  assert.equal(v({ news: { eventRisk: 'results news in the last 24 h' } }).verdict, 'SKIP');
  assert.equal(v({ entryMin: 15 * 60 }).verdict, 'SKIP');
  assert.equal(v({ entryMin: 9 * 60 + 20 }).verdict, 'MARGINAL');
  assert.equal(v({ riskPerShare: 0.5 }).verdict, 'SKIP');       // stop smaller than 3× charges per share
  assert.equal(v({ qty: 0, charges: null }).verdict, 'SKIP');
  assert.equal(v({ liquidity: { medianValue: 2e5 } }).verdict, 'SKIP'); // order is a big slice of a candle
  assert.equal(v({ side: -1, stopPx: 430.4, settings: { allowShort: false } }).verdict, 'SKIP');
  assert.equal(v({ stress: { ...good.stress, dd10: 25 } }).verdict, 'MARGINAL');
  assert.equal(v({ settings: { ...good.settings, riskPerTradePct: 1 } }).verdict, 'FAVOURABLE'); // informational only
  assert.equal(v({ entry: 470, stopPx: 466.6 }).verdict, 'SKIP'); // 10.8% from the previous close
  assert.equal(parseTime('10:07'), 605);
  assert.equal(parseTime('bad'), null);
});

// ---- swing picks: evidence gate, results dates, circuit bands, multi-day replay
import { replayDays } from '../src/lib/timemachine.js';
import { swingEvidence, judgeSwing, nseDay, protectSize, holdCalendarDays } from '../src/lib/swing-checks.js';
import { randomDaily } from './helpers.js';

test('swing evidence: the rule must still work over the last 12 months and 5 years', () => {
  const good = { stats: { n: 4760, avgR: 0.28, pf: 1.37 }, recent: { n: 611, avgR: 0.09, pf: 1.21 } };
  assert.equal(swingEvidence(good).pass, true);
  // Volume Breakout on 6 Dec 2026: great 5-year record, flat last 12 months -> research only
  const flat = swingEvidence({ stats: { n: 6871, avgR: 0.29, pf: 1.37 }, recent: { n: 1038, avgR: -0.02, pf: 1.0 } });
  assert.equal(flat.pass, false);
  assert.match(flat.reasons.join(' '), /average -0.02R/);
  assert.match(flat.reasons.join(' '), /profit factor 1.000 .*needs at least 1.20/);
  assert.equal(swingEvidence({ stats: { avgR: 0.3 }, recent: { n: 40, avgR: 0.5, pf: 2 } }).pass, false); // too few trades
  assert.equal(swingEvidence({ stats: { avgR: -0.01 }, recent: { n: 500, avgR: 0.2, pf: 1.5 } }).pass, false);
});

test('swing judge: results inside the hold, circuit bands and calendar gaps', () => {
  const row = { symbol: 'AKUMS', strategy: 'MACD Momentum', riskPct: 5 };
  const ev = { pass: true, reasons: [] };
  const facts = { listAvailable: true, listing: { series: 'EQ', band: 20 }, inBan: false };
  const base = { row, evidence: ev, facts, today: '2026-12-07', holdBars: 20 };
  assert.equal(judgeSwing(base).verdict, 'PICK');
  const results = [{ symbol: 'AKUMS', date: '2026-12-20', purpose: 'Financial Results' }];
  assert.equal(judgeSwing({ ...base, events: results }).verdict, 'RESEARCH');
  assert.equal(judgeSwing({ ...base, events: [{ ...results[0], date: '2027-02-20' }] }).verdict, 'PICK'); // after the hold
  assert.equal(judgeSwing({ ...base, events: [{ ...results[0], symbol: 'OTHER' }] }).verdict, 'PICK');
  const fund = judgeSwing({ ...base, events: [{ symbol: 'AKUMS', date: '2026-12-10', purpose: 'Fund Raising' }] });
  assert.equal(fund.verdict, 'PICK');
  assert.ok(fund.checks.some((c) => c.level === 'warn' && /Fund Raising/.test(c.text)));
  assert.equal(judgeSwing({ ...base, facts: { ...facts, listing: { series: 'EQ', band: 5 } } }).verdict, 'RESEARCH');
  assert.equal(judgeSwing({ ...base, evidence: { pass: false, reasons: ['x'] } }).verdict, 'RESEARCH');
  assert.ok(judgeSwing({ ...base, eventsAvailable: false }).checks.some((c) => c.level === 'warn' && /could not be loaded/.test(c.text)));
  assert.equal(judgeSwing({ ...base, replay: { avgR: -0.3, days: 20 } }).verdict, 'PICK'); // replay only warns
  assert.equal(nseDay('07-Dec-2026'), '2026-12-07');
  assert.equal(nseDay('1-Jan-2027'), '2027-01-01');
  assert.equal(holdCalendarDays(20), 30);
});

test('swing sizing: capital-protection risk, no leverage for delivery', () => {
  const s = { capital: 100000, riskPerTradePct: 1 };
  assert.deepEqual(protectSize(850.9, 807.76, s), { qty: 11, maxLoss: 474.54, riskPct: 0.5 }); // ₹500 / 43.14
  assert.equal(protectSize(2207, 2206, s).qty, 45); // capped by capital / price
});

test('swing time machine: deterministic, never uses the future, stop width matters', () => {
  const daily = randomDaily(400, 500);
  const before = istDate(daily[300].t);
  const a = replayDays({ candles: daily, beforeDate: before, entry: 500, stop: 475, hold: 20 });
  assert.deepEqual(a, replayDays({ candles: daily, beforeDate: before, entry: 500, stop: 475, hold: 20 }));
  assert.equal(a.sessions, 299);
  const tight = replayDays({ candles: daily, beforeDate: before, entry: 500, stop: 499, hold: 20 });
  assert.ok(tight.stopFirst > a.stopFirst);
  assert.match(replayDays({ candles: daily.slice(0, 50), beforeDate: before, entry: 500, stop: 475 }).error, /needs 120/);
});

// ---- watchlist, not proven
import { trendSide, watchScore, buildWatchlist } from '../src/lib/watchlist.js';

const anOf = (o = {}) => ({
  ind: { ema20: 105, ema50: 100, atr: 10, atrPct: 2, ...o.ind }, last: { c: 110, ...o.last },
  rating: { score: 40, label: 'Buy', ...o.rating }, levels: { pdh: 112, pdl: 104, cprRank: 0.5, ...o.levels }, patterns: o.patterns || [],
});

test('watchlist: trend side and confluence score', () => {
  assert.equal(trendSide(anOf()), 1);
  assert.equal(trendSide(anOf({ ind: { ema20: 95, ema50: 100 }, last: { c: 90 } })), -1);
  assert.equal(trendSide(anOf({ last: { c: 99 } })), 0); // uptrend EMAs but close below the 50-EMA
  const good = watchScore({ side: 1, an: anOf({ levels: { cprRank: 0.1 }, patterns: [{ name: 'NR7' }] }), outlookRank: 0.95, regimeScore: 45 });
  const bad = watchScore({ side: 1, an: anOf({ rating: { score: -40 } }), outlookRank: 0.2, regimeScore: -45 });
  assert.ok(good.score > bad.score);
  assert.ok(good.why.some((w) => /Narrow central pivot/.test(w)) && good.why.some((w) => /top 5%/.test(w)));
  assert.ok(bad.why.some((w) => /Against the market regime/.test(w)));
  assert.ok(watchScore({ side: 1, an: anOf(), distanceAtr: 3 }).score < watchScore({ side: 1, an: anOf(), distanceAtr: 0.2 }).score);
});

test('watchlist: levels, time windows and no chasing', () => {
  const rec = { symbol: 'TEST', name: 'Test', an: { ...anOf(), levels: { pdh: 505, pdl: 495, cprRank: 0.5 }, last: { c: 500 }, ind: { ema20: 502, ema50: 498, atr: 10, atrPct: 2 } }, pred: { nextSession: { rank: 0.8 } } };
  const per = [{ rec, prep, ltp: 500 }];
  const settings = { intradayCostPct: 0.15, allowShort: true };
  const [w] = buildWatchlist({ per, state: 'NO_SESSION', target: TODAY, settings, regime: { score: 40 } });
  assert.equal(w.action, 'BUY');
  assert.equal(w.trigger, 505);
  assert.equal(w.stop, 502);          // 0.3 × ATR below the trigger
  assert.equal(w.t1, 508);
  assert.equal(w.t2, 511);
  assert.equal(w.chase, 507.5);       // 0.25 × ATR beyond the trigger
  assert.equal(w.entryTime, '09:45');
  assert.equal(typeof w.timeMachine.avgR, 'number');
  assert.equal(buildWatchlist({ per, state: 'CLOSING', target: TODAY, settings }).length, 0);
  assert.equal(buildWatchlist({ per, state: 'LIVE', target: TODAY, settings, nowMs: at(13, 35) }).length, 0); // after 13:30
  const ran = buildWatchlist({ per: [{ ...per[0], ltp: 508 }], state: 'LIVE', target: TODAY, settings, nowMs: at(10, 0) });
  assert.equal(ran.length, 0);        // 3 above a 505 trigger > 0.25 × ATR: do not chase
  const live = buildWatchlist({ per: [{ ...per[0], ltp: 503 }], state: 'LIVE', target: TODAY, settings, nowMs: at(10, 2) });
  assert.equal(live[0].entryTime, '10:05');
  assert.equal(buildWatchlist({ per: [{ ...per[0], rec: { ...rec, an: { ...rec.an, ind: { ema20: 495, ema50: 498, atr: 10, atrPct: 2 }, last: { c: 490 } } } }], state: 'PRE', target: TODAY, settings: { ...settings, allowShort: false } }).length, 0);
});

// ---- deep analysis: fundamentals parser, sentiment, combining the evidence
import { parseScreener, scoreFundamentals } from '../src/lib/fundamentals.js';
import { headlineSentiment, newsMood } from '../src/lib/news.js';
import { combine } from '../src/lib/deep-analysis.js';
import { parseSurveillance } from '../src/lib/nse-lists.js';
import fs from 'node:fs';

test('fundamentals: Screener.in page parsing and the quality checklist', () => {
  const bel = parseScreener(fs.readFileSync(new URL('./fixtures/screener-bel.html', import.meta.url), 'utf8'));
  assert.equal(bel.ratios.marketCapCr, 307413);
  assert.equal(bel.ratios.roce, 36.4);
  assert.equal(bel.growth.sales.y5, 14);
  assert.equal(bel.growth.profit.y5, 24);
  assert.equal(bel.quarter.label, 'Sep 2026');
  assert.equal(bel.shareholding.promoters, 51.14);
  assert.equal(bel.debtToEquity, 0);
  assert.equal(bel.pros.length, 4);
  const s = scoreFundamentals(bel);
  assert.equal(s.tag, 'Quality');
  assert.equal(`${s.passed}/${s.of}`, '5/6');
  const bank = parseScreener(fs.readFileSync(new URL('./fixtures/screener-hdfcbank.html', import.meta.url), 'utf8'));
  assert.equal(bank.financial, true);
  assert.ok(scoreFundamentals(bank).tests.some((t) => /bank\/NBFC/.test(t.name)));
  const flagged = scoreFundamentals({ ...bel, debtToEquity: 2, shareholding: { ...bel.shareholding, promoters4q: -5 } });
  assert.equal(flagged.tag, 'Avoid for holding');
});

test('news sentiment: finance wording, recency weighting', () => {
  assert.equal(headlineSentiment('BEL bags Rs 500 crore order from Army').score, 1);
  assert.equal(headlineSentiment('Infosys Q3 profit falls 8%, misses estimates').score, -1);
  assert.equal(headlineSentiment('ED raids promoter of XYZ in fraud probe').score, -1);
  assert.equal(headlineSentiment('Label maker wins nothing').score, 0);
  const mood = newsMood([{ title: 'X wins big order', ageHours: 2 }, { title: 'X profit falls 30%', ageHours: 200 }]);
  assert.ok(mood.score > 0);            // the recent good news outweighs the old bad news
  assert.equal(mood.label, 'Positive');
  assert.equal(newsMood([]).label, 'No news');
});

test('deep analysis: combining evidence, vetoes and the "strong no"', () => {
  const c = (key, signal, weight = 1) => ({ key, label: key, signal, weight });
  const bull = [c('trend', 1, 2), c('rs', 0.7), c('model', 0.8), c('rating', 0.8), c('timemachine', 0.3), c('news', 0.1), c('fundamentals', 1), c('market', 0.7)];
  const evidence = { tmAvgR: 0.1, record: { pass: true } };
  assert.equal(combine(bull, [], evidence).stance, 'BUY');
  assert.equal(combine(bull).stance, 'WATCH');
  assert.equal(combine(bull, [], { ...evidence, tmAvgR: null }).stance, 'WATCH');
  assert.equal(combine(bull, [], { ...evidence, record: { pass: false } }).stance, 'WATCH');
  assert.equal(combine(bull, [], { ...evidence, blockers: ['Unverified close'] }).stance, 'WATCH');
  assert.equal(combine(bull, ['Results on 10 Dec']).stance, 'AVOID');               // a veto wins
  assert.equal(combine(bull.map((x) => (x.key === 'model' ? { ...x, signal: -0.9 } : x)), [], evidence).stance, 'WATCH');
  assert.equal(combine(bull, [], { ...evidence, tmAvgR: -0.1 }).stance, 'WATCH');
  assert.equal(combine(bull.map((x) => ({ ...x, signal: -x.signal }))).stance, 'AVOID');
  assert.equal(combine([c('trend', 0.1), c('rs', -0.1)]).stance, 'WAIT');
  assert.match(combine(bull.map((x, i) => (i > 3 ? { ...x, signal: null } : x))).confidence, /Low/); // half the data missing
});

test('surveillance lists: ASM and GSM parsing', () => {
  const m = parseSurveillance({ longterm: { data: [{ symbol: 'AAATECH', asmSurvIndicator: 'Stage I', survDesc: 'LTASM - Stage I' }] }, shortterm: { data: [] } },
    [{ symbol: 'AGSTRA', gsmStage: 'LXII', survDesc: 'IBC and GSM stage 0' }]);
  assert.equal(m.get('AAATECH').list, 'Long-term ASM');
  assert.equal(m.get('AGSTRA').list, 'GSM');
  assert.equal(m.get('BEL'), undefined);
});

import { capSectors, deepCandidates } from '../src/lib/deep-picks.js';
test('deep picks: at most 2 BUY calls per sector, candidates start with the swing picks', () => {
  const it = (symbol, industry, score) => ({ symbol, industry, score, stance: 'BUY', alerts: [{ level: 'good', text: 'buy' }], cautions: [] });
  const items = capSectors([it('A', 'Banks', 0.6), it('B', 'Banks', 0.7), it('C', 'Banks', 0.5), it('D', 'IT', 0.4)]);
  assert.deepEqual(items.filter((i) => i.stance === 'BUY').map((i) => i.symbol).sort(), ['A', 'B', 'D']);
  const c = items.find((i) => i.symbol === 'C');
  assert.equal(c.stance, 'WATCH');
  assert.equal(c.alerts.length, 0);   // no BUY alert for a capped stock
  const results = { swing: { buys: [{ symbol: 'PICK' }] }, stocks: [
    { s: 'LEAD', tr: { short: 'Up', medium: 'Up', long: 'Up' }, rs: 0.9, rt: 60, val: 50, close: 100, p5r: 0.9 },
    { s: 'WEAK', tr: { short: 'Up', medium: 'Down', long: 'Up' }, rs: 0.9, rt: 60, val: 50, close: 100, p5r: 0.99 }] };
  assert.deepEqual(deepCandidates(results, { swingMinValueCr: 10, minPrice: 20 }), ['PICK', 'LEAD']);
});

test('swing sizing: an unaffordable stop gives 0 shares (callers must not suggest it)', () => {
  assert.equal(protectSize(8175.67, 7785.62, { capital: 30000, riskPerTradePct: 1 }).qty, 0); // ₹390 a share > ₹150 budget
  assert.equal(protectSize(88.74, 83.87, { capital: 30000, riskPerTradePct: 1 }).qty, 30);
});
