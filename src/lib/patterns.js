// Candlestick and range patterns evaluated on a single (completed) bar using only past data.

export function candlePatterns(bars, i) {
  const { o, h, l, c } = bars;
  const out = [];
  if (i < 7) return out;
  const body = Math.abs(c[i] - o[i]);
  const range = h[i] - l[i];
  if (range <= 0) return out;
  const upperWick = h[i] - Math.max(o[i], c[i]);
  const lowerWick = Math.min(o[i], c[i]) - l[i];
  const green = c[i] > o[i], red = c[i] < o[i];
  const priorDecline = c[i - 1] < c[i - 4];
  const priorRise = c[i - 1] > c[i - 4];
  const pBody = Math.abs(c[i - 1] - o[i - 1]);

  if (body <= 0.1 * range) out.push({ name: 'Doji', bias: 'neutral', note: 'Indecision' });
  if (lowerWick >= 2 * body && upperWick <= Math.max(body * 0.5, range * 0.1) && body > 0.05 * range) {
    out.push(priorDecline
      ? { name: 'Hammer', bias: 'bullish', note: 'Buyers rejected lower prices after a decline' }
      : { name: 'Hanging Man', bias: 'bearish', note: 'Long lower wick after a rise' });
  }
  if (upperWick >= 2 * body && lowerWick <= Math.max(body * 0.5, range * 0.1) && body > 0.05 * range) {
    out.push(priorRise
      ? { name: 'Shooting Star', bias: 'bearish', note: 'Sellers rejected higher prices after a rise' }
      : { name: 'Inverted Hammer', bias: 'bullish', note: 'Upper wick after a decline' });
  }
  if (green && c[i - 1] < o[i - 1] && o[i] <= c[i - 1] && c[i] >= o[i - 1] && body > pBody) {
    out.push({ name: 'Bullish Engulfing', bias: 'bullish', note: 'Green body engulfs prior red body' });
  }
  if (red && c[i - 1] > o[i - 1] && o[i] >= c[i - 1] && c[i] <= o[i - 1] && body > pBody) {
    out.push({ name: 'Bearish Engulfing', bias: 'bearish', note: 'Red body engulfs prior green body' });
  }
  if (body >= 0.9 * range) {
    out.push(green
      ? { name: 'Bullish Marubozu', bias: 'bullish', note: 'Strong buying all session' }
      : { name: 'Bearish Marubozu', bias: 'bearish', note: 'Strong selling all session' });
  }
  if (h[i] < h[i - 1] && l[i] > l[i - 1]) out.push({ name: 'Inside Bar', bias: 'neutral', note: 'Compression; watch for a breakout' });
  let nr7 = true;
  for (let k = i - 6; k < i; k++) if (h[k] - l[k] <= range) { nr7 = false; break; }
  if (nr7) out.push({ name: 'NR7', bias: 'neutral', note: 'Narrowest range in 7 sessions; expansion likely' });
  if (l[i] > h[i - 1]) out.push({ name: 'Gap Up', bias: 'bullish', note: 'Unfilled gap above prior high' });
  if (h[i] < l[i - 1]) out.push({ name: 'Gap Down', bias: 'bearish', note: 'Unfilled gap below prior low' });
  return out;
}
