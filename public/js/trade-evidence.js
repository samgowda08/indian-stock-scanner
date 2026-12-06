/** Minimum realized outcomes required to shortlist a stock and exit rule. */
export function evidenceChecks(test) {
  const reasons = [];
  if (!(test?.n >= 20)) reasons.push('Fewer than 20 completed trades for this stock and exit rule');
  if (!(test?.avg > 0 && test?.pf >= 1.2)) reasons.push('Net expectancy or profit factor below threshold');
  if (!(test?.recentAvg > 0)) reasons.push('Latest third of completed tests lacks positive net expectancy');
  if (test?.open) reasons.push('The tested variant already tracks an open position');
  return reasons;
}

export function preOpenBreakout(session, now = Date.now()) {
  return !!session && now < Date.parse(session + 'T09:15:00+05:30');
}
