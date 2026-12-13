import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { createWebsocketConnector } from './websocket.js';

let wss, port;
before(async () => {
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.on('listening', r));
  port = wss.address().port;
  wss.on('connection', (s) => {
    s.send(JSON.stringify({ type: 'hello' }));
    s.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.type === 'bye') s.close(); else s.send(JSON.stringify({ echo: m })); });
  });
});
after(() => { for (const c of wss.clients) c.terminate(); wss.close(); });

const code = (p) => p.then(() => 'no-error', (e) => e.code);

test('connect : messages JSON, envoi, fermeture par le pair', async () => {
  const c = createWebsocketConnector();
  const s = await c.connect({ url: `ws://127.0.0.1:${port}/x` });
  const got = []; let closed = null;
  s.onMessage((m) => got.push(m)); s.onClose((i) => { closed = i; });
  await new Promise((r) => setTimeout(r, 50));
  s.send({ type: 'a' });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(got.at(-1), { echo: { type: 'a' } });
  s.send({ type: 'bye' });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(s.state, 'closed');
  assert.equal(closed.code, 'CLOSED');
  assert.equal(await code(Promise.resolve().then(() => s.send({}))), 'CLOSED');
  await c.close();
});

test('connect : URL invalide, identifiants, protocole', async () => {
  const c = createWebsocketConnector();
  assert.equal(await code(c.connect({ url: 'nope' })), 'INVALID_TARGET');
  assert.equal(await code(c.connect({ url: 'http://h/' })), 'INVALID_TARGET');
  assert.equal(await code(c.connect({ url: 'ws://u:p@h/' })), 'INVALID_TARGET');
});

test('connect : port fermé → CONNECT sans URL dans le message', async () => {
  const c = createWebsocketConnector();
  const e = await c.connect({ url: 'ws://127.0.0.1:1/secret-path' }).catch((x) => x);
  assert.equal(e.code, 'CONNECT');
  assert.ok(!e.message.includes('secret-path'));
});

test('close() global ferme les sessions', async () => {
  const c = createWebsocketConnector();
  const s = await c.connect({ url: `ws://127.0.0.1:${port}/` });
  assert.equal(c.stats().sessions, 1);
  await c.close();
  assert.equal(s.state, 'closed');
  assert.equal(c.stats().sessions, 0);
});
