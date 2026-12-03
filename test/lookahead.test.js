// No-look-ahead guarantees: anything computed for bar i must be identical whether or not
// bars after i exist. This catches accidental use of future data in indicators, setups and features.
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeDailyIndicators } from '../src/lib/indicators.js';
import { toArrays } from '../src/lib/analysis.js';
import { SWING_STRATEGIES, swingSignals } from '../src/lib/strategies/swing.js';
import { prepareIntraday, analyzeIntraday, INTRADAY_STRATEGIES } from '../src/lib/strategies/intraday.js';
import { stockFeatures, marketContext, D } from '../src/lib/ml.js';
import { randomDaily, randomIntraday } from './helpers.js';
import { istDate } from '../src/lib/util.js';

const same = (a, b, msg) => {
  if (Number.isNaN(a) && Number.isNaN(b)) return;
  assert.ok(Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)), `${msg}: ${a} vs ${b}`);
};

const full = randomDaily(700, 21).map((b) => ({ ...b, d: istDate(b.t) }));

test('swing setups never depend on future bars', () => {
  const xFull = computeDailyIndicators(toArrays(full));
  let fired = 0;
  for (const cut of [250, 333, 480, 612]) {
    const xCut = computeDailyIndicators(toArrays(full.slice(0, cut)));
    for (const strat of SWING_STRATEGIES) {
      const sf = swingSignals(strat, xFull), sc = swingSignals(strat, xCut);
      for (let i = 0; i < cut; i++) {
        assert.equal(!!sf[i], !!sc[i], `${strat.key} existence differs at ${i} (cut ${cut})`);
        if (sf[i]) {
          fired++;
          same(sf[i].stop, sc[i].stop, `${strat.key} stop @${i}`);
          if (sf[i].entry.price != null) same(sf[i].entry.price, sc[i].entry.price, `${strat.key} trigger @${i}`);
        }
      }
    }
  }
  assert.ok(fired > 20, `expected the synthetic data to trigger setups (got ${fired})`);
});

test('ML features never depend on future bars', () => {
  const A = toArrays(full);
  const nx = computeDailyIndicators(A);
  const mkt = marketContext(nx, A.d, A.d.map((d, k) => ({ d, c: 15 + (k % 7) })));
  const fFull = stockFeatures(nx, A.d, mkt).F;
  for (const cut of [260, 515]) {
    const Ac = toArrays(full.slice(0, cut));
    const xc = computeDailyIndicators(Ac);
    const fCut = stockFeatures(xc, Ac.d, mkt).F;
    for (let i = 0; i < cut; i++) for (let k = 0; k < D; k++) same(fCut[i * D + k], fFull[i * D + k], `feature ${k} @${i}`);
  }
});

test('intraday setups and trades of earlier sessions are unaffected by later bars', () => {
  const daily = randomDaily(120, 4);
  // align daily dates to precede the intraday sessions
  const dA = toArrays(daily);
  const dx = computeDailyIndicators(dA);
  const ctxDaily = { d: dA.d, h: dA.h, l: dA.l, c: dA.c, atr14: dx.atr14, ema20: dx.ema20, ema50: dx.ema50 };
  const lastDaily = dA.d[dA.d.length - 1];
  const start = new Date(Date.parse(lastDaily + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const bars = randomIntraday(40, 9, start, dA.c[dA.c.length - 1]);
  const fullRes = analyzeIntraday(prepareIntraday(bars, ctxDaily), { costPct: 0.1 });
  const cutDate = istDate(bars[75 * 30].t);
  const cutBars = bars.filter((b) => istDate(b.t) < cutDate);
  const cutRes = analyzeIntraday(prepareIntraday(cutBars, ctxDaily), { costPct: 0.1 });
  let compared = 0;
  for (const s of INTRADAY_STRATEGIES) {
    const a = fullRes.results[s.key], b = cutRes.results[s.key];
    for (let i = 0; i < cutBars.length; i++) {
      assert.equal(!!a.signals[i], !!b.signals[i], `${s.key} signal existence differs at ${i}`);
      if (a.signals[i]) { compared++; same(a.signals[i].stop, b.signals[i].stop, `${s.key} stop @${i}`); }
    }
    const before = (arr) => arr.filter((tr) => istDate(tr.entryT) < istDate(cutBars[cutBars.length - 1].t));
    assert.deepEqual(before(a.trades).map((t) => [t.entryIdx, t.exitIdx, t.reason]), before(b.trades).map((t) => [t.entryIdx, t.exitIdx, t.reason]), `${s.key} trades differ`);
  }
  assert.ok(compared > 0, 'expected some intraday setups on synthetic data');
});
