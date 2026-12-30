import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { treeHash, hashModules } from '../../../shared/lib/tree-hash.js';
import { createSource, resolveRepos } from './source.js';
import { LEGACY_MODULES } from './legacy.js';
import { createModuleCatalog, systemErrorDetail } from './service.js';
import { createUpdater } from '../updater/index.js';
import { createState } from '../updater/state.js';
import { createHistory } from '../updater/history.js';
import { normalizeLock, nextLock, readLock, writeLock } from './lock.js';
import { relocateOrphans, move } from './relocate.js';
import { buildFailure } from '../updater/strategies/standalone.js';

delete process.env.INVOCATION_ID;
const quiet = { info() {}, warn() {}, error() {} };
const waitFor = async (fn, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error('timeout'); };
const tmp = (p) => mkdtempSync(path.join(tmpdir(), p));
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));

function writeModule(root, id, { version = '1.0.0', singleton = false, minCoreVersion, backend = 'export async function register() { return {}; }\n' } = {}) {
  const dir = path.join(root, id); mkdirSync(path.join(dir, 'backend'), { recursive: true });
  writeFileSync(path.join(dir, 'module.json'), JSON.stringify({ id, version, apiVersion: 1, name: 'module.name', description: 'module.description', icon: 'cpu', category: 'system', connectors: [], instanceConfig: { schema: [] }, ui: { widget: {}, workspace: {} }, ...(singleton ? { singleton } : {}), ...(minCoreVersion ? { minCoreVersion } : {}) }));
  writeFileSync(path.join(dir, 'backend/index.js'), backend);
  return dir;
}

/** Faux GitHub : chaque `publish()` crée un commit (SHA factice) d'une édition à partir d'un dossier de modules. */
async function fakeRepos(t) {
  const heads = {}; const commits = {}; let n = 0; const calls = [];
  const srv = http.createServer((q, s) => {
    calls.push(q.url);
    const m = /^\/repos\/o\/(\w+)\/(.*)$/.exec(q.url); const a = /^\/o\/(\w+)\/tar\.gz\/(\w+)$/.exec(q.url);
    const send = (b) => { s.writeHead(200); s.end(b); };
    if (srv.down) { s.writeHead(500); return s.end(); }
    if (a && commits[a[2]]) return send(commits[a[2]].tgz);
    const sha = /([0-9a-f]{40})/.exec(q.url)?.[1];
    if (m?.[2] === 'commits/main' && heads[m[1]]) return send(heads[m[1]]);
    if (m && sha && commits[sha]) return send(JSON.stringify(m[2].startsWith('git/trees/') ? { tree: commits[sha].tree } : commits[sha].catalog));
    s.writeHead(404); return s.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  return {
    srv, calls, base,
    async publish(edition, build, { tamper = null } = {}) {
      const dir = tmp('repo-'); const top = path.join(dir, 'top'); mkdirSync(top); build(top);
      const trees = await hashModules(top);
      const sha = String(++n).padStart(40, 'a');
      const catalog = { edition, modules: Object.keys(trees).map((id) => { const m = json(path.join(top, id, 'module.json')); return { id, name: { fr: id, en: id }, description: { fr: '', en: '' }, version: m.version, category: 'system', minCoreVersion: m.minCoreVersion ?? null, singleton: m.singleton === true, interactions: [] }; }) };
      tamper?.(top);
      execFileSync('tar', ['-czf', path.join(dir, 'a.tgz'), '-C', dir, 'top']);
      commits[sha] = { tgz: readFileSync(path.join(dir, 'a.tgz')), tree: Object.entries(trees).map(([p, h]) => ({ path: p, type: 'tree', sha: h })), catalog };
      heads[edition] = sha; return sha;
    },
    source: (o = {}) => createSource({ repos: { homelab: 'o/homelab', pro: 'o/pro', enterprise: 'o/enterprise' }, githubBase: base, archiveBase: base, allowAnyHost: true, ...o }),
  };
}

const BUILD = 'node -e "const f=require(\'fs\');if(f.existsSync(\'BREAK\'))process.exit(1);f.mkdirSync(\'core/frontend/dist\',{recursive:true});f.writeFileSync(\'core/frontend/dist/index.html\',\'built\')"';

/** Installation factice : `modules/base` (obligatoire), `modules-homelab/{alpha,beta}` livrés avec le cœur. */
async function install(t, { healthy = true, instances = [], config = {}, broken = false } = {}) {
  const gh = await fakeRepos(t);
  const rootDir = path.join(tmp('cat-'), 'app'); const dataDir = path.join(rootDir, 'data');
  mkdirSync(path.join(rootDir, 'core/backend/src'), { recursive: true }); mkdirSync(path.join(rootDir, 'core/frontend/dist'), { recursive: true }); mkdirSync(dataDir);
  writeFileSync(path.join(rootDir, 'package.json'), JSON.stringify({ name: 'fake', version: '0.22.0', private: true, type: 'module', scripts: { build: BUILD } }));
  writeFileSync(path.join(rootDir, 'core/backend/src/server.js'), '//'); writeFileSync(path.join(rootDir, 'core/frontend/dist/index.html'), 'old');
  if (broken) writeFileSync(path.join(rootDir, 'BREAK'), '');
  writeModule(path.join(rootDir, 'modules'), 'base');
  for (const id of ['alpha', 'beta']) writeModule(path.join(rootDir, 'modules-homelab'), id);
  writeFileSync(path.join(rootDir, 'modules-homelab/catalog.json'), JSON.stringify({ modules: ['alpha', 'beta'].map((id) => ({ id, name: { fr: id, en: id }, description: {}, interactions: [] })) }));
  // Dépôt : alpha modifié (même version), beta identique, gamma nouveau, vieux = exige un cœur plus récent.
  const build = (top) => { cpSync(path.join(rootDir, 'modules-homelab'), top, { recursive: true }); writeModule(top, 'alpha', { backend: 'export async function register() { return { v: 2 }; }\n' }); writeModule(top, 'gamma'); writeModule(top, 'futur', { minCoreVersion: '9.0.0' }); };
  await gh.publish('homelab', build);
  for (const e of ['pro', 'enterprise']) await gh.publish(e, () => {});
  const health = http.createServer((_q, s) => { s.writeHead(healthy ? 200 : 503); s.end(JSON.stringify({ status: healthy ? 'ok' : 'ko' })); });
  await new Promise((r) => health.listen(0, '127.0.0.1', r)); t.after(() => { health.closeAllConnections(); health.close(); });
  const events = []; let exited = 0; const state = createState(); const history = createHistory();
  const cfg = { deploymentMode: 'standalone', updaterRootDir: rootDir, updaterHealthUrl: `http://127.0.0.1:${health.address().port}/api/health`, updaterStartDelayMs: 100, updaterHealthTimeoutS: 2, updaterRestart: 'exit', ...config };
  const mk = (o = {}) => { const c = createModuleCatalog({ dataDir, state, history, bus: { emit: (e) => events.push(e) }, log: quiet, config: cfg, listInstances: async () => instances, rootDir, source: gh.source(), exit: () => { exited++; }, timers: false, ...o }); t.after(() => c.stop()); return c; };
  const has = (p) => existsSync(path.join(rootDir, p));
  return { gh, rootDir, dataDir, cat: mk(), mk, state, history, events, instances, cfg, has, build, exited: () => exited, done: () => waitFor(() => existsSync(`${rootDir}.updater/result.json`)), failed: () => waitFor(() => events.find((e) => e.type === 'system.modules.failed')) };
}
const rejects = (p, code) => assert.rejects(p, (e) => { assert.equal(e.code, code); return true; });

test('hash d\'arbre : identique à git, node_modules ignoré, lien refusé', async () => {
  const d = tmp('th-');
  for (const [f, c] of [['a.txt', 'x'], ['a/b.txt', 'y'], ['a-b', ''], ['é.md', 'z'], ['sub/deep/f', '1']]) { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), c); }
  const git = (...a) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...a]).toString().trim();
  git('init', '-q'); git('add', '.'); git('commit', '-qm', 'x');
  const want = git('rev-parse', 'HEAD^{tree}');
  mkdirSync(path.join(d, 'node_modules')); writeFileSync(path.join(d, 'node_modules/z'), 'z'); mkdirSync(path.join(d, 'vide'));
  assert.equal(await treeHash(d), want);
  symlinkSync('/etc/passwd', path.join(d, 'lien'));
  await assert.rejects(treeHash(d), { code: 'TREE_UNSUPPORTED' });
});

test('dépôts : surcharge par l\'environnement validée, sinon dépôt officiel', () => {
  const r = resolveRepos({ OLOGICOS_MODULES_REPO_PRO: 'moi/mes-modules', OLOGICOS_MODULES_REPO_HOMELAB: '../evil; rm' });
  assert.deepEqual(r, { homelab: 'Ordi-Logic/OlogicOS-modules-homelab', pro: 'moi/mes-modules', enterprise: 'Ordi-Logic/OlogicOS-modules-enterprise' });
});

test('lock : normalisé, retrait puis réinstallation', () => {
  const m = { edition: 'pro', version: '1.0.0', sha: 'a', tree: 'b' };
  let l = nextLock(normalizeLock({ modules: { '../x': m }, removed: ['ok-1', '../y', 3] }), { put: [{ id: 'alpha', ...m }] });
  assert.deepEqual(l, { version: 1, modules: { alpha: m }, removed: ['ok-1'] });
  l = nextLock(l, { remove: ['alpha'] }); assert.deepEqual([l.modules, l.removed], [{}, ['alpha', 'ok-1']]);
  assert.deepEqual(nextLock(l, { put: [{ id: 'alpha', ...m }] }).removed, ['ok-1']);
});

test('source : archive altérée, lien symbolique ou manifeste invalide refusés', async (t) => {
  const gh = await fakeRepos(t); const src = gh.source();
  const attempt = async (build, tamper) => {
    const sha = await gh.publish('homelab', build, { tamper });
    const [e] = await src.read({ refresh: true });
    return src.fetchModules({ edition: 'homelab', sha, modules: [{ id: 'alpha', tree: e.modules.find((m) => m.id === 'alpha').tree }] });
  };
  const ok = await attempt((d) => writeModule(d, 'alpha')); assert.equal(ok.manifests.alpha.id, 'alpha'); await ok.cleanup(); assert.ok(!existsSync(ok.dirs.alpha));
  await rejects(attempt((d) => writeModule(d, 'alpha'), (d) => writeFileSync(path.join(d, 'alpha/backend/index.js'), 'evil')), 'MODULE_HASH_MISMATCH');
  await rejects(attempt((d) => writeModule(d, 'alpha'), (d) => symlinkSync('/etc', path.join(d, 'alpha/etc'))), 'ARCHIVE_UNSAFE');
  await rejects(attempt((d) => { writeModule(d, 'alpha'); const f = path.join(d, 'alpha/module.json'); writeFileSync(f, JSON.stringify({ ...json(f), apiVersion: 99 })); }), 'MODULE_INVALID');
});

test('source : chemin « .. » dans l\'archive refusé', async (t) => {
  const gh = await fakeRepos(t); const dir = tmp('evil-');
  mkdirSync(path.join(dir, 'top')); writeFileSync(path.join(dir, 'evil'), 'x');
  execFileSync('tar', ['-czPf', path.join(dir, 'a.tgz'), '-C', path.join(dir, 'top'), '../evil']);
  const src = gh.source({ fetchImpl: async () => new Response(readFileSync(path.join(dir, 'a.tgz'))) });
  await rejects(src.fetchModules({ edition: 'homelab', sha: 'a'.repeat(40), modules: [] }), 'ARCHIVE_UNSAFE');
});

test('source : jeton refusé → lecture publique ; panne → dernière lecture gardée avec son code', async (t) => {
  const gh = await fakeRepos(t); for (const e of ['homelab', 'pro', 'enterprise']) await gh.publish(e, (d) => writeModule(d, `m-${e}`));
  const src = gh.source({ getToken: () => 'expiré' });
  assert.equal((await src.read())[0].modules.length, 1);
  const before = gh.calls.length; await src.read(); assert.equal(gh.calls.length, before); // en cache
  gh.srv.down = true;
  const e = (await src.read({ refresh: true }))[0]; assert.equal(e.error, 'UPSTREAM'); assert.equal(e.modules.length, 1);
});

test('liste : état de chaque module (mise à jour par hash, compatibilité, obligatoire)', async (t) => {
  const h = await install(t, { instances: [{ moduleId: 'alpha' }] });
  const l = await h.cat.list(); const by = Object.fromEntries(l.modules.map((m) => [m.id, m]));
  assert.equal(l.blocked, null); assert.equal(l.coreVersion, '0.22.0');
  assert.equal(by.alpha.updateAvailable, true); assert.equal(by.alpha.instances, 1);
  assert.equal(by.beta.updateAvailable, false); assert.equal(by.gamma.installed, null);
  assert.equal(by.futur.compatible, false); assert.equal(by.base.required, true);
});

test('refus : obligatoire, instance (même désactivée), cœur trop ancien, module local, cluster, plan périmé, lot vide', async (t) => {
  const h = await install(t, { instances: [{ moduleId: 'beta', enabled: false }] });
  writeModule(path.join(h.rootDir, 'modules-homelab'), 'maison');
  for (const [b, code] of [[{ remove: ['base'] }, 'MODULE_REQUIRED'], [{ remove: ['beta'] }, 'HAS_INSTANCES'], [{ install: ['futur'] }, 'CORE_TOO_OLD'], [{ remove: ['maison'] }, 'LOCAL_MODULE'],
    [{ install: ['alpha'] }, 'ALREADY_INSTALLED'], [{ update: ['beta'] }, 'UP_TO_DATE'], [{ update: ['gamma'] }, 'NOT_INSTALLED'], [{ install: ['../x'] }, 'NOT_FOUND'], [{}, 'EMPTY_BATCH'], [{ install: ['gamma'], remove: ['gamma'] }, 'DUPLICATE_MODULE']]) await rejects(h.cat.apply(b), code);
  await rejects(h.cat.apply({ install: ['gamma'] }, { expect: { homelab: 'f'.repeat(40) } }), 'PLAN_STALE');
  h.instances.push({ moduleId: 'alpha', name: 'Site A', placement: { mode: 'replicated', nodes: [null, 's1'] } });
  await assert.rejects(h.cat.apply({ update: ['alpha'] }), { code: 'CLUSTER_ACTIVE', instances: ['Site A'] });
  await assert.rejects(h.cat.apply({ remove: ['alpha'] }), { code: 'HAS_INSTANCES', instances: ['Site A'] });
  // Les autres modules ne sont pas concernés.
  assert.equal((await h.cat.list()).blocked, null);
  assert.equal((await h.cat.plan({ install: ['gamma'] })).ok, true);
  h.instances.length = 0; assert.ok(await h.state.acquireLock());
  await rejects(h.cat.apply({ install: ['gamma'] }), 'UPDATE_IN_PROGRESS'); // verrou partagé avec la mise à jour du cœur
  assert.equal(h.exited(), 0);
});

test('lot complet : ajout + mise à jour + retrait → bascule, santé, lock écrit après coup ; le cœur ne ramène pas le module retiré', async (t) => {
  const h = await install(t);
  const { expect } = await h.cat.plan({ install: ['gamma'], update: ['alpha'], remove: ['beta'] });
  await h.cat.apply({ install: ['gamma'], update: ['alpha'], remove: ['beta'] }, { expect, actor: 'a@x' });
  await waitFor(() => h.exited() > 0);
  assert.ok(h.has('modules-homelab/gamma/module.json')); assert.ok(!h.has('modules-homelab/beta'));
  assert.match(readFileSync(path.join(h.rootDir, 'modules-homelab/alpha/backend/index.js'), 'utf8'), /v: 2/);
  assert.equal(readFileSync(path.join(h.rootDir, 'core/frontend/dist/index.html'), 'utf8'), 'built');
  assert.ok(existsSync(`${h.rootDir}.previous/modules-homelab/beta`));
  assert.deepEqual((await readLock(h.dataDir)).removed, []); // pas encore confirmé sain
  await h.done();
  const up = createUpdater({ settings: { get: () => ({ updater: { enabled: false } }) }, config: h.cfg, rootDir: h.rootDir, state: h.state, history: createHistory(), log: quiet, timers: false });
  await up.init(); assert.ok(existsSync(`${h.rootDir}.updater/result.json`)); up.stop(); // l'updater du cœur ne touche pas au lot
  const registry = new Map([['alpha', { status: 'loaded' }], ['gamma', { status: 'error' }]]);
  const next = h.mk({ registry }); await next.init();
  const lock = await readLock(h.dataDir);
  assert.deepEqual(Object.keys(lock.modules).sort(), ['alpha', 'gamma']); assert.deepEqual(lock.removed, ['beta']);
  const ev = h.events.find((e) => e.type === 'system.modules.completed'); assert.deepEqual(ev.payload.errored, ['gamma']); assert.equal(ev.severity, 'warning');
  assert.equal((await next.history())[0].status, 'completed');
  assert.ok(await h.state.acquireLock()); await h.state.releaseLock(); // verrou libéré

  // Mise à jour du cœur qui livre encore beta et un ancien alpha, mais plus gamma.
  const staging = tmp('stg-'); writeFileSync(path.join(staging, 'package.json'), '{"version":"0.23.0"}');
  writeModule(path.join(staging, 'modules-homelab'), 'beta'); writeModule(path.join(staging, 'modules-homelab'), 'alpha');
  h.gh.srv.down = true; // dépôt injoignable : la copie en service est gardée
  const p = await next.prepareCoreStaging({ staging });
  assert.equal(p.changed, true); assert.ok(!existsSync(path.join(staging, 'modules-homelab/beta'))); assert.ok(existsSync(path.join(staging, 'modules-homelab/gamma/module.json')));
  assert.deepEqual([Object.keys(p.lock.modules), p.removed], [['gamma'], ['beta']]);
});

for (const [label, o, code, prep] of [
  ['build en échec', { broken: true }, 'BUILD_FAILED'],
  ['module qui ne se charge pas', {}, 'MODULE_LOAD_FAILED', (h) => h.gh.publish('homelab', (d) => { h.build(d); writeModule(d, 'gamma', { backend: 'import "paquet-absent";\nexport function register() {}\n' }); })],
]) {
  test(`${label} : instance intacte, staging supprimé, verrou libéré`, async (t) => {
    const h = await install(t, o); await prep?.(h);
    await h.cat.apply({ install: ['gamma'], remove: ['beta'] });
    assert.equal((await h.failed()).payload.code, code);
    assert.ok(h.has('modules-homelab/beta')); assert.ok(!h.has('modules-homelab/gamma')); assert.ok(!existsSync(`${h.rootDir}.staging`));
    assert.equal(h.exited(), 0); assert.equal(h.cat.status().running, null);
    assert.ok(await waitFor(() => h.state.acquireLock()));
  });
}

test('instance créée pendant la compilation : le retrait est abandonné', async (t) => {
  const h = await install(t);
  await h.cat.apply({ remove: ['beta'] }); h.instances.push({ moduleId: 'beta' });
  assert.equal((await h.failed()).payload.code, 'HAS_INSTANCES'); assert.ok(h.has('modules-homelab/beta'));
});

test('santé KO : modules précédents restaurés, lock inchangé', async (t) => {
  const h = await install(t, { healthy: false });
  await h.cat.apply({ remove: ['beta'] }); await waitFor(() => h.exited() > 0); await h.done();
  assert.ok(h.has('modules-homelab/beta'));
  await h.mk().init();
  assert.deepEqual((await readLock(h.dataDir)).removed, []);
  assert.ok(h.events.some((e) => e.type === 'system.modules.rolled_back'));
});

test('réparation : module attendu absent → un seul lot par état ; hors ligne ne consomme pas la tentative ; rien sans écart', async (t) => {
  const h = await install(t);
  const marker = async () => writeFileSync(path.join(h.rootDir, 'core/frontend/build-modules.json'), JSON.stringify({ modules: { ...(await hashModules(path.join(h.rootDir, 'modules'))), ...(await hashModules(path.join(h.rootDir, 'modules-homelab'))) } }));
  assert.equal(await h.cat.maybeRepair(), null); // pas de marqueur : compilé par une version antérieure
  await marker(); assert.equal(await h.mk().maybeRepair(), null);
  const g = (await h.cat.list()).modules.find((m) => m.id === 'gamma').available;
  await writeLock(h.dataDir, { modules: { gamma: { edition: 'homelab', version: g.version, sha: g.sha, tree: g.tree } }, removed: ['beta'] });
  h.gh.srv.down = true; assert.equal(await h.mk().maybeRepair(), null); h.gh.srv.down = false;
  writeFileSync(path.join(h.rootDir, 'BREAK'), '');
  const c = h.mk(); assert.ok((await c.maybeRepair()).historyId); await h.failed();
  assert.equal(await c.maybeRepair(), null); // même état : pas de boucle
  // Retrait d'un module réparti : réparation signalée, pas lancée.
  h.instances.push({ moduleId: 'beta', placement: { mode: 'replicated', nodes: [null, 's1'] } });
  writeFileSync(path.join(h.rootDir, 'core/frontend/build-modules.json'), '{"modules":{"x":"y"}}');
  assert.equal(await h.mk().maybeRepair(), null);
  assert.equal(h.events.findLast((e) => e.type === 'system.modules.repair_needed').payload.code, 'CLUSTER_ACTIVE');
  h.instances.length = 0;
  rmSync(path.join(h.rootDir, 'BREAK')); writeFileSync(path.join(h.rootDir, 'core/frontend/build-modules.json'), '{"modules":{}}'); // état différent
  assert.ok((await h.mk().maybeRepair()).historyId); await waitFor(() => h.exited() > 0);
  assert.ok(h.has('modules-homelab/gamma')); assert.ok(!h.has('modules-homelab/beta')); await h.done();
});

test('mode git : modifications ou commits locaux → LOCAL_CHANGES ; réparation jamais automatique', async (t) => {
  const h = await install(t, { config: { deploymentMode: 'git' } });
  const git = (...a) => execFileSync('git', ['-C', h.rootDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
  git('init', '-q'); git('add', '.'); git('commit', '-qm', 'x');
  await rejects(h.cat.apply({ install: ['gamma'] }), 'LOCAL_CHANGES'); // commit jamais poussé
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.equal((await h.cat.plan({ install: ['gamma'] })).ok, true);
  writeFileSync(path.join(h.rootDir, 'modules-homelab/alpha/backend/index.js'), '// en cours');
  await rejects(h.cat.apply({ install: ['gamma'] }), 'LOCAL_CHANGES');
  await writeLock(h.dataDir, { modules: { alpha: { edition: 'homelab', version: '1.0.0', sha: 'x', tree: 'y' } } });
  assert.equal((await h.cat.plan({ install: ['gamma'] })).blocked, null); // modifié par le catalogue lui-même
  writeFileSync(path.join(h.rootDir, 'core/frontend/build-modules.json'), '{"modules":{}}');
  assert.equal(await h.mk().maybeRepair(), null);
  assert.equal(h.events.find((e) => e.type === 'system.modules.repair_needed').payload.code, 'GIT_MODE');
});

test('docker : build à côté de l\'image, activé par active.json ; refus sans superviseur', async (t) => {
  const base = tmp('srv-');
  const h = await install(t, { config: { deploymentMode: 'docker', buildsDir: base, imageId: 'img1' } });
  await rejects(h.cat.apply({ install: ['gamma'] }), 'SUPERVISOR_REQUIRED');
  h.cfg.supervised = true; mkdirSync(path.join(base, 'builds/111'), { recursive: true });
  await h.cat.apply({ install: ['gamma'] }); await waitFor(() => h.exited() > 0);
  const { build, imageId } = json(path.join(base, 'active.json')); assert.equal(imageId, 'img1');
  assert.ok(existsSync(path.join(base, 'builds', build, 'modules-homelab/gamma/module.json')));
  assert.ok(!h.has('modules-homelab/gamma')); assert.ok(!existsSync(path.join(base, 'builds/111')));
  const p = json(path.join(base, 'state/pending.json')); assert.deepEqual([p.kind, p.build, p.previousBuild], ['modules', build, null]);
});

// Adoption : `alpha` et `beta` étaient livrés avec le cœur, `gamma` retiré par l'administrateur, `disparu` n'est plus publié.
const LEGACY = { alpha: 'homelab', beta: 'homelab', gamma: 'homelab', disparu: 'homelab' };
const adopter = (h, o = {}) => h.mk({ hasUsers: async () => true, legacy: LEGACY, ...o });
const dropShipped = (h) => rmSync(path.join(h.rootDir, 'modules-homelab'), { recursive: true });

test('adoption : installation neuve → marquée faite au démarrage, rien d\'installé', async (t) => {
  const h = await install(t); dropShipped(h);
  const c = h.mk({ hasUsers: async () => false, legacy: LEGACY }); await c.init();
  assert.equal((await readLock(h.dataDir)).adoption, 'done');
  assert.equal(await c.maybeRepair(), null); assert.ok(!h.has('modules-homelab/alpha'));
});

test('adoption : image sans modules → tous restaurés sauf les retirés, même en cluster et sans marqueur', async (t) => {
  const h = await install(t, { instances: [{ moduleId: 'alpha', nodes: ['master', 'n2'], mode: 'replicated' }] }); dropShipped(h);
  await writeLock(h.dataDir, { removed: ['gamma'] });
  assert.ok((await adopter(h).maybeRepair()).historyId); await waitFor(() => h.exited() > 0); await h.done();
  assert.ok(h.has('modules-homelab/alpha')); assert.ok(h.has('modules-homelab/beta')); assert.ok(!h.has('modules-homelab/gamma'));
  await adopter(h).init();
  const lock = await readLock(h.dataDir);
  assert.deepEqual([Object.keys(lock.modules).sort(), lock.removed, lock.adoption], [['alpha', 'beta'], ['gamma'], 'done']);
});

test('adoption : module identique inscrit sans build ; hors ligne, rien n\'est noté', async (t) => {
  const h = await install(t);
  await h.gh.publish('homelab', (d) => cpSync(path.join(h.rootDir, 'modules-homelab'), d, { recursive: true }));
  h.gh.srv.down = true; assert.equal(await adopter(h).maybeRepair(), null); h.gh.srv.down = false;
  assert.equal((await readLock(h.dataDir)).adoption, undefined);
  assert.equal(await adopter(h).maybeRepair(), null);
  const lock = await readLock(h.dataDir);
  assert.deepEqual([Object.keys(lock.modules).sort(), lock.adoption], [['alpha', 'beta'], 'done']); assert.equal(h.exited(), 0);
});

test('adoption en échec : signalée, toujours en attente', async (t) => {
  const h = await install(t, { broken: true }); dropShipped(h);
  assert.ok((await adopter(h).maybeRepair()).historyId); await h.failed();
  const e = await waitFor(() => h.events.find((x) => x.type === 'system.modules.repair_needed'));
  assert.deepEqual([e.payload.code, e.payload.missing], ['BUILD_FAILED', ['alpha', 'beta', 'gamma']]);
  assert.equal((await readLock(h.dataDir)).adoption, undefined);
});

test('adoption en mode git : permise sur un checkout propre', async (t) => {
  const h = await install(t, { config: { deploymentMode: 'git' } }); dropShipped(h);
  writeFileSync(path.join(h.rootDir, '.gitignore'), 'data/\n');
  const git = (...a) => execFileSync('git', ['-C', h.rootDir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
  git('init', '-q'); git('add', '.'); git('commit', '-qm', 'x'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.ok((await adopter(h).maybeRepair()).historyId); await waitFor(() => h.exited() > 0); await h.done();
  assert.ok(h.has('modules-homelab/alpha'));
});

test('sous-module initialisé : aucun lot', async (t) => {
  const h = await install(t); writeFileSync(path.join(h.rootDir, 'modules-homelab/.git'), 'gitdir: ../.git/modules/x\n');
  await rejects(h.cat.apply({ install: ['gamma'] }), 'DEV_SUBMODULES');
  assert.equal(await adopter(h).maybeRepair(), null); assert.equal(h.exited(), 0);
  assert.equal(h.events.find((e) => e.type === 'system.modules.repair_needed').payload.code, 'DEV_SUBMODULES');
});

test('liste des modules d\'avant la 0.23 : aucun module du cœur, et chacun publié dans son édition', () => {
  const repo = path.resolve(import.meta.dirname, '../../../..');
  for (const [id, edition] of Object.entries(LEGACY_MODULES)) {
    assert.ok(!existsSync(path.join(repo, 'modules', id, 'module.json')), `${id} est un module du cœur`);
    const root = path.join(repo, `modules-${edition}`);
    if (existsSync(path.join(root, 'catalog.json'))) assert.ok(existsSync(path.join(root, id, 'module.json')), `${id} absent de ${edition}`);
  }
});

test('adoption : attend la confirmation d\'une mise à jour du cœur, sans consommer la tentative', async (t) => {
  const h = await install(t); dropShipped(h);
  const state = `${h.rootDir}.updater`; mkdirSync(state); writeFileSync(path.join(state, 'pending.json'), '{"kind":"core"}');
  const c = adopter(h); assert.equal(await c.maybeRepair(), null); assert.equal((await readLock(h.dataDir)).adoption, undefined);
  rmSync(state, { recursive: true });
  assert.ok((await c.maybeRepair()).historyId); await waitFor(() => h.exited() > 0); await h.done();
});

test('adoption : module absent qui exige un cœur plus récent → reste en attente', async (t) => {
  const h = await install(t); dropShipped(h);
  assert.ok((await adopter(h, { legacy: { alpha: 'homelab', futur: 'homelab' } }).maybeRepair()).historyId);
  await waitFor(() => h.exited() > 0); await h.done(); await h.mk().init();
  assert.equal((await readLock(h.dataDir)).adoption, undefined); assert.ok(h.has('modules-homelab/alpha'));
});

test('orphelins : déplacés vers leur édition, doublon mis de côté, cœur intouché', async (t) => {
  const h = await install(t);
  for (const id of ['base', 'gamma', 'alpha']) writeModule(path.join(h.rootDir, 'modules'), id, { backend: 'export async function register() { return { vieux: true }; }\n' });
  const moved = await relocateOrphans({ rootDir: h.rootDir, dataDir: h.dataDir, legacy: { alpha: 'homelab', gamma: 'homelab' }, log: quiet });
  assert.deepEqual(moved, ['gamma']);
  assert.ok(h.has('modules-homelab/gamma/module.json') && h.has('data/orphan-modules/alpha/module.json') && h.has('modules/base'));
  assert.ok(!h.has('modules/gamma') && !h.has('modules/alpha'));
});

test('orphelins : rien n\'est écrasé (copie déjà mise de côté, dossier d\'édition sans manifeste)', async (t) => {
  const h = await install(t); const at = (p) => path.join(h.rootDir, p);
  for (const id of ['gamma', 'alpha']) writeModule(at('modules'), id);
  for (const d of ['data/orphan-modules/alpha', 'modules-homelab/gamma']) { mkdirSync(at(d), { recursive: true }); writeFileSync(at(`${d}/garder.txt`), d); }
  const moved = await relocateOrphans({ rootDir: h.rootDir, dataDir: h.dataDir, legacy: { alpha: 'homelab', gamma: 'homelab' }, log: quiet });
  assert.deepEqual(moved, ['gamma']);
  assert.ok(h.has('data/orphan-modules/alpha/garder.txt') && h.has('data/orphan-modules/alpha-2/module.json'));
  assert.ok(h.has('data/orphan-modules/gamma/garder.txt') && h.has('modules-homelab/gamma/module.json') && !h.has('modules-homelab/gamma/garder.txt'));
});

test('orphelins : déplacement entre deux systèmes de fichiers, destination existante refusée', async (t) => {
  const h = await install(t); const at = (p) => path.join(h.rootDir, p);
  const renameDir = async () => { throw Object.assign(new Error('x'), { code: 'EXDEV' }); };
  writeModule(at('modules'), 'gamma');
  await move(at('modules/gamma'), at('data/orphan-modules/gamma'), { renameDir });
  assert.ok(h.has('data/orphan-modules/gamma/module.json') && !h.has('modules/gamma'));
  assert.deepEqual(readdirSync(at('data/orphan-modules')), ['gamma'], 'aucun dossier temporaire');
  writeModule(at('modules'), 'gamma');
  await assert.rejects(move(at('modules/gamma'), at('data/orphan-modules/gamma'), { renameDir }), { code: 'EEXIST' });
  assert.ok(h.has('modules/gamma/module.json'));
});

test('orphelins : rien avec des sous-modules initialisés ou un dossier suivi par git', async (t) => {
  const h = await install(t); const args = { rootDir: h.rootDir, dataDir: h.dataDir, legacy: { gamma: 'homelab' }, log: quiet };
  writeModule(path.join(h.rootDir, 'modules'), 'gamma');
  writeFileSync(path.join(h.rootDir, 'modules-homelab/.git'), 'gitdir: x');
  assert.deepEqual(await relocateOrphans(args), []);
  rmSync(path.join(h.rootDir, 'modules-homelab/.git'));
  for (const a of [['init', '-q'], ['add', 'modules/gamma']]) execFileSync('git', ['-C', h.rootDir, ...a]);
  assert.deepEqual(await relocateOrphans(args), []);
});

test('orphelins : reclassés puis remis à la version publiée, adoption déjà faite', async (t) => {
  const h = await install(t);
  writeModule(path.join(h.rootDir, 'modules'), 'gamma', { version: '0.9.0' });
  await writeLock(h.dataDir, { modules: {}, removed: [], adoption: 'done' });
  const c = adopter(h, { legacy: { gamma: 'homelab' } });
  assert.deepEqual(await c.relocate(), ['gamma']);
  assert.deepEqual((await readLock(h.dataDir)).relocated, ['gamma']);
  await c.commitLock({ modules: {}, removed: [], adoption: 'done' }); // lock calculé avant le reclassement
  assert.deepEqual((await readLock(h.dataDir)).relocated, ['gamma']);
  assert.ok(await c.maybeRepair());
  await h.done();
  assert.equal(json(path.join(h.rootDir, 'modules-homelab/gamma/module.json')).version, '1.0.0');
});

test('échec de compilation : erreurs tsc conservées malgré stderr, module nommé', () => {
  const r = buildFailure({ stdout: "../../modules/adguard-home/ui/Widget.tsx(3,1): error TS2305: no export.\n", stderr: 'npm error code 2\n' });
  assert.equal(r.moduleId, 'adguard-home');
  assert.match(r.summary, /TS2305/);
});

test('erreur système : opération et chemins pour le journal, relatifs à l\'application', () => {
  const root = path.resolve('/opt/ologicos/app');
  const err = { code: 'EPERM', syscall: 'rename', path: root, dest: `${root}.previous` };
  assert.equal(systemErrorDetail(err, root), 'Opération refusée : rename « app » vers « app.previous »');
  const outside = path.resolve('/var/tmp/x');
  assert.equal(systemErrorDetail({ syscall: 'open', path: outside }, root), `Opération refusée : open « ${outside} »`);
  assert.equal(systemErrorDetail(new Error('BUILD_FAILED'), root), null);
});
