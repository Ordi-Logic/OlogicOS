import test from 'node:test';
import assert from 'node:assert/strict';
import { createSatelliteDeployer, createDeployLog, DeployError } from './deploy.js';
import { createSatellitesService } from './service.js';
import { createMemorySatellitesRepo } from '../repos/satellites.js';
import { createDockerFederation } from './docker-federation.js';

const TOKEN_RE = /olenr_/;
function setup({ ssh = {}, docker = {}, online = true, version = '1.2.3' } = {}) {
  const repo = createMemorySatellitesRepo();
  const service = createSatellitesService({ repo });
  const calls = { exec: [], docker: [], events: [], progress: [] };
  const sshFederation = {
    list: async () => [{ sourceModule: 'linux-host-monitor', sourceInstanceId: 'h1', name: 'srv', host: '10.0.0.5', osType: 'linux' }, { sourceInstanceId: 'sw', name: 'sw', osType: 'cisco-ios' }],
    resolve: async () => ({ host: '10.0.0.5', port: 22, username: 'u', password: 'p', osType: 'linux', name: 'srv', config: {} }),
  };
  const dockerFederation = { list: async () => [{ sourceModule: 'docker-manager', sourceInstanceId: 'd1', name: 'dk', host: '10.0.0.6' }], resolve: async () => ({ connectionType: 'tcp-proxy', host: '10.0.0.6', port: 2375, name: 'dk' }) };
  const connectors = {
    ssh: { exec: async (_t, cmd, o) => { calls.exec.push({ cmd, stdin: o?.stdin }); const r = ssh.exec?.(cmd) ?? { code: 0, stdout: '', stderr: '' }; if (r instanceof Error) throw r; if (r.out) o?.onData?.(r.out, 'stdout'); return r; } },
    docker: { client: () => ({
      ping: async () => { if (docker.down) throw new Error('x'); },
      listContainers: async () => docker.containers ?? [],
      buildImage: async (o) => { calls.docker.push(['build', o]); if (docker.slow) await new Promise((r) => setTimeout(r, docker.slow)); if (docker.buildFail) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); },
      pullImage: async (i) => calls.docker.push(['pull', i]),
      createContainer: async (spec) => { calls.docker.push(['create', spec]); return { id: 'c1' }; },
      start: async () => calls.docker.push(['start']),
      logs: async () => ({ lines: [{ stream: 'stderr', text: 'connect ECONNREFUSED 10.0.0.1:3001 olenr_abc.def' }] }),
    }) },
  };
  const handlers = {};
  const d = createSatelliteDeployer({ service, hub: { isOnline: () => online }, bus: { emit: (e) => calls.events.push(e), on: (t, f) => { handlers[t] = f; } }, sshFederation, dockerFederation, connectors, version,
    emitProgress: (p) => calls.progress.push(p), heartbeatMs: docker.heartbeatMs ?? 30_000, sleep: async () => {}, enrollTimeoutMs: online ? 1000 : -1, log: {} });
  return { d, repo, calls, handlers };
}
const base = { name: 'site-a', masterUrl: 'https://m:3001', fingerprint: 'sha256:ab' };
const settle = async (repo, id) => { for (let i = 0; i < 50; i++) { const s = (await repo.findById(id)); if (s.deploy && s.deploy.status !== 'running') return s.deploy; await new Promise((r) => setTimeout(r, 5)); } throw new Error('no end'); };

test('liste les cibles : seuls les hôtes Linux SSH et Docker', async () => {
  const { d } = setup();
  assert.deepEqual((await d.targets()).map((t) => `${t.kind}:${t.instanceId}`), ['ssh:h1', 'docker:d1']);
});

test('SSH : succès, jeton jamais dans la ligne de commande ni dans la progression', async () => {
  const { d, repo, calls } = setup();
  const { deploymentId } = await d.start({ ...base, target: { kind: 'ssh', instanceId: 'h1' }, mode: 'systemd' });
  const res = await settle(repo, deploymentId);
  assert.equal(res.status, 'completed');
  assert.ok(calls.exec.every((c) => !TOKEN_RE.test(c.cmd)));
  assert.match(calls.exec.at(-1).stdin, /--enroll-token 'olenr_/);
  assert.match(calls.exec.at(-1).stdin, /v1\.2\.3\/scripts\/install\.sh/);
  assert.ok(!JSON.stringify([calls.progress, calls.events, res]).match(TOKEN_RE));
});

test('SSH : maître secondaire → rôle secondary transmis à install.sh ; refusé sur un hôte Docker, sans créer de satellite', async () => {
  const { d, repo, calls } = setup();
  const { deploymentId } = await d.start({ ...base, target: { kind: 'ssh', instanceId: 'h1' }, secondary: true });
  const res = await settle(repo, deploymentId); assert.equal(res.status, 'completed'); assert.match(res.log.join('\n'), /--role secondary/);
  assert.match(calls.exec.at(-1).stdin, /--role secondary --mode systemd/);
  await assert.rejects(d.start({ ...base, name: 'autre', target: { kind: 'docker', instanceId: 'd1' }, secondary: true }), { code: 'SECONDARY_SSH_ONLY' });
  assert.equal((await repo.list()).length, 1);
});

test('SSH : sudo absent → SUDO_REQUIRED', async () => {
  const { d, repo } = setup({ ssh: { exec: () => ({ code: 14, stdout: '', stderr: '' }) } });
  const { deploymentId } = await d.start({ ...base, target: { kind: 'ssh', instanceId: 'h1' } });
  assert.equal((await settle(repo, deploymentId)).code, 'SUDO_REQUIRED');
});

test('SSH : hôte injoignable → SSH_UNREACHABLE ; authentification → SSH_AUTH', async () => {
  for (const [code, want] of [['CONNECT', 'SSH_UNREACHABLE'], ['AUTH', 'SSH_AUTH']]) {
    const { d, repo } = setup({ ssh: { exec: () => Object.assign(new Error('x'), { code }) } });
    const { deploymentId } = await d.start({ ...base, target: { kind: 'ssh', instanceId: 'h1' } });
    assert.equal((await settle(repo, deploymentId)).code, want);
  }
});

test('SSH : échec de l\'installeur → INSTALL_FAILED, sans sortie brute', async () => {
  let n = 0;
  const { d, repo } = setup({ ssh: { exec: () => ({ code: n++ === 0 ? 0 : 1, stdout: 'olenr_secret', stderr: 'olenr_secret' }) } });
  const { deploymentId } = await d.start({ ...base, target: { kind: 'ssh', instanceId: 'h1' } });
  const res = await settle(repo, deploymentId);
  assert.equal(res.code, 'INSTALL_FAILED');
  assert.ok(!JSON.stringify(res).includes('olenr_secret'));
});

test('enrôlement jamais observé → ENROLL_TIMEOUT', async () => {
  const { d, repo } = setup({ online: false });
  const { deploymentId } = await d.start({ ...base, target: { kind: 'ssh', instanceId: 'h1' } });
  assert.equal((await settle(repo, deploymentId)).code, 'ENROLL_TIMEOUT');
});

test('Docker : construit depuis le dépôt au tag de la version puis démarre le conteneur sans port publié', async () => {
  const { d, repo, calls } = setup();
  const { deploymentId } = await d.start({ ...base, target: { kind: 'docker', instanceId: 'd1' } });
  assert.equal((await settle(repo, deploymentId)).status, 'completed');
  const b = calls.docker.find((c) => c[0] === 'build')[1];
  assert.equal(b.remote, 'https://github.com/Ordi-Logic/OlogicOS.git#v1.2.3');
  const spec = calls.docker.find((c) => c[0] === 'create')[1];
  assert.equal(spec.HostConfig.PortBindings, undefined);
  assert.ok(spec.Env.includes('OLOGICOS_ROLE=satellite'));
  assert.deepEqual(spec.Healthcheck, { Test: ['NONE'] });
});

test('Docker : conteneur existant → ALREADY_DEPLOYED, hôte hors ligne → DOCKER_UNREACHABLE, build raté → IMAGE_BUILD_FAILED', async () => {
  for (const [opt, want] of [[{ containers: [{ Names: ['/ologicos-satellite'] }] }, 'ALREADY_DEPLOYED'], [{ down: true }, 'DOCKER_UNREACHABLE'], [{ buildFail: true }, 'IMAGE_BUILD_FAILED']]) {
    const { d, repo } = setup({ docker: opt });
    const { deploymentId } = await d.start({ ...base, target: { kind: 'docker', instanceId: 'd1' } });
    assert.equal((await settle(repo, deploymentId)).code, want);
  }
});

test('cible inconnue, mode invalide, version inconnue et doublon refusés', async () => {
  const { d } = setup();
  await assert.rejects(d.start({ ...base, target: { kind: 'ssh', instanceId: 'nope' } }), (e) => e instanceof DeployError && e.code === 'NOT_FOUND');
  await assert.rejects(d.start({ ...base, target: { kind: 'ssh', instanceId: 'h1' }, mode: 'rm -rf' }), (e) => e.code === 'INVALID_MODE');
  await assert.rejects(setup({ version: null }).d.start({ ...base, target: { kind: 'ssh', instanceId: 'h1' } }), (e) => e.code === 'MASTER_VERSION_UNKNOWN');
});

test('fédération Docker : n\'expose que les modules déclarant federation.docker, sans secret dans list()', async () => {
  const registry = new Map([['docker-manager', { moduleId: 'docker-manager', status: 'loaded', manifest: { federation: { docker: { connectionTypeKey: 'connectionType', hostKey: 'host', passwordKey: 'password' } } } }], ['x', { moduleId: 'x', status: 'loaded', manifest: {} }]]);
  const f = createDockerFederation({ registry, listInstances: async () => [{ id: 'i', name: 'n', config: { connectionType: 'ssh', host: 'h', password: 'secret' } }], getInstanceAny: async () => ({ moduleId: 'docker-manager', name: 'n', config: { connectionType: 'ssh', host: 'h', username: 'u', password: 'secret' } }) });
  const l = await f.list();
  assert.equal(l.length, 1);
  assert.ok(!JSON.stringify(l).includes('secret'));
  assert.equal((await f.resolve('i')).password, 'secret');
});

test('journal : jetons et séquences ANSI expurgés, borné à 200 lignes', () => {
  const l = createDeployLog();
  l.add('\u001b[32mok\u001b[0m --enroll-token \'olenr_abc.def\' OLOGICOS_ENROLL_TOKEN=olenr_x.y session olsat_zz.w\n');
  assert.ok(!l.snapshot().join('\n').match(/olenr_|olsat_|abc\.def/));
  for (let i = 0; i < 300; i++) l.add(`ligne ${i}\n`);
  assert.equal(l.snapshot().length, 200);
  const m = createDeployLog(); m.add('a: olenr_a.b'); assert.ok(!m.snapshot().join().includes('olenr_a.b'));
});

test('SSH échec : la sortie de l\'installeur est dans le journal du déploiement, sans jeton', async () => {
  let n = 0;
  const { d, repo } = setup({ ssh: { exec: () => ({ code: n++ === 0 ? 0 : 1, out: 'Node.js manquant\ninstall --enroll-token olenr_aa.bb\n' }) } });
  const { deploymentId } = await d.start({ ...base, target: { kind: 'ssh', instanceId: 'h1' } });
  const res = await settle(repo, deploymentId);
  assert.equal(res.code, 'INSTALL_FAILED');
  const log = res.log.join('\n');
  assert.match(log, /Node\.js manquant/);
  assert.ok(!log.includes('olenr_'));
});

test('Docker jamais enrôlé : le journal du conteneur est joint (jeton expurgé)', async () => {
  const { d, repo } = setup({ online: false });
  const { deploymentId } = await d.start({ ...base, target: { kind: 'docker', instanceId: 'd1' } });
  const res = await settle(repo, deploymentId);
  assert.equal(res.code, 'ENROLL_TIMEOUT');
  const log = res.log.join('\n');
  assert.match(log, /ECONNREFUSED/);
  assert.ok(!log.includes('olenr_'));
});

test('SSH installé mais non enrôlé : le journal du service est joint, jeton expurgé', async () => {
  const seen = [];
  let n = 0;
  const { d, repo } = setup({ ssh: { exec: (cmd) => { seen.push(cmd); n++; return n === 1 ? { code: 0 } : n === 2 ? { code: 1, out: '✗ non enrôlé après 90 s\n' } : { code: 0, out: 'Connexion au maître impossible (unreachable). olenr_q.r\n' }; } } });
  const { deploymentId } = await d.start({ ...base, target: { kind: 'ssh', instanceId: 'h1' }, mode: 'systemd' });
  const res = await settle(repo, deploymentId);
  assert.equal(res.code, 'INSTALL_FAILED');
  const log = res.log.join('\n');
  assert.match(log, /journal du service satellite/);
  assert.match(log, /unreachable/);
  assert.ok(!log.includes('olenr_'));
  assert.match(seen.at(-1), /journalctl -u ologicos-satellite/);
});

test('déploiement jugé échoué puis satellite en ligne : le statut passe à « terminé »', async () => {
  const { d, repo, handlers } = setup({ online: false });
  const { deploymentId } = await d.start({ ...base, target: { kind: 'ssh', instanceId: 'h1' } });
  assert.equal((await settle(repo, deploymentId)).status, 'failed');
  await handlers['core.satellite.online']({ payload: { satelliteId: deploymentId } });
  const s = await repo.findById(deploymentId);
  assert.equal(s.deploy.status, 'completed'); assert.equal(s.deploy.code, null); assert.equal(s.deploy.percent, 100);
  assert.match(s.deploy.log.at(-1), /finalement enrôlé/);
});

test('Docker : message de vie pendant un build muet, et cause réelle de l\'échec dans le journal', async () => {
  const { d, repo } = setup({ docker: { slow: 60, heartbeatMs: 10, buildFail: true } });
  const { deploymentId } = await d.start({ ...base, target: { kind: 'docker', instanceId: 'd1' } });
  const res = await settle(repo, deploymentId);
  assert.equal(res.code, 'IMAGE_BUILD_FAILED');
  const log = res.log.join('\n');
  assert.match(log, /construction en cours depuis/);
  assert.match(log, /ECONNRESET/);
});
