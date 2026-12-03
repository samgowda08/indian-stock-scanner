// Command line:
//   node src/cli.js scan [--mode=full|intraday] [--offline] [--universe=NIFTY500]
//   node src/cli.js scan --mode=intraday --at="2026-12-03 11:00"   (replay: what the app showed then)
import { runScan } from './lib/scanner.js';
import { loadSettings } from './lib/settings.js';
import { DATA_DIR, istToUnix } from './lib/util.js';

const args = process.argv.slice(2);
const cmd = args[0] || 'scan';
const opt = Object.fromEntries(args.slice(1).filter((a) => a.startsWith('--')).map((a) => {
  const i = a.indexOf('=');
  return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1).replace(/^"|"$/g, '')];
}));

function parseAt(s) {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})$/.exec(String(s).trim());
  if (!m) throw new Error('--at must look like "2026-12-03 11:00" (IST)');
  return istToUnix(m[1], Number(m[2]) * 60 + Number(m[3])) * 1000;
}

if (cmd === 'scan') {
  const settings = { ...loadSettings() };
  if (opt.universe) settings.universe = opt.universe;
  const simulate = !!opt.at;
  const nowMs = simulate ? parseAt(opt.at) : Date.now();
  console.log(`Data folder: ${DATA_DIR}${simulate ? `  ·  REPLAY at ${opt.at} IST (cached data only)` : ''}`);
  let lastMsg = '';
  const t0 = Date.now();
  runScan({
    settings, mode: opt.mode || 'full', offline: !!opt.offline, nowMs, simulate,
    onProgress: ({ frac, msg }) => {
      if (msg !== lastMsg) { lastMsg = msg; process.stdout.write(`\r[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s ${(frac * 100).toFixed(0).padStart(3)}%] ${msg.padEnd(70)}`); }
    },
  }).then((r) => {
    process.stdout.write('\n');
    console.log(`Universe ${r.universe.label}: ${r.universe.analyzed}/${r.universe.total} analysed, ${r.universe.failed.length} failed`);
    console.log(`Plan: today ${r.plan.today.date} (${r.plan.today.state}), tomorrow ${r.plan.tomorrow.date} (${r.plan.tomorrow.horizon}${r.plan.tomorrow.provisional ? ', provisional' : ''}), last complete ${r.plan.lastComplete}`);
    console.log(`Regime: ${r.market.regime.label} (${r.market.regime.score}); breadth >50EMA ${r.market.breadth.above50}%`);
    console.log(`Swing: ${r.swing.buys.length} buy setups, ${r.swing.exits.length} exit alerts, ${r.swing.running.length} running`);
    console.log(`Intraday: focus ${r.intraday.focus}, ${r.intraday.signals.length} signals, ${r.intraday.watch.length} watchlist`);
    const tp = r.tradePlan;
    if (tp) {
      console.log(`Trade plan [${tp.state}] for ${tp.target}: enter ${tp.enter.length}, in trade ${tp.active.length}, watch ${tp.watchLong.length} buy / ${tp.watchShort.length} short, done ${tp.done.length}, next-session ${tp.nextLong.length} buy / ${tp.nextShort.length} short; last candle ${tp.lastBar || '—'}`);
      for (const i of [...tp.enter, ...tp.active].slice(0, 8)) console.log(`  ${i.status.padEnd(9)} ${i.action.padEnd(10)} ${i.symbol.padEnd(12)} ${i.setup} · entry ${i.entry} stop ${i.stop} · ${i.grade} ${i.score}`);
    }
    for (const [h, m] of Object.entries(r.model.horizons)) {
      const v = m.validation;
      if (v) console.log(`Model ${h}: AUC(beat median) ${v.auc.toFixed(3)}, AUC(up/down) ${v.aucAbs?.toFixed(3)}, top-decile ${v.topDecile?.avgRetPct.toFixed(3)}% vs bottom ${v.bottomDecile?.avgRetPct.toFixed(3)}%, spread t=${v.spreadT?.toFixed(2)}`);
    }
    console.log(`Yahoo requests ${r.fetch.requests}, retries ${r.fetch.retries}, failures ${r.fetch.failures}; took ${r.durationSec}s`);
  }).catch((e) => { console.error('\nScan failed:', e.stack || e.message); process.exit(1); });
} else {
  console.log('Usage: node src/cli.js scan [--mode=full|intraday] [--offline] [--universe=NIFTY500] [--at="YYYY-MM-DD HH:MM"]');
}
