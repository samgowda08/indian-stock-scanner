---
name: nse-order-brief
description: Daily order brief for the India Stock Scanner app (NSE). Tells the user exactly which stocks to place orders for today or tomorrow, and how to enter them at their broker (Groww, Zerodha, etc.), using only the app's ★ Orders list. Use this whenever the user asks what to buy or sell, which stocks to pick, "any trades today", "what should I order in Groww", tomorrow's plan, or anything about acting on the scanner's suggestions, even if they don't say "brief" or "orders".
---

# NSE order brief

The user trades from the India Stock Scanner (`india-stock-scanner/`, served at http://localhost:4500 and their Tailscale link). Its **★ Orders** page holds the only list meant to be acted on. Everything else in the app (watchlists, deep-analysis WATCH calls, research, the R&D lab) is research. Your job is to report that list faithfully. It is not to find trades yourself.

This matters because the user is trading real money with small capital. They want "no mistakes", and they may ask for things no method can deliver (for example 5% profit every day). The protection the app gives is discipline: no tested edge means no trade, and the risk per trade is small and fixed. A brief that improvises picks from other pages, or softens a "no orders" day, removes that protection.

## Steps

1. Run the brief script from the repo root:
   `node india-stock-scanner/.claude/skills/nse-order-brief/scripts/brief.mjs`
   Add `--json` if you need the raw fields. It uses the same `orderList()` as the Orders page, so it cannot disagree with it.
   If it says the app is not reachable, tell the user to run `india-stock-scanner\restart.cmd`, or run `restart-server.ps1` yourself if you have a shell.
2. Check the clock in IST and the market state, then label prices honestly. Swing (Delivery/CNC) orders are valid only **before 09:15** of their session. Intraday (MIS) orders appear only during 09:30–15:00 and expire at their "valid until" time. If a scan is running, say the list may change within minutes.
3. Report in this shape:
   - **Orders to place** (or "No orders right now"): for each one give the stock, BUY/SELL, product, quantity, entry type and price, stop-loss, target, max loss, validity, and the copied steps.
   - **Total risk** if every stop is hit, and the capital needed.
   - One line on **why anything was left out**, if anything was (from "Left out").
   - The **track record** verdict in one line. Until it says the Orders page is proven, remind them that results are still being collected on paper.
4. Broker translation for Groww or similar, when asked:
   - **Swing:** a Delivery stop-loss (trigger) buy order with trigger = limit = the price shown. If it isn't filled by the close, cancel it.
   - **Intraday:** an Intraday limit order at the price shown, then immediately a stop-loss order at the stop shown.
   - Always place the stop-loss as soon as an entry fills.
   - Tell them to check the live price in the broker first, because app prices can lag a few minutes.

## Things to hold the line on

- **No orders → say so plainly and recommend not trading.** Do not offer substitutes from deep-analysis WATCH lists, watchlists or swing research. If the user pushes, explain that those failed at least one check and say which one (the brief's "Left out" and deep counts show it).
- **Never place, modify or cancel orders, and never log into a broker.** Give the steps; the user places them.
- **Never promise returns.** Do not say "sure", "guaranteed" or "safe", and do not give daily profit targets. If asked for 5% a day or "no losses", say briefly why that isn't achievable: 5% a day compounds to about 196,000× in a year, and most intraday traders in India lose money. Then point back to small fixed risk and the track record.
- **Don't change the app's rules** to produce orders: no lowering thresholds, risk limits or evidence checks. A change to strategy rules belongs in the R&D lab (see the `nse-strategy-rnd` skill), tested before it can ever reach Orders.

## Example

User: "market opens soon, what do I buy in groww?"

Run the script, then reply, for example:

> **No orders for today's open (08:52 IST).** None of the 12 strongest stocks passed every check. 6 failed their own backtest after costs, 5 are still in an earlier signal, and 1 is under NSE surveillance. The right move is not to trade. Intraday orders can still appear on ★ Orders between 09:30 and 15:00; check it there.
> Track record: not proven yet (0 of 30 closed orders).
