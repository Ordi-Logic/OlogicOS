/**
 * Mise à jour d'un satellite Docker PILOTÉE PAR LE MAÎTRE (repli quand le satellite répond `MANUAL_REQUIRED`, faute de webhook).
 * Le satellite n'a aucun accès Docker : le maître remplace son conteneur via l'hôte Docker déclaré (fédération `docker`,
 * secrets lus côté backend uniquement), comme le déploiement poussé (`deploy.js`).
 *
 * Séquence : image construite/téléchargée AVANT de toucher à l'ancien conteneur → copie de sa configuration (`inspect`) →
 * arrêt + renommage en `<nom>-prev` → création/démarrage du nouveau, MÊME volume (jeton de session conservé, pas de ré-enrôlement)
 * → attente de la reconnexion en version cible → suppression de l'ancien. Échec à n'importe quelle étape après l'arrêt : retour arrière.
 * Codes d'échec génériques ; jamais de sortie brute, de jeton ni de variable d'environnement dans les journaux, événements ou erreurs.
 */
import { clean } from '../updater/semver.js';

const REPO = 'Ordi-Logic/OlogicOS';
const SEMVER = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;
const DEFAULT_NAME = 'ologicos-satellite';
const COMPOSE_PROJECT = 'ologicos-satellite';
const PREV_SUFFIX = '-prev';
const DROP_ENV = /^OLOGICOS_ENROLL_TOKEN=/; // jeton d'enrôlement à usage unique : jamais recopié dans le nouveau conteneur

export class MasterUpdateError extends Error {
  constructor(code, statusCode = 502) { super(code); this.code = code; this.statusCode = statusCode; }
}

/** Retrouve le conteneur du satellite parmi ceux de l'hôte (nom par défaut ou projet compose), sans jamais en deviner un autre. */
export function findSatelliteContainers(list) {
  return (list ?? []).filter((c) => (c.Names ?? []).some((n) => n === `/${DEFAULT_NAME}`)
    || (c.Labels?.['com.docker.compose.project'] === COMPOSE_PROJECT && c.Labels?.['com.docker.compose.service'] === 'satellite'));
}

/** Spécification de création du nouveau conteneur : copie de l'ancien (env, volumes, réseau, politique de redémarrage), image remplacée. */
export function cloneSpec(info, { image, name }) {
  const cfg = info.Config ?? {};
  return {
    name, Image: image,
    Env: (cfg.Env ?? []).filter((e) => !DROP_ENV.test(e)),
    Labels: cfg.Labels ?? {},
    ...(cfg.Healthcheck ? { Healthcheck: cfg.Healthcheck } : {}),
    HostConfig: info.HostConfig ?? {},
  };
}

export function createSatelliteMasterUpdater({
  service, hub, dockerFederation, connectors, bus = { emit() {} }, log = console, clock = () => new Date(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), reconnectTimeoutMs = 120_000, pollMs = 2000,
  imageOverride = () => '', refOverride = () => '',
}) {
  const running = new Set();

  /** Satellite éligible : lien vers une instance Docker déclarée sur le maître. */
  async function eligible(satellite) {
    if (!satellite?.dockerHostId) return false;
    return (await dockerFederation.list()).some((t) => t.sourceInstanceId === satellite.dockerHostId);
  }

  async function run(id, satellite, version, step) {
    let d;
    try { d = connectors.docker.client(await dockerFederation.resolve(satellite.dockerHostId).then(({ name: _n, ...c }) => c)); await d.ping(); }
    catch { throw new MasterUpdateError('DOCKER_UNREACHABLE', 502); }

    step('prerequisites', 10);
    const all = await d.listContainers({ all: true }).catch(() => { throw new MasterUpdateError('DOCKER_UNREACHABLE', 502); });
    const found = findSatelliteContainers(all);
    if (found.length === 0) throw new MasterUpdateError('CONTAINER_NOT_FOUND', 404);
    if (found.length > 1) throw new MasterUpdateError('AMBIGUOUS_CONTAINER', 409);
    const info = await d.inspect(found[0].Id).catch(() => { throw new MasterUpdateError('DOCKER_UNREACHABLE', 502); });
    if (!(info.Config?.Env ?? []).includes('OLOGICOS_ROLE=satellite')) throw new MasterUpdateError('NOT_A_SATELLITE', 409);
    const name = String(info.Name ?? '').replace(/^\//, '');
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(name)) throw new MasterUpdateError('CONTAINER_NOT_FOUND', 404);
    const prev = `${name}${PREV_SUFFIX}`;
    if (all.some((c) => (c.Names ?? []).includes(`/${prev}`))) throw new MasterUpdateError('PREVIOUS_LEFTOVER', 409);

    // 1. Image prête AVANT de toucher à l'ancien conteneur : un échec de build/pull ne coûte aucune interruption.
    const override = imageOverride();
    const ref = /^[A-Za-z0-9._\-/]{1,100}$/.test(refOverride()) ? refOverride() : `v${version}`;
    const image = override || `ologicos-satellite:${ref.replace(/[^A-Za-z0-9._-]/g, '-')}`;
    if (override) { step('pull', 20); try { await d.pullImage(image); } catch { throw new MasterUpdateError('IMAGE_PULL_FAILED', 502); } }
    else { step('build', 20); try { await d.buildImage({ remote: `https://github.com/${REPO}.git#${ref}`, tag: image }); } catch { throw new MasterUpdateError('IMAGE_BUILD_FAILED', 502); } }

    // 2. Remplacement : l'ancien est conservé (arrêté, renommé) jusqu'à confirmation.
    step('replace', 60);
    const spec = cloneSpec(info, { image, name });
    let created = null;
    let swapped = false;
    const rollback = async () => {
      try {
        if (created) await d.remove(created, { force: true }).catch(() => {});
        if (swapped) { await d.rename(info.Id, name); await d.start(info.Id); }
        else await d.start(info.Id); // arrêté mais pas encore renommé
        return true;
      } catch { return false; }
    };
    try {
      await d.stop(info.Id);
      await d.rename(info.Id, prev); swapped = true;
      ({ id: created } = await d.createContainer(spec));
      await d.start(created);
    } catch {
      const ok = await rollback();
      throw Object.assign(new MasterUpdateError(ok ? 'REPLACE_FAILED' : 'ROLLBACK_FAILED', 502), { rolledBack: ok });
    }

    // 3. Le satellite doit se reconnecter au maître en version cible, sinon retour arrière.
    step('reconnect', 80);
    const deadline = clock().getTime() + reconnectTimeoutMs;
    for (;;) {
      if (hub.isOnline(id)) {
        const s = await service.get(id).catch(() => null);
        if (s && clean(s.version) === clean(version)) break;
      }
      if (clock().getTime() > deadline) {
        const ok = await rollback();
        throw Object.assign(new MasterUpdateError(ok ? 'RECONNECT_TIMEOUT' : 'ROLLBACK_FAILED', 504), { rolledBack: ok });
      }
      await sleep(pollMs);
    }

    // 4. Succès : l'ancien conteneur n'a plus d'utilité (son volume est partagé avec le nouveau : on ne supprime pas les volumes).
    step('cleanup', 95);
    await d.remove(info.Id, { force: true, removeVolumes: false }).catch(() => log.warn?.({ satelliteId: id }, 'Ancien conteneur de satellite non supprimé'));
  }

  /** Lance la mise à jour en tâche de fond ; répond tout de suite. `tag` = `v<semver>` (la version du maître, jamais un autre choix libre). */
  async function start(satelliteId, tag) {
    const id = String(satelliteId);
    const version = String(tag ?? '').replace(/^v/, '');
    if (!SEMVER.test(version)) throw new MasterUpdateError('TAG_INVALID', 400);
    const satellite = await service.get(id);
    if (!satellite || satellite.status === 'revoked') throw new MasterUpdateError('NOT_FOUND', 404);
    if (!(await eligible(satellite))) throw new MasterUpdateError('MANUAL_REQUIRED', 409);
    if (running.has(id)) throw new MasterUpdateError('UPDATE_IN_PROGRESS', 409);
    running.add(id);
    const to = version;
    const write = (step, percent, status = 'running', code = null) => {
      bus.transient?.[status === 'running' ? 'hold' : 'release'](`sat:${id}`);
      return service.touch(id, { lastUpdate: { step, status, percent, to, code, at: clock() } }).catch(() => {});
    };
    write('start', 5);
    (async () => {
      try {
        await run(id, satellite, version, (s, p) => { void write(s, p); });
        await write('done', 100, 'completed');
        bus.emit({ type: 'core.satellite.updated', severity: 'info', payload: { satelliteId: id, name: satellite.name, to, status: 'completed', code: null, via: 'master' } });
      } catch (e) {
        const code = e instanceof MasterUpdateError ? e.code : 'UPDATE_FAILED';
        const status = e?.rolledBack ? 'rolled_back' : 'failed';
        log.warn?.({ satelliteId: id, code }, 'Mise à jour de satellite pilotée par le maître échouée');
        await write('failed', 0, status, code);
        bus.emit({ type: 'core.satellite.update_failed', severity: 'warning', payload: { satelliteId: id, name: satellite.name, to, status, code, via: 'master' } });
      } finally { running.delete(id); }
    })();
    return { accepted: true, tag: `v${version}`, via: 'master' };
  }

  return { start, eligible, isRunning: (id) => running.has(String(id)) };
}
