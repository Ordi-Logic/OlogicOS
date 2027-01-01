import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { levelFor, createMemoryAccessRepo } from './access.js';
import { createStorageService, transfer } from './service.js';
import { serviceFor, admin, text, put } from './conformance.js';

test('droits : matrice appelant × politique', () => {
  const p = { operator: 'write', ai: 'read' };
  const rows = [
    [{ role: 'admin' }, p, 'write'], [{ role: 'operator' }, p, 'write'], [{ role: 'viewer' }, p, 'none'], [{}, p, 'none'], [null, p, 'none'],
    [{ role: 'operator' }, {}, 'none'], [{ role: 'admin' }, {}, 'write'],
    [{ role: 'admin', ai: true }, p, 'read'], [{ role: 'admin', ai: true }, {}, 'none'],
    [{ role: 'operator', ai: true }, { operator: 'none', ai: 'write' }, 'none'],
    [{ role: 'operator', ai: true }, { operator: 'read', ai: 'write' }, 'read'],
    [{ role: 'viewer', ai: true }, { operator: 'write', ai: 'write' }, 'none'],
    [{ role: null, ai: true }, { operator: 'none', ai: 'write' }, 'write'],
    [{ role: null, ai: true }, { ai: 'root' }, 'none'],
  ];
  for (const [caller, policy, expected] of rows) assert.equal(levelFor(caller, policy), expected, JSON.stringify([caller, policy]));
});

test('sources : visibilité, droit de lecture seule, source fermée indiscernable d’une absente', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olo-storage-'));
  try {
    const svc = serviceFor('local', { basePath: dir }, { policy: { operatorAccess: 'read', aiAccess: 'none' } });
    assert.deepEqual(await svc.list({ role: 'operator' }), [{ ref: 'test:1', kind: 'module', name: 'Test', type: 'local', access: 'read' }]);
    assert.deepEqual(await svc.list({ role: 'viewer' }), []);
    assert.deepEqual(await svc.list({ role: 'admin', ai: true }), []);
    await assert.rejects(svc.open({ role: 'admin', ai: true }, 'test:1'), (e) => e.code === 'NOT_FOUND');
    await assert.rejects(svc.open(admin, 'test:999'), (e) => e.code === 'NOT_FOUND');
    await assert.rejects(svc.open({ role: 'operator' }, 'test:1', { write: true }), (e) => e.code === 'READ_ONLY');
    const h = await svc.open({ role: 'operator' }, 'test:1');
    for (const op of [() => put(h, 'x', 'x'), () => h.mkdir('x'), () => h.rename('a', 'b'), () => h.remove('a')]) await assert.rejects(op(), (e) => e.code === 'READ_ONLY');
    assert.deepEqual(await fs.readdir(dir), []);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('sources : connecteurs système et machines SSH, politique en dépôt', async () => {
  const repo = createMemoryAccessRepo();
  const integrations = {
    options: async () => [{ id: 'nas', name: 'NAS', driver: 'local-fs', enabled: true }, { id: 'off', name: 'Off', driver: 's3', enabled: false }],
    getDecrypted: async () => ({ config: {} }),
  };
  const ssh = { list: async () => [{ sourceInstanceId: 'a', name: 'web', osType: 'linux' }, { sourceInstanceId: 'b', name: 'switch', osType: 'cisco-ios' }] };
  const svc = createStorageService({ registry: new Map(), instances: {}, integrations, ssh, accessRepo: repo, log: {} });
  assert.deepEqual((await svc.list(admin)).map((s) => s.ref).sort(), ['ssh:a', 'system:nas']);
  assert.deepEqual(await svc.list({ role: 'operator' }), []);
  await svc.setPolicy('ssh:a', { operator: 'read', ai: 'none' });
  assert.deepEqual((await svc.list({ role: 'operator' })).map((s) => [s.ref, s.access]), [['ssh:a', 'read']]);
  await assert.rejects(svc.setPolicy('ssh:b', { operator: 'read', ai: 'none' }), (e) => e.code === 'NOT_FOUND');
  await assert.rejects(svc.setPolicy('ssh:a', { operator: 'root', ai: 'none' }), (e) => e.code === 'INVALID_INPUT');
});

async function pair(fn) {
  const [a, b] = await Promise.all([0, 1].map(() => fs.mkdtemp(path.join(os.tmpdir(), 'olo-storage-'))));
  const open = async (dir, ref) => ({ ...(await serviceFor('local', { basePath: dir }).open(admin, 'test:1', { write: true })), ref });
  try { await fn(await open(a, 'A'), await open(b, 'B')); } finally { await Promise.all([a, b].map((d) => fs.rm(d, { recursive: true, force: true }))); }
}
const names = async (h) => { const out = []; for await (const e of h.walk('')) out.push(e.path); return out.sort(); };
const seed = async (h) => { await h.mkdir('d'); await h.mkdir('d/sub'); await put(h, 'd/1.txt', 'un'); await put(h, 'd/sub/2.txt', 'deux'); };

test('transfert : copie d’un dossier avec progression', () => pair(async (a, b) => {
  await seed(a);
  let last;
  const r = await transfer(a, 'd', b, 'd', { onProgress: (p) => { last = p; } });
  assert.deepEqual(r, { files: 2, skipped: 0, bytes: 6, path: 'd' });
  assert.deepEqual(last, { files: 2, totalFiles: 2, bytes: 6, totalBytes: 6 });
  assert.deepEqual(await names(b), ['d', 'd/1.txt', 'd/sub', 'd/sub/2.txt']);
  assert.deepEqual(await names(a), await names(b));
}));

test('transfert : déplacement entre stockages', () => pair(async (a, b) => {
  await seed(a);
  await transfer(a, 'd', b, 'd', { move: true });
  assert.deepEqual(await names(a), []);
  assert.equal(await text(b, 'd/sub/2.txt'), 'deux');
}));

test('transfert : conflits error / skip / overwrite / rename', () => pair(async (a, b) => {
  await put(a, 'f.txt', 'source'); await put(b, 'f.txt', 'destination');
  await assert.rejects(transfer(a, 'f.txt', b, 'f.txt'), (e) => e.code === 'EXISTS');
  assert.equal((await transfer(a, 'f.txt', b, 'f.txt', { conflict: 'skip' })).skipped, 1);
  assert.equal(await text(b, 'f.txt'), 'destination');
  assert.equal((await transfer(a, 'f.txt', b, 'f.txt', { conflict: 'rename' })).path, 'f (1).txt');
  await transfer(a, 'f.txt', b, 'f.txt', { conflict: 'overwrite' });
  assert.equal(await text(b, 'f.txt'), 'source');
}));

test('transfert : un fichier ignoré lors d’un déplacement reste à la source', () => pair(async (a, b) => {
  await seed(a);
  await b.mkdir('d'); await put(b, 'd/1.txt', 'déjà là');
  const r = await transfer(a, 'd', b, 'd', { move: true, conflict: 'skip' });
  assert.equal(r.skipped, 1);
  assert.deepEqual(await names(a), ['d', 'd/1.txt']);
  assert.equal(await text(a, 'd/1.txt'), 'un');
}));

test('transfert : échec en cours de déplacement, la source survit entière', () => pair(async (a, b) => {
  await seed(a);
  let n = 0;
  const flaky = { ...b, write: (...args) => (++n === 2 ? Promise.reject(Object.assign(new Error('CONNECT'), { code: 'CONNECT' })) : b.write(...args)) };
  await assert.rejects(transfer(a, 'd', flaky, 'd', { move: true }), (e) => e.code === 'CONNECT');
  assert.deepEqual(await names(a), ['d', 'd/1.txt', 'd/sub', 'd/sub/2.txt']);
}));

test('transfert : taille différente à destination, la source n’est pas effacée', () => pair(async (a, b) => {
  await put(a, 'f.txt', 'contenu');
  const lying = { ...b, stat: async (p) => ({ ...(await b.stat(p)), size: 3 }) };
  await assert.rejects(transfer(a, 'f.txt', lying, 'f.txt', { move: true }), (e) => e.code === 'FAILED');
  assert.equal(await text(a, 'f.txt'), 'contenu');
}));

test('transfert : lecture interrompue à la source', () => pair(async (a, b) => {
  await put(a, 'f.txt', 'contenu');
  const broken = { ...a, read: async () => ({ size: 7, stream: new Readable({ read() { this.destroy(Object.assign(new Error('x'), { code: 'ECONNRESET' })); } }) }) };
  await assert.rejects(transfer(broken, 'f.txt', b, 'f.txt', { move: true }), (e) => e.code === 'CONNECT');
  assert.equal(await text(a, 'f.txt'), 'contenu');
  assert.deepEqual(await names(b), []);
}));

test('transfert : annulation', () => pair(async (a, b) => {
  await seed(a);
  const ac = new AbortController();
  const p = transfer(a, 'd', b, 'd', { move: true, signal: ac.signal, onProgress: (s) => { if (s.files === 1) ac.abort(); } });
  await assert.rejects(p, (e) => e.code === 'ABORTED');
  assert.deepEqual(await names(a), ['d', 'd/1.txt', 'd/sub', 'd/sub/2.txt']);
}));

test('transfert : même stockage (renommage natif, copie dans soi-même refusée)', () => pair(async (a) => {
  await seed(a);
  await assert.rejects(transfer(a, 'd', a, 'd/sub/d'), (e) => e.code === 'INVALID_INPUT');
  await assert.rejects(transfer(a, 'd', a, 'd', { conflict: 'overwrite', move: true }), (e) => e.code === 'INVALID_INPUT');
  await transfer(a, 'd', a, 'moved', { move: true });
  assert.deepEqual(await names(a), ['moved', 'moved/1.txt', 'moved/sub', 'moved/sub/2.txt']);
}));

test('publication (serve) : lecture seule, opt-in par source, jamais pour les autres appelants par défaut', () => {
  const rows = [
    [{ serve: true }, { serve: 'read' }, 'read'], [{ serve: true }, {}, 'none'], [{ serve: true }, { serve: 'write' }, 'none'],
    [{ serve: true }, { operator: 'write', ai: 'write' }, 'none'], [{ serve: true, role: 'admin' }, {}, 'none'],
    [{ role: 'admin' }, { serve: 'read' }, 'write'], [{ role: 'operator' }, { serve: 'read' }, 'none'], [{ role: null, ai: true }, { serve: 'read' }, 'none'],
  ];
  for (const [caller, policy, expected] of rows) assert.equal(levelFor(caller, policy), expected, JSON.stringify([caller, policy]));
});

test('publication : un site ne voit que les sources de son nœud (maître / satellite)', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olo-storage-'));
  try {
    const manifest = { federation: { files: { protocolKey: 'protocol', operatorAccessKey: 'operatorAccess', aiAccessKey: 'aiAccess', serveAccessKey: 'serveAccess' } } };
    const registry = new Map([['test', { moduleId: 'test', status: 'loaded', manifest }]]);
    const mk = (id, satelliteId, serveAccess) => ({ id, name: `S${id}`, enabled: true, satelliteId, config: { protocol: 'local', basePath: dir, serveAccess } });
    const all = [mk('m', null, 'read'), mk('m2', null, 'none'), mk('sat', 'sat-1', 'read'), mk('sat2', 'sat-2', 'read')];
    const instances = { list: async () => all, getDecrypted: async (id) => ({ config: all.find((i) => i.id === id).config, satelliteId: all.find((i) => i.id === id).satelliteId }) };
    const svc = createStorageService({ registry, instances, accessRepo: createMemoryAccessRepo(), log: {} });
    assert.deepEqual((await svc.list({ serve: true, node: null })).map((s) => s.ref), ['test:m']);
    assert.deepEqual((await svc.list({ serve: true, node: 'sat-1' })).map((s) => s.ref), ['test:sat']);
    await assert.rejects(svc.open({ serve: true, node: null }, 'test:sat'), (e) => e.code === 'NOT_FOUND');
    await assert.rejects(svc.open({ serve: true, node: 'sat-1' }, 'test:m'), (e) => e.code === 'NOT_FOUND');
    await assert.rejects(svc.open({ serve: true, node: null }, 'test:m2'), (e) => e.code === 'NOT_FOUND', 'non publiable');
    const h = await svc.open({ serve: true, node: null }, 'test:m');
    assert.equal(h.access, 'read');
    await assert.rejects(h.mkdir('x'), (e) => e.code === 'READ_ONLY');
    // les humains voient toujours tout, quel que soit le nœud
    assert.equal((await svc.list({ role: 'admin' })).length, 4);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('publication : politique des connecteurs système et SSH (serve, maître uniquement)', async () => {
  const repo = createMemoryAccessRepo();
  const integrations = { options: async () => [{ id: 'nas', name: 'NAS', driver: 'local-fs', enabled: true }], getDecrypted: async () => ({ config: {} }) };
  const svc = createStorageService({ registry: new Map(), instances: {}, integrations, accessRepo: repo, log: {} });
  assert.deepEqual(await svc.list({ serve: true, node: null }), []);
  const r = await svc.setPolicy('system:nas', { operator: 'none', ai: 'none', serve: 'read' });
  assert.equal(r.serve, 'read');
  assert.deepEqual((await svc.list({ serve: true, node: null })).map((s) => s.ref), ['system:nas']);
  assert.deepEqual(await svc.list({ serve: true, node: 'sat-1' }), [], 'un satellite n’utilise pas les connecteurs du maître');
  assert.equal((await svc.policies())[0].serve, 'read');
  await svc.setPolicy('system:nas', { operator: 'read', ai: 'none' }); // serve conservé quand omis
  assert.equal((await svc.policies())[0].serve, 'read');
  await assert.rejects(svc.setPolicy('system:nas', { operator: 'none', ai: 'none', serve: 'write' }), (e) => e.code === 'INVALID_INPUT');
});

test('read avec plage : natif (local) et repli générique (pilote sans range)', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olo-storage-'));
  try {
    await fs.writeFile(path.join(dir, 'f.txt'), '0123456789');
    const h = await serviceFor('local', { basePath: dir }).open(admin, 'test:1');
    const read = async (range) => { const { stream } = await h.read('f.txt', { range }); const c = []; for await (const b of stream) c.push(b); return Buffer.concat(c).toString(); };
    assert.equal(await read({ start: 2, end: 5 }), '2345');
    assert.equal(await read({ start: 8, end: 100 }), '89');
    // repli : même résultat via un pilote qui n'annonce pas `range`
    const loaders = { local: async () => ({ create: async (cfg) => { const d = await (await import('./drivers/local.js')).create(cfg, {}); return { ...d, capabilities: { ...d.capabilities, range: false }, read: (p) => d.read(p) }; } }) };
    const registry = new Map([['test', { moduleId: 'test', status: 'loaded', manifest: { federation: { files: { protocolKey: 'protocol', operatorAccessKey: 'o', aiAccessKey: 'a' } } } }]]);
    const instances = { list: async () => [{ id: '1', name: 'T', enabled: true, config: { protocol: 'local' } }], getDecrypted: async () => ({ config: { protocol: 'local', basePath: dir } }) };
    const g = await createStorageService({ registry, instances, accessRepo: createMemoryAccessRepo(), loaders, log: {} }).open(admin, 'test:1');
    const { stream } = await g.read('f.txt', { range: { start: 3, end: 6 } }); const c = []; for await (const b of stream) c.push(b);
    assert.equal(Buffer.concat(c).toString(), '3456');
    await assert.rejects(h.read('f.txt', { range: { start: 5, end: 2 } }), (e) => e.code === 'INVALID_INPUT');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('publication multi-nœuds : une source déclarée sur plusieurs nœuds est publiable depuis chacun, et lue localement par le maître', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olo-storage-'));
  try {
    const manifest = { federation: { files: { protocolKey: 'protocol', operatorAccessKey: 'operatorAccess', aiAccessKey: 'aiAccess', serveAccessKey: 'serveAccess' } } };
    const registry = new Map([['test', { moduleId: 'test', status: 'loaded', manifest }]]);
    // Source répliquée sur le maître et deux satellites ; satelliteId = nœud de référence (ici un satellite).
    const all = [{ id: 'r', name: 'Rep', enabled: true, satelliteId: 'sat-1', placement: { mode: 'replicated', nodes: [null, 'sat-1', 'sat-2'] }, config: { protocol: 'local', basePath: dir, serveAccess: 'read' } },
      { id: 'o', name: 'Seul', enabled: true, satelliteId: 'sat-3', config: { protocol: 'local', basePath: dir, serveAccess: 'read' } }];
    const instances = { list: async () => all, getDecrypted: async (id) => ({ config: all.find((i) => i.id === id).config, satelliteId: all.find((i) => i.id === id).satelliteId }) };
    const svc = createStorageService({ registry, instances, accessRepo: createMemoryAccessRepo(), log: {} });
    for (const node of [null, 'sat-1', 'sat-2']) assert.deepEqual((await svc.list({ serve: true, node })).map((s) => s.ref), ['test:r'], String(node));
    assert.deepEqual((await svc.list({ serve: true, node: 'sat-3' })).map((s) => s.ref), ['test:o']);
    assert.deepEqual((await svc.serveSources('sat-2')).map((s) => s.ref), ['test:r']);
    assert.equal((await svc.serveResolve('sat-2', 'test:r')).config.basePath, dir);
    await assert.rejects(svc.serveResolve('sat-3', 'test:r'), (e) => e.code === 'NOT_FOUND');
    // Le maître lit la source localement (jamais de relais vers le satellite de référence).
    const h = await svc.open({ serve: true, node: null }, 'test:r');
    assert.equal(h.access, 'read');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('levelFor : appelant « share » = plafond de la source ; « serve » reste en lecture seule', async () => {
  const { levelFor } = await import('./access.js');
  assert.equal(levelFor({ share: true }, { share: 'write' }), 'write');
  assert.equal(levelFor({ share: true }, { share: 'read', operator: 'write' }), 'read');
  assert.equal(levelFor({ share: true }, {}), 'none');
  assert.equal(levelFor({ share: true }, { share: 'admin' }), 'none');
  assert.equal(levelFor({ serve: true }, { share: 'write', serve: 'read' }), 'read');
  assert.equal(levelFor({ role: 'admin' }, { share: 'none' }), 'write');
});

test('partage : chaque source n’est accessible qu’aux modules serveurs choisis (absent = tous, vide = aucun)', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olo-storage-'));
  try {
    const manifest = { federation: { files: { protocolKey: 'protocol', operatorAccessKey: 'operatorAccess', aiAccessKey: 'aiAccess', shareAccessKey: 'shareAccess', shareModulesKey: 'shareModules' } } };
    const registry = new Map([['test', { moduleId: 'test', status: 'loaded', manifest }]]);
    const mk = (id, shareModules) => ({ id, name: `S${id}`, enabled: true, satelliteId: null, config: { protocol: 'local', basePath: dir, shareAccess: 'write', ...(shareModules === undefined ? {} : { shareModules }) } });
    const all = [mk('legacy'), mk('smb', 'smb-server'), mk('both', 'smb-server, ftp-server'), mk('none', '')];
    const instances = { list: async () => all, getDecrypted: async (id) => ({ config: all.find((i) => i.id === id).config, satelliteId: null }) };
    const svc = createStorageService({ registry, instances, accessRepo: createMemoryAccessRepo(), log: {} });
    const refs = async (by) => (await svc.list({ share: true, node: null, by })).map((s) => s.ref).sort();
    assert.deepEqual(await refs('smb-server'), ['test:both', 'test:legacy', 'test:smb']);
    assert.deepEqual(await refs('ftp-server'), ['test:both', 'test:legacy']);
    assert.deepEqual(await refs('autre-serveur'), ['test:legacy']);
    await assert.rejects(svc.open({ share: true, node: null, by: 'ftp-server' }, 'test:smb'), (e) => e.code === 'NOT_FOUND');
    assert.equal((await svc.open({ share: true, node: null, by: 'smb-server' }, 'test:smb')).access, 'write');
    // chemin satellite : mêmes règles
    all.push({ ...mk('sat', 'smb-server'), satelliteId: 'sat-1' }, { ...mk('sat2', 'ftp-server'), satelliteId: 'sat-1' });
    assert.deepEqual((await svc.shareSources('sat-1', 'ftp-server')).map((s) => s.ref), ['test:sat2']);
    await assert.rejects(svc.shareResolve('sat-1', 'test:sat', 'ftp-server'), (e) => e.code === 'NOT_FOUND');
    // les humains ne sont pas concernés par la liste des serveurs
    assert.equal((await svc.list({ role: 'admin' })).length, 6);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('montages de modules : admin seul par défaut, jamais publiés, satellite et module non chargé exclus', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olo-mount-'));
  try {
    const registry = new Map([['mod', { moduleId: 'mod', status: 'loaded', manifest: {} }], ['ko', { moduleId: 'ko', status: 'error', manifest: {} }]]);
    const instances = { list: async () => [{ id: '1', name: 'Hôte', enabled: true, config: {} }, { id: '2', name: 'Loin', enabled: true, satelliteId: 's1', config: {} }] };
    const accessRepo = createMemoryAccessRepo();
    const svc = createStorageService({ registry, instances, accessRepo, log: {} });
    const local = await import('./drivers/local.js');
    const provider = { list: async () => [{ id: 'abc', name: 'web' }, { id: 'a:b', name: 'invalide' }], open: async () => local.create({ basePath: dir }, {}) };
    svc.registerMounts('mod', provider);
    svc.registerMounts('ko', provider);
    const ref = 'mount:mod:1:abc';
    assert.deepEqual(await svc.list({ role: 'admin' }), [{ ref, kind: 'mount', name: 'web · Hôte', type: 'project', access: 'write' }]);
    assert.deepEqual(await svc.list({ role: 'operator' }), []);
    await assert.rejects(svc.open({ role: 'operator' }, ref), { code: 'NOT_FOUND' });
    const h = await svc.open({ role: 'admin' }, ref, { write: true });
    await put(h, 'a.txt', 'ok');
    assert.equal(await text(h, 'a.txt'), 'ok');
    await svc.setPolicy(ref, { operator: 'read', ai: 'none', serve: 'read' });
    assert.equal((await svc.list({ role: 'operator' }))[0].access, 'read');
    assert.deepEqual(await svc.list({ serve: true, node: null }), []);
    assert.deepEqual(await svc.list({ share: true, by: 'smb-server', node: null }), []);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('lecture partielle sans plage native : la source est fermée quand le consommateur abandonne', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olo-storage-'));
  try {
    let source;
    const driver = { capabilities: {}, read: async () => { source = new Readable({ read() {} }); source.push('abcdef'); return { stream: source, size: 1000 }; }, close: async () => {} };
    const registry = new Map([['test', { moduleId: 'test', status: 'loaded', manifest: { federation: { files: { protocolKey: 'protocol', operatorAccessKey: 'operatorAccess', aiAccessKey: 'aiAccess' } } } }]]);
    const inst = { id: '1', name: 'Test', enabled: true, config: { protocol: 'local', operatorAccess: 'read', aiAccess: 'none' } };
    const svc = createStorageService({ registry, instances: { list: async () => [inst], getDecrypted: async () => ({ config: inst.config }) }, accessRepo: createMemoryAccessRepo(), loaders: { local: async () => ({ create: () => driver }) }, log: {} });
    const h = await svc.open(admin, 'test:1');
    const { stream } = await h.read('f', { range: { start: 0, end: 500 } });
    stream.destroy();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(source.destroyed, true);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
