import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGitFederation, unavailableRepositories, filePath } from './git-federation.js';
import { delegable } from '../satellites/delegable.js';

const SHA = 'a'.repeat(40);
const INSTANCES = [
  { id: 'pub', name: 'Partagée', visibility: 'shared', ownerId: null },
  { id: 'mine', name: 'À moi', visibility: 'private', ownerId: 'u1' },
  { id: 'off', name: 'Désactivée', enabled: false },
  { id: 'far', name: 'Satellite', satelliteId: 'sat1' },
];

function setup() {
  const seen = [];
  const provider = {
    repos: async (id) => ({ repos: [{ fullName: id }] }),
    branches: async () => ({ branches: ['main'] }),
    latestRelease: async () => ({ tag: 'v2.0.0' }),
    releases: async () => ({ releases: [{ tag: 'v2.0.0' }] }),
    resolve: async (id, repo, ref) => { seen.push({ id, repo, ref }); return { ref: ref ?? 'main', sha: SHA }; },
    readFile: async () => 'contenu',
    archive: async () => Buffer.alloc(10),
  };
  const registry = new Map([['gitea', { status: 'loaded' }]]);
  const fed = createGitFederation({ registry, listInstances: async () => INSTANCES });
  fed.register('gitea', provider);
  return { fed, provider, registry, seen, repos: fed.facade };
}

const admin = { _id: 'root', role: 'admin' };
const other = { _id: 'u2', role: 'operator' };
const refs = async (repos, who) => (await repos.sources(who)).map((s) => s.ref);
const NOT_FOUND = { code: 'repo_source_not_found', statusCode: 404 };

test('sources : visibilité, instances désactivées ou sur satellite, modules autorisés', async () => {
  const { repos } = setup();
  assert.deepEqual(await refs(repos, admin), ['gitea:pub', 'gitea:mine']);
  assert.deepEqual(await refs(repos, other), ['gitea:pub']);
  assert.deepEqual(await refs(repos, { _id: 'u1', role: 'operator' }), ['gitea:pub', 'gitea:mine']);
  assert.deepEqual(await refs(repos, { _id: 'u1', role: 'operator', allowedModules: ['nodejs-pm2'] }), []);
  // Principaux MCP : portée `modules`, et propriété quand un utilisateur est désigné.
  assert.deepEqual(await refs(repos, { modules: ['nodejs-pm2'] }), []);
  assert.deepEqual(await refs(repos, { modules: ['*'], userId: 'u2' }), ['gitea:pub']);
  assert.deepEqual(await refs(repos, null), ['gitea:pub', 'gitea:mine']);
});

test('accès : instance d’autrui introuvable, appelant obligatoire, usage système explicite', async () => {
  const { repos } = setup();
  for (const ref of ['gitea:mine', 'gitea:off', 'gitea:far', 'gitea:inconnue', 'github:pub', 'gitea', '']) {
    await assert.rejects(repos.resolve(ref, 'o/r', '', other), NOT_FOUND, ref);
  }
  await assert.rejects(repos.resolve('gitea:pub', 'o/r', ''), { code: 'repo_forbidden' });
  assert.equal((await repos.resolve('gitea:mine', 'o/r', '', null)).sha, SHA);
});

test('entrées : dépôt, référence, SHA et chemin validés avant le fournisseur', async () => {
  const { repos, seen } = setup();
  for (const bad of ['o', 'o/..', '../o/r', 'o/r/x', 'o/r?x=1']) await assert.rejects(repos.resolve('gitea:pub', bad, '', admin), { code: 'repo_invalid' }, bad);
  for (const bad of ['a..b', '-x', 'a b', 'a/']) await assert.rejects(repos.resolve('gitea:pub', 'o/r', bad, admin), { code: 'repo_invalid_ref' }, bad);
  assert.equal(seen.length, 0);
  await assert.rejects(repos.archive('gitea:pub', 'o/r', 'main', admin), { code: 'repo_invalid_ref' });
  for (const bad of ['', '/etc', '../x', 'a/../b', 'a//b', 'a?ref=x', 'a%2e', 'a\\b']) assert.throws(() => filePath(bad), { code: 'repo_invalid_path' }, bad);
  assert.equal(filePath('deploy/compose.yaml'), 'deploy/compose.yaml');
});

test('erreurs du fournisseur génériques, tailles bornées', async () => {
  const { repos, provider } = setup();
  for (const [code, expected] of [['NOT_FOUND', 'repo_not_found'], ['AUTH', 'repo_auth'], ['TOO_LARGE', 'repo_too_large'], ['CONNECT', 'repo_unreachable'], [undefined, 'repo_unreachable']]) {
    provider.resolve = async () => { throw Object.assign(new Error('détail distant ghp_secret'), { code }); };
    await assert.rejects(repos.resolve('gitea:pub', 'o/r', '', admin), (e) => e.code === expected && !e.message.includes('secret'));
  }
  await assert.rejects(repos.archive('gitea:pub', 'o/r', SHA, admin, { maxBytes: 5 }), { code: 'repo_too_large' });
});

test('fournisseur incomplet refusé ; satellite : indisponible mais modules toujours délégables', async () => {
  const { fed } = setup();
  assert.throws(() => fed.register('x', { repos: async () => [] }));
  await assert.rejects(unavailableRepositories().resolve('gitea:pub', 'o/r', '', null), { code: 'repo_unavailable_on_satellite' });
  assert.deepEqual(await unavailableRepositories().sources(admin), []);
  assert.equal(delegable({ permissions: ['git:provide', 'git:consume'] }).ok, true);
});

test('@release : dernière release traduite en tag puis en commit', async () => {
  const { repos, provider, seen } = setup();
  assert.deepEqual(await repos.resolve('gitea:pub', 'o/r', '@release', admin), { ref: '@release', tag: 'v2.0.0', sha: SHA });
  assert.equal(seen.at(-1).ref, 'v2.0.0');
  provider.latestRelease = async () => { throw Object.assign(new Error('x'), { code: 'NO_RELEASE' }); };
  await assert.rejects(repos.resolve('gitea:pub', 'o/r', '@release', admin), { code: 'repo_no_release' });
  delete provider.releases;
  await assert.rejects(repos.releases('gitea:pub', 'o/r', admin), { code: 'repo_releases_unsupported' });
});
