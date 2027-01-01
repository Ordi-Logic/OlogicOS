import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { conformance, serviceFor, admin, put } from './conformance.js';
import { keptMode } from './drivers/keep-mode.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'olo-storage-'));
const openWith = (type, config, opts) => () => serviceFor(type, config, opts).open(admin, 'test:1', { write: true });

test('local : conformité', async (t) => {
  const dir = await tmp();
  try { await conformance(t, openWith('local', { basePath: dir })); } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('droits conservés : sans setuid/setgid/sticky, et groupe réduit aux droits des autres s’il n’a pas pu être gardé', () => {
  for (const [mode, groupKept, expected] of [[0o104755, true, 0o755], [0o101777, true, 0o777], [0o100640, true, 0o640], [0o100640, false, 0o600], [0o100664, false, 0o644], [0o100755, false, 0o755]]) {
    assert.equal(keptMode(mode, groupKept), expected, mode.toString(8));
  }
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

test('local : un fichier écrasé garde ses permissions, sans setuid ni setgid', { skip: process.platform === 'win32' }, async () => {
  const dir = await tmp();
  try {
    const h = await openWith('local', { basePath: dir })();
    const file = path.join(dir, 'f');
    for (const [before, after] of [[0o755, 0o755], [0o600, 0o600], [0o444, 0o444], [0o6755, 0o755]]) {
      await fs.rm(file, { force: true });
      await fs.writeFile(file, 'avant');
      await fs.chmod(file, before);
      await put(h, 'f', 'après', { overwrite: true });
      assert.equal(await fs.readFile(file, 'utf8'), 'après');
      assert.equal((await fs.stat(file)).mode & 0o7777, after, before.toString(8));
    }
    assert.deepEqual(await fs.readdir(dir), ['f']);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('local : un fichier écrasé garde son propriétaire et son groupe', { skip: process.getuid?.() !== 0 && 'nécessite root' }, async () => {
  const dir = await tmp();
  try {
    const h = await openWith('local', { basePath: dir })();
    const file = path.join(dir, 'f');
    await fs.writeFile(file, 'avant');
    await fs.chown(file, 12345, 23456);
    await put(h, 'f', 'après', { overwrite: true });
    const st = await fs.stat(file);
    assert.deepEqual([st.uid, st.gid], [12345, 23456]);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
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

// Serveur SFTP sur cette machine : `basePath` doit aussi être lisible localement pour contrôler les droits posés.
test('sftp : un fichier écrasé garde ses permissions et son propriétaire', { skip: !(process.env.TEST_SFTP_CONFIG && process.env.TEST_SFTP_LOCAL) && 'TEST_SFTP_CONFIG + TEST_SFTP_LOCAL non définis' }, async () => {
  const config = JSON.parse(process.env.TEST_SFTP_CONFIG);
  const dir = await fs.mkdtemp(path.join(config.basePath, 'perms-'));
  const h = await openWith('sftp', { ...config, basePath: dir })();
  try {
    const file = path.join(dir, 'f');
    for (const [before, after] of [[0o755, 0o755], [0o600, 0o600], [0o444, 0o444], [0o6755, 0o755]]) {
      await fs.rm(file, { force: true });
      await fs.writeFile(file, 'avant');
      if (process.getuid() === 0) await fs.chown(file, 12345, 23456);
      await fs.chmod(file, before);
      const owner = await fs.stat(file);
      await put(h, 'f', 'après', { overwrite: true });
      const st = await fs.stat(file);
      assert.equal(await fs.readFile(file, 'utf8'), 'après');
      assert.deepEqual([st.mode & 0o7777, st.uid, st.gid], [after, owner.uid, owner.gid], before.toString(8));
    }
    assert.deepEqual(await fs.readdir(dir), ['f']);
  } finally { await h.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test('sftp : une erreur ssh2 tardive n’arrête pas le serveur, une erreur en cours de lecture remonte à l’appelant', async () => {
  let raw;
  const client = {
    connect: async () => {}, end: async () => {},
    stat: async () => ({ isDirectory: false, size: 4 }),
    createReadStream: () => (raw = new Readable({ read() {}, autoDestroy: false, emitClose: false })),
  };
  const h = await openWith('sftp', { host: '127.0.0.1' }, { deps: { factories: { sftp: () => client } } })();
  const late = () => raw.emit('error', new Error('No response from server'));

  // Lu en entier : l'erreur arrive après, quand plus personne ne lit (un 'error' sans auditeur lèverait ici).
  let { stream } = await h.read('f');
  raw.push(Buffer.from('a: 1')); raw.push(null);
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  assert.equal(Buffer.concat(chunks).toString(), 'a: 1');
  stream.destroy();
  assert.doesNotThrow(late);

  // Abandonné sans être lu (fichier trop gros, par exemple).
  ({ stream } = await h.read('f'));
  stream.destroy();
  assert.doesNotThrow(late);

  // Coupure au milieu : l'appelant doit la voir, pas recevoir un fichier tronqué.
  ({ stream } = await h.read('f'));
  raw.push(Buffer.from('a:'));
  const reading = (async () => { for await (const c of stream) void c; })();
  setTimeout(() => raw.destroy(new Error('No response from server')), 20);
  await assert.rejects(reading);
  await h.close();
});

test('type inconnu', async () => {
  for (const type of ['gopher', '__proto__', '']) await assert.rejects(serviceFor(type, {}).open(admin, 'test:1'), (e) => e.code === 'UNSUPPORTED');
});

test('sftp : un serveur muet donne TIMEOUT et la session est fermée', async () => {
  let ended = 0;
  const client = { connect: async () => {}, end: async () => { ended++; }, stat: () => new Promise(() => {}) };
  const h = await openWith('sftp', { host: '127.0.0.1' }, { deps: { factories: { sftp: () => client }, sftpTimeoutMs: 30 } })();
  await assert.rejects(h.read('f'), (e) => e.code === 'TIMEOUT');
  assert.equal(ended, 1);
});

test('sftp : un écrasement qui échoue conserve l\'original', async () => {
  const files = new Map([['/f.txt', 'original']]);
  const no = () => Object.assign(new Error('Failure'), { code: 4 });
  const no2 = () => Object.assign(new Error('No such file'), { code: 2 });
  const client = {
    connect: async () => {}, end: async () => {},
    posixRename: async () => { throw no(); },
    rename: async (a, b) => { if (a.includes('.ologicos-tmp-')) throw no(); files.set(b, files.get(a)); files.delete(a); },
    exists: async (p) => (files.has(p) ? '-' : false),
    lstat: async (p) => {
      if (p === '/') return { isDirectory: true };
      if (!files.has(p)) throw no2();
      return { isFile: true, size: files.get(p).length };
    },
    delete: async (p) => { files.delete(p); },
    sftp: {
      lstat: (p, cb) => cb(Object.assign(new Error('absent'), { code: 2 })),
      open: (p, f, o, cb) => { files.set(p, ''); cb(null, p); },
      close: (h, cb) => cb(null),
      createWriteStream: (p) => new Writable({ write(c, e, cb) { files.set(p, files.get(p) + c); cb(); } }),
    },
  };
  const h = await openWith('sftp', { host: '127.0.0.1' }, { deps: { factories: { sftp: () => client } } })();
  await assert.rejects(put(h, 'f.txt', 'nouveau', { overwrite: true }));
  assert.deepEqual([...files], [['/f.txt', 'original']]);
});
