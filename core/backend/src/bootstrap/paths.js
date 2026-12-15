import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Racine du monorepo (core/backend/src/bootstrap → ../../../..). */
export const ROOT_DIR = fileURLToPath(new URL('../../../../', import.meta.url));

/** Vrai si le processus tourne dans un conteneur (`/.dockerenv` ou DEPLOYMENT_MODE=docker). */
export function isDocker(env = process.env, exists = existsSync) {
  return env.DEPLOYMENT_MODE === 'docker' || exists('/.dockerenv');
}

/**
 * Répertoire de données persistantes (secrets, configuration runtime, jeton d'installation).
 * 1. OLOGICOS_DATA_DIR  2. /data/ologicos en conteneur  3. <racine du monorepo>/data (natif).
 */
export function resolveDataDir({ env = process.env, exists = existsSync, rootDir = ROOT_DIR } = {}) {
  const explicit = String(env.OLOGICOS_DATA_DIR ?? '').trim();
  if (explicit) return path.resolve(explicit);
  if (isDocker(env, exists)) return '/data/ologicos';
  return path.join(rootDir, 'data');
}

/** Crée le répertoire (et ses sous-dossiers) en 0700. Retourne le chemin résolu. */
export function ensureDataDir(dir, subdirs = ['secrets', 'config']) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const s of subdirs) mkdirSync(path.join(dir, s), { recursive: true, mode: 0o700 });
  return dir;
}

/** Mode de déploiement exposé à l'assistant : « docker » ou « native » (standalone | git). */
export const publicDeploymentMode = (mode) => (mode === 'docker' ? 'docker' : 'native');
