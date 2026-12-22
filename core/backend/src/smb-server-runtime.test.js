// Module smb-server : runtime réel (service d'écoute TCP + interface de fichiers du cœur) face au vrai client smbclient.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { createListenerManager } from './listeners/index.js';
import { createStorageService } from './storage/service.js';
import { createMemoryAccessRepo } from './storage/access.js';
import { createScopedDb } from './module-loader/scoped-db.js';
import { createRuntime } from '../../../modules-pro/smb-server/backend/runtime.js';
import { readConfig, parseAccounts, parseMounts, parseOlogicosUsers } from '../../../modules-pro/smb-server/backend/config.js';
import { createLockout } from '../../../modules-pro/smb-server/backend/lockout.js';

const HAS_CLIENT = (() => { try { execFileSync('smbclient', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const skip = HAS_CLIENT ? false : 'smbclient absent';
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

async function setup(sourcesSpec) {
  const registry = new Map([['file-manager', { moduleId: 'file-manager', status: 'loaded', manifest: FM }]]);
  const all = []; const dirs = {};
  for (const [id, { files = {}, shareAccess }] of Object.entries(sourcesSpec)) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), `olo-smbrt-${id}-`));
    for (const [p, content] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true }); await fs.writeFile(path.join(dir, p), content); }
    dirs[id] = dir;
    all.push({ id, name: `Src-${id}`, enabled: true, satelliteId: null, config: { transport: 'local', basePath: dir, shareAccess } });
    cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  }
  const instances = { list: async () => all, getDecrypted: async (id) => ({ config: all.find((i) => i.id === id).config, satelliteId: null }) };
  const storage = createStorageService({ registry, instances, accessRepo: createMemoryAccessRepo(), log: {} });
  const listeners = createListenerManager({ log: { warn() {} }, policy: { minPort: 1, denyPorts: [] } });
  const events = [];
  const ctx = {
    moduleId: 'smb-server', logger: { warn() {} }, db: createScopedDb(fakeDb(), 'smb-server'), storage, listeners: listeners.forModule('smb-server'),
    events: { emit: (type, payload, o) => events.push({ type, payload, o }) }, getInstanceAlertThreshold: async () => null,
  };
  const rt = createRuntime(); rt.init(ctx);
  cleanups.push(async () => { await listeners.closeAll(); });
  const instance = async (config, id = 'smb1') => ({ id, name: id, satelliteId: null, config: { bindAddress: '127.0.0.1', port: await freePort(), shareName: 'share', ...config } });
  return { rt, dirs, events, instance, listeners, ctx };
}

const client = (port, commands, { user = null, password = '' } = {}) => new Promise((resolve) => {
  const args = ['//127.0.0.1/share', '-p', String(port), '-m', 'SMB3', '-c', commands];
  if (user) args.push('-U', `${user}%${password}`); else args.push('-N');
  execFile('smbclient', args, { timeout: 20_000, cwd: os.tmpdir() }, (err, stdout, stderr) => resolve({ out: String(stdout), err: String(stderr) }));
});
const mountsJson = (...m) => JSON.stringify(m);

test('configuration : validation des montages, comptes et mode', () => {
  assert.deepEqual(parseAccounts('alice:motdepasse1\nbob:court').errors, ['ACCOUNT_PASSWORD']);
  assert.deepEqual(parseAccounts('a:motdepasse1\nA:motdepasse2').errors, ['ACCOUNT_DUP']);
  assert.deepEqual(parseAccounts('a b:motdepasse1').errors, ['ACCOUNT_NAME']);
  assert.equal(parseAccounts('alice:pass:word:1').accounts[0].password, 'pass:word:1', 'les ":" suivants font partie du mot de passe');
  assert.deepEqual(parseMounts('pas du json').errors, ['MOUNTS_JSON']);
  const bad = parseMounts(mountsJson({ name: '..', source: 'file-manager:a', access: 'read' }, { name: 'ok', source: 'x', access: 'rw' }, { name: 'ok3', source: 'file-manager:a', access: 'read', rootPath: '../x' }));
  assert.deepEqual(bad.errors.sort(), ['MOUNT_ACCESS', 'MOUNT_NAME', 'MOUNT_ROOT', 'MOUNT_SOURCE'].sort());
  assert.deepEqual(parseMounts(mountsJson({ name: 'A', source: 'file-manager:a', access: 'read' }, { name: 'a', source: 'file-manager:b', access: 'read' })).errors, ['MOUNT_DUP']);
  const root = parseMounts(mountsJson({ name: '', source: 'file-manager:a', access: 'read' }, { name: 'F1', source: 'file-manager:b', access: 'write' }));
  assert.deepEqual(root.errors, [], 'racine du partage (nom vide) + dossier superposé');
  assert.deepEqual(root.mounts.map((m) => m.name), ['', 'F1']);
  assert.deepEqual(parseMounts(mountsJson({ name: '', source: 'file-manager:a', access: 'read' }, { name: '/', source: 'file-manager:b', access: 'read' })).errors, ['MOUNT_ROOT_DUP']);
  assert.ok(readConfig({ mounts: '[]' }).errors.includes('MOUNTS_EMPTY'));
  const ok = { mounts: mountsJson({ name: 'F1', source: 'file-manager:a', access: 'read' }) };
  assert.deepEqual(readConfig(ok).errors, []);
  assert.ok(readConfig({ ...ok, authMode: 'users' }).errors.includes('NO_ACCOUNTS'));
  assert.ok(readConfig({ ...ok, port: 70000 }).errors.includes('PORT'));
  assert.ok(readConfig({ ...ok, serverName: 'nom-beaucoup-trop-long' }).errors.includes('SERVER_NAME'));
  assert.ok(readConfig({ ...ok, shareName: 'IPC$' }).errors.includes('SHARE_NAME'));
  assert.ok(readConfig({ ...ok, authMode: 'users', accounts: 'a:motdepasse1', mounts: mountsJson({ name: 'F1', source: 'file-manager:a', access: 'read', users: ['zoe'] }) }).errors.includes('MOUNT_USER_UNKNOWN'));
});

test('comptes OlogicOS : liste d’identifiants, mode requis', () => {
  assert.deepEqual(parseOlogicosUsers('u1, u2,u1').ids, ['u1', 'u2']);
  assert.deepEqual(parseOlogicosUsers('u 1').errors, ['OLOGICOS_ACCOUNT_ID']);
  const m = mountsJson({ name: 'F1', source: 'file-manager:a', access: 'read' });
  assert.ok(readConfig({ mounts: m, authMode: 'ologicos' }).errors.includes('NO_ACCOUNTS'));
  assert.deepEqual(readConfig({ mounts: m, authMode: 'ologicos', ologicosUsers: 'u1' }).errors, []);
  const g = readConfig({ mounts: m, authMode: 'ologicos', ologicosGroups: 'g1, g2' });
  assert.deepEqual(g.errors, [], 'un groupe suffit comme source de comptes');
  assert.deepEqual(g.cfg.ologicosGroups, ['g1', 'g2']);
  assert.ok(readConfig({ mounts: m, authMode: 'ologicos', ologicosGroups: 'bad id!' }).errors.includes('OLOGICOS_GROUP_ID'));
});

test('verrouillage progressif : 5 échecs puis blocage, succès = remise à zéro', () => {
  let t = 0; const l = createLockout({ now: () => t });
  for (let i = 0; i < 4; i++) l.failure('Alice', '1.1.1.1');
  assert.ok(l.allowed('alice', '1.1.1.1'));
  l.failure('alice', '1.1.1.1');
  assert.ok(!l.allowed('ALICE', '1.1.1.1')); assert.ok(l.allowed('alice', '2.2.2.2'), 'par IP');
  t += 31_000; assert.ok(l.allowed('alice', '1.1.1.1'));
  l.success('alice', '1.1.1.1'); l.failure('alice', '1.1.1.1'); assert.ok(l.allowed('alice', '1.1.1.1'));
});

test('droits : plafond de la source, droit du montage, sous-dossier racine ; invité en lecture seule', { skip }, async () => {
  const { rt, instance, dirs } = await setup({
    a: { files: { 'in/hello.txt': 'A-hello', 'top.txt': 'top' }, shareAccess: 'read' },
    b: { files: { 'b.txt': 'B' }, shareAccess: 'write' },
    c: { files: { 'c.txt': 'C' }, shareAccess: 'none' },
  });
  const inst = await instance({
    mounts: mountsJson(
      { name: 'FOLDER1', source: 'file-manager:a', access: 'write', rootPath: 'in' }, // demande l'écriture, plafonné en lecture
      { name: 'FOLDER2', source: 'file-manager:b', access: 'write' },
      { name: 'FOLDER3', source: 'file-manager:b', access: 'read' },
      { name: 'NOPE', source: 'file-manager:c', access: 'write' }, // source non partageable
    ),
    allowGuestWrite: true,
  });
  const st = await rt.apply(inst);
  assert.equal(st.listen.tcp.listening, true);
  const port = st.cfg.port;
  const dl = path.join(os.tmpdir(), `olo-rt-${process.pid}.txt`); cleanups.push(() => fs.rm(dl, { force: true }));
  const r = await client(port, `ls; cd FOLDER1; ls; get hello.txt ${dl}; put ${dl} nouveau.txt; cd ..; cd FOLDER2; put ${dl} ecrit.txt; cd ..; cd FOLDER3; put ${dl} refuse.txt`);
  assert.match(r.out, /FOLDER1\s+D/); assert.match(r.out, /FOLDER2\s+D/); assert.match(r.out, /FOLDER3\s+D/);
  assert.match(r.out, /hello\.txt/); assert.doesNotMatch(r.out, /top\.txt/, 'sous-dossier racine appliqué');
  assert.equal(await fs.readFile(dl, 'utf8'), 'A-hello');
  await assert.rejects(fs.access(path.join(dirs.a, 'in', 'nouveau.txt')), 'plafond de la source : écriture refusée malgré le droit du montage');
  assert.equal(await fs.readFile(path.join(dirs.b, 'ecrit.txt'), 'utf8'), 'A-hello');
  await assert.rejects(fs.access(path.join(dirs.b, 'refuse.txt')), 'montage en lecture seule');
  const h = await rt.health(st, { force: true });
  assert.equal(h.status, 'degraded'); assert.ok(h.issues.includes('SOURCE_NOT_FOUND'));
  assert.equal(h.mounts.find((m) => m.name === 'NOPE').state, 'NOT_FOUND');
});

test('invité sans allowGuestWrite : lecture seule même sur un montage en écriture', { skip }, async () => {
  const { rt, instance, dirs } = await setup({ b: { files: { 'b.txt': 'B' }, shareAccess: 'write' } });
  const st = await rt.apply(await instance({ mounts: mountsJson({ name: 'RW', source: 'file-manager:b', access: 'write' }) }));
  const r = await client(st.cfg.port, 'cd RW; put /etc/hostname x.txt; ls');
  assert.match(r.out + r.err, /NT_STATUS_ACCESS_DENIED|MEDIA_WRITE_PROTECTED/);
  await assert.rejects(fs.access(path.join(dirs.b, 'x.txt')));
});

test('comptes : visibilité par compte, verrouillage après 5 échecs, mot de passe jamais dans les traces', { skip }, async () => {
  const { rt, instance, dirs, events, ctx } = await setup({ a: { files: { 'a.txt': 'A' }, shareAccess: 'write' }, b: { files: { 'b.txt': 'B' }, shareAccess: 'write' } });
  const st = await rt.apply(await instance({
    authMode: 'users', accounts: 'alice:Alice-Pass-1\nbob:Bob-Pass-22',
    mounts: mountsJson({ name: 'ADMIN', source: 'file-manager:a', access: 'write', users: ['alice'] }, { name: 'COMMUN', source: 'file-manager:b', access: 'write' }),
  }));
  const port = st.cfg.port;
  const al = await client(port, 'ls', { user: 'alice', password: 'Alice-Pass-1' });
  assert.match(al.out, /ADMIN/); assert.match(al.out, /COMMUN/);
  const bo = await client(port, 'ls', { user: 'bob', password: 'Bob-Pass-22' });
  assert.doesNotMatch(bo.out, /ADMIN/, 'dossier réservé à alice'); assert.match(bo.out, /COMMUN/);
  for (let i = 0; i < 5; i++) assert.match((await client(port, 'ls', { user: 'alice', password: `mauvais-${i}` })).out + '', /^$|./s);
  const locked = await client(port, 'ls', { user: 'alice', password: 'Alice-Pass-1' });
  assert.match(locked.out + locked.err, /NT_STATUS_LOGON_FAILURE/, 'compte verrouillé même avec le bon mot de passe');
  const fine = await client(port, 'ls', { user: 'bob', password: 'Bob-Pass-22' });
  assert.match(fine.out, /COMMUN/, "le verrouillage d'alice n'affecte pas bob");
  const logs = await rt.logs('smb1', {});
  assert.ok(logs.some((l) => l.ok === false && l.user === 'alice') && logs.some((l) => l.ok === true && l.user === 'bob'));
  assert.ok(!JSON.stringify([logs, events, rt.status(st)]).match(/Alice-Pass|Bob-Pass|mauvais-/), 'aucun mot de passe dans journal, événements ou statut');
  // L'alerte « rafale d'échecs » se déclenche au seuil de l'instance (ici 3), une seule fois, sans détail d'identifiants.
  ctx.getInstanceAlertThreshold = async () => 3;
  await rt.sync({ id: 'smb1', name: 'smb1', satelliteId: null, config: { bindAddress: '127.0.0.1', port: st.cfg.port, authMode: 'users', accounts: 'alice:Alice-Pass-1', mounts: mountsJson({ name: 'ADMIN', source: 'file-manager:a', access: 'write' }) } });
  const alerts = events.filter((e) => e.type === 'smb-server.auth_failures');
  assert.equal(alerts.length, 1); assert.deepEqual(Object.keys(alerts[0].payload).sort(), ['count', 'instanceId']);
  await rt.sync({ id: 'smb1', name: 'smb1', satelliteId: null, config: { bindAddress: '127.0.0.1', port: st.cfg.port, authMode: 'users', accounts: 'alice:Alice-Pass-1', mounts: mountsJson({ name: 'ADMIN', source: 'file-manager:a', access: 'write' }) } });
  assert.equal(events.filter((e) => e.type === 'smb-server.auth_failures').length, 1, 'pas de répétition tant que la rafale dure');
  void dirs;
});

test('comptes OlogicOS : mot de passe de la fiche utilisateur, commun à deux partages ; désactivé ou sans mot de passe refusé', { skip }, async () => {
  const { rt, instance, ctx } = await setup({ a: { files: { 'a.txt': 'A' }, shareAccess: 'write' } });
  const { ntHash } = await import('../../../modules-pro/smb-server/backend/smb/crypto.js');
  const active = { u1: true, u2: true };
  const hashes = { u1: ntHash('Alice-Pass-1').toString('hex') }; // u2 : aucun mot de passe SMB défini
  ctx.users = {
    resolve: async (id) => (id in active ? { id, isActive: active[id], username: id === 'u1' ? 'alice' : 'bob' } : null),
    getNtHash: async (id) => hashes[id] ?? null,
  };
  const cfg = (id) => instance({ authMode: 'ologicos', ologicosUsers: 'u1,u2', mounts: mountsJson({ name: 'F1', source: 'file-manager:a', access: 'read' }) }, id);
  const st1 = await rt.apply(await cfg('smb1'));
  const st2 = await rt.apply(await cfg('smb2'));
  for (const st of [st1, st2]) assert.match((await client(st.cfg.port, 'ls', { user: 'alice', password: 'Alice-Pass-1' })).out, /F1/, 'même mot de passe sur chaque partage');
  const bob = await client(st1.cfg.port, 'ls', { user: 'bob', password: 'Bob-Pass-22' });
  assert.match(bob.out + bob.err, /NT_STATUS_LOGON_FAILURE/);
  hashes.u2 = ntHash('Bob-Pass-22').toString('hex');
  await rt.apply(await cfg('smb1'));
  assert.match((await client(st1.cfg.port, 'ls', { user: 'bob', password: 'Bob-Pass-22' })).out, /F1/, 'mot de passe défini après coup');
  active.u1 = false;
  await rt.apply(await cfg('smb1'));
  assert.deepEqual(rt.accountNames(st1), ['bob']);
  assert.ok(!JSON.stringify(rt.status(st1)).match(/Alice-Pass|Bob-Pass/));
});

test('sous-dossier utilisateur : identifiant stable (survit au changement de login), isolation, création à l\'accès, invité exclu', { skip }, async () => {
  const { rt, instance, dirs, ctx } = await setup({ a: { files: { 'base/.keep': '' }, shareAccess: 'write' } });
  const { ntHash } = await import('../../../modules-pro/smb-server/backend/smb/crypto.js');
  let login = 'alice';
  ctx.users = {
    resolve: async (id) => ({ id, isActive: true, username: id === 'u1' ? login : 'bob' }),
    getNtHash: async (id) => ntHash(id === 'u1' ? 'Alice-Pass-1' : 'Bob-Pass-22').toString('hex'),
  };
  const mk = () => instance({ authMode: 'ologicos', ologicosUsers: 'u1,u2', mounts: mountsJson({ name: 'HOME', source: 'file-manager:a', access: 'write', rootPath: 'base/deep', userFolder: true }) });
  assert.equal(parseMounts(mountsJson({ name: 'H', source: 'file-manager:a', access: 'read', userFolder: true })).mounts[0].userFolder, true);
  assert.ok(readConfig({ authMode: 'guest', mounts: mountsJson({ name: 'H', source: 'file-manager:a', access: 'read', userFolder: true }) }).errors.includes('MOUNT_USERFOLDER_GUEST'));
  const st = await rt.apply(await mk());
  const f = path.join(os.tmpdir(), `olo-uf-${process.pid}.txt`); await fs.writeFile(f, 'secret-alice'); cleanups.push(() => fs.rm(f, { force: true }));
  await client(st.cfg.port, `cd HOME; put ${f} mine.txt`, { user: 'alice', password: 'Alice-Pass-1' });
  assert.equal(await fs.readFile(path.join(dirs.a, 'base/deep/user-u1/mine.txt'), 'utf8'), 'secret-alice', 'dossier créé (racine comprise) à l\'accès');
  const bob = await client(st.cfg.port, 'cd HOME; ls', { user: 'bob', password: 'Bob-Pass-22' });
  assert.doesNotMatch(bob.out, /mine\.txt/, 'isolation entre utilisateurs');
  await fs.access(path.join(dirs.a, 'base/deep/user-u2'));
  login = 'alice2'; // le login change, l'identifiant non : mêmes fichiers
  await rt.apply(await mk());
  assert.match((await client(st.cfg.port, 'cd HOME; ls', { user: 'alice2', password: 'Alice-Pass-1' })).out, /mine\.txt/);
});

test('écoute : port occupé = résultat down puis reprise ; changement de port ; libération', { skip }, async () => {
  const { rt, instance, listeners } = await setup({ b: { files: {}, shareAccess: 'read' } });
  const blocker = net.createServer(); await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  const taken = blocker.address().port;
  const inst = await instance({ port: taken, mounts: mountsJson({ name: 'X', source: 'file-manager:b', access: 'read' }) });
  let st = await rt.apply(inst);
  assert.equal(st.listen.tcp.code, 'PORT_IN_USE');
  assert.equal((await rt.health(st, { force: true })).status, 'down');
  await new Promise((r) => blocker.close(r));
  st = await rt.apply(inst);
  assert.equal(st.listen.tcp.listening, true, 'le port libéré est repris');
  const moved = await freePort();
  st = await rt.apply({ ...inst, config: { ...inst.config, port: moved } });
  assert.equal(listeners.listening().map((l) => l.port).join(), String(moved));
  st = await rt.apply({ ...inst, config: { ...inst.config, mounts: '[]' } });
  assert.equal(st.bindError, 'INVALID_CONFIG'); assert.equal(listeners.listening().length, 0, 'configuration invalide : le port est fermé');
  st = await rt.apply(inst); await rt.release('smb1');
  assert.equal(listeners.listening().length, 0);
});

test('port partagé : deux instances sur le même port, listage des partages, comptes par partage, port fermé sans instance', { skip }, async () => {
  const { rt, instance, listeners } = await setup({ a: { files: { 'a.txt': 'A' }, shareAccess: 'read' }, b: { files: { 'b.txt': 'B' }, shareAccess: 'read' } });
  const i1 = await instance({ shareName: 'PUBLIC', authMode: 'guest', mounts: mountsJson({ name: 'X', source: 'file-manager:a', access: 'read' }) }, 'smb1');
  const i2 = { ...(await instance({ shareName: 'PRIVE', authMode: 'users', accounts: 'alice:motdepasse1', mounts: mountsJson({ name: 'Y', source: 'file-manager:b', access: 'read' }) }, 'smb2')) };
  i2.config.port = i1.config.port;
  const s1 = await rt.apply(i1); const s2 = await rt.apply(i2);
  assert.equal(s1.listen.tcp.listening, true); assert.equal(s2.listen.tcp.listening, true);
  assert.equal(listeners.listening().length, 1, 'un seul écouteur pour les deux instances');
  const port = i1.config.port;
  const lsv = (auth) => new Promise((resolve) => execFile('smbclient', ['-L', '127.0.0.1', '-p', String(port), '-m', 'SMB3', ...auth], { timeout: 20_000 }, (e, o, er) => resolve(String(o) + String(er))));
  const anon = await lsv(['-N']);
  assert.match(anon, /PUBLIC/); assert.doesNotMatch(anon, /PRIVE/, 'partage à comptes invisible sans identification');
  const alice = await lsv(['-U', 'alice%motdepasse1']);
  assert.match(alice, /PUBLIC/); assert.match(alice, /PRIVE/);
  const priv = await new Promise((resolve) => execFile('smbclient', ['//127.0.0.1/PRIVE', '-p', String(port), '-m', 'SMB3', '-U', 'alice%motdepasse1', '-c', 'ls'], { timeout: 20_000 }, (e, o, er) => resolve(String(o) + String(er))));
  assert.match(priv, /\bY\s+D/);
  const denied = await new Promise((resolve) => execFile('smbclient', ['//127.0.0.1/PRIVE', '-p', String(port), '-m', 'SMB3', '-N', '-c', 'ls'], { timeout: 20_000 }, (e, o, er) => resolve(String(o) + String(er))));
  assert.match(denied, /NT_STATUS_ACCESS_DENIED|LOGON_FAILURE/);
  // Libérer le propriétaire du port : l'autre instance reprend l'écoute.
  await rt.release('smb1');
  assert.equal(listeners.listening().length, 1); assert.equal(listeners.listening()[0].port, port);
  assert.match(await lsv(['-U', 'alice%motdepasse1']), /PRIVE/);
  await rt.release('smb2');
  assert.equal(listeners.listening().length, 0, 'aucune instance : le port est fermé');
});

test('port partagé : nom de partage en double = résultat down pour la seconde instance', { skip }, async () => {
  const { rt, instance } = await setup({ a: { files: {}, shareAccess: 'read' } });
  const m = mountsJson({ name: 'X', source: 'file-manager:a', access: 'read' });
  const i1 = await instance({ shareName: 'DOC', mounts: m }, 'smb1');
  const i2 = await instance({ shareName: 'doc', mounts: m }, 'smb2'); i2.config.port = i1.config.port;
  await rt.apply(i1); const s2 = await rt.apply(i2);
  const h = await rt.health(s2, { force: true });
  assert.equal(h.status, 'down'); assert.ok(h.issues.includes('SHARE_NAME_DUPLICATE'));
  await rt.release('smb1'); await rt.release('smb2');
});
