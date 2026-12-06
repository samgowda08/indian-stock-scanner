// Runs the R&D lab off the server's main thread and saves the report.
import { parentPort, workerData } from 'node:worker_threads';
import path from 'node:path';
import { runLab } from './lib/research-lab.js';
import { CandleStore } from './lib/store.js';
import { DATA_DIR, readJson, writeJson } from './lib/util.js';

export const LAB_FILE = path.join(DATA_DIR, 'research', 'lab.json');

try {
  const { settings } = workerData;
  const results = await readJson(path.join(DATA_DIR, 'results', 'latest.json'));
  if (!results?.stocks?.length) throw new Error('Run a full scan first.');
  const store = new CandleStore();
  // liquid stocks only, the same screen as swing trades (today's list: survivorship bias, stated on the page)
  const symbols = results.stocks.filter((s) => !s.stale && s.val >= settings.swingMinValueCr && s.close >= settings.minPrice).map((s) => s.s);
  const stocks = [];
  for (let k = 0; k < symbols.length; k++) {
    const d = await store.load('d', symbols[k]);
    if (d?.candles?.length) stocks.push({ symbol: symbols[k], candles: d.candles });
    if (k % 100 === 0) parentPort.postMessage({ type: 'progress', frac: 0.4 * (k / symbols.length), msg: `Loading candles ${k}/${symbols.length}` });
  }
  const nifty = (await store.load('d', '^NSEI'))?.candles || null;
  const report = runLab(stocks, nifty, { costPct: settings.swingCostPct, onProgress: (k, n) => { if (k % 100 === 0) parentPort.postMessage({ type: 'progress', frac: 0.4 + 0.6 * (k / n), msg: `Testing ${k}/${n} stocks` }); } });
  report.ranAt = new Date().toISOString();
  report.basis = results.generatedAt;
  await writeJson(LAB_FILE, report);
  parentPort.postMessage({ type: 'done' });
} catch (e) {
  parentPort.postMessage({ type: 'error', error: e.message });
}
