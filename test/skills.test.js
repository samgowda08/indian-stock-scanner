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
