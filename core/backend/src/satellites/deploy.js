/**
 * Déploiement poussé d'un satellite depuis la console : hôte Linux (SSH fédéré) ou hôte Docker (fédération `docker`).
 * Le cœur reste agnostique (aucun module importé). Codes d'échec génériques : jamais de sortie brute, de jeton ni de secret.
 */
const REPO = 'Ordi-Logic/OlogicOS';
const SEMVER = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;
const MODES = new Set(['systemd', 'pm2', 'docker']);
const CONTAINER = 'ologicos-satellite';
import { shq, createDeployLog, DeployError } from '../deploy-common.js';
export { createDeployLog, DeployError };
const SERVICE_LOG = {
  systemd: 'journalctl -u ologicos-satellite -n 40 --no-pager 2>&1',
  pm2: 'pm2 logs ologicos-satellite --lines 40 --nostream 2>&1',
  docker: 'docker logs --tail 40 $(docker ps -aq --filter name=satellite | head -n 1) 2>&1',
};
/** Codes de sortie de `install.sh --convert-secondary` ; tout autre code (dont 24, retour arrière) : CONVERT_FAILED. */
const CONVERT_EXIT = { 20: 'WRONG_HOST', 21: 'INSTALL_NOT_FOUND', 22: 'NODE_TOO_OLD', 23: 'PORT_BUSY', 25: 'CONVERT_UNSUPPORTED' };
/** Dernières lignes du service installé (meilleur effort, expurgées par le journal) ; aucune erreur ne remonte. */
async function serviceLog(run, mode, jlog) {
  const cmd = SERVICE_LOG[mode]; if (!cmd) return;
  jlog.add('--- journal du service satellite ---\n');
  try { await run(`sh -c ${shq(`if [ "$(id -u)" = 0 ]; then ${cmd}; else sudo -n sh -c ${shq(cmd)}; fi`)}`, { timeoutMs: 20_000, maxBytes: 32 * 1024, onData: (t) => jlog.add(t) }); } catch { jlog.add('(journal du service indisponible)\n'); }
  jlog.flush();
}

export function createSatelliteDeployer({
  service, hub, bus = { emit() {} }, sshFederation, dockerFederation, connectors, version, emitProgress = () => {}, log = console,
  clock = () => new Date(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), enrollTimeoutMs = 120_000, installTimeoutMs = 600_000, secondaryInstallTimeoutMs = 1_200_000, imageOverride = () => '', heartbeatMs = 30_000, refOverride = () => '', defaultMaster = () => null,
}) {
  const running = new Set(); // une seule opération par cible
  const cleanVersion = () => { if (!SEMVER.test(String(version ?? ''))) throw new DeployError('MASTER_VERSION_UNKNOWN', 409); return String(version); };

  const targets = async () => {
    const ssh = (await sshFederation.list({})).filter((t) => t.osType === 'linux').map((t) => ({ kind: 'ssh', instanceId: t.sourceInstanceId, name: t.name, host: t.host, module: t.sourceModule }));
    const docker = (await dockerFederation.list()).map((t) => ({ kind: 'docker', instanceId: t.sourceInstanceId, name: t.name, host: t.host, module: t.sourceModule }));
    return [...ssh, ...docker];
  };

  /** Session SSH vers une cible Linux et contrôle des prérequis ; `needDocker` : Docker exigé. Renvoie l'exécuteur de commandes. */
  async function openSsh({ target, needDocker = false, step, log: jlog }) {
    let ssh;
    try { ssh = await sshFederation.resolve(target.instanceId); } catch { throw new DeployError('NOT_FOUND', 404); }
    const { config: _c, sourceModule: _m, sourceInstanceId: _i, name: _n, osType, ...conn } = ssh;
    if (osType !== 'linux') throw new DeployError('UNSUPPORTED_TARGET', 400);
    const run = async (cmd, opts) => {
      try { return await connectors.ssh.exec(conn, cmd, opts); } catch (e) { throw new DeployError(e?.code === 'AUTH' ? 'SSH_AUTH' : 'SSH_UNREACHABLE', 502); }
    };
    step('prerequisites', 10);
    const checkDocker = needDocker ? 'command -v docker >/dev/null 2>&1 || exit 13;' : '';
    const pre = await run(`sh -c ${shq(`[ "$(uname -s)" = Linux ] || exit 11; command -v curl >/dev/null 2>&1 || exit 12; ${checkDocker} [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null || exit 14; exit 0`)}`, { timeoutMs: 30_000 });
    jlog.add(`[prérequis exit ${pre.code}]\n`);
    if (pre.code === 14) throw new DeployError('SUDO_REQUIRED', 409);
    if (pre.code === 13) throw new DeployError('DOCKER_MISSING', 409);
    if (pre.code !== 0) throw new DeployError('PREREQUISITES_FAILED', 409);
    return run;
  }
  /** Script lancé sur la cible : `install.sh` du tag de la version du maître. Transmis sur stdin (jamais dans la ligne de commande de la session SSH). */
  const installer = (v, args) => `set -e\nT=$(mktemp -d)\ntrap 'rm -rf "$T"' EXIT\ncurl -fsSL ${shq(`https://raw.githubusercontent.com/${REPO}/v${v}/scripts/install.sh`)} -o "$T/install.sh"\nif [ "$(id -u)" = 0 ]; then bash "$T/install.sh" ${args}; else sudo -n bash "$T/install.sh" ${args}; fi\n`;

  async function deploySsh({ target, mode, secondary, masterUrl, fingerprint, name, enrollToken, step, log: jlog }) {
    const v = cleanVersion();
    const run = await openSsh({ target, needDocker: mode === 'docker', step, log: jlog });
    step('install', 30);
    const role = secondary ? 'secondary' : 'satellite';
    const args = [`--role ${role}`, `--mode ${mode}`, `--master-url ${shq(masterUrl)}`, fingerprint ? `--master-fingerprint ${shq(fingerprint)}` : '', `--enroll-token ${shq(enrollToken)}`, `--satellite-name ${shq(name)}`, `--version ${shq(`v${v}`)}`, '-y'].filter(Boolean).join(' ');
    jlog.add(`$ install.sh --role ${role} --mode ${mode} (v${v})\n`);
    const r = await run('bash -s', { timeoutMs: secondary ? secondaryInstallTimeoutMs : installTimeoutMs, stdin: installer(v, args), maxBytes: 64 * 1024, onData: (t) => jlog.add(t) });
    jlog.flush(); jlog.add(`[exit ${r.code}]\n`);
    // Échec (dont « installé mais non enrôlé ») : les dernières lignes du service disent pourquoi (unreachable, unauthorized, fingerprint_mismatch…).
    if (r.code !== 0) { await serviceLog(run, mode, jlog); throw new DeployError('INSTALL_FAILED', 502); }
  }

  async function deployDocker({ target, masterUrl, fingerprint, enrollToken, step, log: jlog }) {
    const v = cleanVersion();
    let t;
    try { t = await dockerFederation.resolve(target.instanceId); } catch { throw new DeployError('NOT_FOUND', 404); }
    const { name: _n, ...conn } = t;
    let d;
    try { d = connectors.docker.client(conn); await d.ping(); } catch { throw new DeployError('DOCKER_UNREACHABLE', 502); }
    step('prerequisites', 10);
    const existing = (await d.listContainers({ all: true }).catch(() => [])).some((c) => (c.Names ?? []).some((n) => n === `/${CONTAINER}`));
    if (existing) throw new DeployError('ALREADY_DEPLOYED', 409);
    // Réf. git à construire : le tag de la version du maître, sauf surcharge (maître exécuté depuis `main`, en avance sur sa release).
    const ref = /^[A-Za-z0-9._\-/]{1,100}$/.test(refOverride()) ? refOverride() : `v${v}`;
    const image = imageOverride() || `ologicos-satellite:${ref.replace(/[^A-Za-z0-9._-]/g, '-')}`;
    if (imageOverride()) { step('pull', 30); try { await d.pullImage(image); } catch { throw new DeployError('IMAGE_PULL_FAILED', 502); } }
    else {
      step('build', 30);
      // Message de vie : certaines étapes (npm ci, couches volumineuses) restent muettes plusieurs minutes.
      const t0 = Date.now();
      const alive = setInterval(() => jlog.add(`… construction en cours depuis ${Math.round((Date.now() - t0) / 60_000 * 10) / 10} min\n`), heartbeatMs); alive.unref?.();
      try { jlog.add(`build ${image} depuis ${REPO}@${ref}\n`); await d.buildImage({ remote: `https://github.com/${REPO}.git#${ref}`, tag: image, onProgress: (l) => jlog.add(`${l}\n`) }); }
      catch (e) { jlog.add(`erreur de construction : ${String(e?.code ?? 'ERROR')} ${String(e?.message ?? '').slice(0, 160)}\n`); throw new DeployError('IMAGE_BUILD_FAILED', 502); }
      finally { clearInterval(alive); }
    }
    step('install', 70);
    try {
      const env = ['OLOGICOS_ROLE=satellite', `OLOGICOS_MASTER_URL=${masterUrl}`, `OLOGICOS_ENROLL_TOKEN=${enrollToken}`, ...(fingerprint ? [`OLOGICOS_MASTER_FINGERPRINT=${fingerprint}`] : [])];
      const { id } = await d.createContainer({ name: CONTAINER, Image: image, Env: env, Healthcheck: { Test: ['NONE'] }, // l'agent n'écoute aucun port : sans cela le HEALTHCHECK de l'image le marque « unhealthy »
         HostConfig: { RestartPolicy: { Name: 'unless-stopped' }, Binds: ['ologicos_satellite_data:/data/ologicos'] } });
      await d.start(id);
      jlog.add(`conteneur ${CONTAINER} démarré (${image})\n`);
      return { d, id };
    } catch { throw new DeployError('INSTALL_FAILED', 502); }
  }

  /** Lance un déploiement : crée le satellite (licence/quota/jeton via le service), répond tout de suite, poursuit en tâche de fond. */
  async function start({ name, siteLabel, target, mode = 'systemd', secondary = false, masterUrl, fingerprint }) {
    if (!target || !['ssh', 'docker'].includes(target.kind) || typeof target.instanceId !== 'string') throw new DeployError('INVALID_TARGET', 400);
    if (target.kind === 'ssh' && !MODES.has(mode)) throw new DeployError('INVALID_MODE', 400);
    if (secondary && target.kind !== 'ssh') throw new DeployError('SECONDARY_SSH_ONLY', 400); // le conteneur poussé ne publie aucun port
    cleanVersion();
    const known = (await targets()).find((t) => t.kind === target.kind && t.instanceId === target.instanceId);
    if (!known) throw new DeployError('NOT_FOUND', 404);
    const key = `${target.kind}:${target.instanceId}`;
    if (running.has(key)) throw new DeployError('DEPLOY_IN_PROGRESS', 409);
    const { satellite, enrollToken } = await service.create({ name, siteLabel });
    const id = String(satellite._id);
    if (target.kind === 'docker') await service.touch(id, { dockerHostId: target.instanceId }).catch(() => {}); // lien utilisé par la mise à jour pilotée par le maître
    track({ id, name: satellite.name, keys: [key], target, known, failEvent: 'core.satellite.deploy_failed', doneEvent: 'core.satellite.deployed' }, async ({ step, jlog }) => {
      const ctx = { target, mode, secondary, masterUrl, fingerprint, name: satellite.name, enrollToken, step, log: jlog };
      const started = target.kind === 'ssh' ? await deploySsh(ctx) : await deployDocker(ctx);
      step('enroll', 90);
      const deadline = Date.now() + enrollTimeoutMs;
      while (!hub.isOnline(id)) {
        if (Date.now() > deadline) {
          // Conteneur démarré mais jamais enrôlé : ses dernières lignes (jetons expurgés) disent pourquoi il n'atteint pas le maître.
          if (started?.d) { try { const r = await started.d.logs(started.id, { tail: 40, timestamps: false }); jlog.add('--- journal du conteneur ---\n'); (r.lines ?? []).forEach((l) => jlog.add(`${l.text}\n`)); } catch { jlog.add('(journal du conteneur indisponible)\n'); } }
          throw new DeployError('ENROLL_TIMEOUT', 504);
        }
        await sleep(2000);
      }
    });
    return { satellite, deploymentId: id };
  }

  /** Exécute `work` en tâche de fond : verrous, journal, progression et état `deploy` du satellite. `action` : 'convert' pour une conversion. */
  function track({ id, name, keys, target, known, action, failEvent, doneEvent }, work) {
    keys.forEach((k) => running.add(k));
    const jlog = createDeployLog();
    let cur = { step: 'start', status: 'running', percent: 0, code: null };
    const base = { ...(action ? { action } : {}), kind: target.kind, target: known.name };
    const persist = () => service.touch(id, { deploy: { ...cur, ...base, at: clock(), log: jlog.snapshot() } }).catch(() => {});
    const ticker = setInterval(persist, 2000); ticker.unref?.(); // le journal avance pendant l'installation, sans changement d'étape
    const state = (step, percent, status = 'running', code = null) => {
      cur = { step, status, percent, code };
      persist();
      emitProgress({ satelliteId: id, name, step, status, percent, ...base, code, at: clock().toISOString?.() ?? clock() });
    };
    (async () => {
      try {
        state('start', 5);
        await work({ step: (s, p) => state(s, p), jlog });
        state('done', 100, 'completed');
        bus.emit({ type: doneEvent, severity: 'info', payload: { satelliteId: id, name, kind: target.kind } });
      } catch (e) {
        const code = e instanceof DeployError ? e.code : 'DEPLOY_FAILED';
        log.warn?.({ satelliteId: id, code }, action === 'convert' ? 'Conversion de satellite échouée' : 'Déploiement de satellite échoué');
        state('failed', 0, 'failed', code);
        bus.emit({ type: failEvent, severity: 'warning', payload: { satelliteId: id, name, code } });
      } finally { clearInterval(ticker); jlog.flush(); await persist(); keys.forEach((k) => running.delete(k)); }
    })();
  }

  /** Satellite convertible en maître secondaire, sinon erreur au code explicite. */
  async function convertible(id) {
    const v = cleanVersion();
    const s = await service.get(id);
    if (!s || s.status === 'revoked') throw new DeployError('NOT_FOUND', 404);
    if (s.masterCapable === true) throw new DeployError('ALREADY_CAPABLE', 409);
    if (!hub.isOnline(id)) throw new DeployError('SATELLITE_OFFLINE', 409);
    if (s.version !== v) throw new DeployError('VERSION_MISMATCH', 409);
    if (s.hostInfo?.platform && s.hostInfo.platform !== 'linux') throw new DeployError('CONVERT_UNSUPPORTED', 409);
    return s;
  }
  const convertArgs = (id, port) => `--convert-secondary --satellite-id ${shq(id)} --port ${port} -y`;

  /** Commande à lancer soi-même sur la machine (aucun secret : le satellite garde son jeton de session). */
  async function convertCommand(id, { port = 3000 } = {}) {
    await convertible(id);
    return { command: `curl -fsSLO https://raw.githubusercontent.com/${REPO}/v${cleanVersion()}/scripts/install.sh\nsudo bash install.sh ${convertArgs(id, port)}` };
  }

  /** Convertit sur place, par SSH, un satellite déjà installé : il devient désignable comme maître secondaire (la désignation reste une action séparée). */
  async function convert({ satelliteId, target, port = 3000 }) {
    if (target?.kind !== 'ssh' || typeof target.instanceId !== 'string') throw new DeployError('SECONDARY_SSH_ONLY', 400);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new DeployError('INVALID_PORT', 400);
    const s = await convertible(satelliteId); const id = String(s._id); const v = cleanVersion();
    const known = (await targets()).find((t) => t.kind === 'ssh' && t.instanceId === target.instanceId);
    if (!known) throw new DeployError('INVALID_TARGET', 404);
    const keys = [`ssh:${target.instanceId}`, `satellite:${id}`];
    if (keys.some((k) => running.has(k)) || s.lastUpdate?.status === 'running') throw new DeployError('DEPLOY_IN_PROGRESS', 409);
    track({ id, name: s.name, keys, target, known, action: 'convert', failEvent: 'core.satellite.convert_failed', doneEvent: 'core.satellite.converted' }, async ({ step, jlog }) => {
      const run = await openSsh({ target, step, log: jlog });
      step('convert', 30);
      jlog.add(`$ install.sh --convert-secondary (v${v})\n`);
      const r = await run('bash -s', { timeoutMs: secondaryInstallTimeoutMs, stdin: installer(v, convertArgs(id, port)), maxBytes: 64 * 1024, onData: (t) => jlog.add(t) });
      jlog.flush(); jlog.add(`[exit ${r.code}]\n`);
      if (r.code !== 0) throw new DeployError(CONVERT_EXIT[r.code] ?? 'CONVERT_FAILED', 502);
      step('reconnect', 90);
      const deadline = Date.now() + enrollTimeoutMs; // la capacité est annoncée par le heartbeat du nouveau processus
      while (!(hub.isOnline(id) && (await service.get(id))?.masterCapable === true)) {
        if (Date.now() > deadline) throw new DeployError('CONVERT_TIMEOUT', 504);
        await sleep(2000);
      }
    });
    return { deploymentId: id };
  }

  // Un satellite dont le déploiement a été jugé échoué (délai d'enrôlement dépassé, installeur en retard…) mais qui finit par se connecter : le déploiement est réputé réussi.
  bus.on?.('core.satellite.online', async (ev) => {
    const id = ev?.payload?.satelliteId; if (!id) return;
    const s = await service.get(id).catch(() => null);
    if (!s?.deploy || s.deploy.status !== 'failed' || s.deploy.action === 'convert') return; // conversion : un retour arrière reconnecte aussi le satellite
    const log = [...(s.deploy.log ?? []), '[le satellite s\'est finalement enrôlé : déploiement réussi]'].slice(-200);
    await service.touch(id, { deploy: { ...s.deploy, step: 'done', status: 'completed', percent: 100, code: null, at: clock(), log } }).catch(() => {});
  });

  return { targets, start, convert, convertCommand, defaultMaster };
}
