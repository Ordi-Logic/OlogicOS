import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import snmp from 'net-snmp';
import { createSnmpConnector, createTrapReceiver, convertValue } from './snmp.js';
import { createBus } from '../events/bus.js';

const rnd = () => 30000 + Math.floor(Math.random() * 20000);
let agent, port;
const code = (p) => p.then(() => 'no-error', (e) => e.code);
const v2 = (extra = {}) => ({ host: '127.0.0.1', port, version: '2c', community: 'public', timeoutMs: 400, retries: 0, ...extra });
const v3 = (extra = {}) => ({ host: '127.0.0.1', port, version: '3', timeoutMs: 800, retries: 0,
  v3: { user: 'monitor', level: 'authPriv', authProtocol: 'sha', authKey: 'authpass123', privProtocol: 'aes', privKey: 'privpass123', ...extra } });

before(async () => {
  port = rnd();
  agent = snmp.createAgent({ port, address: '127.0.0.1', disableAuthorization: false }, () => {});
  agent.getAuthorizer().addCommunity('public');
  agent.getAuthorizer().addUser({ name: 'monitor', level: snmp.SecurityLevel.authPriv, authProtocol: snmp.AuthProtocols.sha, authKey: 'authpass123', privProtocol: snmp.PrivProtocols.aes, privKey: 'privpass123' });
  const mib = agent.getMib();
  const scalar = (name, oid, scalarType, value) => { mib.registerProvider({ name, type: snmp.MibProviderType.Scalar, oid, scalarType, maxAccess: snmp.MaxAccess['read-only'] }); mib.setScalarValue(name, value); };
  scalar('sysName', '1.3.6.1.2.1.1.5', snmp.ObjectType.OctetString, 'router-1');
  scalar('sysUpTime', '1.3.6.1.2.1.1.3', snmp.ObjectType.TimeTicks, 123456);
  scalar('ifIn', '1.3.6.1.2.1.2.2.1.10', snmp.ObjectType.Counter32, 42);
  scalar('bin', '1.3.6.1.4.1.99999.2', snmp.ObjectType.OctetString, Buffer.from([0, 1, 2, 255]));
  for (let i = 1; i <= 8; i++) scalar(`w${i}`, `1.3.6.1.4.1.99999.1.${i}`, snmp.ObjectType.Integer, i * 10);
});
after(() => agent.close());

test('v2c GET : types et valeurs sérialisables, OID absent signalé sans exception', async () => {
  const s = createSnmpConnector();
  const r = await s.get(v2(), ['1.3.6.1.2.1.1.5.0', '1.3.6.1.2.1.1.3.0', '1.3.6.1.2.1.2.2.1.10.0', '1.3.6.1.4.1.99999.2.0', '1.3.6.1.2.1.99.99.0']);
  assert.deepEqual(r[0], { oid: '1.3.6.1.2.1.1.5.0', type: 'OctetString', value: 'router-1' });
  assert.equal(r[1].value, 123456);
  assert.equal(r[1].type, 'TimeTicks');
  assert.equal(r[2].type, 'Counter32');
  assert.equal(r[3].value, '0x000102ff', 'octets non imprimables → hexadécimal');
  assert.equal(r[4].error, 'NoSuchObject');
  assert.equal(r[4].value, null);
  JSON.stringify(r); // doit être sérialisable (pas de BigInt/Buffer)
});

test('sessions réutilisées par cible ; GET > 20 OID découpé en paquets, ordre préservé ; close() les ferme', async () => {
  const s = createSnmpConnector({ maxOidsPerPdu: 20 });
  const oids = Array.from({ length: 45 }, (_, i) => (i % 2 ? '1.3.6.1.2.1.1.5.0' : '1.3.6.1.2.1.1.3.0'));
  const r = await s.get(v2(), oids);
  assert.equal(r.length, 45);
  assert.deepEqual(r.map((v) => v.oid), oids);
  await s.get(v2(), ['1.3.6.1.2.1.1.5.0']);
  assert.equal(s.stats().sessions, 1, 'une seule session pour la même cible');
  await s.get(v2({ community: 'public', timeoutMs: 500 }), ['1.3.6.1.2.1.1.5.0']);
  assert.equal(s.stats().sessions, 2, 'paramètres différents = session distincte');
  await s.close();
  assert.equal(s.stats().sessions, 0);
  assert.equal(await code(s.get(v2(), ['1.3.6.1.2.1.1.5.0'])), 'CLOSED');
});

test('session inactive fermée après idleMs', async () => {
  const s = createSnmpConnector({ idleMs: 40 });
  await s.get(v2(), ['1.3.6.1.2.1.1.5.0']);
  assert.equal(s.stats().sessions, 1);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(s.stats().sessions, 0);
  await s.close();
});

test('v2c WALK : sous-arbre complet, borné par maxResults', async () => {
  const s = createSnmpConnector();
  const all = await s.walk(v2(), '1.3.6.1.4.1.99999.1');
  assert.equal(all.length, 8);
  assert.deepEqual(all.map((v) => v.value), [10, 20, 30, 40, 50, 60, 70, 80]);
  assert.ok(all.every((v) => v.oid.startsWith('1.3.6.1.4.1.99999.1.')));
  const limited = await s.walk(v2(), '1.3.6.1.4.1.99999.1', { maxResults: 3, maxRepetitions: 2 });
  assert.equal(limited.length, 3);
});

test('v3 authPriv : lecture OK ; mauvaise clé → erreur ; v1 aussi supporté', async () => {
  const s = createSnmpConnector();
  assert.equal((await s.get(v3(), ['1.3.6.1.2.1.1.5.0']))[0].value, 'router-1');
  assert.ok(['AUTH', 'TIMEOUT', 'SNMP_ERROR'].includes(await code(s.get(v3({ authKey: 'mauvaise-cle-123' }), ['1.3.6.1.2.1.1.5.0']))));
  assert.equal((await s.get(v2({ version: '1' }), ['1.3.6.1.2.1.1.5.0']))[0].value, 'router-1');
});

test('community erronée → TIMEOUT ; hôte injoignable → TIMEOUT', async () => {
  const s = createSnmpConnector();
  assert.equal(await code(s.get(v2({ community: 'privee' }), ['1.3.6.1.2.1.1.5.0'])), 'TIMEOUT');
  assert.equal(await code(s.get(v2({ port: 1 }), ['1.3.6.1.2.1.1.5.0'])), 'TIMEOUT');
});

test('validation des entrées', async () => {
  const s = createSnmpConnector();
  assert.equal(await code(s.get(v2(), [])), 'INVALID_TARGET');
  assert.equal(await code(s.get(v2(), ['sysName.0'])), 'INVALID_TARGET');
  assert.equal(await code(s.get(v2(), Array(51).fill('1.3.6.1'))), 'INVALID_TARGET');
  assert.equal(await code(s.get(v2({ community: '' }), ['1.3.6.1.2.1.1.5.0'])), 'INVALID_TARGET');
  assert.equal(await code(s.get(v2({ version: '4' }), ['1.3.6.1.2.1.1.5.0'])), 'INVALID_TARGET');
  assert.equal(await code(s.get(v2({ host: 'a b' }), ['1.3.6.1.2.1.1.5.0'])), 'INVALID_TARGET');
  assert.equal(await code(s.get(v3({ user: undefined }), ['1.3.6.1.2.1.1.5.0'])), 'INVALID_TARGET');
  assert.equal(await code(s.get(v3({ authKey: undefined }), ['1.3.6.1.2.1.1.5.0'])), 'INVALID_TARGET');
  assert.equal(await code(s.get(v3({ level: 'nimporte' }), ['1.3.6.1.2.1.1.5.0'])), 'INVALID_TARGET');
});

test('convertValue : Counter64 de longueur variable (1 à 8 octets) sans exception', () => {
  for (const [hex, expected] of [['', '0'], ['00', '0'], ['ff', '255'], ['0100', '256'], ['ffffffffffffffff', '18446744073709551615']]) {
    assert.equal(convertValue(snmp.ObjectType.Counter64, Buffer.from(hex, 'hex')), expected);
  }
});

test('convertValue : Counter64, texte, binaire', () => {
  const c64 = Buffer.alloc(8); c64.writeBigUInt64BE(2n ** 40n);
  assert.equal(convertValue(snmp.ObjectType.Counter64, c64), String(2 ** 40));
  assert.equal(convertValue(snmp.ObjectType.OctetString, Buffer.from('héllo')), 'héllo');
  assert.equal(convertValue(snmp.ObjectType.OctetString, Buffer.from([1, 2])), '0x0102');
  assert.equal(convertValue(snmp.ObjectType.Integer, 7), 7);
});

// ---------- Traps ----------
const sendTrap = (trapPort, community) => new Promise((res, rej) => {
  const sess = snmp.createSession('127.0.0.1', community, { port: 1, trapPort, version: snmp.Version2c, retries: 0 });
  sess.trap('1.3.6.1.6.3.1.1.5.3', [{ oid: '1.3.6.1.2.1.2.2.1.1.2', type: snmp.ObjectType.Integer, value: 2 }], (e) => { sess.close(); e ? rej(e) : res(); });
});
const waitFor = async (pred, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (pred()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('waitFor'); };

test('traps : refuse de démarrer sans communauté (jamais de récepteur ouvert)', () => {
  assert.throws(() => createTrapReceiver({ port: rnd(), communities: [], bus: createBus() }), /community/);
});

test('traps : émis sur le bus, communauté inconnue ignorée', async () => {
  const bus = createBus();
  const events = [];
  bus.on('core.snmp.trap', (e) => events.push(e));
  const tport = rnd();
  const rx = createTrapReceiver({ port: tport, address: '127.0.0.1', communities: ['traps-ok'], bus });
  await rx.start();
  try {
    await sendTrap(tport, 'inconnue');
    await sendTrap(tport, 'traps-ok');
    await waitFor(() => events.length >= 1);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(events.length, 1, 'seule la communauté autorisée passe');
    assert.equal(events[0].payload.source, '127.0.0.1');
    assert.equal(events[0].severity, 'info');
    assert.ok(events[0].payload.varbinds.some((v) => v.oid === '1.3.6.1.2.1.2.2.1.1.2' && v.value === 2));
    JSON.stringify(events[0].payload);
  } finally { rx.stop(); }
});

test('traps : débit limité (maxPerSecond)', async () => {
  const bus = createBus();
  let n = 0;
  bus.on('core.snmp.trap', () => n++);
  const tport = rnd();
  const rx = createTrapReceiver({ port: tport, address: '127.0.0.1', communities: ['c'], bus, maxPerSecond: 3 });
  await rx.start();
  try {
    for (let i = 0; i < 8; i++) await sendTrap(tport, 'c');
    await waitFor(() => rx.stats().dropped >= 1);
    assert.equal(n, 3);
    assert.equal(rx.stats().dropped, 5);
  } finally { rx.stop(); }
});

test('erreur du socket UDP : la session quitte le cache et la suivante est neuve', async () => {
  const s = createSnmpConnector();
  const original = snmp.createSession;
  const made = [];
  snmp.createSession = (...a) => { const x = original.apply(snmp, a); made.push(x); return x; };
  try {
    await s.get(v2(), ['1.3.6.1.2.1.1.5.0']);
    assert.equal(s.stats().sessions, 1);
    made[0].dgram.emit('error', Object.assign(new Error('x'), { code: 'ECONNREFUSED' }));
    assert.equal(s.stats().sessions, 0);
  } finally { snmp.createSession = original; await s.close(); }
});
