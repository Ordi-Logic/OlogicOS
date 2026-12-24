// Déploiement d'instance : paramètres, gabarits, Docker + SSH simulés, secrets jamais exposés, concurrence, nettoyage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import Ajv from 'ajv';
import { createInstancesService } from './service.js';
import { createCrypto } from '../crypto/index.js';
import { memoryRepos } from '../test-helpers.js';
import { createInstanceDeployer, resolveParams, render, generateSecret } from './deploy.js';
import { moduleUrl, needs, hasModule } from '../test-module-paths.js';

const recipe = {
  docker: { image: 'postgres', tag: '16', ports: [{ container: 5432, key: 'port' }], volumes: [{ name: 'data', path: '/var/lib/postgresql/data' }], env: { POSTGRES_PASSWORD: '{{secret.password}}' }, ready: { type: 'tcp', portKey: 'port', timeoutSec: 10 } },
  params: [{ key: 'port', type: 'number', label: { fr: 'p', en: 'p' }, default: 5432, min: 1, max: 65535 }],
  generated: [{ key: 'password', kind: 'password', length: 20 }],
  instanceMap: { instanceName: '{{name}}', host: '{{host}}', port: '{{param.port}}', password: '{{secret.password}}' },
};
const nativeRecipe = {
  native: { apt: { packages: ['mariadb-server'] }, dnf: { packages: ['mariadb-server'] }, detect: 'mariadbd', services: ['mariadb'], setup: ['mysql -e "CREATE USER x IDENTIFIED BY {{secret.password}}"', 'echo {{param.label}}'], ready: { type: 'tcp', portKey: 'port', timeoutSec: 10 }, instanceMap: { username: 'ologicos' } },
  params: [{ key: 'port', type: 'number', label: { fr: 'p', en: 'p' }, default: 3306 }, { key: 'label', type: 'string', label: { fr: 'l', en: 'l' }, default: 'a b' }],
  generated: [{ key: 'password', kind: 'password', length: 20 }], instanceMap: { instanceName: '{{name}}', host: '{{host}}', port: '{{param.port}}', password: '{{secret.password}}', username: 'root' },
};
const sshRecipe = { native: { script: { url: 'https://get.docker.com' }, detect: 'docker', services: ['docker'], setup: ['usermod -aG docker {{ssh.username}}'], ready: { type: 'none' } },
  instanceMap: { instanceName: '{{name}}', host: '{{ssh.host}}', port: '{{ssh.port}}', username: '{{ssh.username}}', authType: '{{ssh.authType}}', password: '{{ssh.password}}' } };
const adRecipe = {
  docker: { image: 'adguard/adguardhome', tag: 'latest', ports: [{ container: 3000, key: 'setupPort' }, { container: 80, key: 'webPort' }], ready: { type: 'tcp', portKey: 'setupPort', timeoutSec: 10 } },
  params: [{ key: 'setupPort', type: 'number', label: { fr: 'a', en: 'a' }, default: 3000 }, { key: 'webPort', type: 'number', label: { fr: 'a', en: 'a' }, default: 8080 }],
  generated: [{ key: 'password', kind: 'password', length: 20 }],
  postDeploy: [{ type: 'http', method: 'POST', portKey: 'setupPort', path: '/control/install/configure', json: { web: { port: 80 }, username: 'admin', password: '{{secret.password}}' }, expect: [200], retries: 2 }, { type: 'wait', portKey: 'webPort', timeoutSec: 10 }],
  instanceMap: { instanceName: '{{name}}', baseUrl: 'http://{{host}}:{{param.webPort}}', password: '{{secret.password}}' },
};
const draftRecipe = { docker: { image: 'jellyfin/jellyfin', tag: 'latest', ports: [{ container: 8096, key: 'port' }], ready: { type: 'none' } }, params: [{ key: 'port', type: 'number', label: { fr: 'p', en: 'p' }, default: 8096 }],
  draft: true, manual: { fr: 'saisir la clé', en: 'enter the key' }, instanceMap: { instanceName: '{{name}}', baseUrl: 'http://{{host}}:{{param.port}}' } };
// Recettes de modules d'éditions optionnelles : absentes, les tests qui les utilisent s'ignorent.
const deployOf = (id) => (hasModule(id) ? JSON.parse(readFileSync(moduleUrl(id, 'module.json'), 'utf8')).deploy : undefined);
const registry = new Map([['ad', { status: 'loaded', moduleId: 'ad', manifest: { id: 'ad', deploy: adRecipe } }], ['dr', { status: 'loaded', moduleId: 'dr', manifest: { id: 'dr', deploy: draftRecipe } }], ['nat', { status: 'loaded', moduleId: 'nat', manifest: { id: 'nat', deploy: nativeRecipe } }], ['dm', { status: 'loaded', moduleId: 'dm', manifest: { id: 'dm', deploy: sshRecipe } }], ['pg', { status: 'loaded', moduleId: 'pg', manifest: { id: 'pg', deploy: recipe } }], ['mg', { status: 'loaded', moduleId: 'mg', manifest: { id: 'mg', deploy: deployOf('mongodb-manager') } }], ['pgn', { status: 'loaded', moduleId: 'pgn', manifest: { id: 'pgn', deploy: deployOf('postgres-manager') } }], ['nodeploy', { status: 'loaded', moduleId: 'nodeploy', manifest: { id: 'nodeploy' } }]]);

function setup({ containers = [], pull = async () => {}, probe = async () => true, sshExit = 0, createFail = null, restStatus = 200 } = {}) {
  const rest = []; const opts = []; const vaulted = []; const unvaulted = [];
  const calls = []; const created = []; const events = []; const progress = [];
  const docker = { ping: async () => {}, listContainers: async () => containers, pullImage: pull, createContainer: async (s) => { calls.push(['create', s]); return { id: 'c1' }; }, start: async () => calls.push(['start']),
    remove: async (n) => calls.push(['remove', n]), removeVolume: async (n) => calls.push(['rmvol', n]) };
  const stdins = [];
  const connectors = { rest: { request: async (r) => { rest.push(r); return { status: typeof restStatus === 'function' ? restStatus(rest.length) : restStatus }; } }, docker: { client: () => docker }, ssh: { exec: async (_c, cmd, o) => { if (o?.stdin) { stdins.push(o.stdin); o.onData?.(`out ${o.stdin.match(/-e '(POSTGRES_PASSWORD=[^']+)'/)?.[1] ?? ''} ${o.stdin.includes('sshSecret99') ? 'sshSecret99' : ''}\n`); } return { code: cmd.includes('ps -a') || cmd.includes('uname -s') ? sshExit : 0 }; } } };
  const d = createInstanceDeployer({
    registry, connectors, probe, sleep: async () => {}, emitProgress: (p) => progress.push(p), log: { warn() {} },
    vault: { create: async (u, b) => { vaulted.push(b); return { id: `v${vaulted.length}` }; }, remove: async (_u, id) => unvaulted.push(id) },
    instances: { list: async () => [], get: async () => ({ moduleId: 'docker-manager', ownerId: 'u1', visibility: 'shared' }),
      create: async (m, body, user, o) => { if (createFail) throw createFail; opts.push(o); created.push({ m, body, user }); return { id: 'inst1' }; } },
    sshFederation: { list: async () => [{ osType: 'linux', sourceInstanceId: 's1', name: 'lin', host: '10.0.0.5', sourceModule: 'linux-host-monitor' }], resolve: async () => ({ host: '10.0.0.5', port: 22, username: 'root', password: 'sshSecret99', osType: 'linux' }) },
    dockerFederation: { list: async () => [{ sourceInstanceId: 'd1', name: 'dock', host: '10.0.0.9', sourceModule: 'docker-manager' }], resolve: async () => ({ name: 'dock', host: '10.0.0.9' }) },
  });
  d.onFinished((v) => events.push(v));
  return { d, calls, created, events, progress, stdins, rest, opts, vaulted, unvaulted };
}
const settle = async (d, id) => { for (let i = 0; i < 100; i++) { const v = d.get(id); if (v.status !== 'running') return v; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timeout'); };
const req = { moduleId: 'pg', name: 'prod-pg', target: { kind: 'docker', instanceId: 'd1' }, params: { port: 5433 } };

test('generateSecret : longueur, majuscule/minuscule/chiffre garantis', () => {
  for (let i = 0; i < 200; i++) { const p = generateSecret('password', 12); assert.equal(p.length, 12); assert.match(p, /[A-Z]/); assert.match(p, /[a-z]/); assert.match(p, /[0-9]/); }
});

test('resolveParams / render : bornes, défauts, type conservé, variable inconnue refusée', () => {
  assert.equal(resolveParams(recipe, {}).values.port, 5432);
  assert.ok(resolveParams(recipe, { port: 70000 }).errors.length);
  assert.ok(resolveParams(recipe, { port: 'x' }).errors.length);
  assert.equal(render('{{param.port}}', { param: { port: 5433 } }), 5433);
  assert.equal(render('a-{{host}}', { host: 'h' }), 'a-h');
  assert.throws(() => render('{{secret.nope}}', { secret: {} }), (e) => e.code === 'RECIPE_INVALID');
});

test('Docker : conteneur créé, instance créée avec secret généré, aucun secret dans journal/événements/progression', async () => {
  const { d, calls, created, events, progress } = setup();
  const { deploymentId } = await d.start(req);
  const v = await settle(d, deploymentId);
  assert.equal(v.status, 'completed'); assert.equal(v.instanceId, 'inst1');
  const spec = calls.find((c) => c[0] === 'create')[1];
  assert.equal(spec.HostConfig.PortBindings['5432/tcp'][0].HostPort, '5433');
  const pwd = created[0].body.config.password;
  assert.ok(pwd.length >= 12); assert.equal(spec.Env[0], `POSTGRES_PASSWORD=${pwd}`);
  assert.equal(created[0].body.config.port, 5433); assert.equal(created[0].body.config.host, '10.0.0.9');
  const blob = JSON.stringify([v, events, progress]);
  assert.ok(!blob.includes(pwd));
});

test('refus : module sans recette, cible inconnue, paramètres invalides, nom pris, conteneur existant, port occupé, concurrence', async () => {
  const { d } = setup();
  await assert.rejects(d.start({ ...req, moduleId: 'nodeploy' }), (e) => e.code === 'DEPLOY_UNSUPPORTED');
  await assert.rejects(d.start({ ...req, target: { kind: 'docker', instanceId: 'zz' } }), (e) => e.code === 'NOT_FOUND');
  await assert.rejects(d.start({ ...req, params: { port: 0 } }), (e) => e.code === 'INVALID_PARAMS');
  const a = setup({ containers: [{ Names: ['/ologicos-pg-prod-pg'], Ports: [] }] });
  assert.equal((await settle(a.d, (await a.d.start(req)).deploymentId)).code, 'ALREADY_DEPLOYED');
  const b = setup({ containers: [{ Names: ['/x'], Ports: [{ PublicPort: 5433 }] }] });
  assert.equal((await settle(b.d, (await b.d.start(req)).deploymentId)).code, 'PORT_IN_USE');
  const c = setup({ probe: async () => { await new Promise((r) => setTimeout(r, 30)); return true; } });
  await c.d.start(req);
  await assert.rejects(c.d.start({ ...req, name: 'autre' }), (e) => e.code === 'DEPLOY_IN_PROGRESS');
});

test('échec : service jamais prêt → READY_TIMEOUT, nettoyage explicite supprime conteneur et volumes', async () => {
  const { d, calls, events } = setup({ probe: async () => false });
  const real = Date.now; let t = 0; Date.now = () => (t += 20_000);
  let v; try { v = await settle(d, (await d.start(req)).deploymentId); } finally { Date.now = real; }
  assert.equal(v.code, 'READY_TIMEOUT'); assert.equal(v.cleanable, true);
  assert.equal(events.at(-1).status, 'failed');
  await d.cleanup(v.id);
  assert.ok(calls.some((c) => c[0] === 'remove') && calls.some((c) => c[0] === 'rmvol'));
  await assert.rejects(d.cleanup(v.id), (e) => e.code === 'NOTHING_TO_CLEAN');
});

test('quota de licence : LICENSE_LIMIT, conteneur conservé et nettoyable', async () => {
  const { d } = setup({ createFail: Object.assign(new Error('x'), { statusCode: 402 }) });
  const v = await settle(d, (await d.start(req)).deploymentId);
  assert.equal(v.code, 'LICENSE_LIMIT'); assert.equal(v.cleanable, true);
});

test('SSH : script sur stdin (secret absent de la commande et du journal), codes DOCKER_MISSING / SUDO_REQUIRED', async () => {
  const { d, stdins, created } = setup();
  const v = await settle(d, (await d.start({ ...req, target: { kind: 'ssh', instanceId: 's1' } })).deploymentId);
  assert.equal(v.status, 'completed');
  const pwd = created[0].body.config.password;
  assert.ok(stdins[0].includes(pwd) && stdins[0].includes('docker') && stdins[0].includes('5433:5432/tcp'));
  assert.ok(!JSON.stringify(v).includes(pwd));
  for (const [exit, code] of [[13, 'DOCKER_MISSING'], [14, 'SUDO_REQUIRED'], [15, 'ALREADY_DEPLOYED']]) {
    const s = setup({ sshExit: exit });
    assert.equal((await settle(s.d, (await s.d.start({ ...req, target: { kind: 'ssh', instanceId: 's1' } })).deploymentId)).code, code);
  }
});

test('visibilité : un utilisateur étranger ne voit pas le suivi d\'un autre', async () => {
  const { d } = setup();
  const { deploymentId } = await d.start({ ...req, user: { _id: 'u1', role: 'operator' } });
  await settle(d, deploymentId);
  assert.ok(d.get(deploymentId, { user: { _id: 'u1', role: 'operator' } }));
  assert.equal(d.get(deploymentId, { user: { _id: 'u2', role: 'operator' } }), null);
  assert.ok(d.get(deploymentId, { user: { _id: 'u3', role: 'admin' } }));
});

test('manifestes : toutes les recettes `deploy` des modules sont valides pour le schéma', () => {
  const schema = JSON.parse(readFileSync(new URL('../../../shared/schemas/module.schema.json', import.meta.url), 'utf8'));
  const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
  for (const id of ['postgres-manager', 'mongodb-manager', 'mysql-manager', 'sqlserver-manager', 'docker-manager', 'adguard-home', 'jellyfin', 'plex', 'qbittorrent', 'home-assistant'].filter(hasModule)) {
    const m = JSON.parse(readFileSync(moduleUrl(id, 'module.json'), 'utf8'));
    assert.ok(validate(m), `${id}: ${JSON.stringify(validate.errors)}`);
  }
});

test('consentement : un paramètre `consent` refuse tant qu\'il n\'est pas accepté', () => {
  const r = { params: [{ key: 'eula', type: 'boolean', required: true, label: { fr: 'a', en: 'a' }, consent: { fr: 'a', en: 'a' } }] };
  assert.ok(resolveParams(r, {}).errors.length); assert.ok(resolveParams(r, { eula: false }).errors.length);
  assert.equal(resolveParams(r, { eula: true }).errors.length, 0);
});

const sshT = { kind: 'ssh', instanceId: 's1' };
test('natif : paquets, service, commandes setup citées, secret absent du journal, configuration native fusionnée', async () => {
  const { d, stdins, created } = setup();
  const v = await settle(d, (await d.start({ moduleId: 'nat', name: 'maria', target: sshT, method: 'native', params: { label: 'a b' } })).deploymentId);
  assert.equal(v.status, 'completed');
  const pwd = created[0].body.config.password;
  const script = stdins[0];
  assert.match(script, /apt-get install -y 'mariadb-server'/); assert.match(script, /dnf install -y 'mariadb-server'/); assert.match(script, /systemctl enable --now 'mariadb'/);
  assert.ok(script.includes(pwd)); assert.ok(!JSON.stringify(v).includes(pwd));
  assert.ok(script.includes("sh -c 'echo '\\''a b'\\'''"), 'valeur citée deux fois : la valeur, puis la commande');
  await assert.rejects(d.start({ moduleId: 'nat', name: 'inj', target: sshT, method: 'native', params: { label: "it's $(x)" } }), (e) => e.code === 'INVALID_PARAMS');
  assert.equal(created[0].body.config.username, 'ologicos'); assert.equal(created[0].body.config.port, 3306);
});

test('natif : refus sur cible Docker, méthode inconnue ; codes de sortie des prérequis', async () => {
  const { d } = setup();
  await assert.rejects(d.start({ moduleId: 'nat', name: 'a', target: { kind: 'docker', instanceId: 'd1' }, method: 'native' }), (e) => e.code === 'UNSUPPORTED_TARGET');
  await assert.rejects(d.start({ moduleId: 'dm', name: 'a', target: { kind: 'docker', instanceId: 'd1' } }), (e) => e.code === 'INVALID_METHOD' || e.code === 'UNSUPPORTED_TARGET');
  await assert.rejects(d.start({ moduleId: 'pg', name: 'a', target: sshT, method: 'native' }), (e) => e.code === 'INVALID_METHOD');
  for (const [exit, code] of [[12, 'CURL_MISSING'], [14, 'SUDO_REQUIRED'], [15, 'ALREADY_DEPLOYED'], [16, 'PACKAGE_MANAGER_UNSUPPORTED'], [17, 'SYSTEMD_REQUIRED'], [18, 'PORT_IN_USE']]) {
    const s = setup({ sshExit: exit });
    assert.equal((await settle(s.d, (await s.d.start({ moduleId: 'nat', name: 'a', target: sshT, method: 'native' })).deploymentId)).code, code);
  }
});

test('docker-manager natif : identifiants SSH de la cible copiés dans l\'instance, jamais dans le journal', async () => {
  const { d, created, stdins } = setup();
  assert.deepEqual(d.methods('dm'), ['native']);
  assert.deepEqual((await d.targets({ moduleId: 'dm' })).map((t) => t.kind), ['ssh']);
  const v = await settle(d, (await d.start({ moduleId: 'dm', name: 'host1', target: sshT })).deploymentId);
  assert.equal(v.status, 'completed');
  assert.deepEqual([created[0].body.config.host, created[0].body.config.port, created[0].body.config.username, created[0].body.config.authType, created[0].body.config.password], ['10.0.0.5', 22, 'root', 'password', 'sshSecret99']);
  assert.match(stdins[0], /get\.docker\.com/); assert.match(stdins[0], /usermod -aG docker/);
  assert.ok(!JSON.stringify(v).includes('sshSecret99'));
});

test('recettes réelles : la configuration produite est acceptée par le service d\'instances (Docker et natif)', async () => {
  const ids = ['docker-manager', 'mysql-manager', 'mongodb-manager', 'postgres-manager', 'sqlserver-manager', 'adguard-home', 'jellyfin', 'plex', 'qbittorrent', 'home-assistant'].filter(hasModule);
  const man = Object.fromEntries(ids.map((id) => [id, JSON.parse(readFileSync(moduleUrl(id, 'module.json'), 'utf8'))]));
  const svc = createInstancesService({ instances: memoryRepos().instances, crypto: createCrypto({ masterKey: Buffer.alloc(32, 1).toString('hex') }), registry: new Map(ids.map((id) => [id, { status: 'loaded', manifest: man[id] }])) });
  const vars = { param: { port: 1234, webPort: 8081, setupPort: 3001, torrentPort: 6881, claim: '' }, secret: { password: 'Abcdefgh1234' }, host: '10.0.0.5', name: 'x', ssh: { host: '10.0.0.5', port: 22, username: 'root', password: 'pw', privateKey: '', passphrase: '', hostKeySha256: '', authType: 'password' } };
  for (const id of ids) for (const method of ['docker', 'native'].filter((m) => man[id].deploy[m])) {
    const map = { ...man[id].deploy.instanceMap, ...(method === 'native' ? man[id].deploy.native.instanceMap : {}) };
    const config = Object.fromEntries(Object.entries(map).map(([k, v]) => [k, render(v, vars)]));
    const i = await svc.create(id, { name: `${id}-${method}`, config }, null, { draft: man[id].deploy.draft === true });
    if (man[id].deploy.draft) assert.equal(i.enabled, false);
  }
});

test('postDeploy : appel HTTP d\'initialisation rendu (secret généré), attente du port, secret absent du journal', async () => {
  const { d, rest, created } = setup();
  const v = await settle(d, (await d.start({ moduleId: 'ad', name: 'dns1', target: { kind: 'docker', instanceId: 'd1' }, params: {} })).deploymentId);
  assert.equal(v.status, 'completed');
  assert.equal(rest.length, 1); assert.equal(rest[0].url, 'http://10.0.0.9:3000/control/install/configure'); assert.equal(rest[0].method, 'POST');
  const pwd = created[0].body.config.password;
  assert.equal(rest[0].json.password, pwd); assert.equal(rest[0].json.web.port, 80);
  assert.equal(created[0].body.config.baseUrl, 'http://10.0.0.9:8080');
  assert.ok(v.log.some((l) => l.includes('/control/install/configure → 200'))); assert.ok(!JSON.stringify(v).includes(pwd));
});

test('postDeploy : nouvelle tentative puis succès ; statut inattendu → POST_DEPLOY_FAILED (conteneur nettoyable)', async () => {
  const a = setup({ restStatus: (n) => (n < 3 ? 503 : 200) });
  assert.equal((await settle(a.d, (await a.d.start({ moduleId: 'ad', name: 'dns1', target: { kind: 'docker', instanceId: 'd1' } })).deploymentId)).status, 'completed');
  assert.equal(a.rest.length, 3);
  const b = setup({ restStatus: 500 });
  const v = await settle(b.d, (await b.d.start({ moduleId: 'ad', name: 'dns1', target: { kind: 'docker', instanceId: 'd1' } })).deploymentId);
  assert.equal(v.code, 'POST_DEPLOY_FAILED'); assert.equal(v.cleanable, true); assert.equal(b.created.length, 0);
});

test('recette `draft` : instance créée désactivée/incomplète et consigne manuelle exposée', async () => {
  const { d, opts } = setup();
  const v = await settle(d, (await d.start({ moduleId: 'dr', name: 'jf', target: { kind: 'docker', instanceId: 'd1' } })).deploymentId);
  assert.equal(v.status, 'completed'); assert.deepEqual(opts[0], { draft: true });
  assert.deepEqual(v.manual, { fr: 'saisir la clé', en: 'enter the key' });
  const normal = setup(); const n = await settle(normal.d, (await normal.d.start(req)).deploymentId);
  assert.equal(n.manual, null); assert.deepEqual(normal.opts[0], { draft: false });
});

test('natif MongoDB : dépôt officiel ajouté avant les paquets, auth activée, mot de passe absent du journal', needs('mongodb-manager'), async () => {
  const { d, stdins, created } = setup();
  const v = await settle(d, (await d.start({ moduleId: 'mg', name: 'mongo', target: sshT, method: 'native' })).deploymentId);
  assert.equal(v.status, 'completed');
  const script = stdins[0]; const pwd = created[0].body.config.connectionUri.match(/admin:([^@]+)@/)[1];
  assert.ok(script.indexOf('repo.mongodb.org/apt') < script.indexOf("install -y 'mongodb-org'"), 'dépôt avant installation');
  assert.match(script, /systemctl enable --now 'mongod'/); assert.match(script, /authorization: enabled/);
  assert.ok(script.includes(pwd)); assert.ok(!JSON.stringify(v).includes(pwd));
  assert.match(created[0].body.config.connectionUri, /^mongodb:\/\/admin:.+@.+:27017\/\?authSource=admin$/);
});

test('natif PostgreSQL : initdb RHEL, mot de passe via env, secret absent du journal, déjà installé refusé', needs('postgres-manager'), async () => {
  const { d, stdins, created } = setup();
  const v = await settle(d, (await d.start({ moduleId: 'pgn', name: 'pg', target: sshT, method: 'native' })).deploymentId);
  assert.equal(v.status, 'completed');
  const script = stdins[0]; const pwd = created[0].body.config.password;
  assert.match(script, /apt-get install -y 'postgresql'/); assert.match(script, /postgresql-setup --initdb/);
  assert.ok(script.includes(pwd)); assert.ok(!JSON.stringify(v).includes(pwd));
  assert.equal(created[0].body.config.username, 'postgres'); assert.equal(created[0].body.config.port, 5432);
  // chaque ligne setup rendue est une commande shell syntaxiquement valide
  for (const m of script.matchAll(/^\$S sh -c (.*)$/gm)) assert.equal(spawnSync('sh', ['-n', '-c', `x=${m[1]}`]).status, 0);
});

test('MongoDB : version choisie → tag Docker ; version hors liste refusée ; préinstallation native valide en shell', needs('mongodb-manager'), async () => {
  const { d, calls } = setup();
  const dock = { kind: 'docker', instanceId: 'd1' };
  const v = await settle(d, (await d.start({ moduleId: 'mg', name: 'm7', target: dock, params: { version: '7.0' } })).deploymentId);
  assert.equal(v.status, 'completed');
  assert.equal(calls.find((c) => c[0] === 'create')[1].Image, 'mongo:7.0');
  await assert.rejects(d.start({ moduleId: 'mg', name: 'bad', target: dock, params: { version: '4.0; rm' } }), (e) => e.code === 'INVALID_PARAMS');
  const { d: d2, stdins } = setup();
  await settle(d2, (await d2.start({ moduleId: 'mg', name: 'm8', target: sshT, method: 'native', params: { version: '8.0' } })).deploymentId);
  assert.match(stdins[0], /V=\S{1,8}8\.0/);
  assert.equal(spawnSync('bash', ['-n'], { input: stdins[0] }).status, 0, 'script complet syntaxiquement valide');
});

// ── Cible « nouveau LXC » ──────────────────────────────────────────────────────────────────────────
function lxcSetup({ prepareExit = 0, createError = null, vaultOk = true, quota = true } = {}) {
  const log = { create: [], destroy: [], vault: [], removed: [], scripts: [], targets: [] };
  const hostProvisioner = {
    options: async () => ({ nodes: ['pve'], node: 'pve' }),
    create: async (id, spec, { onCreated }) => {
      log.create.push([id, spec]);
      if (createError) throw Object.assign(new Error('x'), { code: createError });
      const ref = { node: spec.node, vmid: 120, hostname: spec.hostname };
      onCreated(ref);
      return { ...ref, ip: '10.0.0.77' };
    },
    destroy: async (id, ref) => log.destroy.push([id, ref]),
  };
  const reg = new Map(registry);
  reg.set('pve-mod', { status: 'loaded', moduleId: 'pve-mod', manifest: { id: 'pve-mod', federation: { hostProvision: { kind: 'lxc' } } }, handlers: { hostProvisioner } });
  const pve = { _id: 'px1', moduleId: 'pve-mod', name: 'Cluster', config: { host: 'pve.lan' }, ownerId: 'u1', visibility: 'private' };
  const created = [];
  const d = createInstanceDeployer({
    registry: reg, probe: async () => true, sleep: async () => {}, log: { warn() {} },
    connectors: {
      rest: {}, docker: {},
      ssh: {
        hostKey: async () => ({ sha256: 'SHA256:abc' }),
        exec: async (c, cmd, o) => {
          log.targets.push(c);
          if (o?.stdin) { log.scripts.push(o.stdin); o.onData?.(`sortie topsecret99 ${c.privateKey}\n`); }
          return { code: o?.stdin?.includes('apt-get -o') ? prepareExit : 0 };
        },
      },
    },
    instances: { list: async (q) => (q.moduleId === 'pve-mod' ? [pve] : []), get: async () => pve, create: async (m, body) => { created.push({ m, body }); return { id: 'inst1' }; } },
    sshFederation: { list: async () => [], resolve: async () => { throw new Error('non utilisé'); } },
    dockerFederation: { list: async () => [] },
    vault: vaultOk ? { create: async (user, body) => { log.vault.push(body); return { id: 'v1' }; }, remove: async (_u, id) => log.removed.push(id) } : null,
    license: { canAddInstance: async () => ({ ok: quota }) },
  });
  return { d, log, created };
}
const owner = { _id: 'u1', role: 'operator', allowedModules: '*' };
const lxcReq = { moduleId: 'pg', name: 'Base Été', user: owner, target: { kind: 'lxc', instanceId: 'px1' }, lxc: { node: 'pve', ostemplate: 'local:vztmpl/debian-12.tar.zst', storage: 'local-lvm', bridge: 'vmbr0', password: 'topsecret99' } };

test('LXC : cible listée selon la visibilité', async () => {
  const { d } = lxcSetup();
  assert.deepEqual((await d.targets({ user: owner })).map((t) => [t.kind, t.instanceId]), [['lxc', 'px1']]);
  assert.deepEqual(await d.targets({ user: { ...owner, _id: 'u2' } }), []);
});

test('LXC + Docker : machine créée, préparée, clé au coffre, instance sur l\'IP, aucun secret exposé', async () => {
  const { d, log, created } = lxcSetup();
  const v = await settle(d, (await d.start(lxcReq)).deploymentId);
  assert.equal(v.status, 'completed', JSON.stringify(v.log));
  const [, spec] = log.create[0];
  assert.equal(spec.hostname, 'base-ete'); assert.equal(spec.memory, 2048); assert.match(spec.sshKeys, /^ssh-ed25519 /);
  assert.match(log.scripts[0], /get\.docker\.com/); assert.match(log.scripts[1], /pull/);
  assert.equal(log.targets.at(-1).host, '10.0.0.77'); assert.equal(log.targets.at(-1).hostKeySha256, 'SHA256:abc');
  assert.equal(created[0].body.config.host, '10.0.0.77');
  assert.equal(log.vault[0].type, 'ssh_key');
  const key = log.vault[0].secretPayload.privateKey;
  const view = JSON.stringify(v);
  assert.ok(!view.includes('topsecret99') && !view.includes(key.split('\n')[1]));
  assert.equal(v.cleanable, false);
});

test('LXC natif : pas de Docker installé, paquets de la recette', async () => {
  const { d, log } = lxcSetup();
  const v = await settle(d, (await d.start({ ...lxcReq, moduleId: 'nat' })).deploymentId);
  assert.equal(v.status, 'completed', JSON.stringify(v.log));
  assert.ok(!log.scripts[0].includes('get.docker.com'));
  assert.match(log.scripts[1], /mariadb-server/);
});

test('LXC : refus avant toute création (coffre, utilisateur, mot de passe, quota)', async () => {
  for (const [opts, patch, code] of [[{ vaultOk: false }, {}, 'VAULT_UNAVAILABLE'], [{}, { user: null }, 'VAULT_UNAVAILABLE'], [{}, { lxc: { ...lxcReq.lxc, password: 'court' } }, 'INVALID_PARAMS'], [{ quota: false }, {}, 'LICENSE_LIMIT']]) {
    const { d, log } = lxcSetup(opts);
    await assert.rejects(d.start({ ...lxcReq, ...patch }), (e) => e.code === code, code);
    assert.equal(log.create.length, 0);
  }
});

test('LXC : échec de préparation → nettoyage explicite du LXC et de la clé ; échec de création → code fournisseur', async () => {
  const { d, log } = lxcSetup({ prepareExit: 1 });
  const v = await settle(d, (await d.start(lxcReq)).deploymentId);
  assert.equal(v.code, 'LXC_PREPARE_FAILED'); assert.equal(v.cleanable, true);
  assert.equal(log.destroy.length, 0);
  await d.cleanup(v.id, { user: owner });
  assert.deepEqual(log.destroy[0], ['px1', { node: 'pve', vmid: 120, hostname: 'base-ete' }]);
  assert.deepEqual(log.removed, ['v1']);

  const b = lxcSetup({ createError: 'FORBIDDEN' });
  const w = await settle(b.d, (await b.d.start(lxcReq)).deploymentId);
  assert.equal(w.code, 'PVE_FORBIDDEN'); assert.equal(w.cleanable, false);
});
