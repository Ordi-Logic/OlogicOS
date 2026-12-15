import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createNetConnector, ipToInt, classifyIp } from './net.js';

let server, port;
const sockets = new Set();
before(async () => {
  server = net.createServer((s) => { sockets.add(s); s.on('error', () => {}); s.write('SSH-2.0-TestServer\r\n'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
after(() => { for (const s of sockets) s.destroy(); server.close(); });

test('ipToInt : format strict', () => {
  assert.equal(ipToInt('192.168.1.1'), 3232235777);
  for (const bad of ['1.2.3', '256.1.1.1', '01.2.3.4', '1.2.3.4.5', 'a.b.c.d', '', null, '1.2.3.4 ']) assert.equal(ipToInt(bad), null, String(bad));
});

test('classifyIp : plages interdites / privées / publiques', () => {
  assert.equal(classifyIp(ipToInt('127.0.0.1')), 'forbidden');
  assert.equal(classifyIp(ipToInt('169.254.169.254')), 'forbidden');
  assert.equal(classifyIp(ipToInt('224.0.0.1')), 'forbidden');
  assert.equal(classifyIp(ipToInt('10.1.2.3')), 'private');
  assert.equal(classifyIp(ipToInt('172.31.0.1')), 'private');
  assert.equal(classifyIp(ipToInt('172.32.0.1')), 'public');
  assert.equal(classifyIp(ipToInt('100.64.0.1')), 'private');
  assert.equal(classifyIp(ipToInt('8.8.8.8')), 'public');
});

test('refuse loopback, métadonnées cloud, publiques et noms d\'hôte par défaut', async () => {
  const c = createNetConnector();
  for (const ip of ['127.0.0.1', '169.254.169.254', '8.8.8.8', 'localhost', '10.0.0.1/24']) {
    await assert.rejects(c.tcpProbe(ip, 80), (e) => e.code === 'INVALID_TARGET', ip);
  }
  await assert.rejects(c.tcpProbe('10.0.0.1', 0), (e) => e.code === 'INVALID_TARGET');
  assert.equal(createNetConnector({ allowPublic: true }).classify('8.8.8.8'), 'public');
  await assert.rejects(createNetConnector({ allowPublic: true }).tcpProbe('127.0.0.1', 80), (e) => e.code === 'INVALID_TARGET');
});

test('tcpProbe : port ouvert + bannière, port fermé (hôte vivant)', async () => {
  const c = createNetConnector({ allowLoopback: true });
  const open = await c.tcpProbe('127.0.0.1', port, { readBanner: true, timeoutMs: 1000 });
  assert.equal(open.state, 'open');
  assert.match(open.banner, /^SSH-2\.0-TestServer/);
  const plain = await c.tcpProbe('127.0.0.1', port);
  assert.equal(plain.state, 'open');
  assert.equal(plain.banner, undefined);
  const closedPort = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const closed = await c.tcpProbe('127.0.0.1', closedPort, { timeoutMs: 500 });
  assert.equal(closed.state, 'closed');
  assert.equal(closed.alive, true);
});

test('scanPorts : trouve les ports ouverts, respecte l\'abandon', async () => {
  const c = createNetConnector({ allowLoopback: true });
  const res = await c.scanPorts('127.0.0.1', [port, port + 1 > 65535 ? 1 : port + 1], { concurrency: 5, timeoutMs: 500 });
  assert.equal(res.find((r) => r.port === port).state, 'open');
  const ac = new AbortController(); ac.abort();
  assert.deepEqual(await c.scanPorts('127.0.0.1', [port], { signal: ac.signal }), []);
});

test('bannière bornée (maxBytes) et nettoyée', async () => {
  const big = net.createServer((s) => { s.on('error', () => {}); s.write(Buffer.concat([Buffer.from('<b>\x00\x01hi'), Buffer.alloc(5000, 65)])); });
  await new Promise((r) => big.listen(0, '127.0.0.1', r));
  const c = createNetConnector({ allowLoopback: true });
  const r = await c.tcpProbe('127.0.0.1', big.address().port, { readBanner: true, maxBytes: 99999 });
  big.close();
  assert.ok(r.banner.length <= 2048);
  assert.ok(!/[\x00\x01]/.test(r.banner));
});

test('concurrence globale plafonnée', async () => {
  let live = 0;
  const srv = net.createServer((s) => { live++; s.on('error', () => {}); s.on('close', () => live--); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const c = createNetConnector({ allowLoopback: true, maxConcurrency: 3 });
  const p = srv.address().port;
  const all = Promise.all(Array.from({ length: 12 }, () => c.tcpProbe('127.0.0.1', p, { readBanner: true, timeoutMs: 600 })));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(live, 3); // 3 sondes simultanées, les 9 autres attendent
  await all;
  srv.close();
});

test('arp : lit une table /proc injectée', async () => {
  const fs = await import('node:fs/promises'); const os = await import('node:os'); const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arp-'));
  const file = path.join(dir, 'arp');
  await fs.writeFile(file, 'IP address HW type Flags HW address Mask Device\n10.0.0.5 0x1 0x2 AA:BB:CC:DD:EE:FF * eth0\n10.0.0.6 0x1 0x0 00:00:00:00:00:00 * eth0\n');
  const c = createNetConnector({ procArpPath: file });
  assert.equal(await c.arp('10.0.0.5'), 'aa:bb:cc:dd:ee:ff');
  await fs.rm(dir, { recursive: true });
});

test('ping : exécution sans shell, ENOENT géré', async () => {
  let seen;
  const c = createNetConnector({ execFileImpl: (cmd, args, o, cb) => { seen = [cmd, args]; cb(Object.assign(new Error('x'), { code: 'ENOENT' })); } });
  assert.deepEqual(await c.ping('10.0.0.1'), { alive: false, unavailable: true });
  assert.equal(seen[0], 'ping');
  assert.deepEqual(seen[1].slice(-1), ['10.0.0.1']);
});

test('tcpSend : envoie le flux binaire complet, refuse cibles interdites et tailles invalides', async () => {
  const got = [];
  const srv = net.createServer((s) => { const parts = []; s.on('data', (b) => parts.push(b)); s.on('end', () => { got.push(Buffer.concat(parts)); s.end(); }); s.on('error', () => {}); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const c = createNetConnector({ allowLoopback: true });
  const data = Buffer.alloc(200_000, 7);
  const r = await c.tcpSend('127.0.0.1', srv.address().port, data, { timeoutMs: 5000 });
  assert.equal(r.ok, true); assert.equal(r.bytes, data.length);
  assert.equal(got[0].length, data.length);
  srv.close();
  const strict = createNetConnector();
  await assert.rejects(strict.tcpSend('127.0.0.1', 9100, Buffer.from('x')), (e) => e.code === 'INVALID_TARGET');
  await assert.rejects(strict.tcpSend('8.8.8.8', 9100, Buffer.from('x')), (e) => e.code === 'INVALID_TARGET');
  await assert.rejects(c.tcpSend('127.0.0.1', 9100, Buffer.alloc(0)), (e) => e.code === 'INVALID_TARGET');
  await assert.rejects(c.tcpSend('127.0.0.1', 9100, Buffer.alloc(16 * 1024 * 1024 + 1)), (e) => e.code === 'INVALID_TARGET');
});
