import { h, fmt, dateLabel, istTime, badge, symCell, dataTable, segmented } from './util.js';
import { sparkline } from './charts.js';
import { signalBoard } from './signal-view.js';
import { shortlistPanel } from './trade-shortlist.js';

function candidates(results, mode) {
  if (mode === 'swing') {
    const held = new Set(results.swing.running.map(row => row.symbol));
    return results.swing.buys.filter(row => !held.has(row.symbol)).map(row => ({
      ...row, action: 'Buy setup', detail: row.strategy,
      level: row.entry, condition: row.entryType === 'stop' ? 'Buy above' : 'Reference for next open',
    }));
  }
  if (mode === 'exits') return results.swing.exits.map(row => ({
    ...row, action: 'Review holding', detail: row.flags.join(' · '), level: row.close, condition: 'Last close',
  }));
  const plan = results.tradePlan;
  if (!plan || plan.state === 'CLOSING') return [];
  const pre = ['PRE', 'POST', 'NO_SESSION', 'OPENING'].includes(plan.state);
  if (pre && !plan.planReady) return [];
  const ideas = pre ? [...plan.nextLong, ...plan.nextShort] : [...plan.watchLong, ...plan.watchShort];
  return ideas.sort((a, b) => b.score - a.score).map(row => ({
    ...row, action: row.side === 1 ? 'Watch buy' : 'Watch short',
    detail: pre ? 'Confirm opening volume and price trigger' : 'Await intraday trigger',
    level: row.trigger, condition: row.trigger == null ? 'Set during session' : pre ? 'Previous session level' : 'Nearest trigger', stop: row.estStop,
  }));
}

export function selectionPage(results, ui) {
  const { plan, market, universe } = results;
  const audit = results.intraday.audit;
  const eligible = audit?.buckets.find(row => row.scheme === 'Stock and strategy');
  const previous = (audit?.buckets || []).filter(row => row.scheme === 'Previous');
  const stocks = new Map(results.stocks.map(stock => [stock.s, stock]));
  const index = market.indices.find(item => !item.error && item.spark?.length);
  const panel = h('section', { class: 'card selection-panel', 'aria-label': 'Trade candidates' });
  const modes = [['intraday', 'Intraday watchlist'], ['swing', 'Swing buys'], ['exits', 'Exit alerts']];
  function draw() {
    const mode = ui.selectionMode || 'intraday';
    const rows = candidates(results, mode);
    const prob = (row, key) => {
      const stock = stocks.get(row.symbol);
      return stock && !stock.short && !stock.stale ? stock[key] : null;
    };
    const target = mode === 'intraday' ? results.tradePlan?.target : plan.lastComplete;
    panel.replaceChildren(
      h('div', { class: 'selection-controls' }, segmented(modes, mode, next => { ui.selectionMode = next; draw(); }),
        h('span', { class: 'muted' }, fmt.int(rows.length), ' setups · ', mode === 'intraday' ? 'for ' : 'as of ', dateLabel(target))),
      dataTable({ rows, empty: 'No qualifying setups in this scan.', maxHeight: true,
        columns: [
          { key: 'symbol', label: 'Stock', render: row => symCell(row.symbol, row.name) },
          { key: 'action', label: 'Setup', render: row => h('div', null, badge(row.action, mode === 'exits' || row.side === -1 ? 'warn' : 'info'), h('div', { class: 'setup-detail' }, row.detail)) },
          { key: 'level', label: mode === 'exits' ? 'Close' : 'Entry level', num: true, render: row => h('div', null, fmt.inr(row.level), h('div', { class: 'small muted' }, row.condition)) },
          ...(mode === 'exits' ? [] : [{ key: 'stop', label: mode === 'intraday' ? 'Est. stop' : 'Initial stop', num: true, render: row => fmt.inr(row.stop) }]),
          { key: 'today', label: dateLabel(plan.today.date), num: true, sort: row => prob(row, 'pT'), render: row => fmt.prob(prob(row, 'pT')) },
          { key: 'next', label: dateLabel(plan.tomorrow.date), num: true, sort: row => prob(row, 'pN'), render: row => fmt.prob(prob(row, 'pN')) },
        ] }),
      h('p', { class: 'selection-foot' }, 'Dated columns show the estimated chance of beating the median stock in the scanned universe. ',
        plan.today.state === 'CLOSED' ? 'The completed session is shown for review. ' : '',
        plan.tomorrow.provisional ? 'The next-session estimate is preliminary. ' : '',
        h('a', { href: '#/accuracy' }, 'View prediction accuracy')));
  }
  draw();
  return h('div', { class: 'selection-page' },
    h('header', { class: 'selection-head' },
      h('div', null, h('h1', null, 'Stock selection'), h('p', null, fmt.int(universe.analyzed), ' of ', fmt.int(universe.total),
        ' stocks analysed · Updated ', istTime(results.generatedAt))),
      index ? h('div', { class: 'selection-index' }, h('div', null, h('span', null, index.name), h('strong', null, fmt.num(index.ltp)), h('span', null, fmt.pct(index.chgPct))), sparkline(index.spark, { color: 'currentColor' })) : null),
    shortlistPanel(results),
    h('p', { class: 'small' }, h('a', { href: '#/paper' }, 'Open automated paper trading and configure email or SMS alerts')),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Intraday evidence')),
      h('p', null, !audit?.first ? 'Run a scan to calculate signal profitability.' : eligible
        ? `In the historical replay, ${eligible.wins} of ${eligible.n} qualifying setups won. Average after costs was ${fmt.pct(eligible.avg)} per setup.`
        : 'No setup passed both profitability checks in the historical replay. Profitability of the revised selection remains unmeasured.'),
      audit?.first && previous.length ? h('p', { class: 'small muted' }, `Previous labels · ${dateLabel(audit.first)} to ${dateLabel(audit.last)} · average per simulated trade after costs`,
        h('br'), ['Promising', 'Unproven', 'Losing'].map(label => previous.find(r => r.label === label)).filter(Boolean)
          .map(r => `${r.label} ${fmt.pct(r.avg)} (${r.n} trades)`).join(' · ')) : null,
      h('a', { href: '#/accuracy' }, 'Compare profitable and losing signals by label')),
    signalBoard(results, ui), panel,
    h('nav', { class: 'selection-links', 'aria-label': 'Analysis tools' },
      h('a', { href: '#/trades' }, 'Intraday entries and exits'),
      h('a', { href: '#/swing' }, 'Swing trade plans'),
      h('a', { href: '#/tomorrow' }, 'Next-session rankings'),
      h('a', { href: '#/screener' }, 'Screen all stocks')));
}
