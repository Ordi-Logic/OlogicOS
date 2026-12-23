// Module it-tools : loader réel, routes (RBAC, bornes, garde-fous réseau), clés SSH relues par ssh2, outil MCP.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import ssh2 from 'ssh2';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';
import { createCrypto } from '../../../core/backend/src/crypto/index.js';
import { hashPassword } from '../../../core/backend/src/auth/password.js';
import { memoryRepos } from '../../../core/backend/src/test-helpers.js';
import { createNetConnector } from '../../../core/backend/src/connectors/net.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

async function setup(netOptions = {}) {
  const repos = memoryRepos();
  const passwordHash = await hashPassword('correct-horse');
  for (const role of ['admin', 'operator', 'viewer']) await repos.users.create({ email: `${role}@x.io`, passwordHash, role });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }), connectorOverrides: { net: createNetConnector(netOptions) } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const as = { admin: await login('admin@x.io'), operator: await login('operator@x.io'), viewer: await login('viewer@x.io') };
  const post = (path, payload, headers = as.admin) => app.inject({ method: 'POST', url: `/api/modules/it-tools${path}`, headers, payload });
  return { app, repos, as, post };
}

test('singleton semé au démarrage (donc hors quota de licence)', async () => {
  const { repos } = await setup();
  assert.equal((await repos.instances.list({ moduleId: 'it-tools' })).length, 1);
});

test('les quatre routes exigent un JWT et refusent le rôle viewer', async () => {
  const { as, post } = await setup();
  const routes = [['/net/dns', { name: 'nas.lan', type: 'A' }], ['/net/tls', { host: '10.0.0.1', port: 443 }], ['/net/tcp-check', { host: '10.0.0.1', ports: [22] }], ['/crypto/ssh-keygen', { algorithm: 'ed25519' }]];
  for (const [path, body] of routes) {
    assert.equal((await post(path, body, {})).statusCode, 401, path);
    assert.equal((await post(path, body, as.viewer)).statusCode, 403, path);
  }
  assert.equal((await post('/crypto/ssh-keygen', { algorithm: 'ed25519' }, as.operator)).statusCode, 200);
});

test('cibles interdites : loopback, métadonnées cloud, IP publique', async () => {
  const { post } = await setup();
  for (const host of ['127.0.0.1', '169.254.169.254', '8.8.8.8']) {
    for (const r of [await post('/net/tls', { host, port: 443 }), await post('/net/tcp-check', { host, ports: [80] })]) {
      assert.equal(r.statusCode, 400, host);
      assert.equal(r.json().error, 'INVALID_TARGET');
    }
  }
});

test('validation stricte : trop de ports, port invalide, hôte douteux, type DNS inconnu', async () => {
  const { post } = await setup();
  const bad = [
    ['/net/tcp-check', { host: '10.0.0.1', ports: Array.from({ length: 11 }, (_, i) => i + 1) }],
    ['/net/tcp-check', { host: '10.0.0.1', ports: [] }],
    ['/net/tcp-check', { host: '10.0.0.1', ports: [70000] }],
    ['/net/tcp-check', { host: '10.0.0.1; id', ports: [22] }],
    ['/net/tls', { host: '$(reboot)', port: 443 }],
    ['/net/dns', { name: 'nas.lan', type: 'ANY' }],
    ['/crypto/ssh-keygen', { algorithm: 'dsa' }],
    ['/crypto/ssh-keygen', { algorithm: 'ed25519', comment: 'a\nb' }],
  ];
  for (const [path, body] of bad) assert.equal((await post(path, body)).statusCode, 400, `${path} ${JSON.stringify(body)}`);
});

test('tcp-check : état des ports, sans bannière', async () => {
  const { post } = await setup({ allowLoopback: true });
  const srv = net.createServer((s) => { s.on('error', () => {}); s.end('secret-banner'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  cleanups.push(() => srv.close());
  const r = await post('/net/tcp-check', { host: '127.0.0.1', ports: [srv.address().port] });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().results[0].state, 'open');
  assert.deepEqual(Object.keys(r.json().results[0]).sort(), ['latencyMs', 'port', 'state']);
});

for (const [algorithm, type] of [['ed25519', 'ssh-ed25519'], ['rsa-4096', 'ssh-rsa']]) {
  test(`ssh-keygen ${algorithm} : paire relue par ssh2, publique cohérente, no-store`, async () => {
    const { post } = await setup();
    const r = await post('/crypto/ssh-keygen', { algorithm, comment: 'admin@lab' });
    assert.equal(r.statusCode, 200);
    assert.equal(r.headers['cache-control'], 'no-store');
    const { privateKey, publicKey } = r.json();
    const parsed = ssh2.utils.parseKey(privateKey);
    assert.ok(!(parsed instanceof Error), String(parsed));
    const key = Array.isArray(parsed) ? parsed[0] : parsed;
    assert.equal(key.type, type);
    assert.equal(publicKey, `${type} ${key.getPublicSSH().toString('base64')} admin@lab`);
  });
}

test('MCP : it_tools_dns_lookup en lecture seule, sans instanceId', async () => {
  const { app } = await setup({ createResolver: () => ({ cancel() {}, resolve: async () => ['10.0.0.9'] }) });
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${app.server.address().port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
  cleanups.push(() => c.close());
  const res = await c.callTool({ name: 'it_tools_dns_lookup', arguments: { name: 'nas.lan' } });
  assert.deepEqual(JSON.parse(res.content[0].text), { name: 'nas.lan', type: 'A', records: ['10.0.0.9'], status: 'ok' });
});
