// On-demand Time Machine for ANY intraday idea on an NSE stock, judged the way a careful trader
// with the last of their capital would: the first job is to survive. Every check is stated with
// its reason; a single hard failure means SKIP. Nothing here places an order.
import { replay, lightPrep, stressRun } from './timemachine.js';
import { riskLimits, sizeFor, ticket } from './riskgate.js';
import { nseFacts, intradayCharges } from './nse-lists.js';
import { stockNews } from './news.js';
import { updateIntraday } from './store.js';
import { istDate, istMinutes } from './util.js';

export const OPEN = 9 * 60 + 15, OR_DONE = 9 * 60 + 30, LAST_ENTRY = 15 * 60;
export const PROTECT_RISK_PCT = 0.5; // the most a last-capital trader should risk on one idea
const r2 = (x) => Math.round(x * 100) / 100;
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const inr = (x) => `₹${Number(x).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export function parseTime(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const min = Number(m[1]) * 60 + Number(m[2]);
  return min - (min % 5); // candles start on 5-minute boundaries
}

/** The rules that turn numbers into SKIP / MARGINAL / FAVOURABLE. Pure, so it is tested directly. */
export function judge(c) {
  const out = [];
  const stop = (text) => out.push({ level: 'stop', text });
  const warn = (text) => out.push({ level: 'warn', text });
  const ok = (text) => out.push({ level: 'ok', text });
  const { side, entry, stopPx, entryMin, tm, stress, facts, prevClose, charges, qty, riskPerShare, liquidity, news, settings } = c;

  // --- can this trade even be placed as an NSE intraday trade?
  if (entryMin < OPEN || entryMin >= LAST_ENTRY) stop(`Entry time ${hhmm(entryMin)} is outside 09:15–15:00. Intraday (MIS) positions are squared off around 15:15–15:20, so there is no time left for the trade.`);
  else if (entryMin < OR_DONE) warn(`Entry at ${hhmm(entryMin)} is inside the first 15 minutes, the wildest part of the day. This app's tested rules never enter before 09:30.`);
  if (prevClose) {
    const gap = Math.abs(entry / prevClose - 1) * 100;
    if (gap > 10) stop(`Entry ${inr(entry)} is ${r2(gap)}% from the previous close ${inr(prevClose)}. Check the price: a move that large needs news, and the Time Machine has not seen it.`);
    else if (gap > 5) warn(`Entry is ${r2(gap)}% from the previous close ${inr(prevClose)}: a big gap day. The replays come from normal days.`);
  }
  if (facts.listAvailable && !facts.listing) stop('This symbol is not on NSE\'s current securities list (suspended, delisted or renamed).');
  if (facts.listing && facts.listing.series !== 'EQ') stop(`Series ${facts.listing.series}: trade-for-trade / non-EQ series is delivery-only, so intraday (MIS) trading and short selling are not allowed.`);
  if (!facts.listAvailable) warn('NSE\'s securities list could not be loaded, so the series and circuit band are unchecked.');
  const band = facts.listing?.band ?? null;
  if (band != null && prevClose) {
    const lo = r2(prevClose * (1 - band / 100)), hi = r2(prevClose * (1 + band / 100));
    if (entry < lo || entry > hi || stopPx < lo || stopPx > hi) stop(`Your levels are outside today's ${band}% circuit limits (${inr(lo)}–${inr(hi)} from the previous close ${inr(prevClose)}).`);
    else if (band <= 5) stop(`${band}% circuit band: the stock can lock at its limit with no buyers (or sellers). Then your stop-loss cannot execute and you cannot exit.`);
    else warn(`${band}% circuit band (${inr(lo)}–${inr(hi)}). A move to the limit can freeze the stock and your stop may not fill.`);
  } else if (facts.listing && band == null) ok('No fixed circuit band (F&O stock; NSE uses dynamic price bands that widen in steps).');
  if (facts.surveillance) stop(`Under NSE surveillance: ${facts.surveillance.list} ${facts.surveillance.stage} (${facts.surveillance.desc}). Higher margins, thin liquidity and exits that can take days.`);
  if (facts.inBan) stop(`In the F&O ban period (${facts.banDate}): open interest is above 95% of the market-wide limit. That means crowded speculation and violent moves. Not for your last capital.`);
  if (side === -1) {
    if (settings.allowShort === false) stop('Short selling is switched off in your Settings.');
    else warn('Short in the cash market is intraday only. If you cannot buy back before the close (for example an upper circuit), the short goes to NSE\'s auction with a penalty.');
  }
  if (String(settings.blockedSymbols || '').toUpperCase().split(/[\s,]+/).includes(c.symbol)) stop(`${c.symbol} is on your blocked list.`);

  // --- money: size, charges, liquidity
  if (!(qty >= 1)) stop('At the capital-protection risk, not even 1 share fits between the entry and the stop. The stop is too wide for your capital.');
  if (charges && qty >= 1) {
    const costPerShare = charges.total / qty;
    if (riskPerShare < 3 * costPerShare) stop(`The stop is only ${r2(riskPerShare / costPerShare)}× the charges per share. Brokerage, STT and fees eat the trade, so the stop must be at least 3× (better 5×) the charges.`);
    else if (riskPerShare < 5 * costPerShare) warn(`The stop is only ${r2(riskPerShare / costPerShare)}× the charges per share. Charges take a big bite out of each win.`);
  }
  if (liquidity?.medianValue > 0 && qty >= 1) {
    const share = (qty * entry) / liquidity.medianValue;
    if (share > 0.2) stop(`Your order would be ${Math.round(share * 100)}% of a typical 5-minute candle's traded value. You would move the price, and exits will slip.`);
    else if (share > 0.05) warn(`Your order is ${Math.round(share * 100)}% of a typical 5-minute candle's traded value. Expect slippage on the stop.`);
  }

  // --- the odds
  if (tm.error) stop(`Time Machine could not run (${tm.error}). With your last capital, do not take a trade you cannot test.`);
  else {
    if (tm.avgR < 0) stop(`Time Machine: on this stock's own past days this trade loses ${Math.abs(tm.avgR)}R on average after costs. The odds are against you.`);
    else if (tm.avgR < 0.1) warn(`Time Machine edge is thin: ${tm.avgR >= 0 ? '+' : ''}${tm.avgR}R average after costs. That is too small to rely on.`);
    else ok(`Time Machine average after costs: +${tm.avgR}R per trade.`);
    if (tm.stopFirst > 45) warn(`Stopped out in ${tm.stopFirst}% of replays. Expect to lose on this more often than not.`);
    if (tm.sessions < 40) warn(`Only ${tm.sessions} past sessions to replay. That is a small sample, so treat the odds as rough.`);
  }
  if (stress) {
    if (stress.dd10 > 20) warn(`If you took ${stress.trades} trades like this at ${stress.riskPct}% risk each, ${stress.dd10}% of runs fall 10% or more from the peak.`);
  }
  if (settings.riskPerTradePct > PROTECT_RISK_PCT) ok(`Your setting risks ${settings.riskPerTradePct}% a trade. The ticket and the run-of-luck test use the capital-protection size of ${PROTECT_RISK_PCT}%. Do not size up with your last capital.`);
  if (news?.eventRisk) stop(`Event risk: ${news.eventRisk}. Results or regulator news can gap the stock through any stop.`);

  const verdict = out.some((x) => x.level === 'stop') ? 'SKIP' : out.some((x) => x.level === 'warn') ? 'MARGINAL' : 'FAVOURABLE';
  return { verdict, checks: out };
}

/** Median traded value of one 5-minute candle over the last 10 completed sessions. */
function medianCandleValue(candles, beforeDate) {
  const dates = [...new Set(candles.map((b) => istDate(b.t)).filter((d) => d < beforeDate))].slice(-10);
  const keep = new Set(dates);
  const vals = candles.filter((b) => keep.has(istDate(b.t))).map((b) => b.c * b.v).filter((x) => x > 0).sort((a, b) => a - b);
  return vals.length ? vals[Math.floor(vals.length / 2)] : null;
}

/**
 * Full check of one idea. `date` = the session the trade is for; `name` = company name (for news).
 * Returns the facts, the Time Machine result, sizing, charges, the stress test and the verdict.
 */
export async function analyzeIdea({ symbol, name, side, entry, stop, entryMin, date, prevSession = null }, { store, settings, offline = false, nowMs = Date.now(), news = true }) {
  const riskPerShare = side * (entry - stop);
  if (!(entry > 0) || !(stop > 0) || ![1, -1].includes(side)) return { error: 'Enter a side, an entry price and a stop price.' };
  if (!(riskPerShare > 0)) return { error: side === 1 ? 'For a BUY the stop must be below the entry.' : 'For a SHORT the stop must be above the entry.' };
  if (riskPerShare / entry > 0.1) return { error: 'The stop is more than 10% away. That is not an intraday stop.' };
  if (entryMin == null) return { error: 'Enter the entry time as HH:MM (IST).' };

  const daily = await store.load('d', symbol);
  const prevDaily = daily?.candles?.filter((b) => istDate(b.t) < date).at(-1);
  // 5-minute history: cached; refreshed when it misses the last completed session (Yahoo keeps ~60 days)
  let m5 = await store.load('m5', symbol);
  const lastDay = m5?.candles?.length ? istDate(m5.candles[m5.candles.length - 1].t) : null;
  const need = prevSession || (prevDaily ? istDate(prevDaily.t) : null);
  if (!offline && (!lastDay || (need && lastDay < need))) {
    const u = await updateIntraday(store, symbol).catch(() => null);
    if (u?.candles?.length) m5 = { candles: u.candles };
  }
  const candles = (m5?.candles || []).filter((b) => istDate(b.t) < date); // nothing from the trade day itself
  // previous close from whichever source has the later session (daily data can lag a day)
  const lastM5 = candles.at(-1);
  const prevClose = lastM5 && (!prevDaily || istDate(lastM5.t) > istDate(prevDaily.t)) ? lastM5.c : prevDaily?.c ?? null;

  const tm = candles.length
    ? replay({ prep: lightPrep(candles), date, entryMin, side, entry, stop, costPct: settings.intradayCostPct, withSamples: true })
    : { error: 'No 5-minute history for this stock.' };
  const L = riskLimits(settings);
  const qty = sizeFor(entry, stop, L);
  const protect = sizeFor(entry, stop, { ...L, perTrade: (settings.capital * Math.min(settings.riskPerTradePct, PROTECT_RISK_PCT)) / 100 });
  const charges = protect >= 1 ? intradayCharges(entry, protect) : null; // for the size the ticket uses
  const stress = tm.samples ? stressRun(tm.samples, { riskPct: Math.min(settings.riskPerTradePct, PROTECT_RISK_PCT) }) : null;
  const facts = await nseFacts(symbol, { offline, nowMs });
  const newsRes = news ? await stockNews(symbol, name, { offline, nowMs }).catch(() => null) : null;
  const liquidity = { medianValue: medianCandleValue(candles, date) };
  const t1 = r2(entry + side * riskPerShare), t2 = r2(entry + 2 * side * riskPerShare);
  const { verdict, checks } = judge({ symbol, side, entry, stopPx: stop, entryMin, tm, stress, facts, prevClose, charges, qty: protect, riskPerShare, liquidity, news: newsRes, settings });
  const idea = { symbol, side, entry: r2(entry), stop: r2(stop), t1, t2 };
  return {
    symbol, side, entry: idea.entry, stop: idea.stop, t1, t2, date, entryTime: hhmm(entryMin),
    riskPerShare: r2(riskPerShare), riskPct: r2((riskPerShare / entry) * 100), prevClose: prevClose != null ? r2(prevClose) : null,
    timeMachine: tm, stress, facts, news: newsRes, liquidity,
    size: { qty, maxLoss: r2(qty * riskPerShare), riskPct: settings.riskPerTradePct, protectQty: protect, protectLoss: r2(protect * riskPerShare), protectRiskPct: Math.min(settings.riskPerTradePct, PROTECT_RISK_PCT), capital: settings.capital, leverage: L.leverage },
    charges, verdict, checks,
    ticket: verdict === 'SKIP' || protect < 1 ? null : ticket(idea, protect),
    lastCandle: candles.length ? `${istDate(candles.at(-1).t)} ${hhmm(istMinutes(candles.at(-1).t))}` : null,
  };
}
