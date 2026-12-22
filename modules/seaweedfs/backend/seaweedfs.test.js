import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from './config.js';
import { parseTopology, parseVolumes, parseBuckets, extractJson, publicIdentities, usedPct, volumeSummary } from './parse.js';
import { normalizeSpec, endpoints, buildScript, weedArgs, filerToml } from './plan.js';
import { makeInstaller } from './installer.js';
import { makeOps } from './ops.js';
import { makeClient } from './client.js';
import { weedShell } from './shell.js';

const key = { accessKey: 'AKTEST', secretKey: 'SKTEST-secret' };

test('config : URL invalides refusées, valeurs par défaut sûres', () => {
  assert.deepEqual(readConfig({ masterUrl: 'ftp://x' }).errors, ['MASTERURL']);
  assert.deepEqual(readConfig({ masterUrl: 'http://u:p@h:9333' }).errors, ['MASTERURL']);
  const { cfg, errors } = readConfig({ masterUrl: 'http://h:9333/x', weedPath: '/a/../b', containerName: 'a b' });
  assert.equal(errors.length, 0);
  assert.equal(cfg.masterAddr, 'h:9333'); assert.equal(cfg.weedPath, '/usr/local/bin/weed'); assert.equal(cfg.containerName, 'seaweedfs-server');
});

test('parse : topologie, volumes, buckets, JSON de weed shell', () => {
  const t = parseTopology({ Version: '3.80', Topology: { Max: 20, Free: 5, DataCenters: [{ Id: 'dc1', Racks: [{ Id: 'r1', DataNodes: [{ Url: 'a:8080', Volumes: 3, Max: 10, Free: 2 }] }] }] } });
  assert.equal(t.nodes.length, 1); assert.equal(usedPct(t), 75);
  const v = parseVolumes({ Volumes: { DataCenters: { dc1: { r1: { 'a:8080': [{ Id: 2, Size: 10, FileCount: 1, ReplicaPlacement: { SameRackCount: 1 }, ReadOnly: true }, { Id: 1, Size: 5 }] } } } } });
  assert.deepEqual(v.map((x) => x.id), [1, 2]); assert.equal(v[1].replication, '001');
  assert.deepEqual(volumeSummary(v), { distinct: 2, replicas: 2, readOnly: 1, bytes: 15, files: 1 });
  assert.deepEqual(parseBuckets({ Entries: [{ FullPath: '/buckets/b2' }, { FullPath: '/buckets/.uploads' }, { FullPath: '/buckets/a1' }] }), ['a1', 'b2']);
  assert.deepEqual(extractJson('noise {"identities":[]} tail'), { identities: [] });
  assert.deepEqual(publicIdentities({ identities: [{ name: 'u', actions: ['Read'], credentials: [{ accessKey: 'k', secretKey: 'SECRET' }] }] }), [{ name: 'u', actions: ['Read'], keys: 1 }]);
});

const hosts = { t1: '10.0.0.1', t2: '10.0.0.2', t3: '10.0.0.3' };

test('plan : mono-nœud et cluster valides, topologies invalides refusées', () => {
  const one = normalizeSpec({ components: [{ role: 'server', target: 't1', method: 'docker' }] }, hosts);
  assert.equal(endpoints(one).s3Endpoint, 'http://10.0.0.1:8333');
  const cl = normalizeSpec({ replication: '001', components: [{ role: 'master', target: 't1', method: 'docker' }, { role: 'volume', target: 't2', method: 'native' }, { role: 'filer', target: 't1', method: 'docker' }, { role: 's3', target: 't1', method: 'docker' }] }, hosts);
  assert.equal(endpoints(cl).masterList, '10.0.0.1:9333');
  const bad = (c, code) => assert.throws(() => normalizeSpec({ components: c }, hosts), (e) => e.code === code, code);
  bad([{ role: 'server', target: 't1', method: 'docker' }, { role: 'volume', target: 't2', method: 'docker' }], 'SERVER_ALONE');
  bad([{ role: 'master', target: 't1', method: 'docker' }, { role: 'master', target: 't2', method: 'docker' }, { role: 'volume', target: 't1', method: 'docker' }], 'MASTER_COUNT');
  bad([{ role: 'master', target: 't1', method: 'docker' }], 'NEED_VOLUME');
  bad([{ role: 'master', target: 't1', method: 'docker' }, { role: 'volume', target: 't1', method: 'docker' }, { role: 's3', target: 't1', method: 'docker' }], 'S3_NEEDS_FILER');
  bad([{ role: 'server', target: 't9', method: 'docker' }], 'NO_SSH_TARGET');
  bad([{ role: 'server', target: 't1', method: 'docker', dataDir: '/a/../b' }], 'INVALID_INPUT');
  bad([{ role: 'server', target: 't1', method: 'docker' }, { role: 'server', target: 't1', method: 'docker' }], 'DUPLICATE_COMPONENT');
  assert.throws(() => normalizeSpec({ version: '1; rm -rf /', components: [{ role: 'server', target: 't1', method: 'docker' }] }, hosts), (e) => e.code === 'INVALID_INPUT');
});

test('plan : scripts Docker et natif', () => {
  const spec = normalizeSpec({ version: '3.80', components: [{ role: 'server', target: 't1', method: 'docker' }] }, hosts);
  const ep = endpoints(spec);
  const d = buildScript(spec.comps[0], spec, ep, key);
  assert.match(d, /docker run -d --name 'seaweedfs-server'/); assert.match(d, /chrislusf\/seaweedfs:3\.80/); assert.match(d, /'-s3\.config=\/etc\/seaweedfs\/s3\.json'/);
  assert.match(d, /"accessKey": "AKTEST"/);
  const nspec = normalizeSpec({ components: [{ role: 'server', target: 't1', method: 'native', dataDir: '/srv/sw' }] }, hosts);
  const n = buildScript(nspec.comps[0], nspec, endpoints(nspec), key);
  assert.match(n, /systemctl enable --now 'seaweedfs-server\.service'/); assert.match(n, /-dir=\/srv\/sw/); assert.match(n, /releases\/latest\/download/);
  assert.ok(weedArgs(nspec.comps[0], nspec, endpoints(nspec)).includes('-master.defaultReplication=000'));
});

// Faux ctx : ssh.exec enregistre les appels ; rest sert master/filer.
function fakeCtx({ identities = { identities: [] }, buckets = [] } = {}) {
  const calls = [];
  const ctx = {
    federation: { resolve: async () => ({ host: 'h', port: 22, username: 'root', password: 'pw' }) },
    connectors: {
      ssh: { exec: async (_t, cmd, { stdin }) => { calls.push({ cmd, stdin }); return { code: 0, stdout: stdin.includes('s3.configure\n') ? JSON.stringify(identities) : 'ok', stderr: '' }; } },
      rest: { request: async ({ path }) => ({ ok: true, status: 200, body: path === '/buckets/' ? { Entries: buckets.map((b) => ({ FullPath: `/buckets/${b}` })) } : {} }) },
    },
    storageProvision: { createS3Source: async (a) => { calls.push({ prov: a }); return { id: 'fm1' }; } },
  };
  return { ctx, calls };
}
const cfg = { masterUrl: 'http://h:9333', masterAddr: 'h:9333', filerUrl: 'http://h:8888', s3Endpoint: 'http://h:8333', s3Region: 'us-east-1', deployMode: 'docker', sshTarget: 's', containerName: 'sw', weedPath: '/usr/local/bin/weed', useSudo: true };

test('ops : entrées invalides refusées avant tout SSH, commandes bornées', async () => {
  const { ctx, calls } = fakeCtx();
  const ops = makeOps(ctx, makeClient(ctx));
  for (const name of ['A', 'a;rm', 'ab\nexit', 'UPPER']) await assert.rejects(ops.createBucket(cfg, name), (e) => e.code === 'INVALID_INPUT');
  await assert.rejects(ops.createIdentity(cfg, { name: 'x y' }), (e) => e.code === 'INVALID_INPUT');
  await assert.rejects(ops.setReplication(cfg, { volumeId: 1, replication: '999' }), (e) => e.code === 'INVALID_INPUT');
  assert.equal(calls.length, 0);
  await ops.createBucket(cfg, 'media');
  assert.match(calls[0].cmd, /docker exec -i 'sw' weed shell -master='h:9333'/);
  assert.match(calls[0].stdin, /s3\.bucket\.create -name=media/);
});

test('ops : le secret d’identité n’est jamais journalisé et la source du gestionnaire de fichiers est créée', async () => {
  const { ctx, calls } = fakeCtx({ buckets: ['media'] });
  const ops = makeOps(ctx, makeClient(ctx));
  const r = await ops.provisionFileManager(cfg, { bucket: 'media', writable: false }, { _id: 'u1' });
  assert.equal(r.instanceId, 'fm1'); assert.equal(r.bucket, 'media');
  const prov = calls.find((c) => c.prov).prov;
  assert.equal(prov.endpoint, 'http://h:8333'); assert.ok(prov.secretAccessKey.length > 20);
  const conf = calls.find((c) => c.stdin?.includes('-secret_key='));
  assert.match(conf.stdin, /-actions=Read:media,List:media/);
});

test('shell : mode externe impossible, sudo par stdin et jamais dans la commande', async () => {
  const { ctx, calls } = fakeCtx();
  await assert.rejects(weedShell(ctx, { ...cfg, deployMode: 'external' }, ['volume.list']), (e) => e.code === 'SHELL_UNAVAILABLE');
  ctx.federation.resolve = async () => ({ host: 'h', port: 22, username: 'op', password: 'sudo-pw' });
  await weedShell(ctx, { ...cfg, deployMode: 'native' }, ['volume.list']);
  assert.ok(!calls[0].cmd.includes('sudo-pw')); assert.match(calls[0].cmd, /^sudo -S -p '' '\/usr\/local\/bin\/weed' shell/); assert.ok(calls[0].stdin.startsWith('sudo-pw\n'));
  await assert.rejects(weedShell(ctx, { ...cfg, deployMode: 'native' }, ['a\nb']), (e) => e.code === 'INVALID_INPUT');
});

const pgStore = { engine: 'postgres', host: 'db.lan', port: 5432, username: 'sw', password: 'pa"ss\\word', sslMode: 'prefer', database: 'seaweedfs' };
const base3 = [{ role: 'master', target: 't1', method: 'docker' }, { role: 'volume', target: 't2', method: 'docker' }];

test('filer : TOML postgres/mongodb échappé, TLS jamais abaissé, valeurs dangereuses refusées', () => {
  const pg = filerToml(pgStore);
  assert.match(pg, /\[postgres2\]\nenabled = true/);
  assert.match(pg, /password = "pa\\"ss\\\\word"/);
  assert.match(pg, /sslmode = "require"/);
  assert.match(pg, /\[leveldb2\]\nenabled = false/);
  assert.match(filerToml({ engine: 'mongodb', uri: 'mongodb://u:p@h:27017', database: 'sw' }), /\[mongodb\]\nenabled = true\nuri = "mongodb:\/\/u:p@h:27017"/);
  assert.throws(() => filerToml({ ...pgStore, password: 'a\nb' }), (e) => e.code === 'INVALID_INPUT');
  assert.throws(() => filerToml({ ...pgStore, database: 'x"; drop' }), (e) => e.code === 'INVALID_INPUT');
  assert.throws(() => filerToml({ engine: 'mongodb', uri: 'http://h', database: 'sw' }), (e) => e.code === 'INVALID_INPUT');
});

test('plan : plusieurs filers/S3 sur des machines distinctes, magasin exigé pour plusieurs filers', () => {
  const two = [...base3, { role: 'filer', target: 't1', method: 'docker' }, { role: 'filer', target: 't3', method: 'docker' }, { role: 's3', target: 't3', method: 'docker' }, { role: 's3', target: 't1', method: 'docker' }];
  assert.throws(() => normalizeSpec({ components: two }, hosts), (e) => e.code === 'FILER_STORE_REQUIRED');
  const spec = normalizeSpec({ components: two }, hosts, pgStore);
  const ep = endpoints(spec);
  assert.deepEqual(ep.filerUrls, ['http://10.0.0.1:8888', 'http://10.0.0.3:8888']);
  assert.equal(ep.s3Endpoints.length, 2);
  const s3 = spec.comps.filter((c) => c.role === 's3');
  assert.ok(weedArgs(s3[0], spec, ep).includes('-filer=10.0.0.3:8888'));
  assert.ok(weedArgs(s3[1], spec, ep).includes('-filer=10.0.0.1:8888'));
  assert.throws(() => normalizeSpec({ components: base3 }, hosts, pgStore), (e) => e.code === 'STORE_NEEDS_FILER');
});

test('script : filer.toml écrit seulement pour le filer, droits restreints (Docker root, natif root:seaweedfs 640)', () => {
  const comps = [...base3, { role: 'filer', target: 't3', method: 'docker' }, { role: 'filer', target: 't1', method: 'native' }];
  const spec = normalizeSpec({ components: comps }, hosts, pgStore);
  const ep = endpoints(spec);
  const [m, v, fd, fn] = spec.comps;
  assert.ok(!buildScript(m, spec, ep, key).includes('filer.toml'));
  assert.ok(!buildScript(v, spec, ep, key).includes('pa"ss'));
  const d = buildScript(fd, spec, ep, key);
  assert.match(d, /chmod 600 \/etc\/seaweedfs\/filer\.toml/);
  assert.match(d, /--user 0:0/);
  const n = buildScript(fn, spec, ep, key);
  assert.match(n, /chown root:seaweedfs \/etc\/seaweedfs\/filer\.toml/);
  assert.ok(n.indexOf('useradd') < n.indexOf('filer.toml'));
});

test('installeur : magasin résolu côté serveur, secret masqué du journal, source inconnue refusée', async () => {
  const execs = [];
  const events = [];
  const ctx = {
    databases: { list: async () => [{ sourceInstanceId: 'p1', name: 'PG', engine: 'postgres' }], resolve: async () => ({ ...pgStore, database: undefined }) },
    federation: { list: async () => [], resolve: async (id) => ({ host: { t1: '10.0.0.1', t2: '10.0.0.2', t3: '10.0.0.3' }[id], port: 22, username: 'r', password: 'sshpw', osType: 'linux' }) },
    connectors: { ssh: { exec: async (t, cmd, o) => { execs.push(o.stdin); return { code: 1, stdout: '', stderr: `boom pa"ss\\word` }; } } },
    events: { emit: (n, p) => events.push([n, p]) }, logger: {}, instances: { create: async () => ({ id: 'i1' }) },
  };
  const inst = makeInstaller(ctx, { ping: async () => true });
  const comps = [...base3, { role: 'filer', target: 't3', method: 'docker' }, { role: 'filer', target: 't1', method: 'docker' }];
  await assert.rejects(() => inst.start({ name: 'x', components: comps, filerStore: { instanceId: 'nope' } }), (e) => e.code === 'DB_SOURCE_NOT_FOUND');
  await assert.rejects(() => inst.start({ name: 'x', components: comps }), (e) => e.code === 'FILER_STORE_REQUIRED');
  const { installId } = await inst.start({ name: 'x', components: comps, filerStore: { instanceId: 'p1' } });
  for (let i = 0; i < 50 && inst.get(installId).status === 'running'; i += 1) await new Promise((r) => setTimeout(r, 10));
  const view = inst.get(installId);
  assert.equal(view.status, 'failed');
  assert.ok(!JSON.stringify(view).includes('word') && !JSON.stringify(events).includes('word'));
  assert.ok(execs.length >= 1);
});
