import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { conformance, serviceFor, admin, put } from './conformance.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'olo-storage-'));
const openWith = (type, config, opts) => () => serviceFor(type, config, opts).open(admin, 'test:1', { write: true });

test('local : conformité', async (t) => {
  const dir = await tmp();
  try { await conformance(t, openWith('local', { basePath: dir })); } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('local : racines interdites', async () => {
  const dir = await tmp();
  try {
    await fs.mkdir(path.join(dir, 'secrets')); await fs.mkdir(path.join(dir, 'config')); await fs.mkdir(path.join(dir, 'backups'));
    const tryRoot = (basePath) => serviceFor('local', { basePath }, { deps: { dataDir: dir } }).open(admin, 'test:1');
    for (const p of ['/', '/proc', '/sys', dir, path.join(dir, 'secrets'), path.join(dir, 'config'), process.cwd()]) await assert.rejects(tryRoot(p), (e) => e.code === 'FORBIDDEN', p);
    await (await tryRoot(path.join(dir, 'backups'))).close();
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('local : un lien symbolique ne fait pas sortir de la racine', async () => {
  const dir = await tmp(); const outside = await tmp();
  try {
    await fs.writeFile(path.join(outside, 'secret.txt'), 'dehors');
    await fs.symlink(outside, path.join(dir, 'fuite'));
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(dir, 'lien.txt'));
    const h = await openWith('local', { basePath: dir })();
    assert.deepEqual((await h.listAll('')).map((e) => [e.name, e.type]).sort(), [['fuite', 'link'], ['lien.txt', 'link']]);
    await assert.rejects(h.listAll('fuite'));
    await assert.rejects(h.read('fuite/secret.txt'));
    await assert.rejects(h.read('lien.txt'), (e) => e.code === 'UNSUPPORTED');
    await assert.rejects(put(h, 'fuite/nouveau.txt', 'x'));
    await h.remove('lien.txt'); await h.remove('fuite');
    assert.equal(await fs.readFile(path.join(outside, 'secret.txt'), 'utf8'), 'dehors');
  } finally { await fs.rm(dir, { recursive: true, force: true }); await fs.rm(outside, { recursive: true, force: true }); }
});

// --- S3 : client en mémoire reproduisant ListObjectsV2 (préfixe + délimiteur), Head, Get, Put, Copy, Delete.
function fakeS3() {
  const objects = new Map();
  const cmd = (kind) => class { constructor(input) { this.kind = kind; this.input = input; } };
  const sdk = Object.fromEntries(['ListObjectsV2Command', 'HeadObjectCommand', 'GetObjectCommand', 'PutObjectCommand', 'CopyObjectCommand', 'DeleteObjectCommand'].map((k) => [k, cmd(k)]));
  const missing = () => Object.assign(new Error('nf'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
  const client = {
    async send({ kind, input: i }) {
      if (kind === 'PutObjectCommand') { objects.set(i.Key, Buffer.from(i.Body)); return {}; }
      if (kind === 'HeadObjectCommand') { if (!objects.has(i.Key)) throw missing(); return { ContentLength: objects.get(i.Key).length, LastModified: new Date() }; }
      if (kind === 'GetObjectCommand') { if (!objects.has(i.Key)) throw missing(); const b = objects.get(i.Key); return { Body: Readable.from([b]), ContentLength: b.length }; }
      if (kind === 'DeleteObjectCommand') { objects.delete(i.Key); return {}; }
      if (kind === 'CopyObjectCommand') { const src = i.CopySource.split('/').slice(1).map(decodeURIComponent).join('/'); objects.set(i.Key, objects.get(src)); return {}; }
      const keys = [...objects.keys()].filter((k) => k.startsWith(i.Prefix ?? '')).sort();
      const Contents = []; const prefixes = new Set();
      for (const k of keys) {
        const rest = k.slice((i.Prefix ?? '').length); const at = i.Delimiter ? rest.indexOf(i.Delimiter) : -1;
        if (at >= 0) prefixes.add((i.Prefix ?? '') + rest.slice(0, at + 1)); else Contents.push({ Key: k, Size: objects.get(k).length, LastModified: new Date() });
      }
      return { Contents: i.MaxKeys ? Contents.slice(0, i.MaxKeys) : Contents, CommonPrefixes: [...prefixes].map((Prefix) => ({ Prefix })), IsTruncated: false };
    },
  };
  class Upload {
    constructor({ params }) { this.params = params; this.ac = new AbortController(); }
    abort() { this.ac.abort(); }
    async done() {
      const chunks = [];
      for await (const c of this.params.Body) { if (this.ac.signal.aborted) throw new Error('aborted'); chunks.push(Buffer.from(c)); }
      objects.set(this.params.Key, Buffer.concat(chunks));
    }
  }
  return { objects, deps: { s3sdk: sdk, s3upload: { Upload }, factories: { s3: () => client } } };
}

test('s3 : conformité', async (t) => {
  const f = fakeS3();
  await conformance(t, openWith('s3', { bucket: 'b', basePrefix: 'racine', accessKeyId: 'a', secretAccessKey: 'b' }, { deps: f.deps }));
  assert.deepEqual([...f.objects.keys()].filter((k) => !k.startsWith('racine/')), []);
});

// --- Google Drive : API en mémoire.
function fakeDrive() {
  const FOLDER = 'application/vnd.google-apps.folder';
  const nodes = new Map([['root-folder', { id: 'root-folder', mimeType: FOLDER }]]);
  let n = 0;
  const read = async (s) => { const c = []; for await (const x of s) c.push(Buffer.from(x)); return Buffer.concat(c); };
  const view = (f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, size: f.data ? String(f.data.length) : undefined, modifiedTime: new Date().toISOString() });
  const withSignal = (p, signal) => (signal ? Promise.race([p, new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('abort'), { name: 'AbortError' })), { once: true }))]) : p);
  const api = { files: {
    async list({ q }) {
      const parent = /'([^']+)' in parents/.exec(q)[1];
      const name = /name='((?:[^'\\]|\\.)*)'/.exec(q)?.[1];
      return { data: { files: [...nodes.values()].filter((f) => f.parent === parent && !f.trashed && (name === undefined || f.name === name)).map(view) } };
    },
    async create({ requestBody: b, media }, opts = {}) {
      const data = media ? await withSignal(read(media.body), opts.signal) : null;
      const f = { id: `f${++n}`, name: b.name, parent: b.parents[0], mimeType: b.mimeType ?? 'text/plain', data };
      nodes.set(f.id, f); return { data: view(f) };
    },
    async update({ fileId, requestBody: b, media, addParents }) {
      const f = nodes.get(fileId);
      if (media) f.data = await read(media.body);
      if (b?.name) f.name = b.name;
      if (b?.trashed) f.trashed = true;
      if (addParents) f.parent = addParents;
      return { data: view(f) };
    },
    async get({ fileId }) { return { data: Readable.from([nodes.get(fileId).data]) }; },
  } };
  return { factories: { drive: () => api } };
}

test('google-drive : conformité', async (t) => {
  await conformance(t, openWith('google-drive', { folderId: 'root-folder', serviceAccountJson: '{}' }, { deps: fakeDrive() }));
});

test('gridfs : conformité sur une base jetable', { skip: !process.env.TEST_MONGO_URI && 'TEST_MONGO_URI non défini' }, async (t) => {
  const { MongoClient } = await import('mongodb');
  const dbName = `ologicos_test_${randomBytes(5).toString('hex')}`;
  assert.match(dbName, /^ologicos_test_[0-9a-f]{10}$/);
  const client = new MongoClient(process.env.TEST_MONGO_URI);
  await client.connect();
  try { await conformance(t, openWith('gridfs', { mongoUri: process.env.TEST_MONGO_URI, dbName })); }
  finally { await client.db(dbName).dropDatabase(); await client.close(); }
});

test('gridfs : sans URI, la base d’OlogicOS n’est pas accessible à une source de module', async () => {
  const svc = serviceFor('gridfs', {}, { deps: { db: {} } });
  await assert.rejects(svc.open(admin, 'test:1'), (e) => e.code === 'NOT_CONFIGURED');
});

test('sftp : conformité contre un vrai serveur', { skip: !process.env.TEST_SFTP_CONFIG && 'TEST_SFTP_CONFIG non défini' }, async (t) => {
  await conformance(t, openWith('sftp', JSON.parse(process.env.TEST_SFTP_CONFIG)));
});

test('type inconnu', async () => {
  for (const type of ['gopher', '__proto__', '']) await assert.rejects(serviceFor(type, {}).open(admin, 'test:1'), (e) => e.code === 'UNSUPPORTED');
});
