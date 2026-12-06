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

/** Headlines from the last `days` days for one stock. Offline: cache only. */
export async function stockNews(symbol, name, { offline = false, nowMs = Date.now(), request = fetch, days = 3, max = 8, show = 5 } = {}) {
  const file = path.join(DIR, `s_${encodeURIComponent(symbol)}${days === 3 ? '' : `_${days}d`}.json`);
  const cached = await readJson(file);
  if (cached && (offline || nowMs - cached.fetchedAt < TTL_MS)) return summarize(cached.items, nowMs, show);
  if (offline) return cached ? summarize(cached.items, nowMs, show) : null;
  const cool = await readJson(COOLDOWN_FILE);
  if (cool && nowMs < cool.until) return cached ? summarize(cached.items, nowMs, show) : null;
  try {
    const phrase = searchName(name, symbol);
    const q = encodeURIComponent(`"${phrase}" when:${days}d`);
    const res = await request(`https://news.google.com/rss/search?q=${q}&hl=en-IN&gl=IN&ceid=IN:en`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
    if (res.status === 429) { await writeJson(COOLDOWN_FILE, { until: nowMs + COOLDOWN_MS }); throw new Error('rate limited'); }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const items = parseFeed(await res.text(), nowMs, { name: phrase === symbol ? null : phrase, symbol }).slice(0, max);
    await writeJson(file, { symbol, fetchedAt: nowMs, items });
    return summarize(items, nowMs, show);
  } catch {
    return cached ? summarize(cached.items, nowMs, show) : null; // news is optional; never fail a scan over it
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

function summarize(items, nowMs, show = 5) {
  // tags and sentiment are recomputed from the headline so cached items follow the current rules
  const fresh = items.map((i) => ({ ...i, tags: tagsFor(i.title), sentiment: headlineSentiment(i.title), ageHours: Math.round((nowMs - Date.parse(i.time)) / 36e5 * 10) / 10 }));
  const event = fresh.find((i) => i.ageHours <= 24 && i.tags.some((t) => EVENT_TAGS.has(t)));
  return { items: fresh.slice(0, show), sentiment: newsMood(fresh), eventRisk: event ? `${event.tags.find((t) => EVENT_TAGS.has(t))} news in the last 24 h` : null };
}

// ---- headline sentiment (finance-specific, India wording). Each match adds its weight; the
// headline score is clamped to −1…+1. Deliberately simple and transparent: every phrase that moved
// the score is shown on the page.
const SENTIMENT = [
  [1, /\b(bags?|bagged|wins?|won|secures?|secured|receives?|received|gets?)\b[^.]*?\b(orders?|contracts?|deals?|mandates?)\b/i],
  [1, /\b(net profit|profit|pat|revenue|earnings|ebitda|sales|margins?)s? (rises?|rose|jumps?|jumped|surges?|surged|soars?|grows?|grew|climbs?|up \d|increases?|doubles?)/i],
  [1, /\bbeats? (estimates|expectations|street|forecasts?)\b/i],
  [1, /\b(upgrades?|upgraded)\b/i],
  [1, /\b(raises?|raised|hikes?|hiked) [^.]*?target\b|\btarget (price )?(raised|hiked|upgraded|increased)\b/i],
  [0.7, /\brecord (high|profit|revenue|sales|orders?|order book|quarter)\b/i],
  [0.7, /\b(buy-?back|bonus issue|special dividend)\b/i],
  [0.7, /\b(rall(y|ies|ied)|surges?|surged|soars?|soared|zooms?|skyrockets?|hits? (52-week|record|all-time) high|upper circuit)\b/i],
  [0.5, /\b(approval|approves|approved|nod|clearance|licen[cs]e granted)\b/i],
  [0.5, /\b(acquires?|acquisition|stake (buy|purchase)|expansion|capacity addition|new plant)\b/i],
  [0.7, /\b(outperform|overweight|buy rating|strong buy|initiates? [^.]* buy)\b/i],
  [-1, /\b(net profit|profit|pat|revenue|earnings|ebitda|sales|margins?)s? (falls?|fell|declines?|declined|drops?|dropped|slumps?|slumped|plunges?|plunged|down \d|shrinks?|contracts?|halves|dips?)/i],
  [-1, /\bmiss(es|ed)? (estimates|expectations|street|forecasts?)\b/i],
  [-1, /\b(downgrades?|downgraded)\b/i],
  [-1, /\b(cuts?|lowers?|slashes?) [^.]*?target\b|\btarget (price )?(cut|lowered|slashed|reduced)\b/i],
  [-1, /\b(net )?loss(es)? (widens?|widened|of rs|at rs|reported)\b|\bposts? (a )?loss\b/i],
  [-1, /\b(penalty|penalised|penalized|fined|fine of|show[- ]cause)\b/i],
  [-1, /\b(probe|raids?|searches|fraud|scam|investigation|forensic audit|whistle-?blower)\b/i],
  [-1, /\b(default(s|ed)?|insolvency|nclt|bankrupt(cy)?|ibc)\b/i],
  [-1, /\bsebi (order|bars?|bans?|penal|restrains?)/i],
  [-0.7, /\b(plunges?|plunged|slumps?|slumped|tanks?|tanked|crash(es|ed)?|tumbles?|tumbled|sinks?|sank|hits? 52-week low|lower circuit|falls? \d+%)/i],
  [-0.7, /\b(underperform|underweight|sell rating|reduce rating|sell call)\b/i],
  [-0.5, /\b(resigns?|resigned|resignation|quits?|steps down)\b/i],
  [-0.5, /\b(pledge[ds]?|pledging|invocation)\b/i],
  [-0.5, /\b(strike|fire|blast|recall|shutdown|halts?|halted|outage|cyber ?attack)\b/i],
];

/** One headline → { score: −1…+1, words: [matched phrases] } */
export function headlineSentiment(title) {
  let score = 0;
  const words = [];
  for (const [w, re] of SENTIMENT) { const m = re.exec(title); if (m) { score += w; words.push(m[0]); } }
  return { score: Math.max(-1, Math.min(1, Math.round(score * 100) / 100)), words };
}

/** Recency-weighted mood of a stock's headlines (weight halves about every 2 days). */
export function newsMood(items) {
  let wsum = 0, ssum = 0, pos = 0, neg = 0;
  for (const i of items) {
    const s = i.sentiment ?? headlineSentiment(i.title);
    const w = Math.exp(-Math.max(0, i.ageHours ?? 0) / 70);
    wsum += w; ssum += w * s.score;
    if (s.score > 0) pos++; else if (s.score < 0) neg++;
  }
  const score = wsum ? Math.round((ssum / wsum) * 100) / 100 : 0;
  const label = !items.length ? 'No news' : score >= 0.25 ? 'Positive' : score <= -0.25 ? 'Negative' : pos && neg ? 'Mixed' : 'Neutral';
  return { score, label, positive: pos, negative: neg, total: items.length };
}
