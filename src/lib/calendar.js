// NSE trading calendar: sessions observed in data + known holidays + Yahoo's next-session hint.
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT, addDays, dayOfWeek, istParts, istDate } from './util.js';

export const PREOPEN_MIN = 9 * 60;        // 09:00 pre-open call auction
export const OPEN_MIN = 9 * 60 + 15;      // 09:15 normal market open
export const CLOSE_MIN = 15 * 60 + 30;    // 15:30 close
export const SETTLE_MIN = CLOSE_MIN + 5;  // treat the daily bar as final from 15:35

export function loadHolidayConfig() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'config', 'holidays.json'), 'utf8'));
    return Object.keys(j.dates || {});
  } catch { return []; }
}

export class TradingCalendar {
  /**
   * @param {string[]} holidays known exchange holidays (YYYY-MM-DD)
   * @param {string[]} sessionDates dates that had a session in the reference index data (sorted)
   */
  constructor({ holidays = [], sessionDates = [] } = {}) {
    this.holidays = new Set(holidays);
    this.sessions = new Set(sessionDates);
    this.first = sessionDates[0] || null;
    this.last = sessionDates[sessionDates.length - 1] || null;
    this.learned = [];
  }

  isTradingDay(date) {
    if (this.sessions.has(date)) return true;           // includes special sessions (e.g. Muhurat)
    if (this.holidays.has(date)) return false;
    const dow = dayOfWeek(date);
    if (dow === 0 || dow === 6) return false;
    // A weekday inside the observed data range without a session was an exchange holiday.
    if (this.first && this.last && date >= this.first && date < this.last) return false;
    return true;
  }

  nextTradingDay(date) {
    let d = date;
    for (let k = 0; k < 20; k++) { d = addDays(d, 1); if (this.isTradingDay(d)) return d; }
    return d;
  }

  prevTradingDay(date) {
    let d = date;
    for (let k = 0; k < 20; k++) { d = addDays(d, -1); if (this.isTradingDay(d)) return d; }
    return d;
  }

  /**
   * Yahoo's currentTradingPeriod tells us the date of the current/next regular session.
   * If it lies beyond weekdays we consider tradable, those weekdays must be holidays.
   */
  learnNextSession(sessionStartUnix, nowMs = Date.now()) {
    if (!sessionStartUnix) return;
    const yDate = istDate(sessionStartUnix);
    const now = istParts(nowMs);
    if (yDate < now.date) return; // stale hint
    let d = now.date;
    // today counts only if its session has not finished yet
    if (!(now.minutes >= CLOSE_MIN)) d = addDays(d, -1);
    const found = [];
    for (let k = 0; k < 15; k++) {
      d = addDays(d, 1);
      if (d >= yDate) break;
      const dow = dayOfWeek(d);
      if (dow !== 0 && dow !== 6 && !this.sessions.has(d) && !this.holidays.has(d)) found.push(d);
    }
    if (found.length > 3) return; // implausible gap; ignore the hint
    for (const h of found) { this.holidays.add(h); this.learned.push(h); }
  }

  status(nowMs = Date.now()) {
    const p = istParts(nowMs);
    const trading = this.isTradingDay(p.date);
    let phase;
    if (!trading) phase = p.dow === 0 || p.dow === 6 ? 'WEEKEND' : 'HOLIDAY';
    else if (p.minutes < PREOPEN_MIN) phase = 'PRE_MARKET';
    else if (p.minutes < OPEN_MIN) phase = 'PRE_OPEN';
    else if (p.minutes < CLOSE_MIN) phase = 'OPEN';
    else phase = 'CLOSED';
    return { ...p, isTradingDay: trading, phase, nextTradingDay: this.nextTradingDay(p.date) };
  }
}

/**
 * Decide which sessions "today" and "tomorrow" refer to, and which completed bar each
 * prediction must be based on. h1 = next session after basis, h2 = the session after that.
 */
export function sessionPlan(cal, lastBarDate, nowMs = Date.now()) {
  const st = cal.status(nowMs);
  const settled = st.isTradingDay && st.minutes >= SETTLE_MIN;
  const partialToday = lastBarDate === st.date && !settled;
  const lastComplete = partialToday ? cal.prevTradingDay(st.date) : lastBarDate;
  let today, tomorrow;
  if (st.isTradingDay && !settled) {
    today = { date: st.date, basis: lastComplete, horizon: 'h1', state: st.phase === 'OPEN' ? 'LIVE' : 'UPCOMING' };
    tomorrow = { date: cal.nextTradingDay(st.date), basis: lastComplete, horizon: 'h2', provisional: true };
  } else if (st.isTradingDay && settled && lastBarDate === st.date) {
    today = { date: st.date, basis: cal.prevTradingDay(st.date), horizon: 'h1', state: 'CLOSED' };
    tomorrow = { date: cal.nextTradingDay(st.date), basis: st.date, horizon: 'h1', provisional: false };
  } else if (st.isTradingDay && settled) {
    today = { date: st.date, basis: lastComplete, horizon: 'h1', state: 'AWAITING_DATA' };
    tomorrow = { date: cal.nextTradingDay(st.date), basis: lastComplete, horizon: 'h2', provisional: true };
  } else {
    today = { date: st.date, basis: null, horizon: null, state: 'MARKET_CLOSED', lastSession: lastComplete };
    tomorrow = { date: cal.nextTradingDay(st.date), basis: lastComplete, horizon: 'h1', provisional: false };
  }
  // Data sanity: the basis should be the session right before the target.
  const expectedBasis = tomorrow.horizon === 'h1' ? cal.prevTradingDay(tomorrow.date) : cal.prevTradingDay(cal.prevTradingDay(tomorrow.date));
  const dataLag = tomorrow.basis && expectedBasis !== tomorrow.basis;
  return { status: st, partialToday, lastComplete, lastBarDate, today, tomorrow, dataLag, expectedBasis };
}
