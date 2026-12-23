// Module nodejs-pm2 : archives, .env, réglages PM2, commandes, alertes, puis le vrai chargeur de modules face à un
// faux connecteur SSH en mémoire (aucune commande n'est exécutée).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import { inspectZip } from '../../../modules-pro/nodejs-pm2/backend/zip.js';
import * as E from '../../../modules-pro/nodejs-pm2/backend/envfile.js';
import { normSettings, detectSettings, buildEcosystem } from '../../../modules-pro/nodejs-pm2/backend/ecosystem.js';
import { exposures, syncProjects } from '../../../modules-pro/nodejs-pm2/backend/expose.js';
import { createExposureService, createMemoryIntentStore } from './exposure/index.js';
import { q, commandFor } from '../../../modules-pro/nodejs-pm2/backend/runner.js';
import { normConfig, hostPortOf, publishedPorts, MASK } from '../../../modules-pro/nodejs-pm2/backend/validate.js';
import { dockerfile, dockerRunScript, containerSpec } from '../../../modules-pro/nodejs-pm2/backend/provision.js';
import { track, stateOf } from '../../../modules-pro/nodejs-pm2/backend/status.js';

const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

/** Archive ZIP minimale (sans compression ni CRC) : [{ name, data?, mode? }]. */
function makeZip(files) {
  const locals = []; const central = []; let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name); const data = Buffer.from(f.data ?? '');
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE((3 << 8) | 20, 4); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(((f.mode ?? 0o100644) << 16) >>> 0, 38); c.writeUInt32LE(offset, 42);
    locals.push(h, name, data); central.push(c, name); offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('zip : racine ou dossier unique, refus traversal / liens symboliques / package.json absent', () => {
  assert.equal(inspectZip(makeZip([{ name: 'package.json', data: '{}' }])).root, '');
  assert.equal(inspectZip(makeZip([{ name: 'app/package.json' }, { name: 'app/i.js' }, { name: '__MACOSX/x' }])).root, 'app/');
  for (const name of ['../evil', '/etc/passwd', 'a/../../b', 'C:\\x']) assert.throws(() => inspectZip(makeZip([{ name: 'package.json' }, { name }])), { code: 'unsafe_zip' }, name);
  assert.throws(() => inspectZip(makeZip([{ name: 'package.json' }, { name: 'l', data: '/etc', mode: 0o120777 }])), { code: 'unsafe_zip' });
  assert.throws(() => inspectZip(makeZip([{ name: 'a/x.js' }, { name: 'b/package.json' }])), { code: 'no_package_json' });
  assert.throws(() => inspectZip(Buffer.from('pas une archive, vraiment pas')), { code: 'invalid_zip' });
});

test('.env : masquage, ordre et commentaires préservés, valeurs inchangées, guillemets', () => {
  const src = '# tête\nexport A=1\nB="deux mots" # fin\nC=\'x\'\nM="l1\nl2"\nA2=\n';
  assert.deepEqual(E.listEnv(src).map((e) => [e.key, e.value]), [['A', '1'], ['B', 'deux mots'], ['C', 'x'], ['M', 'l1\nl2'], ['A2', '']]);
  const masked = E.maskText(src);
  assert.ok(!masked.includes('deux mots') && !masked.includes('l1') && masked.includes('# fin'));
  assert.equal(E.unmaskText(masked, src), src);
  const next = E.applyEntries(src, [{ key: 'A', value: MASK }, { key: 'B', value: 'trois mots' }, { key: 'D', value: 'a#b' }]);
  assert.equal(next, '# tête\nexport A=1\nB=\'trois mots\' # fin\nD=\'a#b\'\n');
  assert.throws(() => E.applyEntries(src, [{ key: 'Z', value: MASK }]), { code: 'masked_value_unknown' });
  assert.throws(() => E.applyEntries(src, [{ key: 'a b', value: '' }]), { code: 'invalid_env_key' });
  assert.equal(E.redactWith('token=abcdef123 ok', 'T=abcdef123\nS=ok'), `token=${MASK} ok`);
});

test('réglages PM2 : détection, cluster interdit avec npm, secrets refusés, écosystème', () => {
  assert.equal(detectSettings({ scripts: { start: 'node server.js' } }).entry, 'server.js');
  assert.equal(detectSettings({ scripts: { start: 'next start' } }).type, 'npm');
  assert.equal(detectSettings({ main: 'src/app.js' }).entry, 'src/app.js');
  assert.throws(() => normSettings({ type: 'npm', execMode: 'cluster' }), { code: 'cluster_needs_script' });
  assert.throws(() => normSettings({ env: { API_TOKEN: 'x' } }), { code: 'secret_in_env' });
  assert.throws(() => normSettings({ entry: '../x.js' }), { code: 'invalid_entry' });
  assert.throws(() => normSettings({ persistent: ['node_modules'] }), { code: 'invalid_persistent' });
  assert.throws(() => normSettings({ buildScript: 'a b' }), { code: 'invalid_script' });
  const eco = buildEcosystem('a', normSettings({ type: 'npm', args: ['--x'], loadDotenv: true }), '/srv/b/a');
  assert.match(eco, /"script": "npm"/); assert.ok(!eco.includes('env-file'));
  assert.match(buildEcosystem('a', normSettings({ execMode: 'cluster', instances: 'max', loadDotenv: true }), '/srv/b/a'), /env-file=\/srv\/b\/a\/shared\/\.env/);
});

test('configuration et commandes : échappement, mode Docker, sudo', () => {
  assert.equal(q('a\'b $(x)'), '\'a\'\\\'\'b $(x)\'');
  const cfg = normConfig({ runtime: 'docker', hostRef: 'h1', publishedPorts: '3000:3000, 80:8080/tcp' });
  assert.match(commandFor(cfg, 'ls'), /^docker exec -i 'ologicos-pm2' bash -c 'ls'$/);
  assert.match(commandFor(cfg, 'ls', { host: true }), /^bash -lc/);
  assert.match(commandFor({ runtime: 'native' }, 'ls', { root: true }), /sudo -n bash -c/);
  assert.match(dockerRunScript(cfg), /-p '3000:3000' -p '80:8080\/tcp'/);
  assert.match(dockerfile(cfg), /FROM node:24-bookworm-slim/);
  for (const bad of [{ hostRef: '' }, { hostRef: 'a b' }, { baseDir: '/' }, { baseDir: '/srv/../etc' }, { publishedPorts: '1;2' }, { publishedPorts: '1-500:1-500' }, { containerName: 'a b' }]) {
    assert.throws(() => normConfig({ hostRef: 'h1', ...bad }), JSON.stringify(bad));
  }
  assert.equal(normConfig({ hostKind: 'docker', hostRef: 'h1', runtime: 'native' }).runtime, 'docker');
  assert.deepEqual(publishedPorts('8000-8001:3000-3001'), ['8000:3000', '8001:3001']);
  assert.equal(hostPortOf(cfg, 8080), 80);
  assert.equal(hostPortOf(cfg, 4000), null);
  assert.equal(hostPortOf(normConfig({ hostRef: 'h1' }), 4000), 4000);
  assert.deepEqual(containerSpec(cfg).HostConfig.PortBindings['8080/tcp'], [{ HostPort: '80' }]);
});

test('alertes : une transition = un événement', () => {
  const st = stateOf('t1');
  const o = (status, restarts = 0) => ({ apps: [{ name: 'a' }], processes: [{ name: 'a', status, restarts, cpu: 1, memory: 2 }] });
  const types = (r) => r.events.map((e) => e.type);
  assert.deepEqual(types(track(st, o('online'), 1000)), []);
  assert.deepEqual(types(track(st, o('errored'), 2000)), ['app-down']);
  assert.deepEqual(types(track(st, o('errored'), 3000)), []);
  assert.deepEqual(types(track(st, o('online'), 4000)), ['app-recovered']);
  assert.deepEqual(types(track(st, o('online', 3), 5000)), ['app-restart-loop']);
  assert.deepEqual(types(track(st, null, 6000)), []);
  assert.deepEqual(types(track(st, null, 7000)), ['host-offline']);
  assert.deepEqual(types(track(st, o('online', 3), 8000)), ['host-recovered']);
});

// ── Chargeur réel + faux connecteur ─────────────────────────────────────────────────────────
const ENV = 'GREETING=salut-secret\n';
const OLD = '20260101-000000-abcd';
function fakeSsh() {
  const w = { calls: [], env: ENV, status: 'online' };
  return {
    w,
    exec: async (_target, command, { stdin } = {}) => {
      w.calls.push({ command, stdin });
      let stdout = '';
      if (command.includes('readdirSync(base')) {
        stdout = JSON.stringify({ node: 'v24.0.0', pm2: '6.0.0', error: null,
          processes: [{ name: 'web', status: w.status, mode: 'cluster', restarts: 0, cpu: 1, memory: 10, pid: 1 }],
          apps: [{ name: 'web', current: OLD, releases: [OLD], version: '1.0.0', settings: { entry: 'server.js', healthDelaySec: 2 }, scripts: [{ name: 'hello', command: 'echo x' }] }] });
      } else if (command.includes('.env') && command.includes('cat ') && !stdin) stdout = w.env;
      else if (command.includes('readlink')) stdout = `releases/${OLD}\n`;
      else if (command.includes('shared/.env.tmp')) w.env = String(stdin);
      return { code: 0, stdout, stderr: '' };
    },
    hostKey: async () => ({ sha256: 'SHA256:abc' }), shellQuote: q, close() {},
  };
}

async function setup() {
  const ssh = fakeSsh();
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  for (const role of ['admin', 'operator', 'viewer']) await repos.users.create({ email: `${role}@x.io`, passwordHash: pw, role });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }), connectorOverrides: { ssh } });
  cleanups.push(() => app.close());
  const login = async (role) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: `${role}@x.io`, password: 'correct-horse' } })).json().accessToken}` });
  const [admin, op, viewer] = [await login('admin'), await login('operator'), await login('viewer')];
  const create = (headers, moduleId, name, config, extra = {}) => app.inject({ method: 'POST', url: '/api/instances', headers, payload: { moduleId, name, config, ...extra } });
  const made = async (...args) => { const r = await create(...args); assert.equal(r.statusCode, 201, r.body); return r.json().id ?? r.json()._id; };
  const machine = (name) => ({ instanceName: name, host: '10.0.0.9', username: 'u', authType: 'password', password: 'SECRET-PW', osType: 'linux' });
  const hostRef = await made(admin, 'ssh-bastion', 'srv', machine('srv'));
  const id = await made(admin, 'nodejs-pm2', 'Node', { instanceName: 'Node', hostKind: 'ssh', hostRef });
  const call = (method, url, headers, payload) => app.inject({ method, url: `/api/modules/nodejs-pm2/${id}${url}`, headers, payload });
  const wait = async (res) => {
    assert.equal(res.statusCode, 202, res.body);
    for (let i = 0; i < 100; i += 1) {
      const o = (await call('GET', `/operations/${res.json().operationId}`, admin)).json();
      if (o.status !== 'running') return o;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('opération trop longue');
  };
  return { ssh, app, admin, op, viewer, call, wait, create, made, machine };
}

test('machine cible : un opérateur ne peut pas désigner un hôte privé qu’il ne voit pas, ni une instance non fédérée', async () => {
  const { admin, op, create, made, machine } = await setup();
  const secret = await made(admin, 'ssh-bastion', 'prive', machine('prive'), { visibility: 'private' });
  const refused = await create(op, 'nodejs-pm2', 'vol', { instanceName: 'vol', hostRef: secret });
  assert.equal(refused.statusCode, 400, refused.body);
  assert.equal((await create(admin, 'nodejs-pm2', 'x', { instanceName: 'x', hostRef: 'inconnu' })).statusCode, 400);
  assert.equal((await create(admin, 'nodejs-pm2', 'y', { instanceName: 'y', hostRef: secret })).statusCode, 201);
});

test('exposition par projet : une entrée par projet joignable, identifiant renouvelé après suppression', async () => {
  const rows = [];
  const db = { forInstance: () => ({ collection: () => ({
    find: () => ({ toArray: async () => rows.map((r) => ({ ...r })) }),
    insertOne: async (d) => { rows.push(d); },
    updateOne: async (f, u) => { Object.assign(rows.find((r) => r.app === f.app), u.$set); },
    deleteOne: async (f) => { rows.splice(rows.findIndex((r) => r.app === f.app), 1); },
  }) }) };
  const ctx = { db, federation: { resolve: async () => ({ osType: 'linux', host: '10.0.0.9', port: 22, username: 'u', password: 'p' }) } };
  const instance = { id: 'i1', name: 'Node', enabled: true, config: { hostRef: 'h1' } };
  await syncProjects(ctx, instance, [{ name: 'api_v2', settings: { port: 3000 } }, { name: 'worker', settings: {} }]);
  const [item, ...rest] = await exposures(ctx, instance);
  assert.equal(rest.length, 0);
  assert.deepEqual([item.label, item.host, item.port, item.subdomain], ['api_v2', '10.0.0.9', 3000, 'api-v2']);

  const registry = new Map([['nodejs-pm2', { status: 'loaded', manifest: { exposes: [{ id: 'project', protocol: 'http', dynamic: true }] }, handlers: { exposures: (i) => exposures(ctx, i) } }]]);
  const service = createExposureService({ registry, listInstances: async () => [instance], store: createMemoryIntentStore() });
  assert.deepEqual(await service.list(), []);
  await assert.rejects(service.setIntent('nodejs-pm2', 'i1', 'project', { enabled: true }), { code: 'NOT_FOUND' });
  await service.setIntent('nodejs-pm2', 'i1', item.id, { enabled: true });
  assert.deepEqual((await service.list()).map((x) => [x.exposeId, x.port, x.tls]), [[item.id, 3000, true]]);

  await syncProjects(ctx, instance, []);
  await syncProjects(ctx, instance, [{ name: 'api_v2', settings: { port: 3000 } }]);
  assert.deepEqual(await service.list(), [], 'un projet recréé n’est pas exposé d’office');
});

test('chargeur : manifeste chargé, RBAC, .env masqué puis réécrit sans passer par la ligne de commande', async () => {
  const { ssh, app, admin, op, viewer, call } = await setup();
  const m = (await app.inject({ url: '/api/modules', headers: admin })).json().find((x) => x.id === 'nodejs-pm2');
  assert.equal(m?.status, 'loaded', m?.error);
  assert.deepEqual((await call('GET', '/apps/web/env', viewer)).json(), { entries: [{ key: 'GREETING', value: MASK }] });
  assert.equal((await call('GET', '/logs?name=web', viewer)).statusCode, 403);
  assert.equal((await call('PUT', '/apps/web/env', viewer, { entries: [] })).statusCode, 403);
  assert.equal((await call('POST', '/apps/web/env/reveal', op, {})).statusCode, 403);
  assert.equal((await call('POST', '/apps/web/env/reveal', op, { key: 'GREETING' })).json().value, 'salut-secret');
  assert.equal((await call('PUT', '/apps/web/env', op, { entries: [{ key: 'GREETING', value: 'nouveau-salut' }] })).statusCode, 200);
  assert.equal(ssh.w.env, 'GREETING=nouveau-salut\n');
  assert.ok(!ssh.w.calls.some((c) => c.command.includes('nouveau-salut') || c.command.includes('SECRET-PW')));
  assert.equal((await call('POST', '/processes/control', op, { name: 'web', action: 'delete' })).statusCode, 400);
  assert.equal((await call('POST', '/processes/control', op, { name: 'inconnu', action: 'restart' })).statusCode, 404);
});

test('déploiement : archive refusée avant tout envoi ; application instable → retour à la version précédente', async () => {
  const { ssh, op, viewer, call, wait } = await setup();
  const push = (headers, zip) => call('POST', '/apps/web/deploy', { ...headers, 'content-type': 'application/octet-stream' }, zip);
  const zip = makeZip([{ name: 'package.json', data: '{}' }]);
  assert.equal((await push(viewer, zip)).statusCode, 403);
  assert.equal((await push(op, makeZip([{ name: '../x' }]))).statusCode, 400);
  assert.equal(ssh.w.calls.length, 0);
  ssh.w.status = 'errored';
  const r = await wait(await push(op, zip));
  assert.deepEqual([r.status, r.code], ['failed', 'UNHEALTHY'], r.log);
  const switches = ssh.w.calls.map((c) => c.command).filter((c) => c.includes('ln -sfn'));
  assert.equal(switches.length, 2);
  assert.ok(switches[1].includes(OLD), 'retour sur la version précédente');
});

test('préparation automatique : installation lancée une seule fois, échec non relancé sans « Réessayer »', async () => {
  const { ssh, viewer, op, call } = await setup();
  const exec = ssh.exec;
  let broken = true;
  // Machine nue : la détection ne voit rien ; l'installation échoue tant que `broken`.
  ssh.exec = async (target, command, opts) => {
    if (command.includes('NodeSource') || command.includes('nodesource')) { ssh.w.calls.push({ command }); return { code: broken ? 1 : 0, stdout: '', stderr: '' }; }
    if (command.includes('echo "node=')) return { code: 0, stdout: 'node=\n', stderr: '' };
    return exec(target, command, opts);
  };
  const ensure = async (headers, retry = false) => (await call('POST', '/host/ensure', headers, { retry }));
  const settle = async (operationId) => {
    for (let i = 0; i < 100; i += 1) {
      const o = (await call('GET', `/operations/${operationId}`, op)).json();
      if (o.status !== 'running') return o;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('opération trop longue');
  };
  const installs = () => ssh.w.calls.filter((c) => c.command.includes('nodesource')).length;

  assert.equal((await ensure(viewer)).statusCode, 403);
  const first = (await ensure(op)).json();
  assert.equal(first.status, 'installing');
  assert.equal((await settle(first.operationId)).status, 'failed');
  assert.deepEqual((await ensure(op)).json(), { status: 'failed', code: 'INSTALL_FAILED' });
  assert.equal(installs(), 1);

  broken = false;
  const again = (await ensure(op, true)).json();
  assert.equal((await settle(again.operationId)).status, 'ok');
  assert.deepEqual((await ensure(op)).json(), { status: 'ready' });
  assert.equal(installs(), 2);
});
