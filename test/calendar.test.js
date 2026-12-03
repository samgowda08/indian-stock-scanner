import test from 'node:test';
import assert from 'node:assert/strict';
import { TradingCalendar, sessionPlan } from '../src/lib/calendar.js';

// Sessions observed in data: Mon 23 Nov .. Wed 2 Dec 2026, with Tue 24 Nov missing (holiday).
const sessions = ['2026-11-23', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-30', '2026-12-01', '2026-12-02'];
const cal = () => new TradingCalendar({ holidays: ['2026-12-25'], sessionDates: sessions });
const ist = (date, hh, mm) => Date.parse(`${date}T00:00:00Z`) - 19800000 + (hh * 60 + mm) * 60000;

test('weekends, configured holidays and data gaps are non-trading days', () => {
  const c = cal();
  assert.equal(c.isTradingDay('2026-11-28'), false); // Saturday
  assert.equal(c.isTradingDay('2026-11-24'), false); // weekday missing inside data
  assert.equal(c.isTradingDay('2026-12-25'), false); // Christmas
  assert.equal(c.isTradingDay('2026-12-03'), true);
  assert.equal(c.nextTradingDay('2026-12-04'), '2026-12-07');
  assert.equal(c.nextTradingDay('2026-12-24'), '2026-12-28');
  assert.equal(c.prevTradingDay('2026-11-25'), '2026-11-23');
});

test('pre-market: today = h1 from yesterday, tomorrow = h2 (provisional)', () => {
  const p = sessionPlan(cal(), '2026-12-02', ist('2026-12-03', 1, 23));
  assert.equal(p.today.date, '2026-12-03'); assert.equal(p.today.basis, '2026-12-02'); assert.equal(p.today.horizon, 'h1');
  assert.equal(p.tomorrow.date, '2026-12-04'); assert.equal(p.tomorrow.horizon, 'h2'); assert.equal(p.tomorrow.provisional, true);
  assert.equal(p.partialToday, false); assert.equal(p.dataLag, false);
});

test('market open with a partial bar for today', () => {
  const c = new TradingCalendar({ holidays: [], sessionDates: [...sessions, '2026-12-03'] });
  const p = sessionPlan(c, '2026-12-03', ist('2026-12-03', 11, 0));
  assert.equal(p.status.phase, 'OPEN'); assert.equal(p.partialToday, true);
  assert.equal(p.lastComplete, '2026-12-02'); assert.equal(p.today.state, 'LIVE');
  assert.equal(p.tomorrow.basis, '2026-12-02'); assert.equal(p.tomorrow.horizon, 'h2');
});

test('after the close: tomorrow becomes a final h1 prediction from today', () => {
  const c = new TradingCalendar({ holidays: [], sessionDates: [...sessions, '2026-12-03'] });
  const p = sessionPlan(c, '2026-12-03', ist('2026-12-03', 16, 10));
  assert.equal(p.partialToday, false); assert.equal(p.today.state, 'CLOSED'); assert.equal(p.today.basis, '2026-12-02');
  assert.equal(p.tomorrow.date, '2026-12-04'); assert.equal(p.tomorrow.basis, '2026-12-03'); assert.equal(p.tomorrow.horizon, 'h1');
});

test('weekend: next session is Monday from Friday close', () => {
  const c = new TradingCalendar({ holidays: [], sessionDates: [...sessions, '2026-12-03', '2026-12-04'] });
  const p = sessionPlan(c, '2026-12-04', ist('2026-12-05', 10, 0));
  assert.equal(p.status.phase, 'WEEKEND'); assert.equal(p.today.state, 'MARKET_CLOSED');
  assert.equal(p.tomorrow.date, '2026-12-07'); assert.equal(p.tomorrow.basis, '2026-12-04'); assert.equal(p.tomorrow.horizon, 'h1');
});

test("Yahoo's next-session hint marks an unknown holiday", () => {
  const c = cal();
  // Thursday 08:00, Yahoo says the next session is Monday 7 Dec -> Thu 3 and Fri 4 are holidays
  c.learnNextSession(Date.parse('2026-12-07T03:45:00Z') / 1000, ist('2026-12-03', 8, 0));
  assert.deepEqual(c.learned, ['2026-12-03', '2026-12-04']);
  assert.equal(c.isTradingDay('2026-12-03'), false);
  const c2 = cal();
  c2.learnNextSession(Date.parse('2026-12-03T03:45:00Z') / 1000, ist('2026-12-03', 8, 0));
  assert.deepEqual(c2.learned, []);
});
