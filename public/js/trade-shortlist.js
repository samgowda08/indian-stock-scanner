import { h, fmt, dateLabel, badge, symCell } from './util.js';
import { direction } from './session-outcomes.js';

/** All prices are per share. Cost follows the backtest's round-trip % of entry. */
export function ticketAmounts(entry, stop, side, settings, intraday) {
  const risk = side * (entry - stop);
  const target = entry + side * 2 * risk;
  const cost = entry * (intraday ? settings.intradayCostPct : settings.swingCostPct) / 100;
  const exposure = intraday ? settings.intradayLeverage : 1;
  if (![risk, target, cost, entry, stop, exposure, settings.capital, settings.riskPerTradePct].every(Number.isFinite) ||
      Math.min(risk,target,entry,stop,exposure,settings.capital,settings.riskPerTradePct) <= 0 || cost < 0) return null;
  const qty = Math.floor(Math.min(settings.capital * exposure / entry,
    settings.capital * settings.riskPerTradePct / 100 / (risk + cost)));
  return { entry, stop, target, qty, loss: qty * (risk + cost), gain: qty * (2*risk - cost), value: qty * entry };
}

export function evidenceChecks(test) {
  const reasons = [];
  if (!(test?.n >= 20)) reasons.push('Fewer than 20 completed trades for this stock and exit rule');
  if (!(test?.avg > 0 && test?.pf >= 1.2)) reasons.push('Net expectancy or profit factor below threshold');
  if (!(test?.recentAvg > 0)) reasons.push('Latest third of completed tests lacks positive net expectancy');
  if (test?.open) reasons.push('The tested variant already tracks an open position');
  return reasons;
}

export function tradeShortlist(R, now = Date.now()) {
  const tp = R.tradePlan;
  if (!tp || R.plan.dataLag || R.simulatedAt) return { rows: [], target: tp?.target, message: 'A current full scan is required.' };
  const session = R.plan[tp.target === R.plan.today.date ? 'today' : 'tomorrow'];
  const target = session.date;
  const localDate = new Date(now + 19800000).toISOString().slice(0,10);
  const open = Date.parse(target + 'T09:15:00+05:30');
  const pre = ['PRE','POST','NO_SESSION'].includes(tp.state) && tp.planReady && now < open && !session.provisional;
  const live = tp.state === 'LIVE' && target === localDate && now < Date.parse(target + 'T15:00:00+05:30');
  if (target < localDate || !pre && !live) return { rows: [], target, message: 'Waiting for a fresh scan or the next entry window.' };
  const stocks = new Map(R.stocks.map(s => [s.s, s]));
  const source = pre ? R.swing.buys : tp.enter;
  const rows = [];
  for (const idea of source) {
    const stock = stocks.get(idea.symbol);
    if (!stock || stock.closeIssue || stock.stale || stock.short || stock.date !== session.basis || ![1,-1].includes(idea.side)) continue;
    if (pre && (idea.setupDate !== session.basis || idea.alreadyRunning || stock.run?.length)) continue;
    if (live) {
      const stamp = R.intraday.ltps?.[stock.s]?.t * 1000;
      const start = Date.parse(target + 'T' + idea.entryTime + ':00+05:30');
      const end = Date.parse(target + 'T' + idea.validUntil + ':00+05:30');
      const age = now - Date.parse(R.generatedAt);
      if (!(idea.suggested && idea.status === 'ENTER NOW' && now >= start && now < end &&
        now >= stamp && now - stamp < 660000 && age >= 0 && age < 360000)) continue;
    }
    const side = idea.side;
    const levels = ticketAmounts(idea.entry, idea.stop, side, R.settings, live);
    if (!levels) continue;
    const test = idea.targetTest, reasons = evidenceChecks(test);
    if (live && test?.model !== 'paper-bracket-v1') reasons.push('Awaiting replay with the paper account’s exit rules');
    if (live && test?.incomplete > 0) reasons.push('Missing five-minute candles leave historical trade outcomes unresolved');
    const broad = live ? idea.evidence?.strategy : idea.recent;
    if (!(broad?.n >= 20 && broad.exp > 0)) reasons.push('Wider strategy record has insufficient positive evidence');
    if (pre && !R.market.regime.buySetupsActive) reasons.push('Market breadth filter is closed');
    if (live && !(Number.isFinite(tp.nifty?.chgPct) && side * tp.nifty.chgPct >= 0)) reasons.push('NIFTY direction is unconfirmed or opposed');
    if (!(side * stock.rt > 0) || pre && stock.exit) reasons.push('Daily chart conflicts with the setup');
    if (levels.qty < 1 || levels.gain <= 0) reasons.push('Position size or net reward is insufficient');
    const sample = stock.outcomes?.[session === R.plan.today ? 'today' : 'tomorrow'];
    if (!sample || sample.n < 20) reasons.push('Insufficient comparable sessions for the direction estimate');
    else if (direction(sample) === (side === 1 ? 'Leans down' : 'Leans up')) reasons.push('Session forecast opposes the setup');
    rows.push({ idea, stock, levels, test, sample, reasons, live });
  }
  rows.sort((a,b) => a.reasons.length - b.reasons.length || b.idea.score - a.idea.score);
  return { rows, target, message: pre ? 'Swing entries are conditional on the next session’s price. Intraday entries require a confirmed five-minute signal during trading.' : 'Confirmed intraday setups within their entry window.' };
}

function ticketCard(row) {
  const { idea, stock, levels, test, sample, live, reasons } = row;
  const metric = (name, value) => h('div', { class:'level' }, h('div', { class:'t' },name), h('strong',null,value));
  const cutoff = live ? idea.chase : idea.maxEntry;
  return h('article', { class:'card' }, h('div',{class:'card-head'}, symCell(stock.s, stock.n),
    badge(reasons.length ? 'Watch only' : live ? 'Intraday signal' : 'Conditional swing setup',reasons.length ? 'ghost' : 'info')),
    h('h3',null,(idea.side === 1 ? 'Long · ' : 'Short · ') + (idea.strategy || idea.setup)),
    h('p',null,live ? 'Signal at ' + idea.sigTime + ' IST, valid until ' + idea.validUntil + ' IST.' :
      idea.entryType === 'stop' ? 'Enter only on a break above the trigger.' : 'Use the next open as the entry, subject to the gap limit.',
      Number.isFinite(cutoff) ? ' Skip ' + (idea.side === 1 ? 'above ' : 'below ') + fmt.inr(cutoff) + '.' : ''),
    h('div',{class:'levels-grid'},metric('Reference entry',fmt.inr(levels.entry)),metric('Protective stop',fmt.inr(levels.stop)),
      metric('Take-profit at 2R',fmt.inr(levels.target)),metric('Example quantity',fmt.int(levels.qty)),
      metric('Position value',fmt.inr(levels.value)),metric('Net at target',fmt.inr(levels.gain)),metric('Net at stop',fmt.inr(-levels.loss))),
    h('p',null,live ? 'Cover or sell by 15:15 IST if neither level is reached.' : 'Exit earlier on a bearish daily Supertrend flip or after 60 sessions.'),
    h('p',null,'Session direction: ' + direction(sample) + (sample?.n >= 20 ? ' · rise ' + fmt.prob(sample.up/sample.n) +
      ' · fall ' + fmt.prob(sample.down/sample.n) + ' (' + sample.n + ' comparable sessions, open to close).' : '.')),
    h('p',null,'Daily indicator rating: ' + stock.rl + ' · RSI ' + fmt.num(stock.rsi,0) + ' (momentum) · ADX ' + fmt.num(stock.adx,0) + ' (trend strength) · volume ' + fmt.num(stock.vr,1) + '× average.'),
    test?.n ? h('p',null,'Historical replay for this stock and rule used ' + test.n + ' closed trades, with ' + test.wins + ' net winners (' + fmt.prob(test.wins/test.n) + '), ' + test.targets +
      ' take-profit exits (' + fmt.prob(test.targets/test.n) + '). Profit factor ' + fmt.num(test.pf) + '. Average net return ' + fmt.pct(test.avg) + ', latest ' + test.recentN + ' trades ' + fmt.pct(test.recentAvg) + '.') : null,
    live ? h('p',{class:'small muted'},'Replay uses the entry candle’s open. The paper account uses the quote observed during that candle, so the fill and the target can differ.') : null,
    reasons.length ? h('p',{class:'small'},'Excluded: ' + reasons.join('. ') + '.') : null);
}

export function shortlistPanel(results) {
  const el = h('section',{class:'card'});
  function draw() {
    const { rows, target, message } = tradeShortlist(results);
    const qualified = rows.filter(r => !r.reasons.length);
    const excluded = rows.filter(r => r.reasons.length);
    el.replaceChildren(h('div',{class:'card-head'},h('h2',null,'Tested trade shortlist'),h('span',{class:'hint'},dateLabel(target,true))),
      h('p',null, message), h('p',{class:'small'},'Market: ' + results.market.regime.label + ' · ' + fmt.pctPlain(results.market.breadth.above50) +
        ' above the 50-day EMA. Require 20 completed same-stock tests, profit factor ≥1.2, positive average net return overall and in the latest third.'),
      qualified.length ? h('div',{class:'grid g2'},qualified.map(ticketCard)) : h('p',{class:'note'},'No setup currently passes every test.'),
      !qualified.length && excluded.length ? ticketCard(excluded[0]) : null,
      excluded.length > (qualified.length ? 0 : 1) ? h('details',{class:'signal-glossary'}, h('summary',null, 'More watchlist setups below threshold'),
        h('div',{class:'grid g2'},excluded.slice(qualified.length ? 0 : 1).map(ticketCard))) : null,
      h('p',{class:'small muted'},'Sizing assumes capital of ' + fmt.inr(results.settings.capital,0) + ' and a ' +
        fmt.pctPlain(results.settings.riskPerTradePct) + ' risk budget per position. Net amounts include estimated round-trip costs. Recalculate at the fill. A gap through the stop can increase the loss. Keep funds needed for medical expenses separate.'));
    delete el.dataset.signalBoundary;
    const now = Date.now(), next = [Date.parse(target + 'T09:15:00+05:30')];
    if (results.tradePlan?.state === 'LIVE') {
      next.push(Date.parse(results.generatedAt) + 360000);
      for (const s of results.tradePlan.enter) next.push(Date.parse(target + 'T' + s.validUntil + ':00+05:30'),
        Date.parse(target + 'T' + s.entryTime + ':00+05:30'), results.intraday.ltps?.[s.symbol]?.t * 1000 + 660000);
    }
    const future = next.filter(t => t > now);
    if (future.length) el.dataset.signalBoundary = Math.min(...future);
  }
  el.addEventListener('refresh-signals',draw); draw(); return el;
}
