import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolveDataDir, ensureDataDir, publicDeploymentMode } from './paths.js';
import { ensureSecrets, keysFile } from './autoSecrets.js';
import { readRuntimeConfig, writeRuntimeConfig, resolveMongo, redactMongoUri, runtimeFile } from './runtimeConfig.js';
import { isPrivateV4, parseCidr, listInterfaces, classify } from '../setup/discovery.js';
import { isLocalRequest, tokenMatches, ensureSetupToken } from '../setup/token.js';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'olo-boot-'));
const HEX64 = /^[0-9a-f]{64}$/;

test('DATA_DIR : variable > conteneur > ./data du dépôt', () => {
  const root = '/srv/olo';
  assert.equal(resolveDataDir({ env: { OLOGICOS_DATA_DIR: '/custom' }, exists: () => true, rootDir: root }), path.resolve('/custom'));
  assert.equal(resolveDataDir({ env: {}, exists: (p) => p === '/.dockerenv', rootDir: root }), '/data/ologicos');
  assert.equal(resolveDataDir({ env: { DEPLOYMENT_MODE: 'docker' }, exists: () => false, rootDir: root }), '/data/ologicos');
  assert.equal(resolveDataDir({ env: {}, exists: () => false, rootDir: root }), path.join(root, 'data'));
  assert.equal(publicDeploymentMode('git'), 'native'); assert.equal(publicDeploymentMode('standalone'), 'native'); assert.equal(publicDeploymentMode('docker'), 'docker');
});

test('autoSecrets : génère, persiste en 0600, relit les mêmes valeurs ; l\'env reste prioritaire', () => {
  const dataDir = ensureDataDir(tmp());
  const a = ensureSecrets({ env: {}, dataDir });
  assert.match(a.masterKey, HEX64); assert.ok(a.jwtSecret.length >= 32); assert.deepEqual(a.generated.sort(), ['jwtSecret', 'masterKey']);
  if (process.platform !== 'win32') assert.equal(statSync(keysFile(dataDir)).mode & 0o777, 0o600);
  const b = ensureSecrets({ env: {}, dataDir });
  assert.equal(b.masterKey, a.masterKey); assert.equal(b.jwtSecret, a.jwtSecret); assert.deepEqual(b.generated, []);
  const envKey = 'ab'.repeat(32);
  const c = ensureSecrets({ env: { MASTER_ENCRYPTION_KEY: envKey, JWT_SECRET: 'j'.repeat(40) }, dataDir });
  assert.equal(c.masterKey, envKey); assert.equal(c.source.masterKey, 'env');
  // les valeurs d'exemple « change-me » sont traitées comme absentes
  const d = ensureSecrets({ env: { MASTER_ENCRYPTION_KEY: 'change-me-64-hex-chars', JWT_SECRET: 'change-me' }, dataDir });
  assert.equal(d.masterKey, a.masterKey);
});

test('autoSecrets : une clé d\'env mal formée est une erreur ; jamais de nouvelle clé si la base contient déjà des données', () => {
  const dataDir = ensureDataDir(tmp());
  assert.throws(() => ensureSecrets({ env: { MASTER_ENCRYPTION_KEY: 'zz'.repeat(32) }, dataDir }), (e) => e.code === 'MASTER_KEY_INVALID');
  assert.throws(() => ensureSecrets({ env: {}, dataDir, dataExists: true }), (e) => e.code === 'MASTER_KEY_MISSING');
  assert.ok(!existsSync(keysFile(dataDir)), 'rien n\'est écrit en cas de refus');
});

test('runtime.json : URI chiffrée au repos, précédence env > runtime > défaut', () => {
  const dataDir = ensureDataDir(tmp()); const masterKey = 'cd'.repeat(32);
  writeRuntimeConfig({ dataDir, masterKey, mongoUri: 'mongodb://u:SECRETPW@db.lan:27017/?authSource=admin', mongoDb: 'prod' });
  assert.ok(!readFileSync(runtimeFile(dataDir), 'utf8').includes('SECRETPW'));
  const rt = readRuntimeConfig({ dataDir, masterKey });
  assert.equal(rt.mongoUri, 'mongodb://u:SECRETPW@db.lan:27017/?authSource=admin');
  assert.deepEqual(resolveMongo({ env: {}, runtime: rt }), { mongoUri: rt.mongoUri, mongoDb: 'prod', source: 'runtime' });
  assert.equal(resolveMongo({ env: { MONGODB_URI: 'mongodb://x:1' }, runtime: rt }).source, 'env');
  assert.equal(resolveMongo({ env: {}, runtime: { mongoUri: '', mongoDb: '' } }).mongoUri, 'mongodb://127.0.0.1:27017');
  assert.equal(readRuntimeConfig({ dataDir, masterKey: 'ee'.repeat(32) }).mongoUri, '', 'mauvaise clé → ignoré, pas d\'exception');
  assert.ok(!redactMongoUri('mongodb://u:SECRETPW@db.lan:27017/x').includes('SECRETPW'));
});

test('découverte : plages privées /22 maximum, interfaces sans loopback ni ponts', () => {
  assert.ok(isPrivateV4('192.168.1.5') && isPrivateV4('10.1.2.3') && isPrivateV4('172.20.0.1') && isPrivateV4('100.64.0.9'));
  assert.ok(!isPrivateV4('8.8.8.8') && !isPrivateV4('172.32.0.1') && !isPrivateV4('127.0.0.1'));
  assert.deepEqual(parseCidr('192.168.1.77/24'), { first: 3232235777, last: 3232236030, count: 254, cidr: '192.168.1.0/24' });
  for (const bad of ['8.8.8.0/24', '192.168.0.0/16', '192.168.0.0/33', 'abc', '192.168.0.300/24']) assert.throws(() => parseCidr(bad), `${bad}`);
  const ifs = listInterfaces({
    lo: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }],
    docker0: [{ family: 'IPv4', address: '172.17.0.1', netmask: '255.255.0.0', internal: false }],
    eth0: [{ family: 'IPv4', address: '192.168.40.5', netmask: '255.255.255.0', internal: false }, { family: 'IPv6', address: 'fe80::1', netmask: 'ffff::', internal: false }],
    Ethernet: [{ family: 'IPv4', address: '203.0.113.9', netmask: '255.255.255.0', internal: false }],
  });
  assert.deepEqual(ifs, [{ name: 'eth0', address: '192.168.40.5', cidr: '192.168.40.0/24' }]);
});

test('découverte : classification par ports et bannières, filtrée sur les modules présents', () => {
  const r = classify([8006, 22], { 8006: { title: 'Proxmox Virtual Environment', server: '', body: '' } });
  assert.equal(r[0].moduleId, 'proxmox-ve'); assert.equal(r[0].confidence, 'high');
  assert.deepEqual(classify([22], {}).map((x) => x.moduleId), ['linux-host-monitor']);
  assert.deepEqual(classify([5432], {}, (id) => id !== 'postgres-manager'), []);
  assert.ok(classify([8123], {}).some((x) => x.moduleId === 'home-assistant'));
});

test('jeton d\'installation : persistant, comparaison à temps constant, connexion locale sans proxy uniquement', () => {
  const dataDir = ensureDataDir(tmp());
  const t = ensureSetupToken({ env: {}, dataDir });
  assert.equal(ensureSetupToken({ env: {}, dataDir }), t);
  assert.equal(ensureSetupToken({ env: { OLOGICOS_SETUP_TOKEN: 'préconfiguré-123456' }, dataDir }), 'préconfiguré-123456');
  assert.ok(tokenMatches(t, t)); assert.ok(!tokenMatches(t, 'autre')); assert.ok(!tokenMatches(t, undefined));
  const req = (ip, headers = {}) => ({ ip, headers, socket: { remoteAddress: ip } });
  assert.ok(isLocalRequest(req('127.0.0.1'))); assert.ok(isLocalRequest(req('::1')));
  assert.ok(!isLocalRequest(req('192.168.1.9')));
  assert.ok(!isLocalRequest(req('127.0.0.1', { 'x-forwarded-for': '203.0.113.5' })), 'reverse proxy local ≠ local');
});
