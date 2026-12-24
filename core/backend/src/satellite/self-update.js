import { existsSync, writeFileSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createUpdater, UpdaterError, REPO_RE } from '../updater/index.js';
import { createHistory } from '../updater/history.js';
import { createState } from '../updater/state.js';
import { isValidTag } from '../updater/semver.js';
import { createModuleCatalog } from '../modules-catalog/service.js';
import { createSource, resolveRepos } from '../modules-catalog/source.js';

const DEFAULT_REPO = 'Ordi-Logic/OlogicOS';
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const HEALTH_EVERY_MS = 5000;

/** Fichier lu par le chien de garde : « connecté au maître, en version X, il y a moins de 20 s ». Le satellite n'a aucun port HTTP à sonder. */
export const healthFile = (dataDir) => path.join(dataDir, 'health.json');

/**
 * Mise à jour du satellite, pilotée par le maître mais exécutée localement : MÊME moteur que le cœur (`updater/`), sans base de données.
 * Le dépôt de release vient de l'ENVIRONNEMENT du satellite (jamais du maître) : le maître ne choisit qu'un tag parmi les releases
 * officielles, dont l'archive est vérifiée par SHA-256 ; en cas d'échec du contrôle de santé (reconnexion au maître), retour arrière.
 * Docker : webhook uniquement (UPDATER_DOCKER_WEBHOOK_URL), comme le cœur.
 */
export function createSelfUpdater({ dataDir, env = process.env, log = console, send = () => {}, version, rootDir = ROOT, options = {}, isLinked = () => true, frontend = false }) {
  const repo = REPO_RE.test(env.OLOGICOS_SATELLITE_UPDATE_REPO ?? '') ? env.OLOGICOS_SATELLITE_UPDATE_REPO : DEFAULT_REPO;
  let channel = 'stable';
  const settings = {
    get: () => ({ updater: { enabled: true, githubRepo: repo, releaseChannel: channel, updateMode: 'manual', backupBeforeUpdate: false }, general: {}, notifications: { enabled: false } }),
    getGithubToken: () => env.OLOGICOS_GITHUB_TOKEN || undefined, // jeton local au site (dépôt privé), jamais reçu du maître
    onChange: () => () => {},
  };
  let last = null; // dernier état, renvoyé au maître à chaque (re)connexion : un redémarrage de mise à jour coupe le lien
  const report = (p) => { last = { step: String(p.step ?? ''), status: String(p.status ?? 'running'), percent: Number(p.percent) || 0, to: p.to ? String(p.to).slice(0, 40) : null, code: p.message ? String(p.message).slice(0, 60) : null, at: new Date().toISOString() }; send('updateStatus', last); };
  const mode = ['docker', 'standalone', 'git'].includes(env.DEPLOYMENT_MODE) ? env.DEPLOYMENT_MODE : (existsSync('/.dockerenv') ? 'docker' : existsSync(path.join(rootDir, '.git')) ? 'git' : 'standalone');
  const state = createState({}); // verrou commun aux mises à jour et aux lots de modules
  const config = {
      deploymentMode: mode, updaterRootDir: rootDir,
      updaterRestart: ['exit', 'systemd', 'pm2'].includes(env.UPDATER_RESTART) ? env.UPDATER_RESTART : 'exit', updaterRestartTarget: env.UPDATER_RESTART_TARGET ?? '',
      updaterDockerWebhookUrl: env.UPDATER_DOCKER_WEBHOOK_URL ?? '', updaterDockerWebhookToken: env.UPDATER_DOCKER_WEBHOOK_TOKEN ?? '',
      updaterHealthTimeoutS: Number(env.UPDATER_HEALTH_TIMEOUT_S) > 0 ? Number(env.UPDATER_HEALTH_TIMEOUT_S) : 90, // reconnexion au maître : plus long qu'un /api/health local
      updaterHealthFile: healthFile(dataDir),
      supervised: env.OLOGICOS_SUPERVISED === '1', imageId: env.OLOGICOS_IMAGE_ID ?? '', buildsDir: env.OLOGICOS_BUILDS_DIR || '/srv/ologicos',
  };
  // Modules synchronisés par le maître : même moteur de lot, sans interface à compiler (sauf maître secondaire) ; dépôts choisis par l'environnement du satellite.
  let lastBatch = null;
  const catalog = createModuleCatalog({
    dataDir, state, log, config, rootDir, frontend, timers: false, history: createHistory({}),
    source: createSource({ repos: resolveRepos(env), getToken: () => env.OLOGICOS_GITHUB_TOKEN || null }),
    emitProgress: (p) => { if (p.status !== 'running') { lastBatch = { status: p.status, code: p.status === 'failed' ? p.message : null }; void announce(); } },
    ...(options.catalog ?? {}),
  });
  /** Annonce au maître le résultat du dernier lot (une fois), puis la liste des modules présents. */
  async function announce() {
    if (!isLinked()) return;
    if (lastBatch) { send('modulesResult', lastBatch); lastBatch = null; }
    try { send('modulesState', { version, busy: catalog.isBusy(), modules: Object.fromEntries([...await catalog.installed()].map(([id, m]) => [id, m.tree])) }); } catch (e) { log.warn?.({ code: e.code }, 'Liste des modules non envoyée'); }
  }
  const { catalog: _c, ...updaterOptions } = options;
  const updater = createUpdater({
    settings, bus: { emit() {} }, log, rootDir, timers: false, history: createHistory({}), state, emitProgress: report, config, getModules: () => catalog,
    ...updaterOptions,
  });

  let timer = null;
  return {
    mode,
    enabled: env.OLOGICOS_SATELLITE_SELF_UPDATE !== 'false',
    /** À appeler au démarrage : finalise une mise à jour en cours (résultat du chien de garde). */
    init: async () => { await updater.init(); await catalog.init(); },
    catalog, announce,
    /** Demande du maître : aligner les modules (désactivable comme les mises à jour, OLOGICOS_SATELLITE_SELF_UPDATE=false). */
    async syncModules(msg) { if (!this.enabled) throw new UpdaterError('DISABLED', 409); return catalog.applyRemote(msg); },
    /** Écrit l'état de santé lu par le chien de garde (atomique) ; appelé périodiquement. */
    startHealth(isConnected) {
      const write = () => { try { const f = healthFile(dataDir); const tmp = `${f}.tmp`; writeFileSync(tmp, JSON.stringify({ connected: isConnected(), version, pid: process.pid, at: new Date().toISOString() }), { mode: 0o600 }); renameSync(tmp, f); } catch { /* disque plein : le chien de garde restaurera */ } };
      write(); timer = setInterval(write, HEALTH_EVERY_MS); timer.unref?.();
    },
    resend: () => { if (last) send('updateStatus', last); },
    /** Demande du maître : monter vers `tag` (release officielle strictement plus récente que la version courante). */
    async apply(tag) {
      if (!this.enabled) throw new UpdaterError('DISABLED', 409);
      if (!isValidTag(tag)) throw new UpdaterError('TAG_INVALID', 400);
      channel = tag.includes('-') ? 'prerelease' : 'stable';
      return updater.apply({ targetTag: tag, mode: 'manual', actor: 'master' });
    },
    stop() { clearInterval(timer); updater.stop(); catalog.stop(); },
  };
}
