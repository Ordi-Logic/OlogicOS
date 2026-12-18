import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile, readFile, rm, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UpdaterError } from './github.js';
import { baseEnv } from './strategies/platform.js';

const execRun = (bin, args) => promisify(execFile)(bin, args, { timeout: 15_000 });

export const WATCHDOG_SCRIPT = fileURLToPath(new URL('../../scripts/updater-watchdog.mjs', import.meta.url));
export const pendingFile = (stateDir) => path.join(stateDir, 'pending.json');
export const resultFile = (stateDir) => path.join(stateDir, 'result.json');
/** Windows : tant que ce fichier existe, `run.cmd` ne relance pas le serveur (bascule des dossiers en cours). */
export const holdFile = (stateDir) => path.join(stateDir, 'hold');

export async function writePending(stateDir, data) {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await writeFile(pendingFile(stateDir), JSON.stringify(data), { mode: 0o600 });
}
export async function readJson(file) { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; } }
export async function clearState(stateDir) { await rm(pendingFile(stateDir), { force: true }); await rm(resultFile(stateDir), { force: true }); }

/**
 * Comment lancer un chien de garde qui survivra au redémarrage. Sous systemd, `detached` ne suffit pas : avec le
 * KillMode par défaut (control-group), tout le cgroup du service est tué. À appeler AVANT la bascule.
 * @returns {Promise<'detached'|'systemd-run'>} lève WATCHDOG_UNAVAILABLE si aucun rollback ne serait possible.
 */
export async function watchdogStrategy({ env = process.env, restartMode = 'exit', run = execRun, readCgroup = () => readFile('/proc/self/cgroup', 'utf8') } = {}) {
  if (!env.INVOCATION_ID || restartMode === 'pm2') return 'detached';
  try { await run('systemd-run', ['--collect', '--quiet', '--wait', '--', process.execPath, '-e', '']); return 'systemd-run'; } catch { /* pas les droits, ou pas de systemd-run */ }
  try {
    const unit = /\/([^/\n]+\.service)\s*$/m.exec(await readCgroup())?.[1];
    if (unit) {
      const { stdout } = await run('systemctl', ['show', '--property=KillMode', '--value', unit]);
      if (['process', 'none'].includes(String(stdout).trim())) return 'detached';
    }
  } catch { /* traité comme incompatible */ }
  throw new UpdaterError('WATCHDOG_UNAVAILABLE');
}

/**
 * Lance le chien de garde hors de ce serveur (il survit à son arrêt et ne charge aucun code applicatif).
 * Il utilise le binaire Node courant et un script autonome copié dans le dossier d'état (indépendant de l'arbre basculé).
 */
export async function spawnWatchdog({ stateDir, script = WATCHDOG_SCRIPT, strategy = 'detached' }) {
  const copy = path.join(stateDir, 'watchdog.mjs');
  await writeFile(copy, await readFile(script), { mode: 0o700 });
  if (strategy === 'systemd-run') {
    await execRun('systemd-run', ['--collect', '--quiet', `--unit=ologicos-update-watchdog-${Date.now()}`, `--setenv=PATH=${process.env.PATH}`, '--', process.execPath, copy, pendingFile(stateDir)]);
    return null;
  }
  // cwd = dossier d'état : sinon le chien de garde hérite (et verrouille sous Windows) le dossier applicatif qu'il doit renommer.
  const child = spawn(process.execPath, [copy, pendingFile(stateDir)], { detached: true, stdio: 'ignore', windowsHide: true, cwd: stateDir, env: baseEnv() });
  child.unref();
  return child.pid;
}
