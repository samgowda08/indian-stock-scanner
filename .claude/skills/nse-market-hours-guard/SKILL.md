---
name: nse-market-hours-guard
description: Safety checklist for anything said or done about live NSE trading during Indian market hours (09:00–15:30 IST, Mon–Fri) with the India Stock Scanner. Use it before answering any question during the trading day about entering, exiting, holding, stop-losses, "should I buy now", "it's moving, what do I do", "my stop got hit", "can I take one more trade", whether an order on ★ Orders is still valid, or whenever the user is about to act at their broker (Groww, Zerodha) while the market is open, even if they don't mention timing.
---

# NSE market-hours guard

During market hours, a wrong answer costs real money within minutes. Most damage comes from a few repeatable mistakes:
- acting on stale prices;
- chasing a signal after its window has closed;
- trading past the day's limits;
- revenge or averaging-down after a loss;
- forgetting the stop-loss or the 15:15 square-off.

This skill makes those checks explicit, in order, before you say anything actionable. Pair it with the `nse-order-brief` skill: the brief says *what* is on ★ Orders, and this guard says *whether acting on it right now is safe*.

## Run the brief first

`node india-stock-scanner/.claude/skills/nse-order-brief/scripts/brief.mjs --json`

The JSON contains `now`, `freshness` (market state, last candle, age in minutes, `tooOld`), `todaySoFar` (open and closed trades, R, and the risk gate's trades and risk used), `orders` (each with `validUntil`) and `leftOut`. If the app is unreachable, nothing is safe to act on. Say so and point to `india-stock-scanner\restart.cmd`.

## The checks, in order (stop at the first that fails)

1. **Clock and phase (IST).** Pre-open is 09:00–09:15, the opening range 09:15–09:30, entries are allowed 09:30–15:00, and square-off is 15:15.
   - Before 09:30: no intraday entry. The app's rules never enter in the first 15 minutes, the most erratic part of the day.
   - After 15:00: no new intraday entry. Only manage exits.
   - Swing (CNC) orders on ★ Orders are valid only before 09:15 of their session date.
2. **Data freshness.** If `freshness.tooOld` is true, or the age is over 10 minutes during the session, the app's levels may already be wrong. Say so and tell the user to wait for the next refresh and check the live price in the broker. The Orders page already holds intraday orders back in this case; never work around that by quoting levels from other pages.
3. **Signal validity.** An intraday order is valid for one 5-minute candle (`validUntil`).
   - If that time has passed, or the live price is already beyond the limit price on the card, the trade is missed. **Do not chase.**
   - A missed trade costs nothing, while a chased one usually costs the stop.
4. **Daily limits.** Use `todaySoFar.riskGate`: trades used vs allowed, and risk used vs the daily loss limit. If either limit is reached, the answer is "done for today", however good the next setup looks. After two losing trades in a day, recommend stopping even if limits remain. That is what experienced traders do to avoid revenge trading.
5. **Position hygiene.** Every filled entry needs its stop-loss (SL-M or GTT) placed immediately, at the price on the card. Never move a stop further away, and never average down. Intraday (MIS) positions are squared off by 15:15. Mention that brokers auto-square around 15:15–15:25 with a charge.
6. **Event risk.** A results or regulator headline in the last 24 h, a stock under NSE surveillance (ASM/GSM), a 2%/5% circuit band, or the F&O ban list means no new trade, even if a level triggers. The deep analysis on the stock page shows all of these.

## How to answer

- **Lead with the action:** "Place it", "Skip it: it expired at 10:20", "Done for today: 3 of 3 trades used", or "Wait: the data is 14 minutes old".
- **Quote only numbers from ★ Orders**, and only while they are valid. Never improvise levels, and never promote a WATCH, MARGINAL or research idea to an order.
- **For a stock the user names that isn't on ★ Orders,** you may run it through the Time Machine (`GET http://localhost:4500/api/timemachine?symbol=X&side=1&entry=E&stop=S&time=HH:MM`) and report the verdict honestly. Don't turn a SKIP into a "maybe".
- **Never place, modify or cancel orders,** and never log into the broker. The user acts; you advise.
- **No promises.** If the user is chasing a daily profit target or trying to recover a loss, name it gently and bring them back to the plan: small fixed risk and only tested setups.

## Example

User (11:42): "BEL is moving up fast, should I buy now?"

Run the brief, then reply, for example:

> **Skip it.** BEL isn't on ★ Orders. Its 10:55 signal expired at 11:00, and it's now 1.2% above that card's limit price. Chasing a move that has already happened usually means buying near the short-term top, with the stop far away. Today: 1 of 3 trades used, ₹150 of ₹450 daily risk. If a new signal fires, it will appear on ★ Orders with fresh levels.
