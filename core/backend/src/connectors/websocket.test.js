import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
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

test('raw + sous-protocole + certificat client : trames binaires dans les deux sens', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ologicos-ws-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${dir}/k.pem`, '-out', `${dir}/c.pem`, '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  const cert = await readFile(`${dir}/c.pem`, 'utf8'); const key = await readFile(`${dir}/k.pem`, 'utf8');
  const server = https.createServer({ key, cert, ca: cert, requestCert: true, rejectUnauthorized: true });
  const secure = new WebSocketServer({ server, handleProtocols: (set) => (set.has('v4.demo') ? 'v4.demo' : false) });
  secure.on('connection', (s) => { s.send(Buffer.from([1, 0xff])); s.on('message', (d) => s.send(Buffer.concat([Buffer.from([2]), d]))); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `wss://127.0.0.1:${server.address().port}/`;
  const c = createWebsocketConnector();
  try {
    assert.notEqual(await code(c.connect({ url, protocols: ['v4.demo'] })), 'no-error'); // CA inconnue
    const s = await c.connect({ url, ca: cert, cert, key, protocols: ['v4.demo'], raw: true });
    const got = []; s.onMessage((m) => got.push(m));
    s.send(Buffer.from([0, 0x80]));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(got, [Buffer.from([1, 0xff]), Buffer.from([2, 0, 0x80])]);
  } finally { await c.close(); for (const x of secure.clients) x.terminate(); secure.close(); server.close(); await rm(dir, { recursive: true, force: true }); }
});

test('close() pendant la connexion : la tentative est abandonnée, rien ne survit', async () => {
  const sockets = [];
  const mute = net.createServer((sock) => { sockets.push(sock); sock.on('error', () => {}); });
  await new Promise((r) => mute.listen(0, '127.0.0.1', r));
  const c = createWebsocketConnector();
  const pending = code(c.connect({ url: `ws://127.0.0.1:${mute.address().port}/x`, connectTimeoutMs: 4000 }));
  await c.close();
  try { assert.equal(await pending, 'CLOSED'); } finally { for (const s of sockets) s.destroy(); mute.close(); }
});
