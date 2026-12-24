// Chien de garde de mise à jour OlogicOS : autonome (Node natif uniquement), lancé détaché avant le redémarrage.
// Sonde /api/health ; si le nouveau code ne devient pas sain dans le délai imparti, restaure la version précédente.
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const run = promisify(execFile);
const pendingPath = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = async (f) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return null; } };

const p = await readJson(pendingPath);
if (!p) process.exit(2);
const resultPath = path.join(path.dirname(pendingPath), 'result.json');
const holdPath = path.join(path.dirname(pendingPath), 'hold');
const setHold = () => writeFile(holdPath, '', { mode: 0o600 });
const clearHold = () => rm(holdPath, { force: true });
// Windows : un dossier occupé (serveur, cmd.exe) ne se renomme pas ; on réessaie jusqu'à l'arrêt du processus.
async function renameRetry(from, to, waitMs) {
  const end = Date.now() + waitMs;
  for (;;) {
    try { return await rename(from, to); } catch (e) {
      if (!['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(e.code) || Date.now() > end) throw e;
      await sleep(500);
    }
  }
}
const write = (r) => writeFile(resultPath, JSON.stringify({ ...r, at: new Date().toISOString(), historyId: p.historyId }), { mode: 0o600 });

async function healthy() {
  if (p.healthFile) { // satellite : « connecté au maître, en version attendue, écrit il y a moins de 20 s » par le NOUVEAU processus (un lot de modules ne change pas la version)
    const h = await readJson(p.healthFile);
    return h?.connected === true && (p.oldPid === undefined || h.pid !== p.oldPid) && h.version === p.expectVersion && Date.now() - Date.parse(h.at) < 20_000;
  }
  try {
    const res = await fetch(p.healthUrl, { signal: AbortSignal.timeout(3000) });
    return res.ok && ['ok', 'standby'].includes((await res.json())?.status);
  } catch { return false; }
}

async function restart() {
  try {
    if (p.restart?.mode === 'systemd' && /^[\w@.-]+\.service$/.test(p.restart.target ?? '')) await run('systemctl', ['restart', p.restart.target], { timeout: 60_000 });
    else if (p.restart?.mode === 'pm2' && /^[\w.-]{1,60}$/.test(p.restart.target ?? '')) await run('pm2', ['restart', p.restart.target], { timeout: 60_000 });
    // mode « exit » : le superviseur (systemd Restart=always, PM2, Docker) relance le processus tout seul.
  } catch { /* le superviseur prendra le relais */ }
}

// Bascule hors ligne (Windows) : le serveur s'arrête (`run.cmd` est en pause grâce au fichier `hold`), puis on échange les dossiers.
if (p.offlineSwap) {
  try {
    await rm(p.previousDir, { recursive: true, force: true });
    await renameRetry(p.rootDir, p.previousDir, 90_000);
    try { await renameRetry(p.stagingDir, p.rootDir, 15_000); } catch (e) { await renameRetry(p.previousDir, p.rootDir, 15_000); throw e; }
  } catch {
    await write({ status: 'failed', reason: 'SWAP_FAILED' });
    await clearHold();
    process.exit(1);
  }
  await clearHold();
}

await sleep(p.startDelayMs ?? 5000);
const deadline = Date.now() + (p.timeoutMs ?? 30_000);
while (Date.now() < deadline) {
  if (await healthy()) { await write({ status: 'ok' }); process.exit(0); }
  await sleep(2000);
}

// Échec : arrêt du nouveau processus s'il tourne encore, puis restauration de l'arbre précédent.
if (p.offlineSwap) await setHold().catch(() => {}); // `run.cmd` ne relance rien tant que les dossiers ne sont pas restaurés
try { const cur = await readJson(pendingPath); if (cur?.pid) process.kill(cur.pid, 'SIGTERM'); } catch { /* déjà arrêté */ }
try {
  const failed = `${p.rootDir}.failed`;
  await rm(failed, { recursive: true, force: true });
  const wait = p.offlineSwap ? 60_000 : 0;
  await renameRetry(p.rootDir, failed, wait);
  await renameRetry(p.previousDir, p.rootDir, wait);
  await restart();
  await write({ status: 'rolled_back', reason: 'HEALTHCHECK_FAILED' });
  await clearHold();
  process.exit(0);
} catch (e) {
  await write({ status: 'rollback_failed', reason: String(e.code ?? 'ERROR') });
  await clearHold();
  process.exit(1);
}
