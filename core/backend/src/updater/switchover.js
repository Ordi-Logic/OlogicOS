import { mkdir, rm, writeFile } from 'node:fs/promises';
import { UpdaterError } from './github.js';
import { writePending, readJson, clearState, pendingFile, resultFile, holdFile, spawnWatchdog } from './watchdog.js';
import { swap } from './strategies/standalone.js';

/**
 * Bascule vers un staging vérifié, puis chien de garde (retour arrière si le nouveau code n'est pas sain). Commune aux mises à jour
 * du cœur (`pending.kind: 'core'`) et aux lots de modules (`'modules'`). L'appelant redémarre ensuite le processus.
 * @param {object} o `pending` : champs propres à l'appelant (historyId, from, to, lock…), relus au redémarrage par `resumePending`.
 */
export async function switchover({ rootDir, dirs, strategy, offlineSwap, config, healthUrl, pending, onLog = () => {}, log = console }) {
  const { staging, previous, stateDir } = dirs;
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await clearState(stateDir);
  // Windows : le dossier en service ne peut pas être renommé par ce processus ; le chien de garde le fera, serveur arrêté.
  if (!offlineSwap) await swap({ rootDir, staging, previous });
  await writePending(stateDir, {
    ...(offlineSwap ? { offlineSwap: true, stagingDir: staging } : {}),
    ...pending, rootDir, previousDir: previous, healthUrl,
    ...(config.updaterHealthFile ? { healthFile: config.updaterHealthFile, expectVersion: pending.to } : {}), // satellite : pas de port, santé = reconnexion au maître
    restart: { mode: config.updaterRestart || 'exit', target: config.updaterRestartTarget || '' },
    startDelayMs: config.updaterStartDelayMs ?? 5000, timeoutMs: (config.updaterHealthTimeoutS ?? 30) * 1000, pid: null, oldPid: process.pid, switchedAt: new Date().toISOString(),
  });
  if (offlineSwap) {
    try {
      await writeFile(holdFile(stateDir), '', { mode: 0o600 });
      await spawnWatchdog({ stateDir, strategy });
    } catch { // rien n'a été basculé : on libère le lanceur et l'instance en cours reste intacte
      await rm(holdFile(stateDir), { force: true }).catch(() => {});
      await rm(staging, { recursive: true, force: true }).catch(() => {});
      await clearState(stateDir);
      throw new UpdaterError('WATCHDOG_UNAVAILABLE');
    }
    return;
  }
  try { await spawnWatchdog({ stateDir, strategy }); } catch (e) {
    await onLog('Chien de garde non démarré : restauration manuelle requise en cas d\'échec');
    log.error?.({ code: e.code }, 'Chien de garde non démarré');
  }
}

/**
 * Au démarrage : reprend la bascule en cours si elle est du type `kind`. `onResult({ ok, result, pending, historyId })` est appelé une fois,
 * tout de suite si le chien de garde a déjà conclu, sinon dès que son résultat paraît (sondage 2 s, 2 min au plus).
 * @returns {Promise<'none'|'foreign'|'done'|'polling'>} `foreign` : bascule d'un autre type, à ne pas toucher (ni son verrou).
 */
export async function resumePending({ stateDir, kind, onResult, setTimer = () => {}, everyMs = 2000 }) {
  const pending = await readJson(pendingFile(stateDir));
  const conclude = async (result) => {
    await onResult({ ok: result.status === 'ok', result, pending, historyId: result.historyId ?? pending?.historyId });
    await clearState(stateDir);
  };
  if (pending && (pending.kind ?? 'core') !== kind) return 'foreign'; // sans `kind` : écrit par une version antérieure (cœur)
  const result = await readJson(resultFile(stateDir));
  if (!pending && result && kind !== 'core') return 'foreign';
  if (result) { await conclude(result); return 'done'; }
  if (!pending) return 'none';
  await writePending(stateDir, { ...pending, pid: process.pid }).catch(() => {}); // cible du SIGTERM si le chien de garde revient en arrière
  let n = 0;
  const timer = setInterval(async () => {
    const r = await readJson(resultFile(stateDir));
    if (!r && ++n <= 60) return;
    clearInterval(timer); setTimer(null);
    if (r) await conclude(r);
  }, everyMs);
  timer.unref?.();
  setTimer(timer);
  return 'polling';
}
