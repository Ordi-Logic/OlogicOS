import { readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listReleases, toRelease, UpdaterError, REPO_RE } from './github.js';
import { classify, isEligible, pickLatest, inWindow, isValidTag, clean } from './semver.js';
import { createHistory } from './history.js';
import { createState } from './state.js';
import { createBackup } from './backup.js';
import { writePending, readJson, clearState, pendingFile, resultFile, holdFile, spawnWatchdog, watchdogStrategy } from './watchdog.js';
import { isWin } from './strategies/platform.js';
import * as standalone from './strategies/standalone.js';
import { dockerAvailable, triggerWebhook } from './strategies/docker.js';

const DEFAULT_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const STEPS = { checking: 5, backing_up: 15, downloading: 35, building: 65, switching: 80, restarting: 90, completed: 100 };
const FAIL_STEPS = new Set(['failed', 'rolled_back']);

/**
 * Moteur de mise à jour (GitHub Releases). Dépendances injectées : settings (réglages à chaud), db, bus, integrations.
 * `emitProgress(payload)` diffuse `system.update.progress` (Socket.io, salle admin) ; `exit()` redémarre le processus.
 * Aucune valeur sensible (jeton, URL de webhook, environnement) n'est journalisée ni émise.
 */
export function createUpdater({
  settings, db = null, bus, integrations = null, log = console, config = {}, emitProgress = () => {}, emitAvailable = () => {},
  rootDir = config.updaterRootDir || DEFAULT_ROOT, githubBase, dispatcher, fetchImpl, exit = () => setTimeout(() => process.exit(0), 1500), timers = true, allowAnyHost = false,
  history = createHistory({ db }), state = createState({ db }), autoAllowed = () => true,
}) {
  rootDir = path.resolve(rootDir); // DEFAULT_ROOT finit par `/` ; utilisé aussi par le chien de garde (`${rootDir}.failed`)
  const mode = config.deploymentMode || 'standalone'; // docker | standalone | git
  const dirs = standalone.dirsFor(rootDir);
  const offlineSwap = isWin() || config.updaterOfflineSwap === true; // bascule faite par le chien de garde, serveur arrêté
  const healthUrl = config.updaterHealthUrl || `http://127.0.0.1:${config.port ?? 3000}/api/health`;
  let current = '0.0.0';
  let latest = null; let checkedAt = null; let lastError = null;
  let running = null; // { historyId, step, percent }
  let timer = null; let autoTimer = null; let pollTimer = null; let checking = null;
  const failed = new Set();

  const cfg = () => settings.get().updater;
  const readVersion = async () => { current = clean(JSON.parse(await readFile(path.join(rootDir, 'package.json'), 'utf8')).version) ?? '0.0.0'; return current; };

  const progress = async (historyId, step, message, extra = {}) => {
    const percent = extra.percent ?? STEPS[step] ?? running?.percent ?? 0;
    const p = { historyId, step, percent, message, from: running?.from ?? current, to: running?.to ?? null, status: extra.status ?? 'running' };
    if (running) running = { ...running, step, percent };
    if (historyId) await history.update(historyId, { step: FAIL_STEPS.has(step) || step === 'completed' ? undefined : step, line: message }).catch(() => {});
    emitProgress(p);
  };

  async function notifyAvailable(rel) {
    const last = await state.get('notifiedTag');
    if (last === rel.tagName) return;
    await state.set('notifiedTag', rel.tagName);
    bus?.emit({ type: 'system.update.available', severity: 'info', persist: true, payload: { current, latest: rel.version, tag: rel.tagName, kind: rel.kind } });
    emitAvailable({ current, latest: rel.version, tag: rel.tagName, kind: rel.kind });
    if (settings.get().notifications?.enabled && integrations) {
      const name = settings.get().general?.instanceName ?? 'OlogicOS';
      integrations.facadeFor('system').notify({ severity: rel.kind === 'major' ? 'warning' : 'info', title: `${name} — update ${rel.tagName}`, message: `OlogicOS ${current} → ${rel.version} (${rel.kind})\n${rel.htmlUrl ?? ''}` })
        .then((r) => { if (!r?.ok) log.warn?.({ code: r?.code }, 'Notification de mise à jour non envoyée'); }).catch(() => {});
    }
  }

  /** Vérification immédiate sur GitHub Releases (idempotente et partagée si déjà en cours). */
  function check() {
    checking ??= (async () => {
      const c = cfg();
      await readVersion();
      if (!c.enabled) { lastError = 'DISABLED'; return status(); }
      try {
        const rels = await listReleases({ repo: c.githubRepo, token: settings.getGithubToken?.(), base: githubBase, dispatcher });
        const best = pickLatest(rels, { channel: c.releaseChannel, current });
        latest = best ? toRelease(best.release, classify(current, best.version)) : null;
        lastError = null;
        if (latest) await notifyAvailable(latest);
      } catch (e) { lastError = e.code ?? 'UPSTREAM'; log.warn?.({ code: lastError }, 'Vérification des mises à jour en échec'); }
      checkedAt = new Date();
      // Appelé depuis un timer : une base indisponible ne doit pas devenir un rejet non géré (arrêt du processus).
      await state.set('last', { latest, checkedAt, lastError }).catch((e) => log.warn?.({ code: e.code ?? 'STATE_WRITE' }, 'État de la vérification non enregistré'));
      return status();
    })().finally(() => { checking = null; void maybeAuto(); });
    return checking;
  }

  function status() {
    const c = cfg();
    return {
      currentVersion: current, enabled: c.enabled, deploymentMode: mode, githubRepo: c.githubRepo,
      latest, updateAvailable: !!latest, checkedAt, lastError, running,
      dockerWebhook: mode === 'docker' ? dockerAvailable({ webhookUrl: config.updaterDockerWebhookUrl }).ok : null,
      autoEligible: !!latest && isEligible(c.updateMode, latest.kind),
    };
  }

  /** Lance la mise à jour (asynchrone) : retourne `{ historyId }` ou lève UpdaterError (UPDATE_IN_PROGRESS, NOT_FOUND…). */
  async function apply({ targetTag, mode: trigger = 'manual', actor = null } = {}) {
    const c = cfg();
    if (!c.enabled) throw new UpdaterError('DISABLED', 409);
    if (targetTag !== undefined && !isValidTag(targetTag)) throw new UpdaterError('TAG_INVALID', 400);
    await readVersion();
    if (running || !(await state.acquireLock())) throw new UpdaterError('UPDATE_IN_PROGRESS', 409);
    let historyId;
    try {
      // Revérification fraîche : le tag demandé doit être une release éligible du dépôt configuré.
      const rels = await listReleases({ repo: c.githubRepo, token: settings.getGithubToken?.(), base: githubBase, dispatcher });
      const wanted = targetTag ? rels.find((r) => r.tag_name === targetTag) : pickLatest(rels, { channel: c.releaseChannel, current })?.release;
      const okChannel = wanted && !wanted.draft && (c.releaseChannel === 'prerelease' || !wanted.prerelease);
      const kind = wanted ? classify(current, clean(wanted.tag_name) ?? wanted.tag_name) : null;
      if (!okChannel || !isValidTag(wanted.tag_name) || !kind) throw new UpdaterError('NOT_FOUND', 404);
      const rel = toRelease(wanted, kind);
      if (mode === 'docker' && !dockerAvailable({ webhookUrl: config.updaterDockerWebhookUrl }).ok) throw new UpdaterError('MANUAL_REQUIRED', 409);
      historyId = await history.start({ from: current, to: rel.version, mode: trigger, trigger: mode, actor });
      running = { historyId, step: 'checking', percent: 0, from: current, to: rel.version, tag: rel.tagName };
      void runPipeline({ rel, historyId, c }).catch((e) => finish(historyId, 'failed', e));
      return { historyId, tag: rel.tagName, version: rel.version };
    } catch (e) {
      if (!historyId) await state.releaseLock().catch(() => {});
      throw e;
    }
  }

  async function finish(historyId, st, err) {
    const code = err?.code ?? (err ? 'ERROR' : null);
    const tag = running?.tag; const to = running?.to;
    await history.update(historyId, { status: st, line: code ? `Échec : ${code}` : undefined }).catch(() => {});
    emitProgress({ historyId, step: st, percent: running?.percent ?? 0, status: st, message: code ?? '', from: running?.from ?? current, to: to ?? null });
    if (st === 'failed') {
      if (tag) failed.add(tag);
      bus?.emit({ type: 'system.update.failed', severity: 'error', persist: true, payload: { from: current, to, code } });
      log.error?.({ code }, 'Mise à jour en échec');
    }
    running = null;
    await state.releaseLock().catch(() => {});
  }

  async function runPipeline({ rel, historyId, c }) {
    const log1 = (m) => history.update(historyId, { line: m }).catch(() => {});
    await progress(historyId, 'checking', `Mise à jour ${current} → ${rel.version} (${mode})`);
    if (mode === 'docker') {
      await progress(historyId, 'restarting', 'Déclenchement du webhook de mise à jour du conteneur');
      await triggerWebhook({ webhookUrl: config.updaterDockerWebhookUrl, token: config.updaterDockerWebhookToken, payload: { tag: rel.tagName, version: rel.version, repo: c.githubRepo } });
      await log1('Webhook accepté : le conteneur sera recréé par l\'orchestrateur (aucun repli automatique en mode Docker)');
      await state.releaseLock();
      running = { ...running, waiting: true };
      setTimeout(() => { if (running?.waiting) { void finish(historyId, 'failed', new UpdaterError('RESTART_TIMEOUT')); } }, 10 * 60_000).unref?.();
      return;
    }
    await standalone.preflight({ rootDir, mode });
    // Vérifié avant toute bascule : pas de mise à jour si le rollback automatique ne pourrait pas s'exécuter.
    const strategy = await watchdogStrategy({ restartMode: config.updaterRestart });
    const { staging, previous, stateDir } = dirs;
    await rm(staging, { recursive: true, force: true });
    try {
      if (c.backupBeforeUpdate) {
        await progress(historyId, 'backing_up', 'Sauvegarde du code et de la configuration');
        const dir = await createBackup({ rootDir, db, tag: rel.tagName, log: log1 });
        await log1(`Sauvegarde : ${path.relative(rootDir, dir)}`);
      }
      await progress(historyId, 'downloading', mode === 'git' ? 'git fetch --tags + checkout' : 'Téléchargement de l\'archive de la release');
      if (mode === 'git') await standalone.checkoutTag({ rootDir, staging, tag: rel.tagName });
      else await downloadRelease({ rel, staging, log1 });
      await progress(historyId, 'building', 'npm ci && npm run build (staging)');
      await standalone.buildStaging({ staging, onLog: log1 });
      const built = await standalone.verifyStaging({ staging });
      if (clean(built) !== rel.version && clean(built) !== clean(rel.tagName)) await log1(`Avertissement : version du paquet (${built}) ≠ tag ${rel.tagName}`);
      await standalone.carryOver({ rootDir, staging });
    } catch (e) {
      await rm(staging, { recursive: true, force: true }).catch(() => {});
      await log1('Staging supprimé : l\'instance en cours est intacte');
      throw e;
    }
    await progress(historyId, 'switching', 'Bascule atomique du répertoire applicatif');
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    await clearState(stateDir);
    // Windows : le dossier en service ne peut pas être renommé par ce processus ; le chien de garde le fera, serveur arrêté.
    if (!offlineSwap) await standalone.swap({ rootDir, staging, previous });
    await writePending(stateDir, {
      ...(offlineSwap ? { offlineSwap: true, stagingDir: staging } : {}),
      from: current, to: rel.version, tag: rel.tagName, historyId, rootDir, previousDir: previous, healthUrl,
      ...(config.updaterHealthFile ? { healthFile: config.updaterHealthFile, expectVersion: rel.version } : {}), // satellite : pas de port, santé = reconnexion au maître
      restart: { mode: config.updaterRestart || 'exit', target: config.updaterRestartTarget || '' },
      startDelayMs: config.updaterStartDelayMs ?? 5000, timeoutMs: (config.updaterHealthTimeoutS ?? 30) * 1000, pid: null, switchedAt: new Date().toISOString(),
    });
    if (offlineSwap) {
      try {
        await writeFile(holdFile(stateDir), '', { mode: 0o600 });
        await spawnWatchdog({ stateDir, strategy });
      } catch (e) { // rien n'a été basculé : on libère le lanceur et l'instance en cours reste intacte
        await rm(holdFile(stateDir), { force: true }).catch(() => {});
        await rm(staging, { recursive: true, force: true }).catch(() => {});
        await clearState(stateDir);
        throw new UpdaterError('WATCHDOG_UNAVAILABLE');
      }
    } else try { await spawnWatchdog({ stateDir, strategy }); } catch (e) { await log1('Chien de garde non démarré : restauration manuelle requise en cas d\'échec'); log.error?.({ code: e.code }, 'Chien de garde non démarré'); }
    await progress(historyId, 'restarting', 'Redémarrage du service (surveillance /api/health pendant 30 s)');
    bus?.emit({ type: 'system.update.restarting', severity: 'info', persist: true, payload: { from: current, to: rel.version } });
    exit();
  }

  async function downloadRelease({ rel, staging, log1 }) {
    const { mkdtemp } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const tmp = await mkdtemp(path.join(tmpdir(), 'ologicos-upd-'));
    try {
      const token = settings.getGithubToken?.();
      const archiveAsset = rel.assets.find((a) => /\.tar\.gz$/i.test(a.name));
      const sumAsset = rel.assets.find((a) => /(\.sha256(sum)?|sha256sums?(\.txt)?)$/i.test(a.name));
      // Jamais d'installation non vérifiée : la release doit publier une archive .tar.gz ET sa somme SHA-256.
      if (!archiveAsset || !sumAsset) throw new UpdaterError('CHECKSUM_MISSING');
      const dest = path.join(tmp, 'release.tar.gz');
      const got = await standalone.downloadFile({ url: token ? archiveAsset.apiUrl : archiveAsset.url, dest, token, fetchImpl, allowAnyHost });
      const sumPath = path.join(tmp, 'sums');
      await standalone.downloadFile({ url: token ? sumAsset.apiUrl : sumAsset.url, dest: sumPath, token, fetchImpl, allowAnyHost });
      const expected = standalone.expectedChecksum(await readFile(sumPath, 'utf8'), archiveAsset.name);
      if (!expected || expected !== got.sha256) throw new UpdaterError('CHECKSUM_MISMATCH');
      await log1(`SHA-256 vérifié (${got.sha256.slice(0, 12)}…)`);
      await standalone.extractArchive({ archive: dest, dest: staging });
    } finally { await rm(tmp, { recursive: true, force: true }).catch(() => {}); }
  }

  /** Clôture d'une mise à jour après redémarrage (résultat du chien de garde, ou version atteinte en mode Docker). */
  async function finalize({ historyId, status: st, to }) {
    const row = historyId ? await history.get(historyId).catch(() => null) : null;
    if (historyId) await history.update(historyId, { status: st, step: st === 'completed' ? 'completed' : 'rolled_back', line: st === 'completed' ? `Version ${to ?? current} en service` : 'Échec du contrôle de santé : version précédente restaurée' }).catch(() => {});
    emitProgress({ historyId, step: st, percent: st === 'completed' ? 100 : 0, status: st, from: row?.from ?? null, to: row?.to ?? to ?? current, message: '' });
    bus?.emit({ type: st === 'completed' ? 'system.update.completed' : 'system.update.rolled_back', severity: st === 'completed' ? 'info' : 'error', persist: true, payload: { from: row?.from, to: row?.to ?? to } });
    if (st !== 'completed' && row?.to) failed.add(`v${row.to}`);
    await state.releaseLock().catch(() => {});
  }

  /** Au démarrage : finalise une mise à jour en cours (résultat du chien de garde) ou ferme les entrées orphelines. */
  async function init() {
    try { await initInner(); } catch (e) { log.warn?.({ code: e.code ?? 'INIT_FAILED' }, 'Initialisation du module de mise à jour dégradée'); }
    if (timers) schedule();
  }

  async function initInner() {
    await readVersion();
    await history.ensureIndexes().catch(() => {});
    const saved = await state.get('last').catch(() => null);
    if (saved) { latest = saved.latest ? { ...saved.latest } : null; checkedAt = saved.checkedAt ? new Date(saved.checkedAt) : null; lastError = saved.lastError ?? null; }
    if (latest && classify(current, latest.version) === null) latest = null; // déjà à jour
    const { stateDir } = dirs;
    const result = await readJson(resultFile(stateDir));
    const pending = await readJson(pendingFile(stateDir));
    if (result) {
      await finalize({ historyId: result.historyId ?? pending?.historyId, status: result.status === 'ok' ? 'completed' : 'rolled_back', to: pending?.to });
      await clearState(stateDir);
    } else if (pending) {
      await writePending(stateDir, { ...pending, pid: process.pid }).catch(() => {});
      let n = 0;
      pollTimer = setInterval(async () => {
        const r = await readJson(resultFile(stateDir));
        if (r || ++n > 60) {
          clearInterval(pollTimer); pollTimer = null;
          if (r) { await finalize({ historyId: r.historyId ?? pending.historyId, status: r.status === 'ok' ? 'completed' : 'rolled_back', to: pending.to }); await clearState(stateDir); }
        }
      }, 2000);
      pollTimer.unref?.();
    } else {
      // Mode Docker / crash : une entrée restée « running » est terminée si la version cible est atteinte.
      for (const h of await history.list({ limit: 5 })) {
        if (h.status !== 'running') continue;
        await finalize({ historyId: h.id, status: clean(h.to) === current ? 'completed' : 'failed', to: h.to });
      }
    }
  }

  async function maybeAuto() {
    const c = cfg();
    // Mises à jour automatiques : fonctionnalité de licence `auto-updater` (le mode manuel reste toujours disponible).
    if (!c.enabled || c.updateMode === 'manual' || !latest || running || !autoAllowed()) return;
    if (failed.has(latest.tagName) || !isEligible(c.updateMode, classify(current, clean(latest.tagName)))) return;
    if (mode === 'docker' && !dockerAvailable({ webhookUrl: config.updaterDockerWebhookUrl }).ok) return;
    if (!inWindow(c.maintenanceWindow, new Date(), settings.get().general?.timezone || 'UTC')) return;
    try { await apply({ targetTag: latest.tagName, mode: 'auto' }); } catch (e) { if (e.code !== 'UPDATE_IN_PROGRESS') { failed.add(latest.tagName); log.warn?.({ code: e.code }, 'Mise à jour automatique non lancée'); } }
  }

  function schedule() {
    clearTimeout(timer); clearInterval(autoTimer);
    const c = cfg();
    if (!c.enabled) return;
    const every = c.checkIntervalHours * 3_600_000;
    const loop = () => { timer = setTimeout(async () => { await check(); loop(); }, every); timer.unref?.(); };
    timer = setTimeout(async () => { await check(); loop(); }, 30_000 + Math.floor(Math.random() * 30_000)); timer.unref?.();
    autoTimer = setInterval(() => { void maybeAuto(); }, 10 * 60_000); autoTimer.unref?.();
  }

  const off = settings.onChange?.((_s, before, changed) => { if (changed?.includes('updater')) { schedule(); if (before.updater.githubRepo !== cfg().githubRepo) { latest = null; } } });

  return {
    init, check, status, apply, history: (q) => history.list(q), maybeAuto, currentVersion: () => current, mode, isBusy: () => !!running,
    stop() { clearTimeout(timer); clearInterval(autoTimer); clearInterval(pollTimer); off?.(); },
  };
}
export { UpdaterError, REPO_RE };
