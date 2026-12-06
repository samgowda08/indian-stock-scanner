import { fmt } from './util.js';
import { tradeShortlist } from './trade-shortlist.js';

export const definitions = {
  'Must buy': 'Highest-priority conditional long setup. Requires a top-decile outlook above 50%, at least 20 completed tests on this stock, positive average net return and profit factor of at least 1.5. The strategy must also have a profitable broader record.',
  Buy: 'A qualifying long setup has a defined entry and stop. Its price and timing conditions still apply.',
  Hold: 'For an existing long, keep monitoring its exit rule. If flat, wait for a qualifying entry.',
  Sell: 'A delivery exit applies to an existing long. A signal explicitly marked intraday short has its own entry, protective buy-stop and same-day exit.',
  'Immediately sell': 'A matching model long position reached its protective stop or its required intraday exit. Check the position and current price. A completed event appears as a review.',
  Unavailable: 'The session is closed for trading, or the inputs needed to assess it are missing or stale.',
};

function groupBySymbol(rows = []) {
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.symbol)) map.set(row.symbol, []);
    map.get(row.symbol).push(row);
  }
  return map;
}

// Share indexes across both horizons, stock pages and filter changes for this snapshot.
const indexes = new WeakMap();

export { comparableSessions } from './session-outcomes.js';

function index(results) {
  if (indexes.has(results)) return indexes.get(results);
  const tp = results.tradePlan || {};
  const maps = {
    buys: groupBySymbol(results.swing?.buys), exits: groupBySymbol(results.swing?.exits),
    running: groupBySymbol(results.swing?.running), enter: groupBySymbol(tp.enter),
    active: groupBySymbol(tp.active), done: groupBySymbol(tp.done),
    universe: new Map((results.strategies?.swing || []).map(s => [s.key, s])),
  };
  indexes.set(results, maps);
  return maps;
}

export function assess(results, stock, horizon, now = Date.now()) {
  const today = horizon === 'today';
  const session = results.plan[horizon];
  const prob = today ? stock.pT : stock.pN;
  const rank = today ? stock.pTr : stock.pNr;
  const review = today && session.state === 'CLOSED';
  const basis = session.basis;
  const output = (label, reason, condition, stats = null, score = 0) =>
    ({ label, reason, condition, stats, score, prob: label === 'Unavailable' || stock.short ? null : prob, rank, review, date: session.date });
  const unavailable = reason => output('Unavailable', reason, 'Check again after the next full refresh.');
  if (!basis) return unavailable('There is no trading session on this date.');
  if (stock.stale || results.plan.dataLag || !stock.date || !stock.s)
    return unavailable('The daily price history is incomplete for the scan date.');
  if (today && session.state === 'AWAITING_DATA') return unavailable('Waiting for the final daily candle.');
  const maps = index(results);
  const tp = results.tradePlan;
  const clock = results.simulatedAt ? Date.parse(results.simulatedAt) : now;
  const istDate = new Date(clock + 19800000).toISOString().slice(0, 10);
  if (!review && (session.date < istDate || (!today && session.date === istDate)))
    return unavailable('This snapshot belongs to an earlier session. Refresh for the current plan.');
  if (today && !review && results.plan.status?.phase === 'CLOSED')
    return unavailable('The exchange has closed. Its final daily candle is settling.');
  const isTodayTape = today && tp?.today === session.date;
  const tape = key => isTodayTape ? maps[key].get(stock.s) || [] : [];
  const held = tape('active').find(s => s.side === 1 && s.suggested);
  const lastLong = tape('done').filter(s => s.side === 1 && s.suggested && ['STOP HIT', 'DAY-END EXIT'].includes(s.status))
    .sort((a,b) => (b.exitTime || b.entryTime || '').localeCompare(a.exitTime || a.entryTime || ''))[0];
  const live = isTodayTape && ['LIVE', 'CLOSING', 'OPENING'].includes(tp.state);
  if (today && session.state === 'UPCOMING' && !live && clock >= Date.parse(session.date + 'T09:15:00+05:30'))
    return unavailable('The pre-market snapshot needs a refresh now that trading has started.');
  const age = clock - Date.parse(results.generatedAt);
  if (live && !(age >= 0 && age < 6 * 60000 && Number.isFinite(tp.delayMin) && tp.delayMin + age / 60000 < 6))
    return unavailable('The intraday scan or its latest candle is too old for a current decision.');
  const freshEntries = tape('enter').filter(s => s.suggested && tp.state === 'LIVE' &&
    clock >= Date.parse(session.date + 'T' + s.entryTime + ':00+05:30') &&
    clock < Date.parse(session.date + 'T' + s.validUntil + ':00+05:30'));
  const entry = freshEntries.find(s => s.side === 1);
  const shortEntry = freshEntries.find(s => s.side === -1);
  const history = s => s.evidence?.stock || null;
  const barTime = results.intraday?.ltps?.[stock.s]?.t;
  if (live && (held || freshEntries.length) && !(Number.isFinite(barTime) && clock / 1000 - barTime <= 660))
    return unavailable('This stock has no recent five-minute price to confirm the signal.');
  if (held?.status === 'EXIT NOW') return output('Immediately sell', held.setup + ' reached its 15:15 square-off time.', 'Applies to the corresponding open intraday long.', history(held));
  if (held) return output('Hold', held.setup + ' is tracking a long from ' + fmt.inr(held.entry) + '.', 'Protect at ' + fmt.inr(held.stop) + ' and exit by 15:15 IST.', history(held), held.score);
  if (lastLong && !entry && (review || live)) {
    const stopped = lastLong.status === 'STOP HIT';
    return { ...output(stopped ? 'Immediately sell' : 'Sell',
      lastLong.setup + (stopped ? ' touched its protective stop at ' + fmt.inr(lastLong.stop) : ' reached its session exit') +
      (lastLong.exitTime ? ' at ' + lastLong.exitTime + ' IST.' : '.'),
      'Completed model exit.' + (Number.isFinite(lastLong.pnlPct) ? ' Net trade return ' + fmt.pct(lastLong.pnlPct) + '.' : ''), history(lastLong)), review: true };
  }
  if (review && !(Number.isFinite(barTime) && new Date((barTime + 19800) * 1000).toISOString().slice(0,10) === session.date))
    return { ...output('Unavailable', 'No five-minute coverage for this stock on this session.',
      Number.isFinite(stock.aT) ? 'Daily close-to-close return ' + fmt.pct(stock.aT) + '.' : 'Only the daily outlook is available.'), prob: stock.short ? null : prob };
  if (review) return output('Hold', 'No completed qualifying long exit is recorded for this stock in the intraday scan.',
    Number.isFinite(stock.aT) ? 'Session close-to-close return ' + fmt.pct(stock.aT) + '.' : 'The session has ended.');
  if (session.provisional && !stock.short && Number.isFinite(prob)) return output('Hold',
    'The two-session model estimates a ' + fmt.prob(prob) + ' chance of beating the median. The latest daily indicator rating is ' + (stock.rl || 'unavailable') + '.',
    'Reassess after today’s final close, when the next session’s setups and stops can be calculated.');
  if (session.provisional) return unavailable('There is insufficient history for a preliminary two-session assessment.');
  if (basis !== stock.date) return unavailable('The forecast basis and the latest completed stock candle differ.');
  const shortlisted = side => {
    const selection = tradeShortlist(results, clock);
    return selection.target === session.date ? selection.rows.find(r => r.idea.symbol === stock.s && r.idea.side === side) : null;
  };
  const watch = row => output('Hold', 'This setup is on the watchlist.',
    row?.reasons?.length ? row.reasons.join('. ') + '.' : 'Wait for a confirmed entry on the tested shortlist.');
  if (shortEntry && !entry && shortlisted(-1)?.reasons.length === 0) return output('Sell', 'Intraday short: ' + shortEntry.setup + ' triggered at ' + shortEntry.sigTime + ' IST.',
    'Reference entry ' + fmt.inr(shortEntry.entry) + '. Buy-stop ' + fmt.inr(shortEntry.stop) +
    '. Entry expires at ' + shortEntry.validUntil + ' IST. Cover by 15:15.', history(shortEntry), shortEntry.score);
  const exit = maps.exits.get(stock.s)?.[0];
  if (exit) return output('Sell', exit.flags.join(' · '), 'Delivery exit alert from the completed close. Review an existing long at the next tradable price.', null, exit.severity);
  const existing = maps.running.get(stock.s)?.[0];
  if (existing && !entry) return output('Hold', existing.strategy + ' already tracks a delivery position from ' + fmt.inr(existing.entry) + '.',
    'Initial stop ' + fmt.inr(existing.stop) + '. Review the trailing exit at the daily close.');
  if (stock.closeIssue) return unavailable(stock.closeIssue);
  if (stock.short || !Number.isFinite(prob) || !Number.isFinite(rank)) return unavailable('There is insufficient history for a model-backed entry assessment.');
  const swing = maps.buys.get(stock.s)?.find(s => s.setupDate === basis && !s.alreadyRunning);
  // Daily setups target the following open. During the live session use confirmed intraday events.
  if (entry || (!live && results.market.regime.buySetupsActive && swing)) {
    const ticket = shortlisted(1);
    if (!ticket || ticket.reasons.length) return watch(ticket);
    const setup = ticket.idea;
    const stats = entry ? history(entry) : setup.stats;
    const broad = entry ? entry.evidence?.strategy : maps.universe.get(setup.key)?.recent;
    const strong = rank >= 0.90 && prob > 0.5 && stats?.n >= 20 && stats.pf >= 1.5 && stats.exp > 0 &&
      broad?.n >= 20 && broad.pf > 1 && broad.exp > 0 && setup.stop > 0 && setup.entry > setup.stop;
    const cap = entry ? entry.chase : setup.maxEntry;
    const call = output(strong ? 'Must buy' : 'Buy',
      (setup.strategy || setup.setup) + (entry ? ' triggered at ' + entry.sigTime + ' IST.' :
      setup.entryType === 'stop' ? ' qualifies above ' + fmt.inr(setup.entry) + '.' : ' qualifies at the session open.'),
      'Stop ' + fmt.inr(setup.stop) + '.' + (Number.isFinite(cap) ? ' Skip above ' + fmt.inr(cap) + '.' : '') +
      (entry ? ' Entry expires at ' + entry.validUntil + ' IST.' : ''), stats, setup.score);
    return { ...call, broad, broadPeriod: entry ? 'Intraday universe, available five-minute history' : 'Universe-wide strategy, trailing 12 months',
      riskPct: setup.entry > 0 && setup.stop > 0 ? (setup.entry - setup.stop) / setup.entry * 100 : null };
  }
  if (shortEntry) return watch(shortlisted(-1));
  return output('Hold', stock.rl ? 'Daily indicators lean ' + stock.rl.toLowerCase() + '. No qualifying long entry is confirmed.' : 'No qualifying long entry is confirmed.',
    results.market.regime.buySetupsActive ? 'Wait for a tested entry or a recorded exit signal.' : 'Swing entries require more than half of the breadth universe above its 50-day average.');
}
