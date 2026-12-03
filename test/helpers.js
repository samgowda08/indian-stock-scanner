// Deterministic synthetic market data for tests.
export function rng(seed = 42) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

/** Random-walk daily OHLCV with regime drift so trend/mean-reversion setups occur. */
export function randomDaily(n = 600, seed = 7) {
  const r = rng(seed);
  const bars = [];
  let price = 500;
  let t = Date.parse('2022-01-03T03:45:00Z') / 1000; // 09:15 IST
  for (let i = 0; i < n; i++) {
    const drift = Math.sin(i / 60) * 0.004;
    const ret = drift + (r() - 0.5) * 0.04;
    const o = price * (1 + (r() - 0.5) * 0.01);
    const c = Math.max(1, o * (1 + ret));
    const h = Math.max(o, c) * (1 + r() * 0.015);
    const l = Math.min(o, c) * (1 - r() * 0.015);
    const v = Math.round(1e6 * (0.5 + r() * 1.5) * (Math.abs(ret) > 0.015 ? 2 : 1));
    bars.push({ t, o, h, l, c, v });
    price = c;
    t += 86400;
    const dow = new Date((t + 19800) * 1000).getUTCDay();
    if (dow === 6) t += 2 * 86400;
  }
  return bars;
}

/** Synthetic 5-minute sessions (75 bars, 09:15..15:25 IST). */
export function randomIntraday(sessions = 20, seed = 11, startDate = '2026-10-01', startPrice = 1000) {
  const r = rng(seed);
  const bars = [];
  let price = startPrice;
  let day = Date.parse(startDate + 'T00:00:00Z');
  for (let s = 0; s < sessions; s++) {
    while ([0, 6].includes(new Date(day).getUTCDay())) day += 86400000;
    const open = day / 1000 - 19800 + (9 * 60 + 15) * 60;
    const trend = (r() - 0.5) * 0.002;
    const inPlay = s % 3 === 0; // every third session opens on heavy volume ("stock in play")
    for (let k = 0; k < 75; k++) {
      const o = price;
      const c = o * (1 + trend + (r() - 0.5) * 0.004);
      const h = Math.max(o, c) * (1 + r() * 0.002);
      const l = Math.min(o, c) * (1 - r() * 0.002);
      const vol = Math.round(5e4 * (0.5 + r() * 2) * (inPlay && k < 3 ? 3 : 1) * (k >= 3 && k < 20 ? 2.5 : 1));
      bars.push({ t: open + k * 300, o, h, l, c, v: vol });
      price = c;
    }
    day += 86400000;
  }
  return bars;
}
