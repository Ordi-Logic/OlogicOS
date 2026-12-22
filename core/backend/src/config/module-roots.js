import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Dossiers racine de modules par édition (le premier = modules requis par le système, pour tous). */
export const MODULE_ROOT_NAMES = ['modules', 'modules-homelab', 'modules-pro', 'modules-enterprise'];

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

/**
 * Racines de modules à scanner.
 * `MODULES_DIRS` (liste séparée par `path.delimiter`) > `MODULES_DIR` (une seule racine : tests, E2E) > défaut du dépôt
 * (`modules*` existants). `base` sert aux tests.
 */
export function resolveModuleRoots(env = process.env, base = repoRoot) {
  const list = (env.MODULES_DIRS ?? '').split(path.delimiter).map((s) => s.trim()).filter(Boolean);
  if (list.length) return list.map((p) => path.resolve(p));
  if (env.MODULES_DIR) return [path.resolve(env.MODULES_DIR)];
  const found = MODULE_ROOT_NAMES.map((n) => path.join(base, n)).filter((p) => existsSync(p));
  return found.length ? found : [path.join(base, 'modules')];
}

/** Accepte une racine (string) ou une liste ; renvoie toujours une liste sans doublon. */
export function normalizeRoots(dirs) {
  const arr = Array.isArray(dirs) ? dirs : (dirs ? [dirs] : []);
  return [...new Set(arr.filter(Boolean))];
}

/** Dossier d'un module (`<racine>/<id>`) cherché dans toutes les racines, ou null. */
export function findModuleDir(dirs, id) {
  for (const root of normalizeRoots(dirs)) {
    const d = path.join(root, id);
    if (existsSync(path.join(d, 'module.json'))) return d;
  }
  return null;
}
