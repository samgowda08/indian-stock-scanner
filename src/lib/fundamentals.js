// Fundamentals from Screener.in's public company page (allowed by its robots.txt), one request per
// stock, cached for a day. Scored with the India fundamental-screening checklist
// (claude-trading-skills-india): quality 6-point test + red flags. Technicals decide WHEN;
// fundamentals decide whether a stock deserves to be held at all.
import path from 'node:path';
import { DATA_DIR, readJson, writeJson } from './util.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const TTL_MS = 24 * 3600e3;
const DIR = path.join(DATA_DIR, 'fundamentals');
const r1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);

const num = (s) => {
  if (s == null) return null;
  const m = /-?\d+(\.\d+)?/.exec(String(s).replace(/&nbsp;|₹|,|\+/g, '')); // "3,07,413 Cr." → 307413
  return m ? Number(m[0]) : null;
};
const clean = (h) => h.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

function section(html, id) {
  const i = html.indexOf(`id="${id}"`);
  if (i < 0) return '';
  const j = html.indexOf('</section>', i);
  return html.slice(i, j < 0 ? undefined : j);
}

/** First <table> of a section → { headers:[...], rows: Map(label → [values]) }. */
function table(sec) {
  const t = /<table[\s\S]*?<\/table>/.exec(sec)?.[0];
  if (!t) return null;
  const headers = [...(/<thead[\s\S]*?<\/thead>/.exec(t)?.[0] || '').matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => clean(m[1])).slice(1);
  const rows = new Map();
  for (const tr of t.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => clean(m[1]));
    if (cells.length < 2) continue;
    const label = cells[0].replace(/\s*\+$/, '').trim();
    if (label && !rows.has(label)) rows.set(label, cells.slice(1).map(num));
  }
  return { headers, rows };
}
const row = (tb, ...labels) => { for (const l of labels) { const v = tb?.rows.get(l); if (v) return v; } return null; };
const last = (a) => (a && a.length ? a[a.length - 1] : null);
const sum = (a) => (a || []).reduce((s, x) => s + (x ?? 0), 0);

/** Parse a Screener.in company page. Pure (tested with a saved page). */
export function parseScreener(html) {
  const top = {};
  for (const m of section(html, 'top-ratios').matchAll(/<span class="name">([\s\S]*?)<\/span>[\s\S]*?<span class="(?:nowrap )?value">([\s\S]*?)<\/span>\s*<\/li>/g)) {
    top[clean(m[1])] = clean(m[2]);
  }
  // fallback: label/value pairs in the cleaned text
  const topText = clean(section(html, 'top-ratios'));
  const grab = (label) => {
    if (top[label] != null) return num(top[label].split('/')[0]);
    const m = new RegExp(`${label.replace(/[/]/g, '\\/')}\\s*₹?\\s*([-\\d,.]+)`).exec(topText);
    return m ? num(m[1]) : null;
  };
  const ranges = clean(section(html, 'profit-loss').slice(section(html, 'profit-loss').indexOf('ranges-table')));
  const cagr = (title) => {
    const i = ranges.indexOf(title);
    if (i < 0) return {};
    const seg = ranges.slice(i, i + 160);
    const pick = (k) => { const m = new RegExp(`${k}:?\\s*(-?[\\d.]+)%`).exec(seg); return m ? Number(m[1]) : null; };
    return { y10: pick('10 Years'), y5: pick('5 Years'), y3: pick('3 Years'), ttm: pick('TTM'), last: pick('Last Year') };
  };
  const q = table(section(html, 'quarters'));
  const pl = table(section(html, 'profit-loss'));
  const bs = table(section(html, 'balance-sheet'));
  const cf = table(section(html, 'cash-flow'));
  const sh = table(section(html, 'shareholding'));
  const an = section(html, 'analysis');
  const list = (cls) => [...(new RegExp(`class="${cls}[^"]*"[\\s\\S]*?<ul>([\\s\\S]*?)</ul>`).exec(an)?.[1] || '').matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => clean(m[1]));
  const qSales = row(q, 'Sales', 'Revenue'), qProfit = row(q, 'Net Profit');
  const financial = !!row(q, 'Financing Profit') || !!row(pl, 'Financing Profit') || (!row(q, 'Sales') && !!row(q, 'Revenue'));
  const yoy = (arr) => (arr && arr.length >= 5 && arr[arr.length - 5] ? ((last(arr) - arr[arr.length - 5]) / Math.abs(arr[arr.length - 5])) * 100 : null);
  const equity = (last(row(bs, 'Equity Capital')) ?? 0) + (last(row(bs, 'Reserves')) ?? 0);
  const plProfit = row(pl, 'Net Profit'), cfo = row(cf, 'Cash from Operating Activity');
  const n5 = 5;
  const cfoSum = cfo ? sum(cfo.slice(-n5)) : null;
  // the P&L ends with a TTM column; cash flow has financial years only, so compare the same 5 years
  const annualProfit = plProfit && pl.headers[pl.headers.length - 1] === 'TTM' ? plProfit.slice(0, -1) : plProfit;
  const profitSum = annualProfit ? sum(annualProfit.slice(-n5)) : null;
  const promoters = row(sh, 'Promoters'), fiis = row(sh, 'FIIs'), diis = row(sh, 'DIIs'), pub = row(sh, 'Public');
  const shQuarters = sh?.headers || [];
  const change4q = (a) => (a && a.length >= 5 && last(a) != null && a[a.length - 5] != null ? r1(last(a) - a[a.length - 5]) : null);
  return {
    financial,
    ratios: {
      marketCapCr: grab('Market Cap'), price: grab('Current Price'), pe: grab('Stock P/E'), bookValue: grab('Book Value'),
      dividendYield: grab('Dividend Yield'), roce: grab('ROCE'), roe: grab('ROE'),
    },
    growth: { sales: cagr('Compounded Sales Growth'), profit: cagr('Compounded Profit Growth'), roe: cagr('Return on Equity'), price: cagr('Stock Price CAGR') },
    quarter: q ? { label: last(q.headers), sales: last(qSales), netProfit: last(qProfit), salesYoY: r1(yoy(qSales)), profitYoY: r1(yoy(qProfit)) } : null,
    debtToEquity: equity > 0 && row(bs, 'Borrowings') ? r1(last(row(bs, 'Borrowings')) / equity) : null,
    cashConversion: cfoSum != null && profitSum > 0 ? r1((cfoSum / profitSum) * 100) : null,
    shareholding: sh ? {
      asOf: shQuarters[Math.min(shQuarters.length, (promoters || fiis || pub)?.length || 0) - 1] || null,
      promoters: last(promoters), fiis: last(fiis), diis: last(diis), public: last(pub),
      promoters4q: change4q(promoters), fiis4q: change4q(fiis), diis4q: change4q(diis), public4q: change4q(pub),
    } : null,
    pros: list('pros'), cons: list('cons'),
  };
}

/** Quality test (pass ≥ 4 of 6) and red flags, per the India fundamental-screening skill. */
export function scoreFundamentals(f, { industry = null } = {}) {
  if (!f) return null;
  // banks, NBFCs, insurers, AMCs: leverage and cash-flow tests do not apply
  if (!f.financial && /financ|bank|insur|nbfc|asset manage|capital market/i.test(industry || '')) f = { ...f, financial: true };
  const tests = [];
  const t = (name, pass, value) => tests.push({ name, pass, value });
  const g = f.growth || {};
  if (f.financial) t('ROE ≥ 15% (bank/NBFC)', f.ratios.roe != null ? f.ratios.roe >= 15 : null, f.ratios.roe != null ? `${f.ratios.roe}%` : '—');
  else t('ROCE ≥ 15%', f.ratios.roce != null ? f.ratios.roce >= 15 : null, f.ratios.roce != null ? `${f.ratios.roce}%` : '—');
  if (!f.financial) t('Cash from operations ≥ 80% of profit (5 yrs)', f.cashConversion != null ? f.cashConversion >= 80 : null, f.cashConversion != null ? `${f.cashConversion}%` : '—');
  if (!f.financial) t('Debt / equity < 0.5', f.debtToEquity != null ? f.debtToEquity < 0.5 : null, f.debtToEquity != null ? `${f.debtToEquity}` : '—');
  t('Sales growth > 10% a year (5 yrs)', g.sales?.y5 != null ? g.sales.y5 > 10 : null, g.sales?.y5 != null ? `${g.sales.y5}%` : '—');
  if (f.financial) t('Profit growth > 10% a year (5 yrs)', g.profit?.y5 != null ? g.profit.y5 > 10 : null, g.profit?.y5 != null ? `${g.profit.y5}%` : '—');
  else t('Profit growth ≥ sales growth (5 yrs)', g.profit?.y5 != null && g.sales?.y5 != null ? g.profit.y5 >= g.sales.y5 : null, g.profit?.y5 != null ? `${g.profit.y5}%` : '—');
  const p4 = f.shareholding?.promoters4q;
  t('Promoter holding stable or rising (4 qtrs)', p4 != null ? p4 >= -1 : null, p4 != null ? `${p4 > 0 ? '+' : ''}${p4} pp` : '—');
  const known = tests.filter((x) => x.pass !== null);
  const passed = known.filter((x) => x.pass).length;
  // severe flags can veto a holding; cautions (often distorted in consolidated accounts of groups with
  // a lending arm, e.g. high debt or low cash conversion) are shown but never veto on their own
  const flags = [], cautions = [];
  if (p4 != null && p4 <= -3) flags.push(`Promoters cut their stake by ${Math.abs(p4)} percentage points in 4 quarters.`);
  if (!f.financial && f.debtToEquity != null && f.debtToEquity > 1) cautions.push(`High debt: debt/equity ${f.debtToEquity}.`);
  if (!f.financial && f.cashConversion != null && f.cashConversion < 30) cautions.push(`Profits are not turning into cash: operating cash flow is only ${f.cashConversion}% of profit over 5 years.`);
  if (f.quarter?.profitYoY != null && f.quarter.profitYoY <= -25) flags.push(`Latest quarter (${f.quarter.label}) net profit fell ${Math.abs(f.quarter.profitYoY)}% year on year.`);
  if (f.quarter?.netProfit != null && f.quarter.netProfit < 0) flags.push(`Loss in the latest quarter (${f.quarter.label}).`);
  if (f.ratios.pe != null && f.ratios.pe > 80) cautions.push(`Very expensive: P/E ${f.ratios.pe}. Any disappointment can hit the price hard.`);
  if (f.ratios.pe == null && f.ratios.marketCapCr != null) flags.push('No P/E: the company is loss-making over the last 12 months.');
  if (f.ratios.marketCapCr != null && f.ratios.marketCapCr < 500) flags.push(`Micro cap (₹${f.ratios.marketCapCr} Cr): easy to manipulate and can be put under surveillance.`);
  const tag = flags.length >= 2 || (flags.length && cautions.length) ? 'Avoid for holding' : known.length < 3 ? 'Not enough data' : passed >= Math.max(4, known.length - 1) ? 'Quality' : passed >= Math.ceil(known.length / 2) ? 'Fair' : 'Weak';
  return { tests, passed, of: known.length, flags, cautions, tag, financial: f.financial };
}

/** Fetch (cached a day) and score. Offline: cache only. Never throws. */
export async function stockFundamentals(symbol, { offline = false, nowMs = Date.now(), request = fetch, industry = null } = {}) {
  const file = path.join(DIR, `${encodeURIComponent(symbol)}.json`);
  const cached = await readJson(file);
  if (cached && (offline || nowMs - cached.fetchedAt < TTL_MS)) return { ...cached, score: scoreFundamentals(cached.data, { industry }) };
  if (offline) return null;
  for (const variant of ['consolidated/', '']) {
    try {
      const url = `https://www.screener.in/company/${encodeURIComponent(symbol)}/${variant}`;
      const res = await request(url, { headers: { 'User-Agent': UA, Accept: 'text/html' }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) continue;
      const data = parseScreener(await res.text());
      // consolidated pages of companies without subsidiaries can be empty: fall back to standalone
      if (!data.quarter?.sales && !data.quarter?.netProfit && variant) continue;
      const out = { symbol, fetchedAt: nowMs, source: url, data };
      await writeJson(file, out);
      return { ...out, score: scoreFundamentals(data, { industry }) };
    } catch { /* try the next variant */ }
  }
  return cached ? { ...cached, stale: true, score: scoreFundamentals(cached.data, { industry }) } : null;
}
