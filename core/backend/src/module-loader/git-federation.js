// Sources de dépôts : des modules fournisseurs (`git:provide`, ex. github, gitea) exposent la lecture de leurs dépôts à des
// modules consommateurs (`git:consume`) sans aucun import entre eux. Le jeton reste chez le fournisseur : le consommateur ne
// manipule qu'une référence `<module>:<instanceId>`. Les droits de l'appelant sont vérifiés ici, à chaque appel.
import { canAccessModule } from '../auth/access.js';
import { canSee } from '../auth/ownership.js';

export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;

const PROVIDER_METHODS = ['repos', 'branches', 'resolve', 'readFile', 'archive'];
const SOURCE_REF = /^([a-z][a-z0-9-]{1,31}):([A-Za-z0-9_-]{1,64})$/;
const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const GIT_REF = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/;
const SHA = /^[0-9a-f]{40}$/;
/** Référence « dernière release publiée » : `@` est refusé dans un nom de référence, aucune confusion possible. */
export const LATEST_RELEASE = '@release';

const STATUS = {
  repo_source_not_found: 404, repo_not_found: 404, repo_invalid: 400, repo_invalid_ref: 400, repo_invalid_path: 400,
  repo_forbidden: 403, repo_auth: 409, repo_rate_limit: 429, repo_too_large: 413, repo_unreachable: 502, repo_unavailable_on_satellite: 409,
  repo_no_release: 404, repo_releases_unsupported: 409,
};

export class RepositoryError extends Error {
  constructor(code) { super(code); this.code = code; this.statusCode = STATUS[code] ?? 502; }
}
const fail = (code) => { throw new RepositoryError(code); };

/** Codes des fournisseurs → codes génériques : aucun détail distant ne traverse. */
function toRepositoryError(e) {
  if (e instanceof RepositoryError) return e;
  const code = String(e?.code ?? '');
  if (code === 'NO_RELEASE') return new RepositoryError('repo_no_release');
  if (code === 'NOT_FOUND') return new RepositoryError('repo_not_found');
  if (['AUTH', 'FORBIDDEN', 'SSO_REQUIRED', 'ORG_TOKEN_POLICY'].includes(code)) return new RepositoryError('repo_auth');
  if (code === 'RATE_LIMIT') return new RepositoryError('repo_rate_limit');
  if (code === 'TOO_LARGE') return new RepositoryError('repo_too_large');
  if (['invalid_ref', 'invalid_branch'].includes(code)) return new RepositoryError('repo_invalid_ref');
  if (['invalid_repo', 'invalid_owner'].includes(code)) return new RepositoryError('repo_invalid');
  return new RepositoryError('repo_unreachable');
}

/**
 * Appelant d'un accès aux dépôts. `null` = usage système (redéploiement d'une liaison déjà autorisée) ; `undefined` est
 * refusé pour qu'un oubli n'ouvre rien. Principal MCP (`modules`, `userId`) ou compte de session (`req.currentUser`).
 */
function actorOf(principal) {
  if (principal === null) return null;
  if (!principal || typeof principal !== 'object') return fail('repo_forbidden');
  if (Array.isArray(principal.modules)) {
    return {
      allowed: (id) => principal.modules.includes('*') || principal.modules.includes(id),
      user: principal.userId ? { _id: principal.userId, role: principal.role ?? 'operator' } : null,
    };
  }
  return { allowed: (id) => canAccessModule(principal, id), user: principal };
}

const repoName = (v) => (typeof v === 'string' && REPO.test(v) ? v : fail('repo_invalid'));
const gitRef = (v) => (typeof v === 'string' && GIT_REF.test(v) && !v.includes('..') && !v.includes('//') && !v.endsWith('/') ? v : fail('repo_invalid_ref'));
const commit = (v) => (typeof v === 'string' && SHA.test(v) ? v : fail('repo_invalid_ref'));
export const filePath = (v) => {
  if (typeof v !== 'string' || !v || v.length > 300 || v.startsWith('/') || /[\\\0?#%]/.test(v)) return fail('repo_invalid_path');
  if (v.split('/').some((s) => !s || s === '.' || s === '..')) return fail('repo_invalid_path');
  return v;
};

export function createGitFederation({ registry, listInstances }) {
  const providers = new Map(); // moduleId → fournisseur
  const loaded = (moduleId) => registry.get(moduleId)?.status === 'loaded';
  // Une instance hébergée par un satellite n'est pas joignable d'ici.
  const usable = (inst) => inst.enabled !== false && !inst.satelliteId;

  async function instancesOf(moduleId, actor) {
    const list = (await listInstances({ moduleId })).filter(usable);
    return actor?.user ? list.filter((i) => canSee(actor.user, i)) : list;
  }

  /** Référence → { provider, instanceId } après contrôle des droits ; invisible = introuvable. */
  async function target(ref, principal) {
    const actor = actorOf(principal);
    const m = SOURCE_REF.exec(String(ref ?? ''));
    const provider = m && providers.get(m[1]);
    if (!provider || !loaded(m[1]) || (actor && !actor.allowed(m[1]))) return fail('repo_source_not_found');
    const inst = (await instancesOf(m[1], actor)).find((i) => String(i.id) === m[2]);
    return inst ? { provider, instanceId: String(inst.id) } : fail('repo_source_not_found');
  }

  const call = async (fn) => { try { return await fn(); } catch (e) { throw toRepositoryError(e); } };

  const facade = {
    /** [{ ref, moduleId, name }] : instances de dépôts que l'appelant peut utiliser. */
    async sources(principal) {
      const actor = actorOf(principal);
      const out = [];
      for (const moduleId of providers.keys()) {
        if (!loaded(moduleId) || (actor && !actor.allowed(moduleId))) continue;
        for (const i of await instancesOf(moduleId, actor)) out.push({ ref: `${moduleId}:${i.id}`, moduleId, name: i.name });
      }
      return out;
    },
    /** { repos: [{ fullName, private, defaultBranch, description }], truncated } */
    async repos(ref, principal) {
      const t = await target(ref, principal);
      return call(() => t.provider.repos(t.instanceId));
    },
    /** { defaultBranch, branches: [nom] } */
    async branches(ref, repo, principal) {
      const t = await target(ref, principal);
      const full = repoName(repo);
      return call(() => t.provider.branches(t.instanceId, full));
    },
    /** { releases: [{ tag, name, prerelease, publishedAt }] } : releases publiées, brouillons exclus. */
    async releases(ref, repo, principal) {
      const t = await target(ref, principal);
      const full = repoName(repo);
      if (typeof t.provider.releases !== 'function') return fail('repo_releases_unsupported');
      return call(() => t.provider.releases(t.instanceId, full));
    },
    /** Branche, tag ou SHA (vide : branche par défaut) → { ref, sha } ; `@release` → { ref: '@release', tag, sha }. */
    async resolve(ref, repo, name, principal) {
      const t = await target(ref, principal);
      const full = repoName(repo);
      if (name === LATEST_RELEASE) {
        if (typeof t.provider.latestRelease !== 'function') return fail('repo_releases_unsupported');
        const tag = gitRef((await call(() => t.provider.latestRelease(t.instanceId, full))).tag);
        const { sha } = await call(() => t.provider.resolve(t.instanceId, full, tag));
        return { ref: LATEST_RELEASE, tag, sha };
      }
      const wanted = name === undefined || name === null || name === '' ? null : gitRef(name);
      return call(() => t.provider.resolve(t.instanceId, full, wanted));
    },
    /** Contenu texte d'un fichier à un commit (1 Mio au plus). */
    async readFile(ref, repo, sha, path, principal) {
      const t = await target(ref, principal);
      const args = [repoName(repo), commit(sha), filePath(path)];
      const text = await call(() => t.provider.readFile(t.instanceId, ...args, MAX_FILE_BYTES));
      return Buffer.byteLength(text) > MAX_FILE_BYTES ? fail('repo_too_large') : text;
    },
    /** Archive ZIP d'un commit (dossier racine unique, propre à chaque fournisseur). */
    async archive(ref, repo, sha, principal, { maxBytes = MAX_ARCHIVE_BYTES } = {}) {
      const t = await target(ref, principal);
      const args = [repoName(repo), commit(sha)];
      const limit = Math.min(maxBytes, MAX_ARCHIVE_BYTES);
      const zip = await call(() => t.provider.archive(t.instanceId, ...args, limit));
      return zip.length > limit ? fail('repo_too_large') : zip;
    },
  };

  return {
    facade,
    register(moduleId, provider) {
      if (!PROVIDER_METHODS.every((m) => typeof provider?.[m] === 'function')) throw new Error(`gitProvider : méthodes attendues ${PROVIDER_METHODS.join(', ')}`);
      providers.set(moduleId, provider);
    },
  };
}

/** Sur un satellite, les sources de dépôts restent sur la console maître. */
export function unavailableRepositories() {
  const refuse = async () => fail('repo_unavailable_on_satellite');
  return { sources: async () => [], repos: refuse, branches: refuse, releases: refuse, resolve: refuse, readFile: refuse, archive: refuse };
}

/** Routes communes des modules consommateurs (`/api/modules/<id>/git/*`) : le sélecteur de dépôt de l'interface les utilise. */
export function mountRepositoryRoutes(router, repositories) {
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const query = (properties) => ({ schema: { querystring: { type: 'object', additionalProperties: false, required: Object.keys(properties), properties } } });
  const source = { type: 'string', maxLength: 100 };
  router.get('/git/sources', act, async (req) => ({ sources: await repositories.sources(req.currentUser) }));
  router.get('/git/repos', { ...act, ...query({ source }) }, async (req) => repositories.repos(req.query.source, req.currentUser));
  router.get('/git/branches', { ...act, ...query({ source, repo: { type: 'string', maxLength: 141 } }) },
    async (req) => repositories.branches(req.query.source, req.query.repo, req.currentUser));
  router.get('/git/releases', { ...act, ...query({ source, repo: { type: 'string', maxLength: 141 } }) },
    async (req) => repositories.releases(req.query.source, req.query.repo, req.currentUser));
}
