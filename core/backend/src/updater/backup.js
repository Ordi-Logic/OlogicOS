import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile, readdir, rm, chmod } from 'node:fs/promises';
import path from 'node:path';
import { tarBin, execOpts } from './strategies/platform.js';

const run = promisify(execFile);
/** Collections de configuration sauvegardées (secrets déjà chiffrés AES-256-GCM : le dump n'expose aucun clair). */
export const BACKUP_COLLECTIONS = ['system_settings', 'module_instances', 'module_definitions', 'users', 'system_integrations', 'api_keys', 'user_desktops'];
const KEEP = 5;

/**
 * Sauvegarde de sécurité avant mise à jour : `tar.gz` du code (sans node_modules, backups, dist) et dump JSON léger
 * des collections de configuration. Retourne le dossier créé. Le mode des fichiers est 0600 (le dump contient des hachages).
 */
export async function createBackup({ rootDir, db, tag, withDb = true, log = () => {} }) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(rootDir, 'backups', 'updates', `${stamp}_${String(tag).replace(/[^\w.-]/g, '_')}`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const archive = path.join(dir, 'code.tar.gz');
  await run(tarBin(), ['-czf', archive, '--exclude=./node_modules', '--exclude=./backups', '--exclude=./data', '--exclude=./core/frontend/node_modules', '--exclude=./.git', '-C', rootDir, '.'], execOpts({ timeout: 10 * 60_000, maxBuffer: 1 << 20 }));
  await chmod(archive, 0o600);
  log('archive du code créée');
  if (withDb && db) {
    const out = {};
    for (const name of BACKUP_COLLECTIONS) {
      try { out[name] = await db.collection(name).find({}).limit(50_000).toArray(); } catch { out[name] = []; }
    }
    const f = path.join(dir, 'mongo-config.json');
    await writeFile(f, JSON.stringify(out), { mode: 0o600 });
    log(`dump MongoDB léger : ${Object.values(out).reduce((n, a) => n + a.length, 0)} documents`);
  }
  await prune(path.join(rootDir, 'backups', 'updates'));
  return dir;
}

async function prune(base) {
  const all = (await readdir(base)).sort();
  for (const d of all.slice(0, Math.max(0, all.length - KEEP))) await rm(path.join(base, d), { recursive: true, force: true });
}
