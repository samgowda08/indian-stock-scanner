// Technical indicators. All functions take plain number arrays and return arrays of the same
// length, with NaN during the warm-up period. Definitions follow TradingView/Wilder conventions
// (RMA seeded with an SMA), so values match what traders see on their charts.

const nanArr = (n) => new Array(n).fill(NaN);
const fin = Number.isFinite;

function firstFinite(src) {
  for (let i = 0; i < src.length; i++) if (fin(src[i])) return i;
  return -1;
}

export function sma(src, n) {
  const out = nanArr(src.length);
  let sum = 0, cnt = 0;
  for (let i = 0; i < src.length; i++) {
    const x = src[i];
    if (!fin(x)) { sum = 0; cnt = 0; continue; } // restart window after a gap
    sum += x; cnt++;
    if (cnt > n) { sum -= src[i - n]; cnt = n; }
    if (cnt === n) out[i] = sum / n;
  }
  return out;
}

function smoothed(src, n, alpha) {
  const out = nanArr(src.length);
  const f = firstFinite(src);
  if (f < 0 || src.length - f < n) return out;
  let s = 0;
  for (let i = f; i < f + n; i++) s += src[i];
  let prev = s / n;
  out[f + n - 1] = prev;
  for (let i = f + n; i < src.length; i++) {
    const x = src[i];
    if (fin(x)) prev = alpha * x + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}
/** Exponential moving average, seeded with the SMA of the first n values. */
export const ema = (src, n) => smoothed(src, n, 2 / (n + 1));
/** Wilder's moving average (RMA), seeded with the SMA of the first n values. */
export const rma = (src, n) => smoothed(src, n, 1 / n);

export function rsi(close, n = 14) {
  const len = close.length;
  const out = nanArr(len);
  if (len <= n) return out;
  let g = 0, l = 0;
  for (let i = 1; i <= n; i++) {
    const d = close[i] - close[i - 1];
    if (d > 0) g += d; else l -= d;
  }
  let ag = g / n, al = l / n;
  const val = () => (al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al));
  out[n] = val();
  for (let i = n + 1; i < len; i++) {
    const d = close[i] - close[i - 1];
    ag = (ag * (n - 1) + (d > 0 ? d : 0)) / n;
    al = (al * (n - 1) + (d < 0 ? -d : 0)) / n;
    out[i] = val();
  }
  return out;
}

/** True range; the first bar uses high - low. */
export function trueRange(h, l, c) {
  const out = new Array(c.length);
  for (let i = 0; i < c.length; i++) {
    out[i] = i === 0 ? h[i] - l[i]
      : Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
  }
  return out;
}
export const atr = (h, l, c, n = 14) => rma(trueRange(h, l, c), n);

/** Directional Movement Index (TradingView ta.dmi): returns { pdi, mdi, adx }. */
export function dmi(h, l, c, n = 14) {
  const len = c.length;
  const pdm = nanArr(len), mdm = nanArr(len), tr = nanArr(len);
  for (let i = 1; i < len; i++) {
    const up = h[i] - h[i - 1];
    const down = l[i - 1] - l[i];
    pdm[i] = up > down && up > 0 ? up : 0;
    mdm[i] = down > up && down > 0 ? down : 0;
    tr[i] = Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
  }
  const str = rma(tr, n), sp = rma(pdm, n), sm = rma(mdm, n);
  const pdi = nanArr(len), mdi = nanArr(len), dx = nanArr(len);
  for (let i = 0; i < len; i++) {
    if (!fin(str[i])) continue;
    pdi[i] = str[i] === 0 ? 0 : (100 * sp[i]) / str[i];
    mdi[i] = str[i] === 0 ? 0 : (100 * sm[i]) / str[i];
    const sum = pdi[i] + mdi[i];
    dx[i] = (100 * Math.abs(pdi[i] - mdi[i])) / (sum === 0 ? 1 : sum);
  }
  return { pdi, mdi, adx: rma(dx, n) };
}

export function macd(close, fast = 12, slow = 26, signal = 9) {
  const ef = ema(close, fast), es = ema(close, slow);
  const line = close.map((_, i) => (fin(ef[i]) && fin(es[i]) ? ef[i] - es[i] : NaN));
  const sig = ema(line, signal);
  const hist = line.map((x, i) => (fin(x) && fin(sig[i]) ? x - sig[i] : NaN));
  return { line, signal: sig, hist };
}

/** Rolling population standard deviation (TradingView ta.stdev). */
export function stdev(src, n) {
  const out = nanArr(src.length);
  for (let i = n - 1; i < src.length; i++) {
    let s = 0, ok = true;
    for (let k = i - n + 1; k <= i; k++) { if (!fin(src[k])) { ok = false; break; } s += src[k]; }
    if (!ok) continue;
    const m = s / n;
    let v = 0;
    for (let k = i - n + 1; k <= i; k++) v += (src[k] - m) ** 2;
    out[i] = Math.sqrt(v / n);
  }
  return out;
}

export function bollinger(close, n = 20, mult = 2) {
  const mid = sma(close, n), sd = stdev(close, n);
  const len = close.length;
  const upper = nanArr(len), lower = nanArr(len), pctB = nanArr(len), width = nanArr(len);
  for (let i = 0; i < len; i++) {
    if (!fin(mid[i]) || !fin(sd[i])) continue;
    upper[i] = mid[i] + mult * sd[i];
    lower[i] = mid[i] - mult * sd[i];
    const w = upper[i] - lower[i];
    pctB[i] = w === 0 ? 0.5 : (close[i] - lower[i]) / w;
    width[i] = mid[i] === 0 ? NaN : w / mid[i];
  }
  return { mid, upper, lower, pctB, width };
}

/** Supertrend (TradingView ta.supertrend semantics). dir: +1 bullish, -1 bearish. */
export function supertrend(h, l, c, period = 10, mult = 3) {
  const len = c.length;
  const a = atr(h, l, c, period);
  const line = nanArr(len), dir = new Array(len).fill(0);
  let prevUB = NaN, prevLB = NaN, prevST = NaN;
  for (let i = 0; i < len; i++) {
    if (!fin(a[i])) continue;
    const src = (h[i] + l[i]) / 2;
    let ub = src + mult * a[i], lb = src - mult * a[i];
    const pLB = fin(prevLB) ? prevLB : 0, pUB = fin(prevUB) ? prevUB : 0;
    const pc = i > 0 ? c[i - 1] : NaN;
    lb = lb > pLB || pc < pLB ? lb : pLB;
    ub = ub < pUB || pc > pUB ? ub : pUB;
    let tvDir; // TradingView convention: -1 = uptrend, 1 = downtrend
    if (i === 0 || !fin(a[i - 1])) tvDir = 1;
    else if (prevST === prevUB) tvDir = c[i] > ub ? -1 : 1;
    else tvDir = c[i] < lb ? 1 : -1;
    const st = tvDir === -1 ? lb : ub;
    line[i] = st;
    dir[i] = tvDir === -1 ? 1 : -1;
    prevUB = ub; prevLB = lb; prevST = st;
  }
  return { line, dir };
}

/**
 * Highest value over the window [i-n+1, i] (monotonic deque, O(n)).
 * With partial=true the window is allowed to be shorter at the start of the series.
 */
export function highest(src, n, partial = false) { return rollingExtreme(src, n, (a, b) => a >= b, partial); }
export function lowest(src, n, partial = false) { return rollingExtreme(src, n, (a, b) => a <= b, partial); }
function rollingExtreme(src, n, better, partial) {
  const out = nanArr(src.length);
  const dq = [];
  let head = 0;
  for (let i = 0; i < src.length; i++) {
    while (dq.length > head && better(src[i], src[dq[dq.length - 1]])) dq.pop();
    dq.push(i);
    while (dq[head] <= i - n) head++;
    if (partial || i >= n - 1) out[i] = src[dq[head]];
  }
  return out;
}

/** Slow stochastic: %K = SMA(raw, smoothK), %D = SMA(%K, smoothD). */
export function stochastic(h, l, c, n = 14, smoothK = 3, smoothD = 3) {
  const hh = highest(h, n), ll = lowest(l, n);
  const raw = c.map((x, i) => (fin(hh[i]) ? (hh[i] === ll[i] ? 50 : (100 * (x - ll[i])) / (hh[i] - ll[i])) : NaN));
  const k = sma(raw, smoothK);
  return { k, d: sma(k, smoothD) };
}

export function obv(c, v) {
  const out = new Array(c.length);
  let s = 0;
  for (let i = 0; i < c.length; i++) {
    if (i > 0) s += c[i] > c[i - 1] ? v[i] : c[i] < c[i - 1] ? -v[i] : 0;
    out[i] = s;
  }
  return out;
}

export function roc(src, n) {
  return src.map((x, i) => (i >= n && src[i - n] ? (x / src[i - n] - 1) * 100 : NaN));
}

/** Percentile rank (0..1) of src[i] within the trailing window of n values (inclusive). */
export function pctRank(src, n) {
  const out = nanArr(src.length);
  for (let i = n - 1; i < src.length; i++) {
    const x = src[i];
    if (!fin(x)) continue;
    let below = 0, cnt = 0;
    for (let k = i - n + 1; k <= i; k++) {
      if (!fin(src[k])) continue;
      cnt++;
      if (src[k] < x) below++;
    }
    if (cnt >= n * 0.8) out[i] = below / (cnt - 1 || 1);
  }
  return out;
}

/**
 * Session-anchored VWAP for intraday bars. sessionId[i] changes when a new session starts.
 * Falls back to the running mean of typical price while cumulative volume is zero.
 */
export function vwap(h, l, c, v, sessionId) {
  const out = nanArr(c.length);
  let pv = 0, vv = 0, tpSum = 0, tpN = 0, sid = null;
  for (let i = 0; i < c.length; i++) {
    if (sessionId[i] !== sid) { sid = sessionId[i]; pv = 0; vv = 0; tpSum = 0; tpN = 0; }
    const tp = (h[i] + l[i] + c[i]) / 3;
    const vol = v[i] > 0 ? v[i] : 0;
    pv += tp * vol; vv += vol; tpSum += tp; tpN++;
    out[i] = vv > 0 ? pv / vv : tpSum / tpN;
  }
  return out;
}

/** Compute the standard daily indicator set used across the app. */
export function computeDailyIndicators(bars) {
  const { o, h, l, c, v } = bars;
  const n = c.length;
  const m = macd(c);
  const d = dmi(h, l, c, 14);
  const bb = bollinger(c, 20, 2);
  const st = supertrend(h, l, c, 10, 3);
  const stoch = stochastic(h, l, c, 14, 3, 3);
  const volSma20 = sma(v, 20);
  const bbwAvg120 = sma(bb.width, 120);
  const clv = c.map((x, i) => (h[i] > l[i] ? (x - l[i]) / (h[i] - l[i]) : 0.5));
  const hh20 = highest(h, 20), ll20 = lowest(l, 20);
  return {
    n,
    ema10: ema(c, 10), ema20: ema(c, 20), ema50: ema(c, 50), ema100: ema(c, 100), ema200: ema(c, 200),
    sma5: sma(c, 5), sma200: sma(c, 200),
    rsi14: rsi(c, 14), rsi2: rsi(c, 2),
    atr14: atr(h, l, c, 14),
    macd: m.line, macdSig: m.signal, macdHist: m.hist,
    adx: d.adx, pdi: d.pdi, mdi: d.mdi,
    bbMid: bb.mid, bbUpper: bb.upper, bbLower: bb.lower, bbPctB: bb.pctB, bbWidth: bb.width,
    bbWidthRank: pctRank(bb.width, 120), bbWidthAvg120: bbwAvg120,
    st: st.line, stDir: st.dir,
    stochK: stoch.k, stochD: stoch.d,
    volSma20,
    obv: obv(c, v),
    roc5: roc(c, 5), roc20: roc(c, 20), roc60: roc(c, 60),
    clv,
    // prior-N extremes (exclude the current bar) for breakout tests
    hh20prev: hh20.map((_, i) => (i > 0 ? hh20[i - 1] : NaN)),
    ll20prev: ll20.map((_, i) => (i > 0 ? ll20[i - 1] : NaN)),
    // 52-week extremes; shorter window for recently listed stocks
    hh252: highest(h, 252, true), ll252: lowest(l, 252, true),
    o, h, l, c, v,
  };
}
