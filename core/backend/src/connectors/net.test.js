import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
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

test('arp : ip neigh ignore FAILED et relit avant d\'abandonner', async () => {
  let calls = 0;
  const c = createNetConnector({ procArpPath: '/nonexistent', execFileImpl: (cmd, args, o, cb) => { calls++; cb(null, calls < 2 ? '10.0.0.7  FAILED\n' : '10.0.0.7 dev eth0 lladdr AA:BB:CC:00:11:22 REACHABLE\n'); } });
  assert.equal(await c.arp('10.0.0.7', { delayMs: 5 }), 'aa:bb:cc:00:11:22');
  assert.equal(calls, 2);
  const d = createNetConnector({ procArpPath: '/nonexistent', execFileImpl: (cmd, args, o, cb) => cb(null, '10.0.0.8 dev eth0  FAILED\n') });
  assert.equal(await d.arp('10.0.0.8', { delayMs: 5 }), null);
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

// Certificat auto-signé de test (CN=nas.test.lan), sans valeur en dehors de ce fichier.
const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIB0zCCAXqgAwIBAgIUYp8sXVBazmYNj0JZ32wpW2/21n4wCgYIKoZIzj0EAwIw
LzEVMBMGA1UEAwwMbmFzLnRlc3QubGFuMRYwFAYDVQQKDA1PbG9naWNPUyBUZXN0
MCAXDTI2MTIxNzAyMTIwNloYDzIxMjYxMTIzMDIxMjA2WjAvMRUwEwYDVQQDDAxu
YXMudGVzdC5sYW4xFjAUBgNVBAoMDU9sb2dpY09TIFRlc3QwWTATBgcqhkjOPQIB
BggqhkjOPQMBBwNCAATwdifUUqe2YIwWzdpDei5BRYD54Q59/sKcDL4+csquSJe7
GCzq3kEOqocc6F70G71O7+zMJCZjz4urolhjwwoVo3IwcDAdBgNVHQ4EFgQUkoCo
sY4XiPvYKTEldH+OhrxIwXYwHwYDVR0jBBgwFoAUkoCosY4XiPvYKTEldH+OhrxI
wXYwDwYDVR0TAQH/BAUwAwEB/zAdBgNVHREEFjAUggxuYXMudGVzdC5sYW6HBMCo
AQowCgYIKoZIzj0EAwIDRwAwRAIgQUIrXJRMs1fykKDxTvgKrTqRsPXg2qpoXhjS
fNQ4ZxUCIFmw0u1ePZkur7ERhkmoA73UtHUDvh00xRZ/evIo2SKm
-----END CERTIFICATE-----
`;
const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgL8T+6hycKQDqJVNm
B4W6jYdsOCVem7g1YipiRTQ9JuShRANCAATwdifUUqe2YIwWzdpDei5BRYD54Q59
/sKcDL4+csquSJe7GCzq3kEOqocc6F70G71O7+zMJCZjz4urolhjwwoV
-----END PRIVATE KEY-----
`;

test('tlsInspect : lit un certificat auto-signé, le protocole et le motif de non-confiance', async () => {
  const srv = tls.createServer({ cert: TEST_CERT, key: TEST_KEY }, (s) => s.on('error', () => {}));
  srv.on('tlsClientError', () => {});
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const r = await createNetConnector({ allowLoopback: true }).tlsInspect('127.0.0.1', srv.address().port, { servername: 'nas.test.lan' });
    assert.match(r.protocol, /^TLSv1\.[23]$/);
    assert.equal(r.authorized, false);
    assert.equal(r.authorizationError, 'DEPTH_ZERO_SELF_SIGNED_CERT');
    assert.equal(r.chain.length, 1);
    assert.equal(r.chain[0].subject.CN, 'nas.test.lan');
    assert.match(r.chain[0].altNames, /DNS:nas\.test\.lan/);
    assert.match(r.chain[0].fingerprint256, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  } finally { srv.close(); }
});

test('tlsInspect : délai strict face à un serveur muet, cibles interdites refusées', async () => {
  const held = [];
  const srv = net.createServer((s) => { held.push(s); s.on('error', () => {}); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(createNetConnector({ allowLoopback: true }).tlsInspect('127.0.0.1', srv.address().port, { timeoutMs: 300 }), (e) => e.code === 'TIMEOUT');
  } finally { held.forEach((s) => s.destroy()); srv.close(); }
  for (const ip of ['127.0.0.1', '169.254.169.254', '8.8.8.8', '::1']) await assert.rejects(createNetConnector().tlsInspect(ip, 443), (e) => e.code === 'INVALID_TARGET', ip);
});

test('dnsQuery : normalisation par type, absence de réponse, erreurs génériques', async () => {
  const answer = (value, code) => createNetConnector({ createResolver: () => ({
    cancel() {},
    resolve: async () => { if (code) throw Object.assign(new Error('détail interne'), { code }); return value; },
    reverse: async () => ['nas.lan'],
  }) });
  assert.deepEqual(await answer(['10.0.0.1']).dnsQuery('nas.lan', 'A'), { records: ['10.0.0.1'], status: 'ok' });
  assert.deepEqual((await answer([['v=spf1 ', '-all']]).dnsQuery('x.lan', 'TXT')).records, ['v=spf1 -all']);
  assert.deepEqual((await answer([{ priority: 10, exchange: 'mx.lan' }]).dnsQuery('x.lan', 'MX')).records, [{ priority: 10, exchange: 'mx.lan' }]);
  assert.deepEqual((await answer([{ priority: 0, weight: 5, port: 389, name: 'dc.lan' }]).dnsQuery('_ldap._tcp.x.lan', 'SRV')).records[0].port, 389);
  assert.deepEqual((await answer(null).dnsQuery('10.0.0.5', 'PTR')).records, ['nas.lan']);
  assert.equal((await answer(null, 'ENOTFOUND').dnsQuery('x.lan', 'A')).status, 'nxdomain');
  assert.equal((await answer(null, 'ENODATA').dnsQuery('x.lan', 'AAAA')).status, 'nodata');
  await assert.rejects(answer(null, 'ESERVFAIL').dnsQuery('x.lan', 'A'), (e) => e.code === 'DNS' && !/interne/.test(e.message));
  await assert.rejects(answer(null, 'ETIMEOUT').dnsQuery('x.lan', 'A'), (e) => e.code === 'TIMEOUT');
});

test('dnsQuery : type hors liste blanche et noms invalides refusés avant toute requête', async () => {
  const c = createNetConnector({ createResolver: () => { throw new Error('ne doit pas être appelé'); } });
  await assert.rejects(c.dnsQuery('x.lan', 'ANY'), (e) => e.code === 'INVALID_TARGET');
  for (const bad of ['', 'a b', 'x;rm -rf /', '$(id)', '-x.lan', 'a..b', 'a'.repeat(300), null]) await assert.rejects(c.dnsQuery(bad, 'A'), (e) => e.code === 'INVALID_TARGET', String(bad));
});

test('ping : soumis à la limite de concurrence globale', async () => {
  let running = 0; let max = 0;
  const c = createNetConnector({ maxConcurrency: 2, execFileImpl: (cmd, args, o, cb) => { running++; max = Math.max(max, running); setTimeout(() => { running--; cb(null, 'time=1 ms'); }, 10); } });
  await Promise.all(Array.from({ length: 6 }, (_, i) => c.ping(`10.0.0.${i + 1}`)));
  assert.equal(max, 2);
});
