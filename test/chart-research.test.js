import test from 'node:test';
import assert from 'node:assert/strict';
import { researchMarket, chartResearch } from '../src/lib/chart-research.js';
import { randomDaily } from './helpers.js';
import { addDays, istDate } from '../src/lib/util.js';

const dates = randomDaily(303).map(b => istDate(b.t)); // Monday through the final Wednesday
const prices = dates.map((d, i) => i === dates.length - 1 ? 120 : 100);
const A = { d: dates, c: prices, h: prices.map(c => c+1), l: prices.map(c => c-1), v: dates.map(() => 100) };
const ind = { ind: { ema200: 115 }, liquidity: { avgValCr: 1 } };
const settings = { swingMinValueCr: 5 };
function benchmarks(sectorDates = dates) {
  return researchMarket([
    { sym: '^NSEI', name: 'NIFTY 50', _A: { d: dates, c: dates.map(() => 500) } },
    { sym: '^CNXIT', name: 'NIFTY IT', _A: { d: sectorDates, c: sectorDates.map(d => d === dates.at(-1) ? 210 : 200) } },
  ], addDays(dates.at(-1), 1));
}
test('weekly bars exclude the partial week and relative strength uses common benchmark dates', () => {
  const research = chartResearch(A, 'Information Technology', benchmarks(), ind, settings);
  assert.equal(research.weekly.date, dates.at(-4));
  assert.equal(research.weekly.sma50, 100);
  assert.equal(research.weekly.sma200, null);
  assert.deepEqual(research.relative[1], { stock: 20, nifty: 20, sector: 15 });
  assert.equal(research.structure, 'Breakout');
  assert.equal(research.volume, 1);
  assert.equal(research.upper, 121);
  assert.ok(research.risks.some(r => r.includes('turnover')));
});
test('unknown sector, missing reference prices and stale stock data do not imply zero excess return', () => {
  const partialMarket = benchmarks(dates.filter(d => d !== dates.at(-61)));
  assert.equal(chartResearch(A, 'Information Technology', partialMarket, ind, settings).relative[1].sector, null);
  assert.equal(chartResearch(A, 'Other', partialMarket, ind, settings).sector, null);
  const stale = Object.fromEntries(Object.entries(A).map(([key, arr]) => [key, arr.slice(0,-1)]));
  const record = chartResearch(stale, 'Other', partialMarket, ind, settings);
  assert.deepEqual(record.relative[1], { stock: null, sector: null, nifty: null });
  assert.ok(record.risks.some(r => r.includes('benchmark session')));
});
