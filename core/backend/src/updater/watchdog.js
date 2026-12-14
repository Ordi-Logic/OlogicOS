import { spawn } from 'node:child_process';
import { writeFile, readFile, rm, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const WATCHDOG_SCRIPT = fileURLToPath(new URL('../../scripts/updater-watchdog.mjs', import.meta.url));
export const pendingFile = (stateDir) => path.join(stateDir, 'pending.json');
export const resultFile = (stateDir) => path.join(stateDir, 'result.json');

export async function writePending(stateDir, data) {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await writeFile(pendingFile(stateDir), JSON.stringify(data), { mode: 0o600 });
}
export async function readJson(file) { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; } }
export async function clearState(stateDir) { await rm(pendingFile(stateDir), { force: true }); await rm(resultFile(stateDir), { force: true }); }

/**
 * Lance le chien de garde dans un processus DÉTACHÉ (il survit à l'arrêt de ce serveur et ne charge aucun code applicatif).
 * Il utilise le binaire Node courant et un script autonome copié dans le dossier d'état (indépendant de l'arbre basculé).
 */
export async function spawnWatchdog({ stateDir, script = WATCHDOG_SCRIPT }) {
  const copy = path.join(stateDir, 'watchdog.mjs');
  await writeFile(copy, await readFile(script), { mode: 0o700 });
  const child = spawn(process.execPath, [copy, pendingFile(stateDir)], { detached: true, stdio: 'ignore', env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  child.unref();
  return child.pid;
}
