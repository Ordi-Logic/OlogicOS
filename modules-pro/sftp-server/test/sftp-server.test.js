// Module sftp-server + façade SSH du cœur : clés, runtime réel (service d'écoute TCP + stockage du cœur) face à un vrai client SSH/SFTP.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ssh2 from 'ssh2';
import { createListenerManager } from '../../../core/backend/src/listeners/index.js';
import { createStorageService } from '../../../core/backend/src/storage/service.js';
import { createMemoryAccessRepo } from '../../../core/backend/src/storage/access.js';
import { createScopedDb } from '../../../core/backend/src/module-loader/scoped-db.js';
import { createSshServerService, generateHostKey, fingerprint, parsePublicKey, publicKeyMatches } from '../../../core/backend/src/ssh-server/index.js';
import { createRuntime } from '../backend/runtime.js';
import { readConfig, parseAccountKeys } from '../backend/config.js';

const { Client, utils } = ssh2;
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

function fakeDb() {
  const cols = new Map();
  const make = () => {
    const rows = [];
    return {
      rows, createIndex: async () => 'ok',
      insertOne: async (d) => { rows.push(structuredClone(d)); return {}; },
      findOne: async (f) => structuredClone(rows.find((r) => Object.entries(f).every(([k, v]) => r[k] === v)) ?? null),
      updateOne: async (f, u) => { const r = rows.find((x) => Object.entries(f).every(([k, v]) => x[k] === v)); if (r) Object.assign(r, u.$set); else rows.push({ ...f, ...u.$set }); return {}; },
      find: () => { let r = [...rows]; const c = { sort(s) { const [[k, dir]] = Object.entries(s); r.sort((a, b) => (a[k] > b[k] ? 1 : -1) * dir); return c; }, limit(n) { r = r.slice(0, n); return c; }, toArray: async () => r.map((x) => structuredClone(x)) }; return c; },
    };
  };
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); } };
}

const FM = { federation: { files: { protocolKey: 'transport', operatorAccessKey: 'operatorAccess', aiAccessKey: 'aiAccess', serveAccessKey: 'serveAccess', shareAccessKey: 'shareAccess' } } };
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const mountsJson = (...m) => JSON.stringify(m);
const cryptoStub = { encrypt: (v) => ({ v: 1, ct: Buffer.from(String(v)).toString('base64') }), decrypt: (p) => Buffer.from(p.ct, 'base64').toString() };

async function setup(sourcesSpec, { users, instancesApi } = {}) {
  const registry = new Map([['file-manager', { moduleId: 'file-manager', status: 'loaded', manifest: FM }]]);
  const all = []; const dirs = {};
  for (const [id, { files = {}, shareAccess }] of Object.entries(sourcesSpec)) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), `olo-sftprt-${id}-`));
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
    moduleId: 'sftp-server', logger: { warn() {}, debug() {} }, db: createScopedDb(fakeDb(), 'sftp-server'), storage, listeners: listeners.forModule('sftp-server'),
    sshServer: createSshServerService().forModule('sftp-server'), crypto: cryptoStub, instances: instancesApi,
    events: { emit: (type, payload, o) => events.push({ type, payload, o }) }, getInstanceAlertThreshold: async () => null, users,
  };
  const rt = createRuntime(); rt.init(ctx);
  cleanups.push(async () => { await listeners.closeAll(); });
  const instance = async (config, id = 'sftp1') => ({ id, name: id, satelliteId: null, config: { bindAddress: '127.0.0.1', port: await freePort(), ...config } });
  return { rt, dirs, events, instance, listeners, ctx };
}

/** Client SSH + SFTP promisifié. */
function connect(port, opts) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    cleanups.push(async () => conn.end());
    conn.on('error', reject);
    conn.on('ready', () => conn.sftp((err, s) => {
      if (err) return reject(err);
      const p = (m) => (...a) => new Promise((res, rej) => s[m](...a, (e, r) => (e ? rej(e) : res(r))));
      resolve({ conn, sftp: s, readdir: p('readdir'), readFile: p('readFile'), writeFile: p('writeFile'), mkdir: p('mkdir'), rmdir: p('rmdir'), unlink: p('unlink'), rename: p('rename'), stat: p('stat') });
    }));
    conn.connect({ host: '127.0.0.1', port, readyTimeout: 8000, ...opts });
  });
}
const names = (l) => l.map((e) => e.filename).sort();
const keyPair = () => utils.generateKeyPairSync('ed25519');

// --- unitaires -----------------------------------------------------------------------------------------------------------

test('clés : analyse, empreinte, comparaison ; clé privée, type inconnu et RSA faible refusés', () => {
  const kp = keyPair();
  const p = parsePublicKey(`${kp.public.trim()} laptop`);
  assert.equal(p.type, 'ssh-ed25519'); assert.equal(p.comment, 'laptop'); assert.match(p.fingerprint, /^SHA256:/);
  assert.equal(fingerprint(kp.private), p.fingerprint, 'la clé privée donne la même empreinte que sa partie publique');
  assert.ok(publicKeyMatches([kp.public], p.blob));
  assert.ok(!publicKeyMatches([keyPair().public], p.blob));
  assert.equal(parsePublicKey(kp.private), null);
  assert.equal(parsePublicKey('ssh-dss AAAAB3NzaC1kc3M= x'), null);
  assert.equal(parsePublicKey('n’importe quoi'), null);
  assert.equal(parsePublicKey(`${kp.public.trim()}\nssh-rsa AAAA`), null, 'une seule ligne');
  assert.ok(fingerprint(generateHostKey()));
});

test('configuration : comptes à mot de passe et/ou clés, méthodes, clé d\'hôte du coffre', () => {
  const kp = keyPair();
  const mounts = mountsJson({ name: '', source: 'file-manager:a', access: 'read' });
  const ok = readConfig({ mounts, accounts: 'alice:motdepasse1', accountKeys: `bob ${kp.public.trim()} bob@pc` });
  assert.deepEqual(ok.errors, []); assert.equal(ok.cfg.allowedMethods, 'both'); assert.equal(ok.cfg.port, 2222);
  assert.ok(readConfig({ mounts }).errors.includes('NO_ACCOUNTS'));
  assert.ok(readConfig({ mounts, accounts: 'a:court' }).errors.includes('ACCOUNT_PASSWORD'));
  assert.ok(readConfig({ mounts, accountKeys: 'bob pas-une-cle' }).errors.includes('ACCOUNT_KEY'));
  assert.ok(readConfig({ mounts, accounts: 'alice:motdepasse1', hostKeySource: 'vault' }).errors.includes('HOSTKEY_MISSING'));
  assert.ok(readConfig({ mounts, accounts: 'alice:motdepasse1', port: 70000 }).errors.includes('PORT'));
  assert.equal(readConfig({ mounts, accounts: 'alice:motdepasse1', authMode: 'guest' }).cfg.authMode, 'users', 'pas d\'accès anonyme en SFTP');
  assert.equal(parseAccountKeys(`x ${kp.public.trim()}\nx ${keyPair().public.trim()}`).accountKeys[0].keys.length, 2);
  assert.ok(readConfig({ mounts, accounts: 'alice:motdepasse1', accountKeys: `ghost ${kp.public.trim()}`, authMode: 'users' }).errors.length === 0);
});

// --- runtime réel ----------------------------------------------------------------------------------------------------------

test('mot de passe : lecture/écriture, arbre racine + sous-montage, plafond de source, shell et exec refusés', async () => {
  const { rt, instance, dirs } = await setup({ a: { files: { 'a.txt': 'alpha', 'sub/b.txt': 'bravo' }, shareAccess: 'write' }, b: { files: { 'ro.txt': 'lecture' }, shareAccess: 'read' } });
  const st = await rt.apply(await instance({ accounts: 'alice:motdepasse1', mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'write' }, { name: 'docs', source: 'file-manager:b', access: 'write' }) }));
  assert.deepEqual(st.errors, []);
  const c = await connect(st.cfg.port, { username: 'alice', password: 'motdepasse1' });
  assert.deepEqual(names(await c.readdir('/')), ['a.txt', 'docs', 'sub']);
  assert.equal((await c.readFile('/a.txt')).toString(), 'alpha');
  assert.equal((await c.readFile('/sub/../sub/b.txt')).toString(), 'bravo');
  await c.writeFile('/new.txt', 'écrit');
  assert.equal(await fs.readFile(path.join(dirs.a, 'new.txt'), 'utf8'), 'écrit');
  await c.mkdir('/dir1'); await c.rename('/new.txt', '/dir1/moved.txt');
  assert.equal(await fs.readFile(path.join(dirs.a, 'dir1', 'moved.txt'), 'utf8'), 'écrit');
  await c.unlink('/dir1/moved.txt'); await c.rmdir('/dir1');
  assert.deepEqual(names(await c.readdir('/')), ['a.txt', 'docs', 'sub']);
  assert.equal((await c.readFile('/docs/ro.txt')).toString(), 'lecture');
  await assert.rejects(c.writeFile('/docs/x.txt', 'non'), 'source plafonnée à la lecture');
  await assert.rejects(c.unlink('/docs/ro.txt'));
  await assert.rejects(c.writeFile('/docs', 'x'), 'point de montage');
  await assert.rejects(c.readFile('/inexistant.txt'));
  await assert.rejects(c.unlink('/sub'), 'unlink refuse un dossier');
  await assert.rejects(c.rmdir('/a.txt'), 'rmdir refuse un fichier');
  await assert.rejects(c.readFile('/../../etc/passwd'), '`..` borné à la racine : /etc/passwd n\'existe pas dans l\'arbre');
  await assert.rejects(new Promise((res, rej) => c.conn.exec('id', (e, s) => (e ? rej(e) : s.on('close', res)))), 'exec refusé');
  await assert.rejects(new Promise((res, rej) => c.conn.shell((e, s) => (e ? rej(e) : res(s)))), 'shell refusé');
  assert.equal(st.stats.current().authOk, 1);
});

test('gros fichier : écriture par blocs, relecture, reprise après saut d\'offset, plafond maxFileMb', async () => {
  const { rt, instance, dirs } = await setup({ a: { files: {}, shareAccess: 'write' } });
  const st = await rt.apply(await instance({ accounts: 'alice:motdepasse1', maxFileMb: 1, mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'write' }) }));
  const c = await connect(st.cfg.port, { username: 'alice', password: 'motdepasse1' });
  const data = Buffer.alloc(900 * 1024, 'x'); data.writeUInt32BE(0xdeadbeef, 500_000);
  await c.writeFile('/big.bin', data);
  assert.equal((await fs.stat(path.join(dirs.a, 'big.bin'))).size, data.length);
  assert.ok(Buffer.compare(await c.readFile('/big.bin'), data) === 0);
  const part = await new Promise((res, rej) => { const chunks = []; c.sftp.createReadStream('/big.bin', { start: 499_998, end: 500_005 }).on('data', (d) => chunks.push(d)).on('end', () => res(Buffer.concat(chunks))).on('error', rej); });
  assert.equal(part.readUInt32BE(2), 0xdeadbeef);
  await assert.rejects(c.writeFile('/too-big.bin', Buffer.alloc(1_200_000, 'y')), 'au-delà de maxFileMb');
  await assert.rejects(fs.stat(path.join(dirs.a, 'too-big.bin')), 'rien n\'est publié');
});

test('mode protégé : mauvais mot de passe, verrouillage progressif, méthode désactivée, compte inconnu', async () => {
  const { rt, instance } = await setup({ a: { files: {}, shareAccess: 'write' } });
  const st = await rt.apply(await instance({ accounts: 'alice:motdepasse1', mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'read' }) }));
  await assert.rejects(connect(st.cfg.port, { username: 'alice', password: 'mauvais' }));
  await assert.rejects(connect(st.cfg.port, { username: 'inconnu', password: 'motdepasse1' }));
  for (let i = 0; i < 6; i++) await connect(st.cfg.port, { username: 'alice', password: 'mauvais' }).catch(() => {});
  await assert.rejects(connect(st.cfg.port, { username: 'alice', password: 'motdepasse1' }), 'verrouillé même avec le bon mot de passe');
  const log = await rt.logs('sftp1', {});
  assert.ok(log.some((l) => l.reason === 'LOCKED')); assert.ok(log.some((l) => l.reason === 'UNKNOWN_USER'));
  assert.ok(log.every((l) => !JSON.stringify(l).includes('motdepasse1')), 'jamais de mot de passe dans le journal');
  // Mots de passe désactivés.
  const st2 = await rt.apply({ ...(await instance({ accounts: 'zed:motdepasse1', allowedMethods: 'publickey', mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'read' }) }, 'sftp2')) });
  await assert.rejects(connect(st2.cfg.port, { username: 'zed', password: 'motdepasse1' }));
});

test('clé SSH : compte local, mauvaise clé, clé d\'un autre compte, compte à clé seule, retrait', async () => {
  const { rt, instance, dirs } = await setup({ a: { files: { 'f.txt': 'ok' }, shareAccess: 'write' } });
  const bob = keyPair(); const eve = keyPair(); const amy = keyPair();
  const mk = (accountKeys, extra = {}) => instance({ accounts: 'alice:motdepasse1', accountKeys, mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'write', userFolder: true }), ...extra });
  const base = await mk(`bob ${bob.public.trim()} bob@pc\namy ${amy.public.trim()}`);
  const st = await rt.apply(base);
  assert.deepEqual(st.errors, []); assert.deepEqual(rt.accountNames(st).sort(), ['alice', 'amy', 'bob']);
  const c = await connect(st.cfg.port, { username: 'bob', privateKey: bob.private });
  await c.writeFile('/mine.txt', 'bob');
  assert.equal(await fs.readFile(path.join(dirs.a, 'acct-bob', 'mine.txt'), 'utf8'), 'bob', 'dossier propre au compte');
  await assert.rejects(connect(st.cfg.port, { username: 'bob', privateKey: eve.private }), 'clé inconnue');
  await assert.rejects(connect(st.cfg.port, { username: 'bob', privateKey: amy.private }), 'clé d\'un autre compte');
  await assert.rejects(connect(st.cfg.port, { username: 'alice', privateKey: bob.private }), 'clé de bob sur le compte alice');
  await assert.rejects(connect(st.cfg.port, { username: 'amy', password: 'nimporte' }), 'compte à clé seule : pas de mot de passe');
  const amyC = await connect(st.cfg.port, { username: 'amy', privateKey: amy.private });
  assert.deepEqual(await amyC.readdir('/'), []);
  const log = await rt.logs('sftp1', {});
  assert.ok(log.some((l) => l.method === 'publickey' && l.ok)); assert.ok(log.some((l) => l.method === 'publickey' && !l.ok));
  assert.ok(log.every((l) => !JSON.stringify(l).includes('PRIVATE')));
  // Clé retirée → refusée à la reconnexion.
  await rt.apply({ ...base, config: { ...base.config, accountKeys: `amy ${amy.public.trim()}` } });
  await assert.rejects(connect(st.cfg.port, { username: 'bob', privateKey: bob.private }));
});

test('comptes OlogicOS : mot de passe du portail et clés du profil, 2FA refusé sauf option, comptes inactifs absents', async () => {
  const k1 = keyPair(); const k3 = keyPair();
  const users = {
    resolve: async (id) => ({
      u1: { id: 'u1', username: 'carol', isActive: true, sshPublicKeys: [k1.public.trim()], twoFactorEnabled: false },
      u2: { id: 'u2', username: 'dave', isActive: false, sshPublicKeys: [] },
      u3: { id: 'u3', username: 'erin', isActive: true, sshPublicKeys: [k3.public.trim()], twoFactorEnabled: true },
    }[id] ?? null),
    verifyPassword: async (id, pw, o = {}) => {
      if (id === 'u3') return pw !== 'portail-secret' ? { ok: false, reason: 'BAD_PASSWORD' } : o.allowTwoFactor ? { ok: true } : { ok: false, reason: 'TWO_FACTOR' };
      return id === 'u1' && pw === 'portail-secret' ? { ok: true } : { ok: false, reason: 'BAD_PASSWORD' };
    },
  };
  const { rt, instance } = await setup({ a: { files: {}, shareAccess: 'write' } }, { users });
  const base = await instance({ authMode: 'ologicos', ologicosUsers: 'u1,u2,u3', mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'write', userFolder: true }) });
  const st = await rt.apply(base);
  assert.deepEqual(st.errors, []); assert.deepEqual(rt.accountNames(st), ['carol', 'erin']);
  await assert.rejects(connect(st.cfg.port, { username: 'carol', password: 'faux' }));
  await assert.rejects(connect(st.cfg.port, { username: 'dave', password: 'portail-secret' }), 'compte inactif ignoré');
  await connect(st.cfg.port, { username: 'carol', password: 'portail-secret' });
  await connect(st.cfg.port, { username: 'carol', privateKey: k1.private });
  await assert.rejects(connect(st.cfg.port, { username: 'carol', privateKey: k3.private }), 'clé d\'un autre compte');
  await assert.rejects(connect(st.cfg.port, { username: 'erin', password: 'portail-secret' }), '2FA refusé par défaut (mot de passe)');
  await assert.rejects(connect(st.cfg.port, { username: 'erin', privateKey: k3.private }), '2FA refusé par défaut (clé)');
  const log = await rt.logs('sftp1', {});
  assert.deepEqual(log.filter((l) => l.user === 'erin' && !l.ok).map((l) => l.reason).sort(), ['TWO_FACTOR', 'TWO_FACTOR']);
  const st2 = await rt.apply({ ...base, config: { ...base.config, allowTwoFactor: true } });
  await connect(st2.cfg.port, { username: 'erin', privateKey: k3.private });
  const noCore = await setup({ a: { files: {}, shareAccess: 'write' } });
  const bad = await noCore.rt.apply(await noCore.instance({ authMode: 'ologicos', ologicosUsers: 'u1', mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'read' }) }));
  assert.ok(bad.errors.includes('OLOGICOS_UNAVAILABLE'));
});

test('clé d\'hôte : générée une fois et conservée, régénérable (événement), clé du coffre, clé illisible = invalide', async () => {
  const { rt, instance, events, ctx } = await setup({ a: { files: {}, shareAccess: 'write' } });
  const mounts = mountsJson({ name: '', source: 'file-manager:a', access: 'read' });
  const inst = await instance({ accounts: 'alice:motdepasse1', mounts });
  const st = await rt.apply(inst);
  const fp = st.hostKey.fingerprint;
  assert.match(fp, /^SHA256:/); assert.equal(st.hostKey.source, 'generated');
  let seen = null;
  const c = await connect(st.cfg.port, { username: 'alice', password: 'motdepasse1', hostVerifier: (key) => { seen = `SHA256:${(await_fp(key))}`; return true; } });
  assert.equal(seen, fp, 'l\'empreinte annoncée par le serveur est celle du statut');
  await c.conn.end();
  await rt.apply(inst);
  assert.equal(rt.get('sftp1').hostKey.fingerprint, fp, 'stable entre deux apply');
  const st2 = await rt.regenerateHostKey(inst);
  assert.notEqual(st2.hostKey.fingerprint, fp);
  assert.ok(events.some((e) => e.type === 'sftp-server.hostkey_changed'));
  const own = utils.generateKeyPairSync('ed25519');
  const st3 = await rt.apply({ ...inst, config: { ...inst.config, hostKeySource: 'vault', hostKeyPem: own.private } });
  assert.deepEqual(st3.errors, []); assert.equal(st3.hostKey.fingerprint, fingerprint(own.private));
  const st4 = await rt.apply({ ...inst, config: { ...inst.config, hostKeySource: 'vault', hostKeyPem: 'pas une clé' } });
  assert.ok(st4.errors.includes('HOSTKEY_INVALID'));
  const h = await rt.health(st4, { force: true });
  assert.equal(h.status, 'down');
  assert.ok(ctx);
});

test('réplication : la clé d\'hôte générée vit dans la config de l\'instance, tous les nœuds présentent la même empreinte', async () => {
  const stored = {}; // config « maître » partagée par les nœuds
  const api = { update: async (id, { config }) => { Object.assign(stored, config); } };
  const mounts = mountsJson({ name: '', source: 'file-manager:a', access: 'read' });
  const A = await setup({ a: { files: {}, shareAccess: 'write' } }, { instancesApi: api });
  const B = await setup({ a: { files: {}, shareAccess: 'write' } }, { instancesApi: api });
  const base = { accounts: 'alice:motdepasse1', mounts };
  const stA = await A.rt.apply(await A.instance(base));
  const fpA = stA.hostKey.fingerprint; // l'état renvoyé est vivant : on fige l'empreinte
  assert.ok(stored.hostKeyPem, 'clé persistée dans la config (secret chiffré par le cœur)');
  const stB = await B.rt.apply(await B.instance({ ...base, hostKeyPem: stored.hostKeyPem }));
  assert.equal(stB.hostKey.fingerprint, fpA);
  const before = stored.hostKeyPem;
  const st2 = await A.rt.regenerateHostKey(await A.instance({ ...base, hostKeyPem: before }));
  assert.notEqual(stored.hostKeyPem, before); assert.notEqual(st2.hostKey.fingerprint, fpA);
  // config relue encore périmée juste après : la nouvelle clé n'est pas abandonnée
  const st3 = await A.rt.apply(await A.instance({ ...base, hostKeyPem: before }));
  assert.equal(st3.hostKey.fingerprint, st2.hostKey.fingerprint);
});
function await_fp(key) { return fingerprint(`ssh-ed25519 ${key.toString('base64')}`)?.slice(7) ?? ''; }

test('configuration invalide : « down », jamais d\'exception ; port occupé = bind_failed ; désactivation ferme tout', async () => {
  const { rt, instance, events } = await setup({ a: { files: {}, shareAccess: 'write' } });
  const bad = await rt.apply(await instance({ accounts: 'a:court', mounts: '[]' }));
  assert.ok(bad.errors.length);
  assert.equal((await rt.health(bad, { force: true })).status, 'down');
  const busy = net.createServer(); await new Promise((r) => busy.listen(0, '127.0.0.1', r)); cleanups.push(async () => busy.close());
  const takenInst = await instance({ accounts: 'alice:motdepasse1', mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'read' }), port: busy.address().port }, 'sftp9');
  const taken = await rt.apply(takenInst);
  await rt.sync(takenInst);
  const h = await rt.health(taken, { force: true });
  assert.equal(h.status, 'down'); assert.ok(h.issues.includes('PORT_IN_USE'));
  assert.ok(events.some((e) => e.type === 'sftp-server.bind_failed'));
  const inst = await instance({ accounts: 'alice:motdepasse1', mounts: mountsJson({ name: '', source: 'file-manager:a', access: 'read' }) }, 'sftp3');
  const ok = await rt.apply(inst);
  const c = await connect(ok.cfg.port, { username: 'alice', password: 'motdepasse1' });
  const closed = new Promise((r) => c.conn.once('close', r));
  await rt.release('sftp3');
  await closed;
  await assert.rejects(connect(ok.cfg.port, { username: 'alice', password: 'motdepasse1' }));
});
