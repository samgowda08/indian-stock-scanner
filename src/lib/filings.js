import { istParts } from './util.js';

const cache = new Map();
const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const archiveHosts = new Set(['nsearchives.nseindia.com','archives.nseindia.com','nsearchives.nseindia.in','www.nseindia.com','www.nseindia.in']);

function filingDate(value) {
  const parts = /^(\d{2})-([A-Za-z]{3})-(\d{4})(?: |$)/.exec(value || '');
  if (!parts || !months.includes(parts[2])) return null;
  return [parts[3], String(months.indexOf(parts[2]) + 1).padStart(2, '0'), parts[1]].join('-');
}
function attachment(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && archiveHosts.has(u.hostname) && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}

async function feed(kind, symbol, date, request) {
  const board = kind === 'board-meetings';
  try {
    const query = new URLSearchParams({index:'equities', symbol});
    const res = await request('https://www.nseindia.com/api/corporate-' + kind + '?' + query, {
      headers:{'User-Agent':'IndiaStockScanner/1.0', Accept:'application/json'}, signal:AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error();
    const raw = await res.json();
    if (!Array.isArray(raw)) throw new Error();
    const rows = [];
    for (const r of raw) {
      if ((board ? r.bm_symbol : r.symbol) !== symbol) continue;
      const day = filingDate(board ? r.bm_date : r.an_dt);
      if (!day || (board ? day < date : day > date)) continue;
      rows.push({ date:day, subject:board ? r.bm_purpose : r.desc, text:board ? r.bm_desc : r.attchmntText,
        url:attachment(board ? r.attachment : r.attchmntFile), time:board ? '' : String(r.an_dt).slice(12) });
    }
    rows.sort((a,b) => board ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date) || b.time.localeCompare(a.time));
    return { available:true, rows:rows.slice(0, 6) };
  } catch { return { available:false, rows:[] }; }
}

export async function fetchFilings(symbol, now = Date.now(), request = fetch) {
  const {date} = istParts(now);
  const [announcements, meetings] = await Promise.all([
    feed('announcements', symbol, date, request), feed('board-meetings', symbol, date, request),
  ]);
  return { symbol, checkedAt:new Date(now).toISOString(), announcements, meetings };
}

export function stockFilings(symbol) {
  const now = Date.now(), previous = cache.get(symbol);
  if (previous?.expires > now) return previous.result;
  const entry = { expires:now + 15 * 60000 };
  entry.result = fetchFilings(symbol, now).then(data => {
    if (!data.announcements.available || !data.meetings.available) entry.expires = Date.now() + 60000;
    return data;
  });
  if (cache.size >= 256) cache.delete(cache.keys().next().value);
  cache.set(symbol, entry);
  return entry.result;
}
