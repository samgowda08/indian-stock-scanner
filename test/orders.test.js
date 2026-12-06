// "Orders" page: only orders that passed every check, capped by trades per day and capital.
import test from 'node:test';
import assert from 'node:assert/strict';
import { orderList } from '../public/js/order-list.js';

const settings = { capital: 30000, riskPerTradePct: 1, maxTradesPerDay: 3, intradayLeverage: 5 };
const before = Date.parse('2026-12-07T08:30:00+05:30'), after = Date.parse('2026-12-07T09:20:00+05:30');
const deep = (symbol, o = {}) => ({ symbol, name: symbol, stance: 'BUY', qty: 30, maxLoss: 146, trigger: 88.74, stop: 83.87, t2: 98.48, score: 0.7, nextSession: '2026-12-07', top: ['▲ Trend up'], ...o });
const R = (items, tp = { state: 'PRE', enter: [] }) => ({ settings, tradePlan: tp, deep: { items } });

test('orders: only deep BUY calls, with NSE tick prices and the steps to type', () => {
  const { orders, skipped } = orderList(R([deep('IDFCFIRSTB'), deep('DLF', { stance: 'WATCH' }), deep('GCSL', { stance: 'AVOID' })]), { settings, nowMs: before });
  assert.deepEqual(orders.map((o) => o.symbol), ['IDFCFIRSTB']);
  const o = orders[0];
  assert.equal(o.product, 'Delivery (CNC)');
  assert.equal(o.entry.price, 88.75);      // trigger rounded UP to ₹0.05
  assert.equal(o.stop, 83.85);             // stop rounded DOWN to ₹0.05
  assert.match(o.steps[0], /BUY 30 × IDFCFIRSTB · Delivery \(CNC\) · Stop-limit \(SL\) order · trigger ₹88.75 · limit ₹88.75/);
  assert.equal(skipped.length, 0);         // WATCH / AVOID are simply not orders
});

test('orders: a swing plan expires at that session\'s 09:15, and 0-share calls never appear', () => {
  assert.equal(orderList(R([deep('IDFCFIRSTB')]), { settings, nowMs: after }).orders.length, 0);
  const r = orderList(R([deep('EICHERMOT', { qty: 0 })]), { settings, nowMs: before });
  assert.equal(r.orders.length, 0);
  assert.match(r.skipped[0].why, /risk budget/);
});

test('orders: capped by trades per day and by available capital', () => {
  const items = [deep('A', { score: 0.9 }), deep('B', { score: 0.8 }), deep('C', { score: 0.7 }), deep('D', { score: 0.6 })];
  const r = orderList(R(items), { settings, nowMs: before });
  assert.deepEqual(r.orders.map((o) => o.symbol), ['A', 'B', 'C']);
  assert.match(r.skipped.find((s) => s.symbol === 'D').why, /3 trades a day/);
  const rich = orderList(R([deep('X', { qty: 300, trigger: 100, stop: 95 })]), { settings, nowMs: before }); // ₹30,000 needed
  assert.equal(rich.orders.length, 1);
  const tooBig = orderList(R([deep('X', { qty: 400, trigger: 100, stop: 95 })]), { settings, nowMs: before });
  assert.equal(tooBig.orders.length, 0);
  assert.match(tooBig.skipped[0].why, /Not enough capital/);
});

test('orders: intraday ENTER NOW only when live and the risk gate passed; replays never order', () => {
  const enter = [{ symbol: 'BEL', name: 'BEL', side: 1, key: 'ORB_L', entry: 426.95, chase: 429.11, stop: 423.58, t1: 430.32, score: 80, setup: 'ORB', validUntil: '10:15', risk: { verdict: 'PASS', qty: 44, maxLoss: 148 } },
    { symbol: 'TCS', side: 1, key: 'ORB_L', entry: 1, stop: 0.9, risk: { verdict: 'BLOCK', reasons: ['3 of 3 trades today already used.'] } }];
  const live = orderList(R([], { state: 'LIVE', enter }), { settings, nowMs: after });
  assert.deepEqual(live.orders.map((o) => `${o.symbol} ${o.product}`), ['BEL Intraday (MIS)']);
  assert.match(live.skipped[0].why, /3 of 3/);
  assert.equal(orderList(R([], { state: 'POST', enter }), { settings, nowMs: after }).orders.length, 0);
  assert.equal(orderList({ ...R([deep('A')]), simulatedAt: '2026-12-03' }, { settings, nowMs: before }).orders.length, 0);
});
