import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { memoryRepos } from './test-helpers.js';

const dirs = [];
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

async function setup(env = {}, repos = memoryRepos()) {
  const dist = await mkdtemp(path.join(tmpdir(), 'ologicos-dist-'));
  dirs.push(dist);
  await mkdir(path.join(dist, 'assets'));
  await writeFile(path.join(dist, 'index.html'), '<!doctype html><title>J</title><script src="/theme-init.js"></script>');
  await writeFile(path.join(dist, 'theme-init.js'), '//t');
  await writeFile(path.join(dist, 'assets', 'app-abc123.js'), 'console.log(1)');
  await writeFile(path.join(dist, 'assets', 'app-abc123.js.br'), 'BR');
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', FRONTEND_DIR: dist, SCHEDULER_ENABLED: 'false', ...env });
  return buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
}
const html = { accept: 'text/html' };

test('le frontend compilé est servi sans JWT, avec cache adapté', async () => {
  const app = await setup();
  const idx = await app.inject({ url: '/' });
  assert.equal(idx.statusCode, 200);
  assert.match(idx.body, /theme-init\.js/);
  assert.equal(idx.headers['cache-control'], 'no-cache');
  assert.equal((await app.inject({ url: '/theme-init.js' })).statusCode, 200);
  const asset = await app.inject({ url: '/assets/app-abc123.js' });
  assert.match(asset.headers['cache-control'], /immutable/);
  await app.close();
});

test('variantes précompressées : servies selon Accept-Encoding, avec le type et le cache du fichier d\'origine', async () => {
  const app = await setup();
  const plain = await app.inject({ url: '/assets/app-abc123.js' });
  assert.equal(plain.headers['content-encoding'], undefined);
  const br = await app.inject({ url: '/assets/app-abc123.js', headers: { 'accept-encoding': 'gzip, br' } });
  assert.equal(br.headers['content-encoding'], 'br');
  assert.match(br.headers['content-type'], /javascript/);
  assert.match(br.headers['cache-control'], /immutable/);
  assert.equal(br.body, 'BR');
  const none = await app.inject({ url: '/theme-init.js', headers: { 'accept-encoding': 'br' } }); // pas de variante : original
  assert.equal(none.statusCode, 200);
  assert.equal(none.headers['content-encoding'], undefined);
  await app.close();
});

test('/api/build : liste les fichiers hachés de l\'index.html courant, jamais en cache', async () => {
  const repos = memoryRepos();
  const user = await repos.users.create({ email: 'v@test.local', role: 'viewer' });
  const app = await setup({}, repos);
  const dist = dirs.at(-1);
  const page = (n) => `<script type="module" crossorigin src="/assets/index-${n}.js"></script><link rel="stylesheet" href="/assets/index-${n}.css">`;
  const read = async () => {
    const res = await app.inject({ url: '/api/build', headers: { authorization: `Bearer ${app.jwt.sign({ sub: user._id, role: user.role, tv: user.tokenVersion })}` } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.headers['cache-control'], 'no-store');
    return res.json().assets;
  };
  await writeFile(path.join(dist, 'index.html'), page('aaa'));
  assert.deepEqual(await read(), ['/assets/index-aaa.js', '/assets/index-aaa.css']);
  await writeFile(path.join(dist, 'index.html'), page('bbb'));
  assert.deepEqual(await read(), ['/assets/index-bbb.js', '/assets/index-bbb.css']);
  assert.equal((await app.inject({ url: '/api/build' })).statusCode, 401);
  await app.close();
});

test('SPA : une route côté client renvoie index.html ; /api, /mcp, /socket.io restent en JSON 404', async () => {
  const app = await setup();
  const spa = await app.inject({ url: '/instances/abc', headers: html });
  assert.equal(spa.statusCode, 200);
  assert.match(spa.body, /<title>J<\/title>/);
  for (const u of ['/api/inconnu', '/mcp/x', '/socket.io/zzz']) {
    const r = await app.inject({ url: u, headers: html });
    assert.notEqual(r.statusCode, 200, u);
    assert.doesNotMatch(r.body, /<title>J<\/title>/, u);
  }
  assert.equal((await app.inject({ url: '/fichier.js' })).statusCode, 404); // pas de repli pour un non-HTML
  assert.equal((await app.inject({ url: '/api/instances' })).statusCode, 401); // l'API reste protégée
  await app.close();
});

test('sans frontend compilé : API seule, aucune erreur', async () => {
  const app = await setup({ FRONTEND_DIR: '/inexistant' });
  assert.equal((await app.inject({ url: '/', headers: html })).statusCode, 404);
  assert.equal((await app.inject({ url: '/api/health' })).statusCode, 200);
  await app.close();
});

test('CSP stricte ; HTTPS-only (HSTS, upgrade-insecure-requests) seulement si COOKIE_SECURE', async () => {
  const http = await setup();
  const csp = (await http.inject({ url: '/' })).headers['content-security-policy'];
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /upgrade-insecure-requests/);
  assert.equal((await http.inject({ url: '/' })).headers['strict-transport-security'], undefined);
  await http.close();

  const https = await setup({ COOKIE_SECURE: 'true' });
  const r = await https.inject({ url: '/' });
  assert.match(r.headers['content-security-policy'], /upgrade-insecure-requests/);
  assert.match(r.headers['strict-transport-security'], /max-age=/);
  await https.close();
});
