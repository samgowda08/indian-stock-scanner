import path from 'node:path';
import { DATA_DIR, readJson, writeJson } from './util.js';
import { parseCsv } from './universe.js';

const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

export function parseCloses(csv, date) {
  const [year, month, day] = date.split('-');
  const expected = day + '-' + months[Number(month)-1] + '-' + year;
  const [header, ...rows] = parseCsv(csv);
  const columns = Object.fromEntries((header || []).map((name,i) => [name.trim(),i]));
  const prices = {};
  for (const row of rows) {
    if (row[columns.DATE1]?.trim() !== expected || row[columns.SERIES]?.trim() !== 'EQ') continue;
    const symbol = row[columns.SYMBOL]?.trim(), price = Number(row[columns.CLOSE_PRICE]);
    if (symbol && Number.isFinite(price) && price > 0) prices[symbol] = price;
  }
  return prices;
}

let lastReport;
async function exchangeReport(date, offline = false) {
  if (lastReport?.date === date) return lastReport.prices;
  const file = path.join(DATA_DIR, 'exchange-closes', date + '.json');
  let prices = await readJson(file);
  if (!prices || !Object.keys(prices).length) {
    if (offline) return null;
    const suffix = date.split('-').reverse().join('');
    const url = 'https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_' + suffix + '.csv';
    try {
      const res = await fetch(url, {signal:AbortSignal.timeout(8000)});
      if (!res.ok) return null;
      prices = parseCloses(await res.text(), date);
      if (!Object.keys(prices).length) return null;
    } catch { return null; }
    await writeJson(file, prices).catch(() => {});
  }
  lastReport = {date, prices};
  return prices;
}

export async function verifySnapshot(results, report = exchangeReport, { offline = false } = {}) {
  const date = results.plan?.lastComplete;
  if (!date || results.simulatedAt) return;
  const prices = await report(date, offline);
  const blocked = new Set();
  let compared = 0, matched = 0;
  for (const stock of results.stocks) {
    const official = prices?.[stock.s];
    if (!Number.isFinite(official) || stock.date !== date || !Number.isFinite(stock.close)) {
      stock.closeIssue = 'A matching NSE EQ closing price is unavailable for the forecast basis.';
    } else {
      compared++;
      if (Math.round(100 * stock.close) === Math.round(100 * official)) { matched++; delete stock.closeIssue; continue; }
      stock.closeIssue = 'NSE reports a close of ₹' + official + ' while the chart shows ₹' + stock.close + '.';
    }
    blocked.add(stock.s);
  }
  results.closeVerification = {date, available:!!prices, compared, matched, total:results.stocks.length};
  const eligible = idea => !blocked.has(idea.symbol);
  const plan = results.tradePlan;
  if (plan) {
    plan.enterResearch = [...(plan.enterResearch || []), ...(plan.enter || []).filter(i => !eligible(i)).map(i => ({...i, suggested:false, status:'CHECK CLOSE'}))];
    for (const key of ['enter','nextLong','nextShort','watchLong','watchShort']) plan[key] = (plan[key] || []).filter(eligible);
  }
  if (results.intraday) {
    results.intraday.tradePlan = plan;
    for (const row of results.intraday.signals || []) {
      if (row.status === 'PENDING' && !eligible(row)) row.eligible = false;
    }
  }
  if (results.swing) results.swing.buys = results.swing.buys.filter(eligible);
  const expired = new Set();
  for (const item of results.deep?.items || []) {
    if (item.stance !== 'BUY' || (eligible(item) && item.record?.pass === true)) continue;
    item.stance = 'WATCH';
    item.headline = eligible(item) ? 'Refresh the breakout record before considering an entry.' : 'The NSE close check failed.';
    item.alerts = (item.alerts || []).filter(a => a.level !== 'good');
    expired.add(item.symbol);
  }
  if (results.deep) results.deep.alerts = (results.deep.alerts || []).filter(a => a.level !== 'good' || !expired.has(a.symbol));
}
