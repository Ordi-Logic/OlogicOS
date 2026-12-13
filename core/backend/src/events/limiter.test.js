import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter, targetKeyOf } from './limiter.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('limiteur : global borné, FIFO par hôte, onStart reçoit l\'attente', async () => {
  const lim = createLimiter({ maxGlobal: 2, maxPerHost: 1 });
  let running = 0; let max = 0; const order = []; const waits = [];
  const job = (host, id) => lim.run(host, async () => {
    running++; max = Math.max(max, running); order.push(id);
    await sleep(30); running--;
  }, { onStart: (w) => waits.push(w) });
  await Promise.all([job('a', 1), job('a', 2), job('b', 3), job('c', 4), job(null, 5)]);
  assert.ok(max <= 2, `max=${max}`);
  assert.ok(order.indexOf(1) < order.indexOf(2), 'FIFO sur le même hôte');
  assert.ok(waits.some((w) => w >= 25), 'au moins un job a attendu');
  assert.deepEqual(lim.stats().running, 0);
  assert.equal(lim.stats().lockedHosts, 0, 'verrous d\'hôte libérés');
});

test('limiteur : une exception libère les slots', async () => {
  const lim = createLimiter({ maxGlobal: 1, maxPerHost: 1 });
  await assert.rejects(lim.run('h', async () => { throw new Error('x'); }));
  assert.equal(await lim.run('h', async () => 'ok'), 'ok');
});

test('targetKeyOf : host, URL, IPv6, clé du manifeste', () => {
  assert.equal(targetKeyOf({ host: 'Pve.LAN:8006' }), 'pve.lan');
  assert.equal(targetKeyOf({ baseUrl: 'https://NAS.lan:443/api' }), 'nas.lan');
  assert.equal(targetKeyOf({ host: 'fe80::1' }), 'fe80::1');
  assert.equal(targetKeyOf({ foo: 'x.lan' }, 'foo'), 'x.lan');
  assert.equal(targetKeyOf({}), null);
});
