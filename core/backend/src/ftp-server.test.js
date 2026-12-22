// Module ftp-server : moteur (arbre de montages), configuration et runtime réel (service d'écoute TCP + stockage du cœur) face à un vrai client FTP.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { Client } from 'basic-ftp';
import { createListenerManager } from './listeners/index.js';
import { createStorageService } from './storage/service.js';
import { createMemoryAccessRepo } from './storage/access.js';
import { createScopedDb } from './module-loader/scoped-db.js';
import { createRuntime } from '../../../modules-homelab/ftp-server/backend/runtime.js';
import { readConfig, parseMounts, parseAccounts } from '../../../modules-homelab/ftp-server/backend/config.js';
import { createTree, resolvePath, FtpError } from '../../../modules-homelab/ftp-server/backend/ftp/vfs.js';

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
const mountsJson = (...m) => JSON.stringify(m);

async function setup(sourcesSpec, { users } = {}) {
  const registry = new Map([['file-manager', { moduleId: 'file-manager', status: 'loaded', manifest: FM }]]);
  const all = []; const dirs = {};
  for (const [id, { files = {}, shareAccess }] of Object.entries(sourcesSpec)) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), `olo-ftprt-${id}-`));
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
    moduleId: 'ftp-server', logger: { warn() {}, debug() {} }, db: createScopedDb(fakeDb(), 'ftp-server'), storage, listeners: listeners.forModule('ftp-server'),
    events: { emit: (type, payload, o) => events.push({ type, payload, o }) }, getInstanceAlertThreshold: async () => null, users,
  };
  const rt = createRuntime(); rt.init(ctx);
  cleanups.push(async () => { await listeners.closeAll(); });
  const instance = async (config, id = 'ftp1') => {
    const pmin = await freePort();
    return { id, name: id, satelliteId: null, config: { bindAddress: '127.0.0.1', port: await freePort(), passiveMinPort: Math.max(1024, pmin), passiveMaxPort: Math.max(1024, pmin) + 20, ...config } };
  };
  return { rt, dirs, events, instance, listeners, ctx };
}

async function connect(port, { user = 'anonymous', password = 'x@y', secure = false } = {}) {
  const c = new Client(15_000);
  cleanups.push(async () => c.close());
  await c.access({ host: '127.0.0.1', port, user, password, secure, secureOptions: { rejectUnauthorized: false } });
  return c;
}
const text = async (c, p) => { let out = ''; await c.downloadTo(new Writable({ write(chunk, _e, cb) { out += chunk; cb(); } }), p); return out; };
const put = (c, content, p) => c.uploadFrom(Readable.from([Buffer.from(content)]), p);
const reply = async (c, cmd) => { try { return (await c.send(cmd)).code; } catch (e) { return e.code; } };

// --- unitaires ---------------------------------------------------------------------------------------------------------

test('chemins : `..` résolu lexicalement, jamais au-delà de la racine ; caractères interdits refusés', () => {
  assert.deepEqual(resolvePath(['a', 'b'], '../c'), ['a', 'c']);
  assert.deepEqual(resolvePath(['a'], '/../../x'), ['x']);
  assert.deepEqual(resolvePath([], 'a//b/./c'), ['a', 'b', 'c']);
  for (const bad of ['a\0b', 'a\\b', 'x'.repeat(300)]) assert.throws(() => resolvePath([], bad), FtpError);
});

test('configuration : montages en arbre (racine vide), comptes, TLS et plage passive', () => {
  assert.deepEqual(parseMounts(mountsJson({ name: '', source: 'file-manager:a', access: 'read' }, { name: 'docs', source: 'file-manager:b', access: 'write' })).errors, []);
  assert.deepEqual(parseMounts(mountsJson({ name: '', source: 'file-manager:a', access: 'read' }, { name: '/', source: 'file-manager:b', access: 'read' })).errors, ['MOUNT_ROOT_DUP']);
  assert.deepEqual(parseMounts(mountsJson({ name: 'a', source: 'file-manager:a', access: 'read' }, { name: 'A', source: 'file-manager:b', access: 'read' })).errors, ['MOUNT_DUP']);
  assert.deepEqual(parseMounts(mountsJson({ name: '../x', source: 'file-manager:a', access: 'read' })).errors, ['MOUNT_PATH']);
  assert.deepEqual(parseMounts(mountsJson({ name: 'a/b/c/d/e', source: 'file-manager:a', access: 'read' })).errors, ['MOUNT_PATH']);
  assert.deepEqual(parseMounts(mountsJson({ name: 'media/photos', source: 'file-manager:a', access: 'read' })).mounts[0].path, ['media', 'photos']);
  assert.deepEqual(parseAccounts('anonymous:motdepasse1').errors, ['ACCOUNT_NAME']);
  const ok = { mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'read' }) };
  assert.deepEqual(readConfig(ok).errors, []);
  assert.ok(readConfig({ ...ok, tlsMode: 'required' }).errors.includes('TLS_CERT_MISSING'));
  assert.ok(readConfig({ ...ok, passiveMinPort: 50000, passiveMaxPort: 49000 }).errors.includes('PASSIVE_RANGE'));
  assert.ok(readConfig({ ...ok, passiveMinPort: 20000, passiveMaxPort: 30000 }).errors.includes('PASSIVE_RANGE'), '1000 ports max');
  assert.ok(readConfig({ ...ok, publicHost: 'bad host!' }).errors.includes('PUBLIC_HOST'));
  assert.ok(readConfig({ ...ok, authMode: 'users' }).errors.includes('NO_ACCOUNTS'));
});

test('arbre : plus long préfixe, masquage, dossiers virtuels, protections des points de montage', async () => {
  const calls = [];
  const view = (name, files) => ({
    stat: async (p) => { if (p === '') return { type: 'dir', name: '' }; if (files[p]) return { type: 'file', size: files[p].length, name: p.split('/').at(-1) }; if (Object.keys(files).some((k) => k.startsWith(`${p}/`))) return { type: 'dir', name: p }; throw Object.assign(new Error('x'), { code: 'NOT_FOUND' }); },
    listAll: async (p) => { calls.push([name, p]); const pre = p ? `${p}/` : ''; return Object.keys(files).filter((k) => k.startsWith(pre) && !k.slice(pre.length).includes('/')).map((k) => ({ name: k.slice(pre.length), type: 'file', size: 1 })).concat(p === '' && name === 'root' ? [{ name: 'docs', type: 'dir', size: 0 }] : []); },
    remove: async () => {}, mkdir: async () => {}, rename: async () => {},
  });
  const root = view('root', { 'r.txt': 'r', 'docs/old.txt': 'old' });
  const docs = view('docs', { 'd.txt': 'dd' });
  const photos = view('photos', { 'p.jpg': 'ppp' });
  const t = createTree([
    { path: [], level: 'write', open: async () => root },
    { path: ['docs'], level: 'read', open: async () => docs },
    { path: ['media', 'photos'], level: 'write', open: async () => photos },
  ]);
  const names = async (segs) => (await t.listDir(segs)).map((e) => `${e.name}:${e.type}`).sort();
  assert.deepEqual(await names([]), ['docs:dir', 'media:dir', 'r.txt:file'], 'le montage masque le dossier homonyme, `media` est virtuel');
  assert.deepEqual(await names(['docs']), ['d.txt:file'], 'le contenu de la racine sous `docs` est masqué');
  assert.deepEqual(await names(['media']), ['photos:dir']);
  assert.equal((await t.stat(['media'])).virtual, true);
  assert.equal((await t.stat(['media', 'photos', 'p.jpg'])).size, 3);
  await assert.rejects(t.stat(['docs', 'old.txt']), (e) => e.code === 'NOT_FOUND');
  assert.throws(() => t.target(['docs', 'x']), (e) => e.code === 'READ_ONLY');
  assert.throws(() => t.target(['docs']), (e) => e.code === 'MOUNT_POINT');
  assert.throws(() => t.target(['media']), (e) => e.code === 'MOUNT_POINT', 'dossier virtuel intermédiaire protégé');
  assert.throws(() => t.target([]), (e) => e.code === 'ROOT');
  assert.throws(() => t.rename(['r.txt'], ['media', 'photos', 'r.txt']), (e) => e.code === 'CROSS_MOUNT');
  assert.deepEqual(t.rename(['a'], ['b']).to, 'b');
  const noRoot = createTree([{ path: ['x'], level: 'write', open: async () => root }]);
  assert.deepEqual(await names2(noRoot), ['x:dir']);
  assert.throws(() => noRoot.target(['y']), (e) => e.code === 'NO_MOUNT', 'sans racine, rien ne s\'écrit hors des montages');
});
const names2 = async (t) => (await t.listDir([])).map((e) => `${e.name}:${e.type}`);

// --- runtime réel ------------------------------------------------------------------------------------------------------------

test('anonyme : arbre racine + sous-montage, lecture/écriture, plafond de source, PORT refusé', async () => {
  const { rt, instance, dirs } = await setup({
    a: { files: { 'top.txt': 'top', 'docs/masque.txt': 'x' }, shareAccess: 'write' },
    b: { files: { 'b.txt': 'B-content' }, shareAccess: 'write' },
    c: { files: { 'c.txt': 'C' }, shareAccess: 'read' },
  });
  const st = await rt.apply(await instance({
    allowGuestWrite: true,
    mounts: mountsJson(
      { name: '', source: 'file-manager:a', access: 'write' },
      { name: 'docs', source: 'file-manager:b', access: 'write' },
      { name: 'media/ro', source: 'file-manager:c', access: 'write' }, // plafonné en lecture par la source
    ),
  }));
  assert.deepEqual(st.errors, []); assert.equal(st.listen.tcp.listening, true);
  const c = await connect(st.cfg.port);
  assert.deepEqual((await c.list('/')).map((e) => e.name).sort(), ['docs', 'media', 'top.txt']);
  assert.deepEqual((await c.list('/docs')).map((e) => e.name), ['b.txt'], 'sous-montage : autre source, dossier racine masqué');
  assert.equal(await text(c, '/docs/b.txt'), 'B-content');
  assert.equal(await text(c, 'top.txt'), 'top');
  await put(c, 'nouveau', '/n.txt'); assert.equal(await fs.readFile(path.join(dirs.a, 'n.txt'), 'utf8'), 'nouveau');
  await put(c, 'dans-b', '/docs/w.txt'); assert.equal(await fs.readFile(path.join(dirs.b, 'w.txt'), 'utf8'), 'dans-b');
  await assert.rejects(put(c, 'non', '/media/ro/refuse.txt'));
  await assert.rejects(fs.access(path.join(dirs.c, 'refuse.txt')));
  assert.equal(await reply(c, 'RNFR n.txt') , 350);
  assert.equal(await reply(c, 'RNTO /docs/n.txt'), 550, 'renommage entre montages refusé');
  assert.equal(await reply(c, 'RMD /docs'), 550, 'point de montage protégé');
  assert.equal(await reply(c, 'RMD /media'), 550, 'dossier virtuel protégé');
  assert.equal(await reply(c, 'PORT 127,0,0,1,200,10'), 502, 'mode actif refusé (anti-bounce)');
  assert.equal(await reply(c, 'CWD /../../etc'), 550, '`..` ne sort pas de l’arbre');
  await c.cd('/docs'); assert.equal(await c.pwd(), '/docs');
  await c.rename('w.txt', 'w2.txt'); await c.remove('w2.txt');
  await c.ensureDir('/sub/deep'); await c.cd('/'); await c.removeDir('/sub');
  assert.equal(await text(c, '/docs/b.txt'), 'B-content');
  const h = await rt.health(st, { force: true });
  assert.equal(h.status, 'ok');
});

test('REST, APPE, SIZE/MDTM, annulation de la source absente', async () => {
  const { rt, instance } = await setup({ a: { files: { 'f.txt': '0123456789' }, shareAccess: 'write' } });
  const st = await rt.apply(await instance({ allowGuestWrite: true, mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'write' }) }));
  const c = await connect(st.cfg.port);
  let out = ''; await c.downloadTo(new Writable({ write(ch, _e, cb) { out += ch; cb(); } }), 'f.txt', 4);
  assert.equal(out, '456789', 'reprise à l\'octet 4');
  await c.appendFrom(Readable.from([Buffer.from('AB')]), 'f.txt');
  assert.equal(await text(c, 'f.txt'), '0123456789AB');
  assert.equal(await c.size('f.txt'), 12);
  assert.ok((await c.lastMod('f.txt')) instanceof Date);
  await assert.rejects(c.size('absent.txt'));
});

test('mode protégé : mauvais mot de passe, verrouillage, anonyme refusé, comptes réservés', async () => {
  const { rt, instance } = await setup({ a: { files: { 'f.txt': 'F' }, shareAccess: 'write' }, b: { files: { 'secret.txt': 'S' }, shareAccess: 'read' } });
  const st = await rt.apply(await instance({
    authMode: 'users', accounts: 'alice:motdepasse1\nbob:motdepasse2',
    mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'write' }, { name: 'priv', source: 'file-manager:b', access: 'read', users: ['alice'] }),
  }));
  assert.deepEqual(st.errors, []);
  await assert.rejects(connect(st.cfg.port, { user: 'anonymous' }), 'anonyme refusé en mode protégé');
  await assert.rejects(connect(st.cfg.port, { user: 'alice', password: 'faux' }));
  const bob = await connect(st.cfg.port, { user: 'bob', password: 'motdepasse2' });
  assert.ok(!(await bob.list('/')).some((e) => e.name === 'priv'), 'dossier réservé invisible aux autres comptes');
  assert.equal(await reply(bob, 'CWD /priv'), 550);
  const alice = await connect(st.cfg.port, { user: 'ALICE', password: 'motdepasse1' });
  assert.equal(await text(alice, '/priv/secret.txt'), 'S');
  for (let i = 0; i < 5; i++) await connect(st.cfg.port, { user: 'bob', password: 'mauvais' }).catch(() => {});
  await assert.rejects(connect(st.cfg.port, { user: 'bob', password: 'motdepasse2' }), 'compte verrouillé après 5 échecs');
  const log = await rt.logs('ftp1', {});
  assert.ok(log.some((l) => l.locked) && log.every((l) => !JSON.stringify(l).includes('motdepasse')), 'aucun mot de passe dans le journal');
});

test('sous-dossier par utilisateur : racine et sous-montage, identifiant stable, isolation', async () => {
  const { rt, instance, dirs } = await setup({ a: { files: {}, shareAccess: 'write' }, b: { files: {}, shareAccess: 'write' } });
  const st = await rt.apply(await instance({
    authMode: 'users', accounts: 'alice:motdepasse1\nbob:motdepasse2',
    mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'write', userFolder: true }, { name: 'shared', source: 'file-manager:b', access: 'write' }, { name: 'perso', source: 'file-manager:b', access: 'write', userFolder: true, rootPath: 'p' }),
  }));
  assert.deepEqual(st.errors, []);
  const alice = await connect(st.cfg.port, { user: 'alice', password: 'motdepasse1' });
  await put(alice, 'A', '/a.txt'); await put(alice, 'P', '/perso/p.txt'); await put(alice, 'S', '/shared/s.txt');
  assert.equal(await fs.readFile(path.join(dirs.a, 'acct-alice', 'a.txt'), 'utf8'), 'A');
  assert.equal(await fs.readFile(path.join(dirs.b, 'p', 'acct-alice', 'p.txt'), 'utf8'), 'P');
  assert.equal(await fs.readFile(path.join(dirs.b, 's.txt'), 'utf8'), 'S');
  const bob = await connect(st.cfg.port, { user: 'bob', password: 'motdepasse2' });
  assert.deepEqual((await bob.list('/')).map((e) => e.name).sort(), ['perso', 'shared'], 'rien de la racine d\'Alice');
  assert.deepEqual(await bob.list('/perso'), []);
  assert.equal(await text(bob, '/shared/s.txt'), 'S');
});

test('comptes OlogicOS : mot de passe vérifié par le cœur, comptes 2FA/inactifs absents', async () => {
  const verified = [];
  const users = {
    resolve: async (id) => ({ u1: { id: 'u1', username: 'carol', isActive: true }, u2: { id: 'u2', username: 'dave', isActive: false }, u3: { id: 'u3', username: 'erin', isActive: true } }[id] ?? null),
    verifyPassword: async (id, pw, o = {}) => {
      verified.push(id);
      if (id === 'u3') return pw !== 'portail-secret' ? { ok: false, reason: 'BAD_PASSWORD' } : o.allowTwoFactor ? { ok: true } : { ok: false, reason: 'TWO_FACTOR' }; // compte avec 2FA
      return id === 'u1' && pw === 'portail-secret' ? { ok: true } : { ok: false, reason: 'BAD_PASSWORD' };
    },
  };
  const { rt, instance, dirs } = await setup({ a: { files: {}, shareAccess: 'write' } }, { users });
  const base = await instance({ authMode: 'ologicos', ologicosUsers: 'u1,u2,u3', mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'write', userFolder: true }) });
  const inst2 = () => base;
  const st = await rt.apply(await instance({ authMode: 'ologicos', ologicosUsers: 'u1,u2,u3', mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'write', userFolder: true }) }));
  assert.deepEqual(st.errors, []); assert.deepEqual(rt.accountNames(st), ['carol', 'erin']);
  await assert.rejects(connect(st.cfg.port, { user: 'carol', password: 'faux' }));
  await assert.rejects(connect(st.cfg.port, { user: 'dave', password: 'portail-secret' }), 'compte inactif ignoré');
  await assert.rejects(connect(st.cfg.port, { user: 'inconnu', password: 'portail-secret' }));
  assert.ok(!verified.includes('u2'));
  await assert.rejects(connect(st.cfg.port, { user: 'erin', password: 'portail-secret' }), 'compte 2FA refusé par défaut');
  const log = await rt.logs('ftp1', {});
  const why = (u) => log.filter((l) => l.user === u && !l.ok).map((l) => l.reason);
  assert.deepEqual(why('erin'), ['TWO_FACTOR']); assert.deepEqual(why('carol'), ['BAD_PASSWORD']); assert.deepEqual(why('dave'), ['UNKNOWN_USER']); assert.deepEqual(why('inconnu'), ['UNKNOWN_USER']);
  assert.ok(log.every((l) => !JSON.stringify(l).includes('portail-secret')), 'jamais de mot de passe dans le journal');
  const st2 = await rt.apply({ ...inst2(), config: { ...inst2().config, allowTwoFactor: true } });
  const erin = await connect(st2.cfg.port, { user: 'erin', password: 'portail-secret' }); await erin.close();
  const c = await connect(st.cfg.port, { user: 'carol', password: 'portail-secret' });
  await put(c, 'x', '/x.txt');
  assert.equal(await fs.readFile(path.join(dirs.a, 'user-u1', 'x.txt'), 'utf8'), 'x', 'dossier = identifiant stable, pas le login');
  const noCore = await setup({ a: { files: {}, shareAccess: 'write' } });
  const bad = await noCore.rt.apply(await noCore.instance({ authMode: 'ologicos', ologicosUsers: 'u1', mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'read' }) }));
  assert.ok(bad.errors.includes('OLOGICOS_UNAVAILABLE'));
});

test('groupes OlogicOS : membres actifs ajoutés aux comptes listés, dédoublonnés, compte de service inclus', async () => {
  const members = { g1: ['u1', 'u4'], g2: ['u1', 'u5'] };
  const info = { u1: { username: 'carol', isActive: true }, u4: { username: 'svc', isActive: true, serviceOnly: true }, u5: { username: 'zoe', isActive: false } };
  const users = {
    resolve: async (id) => (info[id] ? { id, ...info[id] } : null),
    resolveGroup: async (gid) => (members[gid] ? { id: gid, name: gid, memberIds: members[gid] } : null),
    verifyPassword: async (id, pw) => (pw === 'portail-secret' ? { ok: true } : { ok: false, reason: 'BAD_PASSWORD' }),
  };
  const { rt, instance } = await setup({ a: { files: {}, shareAccess: 'write' } }, { users });
  const mounts = mountsJson({ name: '', source: 'file-manager:a', access: 'read' });
  const st = await rt.apply(await instance({ authMode: 'ologicos', ologicosGroups: 'g1,g2,absent', mounts }));
  assert.deepEqual(st.errors, []);
  assert.deepEqual(rt.accountNames(st).sort(), ['carol', 'svc'], 'zoe inactive exclue, carol dédoublonnée');
  const c = await connect(st.cfg.port, { user: 'svc', password: 'portail-secret' }); await c.close();
  const st2 = await rt.apply(await instance({ authMode: 'ologicos', ologicosUsers: 'u5', ologicosGroups: 'g1', mounts }));
  assert.deepEqual(rt.accountNames(st2).sort(), ['carol', 'svc'], 'utilisateur individuel inactif ignoré, groupe conservé');
  const bad = await rt.apply(await instance({ authMode: 'ologicos', ologicosGroups: 'bad id!', mounts }));
  assert.ok(bad.errors.includes('OLOGICOS_GROUP_ID'));
});

function selfSigned() {
  const dir = execFileSync('mktemp', ['-d']).toString().trim();
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${dir}/k.pem`, '-out', `${dir}/c.pem`, '-days', '30', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  return Promise.all([fs.readFile(`${dir}/c.pem`, 'utf8'), fs.readFile(`${dir}/k.pem`, 'utf8')]).finally(() => fs.rm(dir, { recursive: true, force: true }));
}

test('FTPS explicite : AUTH TLS + PROT P ; mode obligatoire refuse le clair', async () => {
  const [certificatePem, privateKeyPem] = await selfSigned();
  const { rt, instance } = await setup({ a: { files: { 'f.txt': 'chiffré' }, shareAccess: 'write' } });
  const st = await rt.apply(await instance({ tlsMode: 'required', certificatePem, privateKeyPem, allowGuestWrite: true, mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'write' }) }));
  assert.deepEqual(st.errors, []);
  await assert.rejects(connect(st.cfg.port), 'TLS obligatoire : connexion en clair refusée');
  const c = await connect(st.cfg.port, { secure: true });
  assert.equal(await text(c, 'f.txt'), 'chiffré');
  await put(c, 'sécurisé', '/s.txt'); assert.equal(await text(c, '/s.txt'), 'sécurisé');
  const h = await rt.health(st, { force: true });
  assert.equal(h.status, 'ok'); assert.ok(rt.status(st).certNotAfter);
  // certificat illisible = configuration invalide, jamais d'exception
  const bad = await rt.apply(await instance({ tlsMode: 'optional', certificatePem: 'nope', privateKeyPem: 'nope', mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'read' }) }, 'ftp2'));
  assert.ok(bad.errors.includes('TLS_CERT_INVALID'));
});

test('FTPS auto-signé : certificat généré, conservé, régénérable ; en mémoire seulement sans clé maîtresse (satellite)', async () => {
  const { rt, instance, ctx } = await setup({ a: { files: { 'f.txt': 'auto' }, shareAccess: 'write' } });
  const crypto = { encrypt: (v, aad) => `enc|${aad}|${Buffer.from(v).toString('base64')}`, decrypt: (v, aad) => { const [, a, b] = v.split('|'); assert.equal(a, aad); return Buffer.from(b, 'base64').toString(); } };
  ctx.crypto = crypto; // maître : clé disponible
  const store = new Map();
  ctx.db = { forInstance: () => ({ collection: () => ({ findOne: async () => store.get('selfsigned') ?? null, updateOne: async (_f, u) => { store.set('selfsigned', u.$set); return {}; }, insertOne: async () => ({}) }) }) };
  const inst = await instance({ tlsMode: 'required', tlsSource: 'selfsigned', allowGuestWrite: true, publicHost: '127.0.0.1', mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'write' }) });
  assert.deepEqual(readConfig(inst.config).errors, [], 'aucun certificat à fournir');
  const st = await rt.apply(inst);
  assert.deepEqual(st.errors, []); assert.ok(rt.status(st).certNotAfter); assert.equal(rt.status(st).tlsSource, 'selfsigned');
  const c = await connect(st.cfg.port, { secure: true });
  assert.equal(await text(c, 'f.txt'), 'auto');
  const first = store.get('selfsigned').payload;
  assert.ok(!first.includes('BEGIN'), 'stocké chiffré');
  await rt.apply(inst); assert.equal(store.get('selfsigned').payload, first, 'conservé d\'un apply à l\'autre');
  const st2 = await rt.regenerateCert(inst);
  assert.notEqual(store.get('selfsigned').payload, first, 'régénéré'); assert.deepEqual(st2.errors, []);
  await assert.rejects(connect(st.cfg.port), 'FTPS obligatoire toujours imposé');
  // Satellite : pas de clé maîtresse → certificat en mémoire, serveur fonctionnel.
  const sat = await setup({ a: { files: { 'f.txt': 'sat' }, shareAccess: 'write' } });
  sat.ctx.crypto = { encrypt() { throw new Error('UNAVAILABLE_ON_SATELLITE'); }, decrypt() { throw new Error('UNAVAILABLE_ON_SATELLITE'); } };
  sat.ctx.db = { forInstance: () => ({ collection: () => ({ findOne: async () => null, updateOne: async () => { throw new Error('UNAVAILABLE_ON_SATELLITE'); }, insertOne: async () => ({}) }) }) };
  const sst = await sat.rt.apply(await sat.instance({ tlsMode: 'optional', tlsSource: 'selfsigned', allowGuestWrite: true, mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'write' }) }));
  assert.deepEqual(sst.errors, []);
  const sc = await connect(sst.cfg.port, { secure: true });
  assert.equal(await text(sc, 'f.txt'), 'sat');
  const mem = sst.volatileCert; assert.ok(mem?.certificatePem);
  await sat.rt.apply(await sat.instance({ tlsMode: 'optional', tlsSource: 'selfsigned', allowGuestWrite: true, mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'write' }) }));
});

test('passif : plage épuisée → 425, ports libérés après transfert, désactivation ferme tout', async () => {
  const { rt, instance, listeners } = await setup({ a: { files: { 'f.txt': 'F' }, shareAccess: 'read' } });
  const inst = await instance({ mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'read' }) });
  inst.config.passiveMaxPort = inst.config.passiveMinPort; // un seul port passif
  const st = await rt.apply(inst);
  const c = await connect(st.cfg.port);
  for (let i = 0; i < 3; i++) assert.equal(await text(c, 'f.txt'), 'F');
  const held = await st.pool.open('127.0.0.1'); // occupe l'unique port passif
  assert.ok(held); assert.equal(await st.pool.open('127.0.0.1'), null, 'plage saturée');
  await assert.rejects(text(c, 'f.txt'), (e) => e.code === 425, 'plage épuisée : 425');
  held.close();
  assert.equal(await text(c, 'f.txt'), 'F', 'le port rendu est de nouveau utilisable');
  await c.close();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(st.pool.active, 0, 'port passif rendu après chaque transfert');
  assert.deepEqual(listeners.listening().filter((l) => l.port === inst.config.passiveMinPort), [], 'plus aucune écoute passive');
  await rt.release('ftp1');
  assert.equal(listeners.listening().filter((l) => l.port === inst.config.port).length, 0);
});

test('configuration invalide : résultat « down », jamais d\'exception ; port occupé = bind_failed', async () => {
  const { rt, instance } = await setup({ a: { files: {}, shareAccess: 'read' } });
  const bad = await rt.apply(await instance({ mounts: '[]' }));
  assert.ok(bad.errors.includes('MOUNTS_EMPTY'));
  assert.equal((await rt.health(bad, { force: true })).status, 'down');
  const busy = net.createServer(); await new Promise((r) => busy.listen(0, '127.0.0.1', r)); cleanups.push(() => new Promise((r) => busy.close(r)));
  const st = await rt.apply({ ...(await instance({ mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'read' }) }, 'ftp3')), config: { bindAddress: '127.0.0.1', port: busy.address().port, passiveMinPort: 45000, passiveMaxPort: 45010, mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'read' }) } });
  const h = await rt.health(st, { force: true });
  assert.equal(h.status, 'down'); assert.ok(h.issues.includes('PORT_IN_USE'));
});

test('PASV : OLOGICOS_PUBLIC_HOST sert de repli à publicHost ; le réglage d\'instance reste prioritaire', async () => {
  const { rt, instance } = await setup({ a: { files: {}, shareAccess: 'write' } });
  const m = mountsJson({ name: '', source: 'file-manager:a', access: 'read' });
  const prev = process.env.OLOGICOS_PUBLIC_HOST;
  try {
    process.env.OLOGICOS_PUBLIC_HOST = '203.0.113.7';
    const st = await rt.apply(await instance({ mounts: m }));
    assert.equal(st.publicIp, '203.0.113.7');
    const st2 = await rt.apply(await instance({ mounts: m, publicHost: '198.51.100.9' }));
    assert.equal(st2.publicIp, '198.51.100.9');
    delete process.env.OLOGICOS_PUBLIC_HOST;
    assert.equal((await rt.apply(await instance({ mounts: m }))).publicIp, null);
  } finally { if (prev === undefined) delete process.env.OLOGICOS_PUBLIC_HOST; else process.env.OLOGICOS_PUBLIC_HOST = prev; }
});
