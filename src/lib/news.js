// News monitor (adapted from the day-trader-skill pack). Yahoo's news feed is empty for NSE
// stocks, so headlines come from Google News RSS (free, no key), searched by company name.
// Headlines are tagged so event risk (results, regulator action) is visible next to a trade:
// such news can move a stock far more than any backtest of normal days expects.
import path from 'node:path';
import { DATA_DIR, readJson, writeJson } from './util.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const TTL_MS = 30 * 60e3;
const DIR = path.join(DATA_DIR, 'news');
const COOLDOWN_FILE = path.join(DIR, '_cooldown.json');
const COOLDOWN_MS = 15 * 60e3; // after a 429 from Google, stop asking for a while
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TAGS = [
  // an actual results event, not an opinion that mentions "earnings" (that wrongly raised event risk)
  ['results', /\b(q[1-4](\s*fy\s*'?\d{2,4})?\s+(results?|earnings|profit|net profit|numbers)|quarterly (results|earnings|numbers)|(results?|earnings) (today|tomorrow|date|preview|beat|miss|announced|declared|on \w+day)|net profit (rises|falls|jumps|surges|drops|declines|up|down|grows|slumps|soars)|board meeting)\b/i],
  ['regulatory', /\b(sebi|penalt(y|ies)|probe|raid|enforcement directorate|\bed\b|fraud|investigation|show[- ]cause|court|ban)\b/i],
  ['corporate action', /\b(dividend|bonus|split|buy-?back|rights issue|record date)\b/i],
  ['deal', /\b(acqui(re|sition)|merger|stake|order (win|worth)|bags? .*order|contract|tie-?up|block deal|bulk deal)\b/i],
  ['rating', /\b(upgrade|downgrade|target price|rating|outperform|underperform|buy call|sell call)\b/i],
];
const tagsFor = (title) => TAGS.filter(([, re]) => re.test(title)).map(([tag]) => tag);
const EVENT_TAGS = new Set(['results', 'regulatory']);

const unescape = (s) => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
const field = (item, tag) => { const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(item); return m ? unescape(m[1]) : ''; };

/** Company name → search phrase ("Bharat Electronics Limited" → "Bharat Electronics"). */
export function searchName(name, symbol) {
  const n = String(name || '').replace(/\b(limited|ltd\.?|ltd)\b/gi, '').replace(/[.,]+$/, '').replace(/\s+/g, ' ').trim();
  return n.length >= 4 ? n : symbol;
}

/**
 * Does the headline itself name the company? Google matches article bodies too, so a list headline
 * like "Nestle, ACC … results today" can come back for an unrelated stock. Only headlines naming the
 * company (or its NSE symbol as a whole word) count — precision over recall.
 */
export function mentions(title, name, symbol) {
  const t = String(title).toLowerCase();
  if (name && t.includes(name.toLowerCase())) return true;
  if (symbol && symbol.length >= 3) {
    const esc = symbol.replace(/[.*+?^${}()|[\]\\&-]/g, (c) => `\\${c}`);
    if (new RegExp(`(^|[^A-Za-z0-9])${esc}([^A-Za-z0-9]|$)`).test(title)) return true;
  }
  return false;
}

export function parseFeed(xml, nowMs = Date.now(), { name = null, symbol = null } = {}) {
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const raw = m[1];
    let title = field(raw, 'title');
    const source = field(raw, 'source');
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    const t = Date.parse(field(raw, 'pubDate'));
    if (!title || !Number.isFinite(t)) continue;
    if ((name || symbol) && !mentions(title, name, symbol)) continue;
    const tags = tagsFor(title);
    items.push({ title, link: field(raw, 'link'), source, time: new Date(t).toISOString(), ageHours: Math.round((nowMs - t) / 36e5 * 10) / 10, tags });
  }
  return items.sort((a, b) => b.time.localeCompare(a.time));
}

/** Headlines from the last ~3 days for one stock. Offline: cache only. */
export async function stockNews(symbol, name, { offline = false, nowMs = Date.now(), request = fetch } = {}) {
  const file = path.join(DIR, `s_${encodeURIComponent(symbol)}.json`);
  const cached = await readJson(file);
  if (cached && (offline || nowMs - cached.fetchedAt < TTL_MS)) return summarize(cached.items, nowMs);
  if (offline) return cached ? summarize(cached.items, nowMs) : null;
  const cool = await readJson(COOLDOWN_FILE);
  if (cool && nowMs < cool.until) return cached ? summarize(cached.items, nowMs) : null;
  try {
    const phrase = searchName(name, symbol);
    const q = encodeURIComponent(`"${phrase}" when:3d`);
    const res = await request(`https://news.google.com/rss/search?q=${q}&hl=en-IN&gl=IN&ceid=IN:en`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
    if (res.status === 429) { await writeJson(COOLDOWN_FILE, { until: nowMs + COOLDOWN_MS }); throw new Error('rate limited'); }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const items = parseFeed(await res.text(), nowMs, { name: phrase === symbol ? null : phrase, symbol }).slice(0, 8);
    await writeJson(file, { symbol, fetchedAt: nowMs, items });
    return summarize(items, nowMs);
  } catch {
    return cached ? summarize(cached.items, nowMs) : null; // news is optional; never fail a scan over it
  }
}

/** Polite batch: one request at a time with a pause, at most `max` stocks per refresh. */
export async function newsFor(pairs, { offline = false, nowMs = Date.now(), max = 12, pauseMs = 1200 } = {}) {
  const out = new Map();
  let fetched = 0;
  for (const [symbol, name] of pairs.slice(0, max)) {
    const file = path.join(DIR, `s_${encodeURIComponent(symbol)}.json`);
    const fresh = (await readJson(file))?.fetchedAt > nowMs - TTL_MS;
    if (!offline && !fresh && fetched++) await sleep(pauseMs);
    out.set(symbol, await stockNews(symbol, name, { offline, nowMs }));
  }
  return out;
}

function summarize(items, nowMs) {
  // tags are recomputed from the headline so cached items follow the current rules
  const fresh = items.map((i) => ({ ...i, tags: tagsFor(i.title), ageHours: Math.round((nowMs - Date.parse(i.time)) / 36e5 * 10) / 10 }));
  const event = fresh.find((i) => i.ageHours <= 24 && i.tags.some((t) => EVENT_TAGS.has(t)));
  return { items: fresh.slice(0, 5), eventRisk: event ? `${event.tags.find((t) => EVENT_TAGS.has(t))} news in the last 24 h` : null };
}
