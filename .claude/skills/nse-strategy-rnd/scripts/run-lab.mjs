#!/usr/bin/env node
// Run the R&D lab in-process on the cached NSE daily candles and print the verdict per strategy.
// Usage: node run-lab.mjs [--only=KEY1,KEY2]
// Uses the same code as the app's R&D lab page (src/lib/research-lab.js), with the same pass rules.
import { runLab, STRATEGIES } from '../../../../src/lib/research-lab.js';
import { CandleStore } from '../../../../src/lib/store.js';
import { readJson, DATA_DIR } from '../../../../src/lib/util.js';
import { loadSettings } from '../../../../src/lib/settings.js';

const only = (process.argv.find((a) => a.startsWith('--only=')) || '').split('=')[1]?.split(',').filter(Boolean);
const settings = loadSettings();
const results = await readJson(`${DATA_DIR}/results/latest.json`);
if (!results?.stocks?.length) { console.log('No scan results yet: run a full scan in the app first.'); process.exit(2); }
const store = new CandleStore();
const symbols = results.stocks.filter((s) => !s.stale && s.val >= settings.swingMinValueCr && s.close >= settings.minPrice).map((s) => s.s);
const stocks = [];
for (const s of symbols) { const d = await store.load('d', s); if (d?.candles?.length) stocks.push({ symbol: s, candles: d.candles }); }
const nifty = (await store.load('d', '^NSEI'))?.candles || null;
if (only?.length) for (let k = STRATEGIES.length - 1; k >= 0; k--) if (!only.includes(STRATEGIES[k].key)) STRATEGIES.splice(k, 1);
const rep = runLab(stocks, nifty, { costPct: settings.swingCostPct });
console.log(`R&D lab · ${rep.stocks} liquid stocks · ${rep.period.from} → ${rep.period.to} · out-of-sample from ${rep.period.split} · costs ${rep.costPct}%`);
const f = (x) => (x?.n ? `${String(x.n).padStart(5)} trades  ${String(x.avgR).padStart(6)}R  PF ${String(x.pf).padStart(5)}  t ${String(x.tR).padStart(5)}` : '    0 trades');
for (const s of rep.strategies) {
  console.log(`\n${s.pass ? 'PASS' : 'FAIL'}  ${s.key}  ${s.name}`);
  console.log(`  in-sample      ${f(s.inSample)}`);
  console.log(`  out-of-sample  ${f(s.outOfSample)}`);
  console.log(`  last 12 months ${f(s.last12m)}`);
  console.log(`  random entries ${f(s.randomOos)}   edge over random ${s.edgeOverRandom}R · positive years ${Math.round(s.positiveYears * 100)}%`);
  if (!s.pass) console.log(`  why: ${s.reasons.join(' | ')}`);
}
