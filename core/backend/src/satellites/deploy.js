/**
 * Déploiement poussé d'un satellite depuis la console : hôte Linux (SSH fédéré) ou hôte Docker (fédération `docker`).
 * Le cœur reste agnostique (aucun module importé). Codes d'échec génériques : jamais de sortie brute, de jeton ni de secret.
 */
const REPO = 'Ordi-Logic/OlogicOS';
const SEMVER = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;
const MODES = new Set(['systemd', 'pm2', 'docker']);
const CONTAINER = 'ologicos-satellite';
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\r/g;
const SECRET = /(olenr_|olsat_|secretref:)[A-Za-z0-9._:-]+|(--enroll-token|OLOGICOS_ENROLL_TOKEN[=:]?)\s*'?[^\s']+'?/gi;
const MAX_LINES = 200; const MAX_LINE = 300;
/** Journal borné d'un déploiement : lignes sans séquences ANSI, jetons expurgés (jamais de secret persisté ni affiché). */
export function createDeployLog() {
  const lines = []; let partial = '';
  const push = (l) => { const t = l.replace(ANSI, '').replace(SECRET, '[expurgé]').trimEnd().slice(0, MAX_LINE); if (t) { lines.push(t); if (lines.length > MAX_LINES) lines.shift(); } };
  return {
    add(text) { const parts = (partial + String(text ?? '')).split('\n'); partial = parts.pop() ?? ''; parts.forEach(push); },
    flush() { if (partial) { push(partial); partial = ''; } },
    snapshot() { return [...lines, ...(partial ? [partial.replace(ANSI, '').replace(SECRET, '[expurgé]').slice(0, MAX_LINE)] : [])]; },
  };
}

const SERVICE_LOG = {
  systemd: 'journalctl -u ologicos-satellite -n 40 --no-pager 2>&1',
  pm2: 'pm2 logs ologicos-satellite --lines 40 --nostream 2>&1',
  docker: 'docker logs --tail 40 $(docker ps -aq --filter name=satellite | head -n 1) 2>&1',
};
/** Dernières lignes du service installé (meilleur effort, expurgées par le journal) ; aucune erreur ne remonte. */
async function serviceLog(run, mode, jlog) {
  const cmd = SERVICE_LOG[mode]; if (!cmd) return;
  jlog.add('--- journal du service satellite ---\n');
  try { await run(`sh -c ${shq(`if [ "$(id -u)" = 0 ]; then ${cmd}; else sudo -n sh -c ${shq(cmd)}; fi`)}`, { timeoutMs: 20_000, maxBytes: 32 * 1024, onData: (t) => jlog.add(t) }); } catch { jlog.add('(journal du service indisponible)\n'); }
  jlog.flush();
}

export class DeployError extends Error {
  constructor(code, statusCode = 502) { super(code); this.code = code; this.statusCode = statusCode; }
}

export function createSatelliteDeployer({
  service, hub, bus = { emit() {} }, sshFederation, dockerFederation, connectors, version, emitProgress = () => {}, log = console,
  clock = () => new Date(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), enrollTimeoutMs = 120_000, installTimeoutMs = 600_000, imageOverride = () => '', heartbeatMs = 30_000, refOverride = () => '', defaultMaster = () => null,
}) {
  const running = new Set(); // une seule opération par cible
  const cleanVersion = () => { if (!SEMVER.test(String(version ?? ''))) throw new DeployError('MASTER_VERSION_UNKNOWN', 409); return String(version); };

  const targets = async () => {
    const ssh = (await sshFederation.list({})).filter((t) => t.osType === 'linux').map((t) => ({ kind: 'ssh', instanceId: t.sourceInstanceId, name: t.name, host: t.host, module: t.sourceModule }));
    const docker = (await dockerFederation.list()).map((t) => ({ kind: 'docker', instanceId: t.sourceInstanceId, name: t.name, host: t.host, module: t.sourceModule }));
    return [...ssh, ...docker];
  };

  async function deploySsh({ target, mode, masterUrl, fingerprint, name, enrollToken, step, log: jlog }) {
    const v = cleanVersion();
    let ssh;
    try { ssh = await sshFederation.resolve(target.instanceId); } catch { throw new DeployError('NOT_FOUND', 404); }
    const { config: _c, sourceModule: _m, sourceInstanceId: _i, name: _n, osType, ...conn } = ssh;
    if (osType !== 'linux') throw new DeployError('UNSUPPORTED_TARGET', 400);
    const run = async (cmd, opts) => {
      try { return await connectors.ssh.exec(conn, cmd, opts); } catch (e) { throw new DeployError(e?.code === 'AUTH' ? 'SSH_AUTH' : 'SSH_UNREACHABLE', 502); }
    };
    step('prerequisites', 10);
    const needDocker = mode === 'docker' ? 'command -v docker >/dev/null 2>&1 || exit 13;' : '';
    const pre = await run(`sh -c ${shq(`[ "$(uname -s)" = Linux ] || exit 11; command -v curl >/dev/null 2>&1 || exit 12; ${needDocker} [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null || exit 14; exit 0`)}`, { timeoutMs: 30_000 });
    jlog.add(`[prérequis exit ${pre.code}]\n`);
    if (pre.code === 14) throw new DeployError('SUDO_REQUIRED', 409);
    if (pre.code === 13) throw new DeployError('DOCKER_MISSING', 409);
    if (pre.code !== 0) throw new DeployError('PREREQUISITES_FAILED', 409);
    step('install', 30);
    const url = `https://raw.githubusercontent.com/${REPO}/v${v}/scripts/install.sh`;
    const args = ['--role satellite', `--mode ${mode}`, `--master-url ${shq(masterUrl)}`, fingerprint ? `--master-fingerprint ${shq(fingerprint)}` : '', `--enroll-token ${shq(enrollToken)}`, `--satellite-name ${shq(name)}`, `--version ${shq(`v${v}`)}`, '-y'].filter(Boolean).join(' ');
    // Script transmis sur stdin (jamais dans la ligne de commande de la session SSH) ; sortie jamais relayée.
    const script = `set -e\nT=$(mktemp -d)\ntrap 'rm -rf "$T"' EXIT\ncurl -fsSL ${shq(url)} -o "$T/install.sh"\nif [ "$(id -u)" = 0 ]; then bash "$T/install.sh" ${args}; else sudo -n bash "$T/install.sh" ${args}; fi\n`;
    jlog.add(`$ install.sh --role satellite --mode ${mode} (v${v})\n`);
    const r = await run('bash -s', { timeoutMs: installTimeoutMs, stdin: script, maxBytes: 64 * 1024, onData: (t) => jlog.add(t) });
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
  async function start({ name, siteLabel, target, mode = 'systemd', masterUrl, fingerprint }) {
    if (!target || !['ssh', 'docker'].includes(target.kind) || typeof target.instanceId !== 'string') throw new DeployError('INVALID_TARGET', 400);
    if (target.kind === 'ssh' && !MODES.has(mode)) throw new DeployError('INVALID_MODE', 400);
    cleanVersion();
    const known = (await targets()).find((t) => t.kind === target.kind && t.instanceId === target.instanceId);
    if (!known) throw new DeployError('NOT_FOUND', 404);
    const key = `${target.kind}:${target.instanceId}`;
    if (running.has(key)) throw new DeployError('DEPLOY_IN_PROGRESS', 409);
    const { satellite, enrollToken } = await service.create({ name, siteLabel });
    const id = String(satellite._id);
    if (target.kind === 'docker') await service.touch(id, { dockerHostId: target.instanceId }).catch(() => {}); // lien utilisé par la mise à jour pilotée par le maître
    running.add(key);
    const jlog = createDeployLog();
    let cur = { step: 'start', status: 'running', percent: 0, code: null };
    const persist = () => service.touch(id, { deploy: { ...cur, kind: target.kind, target: known.name, at: clock(), log: jlog.snapshot() } }).catch(() => {});
    const ticker = setInterval(persist, 2000); ticker.unref?.(); // le journal avance pendant l'installation, sans changement d'étape
    const state = (step, percent, status = 'running', code = null) => {
      cur = { step, status, percent, code };
      persist();
      emitProgress({ satelliteId: id, name: satellite.name, step, status, percent, kind: target.kind, target: known.name, code, at: clock().toISOString?.() ?? clock() });
    };
    const step = (s, p) => state(s, p);
    (async () => {
      try {
        state('start', 5);
        const ctx = { target, mode, masterUrl, fingerprint, name: satellite.name, enrollToken, step, log: jlog };
        const started = target.kind === 'ssh' ? await deploySsh(ctx) : await deployDocker(ctx);
        state('enroll', 90);
        const deadline = Date.now() + enrollTimeoutMs;
        while (!hub.isOnline(id)) {
          if (Date.now() > deadline) {
            // Conteneur démarré mais jamais enrôlé : ses dernières lignes (jetons expurgés) disent pourquoi il n'atteint pas le maître.
            if (started?.d) { try { const r = await started.d.logs(started.id, { tail: 40, timestamps: false }); jlog.add('--- journal du conteneur ---\n'); (r.lines ?? []).forEach((l) => jlog.add(`${l.text}\n`)); } catch { jlog.add('(journal du conteneur indisponible)\n'); } }
            throw new DeployError('ENROLL_TIMEOUT', 504);
          }
          await sleep(2000);
        }
        state('done', 100, 'completed');
        bus.emit({ type: 'core.satellite.deployed', severity: 'info', payload: { satelliteId: id, name: satellite.name, kind: target.kind } });
      } catch (e) {
        const code = e instanceof DeployError ? e.code : 'DEPLOY_FAILED';
        log.warn?.({ satelliteId: id, code }, 'Déploiement de satellite échoué');
        state('failed', 0, 'failed', code);
        bus.emit({ type: 'core.satellite.deploy_failed', severity: 'warning', payload: { satelliteId: id, name: satellite.name, code } });
      } finally { clearInterval(ticker); jlog.flush(); await persist(); running.delete(key); }
    })();
    return { satellite, deploymentId: id };
  }

  // Un satellite dont le déploiement a été jugé échoué (délai d'enrôlement dépassé, installeur en retard…) mais qui finit par se connecter : le déploiement est réputé réussi.
  bus.on?.('core.satellite.online', async (ev) => {
    const id = ev?.payload?.satelliteId; if (!id) return;
    const s = await service.get(id).catch(() => null);
    if (!s?.deploy || s.deploy.status !== 'failed') return;
    const log = [...(s.deploy.log ?? []), '[le satellite s\'est finalement enrôlé : déploiement réussi]'].slice(-200);
    await service.touch(id, { deploy: { ...s.deploy, step: 'done', status: 'completed', percent: 100, code: null, at: clock(), log } }).catch(() => {});
  });

  return { targets, start, defaultMaster };
}
