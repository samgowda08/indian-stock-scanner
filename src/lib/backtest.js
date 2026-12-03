// Event-driven trade simulator shared by swing (daily) and intraday (5-minute) strategies.
//
// Rules that keep results honest:
//  * A setup detected on bar i uses data up to the CLOSE of bar i and is entered on bar i+1.
//  * 'open' entries fill at the next open; 'stop' entries fill only if price trades through the trigger.
//  * If stop and target are both touched inside one bar, the STOP is assumed to hit first.
//  * Gaps through a stop/target fill at the open (no free lunch on gaps).
//  * On an intrabar (stop-order) entry bar, only the stop can be hit, never the target.
//  * Round-trip costs (STT, brokerage, charges, slippage) are deducted from every trade.

/**
 * @param {{o:number[],h:number[],l:number[],c:number[],t:number[]}} bars
 * @param {Array<object|undefined>} signals signals[i] = setup detected at the close of bar i
 * @param {object} opts { costPct, sessionKey(i), eodBar(i), lastOfSession(i), noEntry(i) }
 */
export function backtest(bars, signals, opts = {}) {
  const { o, h, l, c, t } = bars;
  const n = c.length;
  const cost = (opts.costPct ?? 0.3) / 100;
  const trades = [];
  let pos = null, pending = null;

  const fillOrder = (s, j) => {
    let fill, intrabar = false;
    const gapLim = s.entry.maxGapAtr != null ? s.entry.maxGapAtr * s.atr : Infinity;
    if (s.entry.type === 'stop') {
      const trig = s.entry.price;
      if (s.side === 1) {
        if (o[j] >= trig) { if (o[j] - trig > gapLim) return null; fill = o[j]; }
        else if (h[j] >= trig) { fill = trig; intrabar = true; }
        else return null;
      } else {
        if (o[j] <= trig) { if (trig - o[j] > gapLim) return null; fill = o[j]; }
        else if (l[j] <= trig) { fill = trig; intrabar = true; }
        else return null;
      }
    } else {
      fill = o[j];
      if (s.side === 1 && fill - s.ref > gapLim) return null;
      if (s.side === -1 && s.ref - fill > gapLim) return null;
    }
    const risk = s.side === 1 ? fill - s.stop : s.stop - fill;
    if (!(risk > 0)) return null;
    if (s.maxRiskAtr && risk > s.maxRiskAtr * s.atr) return null;
    // An open that gaps most of the way to the stop leaves no room for the trade: skip it.
    if (risk < (s.minRiskAtr ?? 0.5) * s.atr) return null;
    return {
      s, side: s.side, entryIdx: j, entry: fill, stop: s.stop, risk, intrabar,
      target: s.targetR ? fill + s.side * s.targetR * risk : null,
    };
  };

  const checkExit = (p, j, entryBar) => {
    const { side, stop, target } = p;
    if (!entryBar) {
      if (opts.eodBar && opts.eodBar(j)) return { price: o[j], reason: 'eod' };
      if (side === 1 ? o[j] <= stop : o[j] >= stop) return { price: o[j], reason: 'stop' };
      if (target != null && (side === 1 ? o[j] >= target : o[j] <= target)) return { price: o[j], reason: 'target' };
    }
    const hitStop = side === 1 ? l[j] <= stop : h[j] >= stop;
    const hitTarget = target != null && (side === 1 ? h[j] >= target : l[j] <= target);
    if (hitStop) return { price: stop, reason: 'stop' };
    if (hitTarget && !(entryBar && p.intrabar)) return { price: target, reason: 'target' };
    if (p.s.exitRule && p.s.exitRule(j)) return { price: c[j], reason: 'rule' };
    if (j - p.entryIdx + 1 >= p.s.maxBars) return { price: c[j], reason: 'time' };
    if (opts.lastOfSession && opts.lastOfSession(j)) return { price: c[j], reason: 'eod' };
    return null;
  };

  const close = (p, j, ex) => {
    const net = p.side * (ex.price - p.entry) - cost * p.entry;
    trades.push({
      key: p.s.key, side: p.side, sigIdx: p.sigIdx, entryIdx: p.entryIdx, exitIdx: j,
      entryT: t[p.entryIdx], exitT: t[j], entry: p.entry, exit: ex.price, stop: p.stop, target: p.target,
      reason: ex.reason, retPct: (net / p.entry) * 100, r: net / p.risk, bars: j - p.entryIdx + 1,
    });
  };

  for (let j = 0; j < n; j++) {
    if (pending) {
      const pd = pending;
      pending = null;
      const sameSession = !opts.sessionKey || opts.sessionKey(j) === opts.sessionKey(pd.i);
      if (sameSession && !(opts.noEntry && opts.noEntry(j))) {
        const p = fillOrder(pd.s, j);
        if (p) {
          p.sigIdx = pd.i;
          pos = p;
          const ex = checkExit(pos, j, true);
          if (ex) { close(pos, j, ex); pos = null; }
        }
      }
    } else if (pos) {
      const ex = checkExit(pos, j, false);
      if (ex) { close(pos, j, ex); pos = null; }
    }
    if (!pos && signals[j] && j + 1 < n) pending = { i: j, s: signals[j] };
  }

  let open = null;
  if (pos) {
    const mark = c[n - 1];
    open = {
      key: pos.s.key, side: pos.side, sigIdx: pos.sigIdx, entryIdx: pos.entryIdx, entryT: t[pos.entryIdx],
      entry: pos.entry, stop: pos.stop, target: pos.target, risk: pos.risk, mark,
      unrealPct: ((pos.side * (mark - pos.entry) - cost * pos.entry) / pos.entry) * 100,
      barsHeld: n - pos.entryIdx,
    };
  }
  const last = signals[n - 1];
  const newSignal = !pos && last ? { ...stripFns(last), sigIdx: n - 1 } : null;
  return { trades, open, newSignal };
}

function stripFns(s) {
  const out = {};
  for (const [k, v] of Object.entries(s)) if (typeof v !== 'function') out[k] = v;
  return out;
}

// Re-run the actual entry rule with a fixed two-risk-unit take-profit. The
// original protective, rule, time and session exits still compete with it.
export function targetEvidence(bars, signals, opts, include = () => true) {
  const variant = signals.map(s => s ? { ...s, targetR: 2 } : s);
  const simulation = backtest(bars, variant, opts);
  const trades = simulation.trades.filter(include);
  const stats = tradeStats(trades);
  const recent = tradeStats(trades.slice(Math.floor(trades.length * 2 / 3)));
  return {
    n: stats.n, wins: stats.wins || 0, pf: stats.pf, avg: stats.expectancy,
    targets: trades.filter(t => t.reason === 'target').length,
    recentN: recent.n, recentAvg: recent.expectancy,
    open: !!simulation.open,
  };
}

export function tradeStats(trades) {
  const n = trades.length;
  if (!n) return { n: 0 };
  let sw = 0, sl = 0, wins = 0, sumR = 0, sumRet = 0, sumBars = 0;
  for (const tr of trades) {
    sumRet += tr.retPct; sumR += tr.r; sumBars += tr.bars;
    if (tr.retPct > 0) { wins++; sw += tr.retPct; } else sl -= tr.retPct;
  }
  const exp = sumRet / n;
  let v = 0;
  for (const tr of trades) v += (tr.retPct - exp) ** 2;
  const sd = n > 1 ? Math.sqrt(v / (n - 1)) : 0;
  let eq = 0, peak = 0, mdd = 0;
  for (const tr of trades) { eq += tr.retPct; if (eq > peak) peak = eq; if (peak - eq > mdd) mdd = peak - eq; }
  return {
    n, wins,
    winRate: (wins / n) * 100,
    avgWin: wins ? sw / wins : 0,
    avgLoss: n - wins ? -sl / (n - wins) : 0,
    pf: sl > 0 ? Math.min(sw / sl, 99) : sw > 0 ? 99 : 0,
    expectancy: exp,
    avgR: sumR / n,
    totalRet: eq,
    maxDD: mdd,
    tstat: sd > 0 ? exp / (sd / Math.sqrt(n)) : 0,
    avgBars: sumBars / n,
  };
}

/** Bayesian-style shrinkage of a stock's average R toward the strategy-wide prior. */
export function shrunkR(stats, priorR, k = 10) {
  if (!stats || !stats.n) return priorR ?? 0;
  return (stats.n * stats.avgR + k * (priorR ?? 0)) / (stats.n + k);
}
