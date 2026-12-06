import { h, fmt, delta, dateLabel, istTime, dataTable } from './util.js';

export function profitabilityCard(audit, stockStats = {}) {
  const counts = Object.values(stockStats).flatMap(strategies => Object.values(strategies).map(s => s.n || 0));
  const groups = [
    ['Previous', ['Promising', 'Unproven', 'Losing']],
    ['Revised', ['Passed evidence checks', 'Awaiting forward support', 'Inconclusive', 'Negative net record', 'Limited history']],
    ['Stock and strategy', ['Eligible setups']],
  ];
  const rows = groups.flatMap(([scheme, labels]) => labels.map(label =>
    audit?.buckets.find(row => row.scheme === scheme && row.label === label) || { scheme, label, n: 0, days: 0, wins: 0 }));
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', null, 'Intraday signal profitability')),
    counts.length ? h('p', null, counts.filter(n => n >= 20).length + ' of ' + counts.length +
      ' stock and strategy pairs have at least 20 past entries before the focus session. The largest sample has ' +
      Math.max(...counts) + '. A trade also needs at least 20 completed tests using the paper account’s stop and target.') : null,
    audit?.first ? h('p', { class: 'small' }, dateLabel(audit.first, true), ' to ', dateLabel(audit.last, true),
      '. Each session uses labels assigned from earlier sessions. The last row also requires a positive record for that rule on the individual stock.') : null,
    audit?.first ? dataTable({ rows, sortable: false, columns: [
      { key: 'scheme', label: 'Rules' }, { key: 'label', label: 'Label before trade' },
      { key: 'n', label: 'Trades', num: true }, { key: 'days', label: 'Sessions', num: true },
      { key: 'wins', label: 'Wins', num: true },
      { key: 'rate', label: 'Win rate', num: true, render: r => r.n ? fmt.pctPlain(100 * r.wins / r.n) : '—' },
      { key: 'avg', label: 'Avg after costs', num: true, render: r => delta(r.avg) },
      { key: 'overTwo', label: 'Net >2%', num: true, render: r => r.n && Number.isFinite(r.overTwo) ? r.overTwo + ' / ' + r.n : '—' },
      { key: 'losses', label: 'Loss rate', num: true, render: r => r.n ? fmt.prob(r.losses / r.n) : '—' },
      { key: 'worst', label: 'Worst trade', num: true, render: r => delta(r.worst) },
      { key: 'pf', label: 'Profit factor', num: true, render: r => fmt.num(r.pf) },
    ] }) : h('p', { class: 'muted' }, 'Insufficient replay history. Run a scan with historical five-minute candles.'),
    h('p', { class: 'small muted' }, 'Historical candle replay of the current liquid-stock universe, with a 20-session warm-up. Signals can overlap. Each return represents one simulated setup. Profit factor divides total winning returns by total losses.'));
}

export function observedCard(journal) {
  const groups = new Map();
  for (const day of journal.days) for (const obs of day.observations || []) {
    const selection = obs.suggested ? 'Suggested' : 'Research only';
    const key = [obs.version, selection, obs.label].join('|');
    const row = groups.get(key) || { selection, label: obs.label, version: obs.version, settled: 0, wins: 0, pending: 0, total: 0 };
    if (Number.isFinite(obs.netPct)) {
      row.settled++;
      if (obs.netPct > 0) row.wins++;
      row.total += obs.netPct;
    } else row.pending++;
    groups.set(key, row);
  }
  return h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Signals recorded during the entry window')),
    h('p', { class: 'small muted' }, 'The app saves the first observed quote and label while the entry is open. Paper returns use that quote, the simulated exit and the configured costs. Broker fills can differ.'),
    dataTable({ rows: [...groups.values()], sortable: false,
      empty: 'No signals recorded during an entry window yet. Earlier journal files contain reconstructed trades.',
      columns: [
        { key: 'selection', label: 'Selection' }, { key: 'label', label: 'Label at entry' }, { key: 'version', label: 'Rules' },
        { key: 'pending', label: 'Unsettled', num: true }, { key: 'settled', label: 'Settled', num: true },
        { key: 'wins', label: 'Wins', num: true }, { key: 'avg', label: 'Avg after costs', num: true, render: r => delta(r.settled ? r.total / r.settled : null) },
      ] }));
}

export function accountsCard(journal) {
  return h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Forward paper accounts')),
    h('p', { class: 'small' }, 'Each group starts with ₹1,00,000. Each position risks up to 1% of the realised balance at its planned stop, including estimated costs. Capital stays reserved until the exit candle closes. Each account can hold one position per stock and uses no leverage.'),
    journal.trials?.length ? journal.trials.map(trial => h('div', { class: 'section' },
      h('h3', null, 'First observation · ' + istTime(new Date(trial.start).toISOString())),
      h('p', { class: 'small muted' }, 'Rules / universe / stock count / minimum price / turnover threshold / round-trip cost · ' + trial.key),
      dataTable({ rows: trial.accounts, sortable: false, columns: [
        { key: 'name', label: 'Selection' }, { key: 'settled', label: 'Closed', num: true }, { key: 'open', label: 'Open', num: true },
        { key: 'skipped', label: 'Skipped', num: true }, { key: 'wins', label: 'Won', num: true },
        { key: 'overTwo', label: 'Net >2%', num: true, render: r => r.settled ? r.overTwo + ' / ' + r.settled : '—' },
        { key: 'pnl', label: 'Realised P&L', num: true, render: r => fmt.inr(r.pnl) },
        { key: 'drawdown', label: 'Realised drawdown', num: true, render: r => fmt.inr(r.drawdown) },
        { key: 'cash', label: 'Free cash', num: true, render: r => fmt.inr(r.cash) },
      ] }),
      trial.accounts.filter(a => a.latest.length).map(a => h('details', null, h('summary', null, a.name + ' · latest paper entries'),
        dataTable({ rows: a.latest, sortable: false, columns: [
          { key: 'time', label: 'First observed', render: r => istTime(r.time) }, { key: 'symbol', label: 'Stock' },
          { key: 'key', label: 'Rule' }, { key: 'side', label: 'Side', render: r => r.side === 1 ? 'Long' : 'Short' },
          { key: 'qty', label: 'Qty', num: true }, { key: 'entry', label: 'Entry', num: true, render: r => fmt.inr(r.entry) },
          { key: 'stop', label: 'Stop', num: true, render: r => fmt.inr(r.stop) },
          { key: 'exit', label: 'Exit', num: true, render: r => fmt.inr(r.exit) }, { key: 'net', label: 'Net P&L', num: true, render: r => fmt.inr(r.net) },
        ] })))))
      : h('p', { class: 'empty-state' }, 'Awaiting the first entry-window observation under the paper-account rules.'),
    h('p', { class: 'small muted' }, 'Results cover signals seen while the scanner was running. Entries use the recorded quote and exits use five-minute candles. Open positions can lose more than the planned stop. Drawdown uses realised results only.'));
}
