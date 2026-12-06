import { round } from './util.js';

// Where the NSE industry has a close index proxy. A sector comparison does
// not imply that the stock is an index constituent.
const sectorSymbols = {
  'Information Technology': '^CNXIT',
  'Automobile and Auto Components': '^CNXAUTO',
  'Fast Moving Consumer Goods': '^CNXFMCG',
  Healthcare: '^CNXPHARMA',
  'Metals & Mining': '^CNXMETAL',
  Realty: '^CNXREALTY',
  'Financial Services': 'NIFTY_FIN_SERVICE.NS',
  'Media Entertainment & Publication': '^CNXMEDIA',
  'Oil Gas & Consumable Fuels': '^CNXENERGY',
  Power: '^CNXENERGY',
};
const week = date => Math.floor((Date.parse(date + 'T00:00:00Z') / 86400000 + 3) / 7);
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const pctChange = (end, start) => (end / start - 1) * 100;

export function researchMarket(indices, nextSession) {
  const benchmark = indices.find(i => i.sym === '^NSEI')._A;
  const dates = benchmark.d;
  const weeks = dates.filter((date, i) => week(date) !== week(dates[i + 1] || nextSession)).slice(-200);
  const prices = new Map();
  for (const index of indices) {
    if (index._A) prices.set(index.sym, { name: index.name, closes: new Map(index._A.d.map((d, i) => [d, index._A.c[i]])) });
  }
  return { weeks, prices, asOf: dates.at(-1), starts: [20, 60, 250].map(n => dates.at(-n - 1)) };
}

export function chartResearch(A, industry, market, analysis, settings) {
  const close = A.c.at(-1), asOf = A.d.at(-1);
  const closes = new Map(A.d.map((d, i) => [d, A.c[i]]));
  const weeks = market.weeks.filter(d => d <= asOf);
  function weeklyAverage(window) {
    const sample = weeks.slice(-window).map(d => closes.get(d));
    return sample.length === window && sample.every(p => p > 0) ? round(mean(sample)) : null;
  }
  const weekly = { date: weeks.at(-1) || null, close: closes.get(weeks.at(-1)) ?? null,
    sma50: weeklyAverage(50), sma200: weeklyAverage(200) };
  const proxy = market.prices.get(sectorSymbols[industry]);
  const nifty = market.prices.get('^NSEI');
  const relative = market.starts.map(start => {
    const prev = closes.get(start);
    const stock = asOf === market.asOf && prev > 0 && close > 0 ? pctChange(close, prev) : null;
    function excess(index) {
      const first = index?.closes.get(start), last = index?.closes.get(asOf);
      return stock != null && first > 0 && last > 0 ? round(stock - pctChange(last, first)) : null;
    }
    return { stock: round(stock), nifty: excess(nifty), sector: excess(proxy) };
  });
  const previousHigh = Math.max(...A.h.slice(-21, -1));
  const previousLow = Math.min(...A.l.slice(-21, -1));
  const previousVolume = mean(A.v.slice(-21, -1));
  const volume = previousVolume > 0 ? round(A.v.at(-1) / previousVolume) : null;
  const structure = close > previousHigh ? 'Breakout' : close < previousLow ? 'Breakdown' : 'Inside range';
  const risks = [];
  if (asOf !== market.asOf) risks.push('Price data ends before the benchmark session.');
  if (analysis.liquidity.avgValCr < settings.swingMinValueCr) risks.push('Average turnover is below the scanner’s swing liquidity threshold.');
  if (analysis.ind.ema200 > close) risks.push('The daily close is below the 200-session EMA.');
  if (weekly.close != null && weekly.sma50 != null && weekly.close < weekly.sma50) risks.push('The weekly close is below its 50-week average.');
  if (structure === 'Breakdown') risks.push('The close broke below the previous 20-session low.');
  if (relative[1].sector != null && relative[1].sector < 0) risks.push('The stock lagged its sector proxy over 60 sessions.');
  return { asOf, weekly, relative, sector: proxy?.name ?? null, structure, volume, risks,
    upper: round(Math.max(...A.h.slice(-20))), lower: round(Math.min(...A.l.slice(-20))) };
}
