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
