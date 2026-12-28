import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dgram from 'node:dgram';
import tls from 'node:tls';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createListenerManager, ListenerError, normalizeHost, hostOf } from './index.js';

const policy = { minPort: 1, denyPorts: [] };
const quiet = { warn() {} };

function freePort() {
  return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
}

function makeCert(cn) {
  const dir = mkdtempSync(join(tmpdir(), 'olcert-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', `/CN=${cn}`, '-addext', `subjectAltName=DNS:${cn}`], { stdio: 'ignore' });
    return { certificatePem: readFileSync(join(dir, 'c.pem'), 'utf8'), privateKeyPem: readFileSync(join(dir, 'k.pem'), 'utf8') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function get(port, host, path = '/', { secure = false, servername } = {}) {
  return new Promise((resolve, reject) => {
    const mod = secure ? https : http;
    const req = mod.request({ host: '127.0.0.1', port, path, method: 'GET', headers: { host }, rejectUnauthorized: false, servername: servername ?? host, agent: false }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString(), headers: res.headers }));
    });
    req.on('error', reject); req.end();
  });
}
const reply = (text) => (req, res, info) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(`${text}|${info.host}|${info.clientIp}|${info.secure}`); };

test('normalizeHost / hostOf', () => {
  assert.equal(normalizeHost('Exemple.COM.'), 'exemple.com');
  assert.equal(normalizeHost('*.exemple.com'), '*.exemple.com');
  assert.equal(normalizeHost('a b'), null);
  assert.equal(normalizeHost('-bad.com'), null);
  assert.equal(normalizeHost('127.0.0.1'), '127.0.0.1');
  assert.equal(hostOf('Site.Test:8080'), 'site.test');
  assert.equal(hostOf('[::1]:80'), '::1');
});

test('deux sites HTTP sur le même port, routés par Host, joker et site par défaut', async () => {
  const m = createListenerManager({ log: quiet, policy });
  const port = await freePort();
  try {
    await m.bind('a', { hosts: ['a.test'], http: { port }, handler: reply('A') });
    await m.bind('b', { hosts: ['b.test', '*.wild.test'], http: { port }, handler: reply('B') });
    assert.match((await get(port, 'a.test')).body, /^A\|a\.test/);
    assert.match((await get(port, 'b.test:8080')).body, /^B\|b\.test/);
    assert.match((await get(port, 'x.wild.test')).body, /^B\|/);
    assert.equal((await get(port, 'wild.test')).status, 404, 'le joker ne couvre pas le domaine nu');
    assert.equal((await get(port, 'inconnu.test')).status, 404);
    await m.bind('def', { hosts: [], http: { port }, handler: reply('D') });
    assert.match((await get(port, 'inconnu.test')).body, /^D\|/);
    assert.equal(m.listening().length, 1);
  } finally { await m.closeAll(); }
});

test('conflits : même hôte, deux défauts, protocole mixte, adresse différente', async () => {
  const m = createListenerManager({ log: quiet, policy });
  const port = await freePort();
  const cert = makeCert('c.test');
  try {
    await m.bind('a', { hosts: ['a.test'], http: { port }, handler: reply('A') });
    await assert.rejects(m.bind('b', { hosts: ['A.test'], http: { port }, handler: reply('B') }), { code: 'HOST_CONFLICT' });
    await m.bind('d1', { hosts: [], http: { port }, handler: reply('D') });
    await assert.rejects(m.bind('d2', { hosts: [], http: { port }, handler: reply('D') }), { code: 'DEFAULT_CONFLICT' });
    await assert.rejects(m.bind('s', { hosts: ['s.test'], https: { port, certificate: cert }, handler: reply('S') }), { code: 'PORT_PROTOCOL_MISMATCH' });
    await assert.rejects(m.bind('x', { hosts: ['x.test'], bindAddress: '127.0.0.1', http: { port }, handler: reply('X') }), { code: 'ADDRESS_MISMATCH' });
    assert.throws(() => m.validate('z', { hosts: ['a.test'], http: { port }, handler: reply('Z') }), { code: 'HOST_CONFLICT' });
    // remplacer son propre site n'est pas un conflit
    await m.bind('a', { hosts: ['a.test', 'a2.test'], http: { port }, handler: reply('A2') });
    assert.match((await get(port, 'a2.test')).body, /^A2\|/);
  } finally { await m.closeAll(); }
});

test('entrées invalides et politique de ports', async () => {
  const m = createListenerManager({ log: quiet, policy: { minPort: 1024, denyPorts: [9999] } });
  const h = reply('x');
  await assert.rejects(m.bind('a', { hosts: ['bad host'], http: { port: 20000 }, handler: h }), { code: 'INVALID_HOST' });
  await assert.rejects(m.bind('a', { hosts: ['a.test'], http: { port: 80 }, handler: h }), { code: 'PORT_DENIED' });
  await assert.rejects(m.bind('a', { hosts: ['a.test'], http: { port: 9999 }, handler: h }), { code: 'PORT_DENIED' });
  await assert.rejects(m.bind('a', { hosts: ['a.test'], http: { port: 70000 }, handler: h }), { code: 'INVALID_PORT' });
  await assert.rejects(m.bind('a', { hosts: ['a.test'], handler: h }), { code: 'NO_PORT' });
  await assert.rejects(m.bind('a', { hosts: ['a.test'], http: { port: 20000 }, https: { port: 20000, certificate: makeCert('a.test') }, handler: h }), { code: 'PORT_PROTOCOL_MISMATCH' });
  await assert.rejects(m.bind('a', { hosts: ['a.test'], https: { port: 20001, certificate: { certificatePem: 'x', privateKeyPem: 'y' } }, handler: h }), { code: 'CERT_INVALID' });
  assert.ok(new ListenerError('X') instanceof Error);
});

test('port occupé : résultat (pas une exception), nouvelle tentative après libération', async () => {
  const m = createListenerManager({ log: quiet, policy });
  const blocker = net.createServer(); await new Promise((r) => blocker.listen(0, '0.0.0.0', r));
  const port = blocker.address().port;
  try {
    const st = await m.bind('a', { hosts: ['a.test'], http: { port }, handler: reply('A') });
    assert.deepEqual(st.http, { port, listening: false, code: 'PORT_IN_USE' });
    await new Promise((r) => blocker.close(r));
    const st2 = await m.retry('a');
    assert.equal(st2.http.listening, true);
    assert.match((await get(port, 'a.test')).body, /^A\|/);
  } finally { await m.closeAll(); blocker.close(); }
});

test('HTTPS : SNI sert le certificat du bon site, rechargement à chaud, site par défaut', async () => {
  const m = createListenerManager({ log: quiet, policy });
  const port = await freePort();
  const [ca, cb] = [makeCert('a.test'), makeCert('b.test')];
  const cnOf = (servername) => new Promise((resolve, reject) => {
    const s = tls.connect({ host: '127.0.0.1', port, servername, rejectUnauthorized: false }, () => { const c = s.getPeerCertificate(); s.end(); resolve(c.subject?.CN); });
    s.on('error', reject);
  });
  try {
    const st = await m.bind('a', { hosts: ['a.test'], https: { port, certificate: ca }, handler: reply('A') });
    assert.ok(Date.parse(st.certNotAfter) > Date.now());
    await m.bind('b', { hosts: ['b.test'], https: { port, certificate: cb }, handler: reply('B') });
    assert.equal(await cnOf('a.test'), 'a.test');
    assert.equal(await cnOf('b.test'), 'b.test');
    await assert.rejects(cnOf('inconnu.test'));
    const r = await get(port, 'b.test', '/', { secure: true });
    assert.match(r.body, /^B\|b\.test\|127\.0\.0\.1\|true$/);
    // rechargement : nouveau certificat pour a sans couper b
    const ca2 = makeCert('a2.test');
    await m.bind('a', { hosts: ['a.test'], https: { port, certificate: ca2 }, handler: reply('A') });
    assert.equal(await cnOf('a.test'), 'a2.test');
    assert.equal(await cnOf('b.test'), 'b.test');
    await m.bind('def', { hosts: [], https: { port, certificate: makeCert('def.test') }, handler: reply('D') });
    assert.equal(await cnOf('inconnu.test'), 'def.test');
  } finally { await m.closeAll(); }
});

test('IP cliente : X-Forwarded-For ignoré hors proxy de confiance, lu depuis la droite sinon', async () => {
  const m = createListenerManager({ log: quiet, policy });
  const [p1, p2] = [await freePort(), await freePort()];
  const send = (port) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, headers: { host: 'a.test', 'x-forwarded-for': '9.9.9.9, 1.2.3.4, 127.0.0.1' }, agent: false }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve(b)); }).on('error', reject);
  });
  try {
    await m.bind('plain', { hosts: ['a.test'], http: { port: p1 }, handler: reply('A') });
    await m.bind('proxied', { hosts: ['a.test'], http: { port: p2 }, trustedProxies: ['127.0.0.0/8'], handler: reply('A') });
    assert.match(await send(p1), /\|127\.0\.0\.1\|/);
    assert.match(await send(p2), /\|1\.2\.3\.4\|/);
  } finally { await m.closeAll(); }
});

test('erreur du handler → 500 générique ; unbind ferme le port ; forModule isole les propriétaires', async () => {
  const m = createListenerManager({ log: quiet, policy });
  const port = await freePort();
  const a = m.forModule('mod-a'); const b = m.forModule('mod-b');
  try {
    await a.bind('s1', { hosts: ['a.test'], http: { port }, handler: () => { throw new Error('secret interne'); } });
    const r = await get(port, 'a.test');
    assert.equal(r.status, 500); assert.equal(r.body, 'Internal error');
    await assert.rejects(b.bind('s1', { hosts: ['a.test'], http: { port }, handler: reply('B') }), { code: 'HOST_CONFLICT' });
    assert.equal(b.status('s1'), null, "un module ne voit pas le site d'un autre");
    await b.unbind('s1');
    assert.equal(a.status('s1').http.listening, true);
    await a.unbind('s1');
    assert.equal(m.listening().length, 0);
    await assert.rejects(get(port, 'a.test'));
  } finally { await m.closeAll(); }
});

test('plafond de connexions par IP', async () => {
  const m = createListenerManager({ log: quiet, policy, limits: { maxConnectionsPerIp: 2 } });
  const port = await freePort();
  const socks = [];
  try {
    await m.bind('a', { hosts: ['a.test'], http: { port }, handler: reply('A') });
    for (let i = 0; i < 3; i++) { const s = net.connect(port, '127.0.0.1'); s.on('error', () => {}); socks.push(s); await new Promise((r) => setTimeout(r, 30)); }
    assert.equal(socks.filter((s) => s.destroyed).length, 1);
    assert.equal(m.connections('a'), 2);
  } finally { socks.forEach((s) => s.destroy()); await m.closeAll(); }
});

test('TCP brut : bindTcp échange des octets, un seul propriétaire par port, pas de mélange avec HTTP, unbind ferme', async () => {
  const m = createListenerManager({ log: quiet, policy });
  const port = await freePort();
  const echo = (sock, info) => { sock.on('data', (d) => sock.end(`${info.clientIp}|${d}`)); };
  const st = await m.forModule('smb').bindTcp('a', { port, bindAddress: '127.0.0.1', handler: echo });
  assert.equal(st.tcp.listening, true);
  const got = await new Promise((resolve, reject) => {
    const c = net.connect(port, '127.0.0.1', () => c.write('hi'));
    let out = ''; c.on('data', (d) => { out += d; }); c.on('end', () => resolve(out)); c.on('error', reject);
  });
  assert.equal(got, '127.0.0.1|hi');
  await assert.rejects(m.forModule('smb').bindTcp('b', { port, bindAddress: '127.0.0.1', handler: echo }), { code: 'PORT_TAKEN' });
  await assert.rejects(m.bind('web', { hosts: ['x.test'], address: '127.0.0.1', bindAddress: '127.0.0.1', http: { port }, handler: () => {} }), { code: 'PORT_PROTOCOL_MISMATCH' });
  await assert.rejects(m.forModule('smb').bindTcp('c', { port: 70000, handler: echo }), { code: 'INVALID_PORT' });
  await assert.rejects(m.forModule('smb').bindTcp('c', { port, handler: 'x' }), { code: 'INVALID_INPUT' });
  await m.forModule('smb').unbindTcp('a');
  await assert.rejects(new Promise((resolve, reject) => { const c = net.connect(port, '127.0.0.1', resolve); c.on('error', reject); }));
  await m.closeAll();
});

test('TCP brut : port occupé = résultat, erreur du handler ferme la connexion', async () => {
  const m = createListenerManager({ log: quiet, policy });
  const blocker = net.createServer(); await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  const { port } = blocker.address();
  const st = await m.bindTcp('o', { port, bindAddress: '127.0.0.1', handler: () => { throw new Error('boom'); } });
  assert.equal(st.tcp.code, 'PORT_IN_USE');
  await new Promise((r) => blocker.close(r));
  assert.equal((await m.retry('o')).tcp.listening, true);
  const closed = await new Promise((resolve) => { const c = net.connect(port, '127.0.0.1'); c.on('close', () => resolve(true)); c.on('error', () => {}); });
  assert.equal(closed, true);
  await m.closeAll();
});

const udpAsk = (port, buf, { wait = 1 } = {}) => new Promise((resolve) => {
  const c = dgram.createSocket('udp4'); const got = [];
  c.on('message', (m, ri) => got.push({ m: m.toString(), port: ri.port }));
  c.send(buf, port, '127.0.0.1', () => setTimeout(() => { c.close(); resolve(got); }, 150 * wait));
});

test('UDP : bindUdp échange des datagrammes, session éphémère sur un autre port, un propriétaire par port, unbind ferme', async () => {
  const m = createListenerManager({ log: quiet, policy });
  const port = await freePort();
  const handler = async (msg, rinfo, udp) => {
    if (msg.toString() === 'echo') { await udp.send(Buffer.from(`pong|${udp.clientIp}`)); return; }
    const s = await udp.openSession();
    s.onMessage((d) => s.send(Buffer.from(`s:${d}`)));
    await s.send(Buffer.from('hello'));
  };
  const st = await m.forModule('tftp').bindUdp('a', { port, bindAddress: '127.0.0.1', handler });
  assert.equal(st.udp.listening, true);
  assert.deepEqual((await udpAsk(port, 'echo')).map((r) => [r.m, r.port]), [['pong|127.0.0.1', port]]);
  const sess = await udpAsk(port, 'rrq');
  assert.equal(sess[0].m, 'hello'); assert.notEqual(sess[0].port, port);
  await assert.rejects(m.forModule('tftp').bindUdp('b', { port, bindAddress: '127.0.0.1', handler }), { code: 'PORT_TAKEN' });
  await assert.rejects(m.forModule('tftp').bindUdp('c', { port: 70000, handler }), { code: 'INVALID_PORT' });
  await assert.rejects(m.forModule('tftp').bindUdp('c', { port, handler: 'x' }), { code: 'INVALID_INPUT' });
  // TCP et UDP ont des espaces de ports distincts (même numéro autorisé pour un autre propriétaire).
  assert.equal((await m.bindTcp('t', { port, bindAddress: '127.0.0.1', handler: (s) => s.end() })).tcp.listening, true);
  await m.unbindTcp('t');
  await m.forModule('tftp').unbindUdp('a');
  assert.deepEqual(await udpAsk(port, 'echo'), []);
  await m.closeAll();
});

test('UDP : session ignore un autre pair, port occupé = résultat, plafond de sessions et de débit', async () => {
  const blocker = dgram.createSocket('udp4'); await new Promise((r) => blocker.bind(0, '127.0.0.1', r));
  const busy = blocker.address().port;
  const m0 = createListenerManager({ log: quiet, policy });
  assert.equal((await m0.bindUdp('o', { port: busy, bindAddress: '127.0.0.1', handler() {} })).udp.code, 'PORT_IN_USE');
  await new Promise((r) => blocker.close(r));
  assert.equal((await m0.retry('o')).udp.listening, true);
  await m0.closeAll();

  const port = await freePort();
  const m = createListenerManager({ log: quiet, policy, limits: { maxUdpSessions: 1, udpRatePerIp: 3 } });
  let sessions = []; let calls = 0;
  await m.bindUdp('o', { port, bindAddress: '127.0.0.1', handler: async (msg, ri, udp) => { calls++; sessions.push(await udp.openSession()); } });
  await udpAsk(port, 'a'); await udpAsk(port, 'b');
  assert.equal(sessions[0] !== null, true); assert.equal(sessions[1], null); // plafond atteint
  sessions[0].close();
  // pair étranger : la session n'écoute que son pair
  const heard = [];
  sessions = [];
  const peer = dgram.createSocket('udp4'); await new Promise((r) => peer.bind(0, '127.0.0.1', r));
  const other = dgram.createSocket('udp4');
  peer.send('x', port, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 100));
  const s = sessions[0]; s.onMessage((d) => heard.push(String(d)));
  other.send('intrus', s.port, '127.0.0.1');
  peer.send('legit', s.port, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(heard, ['legit']);
  s.close(); peer.close(); other.close();
  // débit : au plus 3 datagrammes/s acceptés par IP source
  const before = calls;
  const flood = dgram.createSocket('udp4');
  for (let i = 0; i < 20; i++) flood.send('f', port, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 200)); flood.close();
  assert.ok(calls - before <= 3, `acceptés: ${calls - before}`);
  await m.closeAll();
});

test('défi ACME HTTP-01 : ouvre le port seul, cohabite avec un site, se retire ensuite', async () => {
  const port = await freePort();
  const m = createListenerManager({ log: quiet, policy, acmePort: port });
  const path = '/.well-known/acme-challenge/jeton_1';
  try {
    await m.setChallenge('jeton_1', 'jeton_1.empreinte');
    assert.equal((await get(port, 'nimporte.test', path)).body, 'jeton_1.empreinte');
    await m.clearChallenge('jeton_1');
    await assert.rejects(get(port, 'nimporte.test', path), 'port refermé');
    await m.bind('a', { hosts: ['a.test'], http: { port }, handler: reply('A') });
    await m.setChallenge('jeton_1', 'jeton_1.empreinte');
    assert.equal((await get(port, 'a.test', path)).body, 'jeton_1.empreinte');
    assert.match((await get(port, 'a.test')).body, /^A\|/);
    await m.clearChallenge('jeton_1');
    assert.match((await get(port, 'a.test', path)).body, /^A\|/, 'jeton retiré : le site répond');
    await assert.rejects(m.setChallenge('../x', 'y'), (e) => e.code === 'INVALID_INPUT');
  } finally { await m.closeAll(); }
});

test('UDP : limites propres au port (taille et débit), valeurs invalides refusées', async () => {
  const m = createListenerManager({ log: quiet, policy, limits: { udpRatePerIp: 2 } });
  const port = await freePort();
  const sizes = [];
  const handler = (msg) => { sizes.push(msg.length); };
  await assert.rejects(m.bindUdp('o', { port, handler, maxRequest: 0 }), { code: 'INVALID_INPUT' });
  await assert.rejects(m.bindUdp('o', { port, handler, ratePerIp: 'x' }), { code: 'INVALID_INPUT' });
  await m.bindUdp('o', { port, bindAddress: '127.0.0.1', handler, maxRequest: 8000, ratePerIp: 4, recvBufferBytes: 1 << 20 });
  await udpAsk(port, Buffer.alloc(5000, 97)); await udpAsk(port, Buffer.alloc(9000, 97));
  assert.deepEqual(sizes, [5000]);
  for (let i = 0; i < 6; i++) await udpAsk(port, 'x', { wait: 0 });
  await udpAsk(port, 'y');
  assert.ok(sizes.filter((n) => n === 1).length <= 4 && sizes.filter((n) => n === 1).length > 2);
  await m.closeAll();
});

test('TCP + TLS : socket chiffré remis au handler, certificat renouvelé sans fermer le port, bascule en clair', async () => {
  const m = createListenerManager({ log: quiet, policy });
  const port = await freePort();
  const handler = (sock) => { sock.on('data', (d) => sock.end(`ok:${d}`)); };
  const talk = () => new Promise((resolve, reject) => {
    const c = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => { const cn = c.getPeerCertificate().subject.CN; c.write('hi'); let out = ''; c.on('data', (d) => { out += d; }); c.on('end', () => resolve([cn, out])); });
    c.on('error', reject);
  });
  await assert.rejects(m.bindTcp('o', { port, handler, tls: { certificate: { certificatePem: 'x', privateKeyPem: 'y' } } }), { code: 'CERT_INVALID' });
  const st = await m.bindTcp('o', { port, bindAddress: '127.0.0.1', handler, tls: { certificate: makeCert('a.test') } });
  assert.equal(st.tcp.listening, true); assert.ok(st.certNotAfter);
  assert.deepEqual(await talk(), ['a.test', 'ok:hi']);
  await m.bindTcp('o', { port, bindAddress: '127.0.0.1', handler, tls: { certificate: makeCert('b.test') } });
  assert.deepEqual(await talk(), ['b.test', 'ok:hi']);
  await m.bindTcp('o', { port, bindAddress: '127.0.0.1', handler });
  await assert.rejects(talk());
  await m.closeAll();
});
