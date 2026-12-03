// Runs a scan off the main thread so the web server stays responsive.
import { parentPort, workerData } from 'node:worker_threads';
import { runScan } from './lib/scanner.js';

const { settings, mode } = workerData;
let last = 0;
runScan({
  settings, mode,
  onProgress: (p) => {
    const now = Date.now();
    if (now - last > 250 || p.frac >= 1) { last = now; parentPort.postMessage({ type: 'progress', ...p }); }
  },
})
  .then((res) => parentPort.postMessage({ type: 'done', generatedAt: res.generatedAt, durationSec: res.durationSec }))
  .catch((e) => parentPort.postMessage({ type: 'error', error: e?.message || String(e), stack: e?.stack }));
