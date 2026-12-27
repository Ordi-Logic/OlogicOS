// HTTPS de l'interface : route admin, certificat du coffre rechargé à chaud, Socket.io et cookies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { memoryRepos } from '../test-helpers.js';

function makeCert(cn) {
  const dir = mkdtempSync(join(tmpdir(), 'oluitls-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', `/CN=${cn}`, '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
    return { certificatePem: readFileSync(join(dir, 'c.pem'), 'utf8'), privateKeyPem: readFileSync(join(dir, 'k.pem'), 'utf8') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const peerCn = (port) => new Promise((resolve, reject) => { const s = tls.connect({ port, host: '127.0.0.1', rejectUnauthorized: false }, () => { const cn = s.getPeerCertificate().subject.CN; s.end(); resolve(cn); }); s.on('error', reject); });
function request(port, path, { method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, path, method, rejectUnauthorized: false, agent: false, headers: body ? { 'content-type': 'application/json' } : {} }, (res) => {
      let data = ''; res.on('data', (c) => { data += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject); req.end(body ? JSON.stringify(body) : undefined);
  });
}
const settle = () => new Promise((r) => { setTimeout(r, 100); });

test('activation par un administrateur, rechargement à la rotation, désactivation', async () => {
  const port = await freePort();
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'op@x.io', passwordHash: pw, role: 'operator' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', SCHEDULER_ENABLED: 'false', OLOGICOS_HTTPS_PORT: String(port), HOST: '127.0.0.1' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  try {
    await app.ready();
    const auth = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
    const admin = await auth('admin@x.io');
    const vaultCall = (method, url, payload) => app.inject({ method, url: `/api/vault/credentials${url}`, headers: admin, payload });
    const created = await vaultCall('POST', '', { type: 'certificate', label: 'ui', secretPayload: makeCert('premier') });
    const { id } = created.json();
    assert.ok(id, created.body);

    assert.equal((await app.inject({ method: 'PUT', url: '/api/system/https', headers: await auth('op@x.io'), payload: { certificateId: id } })).statusCode, 403);
    const on = await app.inject({ method: 'PUT', url: '/api/system/https', headers: admin, payload: { certificateId: id } });
    assert.equal(on.statusCode, 200, on.body);
    assert.equal(on.json().listening, true, on.body);
    assert.equal(await peerCn(port), 'premier');

    const login = await request(port, '/api/auth/login', { method: 'POST', body: { email: 'admin@x.io', password: 'correct-horse' } });
    assert.equal(login.status, 200, login.body);
    const cookie = String(login.headers['set-cookie']);
    assert.match(cookie, /^ologicos_refresh_tls=/);
    assert.match(cookie, /Secure/);

    await vaultCall('PUT', `/${id}`, { secretPayload: makeCert('second') });
    await settle();
    assert.equal(await peerCn(port), 'second');

    const off = await app.inject({ method: 'PUT', url: '/api/system/https', headers: admin, payload: { certificateId: null } });
    assert.equal(off.json().listening, false);
    await assert.rejects(peerCn(port));
    assert.equal((await app.inject({ method: 'PUT', url: '/api/system/https', headers: admin, payload: { certificateId: 'absent' } })).statusCode, 404);
  } finally { await app.close(); }
});
