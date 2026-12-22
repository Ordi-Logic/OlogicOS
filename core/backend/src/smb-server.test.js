// Module smb-server : moteur SMB2/3 face au vrai client `smbclient` (interopérabilité), pilote local réel du cœur.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { makeHandle } from './storage/service.js';
import { create as createLocal } from './storage/drivers/local.js';
import { handleConnection } from '../../../modules-pro/smb-server/backend/smb/connection.js';
import { splitPath, patternToRegExp } from '../../../modules-pro/smb-server/backend/smb/vfs.js';
import { ntHash } from '../../../modules-pro/smb-server/backend/smb/crypto.js';

const HAS_CLIENT = (() => { try { execFileSync('smbclient', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

async function localMount(name, level, files = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olo-smb-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true }); await fs.writeFile(path.join(dir, rel), content); }
  const driver = await createLocal({ basePath: dir }, {});
  const handle = makeHandle({ ref: `file-manager:${name}`, name, kind: 'module', type: 'local', access: level }, driver);
  return { dir, mount: { name, level, open: async () => handle } };
}

async function serve({ mounts, authMode = 'guest', accounts = {}, signing = 'enabled' }) {
  const events = { auth: [], read: 0, write: 0 };
  const server = net.createServer((socket) => handleConnection(socket, {
    serverName: 'OLOGICOS', domain: 'WORKGROUP', shareName: 'share', guid: Buffer.alloc(16, 7), authMode, signing,
    accounts: { hashOf: async (u) => accounts[u.toLowerCase()] ?? null },
    mounts: async () => mounts, tmpDir: os.tmpdir(), log: { warn() {} },
    hooks: { auth: (e) => events.auth.push(e), read: (n) => { events.read += n; }, write: (n) => { events.write += n; } },
  }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { server.close(r); server.closeAllConnections?.(); }));
  return { port: server.address().port, events };
}

const client = (port, commands, { user = null, password = '', proto = 'SMB3' } = {}) => new Promise((resolve) => {
  const args = ['//127.0.0.1/share', '-p', String(port), '-m', proto, '-c', commands];
  if (user) args.push('-U', `${user}%${password}`); else args.push('-N');
  execFile('smbclient', args, { timeout: 20_000, cwd: os.tmpdir() }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, out: String(stdout), err: String(stderr) }));
});
const skip = HAS_CLIENT ? false : 'smbclient absent';

test('invité : liste des montages, lecture d\'un fichier, écriture refusée en lecture seule', { skip }, async () => {
  const ro = await localMount('FOLDER1', 'read', { 'hello.txt': 'bonjour SMB', 'sub/a.txt': 'A' });
  const rw = await localMount('FOLDER2', 'write', {});
  const { port, events } = await serve({ mounts: [ro.mount, rw.mount] });
  const dl = path.join(os.tmpdir(), `olo-dl-${process.pid}.txt`); cleanups.push(() => fs.rm(dl, { force: true }));
  const r = await client(port, `ls; cd FOLDER1; ls; get hello.txt ${dl}; cd sub; ls; cd ..; put ${dl} refuse.txt; mkdir nope`);
  assert.match(r.out, /FOLDER1\s+D/); assert.match(r.out, /FOLDER2\s+D/);
  assert.match(r.out, /hello\.txt\s+[AR]\s+11/);
  assert.match(r.out, /a\.txt/);
  assert.equal(await fs.readFile(dl, 'utf8'), 'bonjour SMB');
  assert.match(r.out + r.err, /NT_STATUS_ACCESS_DENIED|NT_STATUS_MEDIA_WRITE_PROTECTED/, 'écriture refusée');
  await assert.rejects(fs.access(path.join(ro.dir, 'refuse.txt')));
  await assert.rejects(fs.access(path.join(ro.dir, 'nope')));
  assert.ok(events.read >= 11);
});

test('lecture/écriture : put, mkdir, rename, del, rmdir sur un montage en écriture ; contenu volumineux intact', { skip }, async () => {
  const rw = await localMount('FOLDER2', 'write', { 'old.txt': 'x' });
  const { port, events } = await serve({ mounts: [rw.mount] });
  const big = Buffer.alloc(3 * 1024 * 1024 + 123); for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 255;
  const src = path.join(os.tmpdir(), `olo-big-${process.pid}.bin`); const back = `${src}.back`;
  await fs.writeFile(src, big); cleanups.push(() => fs.rm(src, { force: true }), () => fs.rm(back, { force: true }));
  const r = await client(port, `cd FOLDER2; put ${src} big.bin; mkdir d1; rename old.txt d1\\moved.txt; ls; get big.bin ${back}; put ${src} d1\\copy.bin; del big.bin`);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(await fs.readFile(path.join(rw.dir, 'd1', 'moved.txt'), 'utf8'), 'x');
  assert.ok(Buffer.compare(await fs.readFile(back), big) === 0, 'aller-retour identique');
  assert.ok(Buffer.compare(await fs.readFile(path.join(rw.dir, 'd1', 'copy.bin')), big) === 0);
  await assert.rejects(fs.access(path.join(rw.dir, 'big.bin')), 'supprimé');
  assert.ok(events.write >= big.length * 2);
  const r2 = await client(port, 'cd FOLDER2; rmdir d1; del d1\\moved.txt; del d1\\copy.bin; rmdir d1');
  assert.match(r2.out + r2.err, /NT_STATUS_DIRECTORY_NOT_EMPTY/);
  await assert.rejects(fs.access(path.join(rw.dir, 'd1')));
});

test('insensible à la casse, chemins dangereux refusés, SMB 2.1 aussi', { skip }, async () => {
  const rw = await localMount('Docs', 'write', { 'Lisez-Moi.TXT': 'ok' });
  const { port } = await serve({ mounts: [rw.mount] });
  const dl = path.join(os.tmpdir(), `olo-ci-${process.pid}.txt`); cleanups.push(() => fs.rm(dl, { force: true }));
  for (const proto of ['SMB3', 'SMB2_10']) {
    await fs.rm(dl, { force: true });
    await client(port, `get docs\\lisez-moi.txt ${dl}`, { proto });
    assert.equal(await fs.readFile(dl, 'utf8'), 'ok', proto);
  }
});

test('comptes : NTLMv2 + signature ; mauvais mot de passe, compte inconnu et anonyme refusés', { skip }, async () => {
  const rw = await localMount('FOLDER2', 'write', { 'secret.txt': 's3' });
  const { port, events } = await serve({ mounts: [rw.mount], authMode: 'users', signing: 'required', accounts: { alice: ntHash('Pa55w0rd!') } });
  const good = await client(port, 'ls FOLDER2\\*; put /etc/hostname FOLDER2\\h.txt', { user: 'alice', password: 'Pa55w0rd!' });
  assert.match(good.out, /secret\.txt/, good.out + good.err);
  await fs.access(path.join(rw.dir, 'h.txt'));
  for (const [u, p] of [['alice', 'faux'], ['mallory', 'Pa55w0rd!']]) {
    const bad = await client(port, 'ls', { user: u, password: p });
    assert.match(bad.out + bad.err, /NT_STATUS_LOGON_FAILURE/, u);
  }
  const anon = await client(port, 'ls');
  assert.match(anon.out + anon.err, /NT_STATUS_/);
  assert.equal(events.auth.filter((e) => e.ok).length, 1);
  assert.ok(events.auth.filter((e) => !e.ok).length >= 3);
  assert.ok(!JSON.stringify(events).includes('Pa55w0rd'), 'aucun secret dans les évènements');
});

test('trames invalides : la connexion est fermée sans faire tomber le serveur', async () => {
  const { port } = await serve({ mounts: [] });
  for (const junk of [Buffer.from([0, 0xff, 0xff, 0xff, 1, 2, 3]), Buffer.from([1, 0, 0, 4, 1, 2, 3, 4]), Buffer.from([0, 0, 0, 70, ...Buffer.alloc(70, 0xfe)])]) {
    const closed = await new Promise((resolve) => { const c = net.connect(port, '127.0.0.1', () => c.write(junk)); c.on('close', () => resolve(true)); c.on('error', () => {}); setTimeout(() => { c.destroy(); resolve(false); }, 3000); });
    assert.equal(closed, true);
  }
  const c = net.connect(port, '127.0.0.1'); await new Promise((r) => c.on('connect', r)); c.destroy();
});

test('splitPath / patternToRegExp : traversée, flux alternatifs et jokers', () => {
  assert.deepEqual(splitPath('A\\b\\c.txt'), ['A', 'b', 'c.txt']);
  assert.deepEqual(splitPath('\\A\\\\b'), ['A', 'b']);
  for (const bad of ['a\\..\\b', '..', 'a\\.', 'f.txt:stream', 'a\\b*', 'x\u0000y', 'a/b', 'nom.', 'a'.repeat(300), 'a<b']) assert.throws(() => splitPath(bad), { status: 0xc0000033 }, bad);
  assert.equal(patternToRegExp('*'), null);
  assert.ok(patternToRegExp('*.TXT').test('lisez.txt'));
  assert.ok(patternToRegExp('a?c').test('abc'));
  assert.ok(!patternToRegExp('a?c').test('abbc'));
  assert.ok(patternToRegExp('exact.bin').test('EXACT.BIN'));
});

test('\\\\hôte\\ sans nom de partage : smbclient -L énumère les partages (srvsvc) ; plusieurs partages sur un même port', { skip }, async () => {
  const a = await localMount('A', 'read', { 'a.txt': 'A' });
  const b = await localMount('B', 'read', { 'b.txt': 'B' });
  const mk = (name, comment) => ({ name, comment, authMode: 'guest', signing: 'enabled', accounts: { hashOf: async () => null }, mounts: async () => [name === 'ALPHA' ? a.mount : b.mount] });
  const shares = [mk('ALPHA', 'Premier'), mk('BETA', 'Second')];
  const server = net.createServer((socket) => handleConnection(socket, { serverName: 'OLOGICOS', domain: 'WORKGROUP', guid: Buffer.alloc(16, 7), shares: () => shares, tmpDir: os.tmpdir(), log: { warn() {} } }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { server.close(r); server.closeAllConnections?.(); }));
  const port = server.address().port;
  const list = await new Promise((resolve) => execFile('smbclient', ['-L', '127.0.0.1', '-p', String(port), '-N', '-m', 'SMB3'], { timeout: 20_000 }, (err, stdout, stderr) => resolve(String(stdout) + String(stderr))));
  assert.match(list, /ALPHA\s+Disk\s+Premier/); assert.match(list, /BETA\s+Disk\s+Second/); assert.match(list, /IPC\$\s+IPC/);
  const r = await new Promise((resolve) => execFile('smbclient', ['//127.0.0.1/BETA', '-p', String(port), '-N', '-m', 'SMB3', '-c', 'ls'], { timeout: 20_000 }, (err, stdout, stderr) => resolve(String(stdout) + String(stderr))));
  assert.match(r, /B\s+D/);
});

test('routes : un admin ne peut ni définir ni retirer le mot de passe SMB d’un autre compte (réservé à l’utilisateur, via « Mon profil »)', async () => {
  const { createRoutes } = await import('../../../modules-pro/smb-server/backend/routes.js');
  const seen = [];
  const router = new Proxy({ requireRole: () => () => {} }, { get: (t, m) => t[m] ?? ((path) => { seen.push(`${String(m).toUpperCase()} ${path}`); }) });
  await createRoutes({ router, users: {}, instances: {}, storage: {}, logger: {} }, {});
  assert.deepEqual(seen.filter((r) => /\/me\/smb/.test(r)), [], 'le mot de passe SMB se gère dans « Mon profil » du cœur');
  assert.ok(seen.includes('POST /users/smb-status'), 'état (défini ou non) en lecture seule');
  assert.deepEqual(seen.filter((r) => /\/users\/:userId\/smb/.test(r)), []);
});
