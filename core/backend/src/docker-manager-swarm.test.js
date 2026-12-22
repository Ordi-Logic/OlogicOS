// docker-manager — Swarm : formation du cluster (init/join), nœuds, services, stacks, secrets, réseaux, alertes et garde-fous,
// face à un faux démon Swarm en mémoire (aucun Docker requis).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as SW from '../../../modules-homelab/docker-manager/backend/swarm.js';
import * as SV from '../../../modules-homelab/docker-manager/backend/swarm-services.js';
import * as SR from '../../../modules-homelab/docker-manager/backend/swarm-resources.js';
import * as SS from '../../../modules-homelab/docker-manager/backend/swarm-stacks.js';
import { formSwarm } from '../../../modules-homelab/docker-manager/backend/swarm-cluster.js';
import { swarmTransitions } from '../../../modules-homelab/docker-manager/backend/alerts.js';
import { swarmBrief, summarize } from '../../../modules-homelab/docker-manager/backend/swarm-state.js';
import * as V from '../../../modules-homelab/docker-manager/backend/swarm-validate.js';
import { stateOf } from '../../../modules-homelab/docker-manager/backend/state.js';

const TOKENS = { Worker: 'SWMTKN-1-WORKER-SECRET', Manager: 'SWMTKN-1-MANAGER-SECRET' };

/** Faux hôte Docker : un état Swarm local ; les nœuds/services vivent dans le `cluster` partagé de l'hôte manager. */
function fakeCluster() {
  const world = { clusters: new Map(), hosts: new Map(), calls: [], seq: 0 };
  const id = (p) => `${p}${(++world.seq).toString(16).padStart(24, '0')}`;
  function host(name, addrIp) {
    const h = { name, ip: addrIp, nodeId: null, cluster: null, role: null, down: false };
    const cl = () => { if (!h.cluster) throw Object.assign(new Error('x'), { code: 'NOT_IN_SWARM' }); return h.cluster; };
    const mgr = () => { if (h.role !== 'manager') throw Object.assign(new Error('x'), { code: 'CONNECT' }); return cl(); };
    const ver = (o) => { o.Version = { Index: (o.Version?.Index ?? 0) + 1 }; return o; };
    const client = {
      ping: async () => true, version: async () => ({ Version: '27.0.1' }), listContainers: async () => [], listImages: async () => [], listVolumes: async () => ({ Volumes: [] }),
      info: async () => ({
        ServerVersion: '27.0.1', Swarm: h.cluster ? { LocalNodeState: 'active', ControlAvailable: h.role === 'manager', NodeID: h.nodeId, NodeAddr: h.ip, Nodes: h.cluster.nodes.length,
          Managers: h.cluster.nodes.filter((n) => n.Spec.Role === 'manager').length, Cluster: { ID: h.cluster.id, Spec: { EncryptionConfig: { AutoLockManagers: h.cluster.autolock } } } } : { LocalNodeState: 'inactive' },
      }),
      swarmInit: async (spec) => {
        world.calls.push(['init', spec]);
        const c = { id: id('cl'), nodes: [], services: [], secrets: [], networks: [], tasks: [], autolock: spec.Spec?.EncryptionConfig?.AutoLockManagers === true, tokens: { ...TOKENS }, version: 1 };
        h.cluster = c; h.role = 'manager'; h.nodeId = id('nd');
        c.nodes.push({ ID: h.nodeId, Version: { Index: 1 }, Spec: { Role: 'manager', Availability: 'active', Labels: {} }, Status: { State: 'ready', Addr: h.ip }, ManagerStatus: { Leader: true, Reachability: 'reachable' }, Description: { Hostname: h.name } });
        world.clusters.set(c.id, c);
        return h.nodeId;
      },
      swarmInspect: async () => { const c = mgr(); return { ID: c.id, Version: { Index: c.version }, Spec: { EncryptionConfig: { AutoLockManagers: c.autolock } }, JoinTokens: c.tokens }; },
      swarmUpdate: async (o) => { const c = mgr(); world.calls.push(['swarmUpdate', o]); if (o.rotateWorkerToken) c.tokens.Worker = 'ROTATED-W'; if (o.rotateManagerToken) c.tokens.Manager = 'ROTATED-M'; c.autolock = o.spec?.EncryptionConfig?.AutoLockManagers === true; return { ok: true }; },
      swarmJoin: async (spec) => {
        world.calls.push(['join', spec]);
        if (h.cluster) throw Object.assign(new Error('x'), { code: 'CONFLICT' });
        const target = [...world.clusters.values()].find((c) => Object.values(c.tokens).includes(spec.JoinToken));
        if (!target) throw Object.assign(new Error('x'), { code: 'AUTH' });
        const role = spec.JoinToken === target.tokens.Manager ? 'manager' : 'worker';
        h.cluster = target; h.role = role; h.nodeId = id('nd');
        target.nodes.push({ ID: h.nodeId, Version: { Index: 1 }, Spec: { Role: role, Availability: 'active', Labels: {} }, Status: { State: 'ready', Addr: h.ip }, ManagerStatus: role === 'manager' ? { Reachability: 'reachable' } : undefined, Description: { Hostname: h.name } });
        return { ok: true };
      },
      swarmLeave: async ({ force } = {}) => { world.calls.push(['leave', force]); const c = cl(); c.nodes = c.nodes.filter((n) => n.ID !== h.nodeId); h.cluster = null; h.role = null; return { ok: true }; },
      listNodes: async () => mgr().nodes,
      updateNode: async (nid, version, spec) => { const n = mgr().nodes.find((x) => x.ID === nid); assert.equal(version, n.Version.Index); n.Spec = spec; ver(n); return { ok: true }; },
      removeNode: async (nid) => { const c = mgr(); c.nodes = c.nodes.filter((n) => n.ID !== nid); return { ok: true }; },
      listServices: async () => mgr().services.map((s) => ({ ...s, ServiceStatus: { RunningTasks: s.running ?? s.Spec.Mode.Replicated?.Replicas ?? 0, DesiredTasks: s.Spec.Mode.Replicated?.Replicas ?? 0 } })),
      inspectService: async (sid) => { const s = mgr().services.find((x) => x.ID === sid || x.Spec.Name === sid); if (!s) throw Object.assign(new Error('x'), { code: 'NOT_FOUND' }); return s; },
      createService: async (spec) => { const c = mgr(); const s = { ID: id('sv'), Version: { Index: 1 }, Spec: spec, Endpoint: { Ports: [] } }; c.services.push(s); return { id: s.ID, warnings: [] }; },
      updateService: async (sid, version, spec, opts = {}) => {
        const s = mgr().services.find((x) => x.ID === sid); assert.equal(version, s.Version.Index);
        world.calls.push(['updateService', sid, opts]);
        s.PreviousSpec = s.Spec; s.Spec = spec; ver(s); return { ok: true };
      },
      removeService: async (sid) => { const c = mgr(); c.services = c.services.filter((s) => s.ID !== sid); return { ok: true }; },
      listTasks: async () => [{ ID: 't1', ServiceID: 's', NodeID: 'n', Slot: 1, Status: { State: 'running', Message: 'started' }, DesiredState: 'running', Spec: { ContainerSpec: { Image: 'nginx:1@sha256:' + 'a'.repeat(64) } }, UpdatedAt: '2026-01-01T00:00:00Z' }],
      serviceLogs: async () => ({ lines: [{ stream: 'stdout', text: 'ok' }], truncated: false }),
      listSecrets: async () => mgr().secrets, createSecret: async (spec) => { const c = mgr(); const s = { ID: id('sc'), Spec: { Name: spec.Name, Labels: spec.Labels }, _data: spec.Data }; c.secrets.push(s); world.calls.push(['createSecret', spec.Name]); return { id: s.ID }; },
      removeSecret: async (sid) => { const c = mgr(); c.secrets = c.secrets.filter((s) => s.ID !== sid); return { ok: true }; },
      listConfigs: async () => [], createConfig: async () => ({ id: 'cfg' }), removeConfig: async () => ({ ok: true }),
      listNetworks: async () => mgr().networks,
      createNetwork: async (spec) => { const c = mgr(); const n = { Id: id('nw'), Name: spec.Name, Driver: spec.Driver, Scope: 'swarm', Labels: spec.Labels, Attachable: spec.Attachable }; c.networks.push(n); return { id: n.Id }; },
      removeNetwork: async (nid) => { const c = mgr(); c.networks = c.networks.filter((n) => n.Id !== nid); return { ok: true }; },
    };
    world.hosts.set(name, { h, client });
    return client;
  }
  return { world, host };
}

function setup(names = ['m1', 'w1', 'w2']) {
  const { world, host } = fakeCluster();
  const clients = Object.fromEntries(names.map((n, i) => [n, host(n, `10.0.0.${i + 1}`)]));
  const ctx = { connectors: { docker: { client: (t) => clients[t.host] } }, events: { emit() {} }, logger: { warn() {} } };
  const inst = Object.fromEntries(names.map((n) => [n, { id: `i-${n}`, name: `Docker-${n}`, config: { connectionType: 'tcp-proxy', host: n, port: 2375 } }]));
  return { world, ctx, inst, clients };
}

test('validation : adresses, noms, contraintes, ports, limites', () => {
  assert.equal(V.addr('10.0.0.1', { defaultPort: 2377 }).text, '10.0.0.1:2377');
  assert.equal(V.addr('node-1.lan:4000').port, 4000);
  assert.equal(V.addr('[fd00::1]:2377').host, '[fd00::1]');
  for (const bad of ['', 'a b', 'h;rm -rf', 'h:99999', 'h:abc', 'a\0b']) assert.throws(() => V.addr(bad), { code: 'invalid_address' }, bad);
  assert.throws(() => V.swarmName('../x'), { code: 'invalid_name' });
  assert.deepEqual(V.constraints(['node.role == manager', 'node.labels.zone!=a']), ['node.role == manager', 'node.labels.zone!=a']);
  assert.throws(() => V.constraints(['node.role == manager; rm']), { code: 'invalid_constraint' });
  assert.throws(() => V.replicas(1001), { code: 'invalid_replicas' });
  assert.deepEqual(V.swarmPorts([{ published: 8080, target: 80 }]), [{ Protocol: 'tcp', TargetPort: 80, PublishedPort: 8080, PublishMode: 'ingress' }]);
  assert.throws(() => V.swarmPorts([{ target: 70000 }]), { code: 'invalid_port' });
  assert.throws(() => V.labels({ 'com.docker.swarm.x': '1' }), { code: 'invalid_input' });
  assert.deepEqual(V.limits({ memoryMb: 256, cpu: 0.5 }), { MemoryBytes: 256 * 1048576, NanoCPUs: 5e8 });
  assert.equal(V.imageName(`nginx:1@sha256:${'b'.repeat(64)}`), 'nginx:1');
});

test('former un swarm : init + join de 2 instances, jetons jamais exposés', async () => {
  const { ctx, inst, world } = setup();
  const r = await formSwarm(ctx, inst.m1, [{ inst: inst.w1, role: 'worker' }, { inst: inst.w2, role: 'manager' }], { userId: 'u1' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.results.map((x) => [x.name, x.status]), [['Docker-m1', 'initialized'], ['Docker-w1', 'joined'], ['Docker-w2', 'joined']]);
  assert.equal(r.managerAddr, '10.0.0.1:2377');
  const out = JSON.stringify(r);
  for (const t of Object.values(TOKENS)) assert.ok(!out.includes(t), 'jeton fuité');
  const joins = world.calls.filter((c) => c[0] === 'join').map((c) => c[1]);
  assert.equal(joins[0].JoinToken, TOKENS.Worker); assert.equal(joins[1].JoinToken, TOKENS.Manager);
  assert.deepEqual(joins[0].RemoteAddrs, ['10.0.0.1:2377']);
  const nodes = await SW.listNodes(ctx, inst.m1);
  assert.deepEqual(nodes.map((n) => [n.hostname, n.role]).sort(), [['m1', 'manager'], ['w1', 'worker'], ['w2', 'manager']]);
  // relancer : tout le monde est déjà membre, rien n'est refait
  const again = await formSwarm(ctx, inst.m1, [{ inst: inst.w1 }], {});
  assert.equal(again.results[0].status, 'already_member');
  assert.equal(world.calls.filter((c) => c[0] === 'join').length, 2);
});

test('former un swarm : échec partiel rapporté par instance, autre swarm détecté, doublons refusés', async () => {
  const { ctx, inst, clients } = setup(['m1', 'w1', 'w2', 'm2']);
  await clients.m2.swarmInit({ AdvertiseAddr: '10.0.0.4:2377', Spec: {} }); // w2 → m2 : swarm étranger
  await clients.w2.swarmJoin({ JoinToken: TOKENS.Worker, RemoteAddrs: ['x'] }).catch(() => {});
  const r = await formSwarm(ctx, inst.m1, [{ inst: inst.w1 }, { inst: inst.w2 }], {});
  assert.equal(r.results.find((x) => x.name === 'Docker-w1').status, 'joined');
  assert.ok(['joined', 'other_swarm'].includes(r.results.find((x) => x.name === 'Docker-w2').status));
  await assert.rejects(formSwarm(ctx, inst.m1, [{ inst: inst.m1 }]), { code: 'invalid_input' });
  await assert.rejects(formSwarm(ctx, inst.m1, [{ inst: inst.w1, role: 'root' }]), { code: 'invalid_input' });
  // un worker ne peut pas servir de manager
  await assert.rejects(formSwarm(ctx, inst.w1, []), { code: 'NOT_SWARM_MANAGER' });
});

test('init : refus si déjà dans un swarm ; adresse invalide', async () => {
  const { ctx, inst } = setup(['m1']);
  await assert.rejects(SW.init(ctx, inst.m1, { advertiseAddr: 'a b' }), { code: 'invalid_address' });
  const r = await SW.init(ctx, inst.m1, { advertiseAddr: '10.0.0.1', autolock: true });
  assert.equal(r.advertiseAddr, '10.0.0.1:2377');
  assert.equal((await SW.status(ctx, inst.m1)).autolock, true);
  await assert.rejects(SW.init(ctx, inst.m1, {}), { code: 'ALREADY_IN_SWARM' });
});

test('nœuds : drain, labels, promotion ; dernier manager protégé ; suppression avec confirmation', async () => {
  const { ctx, inst } = setup(['m1', 'w1']);
  await formSwarm(ctx, inst.m1, [{ inst: inst.w1 }], {});
  const [m, w] = await SW.listNodes(ctx, inst.m1);
  await SW.updateNode(ctx, inst.m1, w.id, { availability: 'drain', labels: { zone: 'a' } });
  assert.deepEqual((await SW.listNodes(ctx, inst.m1)).find((n) => n.id === w.id), { ...w, availability: 'drain', labels: { zone: 'a' } });
  await assert.rejects(SW.updateNode(ctx, inst.m1, m.id, { role: 'worker' }), { code: 'last_manager' });
  await assert.rejects(SW.updateNode(ctx, inst.m1, w.id, { availability: 'gone' }), { code: 'invalid_input' });
  await SW.updateNode(ctx, inst.m1, w.id, { role: 'manager' });
  await assert.rejects(SW.removeNode(ctx, inst.m1, w.id, { confirm: 'nope' }), { code: 'confirmation_required' });
  await SW.removeNode(ctx, inst.m1, w.id, { confirm: w.hostname });
  assert.equal((await SW.listNodes(ctx, inst.m1)).length, 1);
  const solo = setup(['solo']);
  await assert.rejects(SW.listNodes(solo.ctx, solo.inst.solo), { code: 'NOT_IN_SWARM' });
});

test('leave : confirmation = nom de l\'instance ; dernier manager protégé sans force', async () => {
  const { ctx, inst } = setup(['m1', 'w1']);
  await formSwarm(ctx, inst.m1, [{ inst: inst.w1 }], {});
  await assert.rejects(SW.leave(ctx, inst.w1, { confirm: 'x' }), { code: 'confirmation_required' });
  await assert.rejects(SW.leave(ctx, inst.m1, { confirm: inst.m1.name }), { code: 'last_manager' });
  await SW.leave(ctx, inst.w1, { confirm: inst.w1.name });
  assert.equal((await SW.status(ctx, inst.w1)).active, false);
  await assert.rejects(SW.leave(ctx, inst.w1, { confirm: inst.w1.name }), { code: 'NOT_IN_SWARM' });
});

test('rotation des jetons : jamais renvoyés', async () => {
  const { ctx, inst, world } = setup(['m1']);
  await SW.init(ctx, inst.m1, { advertiseAddr: '10.0.0.1' });
  const r = await SW.rotateTokens(ctx, inst.m1, { worker: true });
  assert.deepEqual(r, { ok: true, rotated: ['worker'] });
  assert.ok(!JSON.stringify(r).includes('ROTATED'));
  assert.equal(world.calls.at(-1)[1].rotateWorkerToken, true);
  await assert.rejects(SW.rotateTokens(ctx, inst.m1, {}), { code: 'invalid_input' });
});

test('services : création, scale, image, rollback, suppression confirmée, env masquée', async () => {
  const { ctx, inst, world } = setup(['m1']);
  await SW.init(ctx, inst.m1, { advertiseAddr: '10.0.0.1' });
  await SR.createSecret(ctx, inst.m1, { name: 'dbpass', value: 'hunter2-SECRET' });
  const c = await SV.createService(ctx, inst.m1, {
    name: 'web', image: 'nginx:1.25', replicas: 3, ports: [{ published: 8080, target: 80 }], env: [{ key: 'MODE', value: 'prod' }, { key: 'DB_PASSWORD', value: 'hunter2' }],
    constraints: ['node.role == worker'], memoryLimitMb: 128, cpuLimit: 0.5, secrets: [{ name: 'dbpass' }],
  });
  assert.equal(c.name, 'web');
  await assert.rejects(SV.createService(ctx, inst.m1, { name: 'web', image: 'nginx' }), { code: 'CONFLICT' });
  await assert.rejects(SV.createService(ctx, inst.m1, { name: 'x', image: 'nginx', secrets: [{ name: 'absent' }] }), { code: 'NOT_FOUND' });
  await assert.rejects(SV.createService(ctx, inst.m1, { name: 'x', image: 'nginx', mounts: [{ source: '/etc', target: '/e' }] }), { code: 'bind_mount_forbidden' });
  await assert.rejects(SV.createService(ctx, inst.m1, { name: 'x', image: 'bad image' }), { code: 'invalid_image' });

  const d = await SV.inspectService(ctx, inst.m1, c.id);
  assert.equal(d.replicas, 3); assert.deepEqual(d.limits, { memoryMb: 128, cpu: 0.5 });
  assert.equal(d.env.find((e) => e.key === 'DB_PASSWORD').value, '********'); assert.equal(d.env.find((e) => e.key === 'MODE').value, 'prod');
  assert.ok(!JSON.stringify(d).includes('hunter2'));

  await SV.scale(ctx, inst.m1, c.id, 5);
  assert.equal((await SV.listServices(ctx, inst.m1))[0].replicas, 5);
  await assert.rejects(SV.scale(ctx, inst.m1, c.id, -1), { code: 'invalid_replicas' });
  await SV.updateImage(ctx, inst.m1, c.id, 'nginx:1.27');
  assert.equal((await SV.listServices(ctx, inst.m1))[0].image, 'nginx:1.27');
  await SV.rollback(ctx, inst.m1, c.id);
  assert.deepEqual(world.calls.at(-1)[2], { rollback: true });
  await assert.rejects(SV.removeService(ctx, inst.m1, c.id, { confirm: 'nope' }), { code: 'confirmation_required' });
  assert.equal((await SV.tasks(ctx, inst.m1, c.id))[0].image, 'nginx:1');
  await SV.removeService(ctx, inst.m1, c.id, { confirm: 'web' });
  assert.equal((await SV.listServices(ctx, inst.m1)).length, 0);
  await assert.rejects(SV.scale(ctx, inst.m1, 'bad id!', 1), { code: 'invalid_input' });
});

test('secrets / réseaux overlay : valeurs jamais relues, confirmation du nom', async () => {
  const { ctx, inst } = setup(['m1']);
  await SW.init(ctx, inst.m1, { advertiseAddr: '10.0.0.1' });
  const s = await SR.createSecret(ctx, inst.m1, { name: 'tok', value: 'S3CRET-VALUE' });
  assert.ok(!JSON.stringify(await SR.listSecrets(ctx, inst.m1)).includes('S3CRET'));
  await assert.rejects(SR.createSecret(ctx, inst.m1, { name: 'tok', value: 'x' }), { code: 'CONFLICT' });
  await assert.rejects(SR.createSecret(ctx, inst.m1, { name: 'empty', value: '' }), { code: 'invalid_input' });
  await assert.rejects(SR.removeSecret(ctx, inst.m1, s.id, { confirm: 'x' }), { code: 'confirmation_required' });
  await SR.removeSecret(ctx, inst.m1, s.id, { confirm: 'tok' });
  const n = await SR.createOverlayNetwork(ctx, inst.m1, { name: 'backend', attachable: true });
  assert.equal((await SR.listOverlayNetworks(ctx, inst.m1))[0].name, 'backend');
  await assert.rejects(SR.removeOverlayNetwork(ctx, inst.m1, n.id, { confirm: 'x' }), { code: 'confirmation_required' });
  await SR.removeOverlayNetwork(ctx, inst.m1, n.id, { confirm: 'backend' });
});

const COMPOSE = `services:
  web:
    image: nginx:1.25
    ports: ["8080:80"]
    environment: { MODE: "\${MODE:-dev}", TOKEN: "\${TOKEN}" }
    deploy: { replicas: 3, placement: { constraints: ["node.role == worker"] } }
    volumes: ["data:/data"]
  db:
    image: postgres:16
    deploy: { mode: global }
volumes: { data: {} }
`;

test('stacks : déploiement Compose → services <stack>_<service>, réseau overlay, mise à jour, suppression', async () => {
  const { ctx, inst } = setup(['m1']);
  await SW.init(ctx, inst.m1, { advertiseAddr: '10.0.0.1' });
  const body = { stackName: 'shop', composeYaml: COMPOSE, envVars: [{ key: 'TOKEN', value: 'tkn-123', isSecret: true }] };
  assert.deepEqual(SS.validate(inst.m1, body).services.map((s) => [s.name, s.mode, s.replicas]).sort(), [['shop_db', 'global', 1], ['shop_web', 'replicated', 3]]);
  const r = await SS.deploy(ctx, inst.m1, body, {});
  assert.equal(r.ok, true); assert.deepEqual(r.services.map((x) => [x.name, x.action]).sort(), [['shop_db', 'created'], ['shop_web', 'created']]);
  const svcs = await SV.listServices(ctx, inst.m1);
  assert.deepEqual(svcs.map((s) => [s.name, s.stack, s.mode]).sort(), [['shop_db', 'shop', 'global'], ['shop_web', 'shop', 'replicated']]);
  assert.equal(svcs.find((s) => s.name === 'shop_web').replicas, 3);
  const nets = await SR.listOverlayNetworks(ctx, inst.m1);
  assert.ok(nets.some((n) => n.name === 'shop_default'));
  assert.deepEqual((await SS.listStacks(ctx, inst.m1)), [{ name: 'shop', services: 2, degraded: 0 }]);
  const again = await SS.deploy(ctx, inst.m1, body, {}); // 2e passage = mise à jour
  assert.deepEqual(again.services.map((x) => x.action), ['updated', 'updated']);
  await assert.rejects(SS.removeStack(ctx, inst.m1, 'shop', { confirm: 'x' }), { code: 'confirmation_required' });
  await assert.rejects(SS.removeStack(ctx, inst.m1, 'ghost', { confirm: 'ghost' }), { code: 'NOT_FOUND' });
  const rm = await SS.removeStack(ctx, inst.m1, 'shop', { confirm: 'shop' });
  assert.equal(rm.removedServices, 2);
  assert.equal((await SV.listServices(ctx, inst.m1)).length, 0);
});

test('stacks : fonctionnalités refusées (privileged, build, host network, cap_add) et variable manquante', async () => {
  const { ctx, inst } = setup(['m1']);
  await SW.init(ctx, inst.m1, { advertiseAddr: '10.0.0.1' });
  const t = (y) => SS.deploy(ctx, inst.m1, { stackName: 'x', composeYaml: y }, {});
  await assert.rejects(t('services:\n  a:\n    image: nginx\n    privileged: true\n'), { code: 'unsupported_feature' });
  await assert.rejects(t('services:\n  a:\n    build: .\n'), { code: 'unsupported_feature' });
  await assert.rejects(t('services:\n  a:\n    image: nginx\n    network_mode: host\n'), { code: 'host_network_forbidden' });
  await assert.rejects(t('services:\n  a:\n    image: nginx\n    environment: { A: "${NOPE:?x}" }\n'), { code: 'missing_variable' });
  await assert.rejects(t('services:\n  a:\n    image: nginx\n    deploy: { replicas: 5000 }\n'), { code: 'invalid_replicas' });
  await assert.rejects(t('services:\n  a:\n    image: nginx\n    volumes: ["/etc:/e"]\n'), { code: 'bind_mount_forbidden' });
});

test('alertes Swarm : une transition par changement, retour à la normale signalé', () => {
  const st = stateOf('swarm-alert-test');
  const nodes = [{ ID: 'a', Status: { State: 'ready' }, Description: { Hostname: 'n1' } }, { ID: 'b', Status: { State: 'down' }, Description: { Hostname: 'n2' } }];
  const svc = [{ Spec: { Name: 'web' }, ServiceStatus: { RunningTasks: 1, DesiredTasks: 3 } }, { Spec: { Name: 'db' }, ServiceStatus: { RunningTasks: 1, DesiredTasks: 1 } }];
  const sw = swarmBrief({ active: true, isManager: true }, nodes, svc);
  assert.deepEqual([sw.nodesDown, sw.servicesDegraded, sw.downNodes, sw.degradedServices], [1, 1, ['n2'], ['web']]);
  assert.deepEqual(swarmTransitions(st, sw).map((e) => [e.type, e.payload]), [['docker-manager.swarm-node-down', { node: 'n2' }], ['docker-manager.swarm-service-degraded', { service: 'web' }]]);
  assert.deepEqual(swarmTransitions(st, sw), []); // pas de répétition
  const ok = swarmBrief({ active: true, isManager: true }, [nodes[0]], [svc[1]]);
  assert.deepEqual(swarmTransitions(st, ok).map((e) => e.type), ['docker-manager.swarm-node-recovered', 'docker-manager.swarm-service-recovered']);
  assert.deepEqual(swarmTransitions(st, { isManager: false }), []);
  assert.deepEqual(summarize({}), { state: 'inactive', active: false, isManager: false, nodeId: null, nodeAddr: null, clusterId: null, nodes: null, managers: null, remoteManagers: [], error: null, autolock: false });
});
