# India Stock Scanner — Intraday & Swing (NSE)

A local web app that scans **all NSE equities** (or a smaller index such as NIFTY 500), analyses
every chart, backtests every strategy with Indian costs, and tells you **which stocks to BUY or
SHORT SELL today**, with entry, stop-loss, quantity and exit — plus swing (delivery) buys and a
ranked outlook for today, tomorrow and the next 5 sessions.

## Start it

Double-click **`start.cmd`** (installs the chart library on first run, starts the server and opens
http://localhost:4500). Or from a terminal:

```powershell
cd india-stock-scanner
npm install
npm start
```

The first full scan of all NSE stocks takes several minutes (5 years of daily candles for ~2,400
stocks + 60 days of 5-minute candles for the 120 most liquid). Keep the window open during market
hours: the app refreshes ~30 seconds after every 5-minute candle closes.

### Automatic start (installed)

A Windows scheduled task, **`\IndiaStockScanner\Server`**, runs the scanner hidden in the background
at every log-on and every weekday at 08:30 IST (before the 08:45 pre-open scan). It never starts a
second copy, has no time limit and restarts itself if it crashes. Just open http://localhost:4500.

- Log: `logs\server.log` in this folder (every scan start/finish and any error).
- Reinstall: `.\install-schedule.ps1` · Remove: `.\install-schedule.ps1 -Uninstall`
- Keep the PC awake during market hours — sleep pauses the scanner (it catches up on wake).
- While the task is running, `start.cmd` will report that port 4500 is in use; that is expected.

### Phone & other devices

Permanent link: **https://stock-scanner.tail13d720.ts.net** (Tailscale Funnel, free; set up once with
`tailscale funnel --bg 4500` and kept running by Tailscale across restarts — see `config\remote.json`).
It is also in **OneDrive\Documents\STOCK-SCANNER-LINK.txt** and Settings → Remote access. Turn it off
with `tailscale funnel --https=443 off`. (`src\tunnel.js` still offers a temporary Cloudflare quick-tunnel
link as a fallback; it is not scheduled.) Visitors from the link must sign in with
the password you set in Settings → Remote access (set it on this PC; it cannot be changed remotely).
The PC must be on and awake. Free cloud hosts can't run the app itself: a full scan of ~2,400 stocks
needs 1–2 GB of memory, a permanent data cache and an always-on scheduler.

## Today's trades (the main page)

| Time (IST) | What the page shows |
|---|---|
| Before 09:15 | **Plan**: BUY candidates (daily uptrend) and SHORT SELL candidates (daily downtrend) with trigger levels, estimated stop, objectives and quantity |
| 09:15–09:30 | Opening range forming — no entries yet |
| 09:30–15:00 | **ENTER NOW** (signal on the last closed candle: entry, *don't-chase* limit, stop, quantity, valid-until), **IN TRADE** (live P&L), **WATCHING** (in-play stocks and their exact trigger) |
| 15:00–15:30 | No new entries; open trades squared off at 15:15 |
| After the close | Today's results + the plan for the next session |

Rules (identical to the backtest):
- Only "stocks in play" (first-15-minute volume ≥ 1.5× the 10-day average), only in the direction
  of the daily trend (20 vs 50-day EMA), only strategies whose record across all stocks is not losing.
- Enter at the open of the 5-minute candle after the signal; skip if that open is beyond the chase
  limit (0.25× daily ATR); stop-loss immediately; exit by 15:15. Shorts are intraday (MIS) only.
- Quantity = your risk % of capital ÷ distance to the stop, capped by the intraday leverage setting.

Every suggested intraday trade from 3 Dec 2026 onward is recorded in a **live journal** (Accuracy
page). The rules were frozen on that date, so the journal is a genuine out-of-sample test.

## Other pages

Dashboard (regime, breadth, sectors) · Intraday (all signals + session levels) · Tomorrow (ranked
outlook) · Swing trades (delivery buys, running trades, exit alerts) · Screener · Strategy lab
(full backtests) · Accuracy (model validation + live records) · Settings.

## Commands

- `npm test` — engine tests (indicators, backtester, calendar, model, no-look-ahead, trade plan).
- `node src/cli.js scan` — full scan from the terminal.
- `node src/cli.js scan --mode=intraday --at="2026-12-03 11:00"` — **replay**: what the trade plan
  showed at that time, using cached data (after a replay, press *Full refresh* for live data).
- Data cache: `%LOCALAPPDATA%\IndiaStockScanner`. Holidays: past NSE holidays are detected from data;
  add future ones to `config/holidays.json`.

## What the evidence says (read before trading)

Backtests on NIFTY 500, 2022–2026, after 0.35% (swing) / 0.15% (intraday) round-trip costs:

| Strategy | Result |
|---|---|
| Volume breakout + leader filter + breadth > 50% + Supertrend trailing exit | PF 1.79, t 8.1, positive every year — but ~flat over the last 12 months |
| MACD momentum (same filters) | PF 1.79, t 6.8 |
| Trend pullback | PF 1.46 overall, losing in the last 12 months |
| Swing short-selling setups, RSI(2) dip-buying | Lost money → only used as EXIT/AVOID alerts |
| Intraday "in play" opening-range breakout (long) | PF ≈ 1.5 on ~60 sessions → promising, not proven |
| Intraday short setups | Roughly break-even or losing → losing ones are never suggested |

The prediction model ranks stocks by their chance of **beating the median stock**; out of sample
its top 10% beat its bottom 10% by about 0.10% per day (t ≈ 2). A small edge, not a guarantee.

**Not investment advice. Not SEBI-registered. Paper-trade first, always use the stop-loss, risk only
a small % per trade, and judge the app by its live journal before using real money.** Data comes
from Yahoo Finance (may be delayed) and NSE public files.
