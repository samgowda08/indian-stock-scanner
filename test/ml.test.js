import test from 'node:test';
import assert from 'node:assert/strict';
import { auc, fitLogistic, sigmoidDot, fitScaler, evaluate } from '../src/lib/ml.js';
import { rng } from './helpers.js';

test('AUC: perfect, inverted, random-ish and ties', () => {
  assert.equal(auc([0.1, 0.2, 0.8, 0.9], [0, 0, 1, 1]), 1);
  assert.equal(auc([0.9, 0.8, 0.2, 0.1], [0, 0, 1, 1]), 0);
  assert.equal(auc([0.5, 0.5, 0.5, 0.5], [0, 1, 0, 1]), 0.5);
  // Mann-Whitney by hand: pos {0.4,0.8}, neg {0.3,0.6}: pairs (0.4>0.3),(0.4<0.6),(0.8>0.3),(0.8>0.6) = 3/4
  assert.equal(auc([0.3, 0.4, 0.6, 0.8], [0, 1, 0, 1]), 0.75);
});

test('logistic regression recovers known coefficients', () => {
  const r = rng(5);
  const N = 30000, dim = 2;
  const Z = new Float32Array(N * dim), y = new Float32Array(N);
  const gauss = () => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
  for (let i = 0; i < N; i++) {
    const a = gauss(), b = gauss();
    Z[i * 2] = a; Z[i * 2 + 1] = b;
    const p = 1 / (1 + Math.exp(-(0.5 + 1.0 * a - 2.0 * b)));
    y[i] = r() < p ? 1 : 0;
  }
  const rows = Array.from({ length: N }, (_, i) => i);
  const w = fitLogistic(Z, y, rows, dim, { l2: 1e-6 });
  assert.ok(Math.abs(w[0] - 1.0) < 0.08, `w0=${w[0]}`);
  assert.ok(Math.abs(w[1] + 2.0) < 0.1, `w1=${w[1]}`);
  assert.ok(Math.abs(w[2] - 0.5) < 0.08, `b=${w[2]}`);
  const p = sigmoidDot(w, [1, 0], dim);
  assert.ok(Math.abs(p - 1 / (1 + Math.exp(-1.5))) < 0.05);
});

test('scaler ignores NaN and evaluate() reports sane metrics', () => {
  const F = new Float32Array([1, NaN, 3, 5, 5, NaN]);
  const sc = fitScaler(F, [0, 1, 2], 2);
  // rows: [1, NaN], [3, 5], [5, NaN] -> column means 3 and 5
  assert.ok(Math.abs(sc.mean[0] - 3) < 1e-9 && Math.abs(sc.mean[1] - 5) < 1e-9);
  const preds = [];
  for (let d = 0; d < 30; d++) for (let k = 0; k < 40; k++) {
    const p = k / 40;
    preds.push({ p, y: p > 0.5 ? 1 : 0, r: p - 0.5, date: d });
  }
  const ev = evaluate(preds);
  assert.equal(ev.auc, 1);
  assert.ok(ev.topDecile.avgRetPct > 0 && ev.bottomDecile.avgRetPct < 0);
  assert.equal(ev.calib.length, 10);
});
