import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { treeHash } from '../../../shared/lib/tree-hash.js';
import { baseEnv, execOpts } from '../updater/strategies/platform.js';
import { UpdaterError } from '../updater/github.js';
import { EDITIONS, rootOf } from './source.js';

const run = promisify(execFile);
const readJson = async (f) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return null; } };
export const BUILD_MARKER = path.join('core', 'frontend', 'build-modules.json');

/** Modules présents sur le disque : Map id → { id, edition ('core' = `modules/`), dir, version, tree, name, description, category, singleton, interactions, minCoreVersion, listed }. */
export async function scanModules(rootDir) {
  const out = new Map();
  for (const edition of ['core', ...EDITIONS]) {
    const root = path.join(rootDir, rootOf(edition));
    const names = (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && !/^[_.]/.test(d.name)).map((d) => d.name);
    if (!names.length) continue;
    const catalog = new Map(((await readJson(path.join(root, 'catalog.json')))?.modules ?? []).map((m) => [m.id, m]));
    for (const id of names) {
      const dir = path.join(root, id);
      const m = await readJson(path.join(dir, 'module.json'));
      if (!m || out.has(id)) continue; // même règle que le chargeur : la première racine gagne
      const c = catalog.get(id);
      out.set(id, {
        id, edition, dir, version: String(m.version ?? ''), tree: await treeHash(dir).catch(() => null), listed: !!c,
        name: c?.name ?? { fr: id, en: id }, description: c?.description ?? { fr: '', en: '' }, category: m.category ?? '',
        singleton: m.singleton === true, minCoreVersion: m.minCoreVersion ?? null, interactions: c?.interactions ?? [],
      });
    }
  }
  return out;
}

/** Modules compilés dans l'interface en service ({ id: hash }) ; null si inconnu (jamais compilé, ou compilé par une version antérieure). */
export const readBuildMarker = async (rootDir) => (await readJson(path.join(rootDir, BUILD_MARKER)))?.modules ?? null;

/** Poste de développement : une édition est un sous-module initialisé. Un lot ou une mise à jour écrirait dedans, puis emporterait son dépôt. */
export const hasSubmoduleCheckout = (rootDir) => EDITIONS.some((e) => existsSync(path.join(rootDir, rootOf(e), '.git')));

/**
 * Mode git : un poste de développement ne doit pas être basculé sous les pieds de son utilisateur. Refus si des fichiers suivis sont modifiés
 * (hors ceux que le catalogue a lui-même changés) ou si des commits n'existent que localement.
 */
export async function assertCleanCheckout({ rootDir, lock }) {
  const git = async (args) => (await run('git', ['-C', rootDir, ...args], execOpts({ timeout: 30_000, maxBuffer: 16 << 20, env: baseEnv({ GIT_TERMINAL_PROMPT: '0' }) }))).stdout;
  const managed = new Set([...Object.keys(lock.modules), ...lock.removed]);
  let dirty; let local;
  try {
    dirty = (await git(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=no'])).split('\0').filter(Boolean).map((l) => l.slice(3));
    local = (await git(['log', '--format=%H', '-n', '1', 'HEAD', '--not', '--remotes', '--tags'])).trim();
  } catch { throw new UpdaterError('LOCAL_CHANGES', 409); }
  const ours = (f) => { const [root, id] = f.split('/'); return (/^modules-/.test(root) && managed.has(id)) || (f === 'package-lock.json' && managed.size > 0); };
  if (local || dirty.some((f) => !ours(f))) throw new UpdaterError('LOCAL_CHANGES', 409);
}

/** Le backend du module s'importe-t-il ? Processus séparé, sans aucun secret : révèle une dépendance manquante ou une erreur de syntaxe avant la bascule. */
export async function checkBackend({ staging, edition, id }) {
  const file = path.join(staging, rootOf(edition), id, 'backend', 'index.js');
  if (!(await readFile(file).then(() => true, () => false))) return; // module sans backend
  const code = `const m = await import(${JSON.stringify(pathToFileURL(file).href)}); process.exit(typeof m.register === 'function' ? 0 : 3);`;
  try { await run(process.execPath, ['--input-type=module', '-e', code], execOpts({ cwd: staging, env: baseEnv({ NODE_ENV: 'production' }), timeout: 60_000 })); } catch { throw new UpdaterError('MODULE_LOAD_FAILED'); }
}
