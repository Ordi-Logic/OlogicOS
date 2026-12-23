import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Ajv from 'ajv';
import { githubGet, UpdaterError, REPO_RE } from '../updater/github.js';
import { downloadFile, extractArchive } from '../updater/strategies/standalone.js';
import { semanticErrors } from '../module-loader/index.js';
import { treeHash } from '../../../shared/lib/tree-hash.js';

export const EDITIONS = ['homelab', 'pro', 'enterprise'];
export const rootOf = (edition) => (edition === 'core' ? 'modules' : `modules-${edition}`);
const DEFAULT_REPOS = Object.fromEntries(EDITIONS.map((e) => [e, `Ordi-Logic/OlogicOS-modules-${e}`]));
const SHA = /^[0-9a-f]{40}$/;
const ID = /^[a-z][a-z0-9-]{1,31}$/;
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const TTL_MS = 3_600_000;
const SCHEMA_URL = new URL('../../../shared/schemas/module.schema.json', import.meta.url);
let validateManifest = null;

/** Dépôts par édition : officiels, surchargés par l'environnement SEULEMENT (un module s'exécute avec tous les droits du serveur). */
export function resolveRepos(env = process.env) {
  return Object.fromEntries(EDITIONS.map((e) => {
    const v = String(env[`OLOGICOS_MODULES_REPO_${e.toUpperCase()}`] ?? '').trim();
    return [e, REPO_RE.test(v) ? v : DEFAULT_REPOS[e]];
  }));
}

/** Contrôle d'un module extrait : id, manifeste (schéma + sémantique) et hash attendu. Retourne le manifeste. */
export async function verifyModuleDir({ dir, id, tree }) {
  if (tree && (await treeHash(dir).catch(() => null)) !== tree) throw new UpdaterError('MODULE_HASH_MISMATCH');
  validateManifest ??= new Ajv({ allErrors: true, strict: false }).compile(JSON.parse(await readFile(SCHEMA_URL, 'utf8')));
  let m; try { m = JSON.parse(await readFile(path.join(dir, 'module.json'), 'utf8')); } catch { throw new UpdaterError('MODULE_INVALID'); }
  if (m?.id !== id || !validateManifest(m) || semanticErrors(m, id).length) throw new UpdaterError('MODULE_INVALID');
  return m;
}

const text = (v) => ({ fr: String(v?.fr ?? v?.en ?? '').slice(0, 400), en: String(v?.en ?? v?.fr ?? '').slice(0, 400) });
/** Entrée de catalogue réduite aux champs connus ; `null` si l'id ou la version est invalide. */
function cleanEntry(m, trees) {
  if (!ID.test(m?.id ?? '') || !VERSION.test(m.version ?? '') || !trees[m.id]) return null;
  return {
    id: m.id, name: text(m.name), description: text(m.description), version: m.version, category: String(m.category ?? '').slice(0, 40),
    minCoreVersion: VERSION.test(m.minCoreVersion ?? '') ? m.minCoreVersion : null, singleton: m.singleton === true,
    interactions: (Array.isArray(m.interactions) ? m.interactions : []).filter((i) => ID.test(i?.module ?? '')).slice(0, 20).map((i) => ({ module: i.module, note: text(i.note) })),
    dependencies: (Array.isArray(m.dependencies) ? m.dependencies : []).filter((d) => typeof d === 'string').slice(0, 50).map((d) => d.slice(0, 100)),
    tree: trees[m.id],
  };
}

/**
 * Dépôts publics de modules. Une lecture est cohérente : le SHA de `main` est résolu une fois, puis arbre, catalogue et archive sont lus à CE SHA.
 * `githubBase`, `archiveBase`, `allowAnyHost`, `fetchImpl` ne servent qu'aux tests.
 */
export function createSource({ repos = resolveRepos(), getToken = () => null, githubBase, archiveBase = 'https://codeload.github.com', dispatcher, fetchImpl, allowAnyHost = false, ttlMs = TTL_MS, clock = () => Date.now() } = {}) {
  const cache = new Map(); // edition → { sha, modules, checkedAt, error }
  let loading = null;

  /** Dépôt public : un jeton expiré ou sans droit sur ce dépôt ne doit pas empêcher la lecture. */
  async function get(repo, p, opts) {
    const token = getToken() || undefined;
    try { return await githubGet({ repo, path: p, token, base: githubBase, dispatcher, ...opts }); } catch (e) {
      if (!token || !['AUTH', 'NOT_FOUND'].includes(e.code)) throw e;
      return githubGet({ repo, path: p, base: githubBase, dispatcher, ...opts });
    }
  }

  /** Catalogue d'un dépôt à un SHA précis (défaut : tête de `main`). */
  async function readAt(edition, at = null) {
    const repo = repos[edition];
    const sha = at ?? String(await get(repo, 'commits/main', { accept: 'application/vnd.github.sha', as: 'text' })).trim();
    if (!SHA.test(sha)) throw new UpdaterError('UPSTREAM', 502);
    const known = cache.get(edition);
    if (known?.sha === sha && known.modules.length) return { sha, modules: known.modules };
    const [tree, catalog] = await Promise.all([
      get(repo, `git/trees/${sha}`),
      get(repo, `contents/catalog.json?ref=${sha}`, { accept: 'application/vnd.github.raw+json', as: 'text' }).then(JSON.parse).catch((e) => { throw e instanceof UpdaterError ? e : new UpdaterError('CATALOG_INVALID', 502); }),
    ]);
    if (!Array.isArray(tree?.tree) || !Array.isArray(catalog?.modules)) throw new UpdaterError('CATALOG_INVALID', 502);
    const trees = Object.fromEntries(tree.tree.filter((t) => t.type === 'tree' && SHA.test(t.sha)).map((t) => [t.path, t.sha]));
    return { sha, modules: catalog.modules.slice(0, 500).map((m) => cleanEntry(m, trees)).filter(Boolean) };
  }

  /** État de chaque édition. Une édition injoignable garde sa dernière lecture, avec le code d'erreur. */
  async function read({ refresh = false } = {}) {
    const stale = EDITIONS.filter((e) => refresh || !cache.has(e) || clock() - cache.get(e).at > ttlMs);
    if (stale.length) {
      loading ??= Promise.all(stale.map(async (e) => {
        const prev = cache.get(e);
        try { cache.set(e, { ...(await readAt(e)), error: null, at: clock(), checkedAt: new Date(clock()) }); } catch (err) {
          // Nouvel essai après 1 min plutôt qu'à chaque appel : le quota GitHub sans jeton est de 60 requêtes par heure.
          cache.set(e, { sha: prev?.sha ?? null, modules: prev?.modules ?? [], checkedAt: prev?.checkedAt ?? null, error: err.code ?? 'UPSTREAM', at: clock() - ttlMs + 60_000 });
        }
      })).finally(() => { loading = null; });
      await loading;
    }
    return EDITIONS.map((edition) => { const { at: _at, ...c } = cache.get(edition); return { edition, repo: repos[edition], ...c }; });
  }

  /**
   * Télécharge l'archive d'une édition à `sha` et vérifie chaque module demandé ([{ id, tree }]).
   * Retourne { dirs: { id: chemin }, manifests, cleanup }. Rien n'est écrit hors d'un dossier temporaire neuf.
   */
  async function fetchModules({ edition, sha, modules }) {
    if (!SHA.test(sha ?? '') || !EDITIONS.includes(edition)) throw new UpdaterError('CATALOG_INVALID');
    const tmp = await mkdtemp(path.join(tmpdir(), 'ologicos-mod-'));
    const cleanup = () => rm(tmp, { recursive: true, force: true }).catch(() => {});
    try {
      const archive = path.join(tmp, 'modules.tar.gz'); const dest = path.join(tmp, 'x');
      const token = getToken() || undefined;
      const viaApi = token && !githubBase;
      const pub = () => downloadFile({ url: `${archiveBase}/${repos[edition]}/tar.gz/${sha}`, dest: archive, fetchImpl, allowAnyHost });
      if (viaApi) await downloadFile({ url: `https://api.github.com/repos/${repos[edition]}/tarball/${sha}`, dest: archive, token, fetchImpl }).catch(pub);
      else await pub();
      await extractArchive({ archive, dest, noLinks: true });
      const dirs = {}; const manifests = {};
      for (const { id, tree } of modules) {
        if (!ID.test(id)) throw new UpdaterError('MODULE_INVALID');
        dirs[id] = path.join(dest, id);
        manifests[id] = await verifyModuleDir({ dir: dirs[id], id, tree });
      }
      return { dirs, manifests, cleanup };
    } catch (e) { await cleanup(); throw e instanceof UpdaterError ? e : new UpdaterError('DOWNLOAD_FAILED'); }
  }

  /** Le SHA appartient-il bien à `main` ? GitHub sert aussi, sous le nom du dépôt, les commits de ses forks : un SHA reçu d'ailleurs ne suffit pas. */
  async function assertOnMain(edition, sha) {
    if (!SHA.test(sha ?? '') || !EDITIONS.includes(edition)) throw new UpdaterError('CATALOG_INVALID', 400);
    const r = await get(repos[edition], `compare/${sha}...main?per_page=1`);
    if (!['ahead', 'identical'].includes(r?.status)) throw new UpdaterError('COMMIT_NOT_ON_MAIN', 409);
  }

  return { repos, read, readAt, fetchModules, assertOnMain };
}
