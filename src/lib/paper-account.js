// Three paper accounts share one observed signal stream. Each reserves its own
// capital until the end of the simulated exit candle, including on intraday shorts.
export const PAPER_CAPITAL = 100000;

export function trialKey(settings, rules) {
  return [rules, settings.universe, settings.intradayCount, settings.minPrice, settings.intradayMinValueCr,
    settings.intradayCostPct].join('/');
}

function account(events, accept, name) {
  let cash = PAPER_CAPITAL, pnl = 0, peak = PAPER_CAPITAL, drawdown = 0;
  let skipped = 0, settled = 0, wins = 0, overTwo = 0;
  const positions = new Map(), ledger = [];
  for (const event of events) {
    const { obs, id } = event;
    if (!accept(obs)) continue;
    if (event.exit) {
      const pos = positions.get(obs.symbol);
      if (pos?.id !== id) continue;
      const gain = pos.qty * obs.referencePrice * obs.netPct / 100;
      cash += pos.reserved + gain;
      pnl += gain;
      settled++;
      if (gain > 0) wins++;
      if (obs.netPct > 2) overTwo++;
      const balance = PAPER_CAPITAL + pnl;
      peak = Math.max(peak, balance);
      drawdown = Math.max(drawdown, peak - balance);
      positions.delete(obs.symbol);
      Object.assign(pos.ticket, { exit: obs.exit, net: gain });
      continue;
    }
    const cost = obs.referencePrice * obs.costPct / 100;
    const stopDistance = obs.side * (obs.referencePrice - obs.stop);
    if (!(stopDistance > 0 && obs.referencePrice > 0 && cost >= 0) || positions.has(obs.symbol)) { skipped++; continue; }
    const qty = Math.floor(Math.min(cash / (obs.referencePrice + cost), (PAPER_CAPITAL + pnl) * 0.01 / (stopDistance + cost)));
    if (!(qty > 0)) { skipped++; continue; }
    const reserved = qty * (obs.referencePrice + cost);
    cash -= reserved;
    const ticket = { symbol: obs.symbol, key: obs.key, time: obs.observedAt, entry: obs.referencePrice, stop: obs.stop, qty, side: obs.side };
    ledger.push(ticket);
    positions.set(obs.symbol, { id, qty, reserved, ticket });
  }
  return { name, pnl, cash, drawdown, settled, wins, overTwo, skipped, open: positions.size, latest: ledger.slice(-20).reverse() };
}

export function paperAccounts(days) {
  const cohorts = new Map();
  for (const day of days) for (const obs of day.observations || []) {
    if (!obs.paperTrial || !Number.isFinite(Date.parse(obs.observedAt))) continue;
    if (!cohorts.has(obs.paperTrial)) cohorts.set(obs.paperTrial, []);
    const events = cohorts.get(obs.paperTrial);
    const time = Date.parse(obs.observedAt);
    const id = [day.date, obs.symbol, obs.key, obs.sigTime].join('|');
    events.push({ time, obs, id, exit: false });
    if (obs.exitTime && Number.isFinite(obs.netPct)) {
      const end = Date.parse(day.date + 'T' + obs.exitTime + ':00+05:30') + 300000;
      if (end > time) events.push({ time: end, obs, id, exit: true });
    }
  }
  return [...cohorts.entries()].map(([key, events]) => {
    events.sort((a,b) => a.time - b.time || Number(b.exit) - Number(a.exit) || a.id.localeCompare(b.id));
    return { key, start: events[0].time, accounts: [
      account(events, obs => obs.suggested, 'Revised shortlist'),
      account(events, obs => obs.legacyLabel === 'Promising', 'Previous Promising'),
      account(events, obs => obs.legacyLabel === 'Unproven', 'Previous Unproven'),
    ] };
  }).sort((a,b) => b.start - a.start);
}
