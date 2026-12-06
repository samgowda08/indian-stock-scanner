// My portfolio, Market pulse and the extra chart readings (divergence, Fibonacci, Chandelier, corporate actions).
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHoldings, resolveHoldings, holdingCall } from '../src/lib/portfolio.js';
import { pivots, rsiDivergence, fibLevels, chandelier, classifyAction, exDay } from '../src/lib/technicals-plus.js';
import { marketMovers, marketRead } from '../src/lib/pulse.js';

test('portfolio: Groww statement with title rows, Zerodha CSV, pasted Excel rows and a typed list', () => {
  const groww = 'Holdings Statement\nName,Sampath\n\nStock Name,ISIN,Quantity,Average buy price,Buy value,Closing price\nBharat Electronics Ltd,INE263A01024,"1,000",210.5,210500,424.2\nITC Ltd,INE154A01025,50,410,20500,412\n';
  const g = parseHoldings(groww);
  assert.equal(g.error, null);
  assert.deepEqual(g.rows.map((r) => [r.isin, r.qty, r.avg]), [['INE263A01024', 1000, 210.5], ['INE154A01025', 50, 410]]);
  const zerodha = parseHoldings('Instrument,Qty.,Avg. cost,LTP\nNSE:SBIN-EQ,10,800.5,1130\nTCS,2,3500,2500\n');
  assert.deepEqual(zerodha.rows.map((r) => [r.symbol, r.qty]), [['SBIN', 10], ['TCS', 2]]);
  const tsv = parseHoldings('Symbol\tQuantity\tAverage price\nINFY\t5\t1500\n');
  assert.equal(tsv.rows[0].symbol, 'INFY');
  assert.match(parseHoldings('a,b\n1,2').error, /header row/);
});

test('portfolio: holdings resolve by symbol, ISIN, then company name', () => {
  const stocks = [{ s: 'BEL', n: 'Bharat Electronics Limited' }, { s: 'ITC', n: 'ITC Limited' }, { s: 'SBIN', n: 'State Bank of India' }];
  const isinMap = new Map([['INE263A01024', 'BEL']]);
  const r = resolveHoldings([{ isin: 'INE263A01024', qty: 1 }, { name: 'ITC Ltd', qty: 1 }, { symbol: 'SBIN', qty: 1 }, { symbol: 'NOPE', qty: 1 }], { stocks, isinMap });
  assert.deepEqual(r.map((x) => x.resolved), ['BEL', 'ITC', 'SBIN', null]);
});

test('portfolio: exits come first, then trims, adds only with every check passed', () => {
  const deep = (o = {}) => ({ verdict: { stance: 'WATCH', score: 0.3, headline: 'Watch only.' }, vetoes: [], events: [], price: { rsi: 55 }, swing: { trigger: 110, qty: 5, maxLoss: 140 }, technicals: { chandelierStop: 95, corporateActions: [] }, ...o });
  assert.equal(holdingCall({ deep: deep(), close: 100, weight: 10 }).call, 'HOLD');
  assert.equal(holdingCall({ deep: deep(), close: 94, weight: 10 }).call, 'EXIT');                                   // below the trailing stop
  assert.equal(holdingCall({ deep: deep({ vetoes: ['Under NSE surveillance: Long-term ASM Stage I.'] }), close: 100, weight: 10 }).call, 'EXIT');
  assert.equal(holdingCall({ deep: deep({ verdict: { stance: 'AVOID', score: -0.5, headline: 'Bearish' } }), close: 100, weight: 10 }).call, 'EXIT');
  assert.equal(holdingCall({ deep: deep(), close: 100, weight: 25 }).call, 'TRIM');                                  // concentration
  const fading = deep({ price: { rsi: 72 }, technicals: { chandelierStop: 95, corporateActions: [], divergence: { type: 'Bearish (regular)', bias: -1, barsAgo: 5 } } });
  assert.equal(holdingCall({ deep: fading, close: 100, weight: 10 }).call, 'TRIM');
  assert.equal(holdingCall({ deep: deep({ verdict: { stance: 'BUY', score: 0.6, headline: 'Buy' } }), close: 100, weight: 10 }).call, 'ADD');
  assert.equal(holdingCall({ deep: deep({ verdict: { stance: 'BUY', score: 0.6, headline: 'Buy' } }), close: 100, weight: 18 }).call, 'HOLD'); // already big enough
  const noted = holdingCall({ deep: deep({ events: [{ date: '2026-12-15', purpose: 'Financial Results', desc: '' }] }), close: 100, weight: 10 });
  assert.match(noted.notes.join(' '), /Results board meeting on 2026-12-15/);
});

test('chart readings: pivots, regular bearish and bullish RSI divergence', () => {
  // two swing highs: price higher high, RSI lower high → bearish divergence
  const H = [10, 11, 12, 15, 12, 11, 10, 11, 12, 13, 16, 13, 12, 11, 10];
  const L = H.map((x) => x - 1);
  const R = [50, 55, 60, 75, 60, 55, 50, 55, 58, 60, 68, 60, 55, 50, 45];
  assert.deepEqual(pivots(H, L, 3).highs, [3, 10]);
  const d = rsiDivergence(H, L, R, { lookback: 15 });
  assert.equal(d.type, 'Bearish (regular)');
  assert.deepEqual(d.price, [15, 16]);
  assert.equal(d.barsAgo, 4);
  const Hb = H.map((x) => 30 - x), Lb = Hb.map((x) => x - 1), Rb = R.map((x) => 100 - x); // mirror: lower low, higher RSI low
  assert.equal(rsiDivergence(Hb, Lb, Rb, { lookback: 15 }).type, 'Bullish (regular)');
  assert.equal(rsiDivergence(H, L, H.map((x) => x * 4), { lookback: 15 }), null);         // RSI agrees with price
});

test('chart readings: Fibonacci levels, Chandelier stop, corporate actions', () => {
  const C = [100, 110, 120, 130, 140, 150, 200, 180, 170], H = C.map((x) => x + 1), L = C.map((x) => x - 1);
  const f = fibLevels(H, L, C, { lookback: 9 });
  assert.equal(f.direction, 'up');
  assert.equal(f.swingHigh, 201);
  assert.equal(f.levels['50%'], 150);                           // halfway between 99 and 201
  assert.match(f.zone, /retracement/);
  assert.equal(chandelier([10, 12, 15, 14], [1, 1, 1, 2], { n: 3, mult: 3 }), 9);   // 15 − 3×2
  assert.equal(classifyAction('Bonus 1:1').kind, 'price-adjusting');
  assert.equal(classifyAction('Face Value Split (Sub-Division) - From Rs 10/- Per Share To Rs 2/- Per Share').kind, 'price-adjusting');
  assert.equal(classifyAction('Dividend - Rs 8 Per Share').kind, 'dividend');
  assert.equal(exDay('08-Dec-2026'), '2026-12-08');
});

test('market pulse: movers among liquid stocks and the plain-words read', () => {
  const stocks = [
    { s: 'A', chg: 5, vr: 3, val: 50, h52: -0.5 }, { s: 'B', chg: -4, vr: 1, val: 50, h52: -20 },
    { s: 'C', chg: 9, vr: 5, val: 2, h52: 0 }, { s: 'D', chg: 1, vr: 2.5, val: 80, h52: -3 }];
  const m = marketMovers(stocks, { minValueCr: 10, n: 2 });
  assert.equal(m.liquid, 3);                                     // C is illiquid
  assert.deepEqual(m.gainers.map((x) => x.symbol), ['A', 'D']);
  assert.deepEqual(m.losers.map((x) => x.symbol), ['B', 'D']);
  assert.deepEqual(m.unusualVolume.map((x) => x.symbol), ['A', 'D']);
  assert.deepEqual(m.nearHighs.map((x) => x.symbol), ['A']);
  const read = marketRead({ regime: { label: 'Bullish', score: 46, buySetupsActive: true, vix: { value: 22, chgPct: 8 } }, breadth: { above50: 53, above200: 44, advances: 100, declines: 300 }, fii: { date: '04-Dec-2026', fiiNetCr: -456, diiNetCr: 743 } });
  assert.match(read.join(' '), /broad selling/);
  assert.match(read.join(' '), /high fear/);
  assert.match(read.join(' '), /FII\/FPI sold ₹456 Cr/);
});
