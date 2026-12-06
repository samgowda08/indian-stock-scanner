import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { DATA_DIR } from './util.js';

const mail = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const phone = /^\+[1-9]\d{7,14}$/;
const file = path.join(DATA_DIR, 'trade-alerts.private');
const fields = ['emailTo', 'emailFrom', 'emailKey', 'smsTo', 'smsFrom', 'smsAccount', 'smsToken'];
export const channels = ['email', 'sms'];

function setupIssue(channel, cfg) {
  if (channel === 'email') {
    if (!mail.test(cfg.emailTo || '')) return 'Enter the recipient email address.';
    if (!mail.test(cfg.emailFrom || '')) return 'Enter a Resend sender email address.';
    if (!/^re_[A-Za-z0-9._-]+$/.test(cfg.emailKey || '')) return 'Replace the Resend API key with the full secret beginning with re_ from the Resend API Keys page.';
    return '';
  }
  if (!phone.test(cfg.smsTo || '')) return 'Enter the recipient mobile number with its country code.';
  if (!(phone.test(cfg.smsFrom || '') || /^MG[0-9a-f]{32}$/i.test(cfg.smsFrom || ''))) return 'Enter a Twilio sending number or a Messaging Service SID starting with MG.';
  if (!/^AC[0-9a-f]{32}$/i.test(cfg.smsAccount || '')) return 'Enter the Twilio Account SID starting with AC.';
  return cfg.smsToken ? '' : 'Enter the Twilio auth token.';
}

export function configure(current, patch) {
  const next = { ...current };
  for (const key of fields) {
    if (typeof patch[key] !== 'string') continue;
    const value = patch[key].trim();
    if (value.length > 512 || /[\r\n\x00]/.test(value)) throw new Error('Invalid alert setting.');
    if (value || !['smsToken', 'emailKey'].includes(key)) next[key] = value;
  }
  for (const channel of channels) {
    const key = channel + 'Enabled';
    if (typeof patch[key] === 'boolean') next[key] = patch[key];
    if (next[key] && Object.keys(patch).some(k => k.startsWith(channel))) {
      const issue = setupIssue(channel, next);
      if (issue) throw new Error(issue);
    }
  }
  return next;
}
export function visibleConfig(config) {
  const { emailKey, smsToken, ...visible } = config;
  return { ...visible, hasEmailKey: !!emailKey, hasSmsToken: !!smsToken,
    emailIssue: config.emailEnabled ? setupIssue('email',config) : '', smsIssue: config.smsEnabled ? setupIssue('sms',config) : '' };
}

// Windows DPAPI binds the settings to this Windows user. Credentials travel to
// PowerShell over stdin and never appear in process arguments.
function windowsProtect(value, decrypt) {
  const method = decrypt ? 'Unprotect' : 'Protect';
  const script = 'Add-Type -AssemblyName System.Security; $data=[Convert]::FromBase64String([Console]::In.ReadToEnd()); ' +
    '$out=[Security.Cryptography.ProtectedData]::' + method + '($data,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write([Convert]::ToBase64String($out))';
  return new Promise((resolve, reject) => {
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['pipe','pipe','ignore'] });
    let out = '';
    proc.stdout.on('data', chunk => { out += chunk; });
    proc.on('error', () => reject(new Error('Windows credential protection is unavailable.')));
    proc.stdin.on('error', () => {});
    proc.on('close', code => code === 0 && out.trim() ? resolve(Buffer.from(out.trim(),'base64')) : reject(new Error('Windows could not unlock or save alert settings.')));
    proc.stdin.end(value.toString('base64'));
  });
}
export async function loadAlertConfig() {
  let blob;
  try { blob = await fs.readFile(file); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  return JSON.parse(process.platform === 'win32' ? (await windowsProtect(blob, true)).toString() : blob.toString());
}
export async function storeAlertConfig(config) {
  const raw = Buffer.from(JSON.stringify(config));
  const blob = process.platform === 'win32' ? await windowsProtect(raw, false) : raw;
  await fs.mkdir(DATA_DIR, { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, blob, { mode: 0o600, flag: 'wx' });
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }); }
}

export function alertMessage(order) {
  return 'NSE PAPER ' + (order.side === 1 ? 'LONG ' : 'SHORT ') + order.symbol +
    ' | Entry INR ' + order.entry.toFixed(2) + ' | Target ' + order.target.toFixed(2) +
    ' | Stop ' + order.stop.toFixed(2) + ' | Qty ' + order.qty + ' | Valid until ' + order.validUntil + ' IST ' + order.date + '.';
}
export async function sendAlert(channel, cfg, message, key, request = fetch) {
  const issue = setupIssue(channel, cfg);
  if (issue) throw Object.assign(new Error(issue), { status: 400, hint: issue });
  const email = channel === 'email';
  const url = email ? 'https://api.resend.com/emails' :
    'https://api.twilio.com/2010-04-01/Accounts/' + cfg.smsAccount + '/Messages.json';
  const from = /^MG/.test(cfg.smsFrom || '') ? 'MessagingServiceSid' : 'From';
  const headers = email ? { Authorization: 'Bearer ' + cfg.emailKey, 'Content-Type': 'application/json', 'Idempotency-Key': key } :
    { Authorization: 'Basic ' + Buffer.from(cfg.smsAccount + ':' + cfg.smsToken).toString('base64') };
  const body = email ? JSON.stringify({ from: cfg.emailFrom, to: [cfg.emailTo], subject: message.split(' | ')[0], text: message }) :
    new URLSearchParams({ To: cfg.smsTo, [from]: cfg.smsFrom, Body: message });
  const res = await request(url, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!res.ok) {
    // Map provider errors to fixed text. Raw bodies can echo addresses, phone numbers or keys.
    const detail = await res.json().catch(() => ({}));
    let hint = '';
    if (email) {
      if (/only send testing emails to your own/i.test(detail?.message || '')) hint = 'The resend.dev sender can deliver only to your Resend signup inbox. Use that recipient or a verified sender domain.';
      else if (detail?.name === 'invalid_api_key' || res.status === 401) hint = 'Resend rejected the key. Create a Sending access key and paste its full secret.';
      else if (/domain.*(verif|registered)|verify.*domain/i.test(detail?.message || '')) hint = 'Verify the sender domain in Resend or use onboarding@resend.dev for a test to your signup inbox.';
    } else {
      const smsHints = { 20003:'Check that the Twilio Account SID and auth token belong to the same account.',
        21211:'Twilio rejected the recipient number. Include its country code.', 21608:'Verify the recipient number in the Twilio trial account.',
        21606:'Choose an SMS-capable sender belonging to this Twilio account.', 21408:'Enable messaging to the recipient country in Twilio geographic permissions.' };
      hint = smsHints[Number(detail?.code)] || '';
    }
    const reason = (email ? 'Resend' : 'Twilio') + ' returned HTTP ' + res.status + (hint ? '. ' + hint : '. Check the provider dashboard for the rejected request.');
    const err = new Error(reason);
    err.status = res.status;
    err.hint = reason;
    throw err;
  }
  const json = await res.json();
  if (!(email ? json.id : json.sid)) throw new Error('Provider acceptance could not be confirmed.');
  return email ? json.id : json.sid;
}
