// Un jeton à portée restreinte (ex. défi 2FA) n'ouvre jamais de socket, même s'il portait un `tv` valide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { io as connect } from 'socket.io-client';
import { attachGateway } from './gateway.js';
import { createBus } from './bus.js';

test('Socket.io : scope 2fa_pending refusé, jeton normal accepté', async (t) => {
  const server = http.createServer();
  const exp = Math.floor(Date.now() / 1000) + 60;
  const claims = { ok: { sub: 'u1', tv: 0, exp }, pending: { sub: 'u1', tv: 0, exp, scope: '2fa_pending' } };
  const gw = attachGateway({ app: { server, jwt: { verify: (k) => claims[k] }, addHook() {}, log: { error() {} } }, bus: createBus(), registry: new Map(),
    repos: { users: { findById: async () => ({ _id: 'u1', role: 'admin', tokenVersion: 0 }) } }, config: {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { gw.io.close(); server.close(); });
  const attempt = (token) => new Promise((res) => {
    const s = connect(`http://127.0.0.1:${server.address().port}`, { auth: { token }, transports: ['websocket'], reconnection: false });
    s.once('connect', () => { s.close(); res('connected'); });
    s.once('connect_error', (e) => { s.close(); res(e.message); });
  });
  assert.equal(await attempt('pending'), 'unauthorized');
  assert.equal(await attempt('ok'), 'connected');
});

test('Socket.io : instance passée en privé et compte modifié coupent l\'accès des sockets ouvertes', async (t) => {
  const server = http.createServer();
  const exp = Math.floor(Date.now() / 1000) + 60;
  const inst = { _id: 'i1', moduleId: 'm', visibility: 'shared', ownerId: 'owner' };
  const bus = createBus();
  const gw = attachGateway({ app: { server, jwt: { verify: (k) => ({ sub: k, tv: 0, exp }) }, addHook() {}, log: { error() {} } }, bus, registry: new Map([['m', {}]]),
    repos: { users: { findById: async (id) => ({ _id: id, role: 'operator', tokenVersion: 0 }) }, instances: { findById: async () => inst } }, config: {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { gw.io.close(); server.close(); });
  const client = async (id) => {
    const s = connect(`http://127.0.0.1:${server.address().port}`, { auth: { token: id }, transports: ['websocket'], reconnection: false });
    const got = [];
    s.on('event', (e) => got.push(e.payload.n)); s.on('auth:expired', () => got.push('expired'));
    await new Promise((r) => s.once('connect', r));
    assert.equal((await s.emitWithAck('subscribe', { moduleId: 'm', instanceId: 'i1' })).ok, true);
    t.after(() => s.close());
    return { s, got };
  };
  const owner = await client('owner'); const other = await client('other');
  const settle = () => new Promise((r) => setTimeout(r, 100));
  const emit = (n) => bus.emit({ type: 'm.alert', moduleId: 'm', instanceId: 'i1', severity: 'info', persist: true, payload: { n } });
  emit(1); await settle();
  assert.deepEqual([owner.got, other.got], [[1], [1]]);
  inst.visibility = 'private';
  await gw.revalidateInstance('i1');
  emit(2); await settle();
  assert.deepEqual([owner.got, other.got], [[1, 2], [1]]);
  const gone = new Promise((r) => other.s.once('disconnect', r));
  gw.disconnectUser('other');
  await gone;
  assert.deepEqual(other.got, [1, 'expired']);
  assert.equal(owner.s.connected, true);
});
