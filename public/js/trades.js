// "Today's trades": one screen that says what to BUY or SHORT SELL, when, at what price, with
// what stop and quantity — following the backtested rules exactly, and only from strategies
// whose track record is not losing.
import { h, fmt, delta, dateLabel, istTime, outlookBadge, badge, gradeBadge, statusBadge, dataTable, symCell, sizePosition } from './util.js';
import { timeMachineBlock, riskBlock, newsBlock, dealsCard } from './trade-checks.js';
import { openInTimeMachine } from './timemachine-panel.js';
import { deepSuggestionsCard } from './deep-panel.js';

const tmButton = (symbol, side, entry, stop) => (entry && stop ? h('div', { class: 'toolbar' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openInTimeMachine({ symbol, side, entry, stop }) }, 'Test in Time Machine →')) : null);

const STATE_TEXT = {
  PRE: 'Market opens at 09:15. Below is the plan: which stocks to BUY or SHORT SELL if they trigger. No entries before 09:30 — the first 15 minutes form the opening range.',
  OPENING: 'Opening range is forming (09:15–09:30). Entries start at 09:30, only in "stocks in play" (heavy opening volume) and in the direction of their daily trend.',
  LIVE: 'Market is live. This page updates ~30 seconds after every 5-minute candle closes. Act only on ENTER NOW; everything else is a watch-list.',
  CLOSING: 'No new entries after 15:00. Any open intraday trade is squared off at 15:15.',
  POST: "Today's session is over. Review today's results; tomorrow's plan is below.",
  NO_SESSION: 'No trading session today. The plan below is for the next session.',
};

function levels(items) {
  return h('div', { class: 'idea-levels' }, items.filter(Boolean).map(([t, v, sub, cls]) =>
    h('div', { class: `lv ${cls || ''}` }, h('div', { class: 't' }, t), h('div', { class: 'v' }, v), sub ? h('div', { class: 't' }, sub) : null)));
}
function actionTag(side) {
  return h('span', { class: `act ${side === 1 ? 'buy' : 'short'}` }, side === 1 ? '▲ BUY' : '▼ SHORT SELL');
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
function evidence(ev, extra = [], setup = null) {
  if (!ev) return null;
  const st = ev.strategy || {}, sk = ev.stock || {};
  const stockTxt = !sk.n ? 'this stock: no past trades with this rule'
    : sk.n < 5 ? `this stock: ${plural(sk.n, 'trade')} (${sk.n === 1 ? (sk.win > 0 ? 'won' : 'lost') : `${Math.round((sk.win / 100) * sk.n)} won`}) — too few to judge`
      : `this stock: ${plural(sk.n, 'trade')}, win ${fmt.pctPlain(sk.win, 0)}, PF ${fmt.num(sk.pf)}`;
  const parts = [
    h('span', null, statusBadge(ev.strategyStatus), ` ${setup ? `${setup} — ` : ''}all stocks: ${st.n ? `${plural(st.n, 'trade')}, win ${fmt.pctPlain(st.win, 0)}, PF ${fmt.num(st.pf)}, avg ${fmt.pct(st.exp)}` : 'no history'}`),
    h('span', null, stockTxt),
    ev.outlookRank != null ? h('span', null, 'model: ', outlookBadge(ev.outlookRank)) : null,
    ev.rvolOR != null ? h('span', null, `opening volume ${fmt.num(ev.rvolOR, 1)}× normal`) : null,
    ev.rating ? h('span', null, `daily: ${ev.rating}`) : null,
    ...extra,
  ];
  return h('div', { class: 'idea-ev' }, parts.filter(Boolean));
}
function qtyLine(entry, stop, settings) {
  const s = sizePosition(entry, stop, settings, settings?.intradayLeverage || 5);
  if (!s || !s.qty) return ['Quantity', '—', 'risk too small to size'];
  return ['Quantity', fmt.int(s.qty), `≈ ${fmt.inr(s.value, 0)} · risk ${fmt.inr(s.risk, 0)}${s.capped ? ' (capped)' : ''}`];
}

/** ENTER NOW / IN TRADE card. */
function liveCard(i, settings, kind) {
  const risk = Math.abs(i.entry - i.stop);
  const head = h('header', null, actionTag(i.side),
    h('a', { class: 'idea-sym', href: `#/stock/${encodeURIComponent(i.symbol)}` }, i.symbol),
    h('span', { class: 'muted small' }, i.name),
    h('span', { class: 'spacer' }),
    badge(i.product, 'ghost'), gradeBadge(i.grade, i.score), h('span', { class: 'num small muted' }, ` ${i.score}`));
  if (kind === 'enter') {
    return h('article', { class: `idea ${i.side === 1 ? 'buy' : 'short'} enter${i.risk?.verdict === 'BLOCK' ? ' blocked' : ''}` }, head,
      h('div', { class: 'idea-what' }, h('strong', null, `${i.action} now`), ` — ${i.setup} signal on the ${i.sigTime} candle. Tested entry: the ${i.entryTime} candle's open ${fmt.inr(i.entry)}; now ${fmt.inr(i.ltp)}.`),
      levels([
        ['Entry', fmt.inr(i.entry), `${i.entryTime} open`],
        [i.side === 1 ? "Don't buy above" : "Don't short below", fmt.inr(i.chase), 'chase limit', 'warn'],
        ['Stop-loss', fmt.inr(i.stop), `risk ${fmt.pctPlain(i.riskPct, 2)}`, 'bad'],
        ['Objectives (optional)', `${fmt.inr(i.t1)} / ${fmt.inr(i.t2)}`, '1R / 2R'],
        ['Exit', 'by 15:15', 'if the stop is not hit'],
        qtyLine(i.entry, i.stop, settings),
      ]),
      riskBlock(i),
      timeMachineBlock(i.timeMachine),
      evidence(i.evidence, [], i.setup),
      newsBlock(i),
      i.alsoSignals?.length ? h('div', { class: 'small muted' }, `Also signalled by: ${i.alsoSignals.join(', ')} (same trade — take one position only).`) : null,
      h('div', { class: 'small muted' }, `Valid until ${i.validUntil}. Place the stop-loss order right after entering.${i.side === -1 ? ' Intraday short (MIS): check your broker allows MIS shorting on this stock.' : ''}`));
  }
  return h('article', { class: `idea ${i.side === 1 ? 'buy' : 'short'}` }, head,
    h('div', { class: 'idea-what' }, h('strong', null, i.status === 'EXIT NOW' ? 'Square off now (15:15)' : `In trade since ${i.entryTime}`), ` — ${i.setup}.`),
    levels([
      ['Entry', fmt.inr(i.entry), i.entryTime],
      ['Now', fmt.inr(i.ltp), null],
      ['P&L', delta(i.pnlPct), fmt.r(i.r)],
      ['Stop-loss', fmt.inr(i.stop), `risk ${fmt.pctPlain((risk / i.entry) * 100, 2)}`, 'bad'],
      ['Exit', 'by 15:15', 'unless stopped'],
    ]),
    newsBlock(i));
}

/** Conditional idea (watch-list or next-session plan). */
function planCard(i, settings, state) {
  const isPlan = i.status === 'PLAN';
  const entry = i.trigger, stop = i.estStop;
  const head = h('header', null, actionTag(i.side),
    h('a', { class: 'idea-sym', href: `#/stock/${encodeURIComponent(i.symbol)}` }, i.symbol),
    h('span', { class: 'muted small' }, i.name),
    h('span', { class: 'spacer' }), gradeBadge(i.grade, i.score), h('span', { class: 'num small muted' }, ` ${i.score}`));
  const verb = i.side === 1 ? 'BUY' : 'SHORT SELL';
  let what;
  if (isPlan) {
    const up = i.side === 1;
    const conds = [];
    if (i.allow?.orb) conds.push(`a 5-min close ${up ? 'above the opening-range high' : 'below the opening-range low'} (range = 09:15–09:30, until 12:30)`);
    if (i.allow?.pd) conds.push(`a 5-min close ${up ? `above yesterday's high ${fmt.inr(i.pdh)}` : `below yesterday's low ${fmt.inr(i.pdl)}`} (until 13:30)`);
    if (i.allow?.vwp) conds.push(`a ${up ? 'dip to' : 'pop to'} the 21-EMA that closes back ${up ? 'above' : 'below'} it in an intraday ${up ? 'uptrend' : 'downtrend'} (10:00–14:00)`);
    what = h('div', { class: 'idea-what' },
      h('strong', null, `${verb} only if triggered after 09:30`), ' — ', conds.join('; or '), `, with price ${up ? 'above' : 'below'} VWAP and above-average volume`,
      i.inPlayVolume ? `, and only if the first 15 minutes trade at least ${fmt.vol(i.inPlayVolume)} shares ("in play").` : ', and only if the stock is "in play" (heavy first-15-minute volume).');
  } else {
    what = h('div', { class: 'idea-what' }, h('strong', null, `${verb} if triggered`), ' — ', h('ul', { class: 'plain' }, i.triggers.map((t) => h('li', null, t.text, h('span', { class: 'muted' }, ` (until ${t.until})`)))));
  }
  const lv = isPlan
    ? (entry
      ? [[i.side === 1 ? 'Trigger (prev. high)' : 'Trigger (prev. low)', fmt.inr(entry)], ['Stop ≈', fmt.inr(stop), 'final stop set at the signal', 'bad'], ['Objectives', `${fmt.inr(i.t1)} / ${fmt.inr(i.t2)}`, '1R / 2R'], ['Last close', fmt.inr(i.close)], qtyLine(entry, stop, settings)]
      : [['Trigger', 'opening range', 'known at 09:30'], ['Stop', 'range midpoint', 'set at the signal', 'bad'], ['Last close', fmt.inr(i.close)], ['Pivot · R1 · S1', `${fmt.num(i.pivots.P)} · ${fmt.num(i.pivots.R1)} · ${fmt.num(i.pivots.S1)}`]])
    : [['Nearest trigger', fmt.inr(entry), i.distancePct != null ? `${fmt.pct(i.distancePct)} from ${fmt.inr(i.ltp)}` : null], ['Stop ≈', stop ? fmt.inr(stop) : 'at signal', null, 'bad'], ['VWAP', fmt.inr(i.vwap)], i.orh ? ['Opening range', `${fmt.num(i.orl)} – ${fmt.num(i.orh)}`] : null, stop ? qtyLine(entry, stop, settings) : null];
  const extra = isPlan ? [i.narrowCpr ? badge('Narrow CPR', 'info', 'Central pivot range is narrow: trend days are more likely') : null, i.compress ? badge('NR7 / inside bar', 'info', 'Compressed range: expansion likely') : null] : [];
  return h('article', { class: `idea ${i.side === 1 ? 'buy' : 'short'} plan` }, head, what, levels(lv), evidence(i.evidence, extra, i.setup), newsBlock(i), tmButton(i.symbol, i.side, entry, stop));
}

// ---- Watchlist, not proven: best-aligned stocks with a full if-then plan and a verdict
const VERDICT_BADGE = { FAVOURABLE: ['✔ FAVOURABLE', 'buy'], MARGINAL: ['⚠ MARGINAL', 'warn'], SKIP: ['⛔ SKIP', 'sell'] };
const ICONS = { stop: '⛔', warn: '⚠', ok: '✔' };
function watchCard(w, live) {
  const [vt, vc] = VERDICT_BADGE[w.verdict] || ['?', ''];
  const tm = w.timeMachine && !w.timeMachine.error ? w.timeMachine : null;
  return h('article', { class: `idea ${w.side === 1 ? 'buy' : 'short'} plan watch-idea` },
    h('header', null, actionTag(w.side),
      h('a', { class: 'idea-sym', href: `#/stock/${encodeURIComponent(w.symbol)}` }, w.symbol),
      h('span', { class: 'muted small' }, w.name), h('span', { class: 'spacer' }), badge(vt, vc), h('span', { class: 'num small muted' }, ` ${w.score}`)),
    h('ol', { class: 'watch-plan small' }, w.plan.map((t) => h('li', null, t))),
    levels([
      ['Trigger', fmt.inr(w.trigger), w.side === 1 ? "yesterday's high" : "yesterday's low"],
      ["Don't chase beyond", fmt.inr(w.chase)],
      ['Stop-loss', fmt.inr(w.stop), `${fmt.num(w.riskPct)}% away`, 'bad'],
      ['Objectives', `${fmt.inr(w.t1)} / ${fmt.inr(w.t2)}`, '1R / 2R'],
      ['Qty', fmt.int(w.qty), `${w.protectRiskPct}% risk · max loss ₹${fmt.int(w.maxLoss)}`],
      live && w.ltp != null ? ['Now', fmt.inr(w.ltp), w.triggered ? 'at / through the trigger' : `${fmt.num(w.distancePct)}% to go`] : null,
    ]),
    tm ? h('div', { class: 'small' }, h('strong', null, 'Time Machine: '), `${tm.verdict}. ${fmt.num(tm.stopFirst, 1)}% stopped, ${fmt.num(tm.reach1R, 1)}% reach 1R, ${fmt.num(tm.green, 1)}% in profit at 15:15, ${fmt.r(tm.avgR)} average after costs (entry ${w.entryTime}, ${tm.sessions} sessions).`)
      : h('div', { class: 'small muted' }, `Time Machine could not run: ${w.timeMachine?.error || 'no data'}`),
    h('details', { class: 'small' }, h('summary', null, `Checks and why this stock (${w.checks.filter((c) => c.level !== 'ok').length} flagged)`),
      h('ul', { class: 'plain tm-checks' }, w.checks.map((c) => h('li', { class: `lv-${c.level}` }, `${ICONS[c.level]} `, c.text))),
      h('div', { class: 'muted' }, 'Chosen because: ', w.why.join(' · '))),
    newsBlock(w),
    h('div', { class: 'toolbar' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openInTimeMachine({ symbol: w.symbol, side: w.side, entry: w.trigger, stop: w.stop }) }, 'Test in Time Machine →')));
}

function watchlistSection(tp) {
  const wl = tp.watchlist;
  if (!wl) return null;
  const live = tp.state === 'LIVE' || tp.state === 'OPENING';
  const show = wl.items.filter((w) => w.verdict !== 'SKIP');
  const skipped = wl.items.filter((w) => w.verdict === 'SKIP');
  const fav = show.filter((w) => w.verdict === 'FAVOURABLE').length;
  return h('section', { class: 'card watchlist-card' },
    h('div', { class: 'card-head' }, h('h2', null, `Watchlist, not proven · ${dateLabel(wl.date)}`), h('span', { class: 'hint' }, `${fav} favourable · ${show.length - fav} marginal · ${skipped.length} skipped`)),
    h('div', { class: 'note warn small' }, h('strong', null, 'Not a validated signal. '),
      "None of the app's intraday rules has a profitable record after costs yet, so these are the best-aligned stocks with a complete written plan. ",
      'Consider only ✔ FAVOURABLE ideas, at the capital-protection size shown, and only if the trigger really happens. Treat MARGINAL as watch-only. Expect losing trades; never average down.'),
    show.length ? h('div', { class: 'idea-list' }, show.map((w) => watchCard(w, live)))
      : h('div', { class: 'empty-state' }, wl.items.length ? 'Every candidate failed a hard check. No trade is the professional choice today.' : (live ? 'No new breakout ideas after 13:30.' : 'No stock is in a clean daily trend right now.')),
    skipped.length ? h('details', { class: 'small' }, h('summary', null, `Skipped (${skipped.length}): why`),
      h('ul', { class: 'plain' }, skipped.map((w) => h('li', null, h('a', { href: `#/stock/${encodeURIComponent(w.symbol)}` }, w.symbol), ` ${w.action}: `, (w.checks.find((c) => c.level === 'stop') || {}).text || '')))) : null);
}

function ideaColumn(title, hint, items, render, empty) {
  return h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, title), hint ? h('span', { class: 'hint' }, hint) : null),
    items.length ? h('div', { class: 'idea-list' }, items.map(render)) : h('div', { class: 'empty-state' }, empty));
}

export function pageTrades(R, state, { pageHead, card, goStock, enableAlertsButton }) {
  const tp = R.tradePlan;
  const settings = state.settings || R.settings;
  if (!tp) return h('div', { class: 'card' }, h('h2', null, "Today's trades"), h('p', null, 'Run a full refresh to build the trade plan.'));
  const lev = settings.intradayLeverage || 5;
  const nextPlan = tp.state === 'POST' || tp.state === 'NO_SESSION';
  const head = pageHead(nextPlan ? `Trade plan for ${dateLabel(tp.target, true)}` : `Today's trades · ${dateLabel(tp.target, true)}`,
    h('span', null, badge(tp.state === 'LIVE' ? '● LIVE' : tp.state.replace('_', ' '), tp.state === 'LIVE' ? 'buy' : 'info'), ' ', STATE_TEXT[tp.state] || ''),
    enableAlertsButton());
  const sim = R.simulatedAt ? h('div', { class: 'note warn', style: { marginBottom: '12px' } }, `REPLAY — this is what the app would have shown at ${istTime(R.simulatedAt)} (cached data). Press "Full refresh" for live data.`) : null;
  const tiles = h('div', { class: 'tiles' },
    h('div', { class: 'tile' }, h('div', { class: 'label' }, 'NIFTY 50 today'), h('div', { class: 'value' }, tp.nifty ? fmt.num(tp.nifty.ltp) : '—'), h('div', { class: 'delta' }, tp.nifty ? delta(tp.nifty.chgPct) : h('span', { class: 'muted' }, 'not trading yet'))),
    h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Market regime'), h('div', { class: 'value' }, tp.regime?.label || '—'), h('div', { class: 'small muted' }, tp.regime?.buySetupsActive ? 'swing buys active' : 'swing buys paused')),
    h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Stocks in play'), h('div', { class: 'value' }, tp.scanned ? `${tp.inPlayCount} / ${tp.scanned}` : '—'), h('div', { class: 'small muted' }, 'heavy first-15-min volume')),
    h('div', { class: 'tile' }, h('div', { class: 'label' }, "Today's suggested trades"),
      h('div', { class: 'value' }, tp.day.closed ? `${tp.day.wins} / ${tp.day.closed} won` : tp.day.open ? `${tp.day.open} open` : '—'),
      h('div', { class: 'delta' },
        tp.day.closed ? h('span', null, `realised ${fmt.r(tp.day.netR)} · avg `, delta(tp.day.avgPct)) : null,
        tp.day.open ? h('span', { class: 'muted' }, `${tp.day.closed ? ' · ' : ''}${tp.day.open} open (${fmt.r(tp.day.openR)} unrealised)`) : null,
        !tp.day.closed && !tp.day.open ? h('span', { class: 'muted' }, 'none yet') : null)),
    h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Data'), h('div', { class: 'value', style: { fontSize: '16px' } }, tp.lastBar ? `candle ${tp.lastBar}` : '—'), h('div', { class: 'small muted' }, tp.delayMin != null && tp.state === 'LIVE' ? `${tp.delayMin} min behind` : istTime(R.generatedAt))),
  );
  const sections = [];
  if (tp.state === 'LIVE' && tp.delayMin != null && tp.delayMin >= 6) {
    sections.push(h('div', { class: 'note bad' }, `⚠ The latest 5-minute candle is ${tp.delayMin} minutes old. Signals may be stale — check the live price with your broker before acting, or press "Refresh intraday".`));
  }
  if (tp.state === 'LIVE' || tp.state === 'CLOSING' || tp.state === 'OPENING') {
    if (tp.state === 'LIVE') {
      sections.push(h('section', { class: 'card enter-card' },
        h('div', { class: 'card-head' }, h('h2', null, `Enter now (${tp.enter.length})`), h('span', { class: 'hint' }, `sized at ${fmt.pctPlain(settings.riskPerTradePct, 1)} risk of ${fmt.inr(settings.capital, 0)} · up to ${lev}× intraday leverage`)),
        tp.enter.length ? h('div', { class: 'idea-list' }, tp.enter.map((i) => liveCard(i, settings, 'enter')))
          : h('div', { class: 'empty-state' }, 'No new signal on the last candle. Keep watching the lists below — this page refreshes after every 5-minute candle.')));
    }
    if (tp.active.length || tp.state !== 'OPENING') {
      sections.push(h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, `In trade (${tp.active.length})`), h('span', { class: 'hint' }, 'hold to 15:15 unless the stop-loss is hit')),
        tp.active.length ? h('div', { class: 'idea-list' }, tp.active.map((i) => liveCard(i, settings, 'active'))) : h('div', { class: 'empty-state' }, 'No open intraday trades.')));
    }
    if (tp.state !== 'CLOSING') {
      sections.push(h('div', { class: 'grid g2' },
        ideaColumn(`Watching to BUY (${tp.watchLong.length})`, 'in play · daily uptrend', tp.watchLong, (i) => planCard(i, settings, tp.state), tp.state === 'OPENING' ? 'Waiting for the opening range.' : 'No in-play stock in a daily uptrend is waiting for a trigger.'),
        ideaColumn(`Watching to SHORT SELL (${tp.watchShort.length})`, 'in play · daily downtrend · intraday only', tp.watchShort, (i) => planCard(i, settings, tp.state), tp.state === 'OPENING' ? 'Waiting for the opening range.' : 'No in-play stock in a daily downtrend is waiting for a trigger.')));
    }
  }
  if (['PRE', 'POST', 'NO_SESSION'].includes(tp.state) || (tp.state === 'OPENING')) {
    const planDate = tp.state === 'POST' ? R.plan.tomorrow.date : tp.target;
    if (tp.planReady) {
      sections.push(h('div', { class: 'grid g2' },
        ideaColumn(`BUY candidates · ${dateLabel(planDate)}`, 'daily uptrend · conditional', tp.nextLong.slice(0, 10), (i) => planCard(i, settings, tp.state), 'No candidates.'),
        ideaColumn(`SHORT SELL candidates · ${dateLabel(planDate)}`, 'daily downtrend · intraday only', tp.nextShort.slice(0, 10), (i) => planCard(i, settings, tp.state), 'No candidates.')));
    } else {
      sections.push(h('div', { class: 'note' }, "Tomorrow's plan is built from today's final daily candle — it appears after the post-close refresh (~15:40 IST)."));
    }
  }
  const deepCard = R.simulatedAt ? null : deepSuggestionsCard(R, card, goStock);
  if (deepCard) sections.push(deepCard);
  const wls = watchlistSection(tp);
  if (wls) sections.push(wls);
  if (tp.done.length) {
    sections.push(card(`Done today (${tp.done.length})`, 'every signal and how it ended', dataTable({
      columns: [
        { key: 'status', label: 'Result', render: (d) => badge(d.status, d.status === 'STOP HIT' ? 'sell' : d.pnlPct > 0 ? 'buy' : d.pnlPct != null ? '' : 'ghost', d.note || null) },
        { key: 'symbol', label: 'Stock', render: (d) => symCell(d.symbol, d.name) },
        { key: 'action', label: 'Trade', render: (d) => h('span', null, actionTag(d.side), ' ', h('span', { class: 'small' }, d.setup)) },
        { key: 'sigTime', label: 'Signal' }, { key: 'entry', label: 'Entry', num: true, render: (d) => fmt.inr(d.entry) },
        { key: 'stop', label: 'Stop', num: true, render: (d) => fmt.inr(d.stop) },
        { key: 'exit', label: 'Exit', num: true, render: (d) => (d.exit != null ? h('span', null, fmt.inr(d.exit), h('div', { class: 'small muted' }, d.exitTime)) : '—') },
        { key: 'pnlPct', label: 'P&L', num: true, render: (d) => h('span', null, delta(d.pnlPct), d.r != null ? h('div', { class: 'small muted' }, fmt.r(d.r)) : null) },
        { key: 'suggested', label: 'Selection', sortable: false, render: (d) => d.suggested ? badge('Eligible', 'info') : badge('Research only', 'ghost', 'Insufficient strategy or stock-level evidence') },
      ], rows: tp.done, sortKey: 'sigTime', sortDir: 'asc', onRow: (d) => goStock(d.symbol),
    })));
  }
  const swing = (R.swing?.buys || []).filter((b) => !b.alreadyRunning).slice(0, 5);
  const dc = dealsCard(tp, card, goStock);
  if (dc) sections.push(dc);
  const swingFor = nextPlan ? R.plan.tomorrow.date : R.plan.today.date;
  sections.push(card(`Swing (delivery) BUY · for ${dateLabel(swingFor)}`, R.market.regime.buySetupsActive ? (nextPlan ? 'held days–weeks · see Swing trades' : 'entries at today\'s open / above the trigger — never chase above the max entry') : 'paused: weak market breadth',
    swing.length ? dataTable({
      columns: [
        { key: 'score', label: 'Score', num: true, render: (r) => h('span', null, gradeBadge(r.grade, r.score), ' ', r.score) },
        { key: 'symbol', label: 'Stock', render: (r) => symCell(r.symbol, r.name) },
        { key: 'strategy', label: 'Setup', render: (r) => h('span', null, r.strategy, ' ', statusBadge(r.strategyStatus)) },
        { key: 'entry', label: 'Entry', num: true, render: (r) => h('div', null, fmt.inr(r.entry), h('div', { class: 'small muted' }, r.entryType === 'stop' ? 'buy above' : 'at open')) },
        { key: 'stop', label: 'Stop', num: true, render: (r) => fmt.inr(r.stop) },
        { key: 'trail', label: 'Then trail', num: true, render: (r) => h('span', { class: 'small' }, `Supertrend ${fmt.inr(r.trail)}`) },
      ], rows: swing, onRow: (r) => goStock(r.symbol),
    }) : h('div', { class: 'empty-state' }, R.market.regime.buySetupsActive ? 'No swing setup passed every filter for the next session.' : 'Swing buys are paused while fewer than half the stocks are above their 50-day EMA.')));
  sections.push(card('Rules this plan follows', null, h('ul', { class: 'plain small' },
    h('li', null, 'A rule needs at least 30 trades over 20 active sessions, positive recent and earlier returns, and profitable subsequent outcomes after earlier passes of the history check. The stock also needs five or more trades with the rule and a positive net record.'),
    h('li', null, 'Only "stocks in play" (first-15-minute volume ≥ 1.5× their 10-day average) are traded, and only in the direction of their daily trend (20-day vs 50-day EMA).'),
    h('li', null, 'Enter at the open of the 5-minute candle after the signal. If that open is beyond the chase limit, the trade is skipped — exactly as in the backtest.'),
    h('li', null, 'Put the stop-loss order in immediately. Every open intraday trade is closed at 15:15. No new entries after 15:00.'),
    h('li', null, 'Quantity risks about your chosen % of capital if the stop is hit (Settings). Consider stopping for the day after two losing trades.'),
    h('li', null, h('a', { href: '#/accuracy' }, 'Review simulated returns by label and the paper results of signals recorded during their entry window.')))));
  return h('div', null, head, sim, tiles, h('div', { class: 'grid section' }, sections));
}
