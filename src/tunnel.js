// Keeps a free Cloudflare quick tunnel open to the scanner (http://localhost:4500) so phones and other
// computers can use it. The current public link is written to logs/tunnel.json (shown in Settings) and
// to STOCK-SCANNER-LINK.txt in OneDrive\Documents (open it from the OneDrive app on your phone).
// Remote visitors must sign in with the password set in Settings → Remote access.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from './lib/util.js';

const PORT = Number(process.env.PORT || 4500);
const LOGS = path.join(APP_ROOT, 'logs');
const STATE = path.join(LOGS, 'tunnel.json');
// ...\OneDrive\Documents\dropship-platform\india-stock-scanner -> ...\OneDrive\Documents\STOCK-SCANNER-LINK.txt
const LINK_FILE = path.join(path.resolve(APP_ROOT, '..', '..'), 'STOCK-SCANNER-LINK.txt');
fs.mkdirSync(LOGS, { recursive: true });
const log = (m) => fs.appendFileSync(path.join(LOGS, 'tunnel.log'), `[${new Date().toISOString()}] ${m}\n`);

function findCloudflared() {
  const candidates = [
    process.env.CLOUDFLARED,
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  try { return execFileSync('where.exe', ['cloudflared'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim(); } catch { return null; }
}

function publish(url) {
  fs.writeFileSync(STATE, JSON.stringify({ url, since: new Date().toISOString() }));
  fs.writeFileSync(LINK_FILE,
    `India Stock Scanner (open on your phone or any computer):\r\n\r\n${url}\r\n\r\n`
    + `Updated: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST\r\n`
    + 'This link changes when the PC restarts; this file always has the current one.\r\n');
  log('public link: ' + url);
}

let child = null, currentUrl = null, startedAt = 0, failures = 0, backoff = 5000;
function start() {
  const exe = findCloudflared();
  if (!exe) { log('cloudflared not found; retrying in 60s'); return setTimeout(start, 60000); }
  fs.rmSync(STATE, { force: true });
  const p = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`], { windowsHide: true });
  child = p; currentUrl = null; startedAt = Date.now(); failures = 0;
  const onData = (d) => {
    const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m && m[0] !== currentUrl) { currentUrl = m[0]; publish(m[0]); backoff = 5000; }
  };
  p.stdout.on('data', onData);
  p.stderr.on('data', onData);
  p.on('exit', (code) => {
    if (child === p) child = null;
    log(`cloudflared exited (${code}); restarting in ${backoff / 1000}s`);
    fs.rmSync(STATE, { force: true });
    setTimeout(start, backoff);
    backoff = Math.min(backoff * 2, 5 * 60_000);
  });
}

// Cloudflare can silently drop a free quick-tunnel link. Every 2 minutes, open the public link from this
// PC; after 3 failures in a row, restart cloudflared to get (and publish) a new link.
setInterval(async () => {
  if (!child || !currentUrl || Date.now() - startedAt < 90_000) return;
  let ok = false;
  try {
    const r = await fetch(currentUrl + '/login', { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    ok = r.status >= 200 && r.status < 500;
  } catch { /* counted below */ }
  if (ok) { failures = 0; return; }
  failures++;
  log(`public link check failed (${failures}/3): ${currentUrl}`);
  if (failures >= 3) { log('public link stopped working; restarting the tunnel'); failures = 0; backoff = 5000; child.kill(); }
}, 120_000);

start();
