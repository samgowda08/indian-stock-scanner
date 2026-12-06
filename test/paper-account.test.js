import test from 'node:test';
import assert from 'node:assert/strict';
import { paperAccounts } from '../src/lib/paper-account.js';

const date = '2026-12-07';
const trade = (symbol, time, extra = {}) => ({ symbol, key: 'ORB', sigTime: time, observedAt: date + 'T' + time + ':15+05:30',
  suggested: true, legacyLabel: 'Promising', paperTrial: 'frozen', referencePrice: 100, stop: 99.5, costPct: 0.15, side: 1, ...extra });
test('simultaneous signals share cash, exits release capital, and realised P&L includes costs', () => {
  const first = trade('A', '09:40', { exit: 103, netPct: 2.85, exitTime: '10:00' });
  const blocked = trade('B', '09:40');
  const blockedUntilClose = trade('C', '10:02');
  const short = trade('D', '10:05', { side: -1, stop: 100.5, exit: 102, netPct: -2.15, exitTime: '10:10', legacyLabel: 'Unproven' });
  const [trial] = paperAccounts([{ date, observations: [short, blocked, first, blockedUntilClose] }]);
  const [current, promising, unproven] = trial.accounts;
  const qty = Math.floor(100000 / 100.15);
  const gain = qty * 2.85;
  const loss = Math.floor((100000 + gain) / 100.15) * 2.15;
  assert.deepEqual([current.settled, current.skipped, current.overTwo, current.open, current.wins], [2, 2, 1, 0, 1]);
  assert.ok(Math.abs(current.pnl - gain + loss) < 1e-8);
  assert.ok(Math.abs(current.cash - 100000 - current.pnl) < 1e-8);
  assert.ok(Math.abs(current.drawdown - loss) < 1e-8);
  assert.deepEqual([promising.settled, unproven.settled], [1, 1]);
  assert.equal(unproven.latest[0].qty, qty);
});
test('older candle replays never start a forward account, cohorts and open positions remain separate', () => {
  const first = trade('A', '09:40', { stop: 90, costPct: 0 });
  const sameStock = trade('A', '09:45', { stop: 90, costPct: 0 });
  const [a,b] = paperAccounts([{ date, observations: [
    { ...first, paperTrial: undefined }, first, sameStock, { ...sameStock, paperTrial: 'changed', suggested: false },
  ] }]);
  assert.equal(a.accounts[0].open, 0);
  assert.equal(b.accounts[0].open, 1);
  assert.equal(b.accounts[0].cash, 90000);
  assert.equal(b.accounts[0].skipped, 1);
  assert.equal(b.accounts[0].pnl, 0);
});
