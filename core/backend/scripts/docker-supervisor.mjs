// Superviseur du conteneur OlogicOS (PID 1), autonome (Node natif). Lance le build de modules actif (`/srv/ologicos/builds/<n>`) s'il a été fait pour
// CETTE image, sinon l'application de l'image. Après un lot de modules, sonde la santé du nouveau build et revient au précédent en cas d'échec.
// Toute autre fin du serveur termine le conteneur avec le même code : la politique de redémarrage de Docker garde la main.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const image = process.env.OLOGICOS_IMAGE_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const base = process.env.OLOGICOS_BUILDS_DIR || '/srv/ologicos';
const activeFile = path.join(base, 'active.json');
const pendingFile = path.join(base, 'state', 'pending.json');
const resultFile = path.join(base, 'state', 'result.json');
const POLL_MS = Number(process.env.OLOGICOS_SUPERVISOR_POLL_MS) || 2000;
const log = (m) => console.log(JSON.stringify({ level: 30, time: Date.now(), name: 'supervisor', msg: m }));
const readJson = async (f) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function writeJson(file, data) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(`${file}.tmp`, JSON.stringify(data), { mode: 0o600 }); await rename(`${file}.tmp`, file); }

const imageId = (await readFile(path.join(image, '.image-id'), 'utf8').catch(() => '')).trim();
const buildDir = (n) => path.join(base, 'builds', n);
const validBuild = (n) => typeof n === 'string' && /^\d{1,20}$/.test(n) && existsSync(path.join(buildDir(n), 'core/backend/src/server.js'));

/** Application à lancer : build actif de cette image, sinon l'image elle-même. */
async function currentRoot() {
  const a = await readJson(activeFile);
  return a && a.imageId === imageId && validBuild(a.build) ? buildDir(a.build) : image;
}

let child = null; let stopping = null;
function start(root) {
  log(root === image ? 'Démarrage depuis l\'image' : `Démarrage du build ${path.basename(root)}`);
  child = spawn(process.execPath, [path.join(root, 'core/backend/src/server.js')], { cwd: root, stdio: 'inherit', env: { ...process.env, OLOGICOS_SUPERVISED: '1', OLOGICOS_IMAGE_ID: imageId, OLOGICOS_BUILDS_DIR: base } });
  const c = child;
  c.exited = new Promise((r) => { c.once('exit', (code, signal) => r({ code, signal })); c.once('error', () => r({ code: 1, signal: null })); });
  return c;
}
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { stopping = s; child?.kill(s); });

async function healthy(p) {
  if (p.healthFile) { const h = await readJson(p.healthFile); return h?.connected === true && (p.oldPid === undefined || h.pid !== p.oldPid) && h.version === p.expectVersion && Date.now() - Date.parse(h.at) < 20_000; }
  try { const r = await fetch(p.healthUrl, { signal: AbortSignal.timeout(3000) }); return r.ok && ['ok', 'standby'].includes((await r.json())?.status); } catch { return false; }
}

/** Surveille un build tout juste activé. true = sain ; false = arrêté ou jamais sain dans le délai. */
async function watch(c, p) {
  const end = Date.now() + (Number(p.timeoutMs) || 60_000);
  let gone = false; void c.exited.then(() => { gone = true; });
  while (Date.now() < end && !gone && !stopping) { await sleep(POLL_MS); if (!gone && await healthy(p)) return true; }
  return false;
}

async function stopChild(c) {
  c.kill('SIGTERM');
  const t = setTimeout(() => c.kill('SIGKILL'), 10_000);
  await c.exited; clearTimeout(t);
}

// Nouvelle image : les builds faits pour l'ancienne sont inutilisables (code du cœur différent). Le serveur relancera un lot de réparation.
{
  const a = await readJson(activeFile);
  if (a && a.imageId !== imageId) {
    log('Image différente : anciens builds de modules supprimés');
    await rm(activeFile, { force: true }).catch(() => {});
    for (const d of await readdir(path.join(base, 'builds')).catch(() => [])) if (/^\d{1,20}$/.test(d)) await rm(buildDir(d), { recursive: true, force: true }).catch(() => {});
    await rm(pendingFile, { force: true }).catch(() => {}); await rm(resultFile, { force: true }).catch(() => {});
  }
}

for (;;) {
  const pending = await readJson(pendingFile);
  const fresh = pending?.kind === 'modules' && pending.imageId === imageId && !(await readJson(resultFile));
  const c = start(await currentRoot());
  if (fresh) {
    const ok = await watch(c, pending);
    if (stopping) { const r = await c.exited; process.exit(r.code ?? 0); } // arrêt demandé pendant la surveillance : elle reprendra au prochain démarrage
    if (ok) { await writeJson(resultFile, { status: 'ok', at: new Date().toISOString(), historyId: pending.historyId }); log('Nouveau build sain'); } else {
      log('Nouveau build défaillant : retour au précédent');
      await stopChild(c);
      if (validBuild(pending.previousBuild)) await writeJson(activeFile, { build: pending.previousBuild, imageId }); else await rm(activeFile, { force: true });
      await writeJson(resultFile, { status: 'rolled_back', reason: 'HEALTHCHECK_FAILED', at: new Date().toISOString(), historyId: pending.historyId });
      if (pending.build !== pending.previousBuild && validBuild(pending.build)) await rm(buildDir(pending.build), { recursive: true, force: true }).catch(() => {});
      continue;
    }
  }
  const { code, signal } = await c.exited;
  // Un lot vient d'être activé (le serveur s'est arrêté exprès) : on relance ici, sans dépendre de la politique de redémarrage du conteneur.
  const next = await readJson(pendingFile);
  if (!stopping && code === 0 && next?.kind === 'modules' && !(await readJson(resultFile))) continue;
  process.exit(code ?? (signal === 'SIGTERM' ? 143 : 1));
}
