import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { baseEnv, execOpts } from '../updater/strategies/platform.js';
import { LEGACY_MODULES } from './legacy.js';
import { hasSubmoduleCheckout } from './inventory.js';
import { rootOf } from './source.js';

const run = promisify(execFile);
const exists = (f) => stat(f).then(() => true, () => false);

/**
 * Déplacement, y compris entre deux systèmes de fichiers (`data/` peut être monté à part) : la copie passe alors par un dossier temporaire,
 * pour ne jamais laisser une destination incomplète. `to` ne doit pas exister : rien n'est écrasé.
 */
export async function move(from, to, { renameDir = rename } = {}) {
  if (await exists(to)) throw Object.assign(new Error('Destination existante'), { code: 'EEXIST' });
  await mkdir(path.dirname(to), { recursive: true });
  try { await renameDir(from, to); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    const tmp = path.join(path.dirname(to), `.${path.basename(to)}.tmp-${process.pid}`);
    try {
      await cp(from, tmp, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
      await rename(tmp, to);
    } catch (err) { await rm(tmp, { recursive: true, force: true }); throw err; }
    await rm(from, { recursive: true, force: true });
  }
}

/** Met un dossier de côté dans `data/orphan-modules/<id>`, ou `<id>-2`, `<id>-3`… si une copie y est déjà. */
async function setAside(from, dataDir, id) {
  const base = path.join(dataDir, 'orphan-modules', id);
  let to = base;
  for (let n = 2; await exists(to); n++) to = `${base}-${n}`;
  await move(from, to);
}

/** Dossier suivi par git : le déplacer salirait le dépôt. En cas de doute, considéré comme suivi. */
async function tracked(rootDir, rel) {
  if (!existsSync(path.join(rootDir, '.git'))) return false;
  try { return !!(await run('git', ['-C', rootDir, 'ls-files', '--', rel], execOpts({ timeout: 30_000, env: baseEnv({ GIT_TERMINAL_PROMPT: '0' }) }))).stdout.trim(); } catch { return true; }
}

/**
 * Jusqu'en 0.18, l'updater recopiait dans `modules/` tout module absent de la nouvelle version : les modules optionnels déplacés en 0.19
 * y sont restés, avec leur ancien code, et passaient pour « requis par le système ». Chacun rejoint le dossier de son édition ; si celui-ci
 * contient déjà le module, la copie orpheline est mise de côté dans `data/orphan-modules/` ; un dossier d'édition sans `module.json` y va aussi
 * pour laisser la place. Rien n'est écrasé ni supprimé. Instances et données ne bougent pas.
 * Retourne les ids déplacés (leur code est ancien : à remettre à la version publiée).
 */
export async function relocateOrphans({ rootDir, dataDir, legacy = LEGACY_MODULES, log = console }) {
  const moved = [];
  if (hasSubmoduleCheckout(rootDir)) return moved;
  const catalog = await readFile(path.join(rootDir, 'modules', 'catalog.json'), 'utf8').then(JSON.parse).catch(() => null);
  const core = new Set((catalog?.modules ?? []).map((m) => m.id));
  for (const [id, edition] of Object.entries(legacy)) {
    const rel = path.join('modules', id);
    const from = path.join(rootDir, rel);
    if (core.has(id) || !(await exists(path.join(from, 'module.json'))) || (await tracked(rootDir, rel))) continue;
    const target = path.join(rootDir, rootOf(edition), id);
    try {
      const duplicate = await exists(path.join(target, 'module.json'));
      if (duplicate) await setAside(from, dataDir, id);
      else {
        if (await exists(target)) await setAside(target, dataDir, id);
        await move(from, target);
        moved.push(id);
      }
      log.warn?.({ module: id, edition, duplicate }, 'Ancienne copie d\'un module optionnel retirée de modules/');
    } catch (e) { log.warn?.({ module: id, code: e.code ?? 'ERROR' }, 'Module orphelin non déplacé'); }
  }
  return moved;
}
