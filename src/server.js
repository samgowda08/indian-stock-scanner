// Local web server: JSON API + static UI + background scans with market-hours auto refresh.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { Worker } from 'node:worker_threads';
import { APP_ROOT, DATA_DIR, istDate, istParts, log, readJson, writeJson } from './lib/util.js';

// `--log`: also write everything to logs/server.log inside the project (used by the scheduled
// task, which has no console window). Rotates to server.old.log past 2 MB.
if (process.argv.includes('--log')) {
  const dir = path.join(APP_ROOT, 'logs');
  const file = path.join(dir, 'server.log');
  fs.mkdirSync(dir, { recursive: true });
  try { if (fs.statSync(file).size > 2e6) fs.renameSync(file, path.join(dir, 'server.old.log')); } catch { /* new log */ }
  const out = fs.createWriteStream(file, { flags: 'a' });
  const fmtArg = (a) => (typeof a === 'string' ? a : a instanceof Error ? a.stack : JSON.stringify(a));
  for (const k of ['log', 'warn', 'error']) {
    const orig = console[k].bind(console);
    console[k] = (...args) => { orig(...args); out.write(`${args.map(fmtArg).join(' ')}\n`); };
  }
  process.on('uncaughtException', (e) => { console.error(`[${istParts().iso} IST] Uncaught error:`, e); setTimeout(() => process.exit(1), 300); });
  process.on('unhandledRejection', (e) => { console.error(`[${istParts().iso} IST] Unhandled rejection:`, e); });
}
import { loadSettings, saveSettings } from './lib/settings.js';
import { RESULTS_FILE } from './lib/scanner.js';
import { CandleStore, updateIntraday } from './lib/store.js';
import { randomUUID } from 'node:crypto';
import { loadBook, saveBook, balances, paperPerformance, settleOrder, openSignals, dispatchAlerts } from './lib/auto-paper.js';
import { loadAlertConfig, storeAlertConfig, configure, visibleConfig, sendAlert, channels } from './lib/alert-delivery.js';
import { TradingCalendar, loadHolidayConfig } from './lib/calendar.js';
import { stockDetail } from './lib/detail.js';
import { stockFilings } from './lib/filings.js';
import { analyzeIdea, parseTime, OPEN as MKT_OPEN, OR_DONE, LAST_ENTRY } from './lib/idea-check.js';
import { analyzeDeep } from './lib/deep-analysis.js';
import { recordOrders, settleAll, trackSummary, alertNewOrders } from './lib/order-track.js';
import { parseHoldings, resolveHoldings, loadIsinMap, reviewPortfolio, PORTFOLIO_DIR, loadPortfolio } from './lib/portfolio.js';
import { buildPulse } from './lib/pulse.js';
const pulseCache = { key: null, at: 0, data: null };
const pfJob = { running: false, done: 0, total: 0, msg: 'Idle', error: null };
async function deepCached(symbol) {
  const hit = deepCache.get(symbol);
  if (hit && Date.now() - hit.at < 20 * 60e3 && hit.basis === results.generatedAt) return hit.data;
  const data = await analyzeDeep(symbol, { store, results, settings: loadSettings() });
  if (!data.error) deepCache.set(symbol, { at: Date.now(), basis: results.generatedAt, settingsKey: JSON.stringify(loadSettings()), data });
  return data;
}
async function runPortfolioReview(holdings) {
  Object.assign(pfJob, { running: true, done: 0, total: holdings.filter((h) => h.resolved).length, msg: 'Starting', error: null });
  try {
    const review = await reviewPortfolio(holdings, { results, deepFn: deepCached, onProgress: (k, n, sym) => Object.assign(pfJob, { done: k, total: n, msg: `Analysing ${sym} (${k + 1}/${n})` }) });
    await writeJson(path.join(PORTFOLIO_DIR, 'review.json'), review);
    Object.assign(pfJob, { running: false, done: pfJob.total, msg: 'Done' });
  } catch (e) { Object.assign(pfJob, { running: false, error: e.message, msg: 'Failed' }); log('Portfolio review failed:', e.message); }
}
const LAB_FILE = path.join(DATA_DIR, 'research', 'lab.json');
const labJob = { running: false, frac: 0, msg: 'Idle', error: null };
function runResearchLab() {
  if (labJob.running) return false;
  Object.assign(labJob, { running: true, frac: 0, msg: 'Starting', error: null });
  const w = new Worker(new URL('./research-worker.js', import.meta.url), { workerData: { settings: loadSettings() }, resourceLimits: { maxOldGenerationSizeMb: 4096 } });
  w.on('message', (m) => {
    if (m.type === 'progress') Object.assign(labJob, { frac: m.frac, msg: m.msg });
    else if (m.type === 'done') { Object.assign(labJob, { running: false, frac: 1, msg: 'Done' }); log('R&D lab finished'); }
    else if (m.type === 'error') { Object.assign(labJob, { running: false, error: m.error, msg: 'Failed' }); log('R&D lab failed:', m.error); }
  });
  w.on('error', (e) => { Object.assign(labJob, { running: false, error: e.message, msg: 'Failed' }); log('R&D lab worker error:', e.message); });
  w.on('exit', () => { if (labJob.running) Object.assign(labJob, { running: false, msg: 'Stopped' }); });
  return true;
}
const deepCache = new Map(); // symbol → { at, data } for 20 minutes
import { verifySnapshot } from './lib/exchange-closes.js';
import { preOpenBreakout } from '../public/js/trade-evidence.js';
import { UNIVERSES } from './lib/universe.js';
import { hasPassword, setPassword, isRemote, isLoggedIn, tryLogin, logout, LOGIN_PAGE } from './lib/auth.js';

const PORT = Number(process.env.PORT) || 4500;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC = path.join(APP_ROOT, 'public');
const VENDOR = {
  '/vendor/lightweight-charts.js': path.join(APP_ROOT, 'node_modules', 'lightweight-charts', 'dist', 'lightweight-charts.standalone.production.js'),
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
const store = new CandleStore();

let paperQueue = Promise.resolve(), pendingAlerts = true, heartbeatRunning = false, paperError = null, configCache;
function paperJob(fn) {
  const task = paperQueue.then(fn);
  paperQueue = task.catch(() => {});
  return task;
}
async function deliveryConfig() {
  return configCache ??= await loadAlertConfig();
}
async function processPaper(scan) {
  await paperJob(async () => {
    const book = await loadBook();
    const pending = book.orders.filter(o => o.exitAt == null);
    if (scan || pendingAlerts) {
      for (const order of pending) {
        let tape = await store.load('m5', order.symbol);
        if (scan && !scan.intraday.ltps[order.symbol]) {
          const updated = await updateIntraday(store, order.symbol);
          if (updated?.candles?.length) tape = updated;
        }
        settleOrder(order, tape?.candles || [], Date.now());
      }
      const config = await deliveryConfig();
      if (scan) {
        openSignals(book, scan, Date.now(), config);
        book.checkedAt = Date.now();
      }
      if (scan || pending.length) await saveBook(book);
      await dispatchAlerts(book, config, saveBook);
      pendingAlerts = book.orders.some(o => channels.some(ch => ['queued','sending'].includes(o.alerts[ch].state)));
    }
  });
  paperError = null;
}
function runPaper(scan) {
  if (!scan && heartbeatRunning) return;
  if (!scan) heartbeatRunning = true;
  processPaper(scan).catch(() => { paperError = 'Paper processing failed. Check that the local data folder and alert settings are accessible.'; })
    .finally(() => { if (!scan) heartbeatRunning = false; });
}

// ---------------------------------------------------------------- results cache
let results = null, resultsGz = null, resultsEtag = null, resultsMtime = 0;
async function loadResults() {
  try {
    const st = await fsp.stat(RESULTS_FILE);
    const txt = await fsp.readFile(RESULTS_FILE, 'utf8');
    const next = JSON.parse(txt);
    await verifySnapshot(next);
    resultsGz = zlib.gzipSync(JSON.stringify(next));
    results = next;
    resultsEtag = `"${results.generatedAt}-${results.closeVerification?.matched ?? 'replay'}"`;
    resultsMtime = st.mtimeMs;
  } catch { results = null; resultsGz = null; resultsEtag = null; }
}
/** Pick up results written by the command line (e.g. a replay) while the server is running. */
async function reloadIfChanged() {
  if (job.running) return;
  try {
    const st = await fsp.stat(RESULTS_FILE);
    if (st.mtimeMs > resultsMtime + 1) await loadResults();
  } catch { /* no results yet */ }
}

// ---------------------------------------------------------------- scan jobs
const job = { running: false, mode: null, reason: null, startedAt: null, finishedAt: null, frac: 0, msg: 'Idle', error: null, lastFull: 0, lastIntraday: 0 };

function startScan(mode = 'full', reason = 'manual') {
  if (job.running) return false;
  if (!results) mode = 'full';
  const settings = loadSettings();
  Object.assign(job, { running: true, mode, reason, startedAt: Date.now(), frac: 0, msg: 'Starting…', error: null });
  log(`Scan started (${mode}, ${reason})`);
  const w = new Worker(new URL('./worker.js', import.meta.url), { workerData: { settings, mode }, resourceLimits: { maxOldGenerationSizeMb: 4096 } });
  let reported = false;
  w.on('message', async (m) => {
    if (m.type === 'progress') { job.frac = m.frac; job.msg = m.msg; }
    else if (m.type === 'done') {
      reported = true;
      await loadResults();
      const now = Date.now();
      if (mode === 'full') job.lastFull = now;
      job.lastIntraday = now;
      Object.assign(job, { running: false, finishedAt: now, frac: 1, msg: `Updated in ${m.durationSec}s` });
      const tp = results?.tradePlan;
      if (results?.generatedAt === m.generatedAt && !results.simulatedAt) runPaper(results);
      if (results?.generatedAt === m.generatedAt && !results.simulatedAt) {
        recordOrders(results, loadSettings()).then(async (added) => {
          if (added.length) {
            log(`Orders: ${added.length} new order(s): ${added.map((o) => `${o.side} ${o.symbol}`).join(', ')}`);
            // tell the user right away on their phone (email / SMS set up in the app); once per order
            const sent = await alertNewOrders(added, await loadAlertConfig().catch(() => ({})), sendAlert);
            for (const s of sent) log(`Order alert ${s.ok ? 'sent' : 'NOT sent'}: ${s.symbol} by ${s.channel}${s.ok ? '' : ` (${s.error})`}`);
          }
          return settleAll(store);
        }).catch((e) => log('Order track failed:', e.message));
      }
      log(`Scan finished (${mode}) in ${m.durationSec}s · ${results?.universe?.analyzed ?? '?'} stocks · plan ${tp?.state || '—'}: ${tp ? `${tp.enter.length} enter, ${tp.active.length} in trade, ${tp.nextLong.length} buy / ${tp.nextShort.length} short candidates` : 'n/a'}`);
    } else if (m.type === 'error') {
      reported = true;
      Object.assign(job, { running: false, finishedAt: Date.now(), error: m.error, msg: 'Scan failed' });
      log('Scan failed:', m.stack || m.error);
    }
  });
  w.on('error', (e) => { Object.assign(job, { running: false, error: e.message, msg: 'Scan failed' }); log('Worker error:', e.stack || e.message); });
  w.on('exit', (code) => { if (!reported && job.running) Object.assign(job, { running: false, error: job.error || `Scan stopped unexpectedly (exit ${code})`, msg: 'Scan failed' }); });
  return true;
}

// ---------------------------------------------------------------- market clock
let cal = null, calAt = 0;
async function calendar() {
  if (cal && Date.now() - calAt < 30 * 60e3) return cal;
  const n = await store.load('d', '^NSEI');
  cal = new TradingCalendar({
    holidays: [...loadHolidayConfig(), ...(results?.plan?.learnedHolidays || [])],
    sessionDates: n ? n.candles.map((b) => istDate(b.t)) : [],
  });
  calAt = Date.now();
  return cal;
}

async function schedulerTick() {
  try {
    const s = loadSettings();
    if (!s.autoRefreshMin || job.running) return;
    const st = (await calendar()).status();
    if (!st.isTradingDay) return;
    const now = Date.now(), m = st.minutes;
    const sinceFull = now - job.lastFull, sinceIntra = now - job.lastIntraday;
    const fullEvery = (results?.universe?.total || 0) > 1000 ? 60 : 30; // big universes take minutes to rescan
    // NSE 5-minute candles close on exact 5-minute marks (09:20, 09:25, …); refresh just after each one
    const secIntoCandle = (Math.floor(now / 1000) + 19800) % 300;
    if (m >= 8 * 60 + 45 && m < 9 * 60 + 15) {                       // pre-open: fresh plan for the day
      if (sinceFull > 45 * 60e3) startScan('full', 'pre-open refresh');
    } else if (m >= 9 * 60 + 15 && m < 15 * 60 + 35) {              // market hours
      if (results?.plan?.today?.date !== st.date || sinceFull > fullEvery * 60e3) startScan('full', 'market-hours refresh');
      else if (s.autoRefreshMin <= 5) {
        if (secIntoCandle >= 25 && secIntoCandle < 120 && sinceIntra > 150e3) startScan('intraday', 'new 5-minute candle');
      } else if (sinceIntra > s.autoRefreshMin * 60e3) startScan('intraday', 'intraday refresh');
    } else if (m >= 15 * 60 + 36 && m < 17 * 60) {                  // after close: final data + tomorrow
      if (results?.plan?.today?.state !== 'CLOSED' && sinceFull > 5 * 60e3) startScan('full', 'post-close final');
    }
  } catch (e) { log('Scheduler:', e.message); }
}

// ---------------------------------------------------------------- http helpers
function send(res, code, body, headers = {}) {
  res.writeHead(code, { 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
function sendJson(req, res, obj, code = 200) {
  const txt = JSON.stringify(obj);
  if (/\bgzip\b/.test(req.headers['accept-encoding'] || '') && txt.length > 2048) {
    send(res, code, zlib.gzipSync(txt), { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
  } else send(res, code, txt, { 'Content-Type': 'application/json' });
}
async function readBody(req, limit = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const ch of req) { size += ch.length; if (size > limit) throw new Error('Body too large'); chunks.push(ch); }
  const txt = Buffer.concat(chunks).toString('utf8');
  return txt ? JSON.parse(txt) : {};
}
async function serveFile(res, file) {
  try {
    const data = await fsp.readFile(file);
    send(res, 200, data, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  } catch { send(res, 404, 'Not found', { 'Content-Type': 'text/plain' }); }
}

const SYMBOL_RE = /^[A-Z0-9&\-_^.]{1,30}$/;

async function readForm(req) {
  let txt = '';
  for await (const ch of req) { txt += ch; if (txt.length > 4096) throw new Error('Body too large'); }
  return Object.fromEntries(new URLSearchParams(txt));
}
const TUNNEL_STATE = path.join(APP_ROOT, 'logs', 'tunnel.json');
// permanent link (config/remote.json, e.g. Tailscale Funnel) wins over a temporary Cloudflare quick-tunnel link
const REMOTE_CFG = path.join(APP_ROOT, 'config', 'remote.json');
const readUrl = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')).url || null; } catch { return null; } };
const tunnelUrl = () => readUrl(REMOTE_CFG) || readUrl(TUNNEL_STATE);
const linkIsPermanent = () => !!readUrl(REMOTE_CFG);

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;
  // ---- access control: visitors through the Cloudflare tunnel must sign in
  if (p === '/login' && req.method === 'POST') {
    const form = await readForm(req).catch(() => ({}));
    const r = tryLogin(req, form.password);
    if (!r.ok) return send(res, 401, LOGIN_PAGE(r.error, !hasPassword()), { 'Content-Type': 'text/html; charset=utf-8' });
    res.writeHead(303, { Location: '/', 'Set-Cookie': r.cookie }); return res.end();
  }
  if (p === '/logout') { res.writeHead(303, { Location: '/login', 'Set-Cookie': logout(req) }); return res.end(); }
  const remote = isRemote(req);
  if (remote && !(hasPassword() && isLoggedIn(req))) {
    if (p.startsWith('/api/')) return sendJson(req, res, { error: 'LOGIN_REQUIRED' }, 401);
    if (p !== '/login') { res.writeHead(303, { Location: '/login' }); return res.end(); }
    return send(res, 200, LOGIN_PAGE('', !hasPassword()), { 'Content-Type': 'text/html; charset=utf-8' });
  }
  if (p === '/login') { res.writeHead(303, { Location: '/' }); return res.end(); }
  if (p === '/api/paper' && req.method === 'GET') {
    const book = await loadBook();
    return sendJson(req, res, { enabled: book.enabled, initial: book.initial, ...balances(book), checkedAt: book.checkedAt,
      performance: paperPerformance(book), orders: book.orders.slice(-150).reverse(), remote, error: paperError, autoRefreshMin: loadSettings().autoRefreshMin });
  }
  if (['/api/paper/config','/api/paper/automation','/api/paper/test'].includes(p)) {
    if (remote) return sendJson(req, res, { error: 'Configure paper trading and delivery on the scanner PC.' }, 403);
    if (p === '/api/paper/config' && req.method === 'GET') return sendJson(req, res, visibleConfig(await deliveryConfig()));
    if (req.method !== 'POST' || req.headers['x-scanner-action'] !== 'paper' ||
        (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)) return sendJson(req, res, { error: 'Local app request required.' }, 403);
    try {
      const body = await readBody(req, 10000);
      const result = await paperJob(async () => {
        if (p === '/api/paper/config') {
          const cfg = configure(await deliveryConfig(), body);
          await storeAlertConfig(cfg);
          configCache = cfg;
          return visibleConfig(cfg);
        }
        if (p === '/api/paper/test') {
          if (!channels.includes(body.channel)) throw new Error('Choose email or SMS.');
          const current = await deliveryConfig();
          const draft = Object.fromEntries(Object.entries(body.draft || {}).filter(([key]) => key.startsWith(body.channel)));
          const cfg = configure(current, draft);
          if (!cfg[body.channel + 'Enabled']) throw new Error('Enable this channel before sending a test.');
          await sendAlert(body.channel, cfg, 'NSE paper trading test | Alert delivery check. No trade signal.', randomUUID());
          if (Object.keys(draft).length) {
            try { await storeAlertConfig(cfg); }
            catch { throw new Error('The provider accepted the test, but saving the settings failed. Use Save to retry storage.'); }
            configCache = cfg;
          }
          return { accepted: true, config: visibleConfig(cfg) };
        }
        if (typeof body.enabled !== 'boolean') throw new Error('Choose on or paused.');
        const book = await loadBook();
        book.enabled = body.enabled;
        await saveBook(book);
        return { enabled: book.enabled };
      });
      return sendJson(req, res, result);
    } catch (err) { return sendJson(req, res, { error: err.message }, 400); }
  }
  if (p === '/api/remote') {
    if (req.method === 'POST') {
      // only from this PC: a remote visitor can never change the password
      if (remote) return sendJson(req, res, { error: 'Change the password on the PC itself.' }, 403);
      const body = await readBody(req).catch(() => ({}));
      try { setPassword(body.password); } catch (e) { return sendJson(req, res, { error: e.message }, 400); }
      return sendJson(req, res, { ok: true, hasPassword: true, url: tunnelUrl() });
    }
    return sendJson(req, res, { hasPassword: hasPassword(), url: tunnelUrl(), permanent: linkIsPermanent(), remote });
  }
  if (p === '/api/status') {
    await reloadIfChanged();
    let market = null;
    try { market = (await calendar()).status(); } catch { /* no data yet */ }
    return sendJson(req, res, {
      job: { ...job }, now: istParts(), market, dataDir: DATA_DIR,
      results: results ? { generatedAt: results.generatedAt, mode: results.mode, universe: results.universe.label, analyzed: results.universe.analyzed, plan: { today: results.plan.today, tomorrow: results.plan.tomorrow, lastComplete: results.plan.lastComplete } } : null,
      settings: loadSettings(),
    });
  }
  if (p === '/api/results') {
    if (!results) return sendJson(req, res, { error: 'NO_RESULTS', message: 'No scan yet — the first scan is running.' }, 404);
    if (req.headers['if-none-match'] === resultsEtag) return send(res, 304, '');
    if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return send(res, 200, resultsGz, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', ETag: resultsEtag });
    return send(res, 200, zlib.gunzipSync(resultsGz), { 'Content-Type': 'application/json', ETag: resultsEtag });
  }
  if (p === '/api/scan' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const mode = body.mode === 'intraday' ? 'intraday' : 'full';
    const started = startScan(mode, 'manual');
    return sendJson(req, res, { started, job: { ...job } }, started ? 202 : 409);
  }
  if (p === '/api/stock/filings' && req.method === 'GET') {
    const symbol = url.searchParams.get('symbol') || '';
    if (!SYMBOL_RE.test(symbol) || !results?.stocks.some(s => s.s === symbol)) return sendJson(req, res, { error:'Unknown stock' }, 404);
    return sendJson(req, res, await stockFilings(symbol));
  }
  if (p === '/api/pulse' && req.method === 'GET') {
    // market pulse: regime, breadth, VIX, flows, movers, sectors, results week, corporate actions
    if (!results) return sendJson(req, res, { error: 'NO_RESULTS' }, 404);
    if (pulseCache.key !== results.generatedAt || Date.now() - pulseCache.at > 5 * 60e3) {
      pulseCache.data = await buildPulse(results, { settings: loadSettings() });
      Object.assign(pulseCache, { key: results.generatedAt, at: Date.now() });
    }
    return sendJson(req, res, pulseCache.data);
  }
  if (p === '/api/portfolio' && req.method === 'GET') return sendJson(req, res, { ...(await loadPortfolio()), job: { ...pfJob } });
  if (p === '/api/portfolio' && req.method === 'POST') {
    // holdings stay on this PC only (DATA_DIR/portfolio); never sent anywhere
    const body = await readBody(req, 1024 * 1024).catch(() => ({}));
    if (body.clear) {
      await writeJson(path.join(PORTFOLIO_DIR, 'holdings.json'), null); await writeJson(path.join(PORTFOLIO_DIR, 'review.json'), null);
      return sendJson(req, res, { cleared: true });
    }
    if (pfJob.running) return sendJson(req, res, { error: 'A review is already running.' }, 409);
    if (!results) return sendJson(req, res, { error: 'Run a full scan first.' }, 409);
    let holdings;
    if (body.text != null) {
      const parsed = parseHoldings(body.text);
      if (parsed.error) return sendJson(req, res, { error: parsed.error }, 400);
      holdings = resolveHoldings(parsed.rows, { stocks: results.stocks, isinMap: await loadIsinMap() });
      await writeJson(path.join(PORTFOLIO_DIR, 'holdings.json'), { savedAt: new Date().toISOString(), holdings });
    } else {
      holdings = (await loadPortfolio()).holdings?.holdings;
      if (!holdings?.length) return sendJson(req, res, { error: 'Paste or upload your holdings first.' }, 400);
    }
    runPortfolioReview(holdings);
    return sendJson(req, res, { started: true, holdings: holdings.length, recognised: holdings.filter((h) => h.resolved).length }, 202);
  }
  if (p === '/api/track' && req.method === 'GET') {
    // paper track record of the Orders page
    const book = await settleAll(store);
    return sendJson(req, res, { orders: [...book.orders].reverse(), summary: trackSummary(book.orders) });
  }
  if (p === '/api/rnd' && req.method === 'GET') return sendJson(req, res, { job: { ...labJob }, report: await readJson(LAB_FILE) });
  if (p === '/api/rnd/run' && req.method === 'POST') {
    const started = runResearchLab();
    return sendJson(req, res, { started, job: { ...labJob } }, started ? 202 : 409);
  }
  if (p === '/api/deep' && req.method === 'GET') {
    // deep analysis of one stock: news, fundamentals, NSE lists, model, odds → stance, plan, alerts
    const symbol = (url.searchParams.get('symbol') || '').toUpperCase();
    if (!SYMBOL_RE.test(symbol) || !results?.stocks.some((s) => s.s === symbol)) return sendJson(req, res, { error: 'Unknown stock' }, 404);
    const hit = deepCache.get(symbol);
    const snapshot = results, settings = loadSettings(), settingsKey = JSON.stringify(settings);
    if (hit && Date.now() - hit.at < 20 * 60e3 && hit.basis === snapshot.generatedAt && hit.settingsKey === settingsKey &&
        (hit.data.verdict.stance !== 'BUY' || preOpenBreakout(hit.data.nextSession))) return sendJson(req, res, hit.data);
    const data = await analyzeDeep(symbol, { store, results: snapshot, settings });
    if (!data.error) { if (deepCache.size > 100) deepCache.delete(deepCache.keys().next().value); deepCache.set(symbol, { at: Date.now(), basis: snapshot.generatedAt, settingsKey, data }); }
    return sendJson(req, res, data, data.error ? 400 : 200);
  }
  if (p === '/api/timemachine' && req.method === 'GET') {
    // on-demand Time Machine + capital-protection checks for any intraday idea (never places orders)
    const q = url.searchParams;
    const symbol = (q.get('symbol') || '').toUpperCase();
    const row = SYMBOL_RE.test(symbol) ? results?.stocks.find((s) => s.s === symbol) : null;
    if (!row) return sendJson(req, res, { error: 'Unknown stock' }, 404);
    const c = await calendar();
    const st = c.status(Date.now());
    // the session the trade is for: today until 15:00 on a trading day, otherwise the next session
    const liveToday = st.isTradingDay && st.minutes < LAST_ENTRY;
    const date = liveToday ? st.date : c.nextTradingDay(st.date);
    const nextCandle = Math.ceil((st.minutes + 1) / 5) * 5;
    const defMin = liveToday && st.minutes >= MKT_OPEN ? Math.max(OR_DONE, nextCandle) : OR_DONE;
    const entryMin = q.get('time') ? parseTime(q.get('time')) : defMin;
    const out = await analyzeIdea({
      symbol, name: row.n, side: Number(q.get('side')), entry: Number(q.get('entry')), stop: Number(q.get('stop')), entryMin, date, prevSession: c.prevTradingDay(date),
    }, { store, settings: loadSettings() });
    return sendJson(req, res, { ...out, session: { date, liveToday, phase: st.phase } }, out.error ? 400 : 200);
  }
  if (p === '/api/stock') {
    const sym = (url.searchParams.get('symbol') || '').toUpperCase();
    if (!SYMBOL_RE.test(sym)) return sendJson(req, res, { error: 'BAD_SYMBOL' }, 400);
    const detail = await stockDetail(sym, results, store);
    if (!detail) return sendJson(req, res, { error: 'NOT_FOUND', message: `No cached data for ${sym}. Is it in the selected universe?` }, 404);
    return sendJson(req, res, detail);
  }
  if (p === '/api/settings') {
    if (req.method === 'POST') {
      const body = await readBody(req);
      const before = loadSettings();
      const saved = await saveSettings(body);
      const rescan = saved.universe !== before.universe || saved.historyYears !== before.historyYears
        || saved.swingCostPct !== before.swingCostPct || saved.intradayCostPct !== before.intradayCostPct
        || saved.intradayCount !== before.intradayCount || saved.intradayMinValueCr !== before.intradayMinValueCr
        || saved.swingMinValueCr !== before.swingMinValueCr || saved.minPrice !== before.minPrice;
      if (rescan) startScan('full', 'settings changed');
      return sendJson(req, res, { settings: saved, rescan });
    }
    return sendJson(req, res, { settings: loadSettings(), universes: Object.entries(UNIVERSES).map(([key, u]) => ({ key, label: u.label })) });
  }
  if (p.startsWith('/api/')) return sendJson(req, res, { error: 'NOT_FOUND' }, 404);
  if (VENDOR[p]) return serveFile(res, VENDOR[p]);
  // static
  const rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
  const file = path.resolve(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep) && file !== PUBLIC) return send(res, 403, 'Forbidden');
  return serveFile(res, file);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    log('Request error:', req.url, e.stack || e.message);
    if (!res.headersSent) sendJson(req, res, { error: 'SERVER_ERROR', message: e.message }, 500);
    else res.end();
  });
});

await loadResults();
if (results?.mode === 'full') job.lastFull = Date.parse(results.generatedAt) || 0;
if (results) job.lastIntraday = Date.parse(results.generatedAt) || 0;
server.listen(PORT, HOST, () => {
  log(`India Stock Scanner running at http://localhost:${PORT}  (data: ${DATA_DIR})`);
  const ageMin = results ? (Date.now() - Date.parse(results.generatedAt)) / 60e3 : Infinity;
  if (!results) startScan('full', 'first run');
  else if (ageMin > 120) startScan('full', 'results older than 2 hours');
  setInterval(schedulerTick, 15e3);
  runPaper(null);
  setInterval(() => { if (pendingAlerts) runPaper(null); }, 15000);
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') log(`Port ${PORT} is already in use. Is the scanner already running? Open http://localhost:${PORT}`);
  else log('Server error:', e.message);
  process.exit(1);
});
