// Stock-selection model: pooled, L2-regularised logistic regression on scale-free technical
// features, validated with purged walk-forward splits, then refit on the most recent window.
//
// Label = "does this stock BEAT THE MEDIAN stock of the universe over the horizon?" Research on
// NIFTY 500 showed that predicting plain up/down mostly learns the (unpredictable) market
// direction and had no stock-picking power (top-minus-bottom decile spread ≈ 0), while the
// relative label gave a statistically significant spread (≈ +0.11%/day, t ≈ 2.2).
// Horizons: h1 = next session, h2 = the session after next, h5 = next 5 sessions.

const fin = Number.isFinite;
const clip = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

export const FEATURES = [
  ['r1n', '1-day return (vol-adjusted)'],
  ['r5n', '5-day return (vol-adjusted)'],
  ['r20n', '20-day return (vol-adjusted)'],
  ['d20', 'Distance from 20-EMA (ATRs)'],
  ['d50', 'Distance from 50-EMA (ATRs)'],
  ['d200', 'Distance from 200-EMA (ATRs)'],
  ['rsi14', 'RSI(14)'],
  ['rsi2', 'RSI(2) short-term stretch'],
  ['macdh', 'MACD histogram'],
  ['adx', 'Trend strength (ADX)'],
  ['di', 'Directional bias (+DI − −DI)'],
  ['bbp', 'Position in Bollinger Bands'],
  ['bbw', 'Bollinger width vs normal'],
  ['vol', 'Volume vs 20-day average'],
  ['clv', 'Close location in day range'],
  ['gap', 'Opening gap'],
  ['body', 'Candle body'],
  ['rng', 'Day range vs ATR'],
  ['hi52', 'Distance from 52-week high'],
  ['lo52', 'Distance from 52-week low'],
  ['st', 'Supertrend direction'],
  ['stoch', 'Stochastic %K'],
  ['atrp', 'Volatility (ATR %)'],
  ['rs20', '20-day strength vs NIFTY'],
  ['rsRank', 'Momentum rank in universe'],
  ['m_r1n', 'NIFTY 1-day move'],
  ['m_r5n', 'NIFTY 5-day move'],
  ['m_d50', 'NIFTY vs its 50-EMA'],
  ['m_vix', 'India VIX level'],
  ['m_vixchg', 'India VIX 5-day change'],
  ['x_trend_rsi2', 'Dip/spike within trend'],
  ['x_r1_vix', 'Move × volatility regime'],
];
export const D = FEATURES.length;
const IDX = Object.fromEntries(FEATURES.map(([k], i) => [k, i]));
export const RS_RANK_IDX = IDX.rsRank;
export const WARMUP = 200;

/** Market context per date from NIFTY 50 and India VIX daily data. */
export function marketContext(nx, niftyDates, vixBars) {
  const map = new Map();
  const vixByDate = new Map(vixBars.map((b) => [b.d, b.c]));
  let lastVix = NaN;
  const vixSeries = [];
  for (let i = 0; i < niftyDates.length; i++) {
    const v = vixByDate.get(niftyDates[i]);
    if (fin(v)) lastVix = v;
    vixSeries.push(lastVix);
  }
  for (let i = 0; i < niftyDates.length; i++) {
    const c = nx.c, atrp = nx.atr14[i] / c[i];
    const r1 = i >= 1 ? c[i] / c[i - 1] - 1 : NaN;
    const r5 = i >= 5 ? c[i] / c[i - 5] - 1 : NaN;
    const r20 = i >= 20 ? c[i] / c[i - 20] - 1 : NaN;
    const vix = vixSeries[i], vix5 = i >= 5 ? vixSeries[i - 5] : NaN;
    map.set(niftyDates[i], {
      m_r1n: clip(r1 / atrp, -6, 6),
      m_r5n: clip(r5 / (atrp * Math.sqrt(5)), -6, 6),
      m_d50: clip((c[i] - nx.ema50[i]) / nx.atr14[i], -15, 15),
      m_vix: fin(vix) ? Math.log(vix / 15) : NaN,
      m_vixchg: fin(vix) && fin(vix5) && vix5 > 0 ? clip(vix / vix5 - 1, -1, 2) : NaN,
      r20,
    });
  }
  return map;
}

/** Feature rows (Float32Array n×D, NaN = unavailable) and 20-day returns for ranking. */
export function stockFeatures(x, dates, mkt) {
  const n = x.c.length;
  const F = new Float32Array(n * D).fill(NaN);
  const r20arr = new Float64Array(n).fill(NaN);
  const { o, h, l, c, v } = x;
  for (let i = 1; i < n; i++) {
    const atr = x.atr14[i];
    if (!fin(atr) || atr <= 0) continue;
    const atrp = atr / c[i];
    const m = mkt.get(dates[i]) || {};
    const r1 = c[i] / c[i - 1] - 1;
    const r5 = i >= 5 ? c[i] / c[i - 5] - 1 : NaN;
    const r20 = i >= 20 ? c[i] / c[i - 20] - 1 : NaN;
    r20arr[i] = r20;
    const f = {
      r1n: clip(r1 / atrp, -8, 8),
      r5n: clip(r5 / (atrp * Math.sqrt(5)), -8, 8),
      r20n: clip(r20 / (atrp * Math.sqrt(20)), -8, 8),
      d20: clip((c[i] - x.ema20[i]) / atr, -15, 15),
      d50: clip((c[i] - x.ema50[i]) / atr, -15, 15),
      d200: clip((c[i] - x.ema200[i]) / atr, -25, 25),
      rsi14: (x.rsi14[i] - 50) / 50,
      rsi2: (x.rsi2[i] - 50) / 50,
      macdh: clip(x.macdHist[i] / atr, -3, 3),
      adx: x.adx[i] / 50,
      di: (x.pdi[i] - x.mdi[i]) / 50,
      bbp: clip(x.bbPctB[i] - 0.5, -2, 2),
      bbw: fin(x.bbWidthAvg120[i]) && x.bbWidthAvg120[i] > 0 ? clip(Math.log(x.bbWidth[i] / x.bbWidthAvg120[i]), -2, 2) : NaN,
      vol: fin(x.volSma20[i]) ? clip(Math.log((v[i] + 1) / (x.volSma20[i] + 1)), -3, 3) : NaN,
      clv: 2 * x.clv[i] - 1,
      gap: clip((o[i] - c[i - 1]) / atr, -5, 5),
      body: clip((c[i] - o[i]) / atr, -5, 5),
      rng: clip((h[i] - l[i]) / atr, 0, 6),
      hi52: clip(c[i] / x.hh252[i] - 1, -1, 0),
      lo52: clip(Math.log(c[i] / x.ll252[i]), 0, 3),
      st: x.stDir[i] || NaN,
      stoch: (x.stochK[i] - 50) / 50,
      atrp: clip(atrp * 100, 0, 15),
      rs20: fin(m.r20) ? clip(r20 - m.r20, -1, 1) : NaN,
      rsRank: NaN, // filled cross-sectionally
      m_r1n: m.m_r1n, m_r5n: m.m_r5n, m_d50: m.m_d50, m_vix: m.m_vix, m_vixchg: m.m_vixchg,
    };
    f.x_trend_rsi2 = fin(x.ema200[i]) ? Math.sign(c[i] - x.ema200[i]) * f.rsi2 : NaN;
    f.x_r1_vix = fin(m.m_vix) ? f.r1n * m.m_vix : NaN;
    const off = i * D;
    for (let k = 0; k < D; k++) {
      const val = f[FEATURES[k][0]];
      F[off + k] = fin(val) ? val : NaN;
    }
  }
  return { F, r20: r20arr };
}

/** Labels and forward returns for each horizon (NaN where the future is unknown). */
export function stockLabels(c) {
  const n = c.length;
  const y = { h1: new Float32Array(n).fill(NaN), h2: new Float32Array(n).fill(NaN), h5: new Float32Array(n).fill(NaN) };
  const r = { h1: new Float32Array(n).fill(NaN), h2: new Float32Array(n).fill(NaN), h5: new Float32Array(n).fill(NaN) };
  for (let i = 0; i < n; i++) {
    if (i + 1 < n) { r.h1[i] = c[i + 1] / c[i] - 1; y.h1[i] = c[i + 1] > c[i] ? 1 : 0; }
    if (i + 2 < n) { r.h2[i] = c[i + 2] / c[i + 1] - 1; y.h2[i] = c[i + 2] > c[i + 1] ? 1 : 0; }
    if (i + 5 < n) { r.h5[i] = c[i + 5] / c[i] - 1; y.h5[i] = c[i + 5] > c[i] ? 1 : 0; }
  }
  return { y, r };
}
export const HORIZON_STEPS = { h1: 1, h2: 2, h5: 5 };

// ---------------------------------------------------------------- logistic regression

function cholSolve(A, b, P) {
  const L = new Float64Array(P * P);
  for (let i = 0; i < P; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * P + j];
      for (let k = 0; k < j; k++) s -= L[i * P + k] * L[j * P + k];
      if (i === j) L[i * P + i] = Math.sqrt(Math.max(s, 1e-12));
      else L[i * P + j] = s / L[j * P + j];
    }
  }
  const z = new Float64Array(P);
  for (let i = 0; i < P; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= L[i * P + k] * z[k];
    z[i] = s / L[i * P + i];
  }
  const x = new Float64Array(P);
  for (let i = P - 1; i >= 0; i--) {
    let s = z[i];
    for (let k = i + 1; k < P; k++) s -= L[k * P + i] * x[k];
    x[i] = s / L[i * P + i];
  }
  return x;
}

/**
 * Newton/IRLS fit. Z: standardized Float32Array (N×dim), y: labels (0/1), rows: indices to use.
 * Returns weights (dim + 1, bias last).
 */
export function fitLogistic(Z, y, rows, dim, { l2 = null, maxIter = 15, tol = 1e-6 } = {}) {
  const P = dim + 1;
  const lambda = l2 ?? Math.max(1, rows.length * 1e-4);
  const w = new Float64Array(P);
  for (let it = 0; it < maxIter; it++) {
    const g = new Float64Array(P), H = new Float64Array(P * P);
    const xr = new Float64Array(P);
    xr[dim] = 1;
    for (let q = 0; q < rows.length; q++) {
      const r = rows[q], off = r * dim;
      let z = w[dim];
      for (let k = 0; k < dim; k++) { xr[k] = Z[off + k]; z += w[k] * xr[k]; }
      const p = 1 / (1 + Math.exp(-z));
      const e = p - y[r];
      const wt = Math.max(p * (1 - p), 1e-6);
      for (let a = 0; a < P; a++) {
        const xa = xr[a];
        g[a] += e * xa;
        const wxa = wt * xa, row = a * P;
        for (let b = a; b < P; b++) H[row + b] += wxa * xr[b];
      }
    }
    for (let a = 0; a < P; a++) for (let b = 0; b < a; b++) H[a * P + b] = H[b * P + a];
    for (let a = 0; a < dim; a++) { g[a] += lambda * w[a]; H[a * P + a] += lambda; }
    const step = cholSolve(H, g, P);
    let maxStep = 0;
    for (let k = 0; k < P; k++) { w[k] -= step[k]; maxStep = Math.max(maxStep, Math.abs(step[k])); }
    if (maxStep < tol) break;
  }
  return w;
}

export function sigmoidDot(w, zrow, dim) {
  let z = w[dim];
  for (let k = 0; k < dim; k++) z += w[k] * zrow[k];
  return 1 / (1 + Math.exp(-z));
}

/** Column means/stds over the given rows (NaNs ignored). */
export function fitScaler(F, rows, dim) {
  const mean = new Float64Array(dim), sd = new Float64Array(dim), cnt = new Float64Array(dim);
  for (const r of rows) for (let k = 0; k < dim; k++) { const v = F[r * dim + k]; if (fin(v)) { mean[k] += v; cnt[k]++; } }
  for (let k = 0; k < dim; k++) mean[k] = cnt[k] ? mean[k] / cnt[k] : 0;
  for (const r of rows) for (let k = 0; k < dim; k++) { const v = F[r * dim + k]; if (fin(v)) sd[k] += (v - mean[k]) ** 2; }
  for (let k = 0; k < dim; k++) sd[k] = cnt[k] > 1 ? Math.sqrt(sd[k] / (cnt[k] - 1)) || 1 : 1;
  return { mean: Array.from(mean), sd: Array.from(sd) };
}

/** Standardize one raw feature row; missing values map to 0 (the training mean). */
export function scaleRow(raw, scaler, out = new Float64Array(raw.length)) {
  for (let k = 0; k < raw.length; k++) {
    const v = raw[k];
    out[k] = fin(v) ? clip((v - scaler.mean[k]) / scaler.sd[k], -5, 5) : 0;
  }
  return out;
}

// ---------------------------------------------------------------- metrics

export function auc(scores, labels) {
  const idx = scores.map((_, i) => i).sort((a, b) => scores[a] - scores[b]);
  let nPos = 0, nNeg = 0, sumRanks = 0;
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && scores[idx[j + 1]] === scores[idx[i]]) j++;
    const avgRank = (i + j + 2) / 2; // 1-based average rank for ties
    for (let k = i; k <= j; k++) if (labels[idx[k]] === 1) sumRanks += avgRank;
    i = j + 1;
  }
  for (const y of labels) { if (y === 1) nPos++; else nNeg++; }
  if (!nPos || !nNeg) return NaN;
  return (sumRanks - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

/** Out-of-sample evaluation summary: discrimination, calibration, and stock-selection spread. */
export function evaluate(preds) {
  // preds: [{p, y, r, date}]
  const n = preds.length;
  if (!n) return null;
  const ps = preds.map((x) => x.p), ys = preds.map((x) => x.y);
  let correct = 0, brier = 0, base = 0;
  for (const x of preds) { correct += (x.p >= 0.5 ? 1 : 0) === x.y ? 1 : 0; brier += (x.p - x.y) ** 2; base += x.y; }
  const sorted = [...preds].sort((a, b) => a.p - b.p);
  const calib = [];
  for (let b = 0; b < 10; b++) {
    const seg = sorted.slice(Math.floor((b * n) / 10), Math.floor(((b + 1) * n) / 10));
    if (!seg.length) continue;
    calib.push({
      p: seg.reduce((s, x) => s + x.p, 0) / seg.length,
      freq: seg.reduce((s, x) => s + x.y, 0) / seg.length,
      ret: (seg.reduce((s, x) => s + x.r, 0) / seg.length) * 100,
      n: seg.length,
    });
  }
  // per-date top/bottom decile (what a stock picker would have experienced)
  const byDate = new Map();
  for (const x of preds) { if (!byDate.has(x.date)) byDate.set(x.date, []); byDate.get(x.date).push(x); }
  let topRet = 0, botRet = 0, allRet = 0, topHit = 0, botHit = 0, days = 0;
  for (const arr of byDate.values()) {
    if (arr.length < 20) continue;
    arr.sort((a, b) => b.p - a.p);
    const k = Math.max(1, Math.floor(arr.length / 10));
    const top = arr.slice(0, k), bot = arr.slice(-k);
    topRet += top.reduce((s, x) => s + x.r, 0) / k;
    botRet += bot.reduce((s, x) => s + x.r, 0) / k;
    allRet += arr.reduce((s, x) => s + x.r, 0) / arr.length;
    topHit += top.reduce((s, x) => s + x.y, 0) / k;
    botHit += bot.reduce((s, x) => s + (1 - x.y), 0) / k;
    days++;
  }
  const conf = (lo, hi) => {
    const seg = preds.filter((x) => x.p >= lo && x.p < hi);
    return {
      n: seg.length, share: (seg.length / n) * 100,
      upRate: seg.length ? (seg.reduce((s, x) => s + x.y, 0) / seg.length) * 100 : null,
      avgRetPct: seg.length ? (seg.reduce((s, x) => s + x.r, 0) / seg.length) * 100 : null,
    };
  };
  // daily top-minus-bottom spread t-stat (sampled every `step` days to avoid overlap)
  const spreads = [];
  for (const arr of byDate.values()) {
    if (arr.length < 20) continue;
    const k = Math.max(1, Math.floor(arr.length / 10));
    spreads.push(arr.slice(0, k).reduce((s, x) => s + x.r, 0) / k - arr.slice(-k).reduce((s, x) => s + x.r, 0) / k);
  }
  const step = preds.step || 1;
  const sp = spreads.filter((_, j) => j % step === 0);
  const spMean = sp.reduce((s, v) => s + v, 0) / (sp.length || 1);
  const spSd = Math.sqrt(sp.reduce((s, v) => s + (v - spMean) ** 2, 0) / Math.max(1, sp.length - 1));
  const hasAbs = preds.every((x) => x.yAbs === 0 || x.yAbs === 1);
  return {
    n, days,
    auc: auc(ps, ys),
    aucAbs: hasAbs ? auc(ps, preds.map((x) => x.yAbs)) : null,
    spreadPct: spreads.length ? (spreads.reduce((s, v) => s + v, 0) / spreads.length) * 100 : null,
    spreadT: sp.length > 2 && spSd > 0 ? spMean / (spSd / Math.sqrt(sp.length)) : null,
    topBeatsBottomPct: spreads.length ? (spreads.filter((v) => v > 0).length / spreads.length) * 100 : null,
    accuracy: (correct / n) * 100,
    baseUpRate: (base / n) * 100,
    brier: brier / n,
    calib,
    topDecile: days ? { avgRetPct: (topRet / days) * 100, hitPct: (topHit / days) * 100 } : null,
    bottomDecile: days ? { avgRetPct: (botRet / days) * 100, downHitPct: (botHit / days) * 100 } : null,
    universeAvgRetPct: days ? (allRet / days) * 100 : null,
    bands: { strongUp: conf(0.6, 1.01), up: conf(0.55, 0.6), neutral: conf(0.45, 0.55), down: conf(0.4, 0.45), strongDown: conf(0, 0.4) },
  };
}

/** Relative labels: 1 if the row's forward return beats the median of all rows on the same date. */
export function relativeLabels(r, dateIdx, N) {
  const byDate = new Map();
  for (let q = 0; q < N; q++) {
    if (!fin(r[q])) continue;
    let a = byDate.get(dateIdx[q]);
    if (!a) byDate.set(dateIdx[q], (a = []));
    a.push(q);
  }
  const y = new Float32Array(N).fill(NaN);
  for (const rows of byDate.values()) {
    if (rows.length < 10) continue;
    const vals = rows.map((q) => r[q]).sort((a, b) => a - b);
    const m = vals.length;
    const med = m % 2 ? vals[(m - 1) / 2] : (vals[m / 2 - 1] + vals[m / 2]) / 2;
    for (const q of rows) y[q] = r[q] > med ? 1 : 0;
  }
  return y;
}

/**
 * Train one horizon. data: { F (N×D raw), dateIdx (Int32Array), y (relative labels), yAbs, r, N, nDates }.
 * Returns { scaler, w, validation, trainRows }.
 */
export function trainHorizon(data, horizon, { folds = 3, testDates = 252, purge = 6, maxTrainDates = 750 } = {}) {
  const { F, dateIdx, N, nDates } = data;
  const y = data.y[horizon], r = data.r[horizon], yAbs = data.yAbs?.[horizon];
  const steps = HORIZON_STEPS[horizon];
  const lastLabeled = nDates - 1 - steps;
  const usable = [];
  for (let q = 0; q < N; q++) if (fin(y[q]) && dateIdx[q] <= lastLabeled) usable.push(q);
  const Z = new Float32Array(N * D);
  const tmp = new Float64Array(D);
  const scaleInto = (rows, scaler) => {
    for (const q of rows) {
      scaleRow(F.subarray(q * D, q * D + D), scaler, tmp);
      Z.set(tmp, q * D);
    }
  };
  // walk-forward validation
  const oos = [];
  const testStart = Math.max(0, lastLabeled - testDates + 1);
  const foldLen = Math.ceil((lastLabeled - testStart + 1) / folds);
  for (let f = 0; f < folds; f++) {
    const a = testStart + f * foldLen, b = Math.min(lastLabeled, a + foldLen - 1);
    if (a > b) continue;
    const trainRows = usable.filter((q) => dateIdx[q] < a - purge && dateIdx[q] >= a - purge - maxTrainDates);
    const testRows = usable.filter((q) => dateIdx[q] >= a && dateIdx[q] <= b);
    if (trainRows.length < 5000 || !testRows.length) continue;
    const scaler = fitScaler(F, trainRows, D);
    scaleInto(trainRows, scaler);
    scaleInto(testRows, scaler);
    const w = fitLogistic(Z, y, trainRows, D);
    for (const q of testRows) {
      oos.push({ p: sigmoidDot(w, Z.subarray(q * D, q * D + D), D), y: y[q], yAbs: yAbs ? yAbs[q] : undefined, r: r[q], date: dateIdx[q] });
    }
  }
  oos.step = horizon === 'h5' ? 5 : 1; // only the 5-day labels overlap day to day
  // final model on the most recent window
  const finalRows = usable.filter((q) => dateIdx[q] > lastLabeled - maxTrainDates);
  const scaler = fitScaler(F, finalRows, D);
  scaleInto(finalRows, scaler);
  const w = fitLogistic(Z, y, finalRows, D);
  return { scaler, w: Array.from(w), validation: evaluate(oos), trainRows: finalRows.length, label: 'beats-median' };
}

/** Probability + top feature contributions for one raw feature row. */
export function predictRow(model, raw) {
  const z = scaleRow(raw, model.scaler);
  const p = sigmoidDot(model.w, z, D);
  const contrib = [];
  for (let k = 0; k < D; k++) contrib.push({ k: FEATURES[k][0], label: FEATURES[k][1], v: model.w[k] * z[k] });
  contrib.sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
  return { p, drivers: contrib.slice(0, 5).map((c) => ({ label: c.label, effect: c.v > 0 ? 'up' : 'down', weight: Math.round(c.v * 1000) / 1000 })) };
}
