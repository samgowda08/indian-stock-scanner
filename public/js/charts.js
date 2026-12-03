// Charts: TradingView Lightweight Charts for price panes; small SVG/HTML charts for the rest.
// Marks follow the house rules: 2px lines, hairline solid grids, legend for >1 series,
// tooltips on hover, and every value also reachable in a table.
import { h, sv, fmt, showTip, hideTip, tipLine } from './util.js';

const LWC = window.LightweightCharts;
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
export function colors() {
  return {
    surface: css('--surface'), ink: css('--ink'), ink2: css('--ink-2'), muted: css('--muted'), grid: css('--grid'), axis: css('--axis'),
    s1: css('--s1'), s2: css('--s2'), s3: css('--s3'), s4: css('--s4'), s7: css('--s7'), up: css('--up'), down: css('--down'),
  };
}
const alpha = (hex, a) => {
  const m = hex.replace('#', '');
  const n = parseInt(m.length === 3 ? m.split('').map((c) => c + c).join('') : m, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};
const priceFmt = (p) => p.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function baseChart(el, c, { intraday = false } = {}) {
  return LWC.createChart(el, {
    autoSize: true,
    layout: {
      background: { type: LWC.ColorType.Solid, color: c.surface }, textColor: c.muted, fontSize: 11,
      fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif', attributionLogo: true,
      panes: { separatorColor: c.grid, separatorHoverColor: alpha(c.s1, 0.25), enableResize: true },
    },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.axis },
    timeScale: { borderColor: c.axis, timeVisible: intraday, secondsVisible: false, rightOffset: 4 },
    crosshair: { mode: LWC.CrosshairMode.Normal },
    localization: { priceFormatter: priceFmt },
  });
}
const lineOpts = (color, width = 2, extra = {}) => ({ color, lineWidth: width, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, ...extra });

/**
 * Daily or intraday price chart with indicator panes.
 * data: { candles, lines: [{ key, label, color, data, width, dashed }], supertrend?, rsi?, macd? }
 */
export function priceChart(el, data, { markers = [], priceLines = [], height = 560, intraday = false } = {}) {
  const c = colors();
  el.replaceChildren();
  el.style.height = `${height}px`;
  const chart = baseChart(el, c, { intraday });
  const candle = chart.addSeries(LWC.CandlestickSeries, {
    upColor: c.up, downColor: c.down, borderUpColor: c.up, borderDownColor: c.down, wickUpColor: c.up, wickDownColor: c.down,
    priceLineVisible: false,
  });
  candle.setData(data.candles.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })));
  const vol = chart.addSeries(LWC.HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
  chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
  vol.setData(data.candles.map((b) => ({ time: b.time, value: b.volume, color: alpha(b.close >= b.open ? c.up : c.down, 0.28) })));
  const legendSeries = [];
  for (const ln of data.lines || []) {
    const s = chart.addSeries(LWC.LineSeries, lineOpts(ln.color, ln.width ?? 2, ln.dashed ? { lineStyle: LWC.LineStyle.Dashed } : {}));
    s.setData(ln.data);
    legendSeries.push({ series: s, label: ln.label, color: ln.color, map: new Map(ln.data.map((p) => [p.time, p.value])) });
  }
  if (data.supertrend?.length) {
    // two series so the line breaks cleanly when the direction flips
    const upS = chart.addSeries(LWC.LineSeries, lineOpts(c.up, 2, { lineType: LWC.LineType.WithSteps }));
    const dnS = chart.addSeries(LWC.LineSeries, lineOpts(c.down, 2, { lineType: LWC.LineType.WithSteps }));
    upS.setData(data.supertrend.map((p) => (p.dir === 1 ? { time: p.time, value: p.value } : { time: p.time })));
    dnS.setData(data.supertrend.map((p) => (p.dir === -1 ? { time: p.time, value: p.value } : { time: p.time })));
    const stMap = new Map(data.supertrend.map((p) => [p.time, p]));
    legendSeries.push({ label: 'Supertrend', color: c.up, map: new Map([...stMap].map(([k, v]) => [k, v.value])), dirMap: stMap });
  }
  let paneIdx = 0;
  if (data.rsi?.length) {
    paneIdx++;
    const rs = chart.addSeries(LWC.LineSeries, lineOpts(c.s1, 2, { lastValueVisible: true }), paneIdx);
    rs.setData(data.rsi);
    for (const lvl of [70, 30]) rs.createPriceLine({ price: lvl, color: c.muted, lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, axisLabelVisible: true, title: '' });
    chart.panes()[paneIdx].setHeight(110);
  }
  if (data.macd?.line?.length) {
    paneIdx++;
    const hist = chart.addSeries(LWC.HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, paneIdx);
    hist.setData(data.macd.hist.map((p) => ({ time: p.time, value: p.value, color: alpha(p.value >= 0 ? c.up : c.down, 0.45) })));
    chart.addSeries(LWC.LineSeries, lineOpts(c.s1, 2), paneIdx).setData(data.macd.line);
    chart.addSeries(LWC.LineSeries, lineOpts(c.s2, 2), paneIdx).setData(data.macd.signal);
    chart.panes()[paneIdx].setHeight(120);
  }
  if (markers.length) LWC.createSeriesMarkers(candle, markers);
  for (const pl of priceLines) {
    candle.createPriceLine({ price: pl.price, color: pl.color, lineWidth: 1, lineStyle: pl.solid ? LWC.LineStyle.Solid : LWC.LineStyle.Dashed, axisLabelVisible: true, title: pl.title });
  }

  // legend (identity + values at the crosshair, or the latest values)
  const legend = h('div', { class: 'chart-legend', 'aria-hidden': 'true' });
  el.style.position = 'relative';
  el.appendChild(legend);
  const candleMap = new Map(data.candles.map((b) => [b.time, b]));
  const lastTime = data.candles[data.candles.length - 1]?.time;
  function renderLegend(time) {
    const b = candleMap.get(time) || candleMap.get(lastTime);
    const items = [];
    if (b) {
      const chg = b.close - b.open;
      items.push(h('span', { class: 'k' }, 'O ', h('b', null, priceFmt(b.open)), ' H ', h('b', null, priceFmt(b.high)), ' L ', h('b', null, priceFmt(b.low)), ' C ', h('b', null, priceFmt(b.close)),
        h('span', { class: chg >= 0 ? 'pos' : 'neg' }, ` ${chg >= 0 ? '▲' : '▼'}`)));
    }
    for (const ls of legendSeries) {
      const v = ls.map.get(time ?? lastTime);
      let color = ls.color;
      if (ls.dirMap) { const p = ls.dirMap.get(time ?? lastTime); if (p) color = p.dir === 1 ? c.up : c.down; }
      items.push(h('span', { class: 'k' }, h('i', { style: { background: color } }), ls.label, ' ', h('b', null, v != null ? priceFmt(v) : '—')));
    }
    legend.replaceChildren(...items);
  }
  renderLegend(null);
  chart.subscribeCrosshairMove((param) => renderLegend(param?.time ?? null));
  chart.timeScale().fitContent();
  if (!intraday && data.candles.length > 260) {
    const n = data.candles.length;
    chart.timeScale().setVisibleLogicalRange({ from: n - 260, to: n + 4 });
  }
  return { chart, destroy: () => chart.remove() };
}

/** Cumulative return (sum of trade %) line for a strategy backtest. */
export function equityChart(el, points, height = 220) {
  const c = colors();
  el.replaceChildren();
  el.style.height = `${height}px`;
  const chart = baseChart(el, c);
  const s = chart.addSeries(LWC.BaselineSeries, {
    baseValue: { type: 'price', price: 0 }, lineWidth: 2,
    topLineColor: c.up, topFillColor1: alpha(c.up, 0.12), topFillColor2: alpha(c.up, 0.02),
    bottomLineColor: c.down, bottomFillColor1: alpha(c.down, 0.02), bottomFillColor2: alpha(c.down, 0.12),
    priceFormat: { type: 'custom', formatter: (v) => `${v.toFixed(1)}%` }, priceLineVisible: false,
  });
  // one point per day: if several trades closed the same day keep the last cumulative value
  const byDay = new Map();
  for (const p of points) byDay.set(p.time, p.value);
  s.setData([...byDay].map(([time, value]) => ({ time, value })));
  chart.timeScale().fitContent();
  return { chart, destroy: () => chart.remove() };
}

/** Tiny trend line for stat tiles (no axes; the tile's value carries the number). */
export function sparkline(values, { width = 180, height = 34, color } = {}) {
  const vals = values.filter((v) => Number.isFinite(v));
  const svg = sv('svg', { class: 'spark', viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  if (vals.length < 2) return svg;
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const x = (i) => 2 + (i / (vals.length - 1)) * (width - 6);
  const y = (v) => height - 3 - ((v - lo) / span) * (height - 6);
  const d = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const col = color || (vals[vals.length - 1] >= vals[0] ? 'var(--up)' : 'var(--down)');
  svg.appendChild(sv('path', { d, fill: 'none', stroke: col, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke' }));
  svg.appendChild(sv('circle', { cx: x(vals.length - 1), cy: y(vals[vals.length - 1]), r: 3, fill: col, stroke: 'var(--surface)', 'stroke-width': 2 }));
  return svg;
}

/** Single-series line with a labelled threshold, crosshair and tooltip (e.g. market breadth). */
export function thresholdLine(container, { dates, values, threshold, label, fmtVal, height = 190 }) {
  const W = 640, H = height, L = 40, R = 12, T = 10, B = 24;
  const n = values.length;
  const svg = sv('svg', { class: 'viz', viewBox: `0 0 ${W} ${H}`, width: '100%', role: 'img', 'aria-label': label });
  const lo = 0, hi = 1;
  const x = (i) => L + (i / Math.max(1, n - 1)) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const grid = sv('g', { class: 'grid' });
  for (const g of [0, 0.25, 0.5, 0.75, 1]) {
    grid.appendChild(sv('line', { x1: L, x2: W - R, y1: y(g), y2: y(g) }));
    grid.appendChild(sv('text', { x: L - 6, y: y(g) + 4, 'text-anchor': 'end' }, `${Math.round(g * 100)}%`));
  }
  svg.appendChild(grid);
  // month ticks
  let lastM = '';
  dates.forEach((d, i) => { const m = d.slice(0, 7); if (m !== lastM && i > 5 && i < n - 5 && (parseInt(d.slice(5, 7), 10) % 2 === 1)) { svg.appendChild(sv('text', { x: x(i), y: H - 6, 'text-anchor': 'middle' }, new Date(d + 'T00:00:00Z').toLocaleString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' }))); } lastM = m; });
  svg.appendChild(sv('line', { x1: L, x2: W - R, y1: y(threshold), y2: y(threshold), stroke: 'var(--ink-2)', 'stroke-width': 1, 'stroke-dasharray': '4 3' }));
  const area = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  svg.appendChild(sv('path', { d: `${area} L${x(n - 1)},${y(0)} L${x(0)},${y(0)} Z`, fill: 'var(--s1)', opacity: 0.1 }));
  svg.appendChild(sv('path', { d: area, fill: 'none', stroke: 'var(--s1)', 'stroke-width': 2, 'stroke-linejoin': 'round' }));
  const lastV = values[n - 1];
  svg.appendChild(sv('circle', { cx: x(n - 1), cy: y(lastV), r: 4, fill: 'var(--s1)', stroke: 'var(--surface)', 'stroke-width': 2 }));
  svg.appendChild(sv('text', { x: x(n - 1) - 8, y: y(lastV) - 8, 'text-anchor': 'end', style: 'fill: var(--ink); font-weight: 600' }, fmtVal(lastV)));
  const cross = sv('line', { y1: T, y2: H - B, stroke: 'var(--axis)', 'stroke-width': 1, visibility: 'hidden' });
  const dot = sv('circle', { r: 4, fill: 'var(--s1)', stroke: 'var(--surface)', 'stroke-width': 2, visibility: 'hidden' });
  svg.appendChild(cross); svg.appendChild(dot);
  const hit = sv('rect', { x: L, y: T, width: W - L - R, height: H - T - B, fill: 'transparent' });
  hit.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(n - 1, Math.round(((px - L) / (W - L - R)) * (n - 1))));
    cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(values[i])); dot.setAttribute('visibility', 'visible');
    showTip(e, tipLine(fmtVal(values[i]), label), h('div', { class: 'tl' }, dates[i]));
  });
  hit.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); hideTip(); });
  svg.appendChild(hit);
  container.replaceChildren(svg);
}

/** Ranked diverging horizontal bars (positive right / negative left of zero), HTML-based. */
export function divergingBars(items, { valueKey, labelKey = 'name', fmtVal = (v) => fmt.pct(v), tip }) {
  const max = Math.max(0.0001, ...items.map((it) => Math.abs(it[valueKey] || 0)));
  const grid = h('div', { class: 'hbars', role: 'list' });
  for (const it of items) {
    const v = it[valueKey] || 0;
    const w = (Math.abs(v) / max) * 50;
    const bar = h('div', { class: `bar ${v >= 0 ? 'p' : 'n'}`, style: { width: `${w}%` } });
    const track = h('div', { class: 'track' }, h('div', { class: 'zero' }), bar);
    const row = [h('div', { class: 'lbl', title: it[labelKey] }, it[labelKey]), track, h('div', { class: `val ${v > 0 ? 'pos' : v < 0 ? 'neg' : 'flat'}` }, fmtVal(v))];
    const hitHandlers = { onpointermove: (e) => tip && showTip(e, ...tip(it)), onpointerleave: hideTip };
    for (const cell of row) { cell.setAttribute('role', 'listitem'); Object.entries(hitHandlers).forEach(([k, fn]) => cell.addEventListener(k.slice(2), fn)); grid.appendChild(cell); }
  }
  return grid;
}

/** Calibration plot: predicted probability vs observed frequency, with the ideal diagonal. */
export function calibrationPlot(calib, { label = 'Observed rate' } = {}) {
  const W = 320, H = 240, L = 40, R = 10, T = 10, B = 30;
  const ps = calib.map((c) => c.p), fs = calib.map((c) => c.freq);
  const lo = Math.max(0, Math.min(...ps, ...fs) - 0.02), hi = Math.min(1, Math.max(...ps, ...fs) + 0.02);
  const x = (v) => L + ((v - lo) / (hi - lo)) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const svg = sv('svg', { class: 'viz', viewBox: `0 0 ${W} ${H}`, width: '100%', role: 'img', 'aria-label': 'Calibration of predicted probabilities' });
  const g = sv('g', { class: 'grid' });
  const ticks = 4;
  for (let k = 0; k <= ticks; k++) {
    const v = lo + ((hi - lo) * k) / ticks;
    g.appendChild(sv('line', { x1: L, x2: W - R, y1: y(v), y2: y(v) }));
    g.appendChild(sv('text', { x: L - 5, y: y(v) + 4, 'text-anchor': 'end' }, `${(v * 100).toFixed(0)}%`));
    g.appendChild(sv('text', { x: x(v), y: H - 12, 'text-anchor': 'middle' }, `${(v * 100).toFixed(0)}%`));
  }
  svg.appendChild(g);
  svg.appendChild(sv('line', { x1: x(lo), y1: y(lo), x2: x(hi), y2: y(hi), stroke: 'var(--ink-2)', 'stroke-width': 1, 'stroke-dasharray': '4 3' }));
  svg.appendChild(sv('text', { x: W - R, y: H - 1, 'text-anchor': 'end' }, 'Predicted →'));
  calib.forEach((c) => {
    const dot = sv('circle', { cx: x(c.p), cy: y(c.freq), r: 5, fill: 'var(--s1)', stroke: 'var(--surface)', 'stroke-width': 2 });
    const hit = sv('circle', { cx: x(c.p), cy: y(c.freq), r: 12, fill: 'transparent' });
    hit.addEventListener('pointermove', (e) => showTip(e, tipLine(fmt.prob(c.freq), label), h('div', { class: 'tl' }, `predicted ${fmt.prob(c.p)} · avg return ${fmt.pct(c.ret, 3)} · ${fmt.int(c.n)} samples`)));
    hit.addEventListener('pointerleave', hideTip);
    svg.appendChild(dot); svg.appendChild(hit);
  });
  return svg;
}

/** Per-year expectancy bars (diverging) with trade counts. */
export function yearBars(byYear) {
  const entries = Object.entries(byYear || {});
  return divergingBars(entries.map(([y, s]) => ({ name: `${y} (${s.n} trades)`, v: s.exp ?? 0, s })), {
    valueKey: 'v', fmtVal: (v) => fmt.pct(v),
    tip: (it) => [tipLine(fmt.pct(it.s.exp), 'avg return per trade'), h('div', { class: 'tl' }, `win ${fmt.pctPlain(it.s.win)} · PF ${fmt.num(it.s.pf)} · ${it.s.n} trades`)],
  });
}
