import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDockerConnector, assertSocketPath, createDemuxer, mapError } from './docker.js';

const frame = (type, text) => { const b = Buffer.from(text); const h = Buffer.alloc(8); h[0] = type; h.writeUInt32BE(b.length, 4); return Buffer.concat([h, b]); };

function fakeDocker(over = {}) {
  const calls = [];
  const d = {
    calls,
    ping: async () => 'OK', info: async () => ({ NCPU: 4 }), version: async () => ({ Version: '27.0.0' }),
    listContainers: async (o) => { calls.push(['list', o]); return []; },
    getContainer: (id) => ({
      inspect: async () => ({ Config: { Tty: false } }),
      start: async () => { calls.push(['start', id]); if (over.notModified) throw Object.assign(new Error('already'), { statusCode: 304 }); },
      logs: async () => Buffer.concat([frame(1, '2026-01-01T00:00:00Z hello\nsec'), frame(1, 'ond\n'), frame(2, 'err\n')]),
    }),
    pruneImages: async (o) => { calls.push(['pruneImages', o]); return { SpaceReclaimed: 1 }; },
  };
  return d;
}
const mk = (over) => { const docs = []; const c = createDockerConnector({ dockerFactory: () => { const d = fakeDocker(over); docs.push(d); return d; }, idleMs: 20 }); return { c, docs }; };
const sock = { connectionType: 'local-socket', socketPath: '/var/run/docker.sock' };

test('socketPath : liste blanche, chemin absolu sans ..', () => {
  assert.equal(assertSocketPath('/var/run/docker.sock'), '/var/run/docker.sock');
  assert.equal(assertSocketPath('/run/user/1000/docker.sock'), '/run/user/1000/docker.sock');
  for (const bad of ['docker.sock', '/var/run/../etc/passwd', '/etc/passwd', '/var/run/docker.sock\0', 42, '/tmp/x.sock']) assert.throws(() => assertSocketPath(bad), { code: 'INVALID_TARGET' }, String(bad));
  assert.equal(assertSocketPath('/srv/d.sock', ['/srv/d.sock']), '/srv/d.sock');
});

test('validation de cible', async () => {
  const { c } = mk();
  for (const t of [null, { connectionType: 'x' }, { connectionType: 'ssh', host: 'h', username: 'u' }, { connectionType: 'ssh', host: 'bad host!', username: 'u', password: 'p' },
    { connectionType: 'tcp-proxy', host: 'h', port: 70000 }, { connectionType: 'local-socket', socketPath: '/etc/passwd' }]) {
    assert.throws(() => c.client(t), { code: 'INVALID_TARGET' }, JSON.stringify(t));
  }
  await c.close();
});

test('client : méthodes, id invalide refusé, 304 = succès sans effet', async () => {
  const { c } = mk();
  const cl = c.client(sock);
  assert.equal(await cl.ping(), true);
  assert.equal((await cl.version()).Version, '27.0.0');
  await assert.rejects(() => cl.start('../x'), { code: 'INVALID_TARGET' });
  assert.deepEqual(await cl.start('abc'), { ok: true, notModified: false });
  await c.close();
  const n = mk({ notModified: true });
  assert.deepEqual(await n.c.client(sock).start('abc'), { ok: true, notModified: true });
  await n.c.close();
});

test('pool : même cible = même client ; fermeture après inactivité', async () => {
  const { c, docs } = mk();
  await c.client(sock).ping(); await c.client(sock).ping();
  assert.equal(docs.length, 2); // docker + streamDocker, une seule fois
  assert.equal(c.stats().clients, 1);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(c.stats().clients, 0);
  await c.close();
  assert.throws(() => c.client(sock), { code: 'CLOSED' });
});

test('logs : démultiplexage stdout/stderr et lignes coupées', async () => {
  const { c } = mk();
  const r = await c.client(sock).logs('abc', { tail: 10 });
  assert.deepEqual(r.lines.map((l) => [l.stream, l.text]), [['stdout', '2026-01-01T00:00:00Z hello'], ['stdout', 'second'], ['stderr', 'err']]);
  await c.close();
});

test('demuxer : trame coupée entre deux chunks, flux brut toléré', () => {
  const out = []; const push = createDemuxer((s, b) => out.push([s, b.toString()]));
  const f = frame(1, 'abcdef'); push(f.subarray(0, 5)); push(f.subarray(5, 11)); push(f.subarray(11));
  assert.deepEqual(out, [['stdout', 'abcdef']]);
  const raw = []; createDemuxer((s, b) => raw.push(b.toString()))(Buffer.from('plain text line\n'));
  assert.deepEqual(raw, ['plain text line\n']);
});

test('prune images : filtre dangling selon `all`', async () => {
  const { c, docs } = mk();
  await c.client(sock).pruneImages();
  await c.client(sock).pruneImages({ all: true });
  assert.deepEqual(docs.flatMap((d) => d.calls).map((x) => x[1].filters.dangling), [['true'], ['false']]);
  await c.close();
});

test('erreurs : codes génériques, aucun secret ni message brut', () => {
  assert.equal(mapError(Object.assign(new Error('no such container secret-xyz'), { statusCode: 404 })).code, 'NOT_FOUND');
  assert.equal(mapError(Object.assign(new Error('x'), { statusCode: 409 })).code, 'CONFLICT');
  assert.equal(mapError(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })).code, 'CONNECT');
  assert.equal(mapError(new Error('All configured authentication methods failed')).code, 'AUTH');
  assert.equal(mapError(Object.assign(new Error('x'), { hostMismatch: true })).code, 'HOST_KEY');
  assert.equal(mapError(new Error('self signed certificate')).code, 'TLS');
  const e = mapError(Object.assign(new Error('no such container secret-xyz'), { statusCode: 404 }));
  assert.ok(!e.message.includes('secret-xyz'));
});

// ── Transport SSH réel (ssh2 côté serveur) : clé privée EN MÉMOIRE, empreinte épinglée, HTTP sur `docker system dial-stdio` ──
import http from 'node:http';
import { createHash } from 'node:crypto';
import ssh2 from 'ssh2';
import { ed25519KeyPair } from '../test-ssh-keys.js';
const { Server, utils } = ssh2;

async function sshDockerServer() {
  const host = ed25519KeyPair();
  const user = ed25519KeyPair();
  const parsedPub = utils.parseKey(user.public);
  const api = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.endsWith('/_ping')) { res.setHeader('content-type', 'text/plain'); return res.end('OK'); }
    if (req.url.includes('/containers/json')) return res.end(JSON.stringify([{ Id: 'x'.repeat(64), Names: ['/web'], State: 'running' }]));
    res.statusCode = 404; res.end(JSON.stringify({ message: 'no such' }));
  });
  const commands = [];
  const srv = new Server({ hostKeys: [host.private] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'publickey' && ctx.key.algo === parsedPub.type && Buffer.compare(ctx.key.data, parsedPub.getPublicSSH()) === 0) {
        if (ctx.signature && !parsedPub.verify(ctx.blob, ctx.signature, ctx.hashAlgo)) return ctx.reject();
        return ctx.accept();
      }
      ctx.reject(['publickey']);
    });
    client.on('ready', () => client.on('session', (accept) => accept().on('exec', (acceptExec, _r, info) => {
      commands.push(info.command);
      const stream = acceptExec();
      for (const m of ['setTimeout', 'setNoDelay', 'setKeepAlive', 'ref', 'unref']) stream[m] = () => stream;
      api.emit('connection', stream);
    })));
    client.on('error', () => {});
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const hostFp = createHash('sha256').update(utils.parseKey(host.public).getPublicSSH()).digest('hex');
  return { port: srv.address().port, userKey: user.private, hostFp, commands, close: () => new Promise((r) => { srv.close(() => r()); api.close(); }) };
}

test('SSH réel : dial-stdio, clé privée en mémoire, clé d\'hôte épinglée, erreurs classées', async () => {
  const s = await sshDockerServer();
  const c = createDockerConnector({ connectTimeoutMs: 3000, requestTimeoutMs: 5000, idleMs: 50 });
  try {
    const t = { connectionType: 'ssh', host: '127.0.0.1', port: s.port, username: 'root', privateKey: s.userKey, hostKeySha256: s.hostFp };
    const d = c.client(t);
    assert.equal(await d.ping(), true);
    assert.deepEqual((await d.listContainers()).map((x) => x.Names[0]), ['/web']);
    assert.ok(s.commands.length >= 2 && s.commands.every((x) => x === 'docker system dial-stdio'));
    await assert.rejects(d.inspect('missing'), { code: 'NOT_FOUND' });
    // empreinte différente : refus avant authentification
    await assert.rejects(c.client({ ...t, hostKeySha256: 'ab'.repeat(32) }).ping(), { code: 'HOST_KEY' });
    // clé utilisateur inconnue : AUTH, sans fuite de la clé dans le message
    const bad = ed25519KeyPair().private;
    const err = await c.client({ ...t, privateKey: bad }).ping().catch((e) => e);
    assert.equal(err.code, 'AUTH'); assert.ok(!String(err.message).includes('PRIVATE KEY'));
  } finally { await c.close(); await s.close(); }
});

test('buildImage : utilise le client sans délai d\'inactivité, dépôt https .git#réf uniquement, erreur de build = BUILD', async () => {
  const built = [];
  const { c, docs } = mk({});
  const cl = c.client(sock);
  // docs[0] = client à délai (API classique), docs[1] = client de flux (sans délai)
  const mkBuild = (d, out) => { d.modem = { followProgress: (_s, done, onEv) => { out.forEach((o) => onEv(o)); done(null, out); } }; d.buildImage = (ctx, opts, cb) => { built.push({ d, opts }); cb(null, {}); }; };
  mkBuild(docs[0], []); mkBuild(docs[1], [{ stream: 'Step 20/25 : RUN chown -R ologicos:ologicos /app\n' }]);
  const seen = [];
  await cl.buildImage({ remote: 'https://github.com/Ordi-Logic/OlogicOS.git#v0.10.0', tag: 'ologicos-satellite:v0.10.0', onProgress: (l) => seen.push(l) });
  assert.equal(built.length, 1); assert.strictEqual(built[0].d, docs[1]);
  assert.match(seen[0], /Step 20/);
  await assert.rejects(cl.buildImage({ remote: 'http://x/y.git#main', tag: 'a:b' }), (e) => e.code === 'INVALID_TARGET');
  mkBuild(docs[1], [{ error: 'boom' }]);
  await assert.rejects(cl.buildImage({ remote: 'https://github.com/Ordi-Logic/OlogicOS.git#main', tag: 'a:b' }), (e) => e.code === 'BUILD');
  await c.close();
});

test('buildImage : un build muet dépasse le plafond → flux détruit, erreur BUILD (abortSignal ne coupe pas une réponse en flux)', async () => {
  const docs = [];
  const c = createDockerConnector({ buildMaxMs: 30, idleMs: 20, dockerFactory: () => { const d = fakeDocker({}); docs.push(d); return d; } });
  const cl = c.client(sock);
  let destroyed = false; let fail;
  const stream = { destroy: (e) => { destroyed = true; fail(e); } };
  for (const d of docs) {
    d.modem = { followProgress: (_s, done) => { fail = (e) => done(e, []); } };
    d.buildImage = (_c, _o, cb) => cb(null, stream);
  }
  await assert.rejects(cl.buildImage({ remote: 'https://github.com/Ordi-Logic/OlogicOS.git#main', tag: 'a:b' }), (e) => e.code === 'BUILD');
  assert.ok(destroyed);
  await c.close();
});

test('swarm : appels transmis avec version en query et spec en corps ; identifiants validés ; logs de service démultiplexés', async () => {
  const calls = [];
  const rec = (n) => async (...a) => { calls.push([n, ...a]); return { ID: 'x' }; };
  const { c } = mk({});
  const make = () => ({
    ...fakeDocker({}), swarmInit: rec('swarmInit'), swarmJoin: rec('swarmJoin'), swarmLeave: rec('swarmLeave'), swarmUpdate: rec('swarmUpdate'), swarmInspect: rec('swarmInspect'), listNodes: rec('listNodes'),
    getNode: (id) => ({ update: rec(`node.update:${id}`), remove: rec(`node.remove:${id}`), inspect: rec('node.inspect') }),
    getService: (id) => ({ update: rec(`service.update:${id}`), remove: rec(`service.remove:${id}`), inspect: rec('service.inspect'), logs: async () => Buffer.concat([frame(1, 'a\nb\n'), frame(2, 'e\n')]) }),
    listTasks: rec('listTasks'), createService: async (s) => { calls.push(['createService', s]); return { id: 'svc1', Warnings: [] }; },
  });
  const cc = createDockerConnector({ dockerFactory: make, idleMs: 20 });
  const cl = cc.client(sock);
  await cl.swarmLeave({ force: true });
  await cl.updateNode('node1', 7, { Role: 'worker' });
  await cl.updateService('svc1', 3, { Name: 'web' }, { rollback: true });
  await cl.swarmUpdate({ version: 4, spec: { a: 1 }, rotateWorkerToken: true });
  await cl.listTasks({ service: 'svc1' });
  assert.deepEqual(calls.find((x) => x[0] === 'swarmLeave')[1], { force: true });
  assert.deepEqual(calls.find((x) => x[0] === 'node.update:node1')[1], { _query: { version: 7 }, _body: { Role: 'worker' } });
  assert.deepEqual(calls.find((x) => x[0] === 'service.update:svc1')[1], { _query: { version: 3, rollback: 'previous' }, _body: { Name: 'web' } });
  assert.deepEqual(calls.find((x) => x[0] === 'swarmUpdate')[1], { _query: { version: 4, rotateWorkerToken: true, rotateManagerToken: false }, _body: { a: 1 } });
  assert.deepEqual(calls.find((x) => x[0] === 'listTasks')[1], { filters: { service: ['svc1'] } });
  assert.deepEqual(await cl.createService({ Name: 'web' }), { id: 'svc1', warnings: [] });
  const logs = await cl.serviceLogs('svc1', { tail: 10 });
  assert.deepEqual(logs.lines, [{ stream: 'stdout', text: 'a' }, { stream: 'stdout', text: 'b' }, { stream: 'stderr', text: 'e' }]);
  await assert.rejects(() => cl.updateNode('bad id;', 1, {}), { code: 'INVALID_TARGET' });
  await assert.rejects(() => cl.serviceLogs('../x'), { code: 'INVALID_TARGET' });
  await cc.close(); await c.close();
});

/** Démon HTTP réel : `_ping` immédiat, le reste après `delayMs` (null : jamais). */
async function slowDaemon(delayMs) {
  const seen = [];
  const srv = http.createServer((q, r) => {
    seen.push(decodeURIComponent(q.url));
    if (q.url.endsWith('/_ping')) return r.end('OK');
    if (delayMs === null) return undefined;
    return setTimeout(() => { r.setHeader('content-type', 'application/json'); r.end('{"ImagesDeleted":[{}],"SpaceReclaimed":9}'); }, delayMs);
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const target = { connectionType: 'tcp-proxy', host: '127.0.0.1', port: srv.address().port };
  return { seen, target, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('opération longue : la réponse peut dépasser connectTimeoutMs', async () => {
  const d = await slowDaemon(600);
  const c = createDockerConnector({ connectTimeoutMs: 200 });
  try {
    assert.equal((await c.client(d.target).pruneImages({ all: true, olderThanHours: 168 })).SpaceReclaimed, 9);
    const url = d.seen.find((u) => u.includes('/images/prune'));
    assert.ok(url.includes('"until":["168h"]') && url.includes('"dangling":["false"]'), url);
  } finally { await c.close(); d.close(); }
});

test('opération longue : sans réponse = TIMEOUT ; hôte fermé = CONNECT sans attendre', async () => {
  const d = await slowDaemon(null);
  const c = createDockerConnector({ connectTimeoutMs: 200, longTimeoutMs: 400 });
  try {
    await assert.rejects(c.client(d.target).pruneImages(), { code: 'TIMEOUT' });
  } finally { await c.close(); d.close(); }
  const down = createDockerConnector({ connectTimeoutMs: 200 }); // longTimeoutMs par défaut : 10 min
  const t0 = Date.now();
  await assert.rejects(down.client(d.target).pruneImages(), { code: 'CONNECT' });
  assert.ok(Date.now() - t0 < 2000);
  await down.close();
});
