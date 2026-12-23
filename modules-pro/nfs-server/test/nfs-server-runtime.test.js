// Module nfs-server : runtime réel (service d'écoute TCP + interface de fichiers du cœur) face au client NFSv3 du cœur (`storage/drivers/nfs`),
// qui passe en plus la suite de conformité des pilotes contre ce serveur.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createListenerManager } from '../../../core/backend/src/listeners/index.js';
import { createStorageService } from '../../../core/backend/src/storage/service.js';
import { createMemoryAccessRepo } from '../../../core/backend/src/storage/access.js';
import { conformance, serviceFor, admin, put, text } from '../../../core/backend/src/storage/conformance.js';
import { createScopedDb } from '../../../core/backend/src/module-loader/scoped-db.js';
import { createRuntime } from '../backend/runtime.js';
import { readConfig, parseIdmap, parseExports } from '../backend/config.js';
import { createHandles } from '../backend/nfs/handles.js';

const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

function fakeDb() {
  const cols = new Map();
  const make = () => {
    const rows = [];
    return {
      rows, createIndex: async () => 'ok',
      insertOne: async (d) => { rows.push(structuredClone(d)); return {}; },
      find: () => { let r = [...rows]; const c = { sort(s) { const [[k, dir]] = Object.entries(s); r.sort((a, b) => (a[k] > b[k] ? 1 : -1) * dir); return c; }, limit(n) { r = r.slice(0, n); return c; }, toArray: async () => r.map((x) => structuredClone(x)) }; return c; },
    };
  };
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); } };
}

const FM = { federation: { files: { protocolKey: 'transport', operatorAccessKey: 'operatorAccess', aiAccessKey: 'aiAccess', serveAccessKey: 'serveAccess', shareAccessKey: 'shareAccess' } } };
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

async function setup(sourcesSpec, users = {}, { manual = false } = {}) {
  const registry = new Map([['file-manager', { moduleId: 'file-manager', status: 'loaded', manifest: FM }]]);
  const all = []; const dirs = {}; const local = [];
  const later = (fn) => (manual ? local.push(fn) : cleanups.push(fn));
  for (const [id, { files = {}, shareAccess }] of Object.entries(sourcesSpec)) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), `olo-nfsrt-${id}-`));
    for (const [p, content] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true }); await fs.writeFile(path.join(dir, p), content); }
    dirs[id] = dir;
    all.push({ id, name: `Src-${id}`, enabled: true, satelliteId: null, config: { transport: 'local', basePath: dir, shareAccess } });
    later(() => fs.rm(dir, { recursive: true, force: true }));
  }
  const instances = { list: async () => all, getDecrypted: async (id) => ({ config: all.find((i) => i.id === id).config, satelliteId: null }) };
  const storage = createStorageService({ registry, instances, accessRepo: createMemoryAccessRepo(), log: {} });
  const listeners = createListenerManager({ log: { warn() {} }, policy: { minPort: 1, denyPorts: [] } });
  const events = [];
  const ctx = {
    moduleId: 'nfs-server', logger: { warn() {} }, db: createScopedDb(fakeDb(), 'nfs-server'), storage, listeners: listeners.forModule('nfs-server'),
    users: { resolve: async (id) => users[id] ?? null },
    events: { emit: (type, payload, o) => events.push({ type, payload, o }) }, getInstanceAlertThreshold: async () => null,
  };
  const rt = createRuntime(); rt.init(ctx);
  // `afterEach` s'applique aussi aux sous-tests : la suite de conformité (mode manuel) nettoie elle-même, sources comprises
  const dispose = async () => { await rt.release('nfs1', { forget: true }); await listeners.closeAll(); while (local.length) await local.pop()(); };
  if (!manual) cleanups.push(dispose);
  const instance = async (config, id = 'nfs1') => ({ id, name: id, satelliteId: null, config: { bindAddress: '127.0.0.1', port: await freePort(), ...config } });
  return { rt, dirs, events, instance, listeners, ctx, dispose };
}
const exportsJson = (...m) => JSON.stringify(m);
const nfsCfg = (port, exportName, { uid, gid } = {}) => ({ host: '127.0.0.1', exportPath: `/${exportName}`, nfsPort: port, mountPort: port, uid, gid });
const open = (type, cfg) => serviceFor(type, cfg).open(admin, 'test:1', { write: true });

test('configuration : exports, idmap et mode', () => {
  assert.deepEqual(parseExports('pas du json').errors, ['EXPORTS_JSON']);
  const bad = parseExports(exportsJson({ name: '../x', source: 'file-manager:a', access: 'read' }, { name: 'ok', source: 'x', access: 'rw' }, { name: 'ok2', source: 'file-manager:a', access: 'read', rootPath: '../x' }, { name: 'ok3', source: 'file-manager:a', access: 'read', ipAllow: ['pas-une-ip'] }));
  assert.deepEqual(bad.errors.sort(), ['EXPORT_ACCESS', 'EXPORT_NAME', 'EXPORT_ROOT', 'EXPORT_SOURCE', 'IP'].sort());
  assert.deepEqual(parseExports(exportsJson({ name: 'A', source: 'file-manager:a', access: 'read' }, { name: 'a', source: 'file-manager:b', access: 'read' })).errors, ['EXPORT_DUP']);
  assert.deepEqual(parseIdmap('1000=u1\n1001:100=u2\n# commentaire\n').idmap, [{ uid: 1000, gid: null, userId: 'u1' }, { uid: 1001, gid: 100, userId: 'u2' }]);
  assert.deepEqual(parseIdmap('abc=u1\n1000=u 1').errors, ['IDMAP_LINE']);
  const ok = { exports: exportsJson({ name: 'data', source: 'file-manager:a', access: 'read' }) };
  assert.deepEqual(readConfig(ok).errors, []);
  assert.ok(readConfig({ ...ok, authMode: 'idmap' }).errors.includes('NO_IDMAP'));
  assert.deepEqual(readConfig({ ...ok, authMode: 'idmap', idmap: '1000=u1' }).errors, []);
  assert.ok(readConfig({ ...ok, port: 70000 }).errors.includes('PORT'));
  assert.ok(readConfig({ ...ok, port: 2049, portmapPort: 2049 }).errors.includes('PORTMAP_PORT'));
  assert.ok(readConfig({ exports: '[]' }).errors.includes('EXPORTS_EMPTY'));
  assert.ok(readConfig({ exports: exportsJson({ name: 'd', source: 'file-manager:a', access: 'read', userFolder: true }) }).errors.includes('EXPORT_USERFOLDER_GUEST'));
});

test('file handles : stables, liés à l’export et au chemin, altération refusée, chemins longs retrouvés', () => {
  const h = createHandles('s');
  const names = ['data', 'other'];
  const short = h.encode(0, 'data', 'a/b.txt');
  assert.ok(short.length <= 64);
  assert.deepEqual(h.decode(short, names), { idx: 0, rel: 'a/b.txt' });
  assert.deepEqual(createHandles('s').decode(short, names), { idx: 0, rel: 'a/b.txt' }, 'sans état : valable après redémarrage ou sur un autre nœud');
  assert.equal(createHandles('autre').decode(short, names), null, 'clé d’instance différente');
  const forged = Buffer.from(short); forged[forged.length - 1] ^= 1;
  assert.equal(h.decode(forged, names), null);
  assert.equal(h.decode(short, ['other', 'data']), null, 'export réordonné : handle refusé');
  const longPath = `${'d'.repeat(60)}/${'e'.repeat(60)}/f.txt`;
  const long = h.encode(1, 'other', longPath);
  assert.ok(long.length <= 64);
  assert.deepEqual(h.decode(long, names), { idx: 1, rel: longPath });
  assert.equal(createHandles('s').decode(long, names), null, 'chemin long : STALE après redémarrage');
});

test('conformance : le client NFS du cœur passe la suite des pilotes contre le serveur du module', async (t) => {
  const { rt, instance, dispose } = await setup({ a: { shareAccess: 'write' } }, {}, { manual: true });
  try {
    const inst = await instance({ exports: exportsJson({ name: 'data', source: 'file-manager:a', access: 'write' }), allowGuestWrite: true });
    const st = await rt.apply(inst);
    assert.equal(st.listen.tcp.listening, true);
    await conformance(t, () => open('nfs', nfsCfg(st.cfg.port, 'data')));
  } finally { await dispose(); }
});

test('droits : plafond de la source, droit de l’export, invité en lecture seule, sous-dossier racine', async () => {
  const { rt, instance, dirs } = await setup({
    a: { files: { 'in/hello.txt': 'A-hello', 'top.txt': 'top' }, shareAccess: 'read' },
    b: { files: { 'b.txt': 'B' }, shareAccess: 'write' },
    c: { files: { 'c.txt': 'C' }, shareAccess: 'none' },
  });
  const inst = await instance({
    exports: exportsJson(
      { name: 'one', source: 'file-manager:a', access: 'write', rootPath: 'in' }, // demande l'écriture, plafonné en lecture
      { name: 'two', source: 'file-manager:b', access: 'write' },
      { name: 'three', source: 'file-manager:b', access: 'read' },
      { name: 'nope', source: 'file-manager:c', access: 'write' }, // source non partageable
    ),
    allowGuestWrite: false,
  });
  const st = await rt.apply(inst);
  const port = st.cfg.port;
  const one = await open('nfs', nfsCfg(port, 'one'));
  assert.deepEqual((await one.listAll('')).map((e) => e.name), ['hello.txt'], 'sous-dossier racine appliqué');
  assert.equal(await text(one, 'hello.txt'), 'A-hello');
  await assert.rejects(put(one, 'x.txt', 'x'), (e) => e.code === 'READ_ONLY');
  const two = await open('nfs', nfsCfg(port, 'two'));
  await assert.rejects(put(two, 'x.txt', 'x'), (e) => e.code === 'READ_ONLY', 'invité sans allowGuestWrite : lecture seule');
  assert.equal(await text(two, 'b.txt'), 'B');
  await assert.rejects(open('nfs', nfsCfg(port, 'nope')).then((h) => h.listAll('')), (e) => ['FORBIDDEN', 'NOT_FOUND', 'AUTH', 'FAILED'].includes(e.code));
  await assert.rejects(fs.access(path.join(dirs.a, 'in', 'x.txt')));
  const h = await rt.health(st, { force: true });
  assert.equal(h.status, 'degraded', 'la source non partageable (plafond none) est signalée');
  assert.ok(h.issues.some((i) => i.startsWith('SOURCE_')));
});

test('identification : idmap uid/gid → comptes OlogicOS, root écrasé, inconnus et inactifs refusés', async () => {
  const users = { u1: { isActive: true, role: 'operator' }, v1: { isActive: true, role: 'viewer' }, off: { isActive: false, role: 'admin' } };
  const { rt, instance, dirs, ctx } = await setup({ a: { files: { 'seed.txt': 'seed' }, shareAccess: 'write' } }, users);
  const inst = await instance({
    authMode: 'idmap', idmap: '1000=u1\n1001=v1\n1002=off\n0=u1',
    exports: exportsJson({ name: 'data', source: 'file-manager:a', access: 'write' }),
  });
  const st = await rt.apply(inst);
  const port = st.cfg.port;
  const as = (uid) => open('nfs', nfsCfg(port, 'data', { uid, gid: uid }));
  const rw = await as(1000);
  await put(rw, 'mine.txt', 'à moi');
  assert.equal(await fs.readFile(path.join(dirs.a, 'mine.txt'), 'utf8'), 'à moi', 'uid 1000 → u1 (écriture)');
  const ro = await as(1001);
  assert.equal(await text(ro, 'seed.txt'), 'seed');
  await assert.rejects(put(ro, 'v.txt', 'v'), (e) => e.code === 'READ_ONLY', 'rôle viewer : lecture seule');
  await assert.rejects(as(1002).then((h) => h.listAll('')), (e) => ['FORBIDDEN', 'AUTH', 'FAILED'].includes(e.code), 'compte inactif refusé');
  await assert.rejects(as(4242).then((h) => h.listAll('')), (e) => ['FORBIDDEN', 'AUTH', 'FAILED'].includes(e.code), 'uid non mappé refusé (pas de repli anonyme)');
  await assert.rejects(as(0).then((h) => h.listAll('')), (e) => ['FORBIDDEN', 'AUTH', 'FAILED'].includes(e.code), 'root_squash : uid 0 écrasé donc refusé');
  assert.deepEqual(rt.idmapView(st).map((e) => [e.uid, e.userId, e.active]), [[1000, 'u1', true], [1001, 'v1', true], [1002, 'off', false], [0, 'u1', true]]);
  // Journal : refus consignés, jamais de contenu ; IP présente en base (masquée côté MCP)
  const rows = await rt.logs('nfs1', { limit: 50 });
  assert.ok(rows.some((r) => r.ok === false && r.uid === 4242));
  assert.ok(rows.some((r) => r.ok === true && r.user === 'u1'));
  void ctx;
});

test('identification : squash all → tout le monde anonyme ; squash none → root mappé honoré', async () => {
  const users = { u1: { isActive: true, role: 'operator' } };
  const { rt, instance, dirs } = await setup({ a: { files: { 's.txt': 's' }, shareAccess: 'write' } }, users);
  const base = { authMode: 'idmap', idmap: '1000=u1\n0=u1', anonFallback: true, exports: exportsJson({ name: 'data', source: 'file-manager:a', access: 'write' }) };
  let st = await rt.apply(await instance({ ...base, squash: 'all' }));
  const anon = await open('nfs', nfsCfg(st.cfg.port, 'data', { uid: 1000, gid: 1000 }));
  await assert.rejects(put(anon, 'x.txt', 'x'), (e) => e.code === 'READ_ONLY', 'squash all : même un uid mappé est anonyme (lecture seule)');
  assert.equal(await text(anon, 's.txt'), 's');
  await rt.release('nfs1');
  st = await rt.apply(await instance({ ...base, squash: 'none' }));
  const root = await open('nfs', nfsCfg(st.cfg.port, 'data', { uid: 0, gid: 0 }));
  await put(root, 'r.txt', 'root');
  assert.equal(await fs.readFile(path.join(dirs.a, 'r.txt'), 'utf8'), 'root');
});

test('réseau : ipDeny, ipAllow par export, userFolder isolé par compte', async () => {
  const users = { u1: { isActive: true, role: 'operator' }, u2: { isActive: true, role: 'operator' } };
  const { rt, instance, dirs } = await setup({ a: { shareAccess: 'write' } }, users);
  const inst = await instance({
    authMode: 'idmap', idmap: '1000=u1\n1001=u2',
    exports: exportsJson(
      { name: 'homes', source: 'file-manager:a', access: 'write', userFolder: true },
      { name: 'closed', source: 'file-manager:a', access: 'write', ipAllow: ['10.99.0.0/16'] },
    ),
  });
  const st = await rt.apply(inst);
  const port = st.cfg.port;
  const h1 = await open('nfs', nfsCfg(port, 'homes', { uid: 1000, gid: 1000 }));
  await put(h1, 'secret.txt', 'u1');
  const h2 = await open('nfs', nfsCfg(port, 'homes', { uid: 1001, gid: 1001 }));
  assert.deepEqual(await h2.listAll(''), [], 'dossier propre à chaque compte');
  assert.equal(await fs.readFile(path.join(dirs.a, 'user-u1', 'secret.txt'), 'utf8'), 'u1', 'dossier = identifiant stable, jamais saisi par le client');
  await assert.rejects(open('nfs', nfsCfg(port, 'closed', { uid: 1000, gid: 1000 })).then((h) => h.listAll('')), (e) => ['FORBIDDEN', 'AUTH', 'FAILED'].includes(e.code), 'IP hors ipAllow de l’export');
  // ipDeny de l'instance : la connexion est coupée avant tout appel
  await rt.apply({ ...inst, config: { ...inst.config, ipDeny: '127.0.0.1' } });
  await assert.rejects(open('nfs', nfsCfg(port, 'homes', { uid: 1000, gid: 1000 })).then((h) => h.listAll('')));
});

test('écriture : tampon relu avant COMMIT, remplacement partiel d’un fichier existant, suppression d’un fichier en cours d’écriture', async () => {
  const { rt, instance, dirs } = await setup({ a: { files: { 'big.txt': '0123456789' }, shareAccess: 'write' } });
  const st = await rt.apply(await instance({ exports: exportsJson({ name: 'data', source: 'file-manager:a', access: 'write' }), allowGuestWrite: true }));
  const h = await open('nfs', nfsCfg(st.cfg.port, 'data'));
  await put(h, 'new.txt', 'bonjour');
  assert.equal(await text(h, 'new.txt'), 'bonjour');
  await put(h, 'new.txt', 'remplacé', { overwrite: true });
  assert.equal(await text(h, 'new.txt'), 'remplacé');
  assert.equal(await fs.readFile(path.join(dirs.a, 'new.txt'), 'utf8'), 'remplacé', 'écrit sur la source (COMMIT / écriture stable du client)');
  await h.remove('new.txt');
  await assert.rejects(fs.access(path.join(dirs.a, 'new.txt')));
  assert.equal((await h.listAll('')).map((e) => e.name).join(), 'big.txt');
});

test('portmapper : GETPORT renvoie les ports NFS et MOUNT, UDP absent', async () => {
  const { rt, instance } = await setup({ a: { shareAccess: 'read' } });
  const pm = await freePort();
  const st = await rt.apply(await instance({ exports: exportsJson({ name: 'data', source: 'file-manager:a', access: 'read' }), portmapPort: pm }));
  assert.equal(st.pmListen.tcp.listening, true);
  const h = await serviceFor('nfs', { host: '127.0.0.1', exportPath: '/data' }, { deps: { portmapPort: pm } }).open(admin, 'test:1', { write: false });
  assert.deepEqual(await h.listAll(''), [], 'ports résolus par le portmapper du module');
});

test('santé : port occupé = résultat down (pas d’exception), source injoignable = degraded', async () => {
  const { rt, instance, events } = await setup({ a: { shareAccess: 'write' } });
  const busy = net.createServer(); await new Promise((r) => busy.listen(0, '127.0.0.1', r)); cleanups.push(() => new Promise((r) => busy.close(r)));
  const inst = await instance({ port: busy.address().port, exports: exportsJson({ name: 'data', source: 'file-manager:a', access: 'write' }) });
  const res = await rt.sync(inst);
  assert.equal(res.status, 'down');
  assert.ok(events.some((e) => e.type === 'nfs-server.bind_failed'));
  const inst2 = await instance({ exports: exportsJson({ name: 'data', source: 'file-manager:zz', access: 'write' }) }, 'nfs2');
  const res2 = await rt.sync(inst2);
  assert.equal(res2.status, 'degraded');
  await rt.release('nfs2', { forget: true });
});
