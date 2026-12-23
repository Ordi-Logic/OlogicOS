import { access, constants, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { UpdaterError } from '../github.js';
import { writePending, clearState } from '../watchdog.js';

/**
 * Lot de modules en Docker : l'image (`/app`) n'est jamais modifiée. Chaque lot est compilé dans `<base>/builds/<n>` et activé par l'écriture
 * atomique de `<base>/active.json`. Le superviseur du conteneur (`scripts/docker-supervisor.mjs`) lance le build actif, sonde sa santé et
 * revient au précédent en cas d'échec. `active.json` porte l'identifiant de l'image : une nouvelle image ignore les anciens builds.
 */
export const dockerDirs = (base, stamp = Date.now()) => ({ staging: path.join(base, 'builds', String(stamp)), stateDir: path.join(base, 'state'), active: path.join(base, 'active.json') });

export async function dockerPreflight({ base, supervised }) {
  if (!supervised) throw new UpdaterError('SUPERVISOR_REQUIRED', 409); // conteneur lancé avec une autre commande : personne ne basculerait ni ne reviendrait en arrière
  await mkdir(path.join(base, 'builds'), { recursive: true }).catch(() => {});
  await access(path.join(base, 'builds'), constants.W_OK).catch(() => { throw new UpdaterError('NOT_WRITABLE', 409); });
}

const readActive = async (file) => { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; } };

export async function activateBuild({ base, dirs, imageId, pending, healthUrl, config }) {
  const before = await readActive(dirs.active);
  const previous = before?.imageId === imageId ? before.build : null; // null = image
  const build = path.basename(dirs.staging);
  // Garde le build en service (repli) et le nouveau ; les autres ne serviront plus.
  for (const d of await readdir(path.join(base, 'builds')).catch(() => [])) if (d !== build && d !== previous) await rm(path.join(base, 'builds', d), { recursive: true, force: true }).catch(() => {});
  await mkdir(dirs.stateDir, { recursive: true, mode: 0o700 });
  await clearState(dirs.stateDir);
  await writePending(dirs.stateDir, {
    ...pending, build, previousBuild: previous, imageId, healthUrl, switchedAt: new Date().toISOString(), oldPid: process.pid,
    ...(config.updaterHealthFile ? { healthFile: config.updaterHealthFile, expectVersion: pending.to } : {}),
    timeoutMs: Math.max(config.updaterHealthTimeoutS ?? 30, 60) * 1000,
  });
  const tmp = `${dirs.active}.tmp`;
  await writeFile(tmp, JSON.stringify({ build, imageId }), { mode: 0o600 });
  await rename(tmp, dirs.active);
}
