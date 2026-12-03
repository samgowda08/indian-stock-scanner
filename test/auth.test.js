// Visitors through any tunnel/proxy must be treated as remote (password required).
import test from 'node:test';
import assert from 'node:assert/strict';
import { isRemote } from '../src/lib/auth.js';

const req = (headers, addr = '127.0.0.1') => ({ headers, socket: { remoteAddress: addr } });

test('plain requests on this PC are local', () => {
  assert.equal(isRemote(req({ host: 'localhost:4500' })), false);
  assert.equal(isRemote(req({ host: '127.0.0.1:4500' }, '::ffff:127.0.0.1')), false);
});

test('tunnel and proxy traffic is remote', () => {
  assert.equal(isRemote(req({ host: 'localhost:4500', 'cf-ray': 'x' })), true);                    // Cloudflare
  assert.equal(isRemote(req({ host: 'my-pc.tail1234.ts.net' })), true);                             // Tailscale Funnel host
  assert.equal(isRemote(req({ host: 'localhost:4500', 'tailscale-funnel-request': '?1' })), true);
  assert.equal(isRemote(req({ host: 'localhost:4500', 'x-forwarded-for': '1.2.3.4' })), true);
  assert.equal(isRemote(req({ host: 'localhost:4500' }, '192.168.1.20')), true);                    // another device
  assert.equal(isRemote(req({})), true);                                                            // no Host: fail closed
});
