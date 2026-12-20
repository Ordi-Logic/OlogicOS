// Publication depuis un satellite : règle « même nœud », passerelle `storage` du maître, lecture locale de l'agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStorageService } from './storage/service.js';
import { createMemoryAccessRepo } from './storage/access.js';
import { createServiceGateway } from './satellites/service-gateway.js';
import { createLocalServeStorage } from './satellite/storage-local.js';
import { dec, enc } from './satellites/wire.js';

const FM = { federation: { files: { protocolKey: 'transport', operatorAccessKey: 'operatorAccess', aiAccessKey: 'aiAccess', serveAccessKey: 'serveAccess', shareAccessKey: 'shareAccess' } } };

async function world() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olo-sat-'));
  await fs.writeFile(path.join(dir, 'index.html'), 'depuis le satellite');
  const mk = (id, satelliteId, serveAccess, shareAccess = 'none') => ({ id, name: `S-${id}`, enabled: true, satelliteId, config: { transport: 'local', basePath: dir, serveAccess, shareAccess, password: 'secret-config' } });
  const all = [mk('a', 'sat-1', 'read'), mk('b', 'sat-1', 'none'), mk('c', 'sat-2', 'read'), mk('d', null, 'read'), mk('w', 'sat-1', 'none', 'write'), mk('r', 'sat-1', 'none', 'read'), mk('x', 'sat-2', 'none', 'write')];
  const registry = new Map([
    ['file-manager', { moduleId: 'file-manager', status: 'loaded', manifest: FM }],
    ['web-server', { moduleId: 'web-server', status: 'loaded', manifest: { id: 'web-server', permissions: ['net:listen', 'storage:access'] } }],
    ['other', { moduleId: 'other', status: 'loaded', manifest: { id: 'other', permissions: [] } }],
  ]);
  const instances = { list: async () => all, getDecrypted: async (id) => ({ config: all.find((i) => i.id === id).config, satelliteId: all.find((i) => i.id === id).satelliteId }) };
  const storage = createStorageService({ registry, instances, accessRepo: createMemoryAccessRepo(), log: {} });
  const gateway = createServiceGateway({ registry, toolRuntime: null, listInstances: async () => all, hostedModules: async () => new Set(['web-server', 'other']), owns: async () => true, getStorage: () => storage });
  return { dir, storage, gateway };
}

test('cœur : sources publiables d\'un satellite = ses instances marquées « serve », jamais celles du maître ni d\'un autre site', async () => {
  const { dir, storage } = await world();
  try {
    assert.deepEqual((await storage.serveSources('sat-1')).map((s) => s.ref), ['file-manager:a']);
    assert.deepEqual((await storage.serveSources('sat-2')).map((s) => s.ref), ['file-manager:c']);
    const r = await storage.serveResolve('sat-1', 'file-manager:a');
    assert.equal(r.type, 'local'); assert.equal(r.config.basePath, dir);
    for (const bad of ['file-manager:b', 'file-manager:c', 'file-manager:d']) await assert.rejects(storage.serveResolve('sat-1', bad), (e) => e.code === 'NOT_FOUND', bad);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('passerelle : permission du module, satellite identifié, entrées validées', async () => {
  const { dir, gateway } = await world();
  try {
    const call = (sat, msg) => gateway.handle(sat, { service: 'storage', ...msg });
    const ok = await call('sat-1', { moduleId: 'web-server', op: 'list' });
    assert.equal(ok.ok, true); assert.deepEqual(dec(ok.value).map((s) => s.ref), ['file-manager:a']);
    assert.equal((await call('sat-1', { moduleId: 'other', op: 'list' })).code, 'FORBIDDEN', 'module sans storage:access');
    assert.equal((await call('sat-1', { moduleId: 'file-manager', op: 'list' })).code, 'FORBIDDEN', 'module non hébergé');
    assert.equal((await call('sat-1', { moduleId: 'web-server', op: 'resolve', args: enc({ ref: 'file-manager:c' }) })).ok, false, 'source d\'un autre satellite');
    assert.equal((await call('sat-1', { moduleId: 'web-server', op: 'resolve', args: enc({ ref: 42 }) })).code, 'BAD_REQUEST');
    assert.equal((await call('sat-1', { moduleId: 'web-server', op: 'drop' })).code, 'BAD_REQUEST');
    assert.equal((await call('sat-1', { moduleId: 'web-server', op: 'resolve', args: enc({ ref: 'file-manager:a' }) })).ok, true);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('agent : lecture locale en lecture seule, uniquement pour un appelant « serve »', async () => {
  const { dir, gateway } = await world();
  try {
    const svc = async (service, op, moduleId, args = {}) => { const r = await gateway.handle('sat-1', { service, op, moduleId, args: enc(args) }); if (!r.ok) throw Object.assign(new Error(r.code), { code: r.code }); return dec(r.value); };
    const storage = createLocalServeStorage({ svc, base: { test: async () => ({ ok: true }) } })('web-server');
    assert.deepEqual(await storage.list({ role: 'admin' }), [], 'un humain ne voit rien via le service local');
    assert.deepEqual((await storage.list({ serve: true, node: 'sat-1' })).map((s) => s.ref), ['file-manager:a']);
    const h = await storage.open({ serve: true }, 'file-manager:a');
    const { stream } = await h.read('index.html'); const chunks = []; for await (const c of stream) chunks.push(c);
    assert.equal(Buffer.concat(chunks).toString(), 'depuis le satellite');
    assert.equal(h.access, 'read');
    await assert.rejects(h.mkdir('x'), (e) => e.code === 'READ_ONLY');
    await assert.rejects(storage.open({ serve: true }, 'file-manager:c'), (e) => e.code === 'NOT_FOUND');
    await assert.rejects(storage.open({ serve: true }, 'file-manager:a', { write: true }), (e) => e.code === 'NOT_FOUND');
    await assert.rejects(storage.open({ role: 'admin' }, 'file-manager:a'), (e) => e.code === 'NOT_FOUND');
    assert.deepEqual(await storage.test?.(), { ok: true });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('agent : gridfs lu par le satellite seulement avec une MongoDB externe (mongoUri)', async () => {
  const configs = { ext: { type: 'gridfs', config: { mongoUri: 'mongodb://externe:27017', dbName: 'site' } }, internal: { type: 'gridfs', config: {} }, drive: { type: 'google-drive', config: {} } };
  const svc = async (_s, _o, _m, { ref }) => ({ name: ref, ...configs[ref] });
  const created = [];
  const loaders = { gridfs: async () => ({ create: async (cfg) => { created.push(cfg); return { capabilities: {}, stat: async () => ({ type: 'dir', path: '' }) }; } }), 'google-drive': async () => ({ create: async () => ({}) }) };
  const storage = createLocalServeStorage({ svc, base: {}, loaders })('web-server');
  await storage.open({ serve: true }, 'ext');
  assert.equal(created[0].mongoUri, 'mongodb://externe:27017');
  await assert.rejects(storage.open({ serve: true }, 'internal'), (e) => e.code === 'UNSUPPORTED', 'GridFS interne : base du maître');
  await assert.rejects(storage.open({ serve: true }, 'drive'), (e) => e.code === 'UNSUPPORTED');
});

test('partage (SMB) : plafond par source, écriture locale au satellite seulement si « write », jamais pour les autres nœuds', async () => {
  const { dir, storage, gateway } = await world();
  try {
    assert.deepEqual((await storage.shareSources('sat-1')).map((s) => [s.ref, s.access]), [['file-manager:w', 'write'], ['file-manager:r', 'read']]);
    await assert.rejects(storage.shareResolve('sat-1', 'file-manager:x'), (e) => e.code === 'NOT_FOUND', 'source d\'un autre satellite');
    await assert.rejects(storage.shareResolve('sat-1', 'file-manager:a'), (e) => e.code === 'NOT_FOUND', 'publication web ≠ partage');
    const svc = async (service, op, moduleId, args = {}) => { const r = await gateway.handle('sat-1', { service, op, moduleId, args: enc(args) }); if (!r.ok) throw Object.assign(new Error(r.code), { code: r.code }); return dec(r.value); };
    const storageL = createLocalServeStorage({ svc, base: {} })('web-server');
    assert.deepEqual(await storageL.list({ serve: true }), [{ ...(await storageL.list({ serve: true }))[0] }].filter((s) => s.ref === 'file-manager:a'));
    assert.deepEqual((await storageL.list({ share: true })).map((s) => [s.ref, s.access]), [['file-manager:w', 'write'], ['file-manager:r', 'read']]);
    const w = await storageL.open({ share: true }, 'file-manager:w', { write: true });
    await w.mkdir('dossier');
    assert.equal(w.access, 'write');
    const r = await storageL.open({ share: true }, 'file-manager:r');
    await assert.rejects(r.mkdir('y'), (e) => e.code === 'READ_ONLY');
    await assert.rejects(storageL.open({ share: true }, 'file-manager:r', { write: true }), (e) => e.code === 'READ_ONLY');
    await assert.rejects(storageL.open({ serve: true }, 'file-manager:w'), (e) => e.code === 'NOT_FOUND');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
