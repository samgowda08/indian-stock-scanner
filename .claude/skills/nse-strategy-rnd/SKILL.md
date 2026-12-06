---
name: nse-strategy-rnd
description: Research protocol for adding or testing a trading strategy in the India Stock Scanner's R&D lab (NSE swing strategies on 5 years of daily data, walk-forward, vs random entries, with Indian costs). Use this whenever the user wants a new strategy, setup, indicator idea, "make the analysis stronger", "find a profitable strategy", backtest a rule, or improve how stocks are picked, so that new ideas are tested honestly instead of being tuned until the past looks good.
---

# NSE strategy R&D

The app's R&D lab (`india-stock-scanner/src/lib/research-lab.js`, page **R&D lab**) tests swing strategies on about 1,100 liquid NSE stocks over 5 years. It uses the same trade simulator as the rest of the app (`src/lib/backtest.js`): entry on the next bar, stop checked first, gaps fill at the open, and round-trip costs on every trade.

The danger in strategy research is overfitting: adjusting rules until history looks great, then losing money live. Every strategy so far shows exactly this. VCP breakouts made +0.54R per trade on the earlier data and −0.09R on the later data they never saw. This protocol exists so that a new idea earns its place instead of being tuned into it.

## Protocol

1. **Write the rule before looking at results.** Write one paragraph covering the setup, entry (next open, or a stop above a level), initial stop, exit and maximum hold, plus where the idea comes from (a skill, a book, the user). Add it to `STRATEGIES` in `research-lab.js` with `key`, `name`, `skill`, `rule`, `maxBars`, `exit(P)` and `signal(P, i)`. Keep the parameters round and conventional (20/50/200-day averages, 1.5× volume, 2 ATR). Fine-tuned numbers are a sign of fitting.
2. **No look-ahead.** `signal(P, i)` may use only bars `≤ i`, and "prior" highs and lows are `[i - 1]`, because `highest`/`lowest` include the current bar. Entries happen at bar `i + 1`, which the simulator enforces. Indicators come from `prepare()`; add new ones there.
3. **Test it.** Add a determinism and no-look-ahead check to `test/rnd.test.js` (copy the existing strategy test), then run `node --test test/`.
4. **Run the lab:** `node india-stock-scanner/.claude/skills/nse-strategy-rnd/scripts/run-lab.mjs` (add `--only=KEY` for one strategy), or use "Run the lab" on the R&D lab page.
5. **Accept the verdict as it comes.** `PASS_RULES` is fixed:
   - at least 100 out-of-sample trades on 30+ stocks;
   - at least +0.10R per trade after costs, profit factor ≥ 1.3, t-statistic ≥ 2;
   - positive in-sample;
   - ≥ 60% of years positive;
   - the last 12 months positive;
   - beats random entries by ≥ 0.05R.

   Do not change these rules, the split date or the cost setting after seeing a result. If you revise a rule, say so to the user, count it as a new attempt, and remember that every extra attempt makes a lucky pass more likely.
6. **Report honestly to the user**, using the table from the script: in-sample, out-of-sample, the last 12 months and random entries. Lead with the out-of-sample result and the edge over random, and mention the survivorship bias (today's stock list).
7. **A pass is a candidate, not a trade.** Nothing reaches the ★ Orders page straight from the lab. A passing strategy first needs paper tracking for at least 4 weeks and 30 closed trades, as on the Track record page. Adding it to Orders is a separate change the user must explicitly approve.

## Ideas worth testing (from claude-trading-skills-india)

Results-season drift (it needs a history of results dates, which the app doesn't have yet), sector rotation into the strongest sectors, pullbacks to the 20-day EMA in RS leaders, NR7/inside-bar breakouts in Stage 2, and pair trades. Prefer ideas with an economic reason to work (institutional buying, earnings surprises) over pure chart patterns.

## Don't

- Don't loosen the app's live rules (Orders, deep-analysis vetoes, risk limits) to make a strategy look usable.
- Don't present in-sample numbers as the result.
- Don't describe any strategy as guaranteed or "no-loss". Even passing strategies here win only 30–45% of trades.
