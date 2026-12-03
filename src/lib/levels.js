// Price levels: classic floor pivots, Central Pivot Range (CPR), swing support/resistance.

/** Floor pivots + CPR for the NEXT session, computed from one session's high/low/close. */
export function pivots(H, L, C) {
  const P = (H + L + C) / 3;
  const bc = (H + L) / 2;
  const tc = 2 * P - bc;
  const TC = Math.max(tc, bc), BC = Math.min(tc, bc);
  return {
    P, TC, BC,
    R1: 2 * P - L, S1: 2 * P - H,
    R2: P + (H - L), S2: P - (H - L),
    R3: H + 2 * (P - L), S3: L - 2 * (H - P),
    cprWidthPct: ((TC - BC) / P) * 100,
  };
}

/** CPR width (%) series: value at i describes the CPR that applies to session i+1. */
export function cprWidthSeries(h, l, c) {
  return c.map((_, i) => pivots(h[i], l[i], c[i]).cprWidthPct);
}

/**
 * Support/resistance from confirmed swing pivots in the last `lookback` bars, clustered by
 * proximity. Only pivots with `right` bars after them are used (no look-ahead).
 */
export function swingLevels(h, l, c, atrNow, { lookback = 150, left = 3, right = 3, maxLevels = 3 } = {}) {
  const n = c.length;
  if (n < left + right + 2) return { supports: [], resistances: [] };
  const price = c[n - 1];
  const pts = [];
  for (let i = Math.max(left, n - lookback); i <= n - 1 - right; i++) {
    let isHigh = true, isLow = true;
    for (let k = i - left; k <= i + right; k++) {
      if (k === i) continue;
      if (h[k] >= h[i]) isHigh = false;
      if (l[k] <= l[i]) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) pts.push({ p: h[i], i });
    if (isLow) pts.push({ p: l[i], i });
  }
  if (!pts.length) return { supports: [], resistances: [] };
  const tol = Math.max(0.5 * (atrNow || 0), 0.006 * price);
  pts.sort((a, b) => a.p - b.p);
  const clusters = [];
  for (const pt of pts) {
    const cl = clusters[clusters.length - 1];
    if (cl && pt.p - cl.max <= tol) {
      cl.sum += pt.p; cl.cnt++; cl.max = pt.p; cl.lastIdx = Math.max(cl.lastIdx, pt.i);
    } else clusters.push({ sum: pt.p, cnt: 1, max: pt.p, lastIdx: pt.i });
  }
  const levels = clusters.map((cl) => ({
    price: cl.sum / cl.cnt,
    touches: cl.cnt,
    barsAgo: n - 1 - cl.lastIdx,
    strength: cl.cnt + Math.max(0, 1 - (n - 1 - cl.lastIdx) / lookback),
  }));
  const supports = levels.filter((x) => x.price < price).sort((a, b) => b.price - a.price).slice(0, maxLevels);
  const resistances = levels.filter((x) => x.price > price).sort((a, b) => a.price - b.price).slice(0, maxLevels);
  return { supports, resistances };
}
