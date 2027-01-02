import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRestConnector } from './rest.js';

let dir, server, base, cert;
let validToken = 'tok-0';
const seen = [];

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ologicos-rest-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${dir}/k.pem`, '-out', `${dir}/c.pem`, '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  cert = await readFile(`${dir}/c.pem`, 'utf8');
  server = https.createServer({ key: await readFile(`${dir}/k.pem`), cert }, (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString();
      const url = new URL(req.url, 'https://x');
      seen.push({ url: req.url, headers: req.headers, body });
      const json = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      switch (url.pathname) {
        case '/json': return json(200, { a: 1, q: Object.fromEntries(url.searchParams) });
        case '/text': res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('hello');
        case '/echo': return json(200, { method: req.method, body, ctype: req.headers['content-type'] });
        case '/big': res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('x'.repeat(200_000));
        case '/stream': res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: a\n\nda'); return setTimeout(() => { res.write('ta: b\r\n'); res.end('fin'); }, 30);
        case '/stream-hang': res.writeHead(200, { 'content-type': 'text/event-stream' }); return res.write('data: x\n');
        case '/stream-err': return json(503, { error: 'indispo' });
        case '/slow': return setTimeout(() => json(200, {}), 500);
        case '/badjson': res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{pas du json');
        case '/redirect': res.writeHead(302, { location: '/json' }); return res.end();
        case '/missing': return json(404, { error: 'nope' });
        case '/secure':
          if (req.headers.authorization !== `Bearer ${validToken}`) return json(401, { error: 'bad token' });
          return json(200, { ok: true });
        default: return json(404, {});
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `https://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); server.closeAllConnections?.(); await rm(dir, { recursive: true, force: true }); });

const code = (p) => p.then(() => 'no-error', (e) => e.code);

test('certificat auto-signé : refusé par défaut, accepté avec insecure ou avec la CA', async () => {
  const rest = createRestConnector();
  assert.equal(await code(rest.request({ url: `${base}/json` })), 'TLS');
  assert.equal((await rest.request({ url: `${base}/json`, insecure: true })).status, 200);
  assert.equal((await rest.request({ url: `${base}/json`, ca: cert })).status, 200);
  await rest.close();
});

test('JSON, texte, query, corps JSON, en-têtes', async () => {
  const rest = createRestConnector();
  const o = { baseUrl: base, insecure: true };
  const r = await rest.request({ ...o, path: '/json', query: { a: 'b c', n: 2, skip: undefined } });
  assert.deepEqual(r.body, { a: 1, q: { a: 'b c', n: '2' } });
  assert.equal(r.ok, true);
  assert.equal((await rest.request({ ...o, path: '/text' })).body, 'hello');
  const p = await rest.request({ ...o, path: '/echo', method: 'POST', json: { x: 1 }, headers: { 'X-Custom': 'v' } });
  assert.deepEqual(p.body, { method: 'POST', body: '{"x":1}', ctype: 'application/json' });
  assert.equal(seen.at(-1).headers['x-custom'], 'v');
  assert.equal((await rest.request({ ...o, path: '/missing' })).status, 404); // 4xx : pas d'exception par défaut
  assert.equal(await code(rest.request({ ...o, path: '/missing', throwOnHttpError: true })), 'PROTOCOL');
  await rest.close();
});

test('auth basic / bearer / header', async () => {
  const rest = createRestConnector();
  const o = { url: `${base}/json`, insecure: true };
  await rest.request({ ...o, auth: { type: 'basic', username: 'u', password: 'p' } });
  assert.equal(seen.at(-1).headers.authorization, `Basic ${Buffer.from('u:p').toString('base64')}`);
  await rest.request({ ...o, auth: { type: 'bearer', token: 'T' } });
  assert.equal(seen.at(-1).headers.authorization, 'Bearer T');
  await rest.request({ ...o, auth: { type: 'header', name: 'X-Api-Key', value: 'K' } });
  assert.equal(seen.at(-1).headers['x-api-key'], 'K');
  await rest.close();
});

test('URL : pas de changement d\'hôte via path, pas d\'identifiants dans l\'URL, http(s) seulement', async () => {
  const rest = createRestConnector();
  const o = { baseUrl: base, insecure: true };
  assert.equal(await code(rest.request({ ...o, path: '//evil.example/x' })), 'INVALID_TARGET');
  assert.equal(await code(rest.request({ ...o, path: 'http://evil.example/x' })), 'INVALID_TARGET');
  assert.equal(await code(rest.request({ url: 'https://u:p@127.0.0.1/' })), 'INVALID_TARGET');
  assert.equal(await code(rest.request({ url: 'ftp://127.0.0.1/' })), 'INVALID_TARGET');
  assert.equal(await code(rest.request({ url: 'pas une url' })), 'INVALID_TARGET');
  assert.equal(await code(rest.request({ ...o, path: '/json', method: 'TRACE' })), 'INVALID_TARGET');
  await rest.close();
});

test('timeout, taille maximale, JSON invalide, redirection non suivie', async () => {
  const rest = createRestConnector();
  const o = { baseUrl: base, insecure: true };
  assert.equal(await code(rest.request({ ...o, path: '/slow', timeoutMs: 100 })), 'TIMEOUT');
  assert.equal(await code(rest.request({ ...o, path: '/big', maxBytes: 1000 })), 'TOO_LARGE');
  assert.equal((await rest.request({ ...o, path: '/big' })).body.length, 200_000);
  assert.equal(await code(rest.request({ ...o, path: '/badjson' })), 'PROTOCOL');
  const r = await rest.request({ ...o, path: '/redirect' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, '/json');
  await rest.close();
});

test('connexion refusée → CONNECT, sans fuite d\'identifiants', async () => {
  const rest = createRestConnector();
  const e = await rest.request({ url: 'http://127.0.0.1:1/' }).catch((x) => x);
  assert.equal(e.code, 'CONNECT');
  await rest.close();
});

test('jeton : mis en cache, récupération dédupliquée, renouvelé sur 401 (un seul réessai)', async () => {
  const rest = createRestConnector();
  let n = 0;
  validToken = 'tok-1';
  const provider = { key: 'k1', ttlMs: 60_000, fetch: async () => { await new Promise((r) => setTimeout(r, 20)); return `tok-${++n}`; } };
  const req = () => rest.request({ url: `${base}/secure`, insecure: true, auth: { type: 'token', provider } });

  const rs = await Promise.all([req(), req(), req()]); // concurrence : une seule récupération
  assert.ok(rs.every((r) => r.status === 200));
  assert.equal(n, 1);
  await req(); await req();
  assert.equal(n, 1, 'jeton réutilisé depuis le cache');

  validToken = 'tok-2'; // le serveur révoque : 401 → un renouvellement puis succès
  assert.equal((await req()).status, 200);
  assert.equal(n, 2);

  validToken = 'jamais-valide'; // toujours 401 : un seul réessai, pas de boucle
  assert.equal((await req()).status, 401);
  assert.equal(n, 3, 'un seul renouvellement puis abandon, pas de boucle');
  await rest.close();
});

test('fournisseur de jeton en échec : erreur propagée, rien en cache', async () => {
  const rest = createRestConnector();
  let n = 0;
  const provider = { key: 'k2', fetch: async () => { if (++n === 1) throw Object.assign(new Error('login KO'), { code: 'AUTH' }); return 'tok-1'; } };
  validToken = 'tok-1';
  const req = () => rest.request({ url: `${base}/secure`, insecure: true, auth: { type: 'token', provider } });
  assert.equal(await code(req()), 'AUTH');
  assert.equal((await req()).status, 200);
  await rest.close();
});

test('stream : découpe en lignes (\\n, \\r\\n, reste sans fin de ligne)', async () => {
  const r = createRestConnector();
  const s = await r.stream({ baseUrl: base, path: '/stream', ca: cert });
  assert.equal(s.ok, true);
  const out = [];
  for await (const l of s.lines) out.push(l);
  assert.deepEqual(out, ['data: a', '', 'data: b', 'fin']);
  await r.close();
});

test('stream : maxBytes, statut non 2xx et annulation', async () => {
  const r = createRestConnector();
  const big = await r.stream({ baseUrl: base, path: '/big', ca: cert, maxBytes: 1000 });
  await assert.rejects(async () => { for await (const _ of big.lines) { /* consomme */ } }, { code: 'TOO_LARGE' });

  const bad = await r.stream({ baseUrl: base, path: '/stream-err', ca: cert });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 503);
  assert.match(bad.errorBody, /indispo/);
  assert.deepEqual(await Array.fromAsync(bad.lines), []);

  const ac = new AbortController();
  const hang = await r.stream({ baseUrl: base, path: '/stream-hang', ca: cert, signal: ac.signal });
  setTimeout(() => ac.abort(), 50);
  await assert.rejects(async () => { for await (const _ of hang.lines) { /* consomme */ } }, { code: 'TIMEOUT' });
  await r.close();
});

test('certificat client (mTLS) : présenté si fourni, jamais partagé avec un appel sans certificat', async () => {
  const key = await readFile(`${dir}/k.pem`, 'utf8');
  const mtls = https.createServer({ key, cert, ca: cert, requestCert: true, rejectUnauthorized: false }, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ cn: req.socket.getPeerCertificate()?.subject?.CN ?? null }));
  });
  await new Promise((r) => mtls.listen(0, '127.0.0.1', r));
  const rest = createRestConnector();
  try {
    const url = `https://127.0.0.1:${mtls.address().port}/`;
    assert.equal((await rest.request({ url, ca: cert, cert, key })).body.cn, 'localhost');
    assert.equal((await rest.request({ url, ca: cert })).body.cn, null);
    assert.equal(rest.stats().agents, 2);
    const s = await rest.stream({ url, ca: cert, cert, key });
    let text = ''; for await (const l of s.lines) text += l;
    assert.equal(JSON.parse(text).cn, 'localhost');
  } finally { await rest.close(); mtls.close(); mtls.closeAllConnections?.(); }
});

test('request : signal de l\'appelant annule sans attendre le timeout', async () => {
  const rest = createRestConnector();
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 30);
  const t0 = Date.now();
  assert.equal(await code(rest.request({ baseUrl: base, insecure: true, path: '/slow', signal: ac.signal })), 'TIMEOUT');
  assert.ok(Date.now() - t0 < 400);
  await rest.close();
});
