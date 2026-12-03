/** Long at the target session's open, flat at its close. Features only use the earlier basis candle. */
export function comparableSessions(series, session, costPct) {
  if (!session.basis || !Number.isFinite(costPct) || costPct < 0) return null;
  const candles = series.candles.filter(bar => !bar.live && bar.time <= session.basis);
  if (candles.at(-1)?.time !== session.basis) return null;
  const average = new Map(series.ema50.map(point => [point.time, point.value]));
  const momentum = new Map(series.rsi.map(point => [point.time, point.value]));
  function pattern(bar) {
    const ema = average.get(bar.time), rsi = momentum.get(bar.time);
    if (!Number.isFinite(ema) || !Number.isFinite(rsi)) return null;
    return [bar.close >= ema ? 'above' : 'below', rsi < 40 ? 'below 40' : rsi >= 60 ? '60 or higher' : '40 to below 60'].join('|');
  }
  const signature = pattern(candles.at(-1));
  if (!signature) return null;
  const offset = session.horizon === 'h2' ? 2 : 1;
  const matched = [];
  let allWins = 0, total = 0, up = 0, down = 0, losses = 0;
  const targets = { 2: 0, 5: 0, 10: 0 };
  const observations = [];
  for (let i = 0; i + offset < candles.length; i++) {
    const signatureThen = pattern(candles[i]);
    const bar = candles[i + offset];
    if (!signatureThen || !(bar.open > 0 && bar.close > 0)) continue;
    const net = Math.round(((bar.close / bar.open - 1) * 100 - costPct) * 1e8) / 1e8;
    if (net > 0) allWins++;
    total++;
    observations.push({ basisIndex: i, outcomeIndex: i + offset, matched: signatureThen === signature, rose: Number(bar.close > bar.open) });
    if (signatureThen === signature) {
      matched.push(net);
      if (bar.close > bar.open) up++;
      if (bar.close < bar.open) down++;
      if (net < 0) losses++;
      for (const target of [2, 5, 10]) if (net > target) targets[target]++;
    }
  }
  matched.sort((a,b) => a-b);
  const n = matched.length;
  const wins = matched.filter(value => value > 0).length;
  // Evaluate P(rise) chronologically. For h2 the previous example's outcome is still unknown.
  let cursor = 0, known = 0, knownUp = 0, same = 0, sameUp = 0;
  let tested = 0, error = 0, baselineError = 0;
  for (const obs of observations) {
    while (observations[cursor]?.outcomeIndex <= obs.basisIndex) {
      const old = observations[cursor++];
      known++;
      knownUp += old.rose;
      if (old.matched) { same++; sameUp += old.rose; }
    }
    if (obs.matched && same >= 20) {
      tested++;
      error += (sameUp / same - obs.rose) ** 2;
      baselineError += (knownUp / known - obs.rose) ** 2;
    }
  }
  const validation = tested ? { tested, brier: error / tested, baseline: baselineError / tested } : null;
  return { n, wins, total, allWins, up, down, flat: n - up - down, losses, targets, validation, mean: n ? matched.reduce((a,b) => a+b, 0) / n : null,
    low: n ? matched[Math.floor((n-1)*0.1)] : null, trend: signature.split('|')[0], momentum: signature.split('|')[1] };
}

// A descriptive directional lean needs an interval on one side of 50%.
// The table still shows all three raw frequencies when the lean is inconclusive.
export function direction(sample) {
  if (!sample || sample.n < 20) return 'Insufficient history';
  const margin = 1.96 * Math.sqrt(sample.n) / 2;
  if (sample.up - sample.n / 2 > margin) return 'Leans up';
  if (sample.down - sample.n / 2 > margin) return 'Leans down';
  return 'Mixed';
}

