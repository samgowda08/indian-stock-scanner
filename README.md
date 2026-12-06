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
  of the daily trend (20 vs 50-day EMA). Intraday suggestions require positive strategy and stock evidence.
- Enter at the open of the 5-minute candle after the signal; skip if that open is beyond the chase
  limit (0.25× daily ATR); stop-loss immediately; exit by 15:15. Shorts are intraday (MIS) only.
- Quantity = your risk % of capital ÷ distance to the stop, capped by the intraday leverage setting.

The Accuracy page replays both label systems chronologically using the currently scanned liquid stocks.
A strategy needs at least 30 trades over 20 active sessions, positive earlier and recent net returns,
a profit factor of at least 1.2, and mean daily return above two estimated standard errors.
Earlier passes of that screen must subsequently have produced at least 15 trades over five sessions
with positive mean return and profit factor above one. The stock also needs at least five previous
trades with positive mean net return, average R and profit factor above one.

Historical replay is conditional on today's universe membership. Signals can overlap. Entry-window
observations are saved separately with their first observed quote, rule version and decision. When a
matching simulated exit becomes available the journal deducts the recorded round-trip cost. Older
session files contain candle reconstructions. Finalized sessions retain their original decisions.

Accuracy also counts simulated trades that closed above 2% after costs and records the worst trade.
Three forward paper accounts compare the revised shortlist with the earlier Promising and Unproven
labels. Each starts with ₹1,00,000, reserves full entry value and costs, caps planned risk at 1% of
realised equity per position, and allows one position per symbol. Each account deducts the saved
cost assumption and releases cash after the simulated exit candle completes. Unsettled signals keep
their capital reserved. Drawdown uses closed trades. Only entry-window signals saved with the new
account fields can enter this comparison. Missing scanner coverage can affect the sample.

Stock reports compare completed weekly closes with 50- and 200-week averages, test daily closes
against the preceding 20-session range, and compare 20-, 60- and 250-session returns with NIFTY 50
and a mapped sector proxy on matching dates. The screener can filter for benchmark leaders and
chart or turnover warnings. Governance and financial risks require separate filings research.
The chart and risk checks draw on the [NSE analysis skills](https://github.com/gnkbhuvan/nse-stock-analysis-skills/tree/9c0e586ef79aab9f101fde0a4a61bb416b09f0e6/skills).
Opening a stock report also fetches recent company announcements and upcoming board meetings
from NSE. Each feed shows its availability, the retrieval time and links to original filings
when supplied. These disclosures are research context. They do not adjust a model probability.
The wider research skills are available in Codex for reviewing financial statements and valuation.
The server checks each completed closing price against the dated NSE EQ daily file to the
nearest paisa before it shows a new trade. Accuracy reports coverage. Stocks with a
discrepancy or a missing exchange close can still be researched. Existing paper positions
continue tracking their exits. Same-session live quotes come from five-minute data.

### Trade checks (adapted from the [day-trader-skill](https://github.com/jakeschincariol/day-trader-skill) pack)

Every ENTER NOW idea also gets these checks. The app **never places orders**.

- **Risk gate: PASS or ⛔ BLOCKED.** Ideas are checked best score first against your Settings:
  risk per trade, daily loss limit (0 = 3× the per-trade risk), maximum trades per day, short selling
  allowed, and a blocked-symbols list. It also checks the 09:30–15:00 window. Risk is measured
  from the worse of the entry and the latest price. A PASS comes with a text order ticket to copy
  (MIS LIMIT at the chase price, SL-M at the stop, square off by 15:15).
- **Time Machine.** 10,000 seeded replays (seed 19, repeatable) of the rest of the day. Each replay
  uses this stock's own same-time-of-day 5-minute candles from past sessions before the trade date.
  The app's stop and 15:15 exit rules apply. It shows the chance of being stopped out, of reaching
  1R and 2R, and of being in profit at 15:15, plus the average R after costs, beside the rule's real
  record on that stock. It simulates normal days; it is not a prediction.
- **News.** Google News headlines from the last 3 days (Yahoo has none for NSE stocks). Only
  headlines that name the company count. These are tagged results / regulatory / corporate action /
  deal / rating. Results or regulatory news under 24 h old raises an event-risk warning. Requests
  are cached for 30 min, paced, and capped at 12 stocks per refresh. After a rate limit they pause
  for 15 min.
- **Big-money deals.** NSE bulk and block deals for the latest day: a card on Today's trades, plus
  a line on any idea whose stock appears.

A replay (`--at`) shows no news or deals, so that nothing from after that moment leaks in.

### Time Machine on any stock (stock page)

Every stock page has a **Time Machine** panel for testing any intraday idea before risking money.
Enter the side (BUY / SHORT SELL), entry, stop-loss and entry time. Every plan card on Today's trades
has a **Test in Time Machine →** button that fills these in. The panel judges the trade the way a
trader with the last of their capital should. One hard failure means **SKIP**, any warning means
**MARGINAL**, and only a clean pass is **FAVOURABLE BY THE NUMBERS**.

| Check | Hard SKIP when | Warning when |
|---|---|---|
| Time Machine (10,000 replays, no data from the trade day) | average < 0R after costs, or too little history to test | edge < +0.10R, stopped out > 45%, < 40 sessions |
| Session | entry outside 09:15–15:00 | entry before 09:30 |
| NSE series (`sec_list.csv`) | not EQ (BE/BZ trade-for-trade = delivery only, no intraday) | list unavailable |
| Circuit band | band ≤ 5% (can lock, stop may not fill), or levels beyond the band | 10% / 20% band |
| F&O ban list (`fo_secban.csv`) | stock in the ban period | — |
| Price vs previous close | > 10% away | > 5% away |
| News | results or regulatory headline < 24 h old | — |
| Charges (STT, NSE, SEBI, stamp, GST, brokerage) | stop < 3× charges per share | stop < 5× charges per share |
| Liquidity (median 5-min traded value) | order > 20% of a candle | order > 5% |
| Run of luck (20 trades in a row) | — | > 20% of runs draw down 10% or more |
| Shorts | switched off, or on your blocked list | always: cash shorts are intraday only, a failed buy-back goes to auction |

Size and ticket use the **capital-protection size**: the lower of your risk setting and 0.5% of
capital. The ticket is text only. The panel also shows charges for that size and the break-even
move. Charges are estimated at NSE rates in force since Oct 2024; brokerage is assumed at ₹20 or
0.03% per order, so check your contract note.

## Other pages

**Paper trading** runs on the server after live market scans, including when the browser is closed.
Its ₹1,00,000 simulated account opens confirmed long or short intraday entries that pass the
tested shortlist at a fresh observed quote. The account caps planned risk at 1%, reserves cash
for each position, and records the stop, fixed 2R target, quantity, exit reason and net P&L.
Five-minute bars determine exits, with stop-first handling on ambiguous bars and square-off
from 15:15 IST. Missing candles can delay settlement. Pausing entries continues exit tracking.
Forward results include all closed automated orders, their average net return, the count
earning over 2%, the account return and the largest decline in realised account equity.
The intraday shortlist replays the same bracket exit rules using historical opening prices.
Actual paper entries use the observed quote during the entry candle. Incomplete historical
brackets disqualify a setup. The broader strategy comparison uses its original session exit.

On the scanner PC, open **Paper trading** to enable and test either channel. Email uses a Resend
API key and verified sender. SMS uses a Twilio Account SID, auth token, recipient in international
format and a sending number or Messaging Service SID. Windows encrypts the saved configuration
for the current Windows user. Accepted means the provider accepted the request; the inbox or handset
can receive it later. The alert includes the paper entry, side, target, stop, quantity and IST expiry.
The PC must be awake with the scanner running and market-hours auto-refresh enabled.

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
| Intraday long and short setups | See Accuracy for dated after-cost outcomes by label and stock eligibility |

The prediction model ranks stocks by their chance of **beating the median stock**.
Accuracy reports the walk-forward hit rate and Brier score for that outcome. The separate
forward ranking record scores snapshots saved before 09:15 IST against their frozen universe
with available closing prices. Ranking returns are close-to-close before costs. The automated
paper account measures returns from its own entries and exits after estimated costs.

**Not investment advice. Not SEBI-registered. Paper-trade first, always use the stop-loss, risk only
a small % per trade, and judge the app by its live journal before using real money.** Data comes
from Yahoo Finance (may be delayed) and NSE public files.
