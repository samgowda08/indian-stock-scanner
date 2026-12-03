// Stock page payload: chart series, indicator panes, backtest trades, levels, narrative.
import { istDate, round, IST_OFFSET_SEC } from './util.js';
import { toArrays, analyzeDaily, narrative } from './analysis.js';
import { SWING_STRATEGIES } from './strategies/swing.js';
import { ema, vwap } from './indicators.js';

const r2 = (x) => round(x, 2);
const fin = Number.isFinite;

function line(times, arr, from) {
  const out = [];
  for (let i = from; i < arr.length; i++) if (fin(arr[i])) out.push({ time: times[i], value: r2(arr[i]) });
  return out;
}

export async function stockDetail(symbol, results, store) {
  const d = await store.load('d', symbol);
  if (!d || !d.candles.length) return null;
  const settings = results?.settings || {};
  const plan = results?.plan;
  const bars = d.candles.map((b) => ({ ...b, d: istDate(b.t) }));
  const live = plan?.partialToday && bars[bars.length - 1].d === plan.status.date ? bars[bars.length - 1] : null;
  const complete = live ? bars.slice(0, -1) : bars;
  if (complete.length < 60) return null;
  const A = toArrays(complete);
  const bh = results?.market?.breadthHistory;
  const breadth = bh ? new Map(bh.dates.map((dt, k) => [dt, bh.values[k]])) : undefined;
  const an = analyzeDaily(A, { costPct: settings.swingCostPct ?? 0.35, detail: true, breadth });
  const x = an.x;
  const N = A.c.length;
  const from = Math.max(0, N - 750);
  const times = A.d;
  const candles = [];
  for (let i = from; i < N; i++) candles.push({ time: times[i], open: A.o[i], high: A.h[i], low: A.l[i], close: A.c[i], volume: A.v[i] });
  if (live) candles.push({ time: live.d, open: live.o, high: live.h, low: live.l, close: live.c, volume: live.v, live: true });
  const stLine = [];
  for (let i = from; i < N; i++) if (fin(x.st[i])) stLine.push({ time: times[i], value: r2(x.st[i]), dir: x.stDir[i] });
  const series = {
    candles,
    ema20: line(times, x.ema20, from), ema50: line(times, x.ema50, from), ema200: line(times, x.ema200, from),
    bbUpper: line(times, x.bbUpper, from), bbLower: line(times, x.bbLower, from),
    supertrend: stLine,
    rsi: line(times, x.rsi14, from),
    macd: line(times, x.macd, from), macdSignal: line(times, x.macdSig, from), macdHist: line(times, x.macdHist, from),
  };
  const firstTime = times[from];
  const strategies = SWING_STRATEGIES.map((s) => {
    // (recommended flag tells the UI which setups are trade calls vs research-only)
    const sw = an.swing[s.key];
    const trades = (sw.trades || []).map((t) => ({
      entryDate: istDate(t.entryT), exitDate: istDate(t.exitT), entry: r2(t.entry), exit: r2(t.exit),
      stop: r2(t.stop), target: r2(t.target), reason: t.reason, retPct: r2(t.retPct), r: r2(t.r), bars: t.bars,
    }));
    let eq = 0;
    const equity = trades.map((t) => ({ time: t.exitDate, value: r2((eq += t.retPct)) }));
    return {
      key: s.key, name: s.name, family: s.family, side: s.side, rule: s.rule, recommended: !!s.recommended, why: s.why || null,
      stats: sw.stats, trades, equity,
      open: sw.open ? { entryDate: istDate(sw.open.entryT), entry: r2(sw.open.entry), stop: r2(sw.open.stop), target: r2(sw.open.target), unrealPct: r2(sw.open.unrealPct), barsHeld: sw.open.barsHeld } : null,
      newSignal: sw.newSignal ? { entryType: sw.newSignal.entry.type, trigger: r2(sw.newSignal.entry.price ?? A.c[N - 1]), stop: r2(sw.newSignal.stop), targetR: sw.newSignal.targetR, exitNote: sw.newSignal.exitNote || null } : null,
    };
  });

  // intraday: last 3 sessions of 5-minute bars, times shifted to IST wall clock for the chart
  let intraday = null;
  const m5 = await store.load('m5', symbol);
  if (m5 && m5.candles.length) {
    const dates = [...new Set(m5.candles.map((b) => istDate(b.t)))];
    const keep = new Set(dates.slice(-3));
    const ib = m5.candles.filter((b) => keep.has(istDate(b.t)));
    const sid = ib.map((b) => istDate(b.t));
    const c = ib.map((b) => b.c);
    const vw = vwap(ib.map((b) => b.h), ib.map((b) => b.l), c, ib.map((b) => b.v), sid);
    const e9 = ema(c, 9), e21 = ema(c, 21);
    const T = ib.map((b) => b.t + IST_OFFSET_SEC);
    intraday = {
      sessions: [...keep],
      candles: ib.map((b, i) => ({ time: T[i], open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v })),
      vwap: vw.map((v, i) => ({ time: T[i], value: r2(v) })),
      ema9: e9.map((v, i) => (fin(v) ? { time: T[i], value: r2(v) } : null)).filter(Boolean),
      ema21: e21.map((v, i) => (fin(v) ? { time: T[i], value: r2(v) } : null)).filter(Boolean),
      signals: (results?.intraday?.signals || []).filter((s) => s.symbol === symbol),
      stats: results?.intraday?.stockStats?.[symbol] || null,
      focus: results?.intraday?.focus || null,
    };
  }

  const row = results?.stocks?.find((s) => s.s === symbol) || null;
  const { x: _omit, swing: _sw, ...anLite } = an;
  return {
    symbol, name: row?.n || d.meta?.name || symbol, industry: row?.ind || null, fno: row?.fno ?? null,
    row, analysis: anLite, narrative: narrative(an), firstTime,
    live: live ? { price: live.c, high: live.h, low: live.l, open: live.o, date: live.d } : null,
    series, strategies, intraday,
    swingSignals: (results?.swing?.buys || []).filter((s) => s.symbol === symbol),
    exitAlert: (results?.swing?.exits || []).find((s) => s.symbol === symbol) || null,
    running: (results?.swing?.running || []).filter((s) => s.symbol === symbol),
  };
}
