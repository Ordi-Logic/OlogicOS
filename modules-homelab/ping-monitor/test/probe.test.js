import { test } from 'node:test';
import assert from 'node:assert/strict';

test('ping_monitor_probe : cible en arguments, adresses locales/link-local refusées même via DNS', async () => {
  const { probeTarget } = await import('../backend/check.js');
  const lookup = (address) => ({ lookup: async () => [{ address, family: 4 }] });
  let seen = null;
  const ctx = { connectors: { rest: { request: async (o) => { seen = o; return { status: 204, ms: 7 }; } } } };
  assert.deepEqual(await probeTarget({ kind: 'https', host: 'nas.lan' }, ctx, lookup('192.168.1.5')), { kind: 'https', host: 'nas.lan', address: '192.168.1.5', ok: true, latencyMs: 7, httpStatus: 204 });
  assert.equal(seen.baseUrl, 'https://nas.lan');
  for (const ip of ['127.0.0.1', '169.254.169.254', '0.0.0.0']) assert.equal((await probeTarget({ kind: 'http', host: 'evil.lan' }, ctx, lookup(ip))).error, 'forbidden_target');
  assert.equal((await probeTarget({ host: 'x; rm -rf /' }, ctx)).error, 'invalid_target');
  assert.equal((await probeTarget({ host: 'nx.lan' }, ctx, { lookup: async () => { throw new Error('nx'); } })).error, 'dns_failed');
  assert.equal((await probeTarget({ kind: 'tcp', host: 'nas.lan' }, ctx, lookup('192.168.1.5'))).error, 'port_required');
});
