// Password login for visitors coming through the Cloudflare tunnel (phones, other computers).
// Requests made on this PC itself (http://localhost:4500) never need a password.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './util.js';

const AUTH_FILE = path.join(DATA_DIR, 'auth.json');       // { salt, hash }
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json'); // { token: expiresAt }
const SESSION_DAYS = 30;
const COOKIE = 'iss_session';

const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJSON = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(v)); fs.renameSync(f + '.tmp', f); };

export const hasPassword = () => !!readJSON(AUTH_FILE, null)?.hash;

export function setPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw new Error('Password must be at least 8 characters.');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  writeJSON(AUTH_FILE, { salt, hash });
  writeJSON(SESSIONS_FILE, {}); // changing the password signs out every device
}

function checkPassword(pw) {
  const a = readJSON(AUTH_FILE, null);
  if (!a?.hash || typeof pw !== 'string') return false;
  return crypto.timingSafeEqual(crypto.scryptSync(pw, a.salt, 64), Buffer.from(a.hash, 'hex'));
}

/**
 * True unless the request is a plain one made on this PC to http://localhost:4500. Anything that came
 * through a tunnel or proxy (Cloudflare, Tailscale Funnel, …) carries forwarding headers or a public
 * Host name, so it must sign in. Fail closed: when in doubt, treat as remote.
 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
export function isRemote(req) {
  const h = req.headers;
  if (h['cf-connecting-ip'] || h['cf-ray'] || h['x-forwarded-for'] || h['x-forwarded-host'] || h['forwarded']
    || h['tailscale-funnel-request'] || h['tailscale-user-login']) return true;
  const host = String(h.host || '').toLowerCase().replace(/:\d+$/, '');
  if (!LOCAL_HOSTS.has(host)) return true;
  const addr = String(req.socket.remoteAddress || '');
  return !(addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1');
}
const clientIp = (req) => String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress || '').trim();

function cookieToken(req) {
  const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`));
  return m?.[1] || null;
}

export function isLoggedIn(req) {
  const t = cookieToken(req);
  if (!t) return false;
  const s = readJSON(SESSIONS_FILE, {});
  return !!s[t] && s[t] > Date.now();
}

// Brute-force protection: 5 wrong attempts per IP per 15 minutes.
const attempts = new Map();
export function tryLogin(req, pw) {
  const ip = clientIp(req);
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter((t) => now - t < 15 * 60_000);
  if (list.length >= 5) return { ok: false, error: 'Too many attempts. Try again in 15 minutes.' };
  if (!checkPassword(pw)) { list.push(now); attempts.set(ip, list); return { ok: false, error: 'Wrong password.' }; }
  attempts.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  const s = Object.fromEntries(Object.entries(readJSON(SESSIONS_FILE, {})).filter(([, exp]) => exp > now));
  s[token] = now + SESSION_DAYS * 86400_000;
  writeJSON(SESSIONS_FILE, s);
  const secure = isRemote(req) ? '; Secure' : '';
  return { ok: true, cookie: `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}` };
}

export function logout(req) {
  const t = cookieToken(req);
  const s = readJSON(SESSIONS_FILE, {});
  if (t && s[t]) { delete s[t]; writeJSON(SESSIONS_FILE, s); }
  return `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const LOGIN_PAGE = (msg = '', setup = false) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>India Stock Scanner · Sign in</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#f9f9f7;color:#0b0b0b}
  @media (prefers-color-scheme:dark){body{background:#0d0d0d;color:#f0efec}.box{background:#1a1a19!important;border-color:#2c2c2a!important}input{background:#0d0d0d!important;color:#f0efec!important;border-color:#383835!important}}
  .box{box-sizing:border-box;background:#fcfcfb;border:1px solid #e1e0d9;border-radius:14px;padding:28px;width:min(360px,92vw)}
  h1{font-size:18px;margin:0 0 4px} p{margin:0 0 16px;color:#77756f;font-size:13.5px}
  input{width:100%;box-sizing:border-box;font:inherit;padding:10px 12px;border:1px solid #e1e0d9;border-radius:8px;margin-bottom:12px}
  button{width:100%;font:inherit;font-weight:600;padding:10px;border:0;border-radius:8px;background:#2a78d6;color:#fff;cursor:pointer}
  .err{color:#c0392f;font-size:13.5px;margin-bottom:10px}
</style></head><body><form class="box" method="post" action="/login">
<h1>India Stock Scanner</h1>
${setup ? '<p>No password is set yet. On the PC, open http://localhost:4500 → Settings → Remote access, set a password, then reload this page.</p>'
    : '<p>Sign in to see today\'s trades.</p><input type="password" name="password" placeholder="Password" autofocus autocomplete="current-password">'}
${msg ? `<div class="err">${esc(msg)}</div>` : ''}${setup ? '' : '<button>Sign in</button>'}</form></body></html>`;
