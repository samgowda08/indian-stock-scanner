// Deep analysis on the stock page and the deep-analysis suggestions on Today's trades.
import { h, fmt, badge, dataTable } from './util.js';
import { preOpenBreakout } from './trade-evidence.js';

const STANCE = {
  BUY: ['good', '▲ BUY on trigger'], WATCH: ['warn', '◆ WATCH'], WAIT: ['', '• WAIT'], AVOID: ['bad', '▼ AVOID'],
};
const LEVEL = { good: '✔', info: 'ℹ', warn: '⚠', bad: '⛔' };
const arrow = (s) => (s == null ? h('span', { class: 'muted' }, 'n/a') : h('b', { class: s > 0.15 ? 'up' : s < -0.15 ? 'down' : 'muted' }, `${s > 0.15 ? '▲' : s < -0.15 ? '▼' : '•'} ${fmt.num(s, 2)}`));
const pct = (p) => (p == null ? '—' : `${Math.round(p * 100)}%`);

export function deepPanel(symbol, card) {
  const body = h('div', null, h('p', { class: 'muted' }, 'Analysing: 7 days of news, fundamentals from Screener.in, NSE surveillance / band / ban lists, results calendar, institutional flows and 10,000 Time Machine replays…'));
  const section = card('Deep analysis', 'news · fundamentals · NSE checks · model · odds', body);
  section.id = 'deep-analysis';
  fetch(`/api/deep?symbol=${encodeURIComponent(symbol)}`).then((r) => r.json()).then((d) => {
    body.replaceChildren(d.error ? h('div', { class: 'note bad' }, d.error) : render(d));
  }).catch((e) => body.replaceChildren(h('div', { class: 'note bad' }, `Could not analyse: ${e.message}`)));
  return section;
}

function render(d) {
  const v = d.verdict;
  const [tone, label] = STANCE[v.stance] || ['', v.stance];
  const sw = d.swing, tm = sw.timeMachine;
  const parts = [];
  parts.push(h('div', { class: `note ${tone} tm-verdict` },
    h('div', null, h('strong', null, `${label}. `), v.headline),
    h('div', { class: 'small' }, `Indicator strength ${v.confidence} · score ${fmt.num(v.score, 2)} on a −1…+1 scale · ${v.agree}% of readings agree · ${v.coverage}% coverage.`)));
  const rec = sw.record;
  if (rec) parts.push(h('div', { class: 'check-box' },
    h('strong', null, 'How this breakout traded in ' + d.symbol),
    rec.n ? h('p', null, `${rec.firstEntry} to ${rec.lastExit} · ${rec.n} completed trades. ${rec.wins} earned a net profit (${pct(rec.wins / rec.n)}). ${rec.aboveTwo} earned more than 2% (${pct(rec.aboveTwo / rec.n)}).`) : h('p', null, 'No completed historical trades.'),
    rec.n ? h('p', null, `Average net return ${fmt.pct(rec.avg)} · profit factor ${rec.pf == null ? '— (no net losses)' : fmt.num(rec.pf, 3)} · latest ${rec.recentN} averaged ${fmt.pct(rec.recentAvg)} · worst trade ${fmt.pct(rec.worst)}.`) : null,
    h('p', { class: 'small' }, rec.reasons.length ? rec.reasons.join('. ') + '.' : 'The historical price rule meets the screening thresholds.'),
    h('p', { class: 'muted small' }, `Replayed one position at a time with ${rec.costPct}% estimated round-trip costs. Opening gaps above entry are skipped. Gaps through the stop exit at the open. Daily bars assume the stop fires first when timing is unclear. Historical news and fundamental filters were unavailable for this test.`)));
  const pr = d.probability;
  parts.push(h('div', { class: 'small' }, h('strong', null, 'Model probability: '),
    pr.nextSession ? `next session ${pct(pr.nextSession.p)} to beat the median stock (rank ${Math.round(pr.nextSession.rank * 100)}/100). ` : '',
    pr.fiveDay ? `5 days ${pct(pr.fiveDay.p)} (rank ${Math.round(pr.fiveDay.rank * 100)}/100). ` : '',
    h('span', { class: 'muted' }, `Held-out ranking AUC · next session ${pr.nextSession?.auc ?? '—'}, five sessions ${pr.fiveDay?.auc ?? '—'} (0.50 is chance ranking). `),
    `Typical daily range: ${fmt.inr(d.price.typicalRange[0])} – ${fmt.inr(d.price.typicalRange[1])} (±1 ATR, ${fmt.num(d.price.atrPct, 1)}%).`));

  if (d.alerts.length) parts.push(h('ul', { class: 'plain tm-checks deep-alerts' }, d.alerts.map((a) => h('li', { class: `lv-${a.level === 'bad' ? 'stop' : a.level === 'warn' ? 'warn' : 'ok'}` }, `${LEVEL[a.level] || '•'} `, a.text))));

  if (v.stance === 'BUY' || v.stance === 'WATCH') {
    parts.push(h('div', { class: v.stance === 'BUY' ? 'check-box good' : 'check-box' }, h('strong', null, `${v.stance === 'BUY' ? 'Conditional swing plan' : 'Reference levels for observation'} · ${d.nextSession || 'awaiting a fresh session'}`),
      h('dl', { class: 'kv' },
        h('dt', null, 'Breakout trigger'), h('dd', null, h('b', null, fmt.inr(sw.trigger)), ' (0.1% above the previous high). Skip an open above this price.'),
        h('dt', null, 'Stop-loss'), h('dd', null, `${fmt.inr(sw.stop)} (2 ATR, ${fmt.num(sw.riskPct, 1)}% away). Place it the moment you buy.`),
        h('dt', null, 'Targets'), h('dd', null, `${fmt.inr(sw.t2)} (2R) · ${fmt.inr(sw.t3)} (3R)`),
        v.stance === 'BUY' ? h('dt', null, 'Quantity') : null, v.stance === 'BUY' ? h('dd', null, `${fmt.int(sw.qty)} shares · estimated loss at stop ₹${fmt.int(sw.maxLoss)} including costs. Gaps can increase the loss.`) : null,
        h('dt', null, 'Exit'), h('dd', null, sw.exit),
        h('dt', null, 'Time Machine'), h('dd', null, tm.error ? `not run: ${tm.error}` : `${fmt.r(tm.avgR)} average after costs · ${fmt.num(tm.stopFirst, 1)}% stopped · ${fmt.num(tm.reach1R, 1)}% reach 1R · ${fmt.num(tm.reach2R, 1)}% reach 2R (${fmt.int(tm.replays)} replays of ${sw.holdDays}-day holds from this stock's own last 2 years)`))));
  }
  if (d.intraday && !d.intraday.error) {
    const i = d.intraday;
    parts.push(h('div', { class: 'small' }, h('strong', null, `Intraday ${i.side === 1 ? 'BUY above' : 'SHORT below'} ${fmt.inr(i.entry)} next session: `),
      `${i.verdict} by the Time Machine checks${i.timeMachine?.error ? '' : ` (${fmt.r(i.timeMachine.avgR)} average)`}. `,
      h('a', { href: '#time-machine', onclick: (e) => { e.preventDefault(); document.getElementById('time-machine')?.scrollIntoView({ behavior: 'smooth' }); } }, 'Test other levels below.')));
  }
  if (d.vetoes.length || d.cautions.length) {
    parts.push(h('ul', { class: 'plain tm-checks' },
      d.vetoes.map((x) => h('li', { class: 'lv-stop' }, `⛔ ${x}`)), d.cautions.map((x) => h('li', { class: 'lv-warn' }, `⚠ ${x}`))));
  }
  parts.push(h('details', { open: true }, h('summary', null, h('strong', null, 'The 10 readings behind the verdict')),
    dataTable({
      columns: [
        { key: 'signal', label: 'Signal', num: true, render: (c) => arrow(c.signal) },
        { key: 'label', label: 'Reading' },
        { key: 'reading', label: 'Detail', sortable: false, render: (c) => h('span', { class: 'small', style: { whiteSpace: 'normal' } }, c.reading) },
        { key: 'weight', label: 'Weight', num: true },
      ], rows: d.components, sortable: false,
    })));
  if (d.news) {
    const m = d.news.sentiment;
    parts.push(h('details', null, h('summary', null, h('strong', null, `News, last 7 days: ${m?.label || '—'}`), h('span', { class: 'muted small' }, ` (${m?.positive ?? 0} positive · ${m?.negative ?? 0} negative of ${m?.total ?? 0})`)),
      d.news.items.length ? h('ul', { class: 'plain small' }, d.news.items.map((n) => h('li', null,
        h('span', { class: n.sentiment.score > 0 ? 'up' : n.sentiment.score < 0 ? 'down' : 'muted' }, n.sentiment.score > 0 ? '▲ ' : n.sentiment.score < 0 ? '▼ ' : '• '),
        h('a', { href: n.link, target: '_blank', rel: 'noopener noreferrer' }, n.title),
        h('span', { class: 'muted' }, ` · ${n.source || 'news'} · ${n.ageHours < 1 ? 'under 1 h' : `${Math.round(n.ageHours)} h`} ago`),
        n.sentiment.words.length ? h('span', { class: 'muted' }, ` · “${n.sentiment.words.join('”, “')}”`) : null))) : h('p', { class: 'muted small' }, 'No headlines naming the company in the last 7 days.'),
      h('p', { class: 'muted small' }, 'Google News headlines that name the company. Sentiment comes from finance wording (order wins, profit up or down, upgrades, raids, penalties), shown in quotes.')));
  }
  if (d.fundamentals?.score) {
    const f = d.fundamentals, r = f.data.ratios, s = f.score, q = f.data.quarter, sh = f.data.shareholding;
    parts.push(h('details', null, h('summary', null, h('strong', null, `Fundamentals: ${s.tag}`), h('span', { class: 'muted small' }, ` (passes ${s.passed} of ${s.of} quality checks)`)),
      h('div', { class: 'grid g2' },
        h('dl', { class: 'kv small' },
          h('dt', null, 'Market cap'), h('dd', null, r.marketCapCr != null ? fmt.cr(r.marketCapCr) : '—'),
          h('dt', null, 'P/E · Book value'), h('dd', null, `${r.pe ?? '—'} · ${r.bookValue != null ? fmt.inr(r.bookValue) : '—'}`),
          h('dt', null, f.data.financial ? 'ROE' : 'ROCE · ROE'), h('dd', null, f.data.financial ? `${r.roe ?? '—'}%` : `${r.roce ?? '—'}% · ${r.roe ?? '—'}%`),
          h('dt', null, 'Sales / profit growth (5 yrs)'), h('dd', null, `${f.data.growth.sales?.y5 ?? '—'}% / ${f.data.growth.profit?.y5 ?? '—'}% a year`),
          q ? h('dt', null, `Latest quarter (${q.label})`) : null, q ? h('dd', null, `sales ${q.salesYoY != null ? fmt.pct(q.salesYoY, 1) : '—'} YoY · profit ${q.profitYoY != null ? fmt.pct(q.profitYoY, 1) : '—'} YoY`) : null,
          sh ? h('dt', null, `Holding (${sh.asOf || '—'})`) : null, sh ? h('dd', null, `promoters ${sh.promoters ?? '—'}% · FII ${sh.fiis ?? '—'}% · DII ${sh.diis ?? '—'}% · public ${sh.public ?? '—'}%`) : null),
        h('ul', { class: 'plain small tm-checks' }, s.tests.map((t) => h('li', { class: t.pass === false ? 'lv-warn' : t.pass ? 'lv-ok' : 'muted' }, `${t.pass === null ? '•' : t.pass ? '✔' : '✗'} ${t.name}: ${t.value}`)))),
      s.flags.length ? h('ul', { class: 'plain small' }, s.flags.map((x) => h('li', { class: 'lv-stop' }, `⛔ ${x}`))) : null,
      f.data.pros.length || f.data.cons.length ? h('div', { class: 'small' }, h('strong', null, 'Screener pros: '), f.data.pros.join(' · ') || '—', h('br'), h('strong', null, 'Screener cons: '), f.data.cons.join(' · ') || '—') : null,
      h('p', { class: 'muted small' }, 'Source: ', h('a', { href: f.source, target: '_blank', rel: 'noopener noreferrer' }, 'Screener.in'), `, fetched ${new Date(f.fetchedAt).toLocaleString('en-IN')}${f.stale ? ' (stale copy: the site did not answer)' : ''}. Promoter pledge is not on the public page: check it in the shareholding filing.`)));
  }
  const tx = d.technicals;
  if (tx) {
    const fb = tx.fib;
    parts.push(h('details', null, h('summary', null, h('strong', null, 'Chart levels: divergence, Fibonacci, trailing stop, corporate actions')),
      h('dl', { class: 'kv small' },
        h('dt', null, 'RSI divergence (60 days)'), h('dd', null, tx.divergence ? `${tx.divergence.type}, ${tx.divergence.barsAgo} bars ago: price ${tx.divergence.price.join(' → ')}, RSI ${tx.divergence.rsi.join(' → ')}. ${tx.divergence.meaning}` : 'None: price and momentum agree.'),
        h('dt', null, 'Fibonacci (last 120 days)'), h('dd', null, fb ? `The last major swing was a ${fb.direction === 'up' ? 'rise' : 'fall'} from ${fmt.inr(fb.direction === 'up' ? fb.swingLow : fb.swingHigh)} to ${fmt.inr(fb.direction === 'up' ? fb.swingHigh : fb.swingLow)}; price has since retraced ${fmt.num(fb.retracedPct, 1)}% of it: ${fb.zone}. Levels: ${Object.entries(fb.levels).map(([k, v]) => `${k} ${fmt.inr(v)}`).join(' · ')}` : '—'),
        h('dt', null, 'Chandelier trailing stop'), h('dd', null, tx.chandelierStop != null ? `${fmt.inr(tx.chandelierStop)} (22-day high − 3 ATR). If you hold the stock, a close below this means the uptrend has broken.` : '—'),
        h('dt', null, 'Corporate actions in the hold'), h('dd', null, !tx.corporateActionsChecked ? 'NSE corporate actions unavailable: check ex-dates before buying.' : tx.corporateActions.length ? tx.corporateActions.map((a) => `${a.subject}, ex-date ${a.exDate}`).join('; ') : 'None announced.')),
      h('p', { class: 'muted small' }, 'Divergences are early warnings, not signals on their own. These readings inform the cautions above; they do not change the verdict score.')));
  }
  parts.push(h('p', { class: 'muted small' },
    `NSE checks: ${d.facts?.listing ? `series ${d.facts.listing.series}, band ${d.facts.listing.band != null ? `${d.facts.listing.band}%` : 'none (F&O)'}` : 'list unavailable'}; surveillance ${d.facts?.survAvailable ? (d.facts.surveillance ? `${d.facts.surveillance.list} ${d.facts.surveillance.stage}` : 'none') : 'unchecked'}; F&O ban ${d.facts?.inBan ? 'YES' : d.facts?.banAvailable ? 'no' : 'unchecked'}; upcoming board meetings ${d.events?.length ? d.events.map((e) => `${e.date} (${e.purpose})`).join(', ') : 'none within the hold'}. `,
    'Based on the close of ', d.asOf, '. This is analysis, not investment advice: no method avoids losses. Size every trade so a loss is affordable.'));
  return h('div', null, ...parts);
}

/** Today's trades: the deep-analysis suggestions and alerts built after the full scan. */
export function deepSuggestionsCard(R, card, goStock) {
  const dp = R.deep;
  if (!dp) return null;
  const items = (dp.items || []).map(i => i.stance === 'BUY' && !preOpenBreakout(i.nextSession)
    ? { ...i, stance: 'WATCH', headline: 'Entry window closed. Refresh for the next session.' } : i);
  const rows = dataTable({
    columns: [
      { key: 'stance', label: 'Call', render: (i) => badge(STANCE[i.stance]?.[1] || i.stance, i.stance === 'BUY' ? 'buy' : i.stance === 'AVOID' ? 'sell' : i.stance === 'WATCH' ? 'warn' : 'ghost') },
      { key: 'symbol', label: 'Stock', render: (i) => h('a', { class: 'sym', href: `#/stock/${encodeURIComponent(i.symbol)}` }, i.symbol) },
      { key: 'score', label: 'Evidence', num: true, render: (i) => h('span', null, `${i.score >= 0 ? '+' : ''}${fmt.num(i.score, 2)}`, h('div', { class: 'small muted' }, `${i.confidence} · ${i.agree}% agree`)) },
      { key: 'record', label: 'Historical breakouts', render: i => i.record?.n ? h('span', null, `${i.record.wins}/${i.record.n} net winners`, h('div', { class: 'small muted' }, `Average ${fmt.pct(i.record.avg)} · PF ${fmt.num(i.record.pf, 3)}`)) : 'Awaiting evidence' },
      { key: 'trigger', label: 'Trigger', num: true, render: (i) => (i.stance === 'BUY' || i.stance === 'WATCH' ? fmt.inr(i.trigger) : '—') },
      { key: 'stop', label: 'Stop', num: true, render: (i) => (i.stance === 'BUY' || i.stance === 'WATCH' ? h('span', null, fmt.inr(i.stop), h('div', { class: 'small muted' }, `${fmt.num(i.riskPct, 1)}% · 2R ${fmt.inr(i.t2)}`)) : '—') },
      { key: 'qty', label: 'Qty', num: true, render: (i) => (i.stance === 'BUY' ? h('span', null, fmt.int(i.qty), h('div', { class: 'small muted' }, `est. loss at stop ₹${fmt.int(i.maxLoss)}`)) : '—') },
      { key: 'why', label: 'Why', sortable: false, render: (i) => h('div', { class: 'small', style: { whiteSpace: 'normal', maxWidth: '520px' } },
        h('strong', null, i.headline), i.vetoes.length ? h('div', { class: 'lv-stop' }, `⛔ ${i.vetoes[0]}`) : null, ...i.top.map((t) => h('div', null, t)),
        h('div', { class: 'muted' }, `News ${i.news || '—'} · fundamentals ${i.fundamentals || '—'} · Time Machine ${i.tmAvgR != null ? fmt.r(i.tmAvgR) : '—'} · model 5-day ${i.p5 != null ? `${Math.round(i.p5 * 100)}%` : '—'}`)) },
    ], rows: items, sortable: false, onRow: (i) => goStock(i.symbol), empty: 'No deep analysis yet: it runs after the next full refresh.',
  });
  const alerts = (dp.alerts || []).filter(a => a.level !== 'good' || items.some(i => i.symbol === a.symbol && i.stance === 'BUY'));
  return card(`Deep-analysis suggestions (swing, 1–3 weeks)`, `${dp.analysed} strongest stocks analysed · ${new Date(dp.builtAt).toLocaleString('en-IN')}`,
    h('div', { class: 'note small' }, 'Each stock below was checked like an experienced investor would: trend on 3 timeframes, relative strength, the prediction model, 7 days of news, fundamentals (Screener.in), institutional holding, NSE surveillance / band / ban, the results calendar and 10,000 Time Machine replays. ',
      h('strong', null, 'A conditional BUY requires a qualifying breakout record. Skip an opening gap above the trigger. '), 'Select a stock to see its net returns, worst trade and exit rules.'),
    alerts.length ? h('ul', { class: 'plain tm-checks deep-alerts' }, alerts.map((a) => h('li', { class: a.level === 'bad' ? 'lv-stop' : 'lv-ok' }, `${LEVEL[a.level] || '•'} `, h('a', { href: `#/stock/${encodeURIComponent(a.symbol)}` }, a.symbol), ': ', a.text.replace(new RegExp(`^${a.symbol}\\s*`), '')))) : null,
    rows);
}
