#!/usr/bin/env node
// Daily order brief from the running India Stock Scanner (default http://localhost:4500).
// Uses the SAME order-list logic as the app's ★ Orders page, so the brief can never disagree with it.
// Usage: node brief.mjs [--url=http://localhost:4500] [--json]
import { orderList } from '../../../../public/js/order-list.js';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
const base = arg('url', 'http://localhost:4500');
const asJson = process.argv.includes('--json');

const get = async (p) => {
  const res = await fetch(base + p, { headers: { 'Accept-Encoding': 'identity' }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`);
  return res.json();
};

const ist = new Date(Date.now() + 5.5 * 3600e3).toISOString().replace('T', ' ').slice(0, 16);
let results, settings, status, track = null, lab = null;
try {
  [results, { settings }, status] = await Promise.all([get('/api/results'), get('/api/settings'), get('/api/status')]);
  track = await get('/api/track').catch(() => null);
  lab = await get('/api/rnd').catch(() => null);
} catch (e) {
  console.log(`The app is not reachable at ${base} (${e.message}). Start it with india-stock-scanner\\restart.cmd and try again.`);
  process.exit(2);
}

const { orders, skipped, totals } = orderList(results, { settings });
const tp = results.tradePlan || {};
const out = {
  now: `${ist} IST`, scanAt: results.generatedAt, dataTo: results.plan?.lastComplete, marketState: tp.state, scanRunning: status?.job?.running || false,
  capital: settings.capital, riskPctPerTrade: Math.min(settings.riskPerTradePct, 0.5), maxTradesPerDay: settings.maxTradesPerDay,
  orders: orders.map((o) => ({ symbol: o.symbol, side: o.side, product: o.product, qty: o.qty, entryType: o.entry.label, entryPrice: o.entry.price, stopLoss: o.stop, target: o.target, maxLoss: o.maxLoss, validUntil: o.validUntil, steps: o.steps, why: o.why })),
  totals, leftOut: skipped,
  deepCounts: (results.deep?.items || []).reduce((m, i) => ((m[i.stance] = (m[i.stance] || 0) + 1), m), {}),
  trackRecord: track ? { verdict: track.summary.verdict, closed: track.summary.closed, avgR: track.summary.avgR, pnl: track.summary.pnl } : null,
  rndLab: lab?.report ? { ranAt: lab.report.ranAt, passed: lab.report.strategies.filter((s) => s.pass).map((s) => s.name) } : null,
};
if (asJson) { console.log(JSON.stringify(out, null, 2)); process.exit(0); }

console.log(`India Stock Scanner — order brief · ${out.now}`);
console.log(`Scan ${out.scanAt} · data to ${out.dataTo} close · market ${out.marketState}${out.scanRunning ? ' · a scan is running now' : ''}`);
console.log(`Capital ₹${out.capital} · risk ${out.riskPctPerTrade}% per trade · max ${out.maxTradesPerDay} trades/day\n`);
if (!orders.length) console.log('ORDERS: none. No stock passed every check for the current session.');
else {
  console.log(`ORDERS (${orders.length}) · total risk ₹${totals.maxLoss} · capital needed ₹${totals.capital}`);
  orders.forEach((o, k) => { console.log(`\n${k + 1}. ${o.side} ${o.symbol} · ${o.product} · qty ${o.qty} · max loss ₹${o.maxLoss}`); o.steps.forEach((s) => console.log(`   - ${s}`)); console.log(`   why: ${o.why}`); });
}
if (skipped.length) { console.log('\nLeft out:'); skipped.forEach((s) => console.log(`   ${s.symbol}: ${s.why}`)); }
console.log(`\nDeep analysis calls: ${JSON.stringify(out.deepCounts)}`);
if (out.trackRecord) console.log(`Track record: ${out.trackRecord.verdict}`);
if (out.rndLab) console.log(`R&D lab (${out.rndLab.ranAt}): ${out.rndLab.passed.length ? `passed: ${out.rndLab.passed.join(', ')}` : 'no strategy has passed'}`);
