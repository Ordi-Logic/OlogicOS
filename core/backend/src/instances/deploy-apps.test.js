// Catalogue d'applications, côté moteur : module absent, instance refusée, secrets au coffre, Compose (Docker, SSH, LXC), Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createInstanceDeployer } from './deploy.js';
import { createDeploymentsFacade } from './deploy-facade.js';
import { installScript, parseResult, prerequisitesScript, psq, winArg } from './deploy-windows.js';
import { createComposeDeployer } from '../../../../modules/docker-manager/backend/compose-deployer.js';

const L = { fr: 'x', en: 'x' };
const port = (d) => ({ key: 'port', type: 'number', label: L, default: d, min: 1, max: 65535 });
const plex = { docker: { image: 'plexinc/pms-docker', tag: 'latest', ports: [{ container: 32400, key: 'port' }], ready: { type: 'tcp', portKey: 'port' } }, params: [port(32400)], draft: true, manual: L, instanceMap: { instanceName: '{{name}}', baseUrl: 'http://{{host}}:{{param.port}}' } };
const secretApp = { ...plex, draft: undefined, generated: [{ key: 'password', kind: 'password', length: 20 }], docker: { ...plex.docker, env: { PASS: '{{secret.password}}' } }, instanceMap: { instanceName: '{{name}}', username: 'app', password: '{{secret.password}}' } };
const YAML = 'services:\n  web:\n    image: grafana/grafana-oss:latest\n    restart: unless-stopped\n    environment:\n      GF_PASS: ${PASS}\n    ports: ["${PORT}:3000"]\n    volumes: ["data:/var/lib/grafana"]\nvolumes:\n  data:\n';
const grafana = { compose: { yaml: YAML, env: { PORT: '{{param.port}}', PASS: '{{secret.password}}' }, ready: { type: 'tcp', portKey: 'port' } }, params: [port(3000)], generated: [{ key: 'password', kind: 'password', length: 20 }], url: 'http://{{host}}:{{param.port}}', username: 'admin' };
const winApp = { windows: { installer: { url: 'https://example.org/app.msi', sha256: 'a'.repeat(64), type: 'msi', args: ['SERVICENAME=App', 'PASSWORD={{secret.password}}'] }, detect: ['App'], services: ['App'], openPorts: ['port'], setup: ['Set-Content C:\\app.txt {{param.label}}'], ready: { type: 'tcp', portKey: 'port' }, instanceMap: { username: 'win' } },
  params: [port(3306), { key: 'label', type: 'string', label: L, default: 'a b', pattern: "^[a-z' ]+$" }], generated: [{ key: 'password', kind: 'password', length: 20 }], instanceMap: { instanceName: '{{name}}', host: '{{host}}', password: '{{secret.password}}' } };

const admin = { _id: 'u1', role: 'admin', allowedModules: '*' };
const operator = { _id: 'u2', role: 'operator', allowedModules: ['app-catalog', 'dm', 'lin', 'win'] };

function setup({ loaded = [], ssh = () => 0, win = null, containers = [], vaultOk = true, dockerPolicy = {}, license = null, probe = async () => true } = {}) {
  const w = { created: [], containers: [], vault: [], unvaulted: [], stdins: [], cmds: [], scripts: [], removed: [], vols: [], finished: [], docs: [] };
  const insts = { d1: { id: 'd1', moduleId: 'dm', name: 'dock', ownerId: 'x', visibility: 'shared', config: { connectionType: 'local-socket', ...dockerPolicy } }, s1: { id: 's1', moduleId: 'lin', visibility: 'shared', config: {} }, w1: { id: 'w1', moduleId: 'win', name: 'srv', visibility: 'shared', config: { host: '10.0.0.7' } } };
  const docker = {
    ping: async () => {}, listContainers: async () => containers, listImages: async () => [], listNetworks: async () => [{ Id: 'n1', Name: 'x', Labels: { 'com.docker.compose.project': 'ologicos-grafana-mon' } }], listVolumes: async () => ({ Volumes: w.vols }),
    createNetwork: async () => {}, createVolume: async (v) => w.vols.push(v), removeVolume: async (n) => w.removed.push(n), removeNetwork: async (n) => w.removed.push(n), remove: async (n) => w.removed.push(n),
    pullImage: async () => {}, createContainer: async (s) => { w.containers.push(s); return { id: 'c'.repeat(64) }; }, start: async () => {}, inspect: async () => ({ State: { Running: true, Status: 'running' } }), info: async () => ({}), version: async () => ({}),
  };
  const connectors = { docker: { client: () => docker }, rest: {}, ssh: { exec: async (_c, cmd, o) => { w.cmds.push(cmd); if (o?.stdin) w.stdins.push(o.stdin); return { code: ssh(cmd, o) }; }, hostKey: async () => ({ sha256: 'S' }) } };
  const col = { updateOne: async (_q, u) => w.docs.push(u.$set), findOne: async () => null, deleteOne: async (q) => w.removed.push(q.stackName), insertOne: async () => {} };
  const mctx = { connectors, getInstance: async (id) => insts[id], crypto: { encrypt: (v) => ({ enc: v.length }) }, db: { forInstance: () => ({ collection: () => col }), collection: () => col }, events: { emit() {} }, logger: { warn() {}, error() {} } };
  const registry = new Map([
    ['dm', { status: 'loaded', moduleId: 'dm', manifest: { id: 'dm', federation: { composeDeploy: true, docker: {} } }, handlers: { composeDeployer: createComposeDeployer(mctx) } }],
    ['win', { status: 'loaded', moduleId: 'win', manifest: { id: 'win', federation: { windowsExec: true } }, handlers: { windowsExecutor: { run: async (_id, script) => { w.scripts.push(script); return win ? win(w.scripts.length) : result('ok', 0); } } } }],
    ...loaded.map(([id, deploy]) => [id, { status: 'loaded', moduleId: id, manifest: { id, deploy } }]),
  ]);
  const d = createInstanceDeployer({
    registry, connectors, probe, license, sleep: async () => {}, log: { warn() {} },
    vault: vaultOk ? { create: async (u, b) => { w.vault.push({ u, ...b }); return { id: `v${w.vault.length}` }; }, remove: async (_u, id) => w.unvaulted.push(id) } : null,
    instances: { get: async (id) => insts[id] ?? null, list: async ({ moduleId }) => Object.values(insts).filter((i) => i.moduleId === moduleId), create: async (m, body, user, o) => { w.created.push({ m, body, o }); return { id: 'new' }; } },
    sshFederation: { list: async () => [{ osType: 'linux', sourceInstanceId: 's1', name: 'lin', host: '10.0.0.5', sourceModule: 'lin' }], resolve: async () => ({ host: '10.0.0.5', port: 22, username: 'root', password: 'sshSecret99', osType: 'linux' }) },
    dockerFederation: { list: async () => [{ sourceInstanceId: 'd1', name: 'dock', host: '10.0.0.9', sourceModule: 'dm' }], resolve: async () => ({ host: '10.0.0.9' }) },
  });
  d.onFinished((v) => { w.finished.push(v); });
  return { d, w, registry };
}
const result = (out, code, reboot = 0) => `OLOGICOS:${Buffer.from(out).toString('base64')}:${code}:${reboot}`;
const settle = async (d, id) => { for (let i = 0; i < 400; i++) { const v = d.get(id); if (v.status !== 'running') return v; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timeout'); };
const run = async (s, o) => settle(s.d, (await s.d.start({ name: 'mon', user: admin, params: {}, ...o })).deploymentId);
const DOCKER = { kind: 'docker', instanceId: 'd1' }; const SSH = { kind: 'ssh', instanceId: 's1' }; const WIN = { kind: 'windows', instanceId: 'w1' };
process.env.DEPLOY_VERIFY_MS = '0';

test('consigne finale : toujours affichée, sauf celle qui parle d\'une instance non créée', async () => {
  const s = setup(); const go = async (o, name) => (await run(s, { recipe: { ...plex, instanceMap: undefined, ...o }, recipeId: 'builtin:x', appId: 'x', name, target: DOCKER })).manual;
  assert.deepEqual(await go({ draft: undefined }, 'a'), L); assert.equal(await go({ draft: true }, 'b'), null);
});

test('module absent : l\'application se déploie, sans instance, même si elle est demandée', async () => {
  const s = setup();
  const v = await run(s, { recipe: plex, recipeId: 'module:plex', moduleId: 'plex', target: DOCKER, createInstance: true });
  assert.equal(v.status, 'completed', JSON.stringify(v.log));
  assert.equal(v.managed, false); assert.equal(v.instanceId, null); assert.equal(v.manual, null);
  assert.equal(v.access, 'http://10.0.0.9:32400');
  assert.equal(s.w.created.length, 0); assert.equal(s.w.vault.length, 0);
  assert.equal(s.w.containers[0].name, 'ologicos-plex-mon');
  assert.equal(s.w.finished[0].userId, 'u1');
});

test('module chargé : instance par défaut ; option décochée = secret au coffre de l\'appelant, jamais dans la vue', async () => {
  const a = setup({ loaded: [['app', secretApp]] });
  const x = await run(a, { moduleId: 'app', target: DOCKER });
  assert.equal(x.instanceId, 'new'); assert.equal(a.w.vault.length, 0);
  const b = setup({ loaded: [['app', secretApp]] });
  const v = await run(b, { moduleId: 'app', target: DOCKER, createInstance: false });
  assert.equal(v.status, 'completed'); assert.equal(b.w.created.length, 0);
  const [e] = b.w.vault; const pwd = e.secretPayload.password;
  assert.equal(e.u, admin); assert.equal(e.secretPayload.username, 'app'); assert.equal(b.w.containers[0].Env[0], `PASS=${pwd}`);
  assert.deepEqual(v.vault, [{ id: 'v1', label: e.label }]); assert.ok(!JSON.stringify([v, b.w.finished]).includes(pwd));
});

test('sans coffre : refus avant toute action si un secret serait perdu', async () => {
  const s = setup({ vaultOk: false });
  await assert.rejects(s.d.start({ recipe: secretApp, moduleId: 'app', name: 'a', user: admin, target: DOCKER }), (e) => e.code === 'VAULT_UNAVAILABLE');
  assert.equal(s.w.containers.length, 0);
  assert.equal((await run(s, { recipe: plex, moduleId: 'plex', target: DOCKER })).status, 'completed', 'aucun secret : coffre inutile');
});

test('module lié non autorisé : déploiement permis sans instance, refusé si l\'instance est exigée', async () => {
  const s = setup({ loaded: [['app', secretApp]] });
  await assert.rejects(s.d.start({ moduleId: 'app', name: 'a', user: operator, target: DOCKER, createInstance: true }), (e) => e.code === 'MODULE_FORBIDDEN' && e.statusCode === 403);
  const v = await run(s, { moduleId: 'app', user: operator, target: DOCKER });
  assert.equal(v.status, 'completed'); assert.equal(v.managed, false);
});

test('cibles : limitées aux méthodes de la recette', async () => {
  const { d } = setup();
  assert.deepEqual((await d.targets({ recipe: winApp })).map((t) => t.kind), ['windows']);
  assert.deepEqual((await d.targets({ recipe: grafana })).map((t) => t.kind), ['ssh', 'docker']);
  await assert.rejects(d.start({ recipe: grafana, appId: 'grafana', name: 'a', user: admin, target: WIN }), (e) => e.code === 'INVALID_METHOD');
  await assert.rejects(d.start({ recipe: { ...grafana, ...winApp }, appId: 'x', name: 'a', user: admin, target: DOCKER, method: 'windows' }), (e) => e.code === 'UNSUPPORTED_TARGET');
});

test('Compose sur un hôte Docker : stack étiquetée, variables rendues, YAML et secret chiffré conservés', async () => {
  const s = setup();
  const v = await run(s, { recipe: grafana, recipeId: 'builtin:grafana', appId: 'grafana', target: DOCKER, params: { port: 3100 } });
  assert.equal(v.status, 'completed', JSON.stringify(v.log));
  const c = s.w.containers[0]; const pwd = s.w.vault[0].secretPayload.password;
  assert.equal(c.Labels['com.docker.compose.project'], 'ologicos-grafana-mon');
  assert.deepEqual(c.Env, [`GF_PASS=${pwd}`]); assert.equal(c.HostConfig.PortBindings['3000/tcp'][0].HostPort, '3100');
  assert.equal(v.access, 'http://10.0.0.9:3100');
  const saved = JSON.stringify(s.w.docs); assert.ok(!saved.includes(pwd) && !JSON.stringify(v).includes(pwd));
});

test('Compose sur Docker : stack existante refusée ; échec tardif nettoyable (volumes, réseau, coffre)', async () => {
  const a = setup({ containers: [{ Id: 'z', Names: ['/z'], Labels: { 'com.docker.compose.project': 'ologicos-grafana-mon' }, Ports: [] }] });
  const x = await run(a, { recipe: grafana, appId: 'grafana', target: DOCKER });
  assert.equal(x.code, 'ALREADY_DEPLOYED'); assert.equal(x.cleanable, false, 'ne jamais proposer de supprimer la stack de quelqu\'un d\'autre');
  const b = setup({ probe: async () => false });
  const real = Date.now; let t = real(); Date.now = () => (t += 20_000);
  let v; try { v = await run(b, { recipe: grafana, appId: 'grafana', target: DOCKER }); } finally { Date.now = real; }
  assert.equal(v.code, 'READY_TIMEOUT'); assert.equal(v.cleanable, true); assert.equal(v.vault.length, 1);
  await b.d.cleanup(v.id, { user: admin });
  assert.ok(b.w.removed.includes('ologicos-grafana-mon_data') && b.w.removed.includes('n1'), JSON.stringify(b.w.removed));
  assert.deepEqual(b.w.unvaulted, ['v1']); assert.deepEqual(b.d.get(v.id).vault, []);
});

test('Compose : socket Docker refusé si l\'instance ne l\'autorise pas', async () => {
  const sock = { compose: { yaml: 'services:\n  a:\n    image: x/y:1\n    volumes: ["/var/run/docker.sock:/var/run/docker.sock"]\n', ready: { type: 'none' }, requiresDockerSocket: true } };
  assert.equal((await run(setup(), { recipe: sock, appId: 'a', target: DOCKER })).code, 'MOUNT_FORBIDDEN');
  assert.equal((await run(setup({ dockerPolicy: { allowDockerSocketMount: true } }), { recipe: sock, appId: 'a', target: DOCKER })).status, 'completed');
  const linux = setup();
  assert.equal((await run(linux, { recipe: sock, appId: 'a', target: SSH })).status, 'completed');
  assert.equal((await run(setup(), { recipe: { compose: { ...sock.compose, requiresDockerSocket: false } }, appId: 'a', target: SSH })).code, 'MOUNT_FORBIDDEN');
});

test('Compose sur Linux : fichier normalisé sur stdin, options inconnues écartées, script valide, nettoyage', async () => {
  const s = setup();
  const yaml = `${YAML}    driver_opts: { type: none, o: bind, device: / }\n`;
  const v = await run(s, { recipe: { ...grafana, compose: { ...grafana.compose, yaml } }, appId: 'grafana', target: SSH });
  assert.equal(v.status, 'completed', JSON.stringify(v.log));
  const script = s.w.stdins[0]; const pwd = s.w.vault[0].secretPayload.password;
  const file = JSON.parse(Buffer.from(/<<'OLOGICOS_EOF'.*\n([\s\S]*?)\nOLOGICOS_EOF/.exec(script)[1], 'base64').toString());
  assert.equal(file.services.web.environment.GF_PASS, pwd); assert.equal(file.services.web.ports[0].published, '3000');
  assert.deepEqual(file.volumes, { data: { name: 'ologicos-grafana-mon_data' } });
  assert.ok(!s.w.cmds.join().includes(pwd) && !JSON.stringify(v).includes(pwd));
  for (const x of [script, s.w.cmds[0]]) assert.equal(spawnSync('bash', ['-n'], { input: x }).status, 0);
  for (const [exit, code] of [[13, 'DOCKER_MISSING'], [14, 'SUDO_REQUIRED'], [15, 'ALREADY_DEPLOYED'], [18, 'PORT_IN_USE'], [19, 'COMPOSE_MISSING']]) assert.equal((await run(setup({ ssh: () => exit }), { recipe: grafana, appId: 'grafana', target: SSH })).code, code);
  const f = setup({ ssh: (cmd, o) => (o?.stdin?.includes('up -d') ? 1 : 0) });
  const bad = await run(f, { recipe: grafana, appId: 'grafana', target: SSH });
  assert.equal(bad.code, 'INSTALL_FAILED'); assert.equal(bad.cleanable, true);
  await f.d.cleanup(bad.id, { user: admin });
  assert.match(f.w.stdins.at(-1), /down -v/); assert.equal(spawnSync('bash', ['-n'], { input: f.w.stdins.at(-1) }).status, 0);
});

test('PowerShell : citation des valeurs et des arguments', () => {
  assert.equal(psq("a'b"), "'a''b'"); assert.equal(psq('a’b'), "'a’’b'"); assert.equal(psq('$(x)`n'), "'$(x)`n'");
  assert.equal(winArg('/S'), '/S'); assert.equal(winArg('DIR=C:\\Mes apps\\'), 'DIR="C:\\Mes apps\\\\"'); assert.equal(winArg('a b'), '"a b"');
  assert.throws(() => winArg('a"b'), (e) => e.code === 'RECIPE_INVALID');
  assert.equal(parseResult('bruit'), null);
  assert.deepEqual(parseResult(`x${result('é', 7, 1)}`), { output: 'é', code: 7, reboot: true });
});

test('Windows : installateur vérifié, service, pare-feu, valeurs citées, instance propre à la méthode', async () => {
  const s = setup({ loaded: [['app', winApp]], win: (n) => result(n === 2 ? 'journal' : '', 0, n === 2 ? 1 : 0) });
  const v = await run(s, { moduleId: 'app', target: WIN, params: { label: 'l app' } });
  assert.equal(v.status, 'completed', JSON.stringify(v.log)); assert.equal(v.warning, 'REBOOT_REQUIRED');
  const [pre, inst] = s.w.scripts; const pwd = s.w.created[0].body.config.password;
  assert.match(pre, /Administrator/); assert.match(pre, /Get-Service -Name 'App'/); assert.match(pre, /LocalPort 3306/);
  assert.ok(inst.indexOf('Get-FileHash') < inst.indexOf('Start-Process'), 'empreinte vérifiée avant exécution');
  assert.ok(inst.includes('A'.repeat(64)) && inst.includes(`PASSWORD=${pwd}`) && inst.includes("Set-Content C:\\app.txt 'l app'"));
  assert.match(inst, /New-NetFirewallRule .*-LocalPort 3306/);
  assert.equal(s.w.created[0].body.config.username, 'win'); assert.equal(s.w.created[0].body.config.host, '10.0.0.7');
  assert.ok(!JSON.stringify(v).includes(pwd));
  for (const x of [prerequisitesScript(winApp.windows, [1]), installScript(winApp.windows, { param: { label: 'a' }, secret: { password: 'p' } }, { name: "l'x", ports: [1] })]) assert.equal((x.match(/\{/g) ?? []).length, (x.match(/\}/g) ?? []).length);
});

test('Windows : codes d\'échec, connexion refusée ; le secret est masqué même renvoyé par l\'installateur', async () => {
  for (const [code, expected] of [[14, 'ADMIN_REQUIRED'], [15, 'ALREADY_DEPLOYED'], [18, 'PORT_IN_USE'], [1, 'PREREQUISITES_FAILED']]) assert.equal((await run(setup({ win: () => result('', code) }), { recipe: winApp, appId: 'app', target: WIN })).code, expected);
  for (const [code, expected] of [[20, 'CHECKSUM_MISMATCH'], [21, 'DOWNLOAD_FAILED'], [1, 'INSTALL_FAILED']]) assert.equal((await run(setup({ win: (n) => result('', n === 2 ? code : 0) }), { recipe: winApp, appId: 'app', target: WIN })).code, expected);
  assert.equal((await run(setup({ win: () => { throw Object.assign(new Error('x'), { code: 'AUTH' }); } }), { recipe: winApp, appId: 'app', target: WIN })).code, 'WINDOWS_AUTH');
  assert.equal((await run(setup({ win: () => { throw Object.assign(new Error('x'), { code: 'TIMEOUT' }); } }), { recipe: winApp, appId: 'app', target: WIN })).code, 'WINDOWS_UNREACHABLE');
  const s = setup(); s.registry.get('win').handlers.windowsExecutor.run = async (_i, script) => result(/PASSWORD=(\w+)/.exec(script)?.[0] ?? '', 0);
  const v = await run(s, { recipe: winApp, appId: 'app', target: WIN });
  assert.ok(v.log.join('\n').includes('PASSWORD=[expurgé]'), v.log.join('\n'));
});

test('façade : erreurs de schéma situées, stack Compose vérifiée avec des valeurs d\'exemple', () => {
  const { d, registry } = setup();
  const f = createDeploymentsFacade({ deployer: d, registry });
  assert.deepEqual(f.validateRecipe(grafana), []); assert.deepEqual(f.validateRecipe(winApp), []);
  assert.ok(f.validateRecipe({ docker: { image: 'BAD IMAGE', tag: 'x' } }).some((e) => e.path === 'docker/image'));
  assert.ok(f.validateRecipe({}).length); assert.ok(f.validateRecipe({ ...plex, inconnu: 1 }).some((e) => e.detail === 'inconnu'));
  assert.deepEqual(f.validateRecipe({ ...grafana, compose: { ...grafana.compose, env: { PORT: '{{param.port}}' } } }).map((e) => [e.code, e.detail]), [['missing_variable', 'PASS']]);
  assert.equal(f.validateRecipe({ compose: { yaml: 'services: [' } })[0].code, 'yaml_syntax');
  assert.equal(f.validateRecipe({ ...plex, windows: { installer: { url: 'http://x/a.msi', sha256: 'zz', type: 'msi' } } }).length, 2);
});
