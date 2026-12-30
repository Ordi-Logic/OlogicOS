import { createHash } from 'node:crypto';
import { cp, rm } from 'node:fs/promises';
import path from 'node:path';
import semver from 'semver';
import { UpdaterError } from '../updater/github.js';
import { createHistory } from '../updater/history.js';
import { switchover, resumePending } from '../updater/switchover.js';
import { watchdogStrategy, readJson, pendingFile } from '../updater/watchdog.js';
import * as standalone from '../updater/strategies/standalone.js';
import { dockerDirs, dockerPreflight, activateBuild } from '../updater/strategies/docker-build.js';
import { isWin } from '../updater/strategies/platform.js';
import { readProductVersion } from '../satellite/version.js';
import { ROOT_DIR } from '../bootstrap/paths.js';
import { createSource, rootOf, EDITIONS } from './source.js';
import { readLock, writeLock, nextLock, normalizeLock } from './lock.js';
import { scanModules, readBuildMarker, assertCleanCheckout, checkBackend, hasSubmoduleCheckout } from './inventory.js';
import { LEGACY_MODULES } from './legacy.js';
import { relocateOrphans } from './relocate.js';
import { mergeCatalog, buildPlan, isClustered, coreOk, hasUpdate } from './plan.js';

const STEPS = { checking: 5, downloading: 15, building: 30, verifying: 75, switching: 85, restarting: 90, completed: 100 };
const REPAIR_DELAY_MS = 20_000;
const CONFIRM_WAITS = 15; // 15 × 20 s : au-delà du délai du chien de garde

/** Détail d'une erreur système (« rename « a » vers « b » ») pour le journal des lots ; chemins relatifs au dossier qui contient l'application. */
export function systemErrorDetail(err, rootDir) {
  if (typeof err?.syscall !== 'string' || typeof err.path !== 'string') return null;
  const show = (p) => {
    const rel = path.relative(path.dirname(rootDir), p);
    return (rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : p).replace(/\p{Cc}/gu, ' ').slice(0, 250);
  };
  return `Opération refusée : ${err.syscall} « ${show(err.path)} »${typeof err.dest === 'string' ? ` vers « ${show(err.dest)} »` : ''}`;
}

/**
 * Catalogue de modules : installe, met à jour et retire des modules optionnels par lot. Un lot suit le pipeline des mises à jour du cœur
 * (copie en staging → npm → build → vérifications → bascule → chien de garde avec retour arrière) et partage son verrou (`state`).
 * `frontend: false` = satellite (dépendances de production, aucun build). Aucune sortie brute ni valeur sensible n'est émise.
 */
export function createModuleCatalog({
  dataDir, state, db = null, bus = { emit() {} }, log = console, config = {}, registry = null, listInstances = async () => [], emitProgress = () => {},
  rootDir = config.updaterRootDir || ROOT_DIR, source = createSource(), history = createHistory({ db, collection: 'system_modules_history' }),
  exit = () => setTimeout(() => process.exit(0), 1500), frontend = true, timers = true, onApplied = () => {},
  // Des comptes existaient-ils à ce démarrage ? Absent = pas d'adoption des modules livrés jusqu'en 0.22 (satellite, tests).
  hasUsers = null, legacy = LEGACY_MODULES,
}) {
  rootDir = path.resolve(rootDir);
  const mode = config.deploymentMode || 'standalone';
  const docker = mode === 'docker';
  const offlineSwap = !docker && (isWin() || config.updaterOfflineSwap === true);
  const base = config.buildsDir || '/srv/ologicos';
  const stateDir = docker ? dockerDirs(base).stateDir : standalone.dirsFor(rootDir).stateDir;
  const healthUrl = config.updaterHealthUrl || `http://127.0.0.1:${config.port ?? 3000}/api/health`;
  const coreVersion = () => readProductVersion(rootDir) ?? '0.0.0';
  let running = null; let scan = null; let pollTimer = null; let repairTimer = null; let waits = 0;
  const repairLater = (ms) => { if (!timers) return; clearTimeout(repairTimer); repairTimer = setTimeout(() => { void maybeRepair(); }, ms); repairTimer.unref?.(); };

  const installed = () => (scan ??= scanModules(rootDir).catch((e) => { scan = null; throw e; })); // le code en service ne change pas sans redémarrage
  const say = (line) => (running?.historyId ? history.update(running.historyId, { line }).catch(() => {}) : undefined);
  async function progress(step, message) {
    running = { ...running, step, percent: STEPS[step] };
    await history.update(running.historyId, { step, line: message }).catch(() => {});
    emitProgress({ historyId: running.historyId, step, percent: STEPS[step], status: 'running', message });
  }

  async function snapshot({ refresh = false } = {}) {
    const [disk, editions, instances, lock] = await Promise.all([installed(), source.read({ refresh }), listInstances(), readLock(dataDir)]);
    return { editions, instances, lock, disk, rows: mergeCatalog({ installed: disk, editions, instances, coreVersion: coreVersion(), lock, registry }) };
  }

  /** Raison globale qui interdit tout lot sur cette installation (null = possible). */
  async function globalBlock({ lock }) {
    if (hasSubmoduleCheckout(rootDir)) return 'DEV_SUBMODULES';
    try {
      if (docker) await dockerPreflight({ base, supervised: config.supervised });
      else {
        if (mode === 'git') await assertCleanCheckout({ rootDir, lock });
        await standalone.preflight({ rootDir, mode });
      }
    } catch (e) { return e.code ?? 'ERROR'; }
    return null;
  }

  async function list(opts) {
    const s = await snapshot(opts);
    return {
      coreVersion: coreVersion(), deploymentMode: mode, blocked: await globalBlock(s), running: status().running,
      editions: s.editions.map(({ modules: _m, ...e }) => e), modules: s.rows,
    };
  }

  /** Aperçu d'un lot : actions, blocages, SHA de chaque édition concernée (à renvoyer à `apply` dans `expect`). */
  async function plan(batch, { refresh = false } = {}) {
    const s = await snapshot({ refresh });
    const actions = buildPlan({ batch, rows: s.rows });
    const blocked = await globalBlock(s);
    const expect = Object.fromEntries(actions.filter((a) => a.sha && a.action !== 'remove').map((a) => [a.edition, a.sha]));
    return { actions, blocked, expect, restart: true, ok: !blocked && actions.every((a) => !a.blocks.length) };
  }

  const status = () => ({ running: running ? { historyId: running.historyId, step: running.step, percent: running.percent } : null });

  /** Lance un lot (asynchrone) : retourne `{ historyId }` ou lève UpdaterError. Le plan est recalculé : seul ce que l'appelant a vu est appliqué (`expect`). */
  async function apply(batch, { actor = null, expect = null } = {}) {
    const p = await plan(batch);
    if (p.blocked) throw new UpdaterError(p.blocked, 409);
    const bad = p.actions.find((a) => a.blocks.length);
    if (bad) throw Object.assign(new UpdaterError(bad.blocks[0], bad.blocks[0] === 'NOT_FOUND' ? 404 : 409), { moduleId: bad.id, instances: bad.blockInstances?.[bad.blocks[0]] });
    if (expect && Object.entries(p.expect).some(([e, sha]) => expect[e] !== sha)) throw new UpdaterError('PLAN_STALE', 409);
    return start({
      put: p.actions.filter((a) => a.action !== 'remove').map((a) => ({ id: a.id, edition: a.edition, version: a.to, sha: a.sha, tree: a.tree })),
      remove: p.actions.filter((a) => a.action === 'remove').map((a) => a.id),
    }, { actor, trigger: 'manual' });
  }

  /** Démarre un lot déjà résolu : `put` = [{ id, edition, version, sha, tree }], `remove` = ids. */
  async function start({ put = [], remove = [] }, { actor = null, trigger = 'manual', adopting = false } = {}) {
    if (running || !(await state.acquireLock())) throw new UpdaterError('UPDATE_IN_PROGRESS', 409);
    let historyId;
    try {
      const v = coreVersion();
      historyId = await history.start({ from: v, to: v, mode: trigger, trigger: mode, actor, batch: { put: put.map(({ id, version }) => ({ id, version })), remove } });
      running = { historyId, step: 'checking', percent: 0, adopting: adopting && put.length ? put.map((m) => m.id) : null };
      void pipeline({ put, remove, adopting }).catch((e) => fail(e));
      return { historyId };
    } catch (e) { running = null; await state.releaseLock().catch(() => {}); throw e; }
  }

  /** Satellite : lot demandé par le maître. Les SHA doivent appartenir à `main` des dépôts configurés ICI ; jamais un module du cœur ni une copie locale. */
  async function applyRemote({ put = [], remove = [] } = {}) {
    if (!Array.isArray(put) || !Array.isArray(remove) || put.length + remove.length === 0 || put.length + remove.length > 200) throw new UpdaterError('BAD_REQUEST', 400);
    const disk = await installed();
    const mods = put.map((m) => ({ id: String(m?.id), edition: String(m?.edition), version: String(m?.version), sha: String(m?.sha), tree: String(m?.tree) }));
    if ([...mods.map((m) => m.id), ...remove].some((id) => typeof id !== 'string' || !/^[a-z][a-z0-9-]{1,31}$/.test(id)) || mods.some((m) => !/^[0-9a-f]{40}$/.test(m.tree) || !EDITIONS.includes(m.edition))) throw new UpdaterError('BAD_REQUEST', 400);
    if (mods.some((m) => disk.has(m.id) && disk.get(m.id).edition !== m.edition) || remove.some((id) => disk.get(id)?.edition === 'core')) throw new UpdaterError('MODULE_REQUIRED', 409);
    const blocked = await globalBlock({ lock: await readLock(dataDir) });
    if (blocked) throw new UpdaterError(blocked, 409);
    for (const k of new Set(mods.map((m) => `${m.edition}@${m.sha}`))) await source.assertOnMain(...k.split('@'));
    return start({ put: mods, remove: remove.filter((id) => disk.has(id)) }, { actor: 'master', trigger: 'sync' });
  }

  async function fail(err) {
    const code = err?.code && /^[A-Z_]{2,40}$/.test(err.code) ? err.code : 'ERROR';
    const id = running?.historyId; const moduleId = err?.moduleId; const percent = running?.percent ?? 0; const adopting = running?.adopting;
    const detail = systemErrorDetail(err, rootDir);
    if (detail) await history.update(id, { line: detail }).catch(() => {}); // avant « Échec : CODE », que l'interface lit en dernière ligne
    await history.update(id, { status: 'failed', line: `${moduleId ? `Module ${moduleId} en cause — ` : ''}Échec : ${code}` }).catch(() => {});
    running = null;
    await state.releaseLock().catch(() => {});
    log.error?.({ code }, 'Lot de modules en échec');
    bus.emit({ type: 'system.modules.failed', severity: 'error', persist: true, payload: { code, historyId: id, ...(moduleId ? { moduleId } : {}) } });
    emitProgress({ historyId: id, step: 'failed', percent, status: 'failed', message: code, ...(moduleId ? { moduleId } : {}) });
    // Modules d'avant la 0.23 non restaurés : à installer depuis le Catalogue.
    if (adopting) bus.emit({ type: 'system.modules.repair_needed', severity: 'warning', persist: true, payload: { code, missing: adopting } });
  }

  async function pipeline({ put, remove, adopting }) {
    await progress('checking', `Lot de modules : ${put.length} à installer ou mettre à jour, ${remove.length} à retirer`);
    if (docker) await dockerPreflight({ base, supervised: config.supervised }); else await standalone.preflight({ rootDir, mode });
    const strategy = docker ? null : await watchdogStrategy({ restartMode: config.updaterRestart }); // pas de lot si le retour arrière est impossible
    const dirs = docker ? dockerDirs(base) : standalone.dirsFor(rootDir);
    const { staging } = dirs;
    await rm(staging, { recursive: true, force: true });
    const lock = nextLock(await readLock(dataDir), { put, remove });
    if (adopting) lock.adoption = 'done'; // écrit seulement si le lot réussit
    try {
      await progress('downloading', 'Copie de l\'application et téléchargement des modules');
      await standalone.copyApp({ rootDir, staging });
      await placeModules({ staging, put });
      const disk = await installed();
      for (const id of remove) { const m = disk.get(id); if (m && m.edition !== 'core') await rm(path.join(staging, rootOf(m.edition), id), { recursive: true, force: true }); }
      await progress('building', frontend ? 'npm install && npm run build (staging)' : 'npm install (staging)');
      await standalone.buildStaging({ staging, relock: true, frontend, onLog: say });
      await progress('verifying', 'Vérification du staging et chargement des modules');
      await standalone.verifyStaging({ staging, frontend });
      for (const m of put) {
        try { await checkBackend({ staging, ...m }); } catch (e) { await say(`Module ${m.id} : chargement impossible`); throw e; }
      }
      await assertNoInstances(remove); // une instance a pu être créée pendant la compilation
      await standalone.carryOver({ rootDir, staging, exclude: remove });
    } catch (e) {
      await rm(staging, { recursive: true, force: true }).catch(() => {});
      await say('Staging supprimé : l\'instance en cours est intacte');
      throw e;
    }
    await progress('switching', 'Bascule');
    const v = coreVersion();
    const pending = { kind: 'modules', historyId: running.historyId, from: v, to: v, lock, put: put.map((m) => m.id), removed: remove };
    if (docker) await activateBuild({ base, dirs, imageId: config.imageId ?? null, pending, healthUrl, config });
    else await switchover({ rootDir, dirs, strategy, offlineSwap, config, healthUrl, pending, onLog: say, log });
    await progress('restarting', 'Redémarrage du service');
    exit();
  }

  async function placeModules({ staging, put }) {
    const groups = new Map();
    for (const m of put) { const k = `${m.edition}@${m.sha}`; groups.set(k, [...(groups.get(k) ?? []), m]); }
    for (const mods of groups.values()) {
      const got = await source.fetchModules({ edition: mods[0].edition, sha: mods[0].sha, modules: mods });
      try {
        for (const m of mods) {
          if (!coreOk(got.manifests[m.id], coreVersion())) throw new UpdaterError('CORE_TOO_OLD');
          const dest = path.join(staging, rootOf(m.edition), m.id);
          await rm(dest, { recursive: true, force: true });
          await cp(got.dirs[m.id], dest, { recursive: true });
        }
      } finally { await got.cleanup(); }
    }
  }

  async function assertNoInstances(remove) {
    if (!remove.length) return;
    const disk = await installed();
    if ((await listInstances()).some((i) => remove.includes(i.moduleId) && !disk.get(i.moduleId)?.singleton)) throw new UpdaterError('HAS_INSTANCES', 409);
  }

  async function finalize({ ok, pending, historyId }) {
    if (ok && pending?.lock) await writeLock(dataDir, pending.lock);
    // Le cœur est sain, mais un module ajouté peut s'être mal enregistré : signalé, sans défaire tout le lot.
    const errored = ok && registry ? (pending?.put ?? []).filter((id) => registry.get(id)?.status !== 'loaded') : [];
    const st = ok ? 'completed' : 'rolled_back';
    const line = !ok ? 'Échec du contrôle de santé : modules précédents restaurés' : errored.length ? `Lot appliqué ; modules en erreur : ${errored.join(', ')}` : 'Lot appliqué';
    if (historyId) await history.update(historyId, { status: st, step: st, line }).catch(() => {});
    bus.emit({ type: `system.modules.${st}`, severity: !ok ? 'error' : errored.length ? 'warning' : 'info', persist: true, payload: { historyId, put: pending?.put ?? [], removed: pending?.removed ?? [], errored } });
    emitProgress({ historyId, step: st, percent: ok ? 100 : 0, status: st, message: errored.join(', ') });
    running = null;
    await state.releaseLock().catch(() => {});
    if (ok) onApplied();
  }

  /** Au démarrage, AVANT le chargement des modules : sort de `modules/` les copies orphelines d'anciennes mises à jour. */
  async function relocate() {
    if (docker) return []; // image immuable : jamais de copie orpheline
    try {
      const moved = await relocateOrphans({ rootDir, dataDir, legacy, log });
      if (moved.length) {
        scan = null;
        const lock = await readLock(dataDir);
        await writeLock(dataDir, { ...lock, relocated: [...(lock.relocated ?? []), ...moved] });
      }
      return moved;
    } catch (e) { log.warn?.({ code: e.code ?? 'ERROR' }, 'Reclassement des modules non effectué'); return []; }
  }

  /** La mise à jour du cœur a calculé son lock avant le reclassement fait au redémarrage : il ne doit pas l'effacer. */
  async function commitLock(lock) {
    const { relocated = [] } = await readLock(dataDir);
    return writeLock(dataDir, { ...lock, relocated: [...(lock?.relocated ?? []), ...relocated] });
  }

  /** Au démarrage, après le chargement des modules : clôt un lot en cours, sinon vérifie l'état des modules. */
  async function init() {
    try {
      await history.ensureIndexes().catch(() => {});
      // Installation neuve : rien à adopter, noté AVANT que le premier compte ne soit créé.
      if (hasUsers && !(await hasUsers())) {
        const lock = await readLock(dataDir);
        if (lock.adoption !== 'done') await writeLock(dataDir, { ...lock, adoption: 'done' });
      }
      const r = await resumePending({ stateDir, kind: 'modules', onResult: finalize, setTimer: (t) => { pollTimer = t; } });
      if (r === 'polling') running = { historyId: null, step: 'restarting', percent: STEPS.restarting };
      if (r === 'none') {
        let orphan = false;
        for (const h of await history.list({ limit: 5 })) if (h.status === 'running') { orphan = true; await history.update(h.id, { status: 'failed', line: 'Interrompu par un arrêt du serveur' }); }
        if (orphan) await state.releaseLock();
      }
      // `foreign` : la bascule d'une mise à jour du cœur attend encore sa confirmation ; `maybeRepair` patientera.
      if (frontend && r !== 'polling') repairLater(REPAIR_DELAY_MS);
    } catch (e) { log.warn?.({ code: e.code ?? 'INIT_FAILED' }, 'Initialisation du catalogue de modules dégradée'); }
  }

  /**
   * Écart entre modules voulus (lock), présents (disque) et compilés (marqueur de build) : conteneur recréé, ou mise à jour faite par une version
   * qui recopiait les modules APRÈS le build. Un lot de réparation est lancé, une seule fois par état constaté ; jamais en mode git (événement seul).
   *
   * Adoption (une fois, installations antérieures à la 0.23) : les modules autrefois livrés avec le cœur et jamais retirés sont inscrits au lock,
   * et installés s'ils manquent. Elle rétablit l'état précédent : permise en cluster, et en mode git sur un checkout propre.
   */
  async function maybeRepair() {
    try {
      if (running) return null;
      // Mise à jour du cœur pas encore confirmée : elle écrira son lock en se terminant, qui écraserait le nôtre.
      if (await readJson(pendingFile(stateDir)) && ++waits <= CONFIRM_WAITS) { repairLater(REPAIR_DELAY_MS); return null; }
      const marker = await readBuildMarker(rootDir);
      const disk = await installed(); const lock = await readLock(dataDir);
      const adopting = !!hasUsers && lock.adoption !== 'done';
      const relocated = new Set(lock.relocated ?? []);
      if (!marker && !adopting && !relocated.size) return null; // compilé par une version antérieure au marqueur
      let next = lock; const wanted = [];
      for (const [id, l] of Object.entries(lock.modules)) {
        const d = disk.get(id);
        if (d && d.tree === l.tree) continue;
        // Le cœur livre désormais une version plus récente : elle remplace celle du catalogue.
        if (d && semver.valid(d.version) && semver.valid(l.version) && semver.gt(d.version, l.version)) { next = normalizeLock({ ...next, modules: { ...next.modules, [id]: undefined } }); continue; }
        wanted.push(id);
      }
      if (next !== lock) await writeLock(dataDir, next);
      const candidates = Object.entries(legacy).filter(([id, edition]) => (adopting || relocated.has(id)) && !lock.removed.includes(id) && !lock.modules[id] && (disk.get(id)?.edition ?? edition) === edition);
      const remove = lock.removed.filter((id) => disk.has(id) && disk.get(id).edition !== 'core');
      const ids = [...disk.keys()].filter((id) => !remove.includes(id));
      const stale = !!marker && (ids.some((id) => marker[id] !== disk.get(id).tree) || Object.keys(marker).some((id) => !disk.has(id)));
      if (!wanted.length && !remove.length && !stale && !candidates.length) {
        if (adopting) await writeLock(dataDir, { ...next, adoption: 'done' });
        return null;
      }

      const seen = createHash('sha256').update(JSON.stringify([config.imageId ?? '', coreVersion(), [...disk].map(([id, m]) => [id, m.tree]), marker, next])).digest('hex');
      if ((await state.get('modulesRepair').catch(() => null)) === seen) return null;
      // Cluster : bloque seulement si le lot remplace ou retire le code d'un module dont une instance est répartie (l'adoption rétablit l'état précédent).
      const touched = new Set([...wanted.filter((id) => disk.has(id)), ...remove]);
      const clustered = !adopting && touched.size > 0 && (await listInstances()).some((i) => touched.has(i.moduleId) && isClustered(i));
      const blocked = mode === 'git' && !adopting && !relocated.size ? 'GIT_MODE' : clustered ? 'CLUSTER_ACTIVE' : await globalBlock({ lock });
      if (blocked) {
        await state.set('modulesRepair', seen);
        bus.emit({ type: 'system.modules.repair_needed', severity: 'warning', persist: true, payload: { code: blocked, missing: [...wanted, ...candidates.map(([id]) => id).filter((id) => !disk.has(id))] } });
        return null;
      }
      const needed = [...new Set([...wanted.map((id) => next.modules[id].edition), ...candidates.map(([, edition]) => edition)])];
      const editions = needed.length ? await source.read({ refresh: true }) : [];
      if (editions.some((e) => e.error && needed.includes(e.edition))) { // hors ligne : nouvel essai plus tard, sans consommer la tentative
        repairLater(15 * 60_000);
        return null;
      }
      const published = (edition, id) => { const e = editions.find((x) => x.edition === edition); const m = e?.modules.find((x) => x.id === id); return m && coreOk(m, coreVersion()) ? { id, edition, version: m.version, sha: e.sha, tree: m.tree } : null; };
      // Dernière version compatible, sinon exactement celle du lock (le SHA reste téléchargeable).
      const put = wanted.map((id) => published(next.modules[id].edition, id) ?? { id, ...next.modules[id] });
      let deferred = false; // publié, absent, mais exige un cœur plus récent : à reprendre après une mise à jour
      for (const [id, edition] of candidates) {
        const av = published(edition, id); const d = disk.get(id);
        if (!av) { deferred ||= !d && !!editions.find((x) => x.edition === edition)?.modules.some((x) => x.id === id); continue; }
        if (d?.tree === av.tree) { const { id: _id, ...entry } = av; next = normalizeLock({ ...next, modules: { ...next.modules, [id]: entry } }); }
        else if (!d || hasUpdate(d, av)) put.push(av);
        else next = normalizeLock({ ...next, relocated: next.relocated?.filter((x) => x !== id) }); // copie locale plus récente : gardée
      }
      const nothing = !put.length && !remove.length && !stale;
      if (adopting) await writeLock(dataDir, nothing && !deferred ? { ...next, adoption: 'done' } : next);
      else if (relocated.size) await writeLock(dataDir, next);
      if (nothing) return null;
      const started = await start({ put, remove }, { trigger: 'repair', actor: 'system', adopting: adopting && !deferred });
      await state.set('modulesRepair', seen);
      log.warn?.({ missing: put.map((m) => m.id), remove, stale }, 'Modules à remettre en état : lot de réparation lancé');
      return started;
    } catch (e) { if (e.code !== 'UPDATE_IN_PROGRESS') log.warn?.({ code: e.code ?? 'ERROR' }, 'Réparation des modules non lancée'); return null; }
  }

  /**
   * Mise à jour du cœur : rend les modules optionnels du staging conformes à l'état voulu, AVANT le build (sinon leur interface ne serait pas compilée).
   * Retire ceux que l'administrateur a retirés ; pour chaque module installé, garde la version la plus récente compatible avec le nouveau cœur.
   * Dépôt injoignable : la copie en service est gardée, la mise à jour n'est jamais bloquée. Retourne { changed, lock, removed }.
   */
  async function prepareCoreStaging({ staging, onLog = () => {} }) {
    const target = readProductVersion(staging) ?? coreVersion();
    const lock = await readLock(dataDir); const next = normalizeLock(lock);
    const [current, shipped] = [await scanModules(rootDir), await scanModules(staging)];
    let changed = false;
    for (const id of lock.removed) {
      const m = shipped.get(id);
      if (m && m.edition !== 'core') { await rm(path.join(staging, rootOf(m.edition), id), { recursive: true, force: true }); changed = true; }
    }
    const keep = [...current.values()].filter((m) => m.edition !== 'core' && !lock.removed.includes(m.id)).filter((m) => {
      const s = shipped.get(m.id);
      if (!s) return true;
      const newer = semver.valid(m.version) && semver.valid(s.version) && semver.gt(m.version, s.version);
      if (!newer) delete next.modules[m.id]; // livré par la release, au moins aussi récent
      return newer;
    });
    if (keep.length) {
      const editions = await source.read({ refresh: true }).catch(() => []);
      for (const m of keep) {
        const dest = path.join(staging, rootOf(m.edition), m.id);
        const e = editions.find((x) => x.edition === m.edition && !x.error); const av = e?.modules.find((x) => x.id === m.id);
        changed = true;
        if (av && coreOk(av, target) && hasUpdate(m, av)) {
          try {
            await placeModules({ staging, put: [{ ...av, edition: m.edition, sha: e.sha }] });
            next.modules[m.id] = { edition: m.edition, version: av.version, sha: e.sha, tree: av.tree };
            continue;
          } catch (err) { await onLog(`Module ${m.id} : mise à jour impossible (${err.code ?? 'ERROR'}), version en service gardée`); }
        }
        await rm(dest, { recursive: true, force: true });
        await cp(m.dir, dest, { recursive: true, filter: (s) => path.basename(s) !== 'node_modules' });
        if (av && av.tree === m.tree) next.modules[m.id] ??= { edition: m.edition, version: av.version, sha: e.sha, tree: av.tree };
      }
    }
    if (changed) await onLog(`Modules : ${keep.length} conservé(s) ou mis à jour, ${lock.removed.length} retiré(s)`);
    return { changed, lock: next, removed: lock.removed };
  }

  return {
    list, plan, apply, applyRemote, start, status, init, relocate, maybeRepair, prepareCoreStaging, history: (q) => history.list(q), refresh: () => list({ refresh: true }),
    commitLock, readLock: () => readLock(dataDir), installed, isBusy: () => !!running,
    stop() { clearInterval(pollTimer); clearTimeout(repairTimer); },
  };
}
