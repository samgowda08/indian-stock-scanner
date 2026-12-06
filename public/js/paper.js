import { h, fmt, istTime, badge, dataTable, symCell } from './util.js';

async function api(path = '', data) {
  const res = await fetch('/api/paper' + path, data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type':'application/json', 'X-Scanner-Action':'paper' }, body: JSON.stringify(data),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || 'Request failed.');
  return body;
}
const time = ms => ms ? istTime(new Date(ms).toISOString()) : 'Awaiting scan';
const card = (title, ...body) => h('section', { class:'card' }, h('div', { class:'card-head' }, h('h2',null,title)), ...body);
const stateLabel = { off:'Off', queued:'Queued', sending:'Submitting', accepted:'Provider accepted', expired:'Expired',
  failed:'Failed', unconfirmed:'Acceptance unknown' };

function channelForm(channel, cfg) {
  const email = channel === 'email';
  const fields = email ? [
    ['emailTo','Your email address','email'], ['emailFrom','Verified Resend sender address','email'], ['emailKey','Resend API key','password'],
  ] : [
    ['smsTo','Your mobile number (+country code)','tel'], ['smsFrom','Twilio sending number or Messaging Service SID','text'],
    ['smsAccount','Twilio Account SID','text'], ['smsToken','Twilio auth token','password'],
  ];
  const enabled = h('input', { type:'checkbox', checked:cfg[channel + 'Enabled'] });
  const inputs = new Map();
  const initialIssue = cfg[channel + 'Issue'];
  const status = h('p', { class:initialIssue ? 'note bad' : 'small muted', role:'status' }, initialIssue);
  const label = email ? 'email' : 'SMS';
  const save = h('button', { type:'submit', class:'btn btn-primary' }, 'Save ' + (email ? 'email' : 'SMS'));
  const test = h('button', { type:'button', class:'btn', disabled:!cfg[channel + 'Enabled'] }, 'Send test ' + (email ? 'email' : 'SMS'));
  async function submit(testing) {
    if (!form.reportValidity()) return;
    const draft = Object.fromEntries([...inputs].map(([key,input]) => [key,input.value]));
    draft[channel + 'Enabled'] = enabled.checked;
    const controls = [enabled, save, test, ...inputs.values()];
    for (const control of controls) control.disabled = true;
    status.className = 'small muted';
    status.textContent = testing ? 'Testing the settings entered above…' : 'Saving…';
    try {
      const fresh = testing ? (await api('/test',{channel,draft})).config : await api('/config',draft);
      Object.assign(cfg,fresh);
      const secret = inputs.get(email ? 'emailKey' : 'smsToken');
      secret.value = '';
      secret.placeholder = cfg[email ? 'hasEmailKey' : 'hasSmsToken'] ? 'Saved on this PC' : '';
      test.textContent = 'Send test ' + label;
      status.textContent = testing ? 'Provider accepted the test and the settings are saved. Check your ' + (email ? 'inbox.' : 'phone.') :
        enabled.checked ? 'Saved. Send a test to verify delivery.' : 'Channel paused.';
    } catch (err) { status.className = 'note bad'; status.textContent = err.message; }
    finally {
      for (const control of controls) control.disabled = false;
      test.disabled = !enabled.checked;
    }
  }
  test.onclick = () => submit(true);
  const form = h('form', { class:'paper-form', onsubmit:e => { e.preventDefault(); submit(false); }, oninput:() => {
    test.disabled = !enabled.checked;
    test.textContent = 'Test and save ' + label;
    status.className = 'small muted';
    status.textContent = 'Changes are ready to test.';
  } }, h('label',{class:'check'},enabled, 'Enable ' + (email ? 'email alerts' : 'SMS alerts')),
    ...fields.map(([key,label,type]) => {
      const input = h('input',{type, value:cfg[key] || '', autocomplete:type === 'password' ? 'new-password' : 'off',
        placeholder:type === 'password' && cfg[email ? 'hasEmailKey' : 'hasSmsToken'] ? 'Saved on this PC' : undefined});
      inputs.set(key,input);
      return h('label',null,label,input);
    }), h('div',{class:'toolbar'},save,test),status);
  return card(email ? 'Email alerts' : 'SMS alerts', form, h('p',{class:'small muted'},
    email ? 'For a test from onboarding@resend.dev, enter your Resend signup email as the recipient. Create a key with Sending access and paste the secret shown at creation. ' : 'Use a sender enabled for SMS to the recipient’s country. ',
    h('a',{href:email ? 'https://resend.com/api-keys' : 'https://www.twilio.com/en-us/guidelines/in/sms',
      target:'_blank',rel:'noopener noreferrer'},email ? 'Open Resend API Keys' : 'Twilio India SMS guidance')));
}

export function paperPage() {
  const desk = h('div', {class:'section',role:'region','aria-label':'Paper account'}, 'Loading paper account…');
  const settings = h('div',{class:'grid g2 section'});
  const root = h('div',{id:'paper-page'},h('div',{class:'page-head'},h('div',null,h('h1',null,'Paper trading'),
    h('p',{class:'sub'},'Automated NSE intraday longs and shorts from the tested shortlist.'))),desk,settings);
  let busy = false, configured = false, lastRead = 0;
  async function refresh(force = false) {
    if (busy || (!force && Date.now() - lastRead < 10000)) return;
    busy = true; lastRead = Date.now();
    try {
      const b = await api();
      const toggle = h('button', { class:'btn', onclick:async () => {
        toggle.disabled = true;
        try { await api('/automation',{enabled:!b.enabled}); await refresh(true); }
        catch(e) { toggle.disabled = false; toggle.after(h('span',{role:'alert'},e.message)); }
      } }, b.enabled ? 'Pause new entries' : 'Resume new entries');
      const tile = (label,value) => h('div',{class:'tile'},h('div',{class:'label'},label),h('div',{class:'value'},value));
      desk.replaceChildren(card('Automatic trading',
        h('div',{class:'toolbar'},badge(b.enabled ? 'Entries on' : 'Entries paused',b.enabled ? 'buy' : 'warn'), b.remote ? null : toggle),
        h('div',{class:'tiles'},tile('Starting capital',fmt.inr(b.initial,0)),tile('Free cash',fmt.inr(b.cash)),tile('Realised P&L',fmt.inr(b.pnl)),tile('Open positions',b.open)),
        h('p',{class:'small muted'},b.autoRefreshMin ? 'Auto scan every ' + b.autoRefreshMin + ' min during market hours. ' : 'Auto-refresh is disabled in Settings. ',
          'Last paper check · ' + time(b.checkedAt) + '. Entries use the observed price, a 2R target and up to 1% planned risk per position. Open positions continue tracking while entries are paused.'),
        b.error ? h('p',{class:'note bad'},b.error) : null),
        b.performance ? card('Forward results after costs',
          b.performance.closed ? h('div', {class:'tiles'},
            tile('Closed trades', b.performance.closed), tile('Trading sessions', b.performance.days),
            tile('Profitable trades', b.performance.wins + ' / ' + b.performance.closed),
            tile('Trades earning over 2%', b.performance.overTwo + ' / ' + b.performance.closed),
            tile('Mean trade return', fmt.pct(b.performance.meanPct)),
            tile('Account return', fmt.pct(b.performance.accountPct)),
            tile('Largest realised drawdown', fmt.pctPlain(b.performance.maxDrawdown))) :
            h('p', null, 'No closed paper trades yet. Profitability has yet to be demonstrated.'),
          h('p', {class:'small muted'}, 'Includes every closed automated paper order at its recorded entry, exit and estimated costs. An open position can change the eventual result.')) : document.createDocumentFragment(),
        h('div',{class:'section'},card('Paper orders', dataTable({rows:b.orders,sortable:false,
          empty:'No paper orders yet. The next fresh intraday setup that passes every shortlist check can open a position.',
          columns:[
            {key:'openedAt',label:'Entry time',render:o=>time(o.openedAt)}, {key:'symbol',label:'Stock',render:o=>symCell(o.symbol)},
            {key:'side',label:'Side',render:o=>badge(o.side===1?'LONG':'SHORT',o.side===1?'buy':'sell')},
            {key:'qty',label:'Qty',num:true}, ...['entry','target','stop','exit'].map(key=>({key,label:key[0].toUpperCase()+key.slice(1),num:true,render:o=>fmt.inr(o[key])})),
            {key:'reason',label:'Status',render:o=>o.reason || 'Open'}, {key:'pnl',label:'Net P&L',num:true,render:o=>fmt.inr(o.pnl)},
            ...['email','sms'].map(ch=>({key:ch,label:ch==='email'?'Email':'SMS',render:o=>h('span',{title:o.alerts[ch].error || ''},stateLabel[o.alerts[ch].state])})),
          ]}),h('p',{class:'small muted'},'Latest 150 orders. Exits use completed five-minute candles. The entry candle uses only its later close. On a later candle touching both levels, the stop takes priority. Intraday square-off uses the first available bar from 15:15 IST.'))));
      if (!configured) {
        if (b.remote) settings.replaceChildren(card('Alert delivery',h('p',null,'Open this page on the scanner PC to configure or test recipients.')));
        else {
          const cfg = await api('/config');
          settings.replaceChildren(channelForm('email',cfg),channelForm('sms',cfg));
        }
        configured = true;
      }
    } catch (e) { desk.replaceChildren(h('div',{class:'note bad'},e.message)); }
    finally { busy = false; }
  }
  root.addEventListener('paper-refresh', () => refresh());
  refresh(true);
  return root;
}
