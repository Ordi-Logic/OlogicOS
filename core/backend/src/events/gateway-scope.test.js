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
