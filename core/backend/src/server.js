import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import Fastify from 'fastify';
import { createClusterCoordinator } from './cluster/coordinator.js';
import { createRelayServer } from './cluster/master-relay.js';
import { buildStandbyServer as buildStandby, nodeView } from './cluster/standby-server.js';
import { createNode } from './cluster/create-node.js';
import helmet from '@fastify/helmet';
import { config as defaultConfig } from './config/env.js';
import { connectDb, getDb, pingDb, closeDb } from './config/db.js';
import { initDb } from './config/db-init.js';
import { createCrypto } from './crypto/index.js';
import { createUsersRepo } from './repos/users.js';
import { createGroupsRepo } from './repos/groups.js';
import { groupsRoutes } from './system/groups-routes.js';
import { createRefreshTokensRepo } from './repos/refresh-tokens.js';
import { createPasswordResetsRepo } from './repos/password-resets.js';
import { createSessionLocksRepo } from './repos/session-locks.js';
import { createTrustedDevicesRepo, createTwoFactorChallengesRepo } from './repos/trusted-devices.js';
import { authPlugin } from './auth/index.js';
import { createIdentityProvidersRepo } from './repos/identity-providers.js';
import { createIdpRepo } from './repos/idp.js';
import { registerSsoProvider } from './auth/provider/index.js';
import { rbacPlugin } from './auth/rbac.js';
import { seedAdmin } from './auth/seed.js';
import { createBus } from './events/bus.js';
import { createInstancesRepo, createModuleDefinitionsRepo } from './repos/instances.js';
import { createInstancesService } from './instances/service.js';
import { coreModuleRoutes } from './instances/routes.js';
import { createDeploymentsFacade } from './instances/deploy-facade.js';
import { createInstanceDeployer } from './instances/deploy.js';
import { loadModules } from './module-loader/index.js';
import { createScopedDb } from './module-loader/scoped-db.js';
import { createScheduler } from './events/scheduler.js';
import { createTransientWindow } from './events/transient.js';
import { attachGateway } from './events/gateway.js';
import { eventsRoutes } from './events/routes.js';
import { registerFrontend } from './frontend.js';
import { exportRoutes } from './export/routes.js';
import { createAlertPolicies } from './alerts/service.js';
import { alertPolicyRoutes } from './alerts/routes.js';
import { createJobsRepo } from './repos/jobs.js';
import { createEventsRepo } from './repos/events.js';
import { createConnectors } from './connectors/index.js';
import { createTrapReceiver } from './connectors/snmp.js';
import { createSatellitesService } from './satellites/service.js';
import { createDbGateway } from './satellites/db-gateway.js';
import { createRealtimeRouter } from './module-loader/realtime-router.js';
import { createServiceGateway } from './satellites/service-gateway.js';
import { createUsersFacade } from './module-loader/users-facade.js';
import { createModulesSync } from './satellites/modules-sync.js';
import { createSatelliteHub } from './satellites/hub.js';
import { createStaleFilter } from './satellites/reconcile.js';
import { createSatelliteListener } from './satellites/listener.js';
import { satelliteRoutes } from './satellites/routes.js';
import { createMastersService } from './satellites/masters.js';
import { mastersRoutes } from './satellites/masters-routes.js';
import { createSatelliteDeployer } from './satellites/deploy.js';
import { createDockerFederation } from './satellites/docker-federation.js';
import { createSatelliteCascade } from './satellites/cascade.js';
import { createSatelliteMasterUpdater } from './satellites/master-update.js';
import { readProductVersion } from './satellite/version.js';
import { createSatellitesRepo } from './repos/satellites.js';
import { createApiKeysRepo } from './repos/api-keys.js';
import { createDesktopsRepo } from './repos/desktops.js';
import { desktopsRoutes } from './desktops/routes.js';
import { mcpRoutes } from './mcp/routes.js';
import { createToolRuntime } from './mcp/runtime.js';
import { createPerfMonitor, createPerformanceProvider } from './system/perf-monitor.js';
import { createLoadSimulator } from './system/load-sim.js';
import { createHealthProvider } from './system/health.js';
import { systemRoutes } from './system/routes.js';
import { usersRoutes } from './system/users-routes.js';
import { createSsoService } from './sso/service.js';
import { ssoRoutes } from './sso/routes.js';
import { createAuditRepo } from './repos/audit.js';
import { createAuditor } from './system/audit.js';
import { createSettingsRepo } from './repos/settings.js';
import { createSettingsService } from './system/settings.js';
import { settingsRoutes } from './system/settings-routes.js';
import { createUiHttps, uiHttpsRoutes } from './tls/ui-https.js';
import { createNotifier } from './system/notify.js';
import { createBackupService, createBackupState } from './backup/service.js';
import { excludedByManifests } from './backup/archive.js';
import { backupRoutes } from './backup/routes.js';
import { createUserAlerts } from './system/user-alerts.js';
import { createPushService } from './push/service.js';
import { createAlertFanout } from './system/alert-fanout.js';
import { createUserNotifier } from './system/user-notify.js';
import { createPushRepo } from './push/repo.js';
import { pushRoutes } from './push/routes.js';
import { applyRetention } from './system/retention.js';
import { createIntegrations } from './integrations/index.js';
import { createIntegrationsRepo } from './integrations/repo.js';
import { integrationsRoutes } from './integrations/routes.js';
import { createStorageService } from './storage/service.js';
import { createListenerManager } from './listeners/index.js';
import { createExposureService, createMongoIntentStore } from './exposure/index.js';
import { exposureRoutes } from './exposure/routes.js';
import { detectNodeAddress } from './exposure/node-address.js';
import { createSshServerService } from './ssh-server/index.js';
import { createMongoAccessRepo } from './storage/access.js';
import { storageRoutes } from './storage/routes.js';
import { createSshFederation } from './module-loader/ssh-federation.js';
import { resolveDataDir } from './bootstrap/paths.js';
import { migrateLegacyNotifications } from './integrations/migrate.js';
import { createUpdater, UpdaterError } from './updater/index.js';
import { createState as createUpdateState } from './updater/state.js';
import { createModuleCatalog } from './modules-catalog/service.js';
import { createSource } from './modules-catalog/source.js';
import { updaterRoutes } from './routes/updater.js';
import { pocketRoutes } from './routes/pocket.js';
import { setupRoutes } from './routes/setup.js';
import { createSetupRepo } from './repos/setup.js';
import { createLicenseRepo } from './repos/license.js';
import { createInstanceIdentityRepo } from './repos/instance-identity.js';
import { createCheckinService } from './licensing/checkin.js';
import { createLicenseService } from './licensing/service.js';
import { resolvePublicKey } from './licensing/publicKey.js';
import { licenseRoutes } from './routes/license.js';
import { createSetupService } from './setup/service.js';
import { launch } from './bootstrap/launcher.js';
import { installProcessGuard } from './bootstrap/process-guard.js';
import { createErrorReporter } from './system/error-reports.js';
import { createVaultService } from './vault/vaultService.js';
import { createVaultRepo } from './vault/repo.js';
import { createVaultAuditRepo, auditRow } from './vault/audit.js';
import { createExpiryWatcher } from './vault/expiryWatcher.js';
import { installTestConnectionHook } from './vault/testConnectionHook.js';
import { vaultRoutes } from './routes/vault.js';
import { extensionRoutes } from './routes/extension.js';
import { createExtensionDevicesRepo } from './auth/extension-devices.js';
import { markSetupCompleted } from './setup/state.js';
import rateLimit from '@fastify/rate-limit';

/** CSP stricte (aucun script inline, aucune ressource externe). `upgrade-insecure-requests` et HSTS ne sont activés que
 * derrière HTTPS (COOKIE_SECURE=true) : sur un réseau local en HTTP simple, ils casseraient le chargement des ressources. */
async function registerSecurityHeaders(app, config) {
  const https = config.cookieSecure;
  await app.register(helmet, {
    hsts: https,
    contentSecurityPolicy: { useDefaults: true, directives: {
      'script-src': ["'self'"], 'style-src': ["'self'", "'unsafe-inline'"], 'img-src': ["'self'", 'data:'], 'media-src': ["'self'", 'blob:'],
      'connect-src': ["'self'"], 'font-src': ["'self'", 'data:'], 'object-src': ["'none'"], 'frame-ancestors': ["'none'"],
      'upgrade-insecure-requests': https ? [] : null,
    } },
  });
}

/**
 * @param {object} opts
 * @param {boolean} [opts.withDb=true]  se connecter à Mongo
 * @param {object}  [opts.repos]        repos injectés (tests) : { users, refreshTokens }
 * @param {object}  [opts.config]       configuration (défaut : variables d'environnement)
 * @param {object}  [opts.setup]        assistant de premier démarrage : { dataDir, masterKey, setupToken, reload, mongoEnvLocked } (routes /api/system/setup/* seulement si fourni)
 */
/** Exception inattendue (sans code HTTP voulu) : journalisée, jamais renvoyée au client. Le reste suit le traitement Fastify. */
function genericServerErrors(err, req, reply) {
  if (err.statusCode && err.statusCode !== 500) return reply.send(err);
  req.log.error({ err }, 'Erreur interne');
  return reply.code(500).send({ statusCode: 500, error: 'Internal Server Error', message: 'INTERNAL_ERROR' });
}

export async function buildServer({ withDb = true, repos, config = defaultConfig, crypto, db: injectedDb, connectorOverrides, integrationFactories, setup, node = null } = {}) {
  const app = Fastify({ logger: { level: config.logLevel }, trustProxy: config.trustProxy ?? false });
  let reportError = null; // disponible une fois le dépôt des événements prêt
  app.setErrorHandler((err, req, reply) => {
    if (!err.statusCode || err.statusCode >= 500) {
      const route = req.routeOptions?.url ?? null; // gabarit de la route, jamais l'URL réelle
      reportError?.({ source: 'http', name: err.name, code: err.code, stack: err.stack, where: route && `${req.method} ${route}`, moduleId: /^\/api\/modules\/([a-z0-9-]+)/.exec(route ?? '')?.[1] ?? null });
    }
    return genericServerErrors(err, req, reply);
  });
  const registry = new Map(); // registre des modules (créé tôt : partagé avec les routes d'administration)
  await registerSecurityHeaders(app, config);
  // Passerelle temps réel, créée bien plus bas : décorée ici pour que les routes déjà enregistrées puissent couper des sockets.
  app.decorate('realtime', { gateway: null });

  let hadUsers = null; // des comptes existaient-ils au démarrage ? (null : dépôts injectés par un test)
  // Le chiffrement est obligatoire dès que la base est utilisée : échec rapide si la clé est invalide.
  if (withDb) {
    crypto = createCrypto({
      masterKey: config.masterKey,
      masterKeyId: config.masterKeyId,
      oldKeys: config.oldKeys,
    });
    const db = await connectDb(config);
    injectedDb = db;
    // Enregistré avant tous les autres : Fastify exécute les `onClose` en ordre inverse, la base se ferme donc en dernier.
    app.addHook('onClose', async () => closeDb());
    try { await initDb(db, app.log, { eventsTtlDays: config.eventsTtlDays }); } catch (e) {
      await closeDb().catch(() => {}); // l'application n'est jamais rendue à l'appelant : personne d'autre ne fermerait ce client
      throw e;
    }
    repos = {
      users: createUsersRepo(db),
      groups: createGroupsRepo(db),
      identityProviders: createIdentityProvidersRepo(db),
      idp: createIdpRepo(db),
      refreshTokens: createRefreshTokensRepo(db),
      passwordResets: createPasswordResetsRepo(db),
      sessionLocks: createSessionLocksRepo(db),
      trustedDevices: createTrustedDevicesRepo(db),
      twoFactorChallenges: createTwoFactorChallengesRepo(db),
      instances: createInstancesRepo(db),
      moduleDefinitions: createModuleDefinitionsRepo(db),
      jobs: createJobsRepo(db),
      events: createEventsRepo(db),
      apiKeys: createApiKeysRepo(db),
      satellites: createSatellitesRepo(db),
      desktops: createDesktopsRepo(db),
      audit: createAuditRepo(db),
      settings: createSettingsRepo(db),
      integrations: createIntegrationsRepo(db),
      storageAccess: createMongoAccessRepo(db),
      setup: createSetupRepo(db),
      license: createLicenseRepo(db),
      instanceIdentity: createInstanceIdentityRepo(db),
      vault: createVaultRepo(db),
      vaultAudit: createVaultAuditRepo(db),
      extensionDevices: createExtensionDevicesRepo(db),
      push: createPushRepo(db),
    };
    await repos.users.backfill();
    hadUsers = (await repos.users.count()) > 0; // avant tout compte semé : distingue une installation neuve (catalogue de modules)
    await seedAdmin(repos.users, config, app.log);
  }

  // Paramètres dynamiques (base) avec repli sur l'environnement ; lus à chaud par l'auth, le scheduler, les connecteurs.
  let settings = null;
  if (repos?.settings && crypto) {
    settings = createSettingsService({ repo: repos.settings, crypto, config, log: app.log });
    await settings.load();
    app.decorate('systemSettings', settings);
  }
  if (repos?.audit) app.decorate('audit', createAuditor({ repo: repos.audit, log: app.log }));
  if (repos) { await app.register(authPlugin, { config, repos, crypto }); await app.register(rbacPlugin, { registry }); }
  // Fournisseur SSO pour les applications tierces (lit les réglages et la licence à chaque requête).
  if (repos?.idp && crypto) await registerSsoProvider(app, { repos, crypto });
  // Administration des comptes (admin uniquement, appliqué côté serveur).
  let vaultRemoved = null; // posé avec la surveillance des expirations du coffre, plus bas
  if (repos?.users?.list && repos.refreshTokens) await app.register(usersRoutes, { users: repos.users, refreshTokens: repos.refreshTokens, trustedDevices: repos.trustedDevices, twoFactorChallenges: repos.twoFactorChallenges, passwordResets: repos.passwordResets, registry, groups: repos.groups, ownership: { instances: repos.instances, desktops: repos.desktops, vault: repos.vault, vaultRemoved: (entry) => vaultRemoved?.(entry) } });
  if (repos?.groups && repos.users?.list && repos.refreshTokens) await app.register(groupsRoutes, { users: repos.users, groups: repos.groups, refreshTokens: repos.refreshTokens, instances: repos.instances, registry });
  // Bureaux virtuels de l'utilisateur (cœur) : l'auth est enregistrée avant, son hook global protège la route.
  if (repos?.desktops && repos.users) await app.register(desktopsRoutes, { desktopsRepo: repos.desktops, usersRepo: repos.users, instancesRepo: repos.instances });

  // Modules : découverte, validation, montage des routes, CRUD générique des instances.
  // L'auth est enregistrée avant : son hook global protège aussi les routes des modules.
  if (repos?.instances && crypto) {
    const transient = createTransientWindow({ startupGraceMs: config.startupGraceMs ?? 0 });
    const bus = createBus({ transient, onError: (e) => app.log.error({ err: e.message }, 'Écouteur d\'événement en erreur') });
    const hooks = {};
    // Licence signée hors ligne (Ed25519) : quota d'instances actives (hors modules `singleton`, semés par le système, et `quotaExempt`).
    let license = null;
    let checkin = null;
    if (repos.license) {
      const countActiveInstances = async () => (await repos.instances.list()).filter((i) => i.enabled !== false && registry.has(i.moduleId) && !registry.get(i.moduleId).manifest?.singleton && !registry.get(i.moduleId).manifest?.instanceQuota && !registry.get(i.moduleId).manifest?.quotaExempt).length;
      license = createLicenseService({ repo: repos.license, countActiveInstances, publicKey: resolvePublicKey(), log: app.log });
      await license.load();
      app.decorate('license', license);
      const daily = setInterval(() => license.touch().catch(() => {}), 6 * 3_600_000);
      daily.unref();
      app.addHook('onClose', async () => clearInterval(daily));
      // Annonce en ligne : démarrée par le lanceur seulement (jamais par un serveur de test).
      if (repos.instanceIdentity) {
        checkin = createCheckinService({ repo: repos.instanceIdentity, licenseRepo: repos.license, license, config, audit: app.audit });
        app.decorate('licensingCheckin', checkin);
        app.addHook('onClose', async () => checkin.stop());
      }
    }
    // Coffre-fort d'identifiants : résout les liaisons `vaultBindings` des instances au moment du déchiffrement.
    const vaultHooks = {};
    const vault = repos.vault ? createVaultService({ repo: repos.vault, crypto, instances: repos.instances, registry, hooks: vaultHooks, log: app.log }) : null;
    // Satellites : registre créé tôt (le service d'instances valide `satelliteId`), hub Socket.io attaché plus bas avec la passerelle.
    const satService = repos.satellites ? createSatellitesService({ repo: repos.satellites }) : null;
    const secondaryNode = node?.kind === 'secondary'; // maître secondaire en relais : l'installation appartient au mécanisme de mise à jour du satellite
    let satelliteHub = null; let satelliteDeployer = null; let satelliteCascade = null; let modulesSync = null; let satelliteListener = null; let masters = null;
    let dbGateway = null; let clusterCoordinator = null;
    const service = createInstancesService({ instances: repos.instances, crypto, registry, hooks, license, vault, satellites: satService, isNodeOnline: (id) => satelliteHub?.isOnline(id) === true, log: app.log });
    let scheduler = null;
    // Rotation en cascade : état en mémoire libéré, puis les jobs des instances actives repartent avec le nouveau secret.
    vaultHooks.rotated = async (linked) => {
      for (const inst of linked) {
        const id = String(inst._id);
        await notifyModule('onInstanceDisabled', inst.moduleId, id);
        if (!scheduler || inst.enabled === false) continue;
        await scheduler.syncInstance(id);
        for (const job of registry.get(inst.moduleId)?.manifest?.jobs ?? []) {
          scheduler.runNow(inst.moduleId, job.id, id).catch(() => {});
        }
      }
    };
    // Politiques d'alertes par instance (cœur) : lues par incident-center (ctx.alerts) et par les collecteurs (seuils).
    const alerts = createAlertPolicies({
      instances: repos.instances, registry,
      getJobIntervalMs: async (instanceId) => {
        const jobs = repos.jobs ? await repos.jobs.list().catch(() => []) : [];
        const j = jobs.filter((x) => String(x.instanceId) === String(instanceId) && x.enabled !== false).sort((a, b) => a.intervalMs - b.intervalMs)[0];
        return j?.intervalMs ?? null;
      },
    });

    // Persistance sélective : tout ce qui n'est pas « info », ou marqué persist.
    if (repos.events) {
      reportError = createErrorReporter({ repo: repos.events, log: app.log });
      app.decorate('reportError', reportError); // signalement des rejets non gérés (bootstrap/process-guard.js)
      bus.onAny(async (ev) => {
        if (ev.persist || ev.severity !== 'info') await repos.events.insert(ev);
      });
    }

    if (repos.jobs && config.schedulerEnabled) {
      scheduler = createScheduler({
        registry, instancesRepo: repos.instances, jobsRepo: repos.jobs, getInstance: service.getDecrypted,
        bus, log: app.log, jobTimeoutMs: config.jobTimeoutMs,
        maxConcurrentJobs: config.maxConcurrentJobs, maxJobsPerHost: config.maxJobsPerHost, protocolLimits: config.protocolLimits, maxJitterMs: config.jitterMaxMs,
        failuresBeforeDown: config.breakerFailures, breakerBackoffMs: config.breakerBackoffMs, getRemote: () => satelliteHub, hostNode: secondaryNode ? node.id : null,
        ...(config.schedulerOptions ?? {}),
      });
      hooks.changed = (id) => { dbGateway?.invalidate(); return scheduler.syncInstance(id); };
      if (settings) { const sc = settings.get().scheduler; scheduler.applyTuning({ ...sc, failuresBeforeDown: sc.breakerFailures }); }
    }
    const notifyModule = async (hook, moduleId, instanceId) => {
      try { await registry.get(moduleId)?.handlers?.[hook]?.(instanceId); } catch (e) { app.log.warn({ module: moduleId, hook, err: e.message }, 'Hook de cycle de vie en erreur'); }
    };
    // Une instance déléguée : le satellite libère aussi ses connexions et son état en mémoire.
    const relayGone = (kind, moduleId, instanceId, satelliteId) => (satelliteId ? satelliteHub?.instanceGone(satelliteId, { moduleId, instanceId, kind }).catch(() => {}) : undefined);
    // `satelliteId` null : c'est le maître qui cesse d'exécuter l'instance, ses écouteurs doivent se fermer aussi.
    hooks.moved = (moduleId, instanceId, { satelliteId } = {}) => { dbGateway?.invalidate(); return satelliteId ? relayGone('removed', moduleId, instanceId, satelliteId) : notifyModule('onInstanceRemoved', moduleId, instanceId); };
    hooks.disabled = async (moduleId, instanceId, { satelliteId } = {}) => { await notifyModule('onInstanceDisabled', moduleId, instanceId); await relayGone('disabled', moduleId, instanceId, satelliteId); };
    let exposureRef = null; // registre d'exposition, créé plus bas
    hooks.removed = async (moduleId, instanceId, { satelliteId } = {}) => {
      await relayGone('removed', moduleId, instanceId, satelliteId);
      await scheduler?.removeInstance(instanceId);
      await notifyModule('onInstanceRemoved', moduleId, instanceId);
      await exposureRef?.removeInstance(moduleId, instanceId).catch(() => {});
      bus.emit({ type: 'core.instance.removed', severity: 'info', payload: { moduleId, instanceId } }); // nettoie les états dérivés (ex. observations d'alertes)
      if (injectedDb) await createScopedDb(injectedDb, moduleId).purgeInstance(instanceId);
    };

    const connectors = createConnectors({ log: app.log, overrides: connectorOverrides, options: { restDefaultTimeoutMs: config.restDefaultTimeoutMs, sshIdleMs: config.sshIdleMs } });
    if (settings) connectors.rest.setDefaultTimeout?.(settings.get().scheduler.defaultRequestTimeoutMs);
    // Registre d'outils MCP partagé par /mcp et par ctx.mcp (modules ayant la permission « mcp:invoke »).
    const perfMonitor = createPerfMonitor();
    perfMonitor.start();
    app.addHook('onClose', async () => perfMonitor.stop());
    const getPerformance = createPerformanceProvider({
      monitor: perfMonitor, get scheduler() { return scheduler; }, connectors,
      getSimulation: () => loadSim.status(),
      getInstanceCount: async () => (await repos.instances.list({})).filter((i) => i.enabled !== false).length,
    });
    const loadSim = createLoadSimulator({ get scheduler() { return scheduler; }, bus, db: injectedDb ?? null, log: app.log, perfMonitor });
    app.addHook('onClose', async () => { await loadSim.stop(); });
    const getHealth = createHealthProvider({ get scheduler() { return scheduler; }, connectors, service });
    // Hub d'intégrations (notifications / email / stockage) : créé avant les modules, qui le reçoivent via ctx.integrations.
    let integrations = null;
    let storage = null;
    let updater = null; let moduleCatalog = null;
    let gateway = null;
    const toolRuntime = createToolRuntime({ registry, service, repos, bus, config, log: app.log, getHealth, getPerformance, getIntegrations: () => integrations?.service ?? null, getStorage: () => storage, getUpdater: () => updater, getAlerts: () => alerts, getLicense: () => license, getVault: () => vault, getVaultAudit: () => repos.vaultAudit ?? null, getRemote: () => satelliteHub, getSatelliteDeployer: () => satelliteDeployer, getCluster: () => clusterCoordinator, getMasters: () => masters, hasLicenseFeature: (f) => license?.hasFeature(f) === true });
    if (repos.integrations) {
      integrations = createIntegrations({ db: injectedDb, repo: repos.integrations, crypto, connectors, toolRuntime, bus, log: app.log, factories: integrationFactories });
      await integrations.ready();
      app.decorate('integrations', integrations.service);
      app.addHook('onClose', async () => integrations.service.closeAll());
    }
    // Interface de fichiers standard (ctx.storage) : instances `federation.files`, stockages du hub, machines SSH fédérées.
    if (repos.storageAccess) {
      storage = createStorageService({
        registry, instances: service, integrations: integrations?.service ?? null,
        ssh: createSshFederation({ registry, listInstances: service.list, getInstanceAny: (id) => service.getDecrypted(id) }),
        accessRepo: repos.storageAccess, remoteLink: () => satelliteHub?.storage ?? null, deps: { db: injectedDb, dataDir: setup?.dataDir ?? resolveDataDir() }, log: app.log,
      });
    }
    const clientMessages = { handlers: new Map(), disconnect: new Set() };
    // Messages temps réel dont l'instance visée tourne sur un satellite : routés vers lui (satellites/ + module-loader/realtime-router.js).
    const realtimeRouter = createRealtimeRouter({ registry, getRemote: () => satelliteHub, instancesService: service, getInstance: service.getDecrypted });
    clientMessages.disconnect.add({ moduleId: '*', fn: (c) => realtimeRouter.socketGone(c) });
    bus.on('core.satellite.offline', (ev) => realtimeRouter.satelliteDown(ev.payload?.satelliteId));
    // Cluster : failover / réplication des instances placées sur plusieurs nœuds (le maître est le coordinateur).
    clusterCoordinator = createClusterCoordinator({
      instancesRepo: repos.instances, isOnline: (id) => satelliteHub?.isOnline(id) === true, bus, hooks, log: app.log,
      names: async () => Object.fromEntries((await satService?.list?.().catch(() => []) ?? []).map((x) => [String(x._id), x.name])),
      // Démarrage ou prise de relais : laisser aux satellites le temps de se reconnecter avant de les juger hors ligne.
      warmupMs: 60_000,
      ...(config.clusterOptions ?? {}),
    });
    app.get('/api/system/cluster', { preHandler: app.requireRole('admin') }, async () => ({ instances: await clusterCoordinator.status() }));
    if (config.schedulerEnabled !== false) { app.addHook('onReady', async () => clusterCoordinator.start()); app.addHook('onClose', async () => clusterCoordinator.stop()); }
    // Mises à jour GitHub Releases : progression diffusée aux administrateurs (salle Socket.io `system:updater`).
    if (settings) {
      const updateState = createUpdateState({ db: injectedDb }); // verrou commun : jamais une mise à jour du cœur et un lot de modules en même temps
      moduleCatalog = createModuleCatalog({
        dataDir: setup?.dataDir ?? resolveDataDir(), state: updateState, db: injectedDb, bus, log: app.log, config, registry, listInstances: () => repos.instances.list({}),
        hasUsers: setup && hadUsers !== null ? async () => hadUsers : null,
        onApplied: () => modulesSync?.syncAll(), ...(node ? { exit: async () => { await node.hold(); setTimeout(() => process.exit(0), 1500); } } : {}), timers: !!setup && !secondaryNode, // réparation automatique : démarrage réel seulement (jamais un serveur de test)
        source: createSource({ getToken: () => settings.getGithubToken() }), emitProgress: (p) => gateway?.io?.to('system:updater').emit('system.modules.progress', p),
        ...(config.moduleCatalogOptions ?? {}),
      });
      if (secondaryNode) { moduleCatalog.apply = moduleCatalog.start = async () => { throw new UpdaterError('SECONDARY_NODE', 409); }; moduleCatalog.isBusy = () => false; }
      app.decorate('moduleCatalog', moduleCatalog);
      app.addHook('onClose', async () => moduleCatalog.stop());
      updater = createUpdater({
        state: updateState, getModules: () => moduleCatalog,
        settings, db: injectedDb, bus, integrations: integrations?.service ?? null, log: app.log, config,
        autoAllowed: () => license?.hasFeature('auto-updater') ?? true,
        emitProgress: (p) => gateway?.io?.to('system:updater').emit('system.update.progress', p),
        emitAvailable: (p) => gateway?.io?.to('system:updater').emit('system.update.available', p),
        ...(node ? { exit: async () => { await node.hold(); setTimeout(() => process.exit(0), 1500); } } : {}), // redémarrage voulu : pas de basculement
        ...(secondaryNode ? { timers: false } : {}),
        ...(config.updaterOptions ?? {}),
      });
      if (secondaryNode) { const st = updater.status; updater.status = () => ({ ...st(), currentVersion: readProductVersion(), updateAvailable: false, autoEligible: false }); }
      if (secondaryNode) updater.apply = async () => { throw new UpdaterError('SECONDARY_NODE', 409); };
      app.decorate('updater', updater);
      app.addHook('onClose', async () => updater.stop());
    }
    // Avant les routes des modules : résout les liaisons au coffre dans leurs `test-connection`.
    if (vault && repos.vaultAudit) installTestConnectionHook(app, { vault, registry, audit: repos.vaultAudit });
    // Service d'écoute (`ctx.listeners`, permission `net:listen`) : ports bornés par OLOGICOS_SERVER_PORT_RANGE, jamais celui du cœur.
    const listeners = createListenerManager({ log: app.log, policy: { minPort: config.serverPortRange?.min ?? 1, maxPort: config.serverPortRange?.max ?? 65535, denyPorts: [config.port, config.satellitePort, config.snmpTrapPort, config.httpsPort, 27017, 27018, 5432, 3306].filter(Boolean) } });
    app.addHook('onClose', async () => listeners.closeAll());
    // Identification par compte du portail (`ctx.sso`, permission `sso:portal`) : tickets à usage unique en base.
    const sso = repos.users && injectedDb ? createSsoService({ db: injectedDb, users: repos.users, groupResolver: app.groupResolver }) : null;
    // Registre d'exposition (`ctx.exposure`, permission `exposure:read`) : intentions en base, expositions déclarées par les manifestes.
    const exposure = injectedDb ? createExposureService({ registry, listInstances: service.list, store: createMongoIntentStore(injectedDb), bus, corePort: config.publicPort ?? config.port,
      nodeAddress: async (nodeId) => (nodeId === null ? detectNodeAddress({ advertise: config.advertiseHost }) : (await satService?.get(nodeId))?.hostInfo?.address ?? null) }) : null;
    exposureRef = exposure;
    // Déploiement d'applications : exposé au catalogue d'applications par `ctx.deployments` (permission `deployments:manage`).
    const instanceDeployer = createInstanceDeployer({
      registry, instances: service, connectors, log: app.log, vault, license,
      sshFederation: createSshFederation({ registry, listInstances: service.list, getInstanceAny: (id) => service.getDecrypted(id) }),
      dockerFederation: createDockerFederation({ registry, listInstances: service.list, getInstanceAny: (id) => service.getDecrypted(id) }),
    });
    if (setup && !secondaryNode) await moduleCatalog?.relocate(); // démarrage réel seulement (jamais un serveur de test)
    const userNotifier = repos.users ? createUserNotifier({ users: repos.users, groupResolver: app.groupResolver, log: app.log }) : null;
    await loadModules({
      userNotifier,
      scope: node?.moduleScope ?? null,
      vault, moduleCatalog, deployments: createDeploymentsFacade({ deployer: instanceDeployer, registry }), exposure, listeners, sshServer: createSshServerService(), app, registry, bus, connectors, crypto, db: injectedDb, modulesDir: config.modulesDir,
      toolRuntime, getIo: () => gateway?.io ?? null, clientMessages, realtimeRouter, metricsTtlDays: settings?.get().general.metricsRetentionDays ?? config.metricsTtlDays,
      getSystemPolicy: () => settings?.get().ai ?? { confirmDestructiveTools: true },
      listInstances: service.list, getInstanceAny: (id) => service.getDecrypted(id),
      getInstance: service.getDecrypted, getRemote: () => satelliteHub, getScheduler: () => scheduler, definitionsRepo: repos.moduleDefinitions,
      alertFanout: repos.users && repos.instances ? createAlertFanout({ users: repos.users, instances: repos.instances, bus, groupResolver: app.groupResolver, log: app.log }) : null,
      integrations: integrations?.service ?? null, alerts, license, instancesService: service, users: repos.users ?? null, storage, sso, groups: repos.groups ?? null, groupResolver: app.groupResolver ?? null,
    });
    if (sso) await app.register(ssoRoutes, { sso, registry, users: repos.users });
    // Modules à instance unique (manifeste `singleton`) : l'instance est semée au démarrage.
    for (const e of registry.values()) {
      if (e.status === 'loaded' && e.manifest.singleton && !(await repos.instances.list({ moduleId: e.moduleId })).length) {
        await service.create(e.moduleId, { name: e.manifest.id, config: {} }).catch((err) => app.log.error({ module: e.moduleId, err: err.message }, 'Instance unique non créée'));
      }
    }
    let expiryWatcher = null;
    if (vault && repos.vaultAudit) {
      expiryWatcher = createExpiryWatcher({ repo: repos.vault, bus, log: app.log });
      vaultHooks.changed = (_before, after) => after && expiryWatcher.check(after.id);
      vaultHooks.removed = (entry) => expiryWatcher.removed(entry);
      vaultRemoved = vaultHooks.removed;
      app.addHook('onClose', async () => expiryWatcher.stop());
      await app.register(vaultRoutes, { vault, audit: repos.vaultAudit });
      if (repos.extensionDevices) await app.register(extensionRoutes, { vault, audit: repos.vaultAudit, devices: repos.extensionDevices, users: repos.users });
    }
    if (license) {
      await app.register(licenseRoutes, { license, checkin });
      // Transitions d'état (grâce, expiration) → événements persistés pour notifications / incidents.
      license.onChange((st, prev) => {
        if (st.state === prev) return;
        if (st.state === 'grace_period') bus.emit({ type: 'system.license.grace_started', severity: 'warning', persist: true, payload: { graceEndsAt: st.graceEndsAt, tier: st.licensedTier } });
        if (st.state === 'expired') bus.emit({ type: 'system.license.expired', severity: 'warning', persist: true, payload: { tier: st.licensedTier } });
      });
    }
    const vaultAudit = repos.vaultAudit;
    if (exposureRef) await app.register(exposureRoutes, { exposure: exposureRef, service });
    await app.register(coreModuleRoutes, {
      registry, service,
      onVaultAttach: vault && vaultAudit ? async (req, credentialId, outcome, reason) => {
        const credential = credentialId ? await repos.vault.findById(credentialId) : null;
        await vaultAudit.insert(auditRow(req, 'ATTACH', { credential, credentialId, outcome, reason })).catch((e) => app.log.error({ err: e.message }, 'Audit du coffre non enregistré'));
      } : null,
    });
    await app.register(alertPolicyRoutes, { alerts, instances: repos.instances });
    await app.register(mcpRoutes, { registry, service, repos, bus, config, runtime: toolRuntime });
    await app.register(pocketRoutes, { registry, service, runtime: toolRuntime });
    await app.register(exportRoutes, { registry, service, repos, bus });
    await app.register(eventsRoutes, { eventsRepo: repos.events, jobsRepo: repos.jobs, scheduler, usersRepo: repos.users, instancesRepo: repos.instances, reportError });
    await app.register(systemRoutes, { getHealth, getPerformance, loadSim });
    if (integrations) await app.register(integrationsRoutes, { service: integrations.service, license });
    if (storage) await app.register(storageRoutes, { storage });
    if (settings && repos.audit && integrations) {
      await migrateLegacyNotifications({ service: integrations.service, settings, log: app.log });
      const notifier = createNotifier({ settings, integrations: integrations.service, bus, log: app.log });
      const userAlerts = repos.users && repos.instances ? createUserAlerts({ users: repos.users, instances: repos.instances, integrations: integrations.service, settings, bus, log: app.log, groupResolver: app.groupResolver }) : null;
      app.decorate('userAlerts', userAlerts);
      if (vault) {
        const uiHttps = createUiHttps({ app, vault, settings, port: config.httpsPort, host: config.host, log: app.log });
        const { changed, removed } = vaultHooks;
        vaultHooks.changed = (before, after) => { changed?.(before, after); uiHttps.changed(after); };
        vaultHooks.removed = (entry) => { removed?.(entry); uiHttps.changed(entry); };
        await app.register(uiHttpsRoutes, { uiHttps, settings, vault });
        app.addHook('onReady', async () => { uiHttps.apply(); });
        app.addHook('onClose', async () => uiHttps.stop());
      }
      await app.register(settingsRoutes, { settings, auditRepo: repos.audit, notifier, db: injectedDb, runtime: toolRuntime, registry });
      if (updater) await app.register(updaterRoutes, { updater });
      // Sauvegarde complète planifiée (maître actif : ce serveur n'existe que sur lui).
      if (storage && injectedDb) {
        const backup = createBackupService({
          db: injectedDb, dataDir: setup?.dataDir ?? resolveDataDir(), settings, storage, state: createBackupState(injectedDb), bus, log: app.log,
          keys: () => ({ masterKey: config.masterKey, masterKeyId: config.masterKeyId, oldKeys: config.oldKeys }),
          appVersion: readProductVersion(), modules: () => [...registry.values()].filter((e) => e.status === 'loaded').map((e) => ({ id: e.moduleId, version: e.manifest.version })),
          exclude: () => excludedByManifests([...registry.values()].map((e) => e.manifest)),
        });
        await app.register(backupRoutes, { backup });
        if (setup && config.schedulerEnabled !== false) app.addHook('onReady', async () => backup.start());
        app.addHook('onClose', async () => backup.stop());
      }
      // Réglages appliqués à chaud, sans redémarrage ; au démarrage, les surcharges en base sont appliquées une première fois.
      const hot = async (s, _before, changed = ['scheduler', 'general', 'security']) => {
        if (changed.includes('scheduler')) {
          scheduler?.applyTuning({ ...s.scheduler, failuresBeforeDown: s.scheduler.breakerFailures });
          connectors.rest.setDefaultTimeout?.(s.scheduler.defaultRequestTimeoutMs);
        }
        if (changed.includes('general') || changed.includes('security')) await applyRetention({ db: injectedDb, registry, settings: s, log: app.log });
      };
      settings.onChange(hot);
      await hot(settings.get());
      app.addHook('onClose', async () => { notifier.stop(); userAlerts?.stop(); });
    }

    // Notifications push (Web Push) sur les appareils abonnés ; indépendant du hub d'intégrations.
    if (repos.push && crypto && repos.users?.list && repos.instances) {
      const push = createPushService({ repo: repos.push, users: repos.users, instances: repos.instances, crypto, settings, bus, log: app.log, groupResolver: app.groupResolver });
      await app.register(pushRoutes, { push });
      userNotifier?.addTransport(push.notifyAction);
      app.addHook('onClose', async () => push.stop());
    }

    // Assistant de premier démarrage : service d'initialisation + routes publiques (verrouillées une fois terminé).
    if (setup && settings && repos.setup && repos.users) {
      const setupService = createSetupService({ users: repos.users, setupRepo: repos.setup, settings, instances: service, integrations: integrations?.service ?? null, registry, license, log: app.log });
      if (await setupService.markLegacyInstallComplete()) app.log.info('Installation existante détectée : assistant de premier démarrage marqué comme terminé');
      if (await setupService.isInitialized()) {
        try { markSetupCompleted(setup.dataDir); } catch (e) { app.log.error({ code: e.code }, 'Marqueur de fin d\'installation non écrit'); }
      }
      await app.register(setupRoutes, { ...setup, config, db: injectedDb, service: setupService, license, registry, modulesDir: config.modulesDir, moduleCatalog, mongoConnected: () => true });
    }

    // Temps réel : seulement si l'auth est active (le handshake exige un JWT).
    if (repos.users) gateway = attachGateway({ app, bus, registry, repos, config, clientMessages });
    if (gateway) {
      app.realtime.gateway = gateway;
      // Instance passée en privé : les abonnés qui ne la voient plus quittent sa salle avant toute autre réaction.
      const changed = hooks.changed;
      hooks.changed = async (id) => {
        await gateway.revalidateInstance(id).catch((e) => app.log.error({ err: e.message }, 'Abonnements temps réel non réévalués'));
        return changed?.(id);
      };
    }
    // Changement de rôle : les connexions ouvertes (temps réel, flux MCP, téléchargements) sont coupées avant l'arrêt de l'écoute, qui les attendrait.
    if (node) app.addHook('preClose', async () => { gateway?.io.disconnectSockets(true); app.server.closeAllConnections(); });

    // Satellites : canal sortant des agents distants (espace de noms /satellite) + administration (enterprise).
    if (repos.users && satService && license) {
      // Canal dédié : HTTPS sur son propre port (jamais le port web), certificat épinglé par les satellites.
      satelliteListener = createSatelliteListener({ config, dataDir: setup?.dataDir ?? null, log: app.log });
      app.decorate('satellite', { get port() { return satelliteListener.port; }, get url() { return `https://127.0.0.1:${satelliteListener.port}`; }, fingerprint: satelliteListener.fingerprint });
      if (node) satelliteListener.setRelay(createRelayServer({ masterKey: config.masterKey, mayRelay: (id) => node.mayRelay(id), server: app.server }));
      app.addHook('onReady', async () => { await satelliteListener.listen(); });
      app.addHook('onClose', async () => satelliteListener.close());
      dbGateway = createDbGateway({ db: injectedDb, registry, instancesRepo: repos.instances, isServed: (sid, uid) => satelliteHub?.serves(sid, uid) === true });
      satelliteHub = createSatelliteHub({ io: satelliteListener.io, userIo: gateway?.io ?? null, service: satService, bus, license, log: app.log, version: readProductVersion(), registry, dbGateway, getModulesSync: () => modulesSync, getMasters: () => masters, staleInstances: createStaleFilter({ instances: repos.instances }),
        serviceGateway: createServiceGateway({ exposure: exposureRef, registry, toolRuntime, listInstances: service.list, getInstanceAny: (id) => service.getDecrypted(id), getStorage: () => storage, usersFacade: repos.users ? createUsersFacade({ users: repos.users, crypto, groups: repos.groups, groupResolver: app.groupResolver }) : null, instancesService: service, hostedModules: (sid) => dbGateway.hostedModules(sid), owns: (sid, iid) => dbGateway.owns(sid, iid) }) });
      if (node && crypto) {
        masters = createMastersService({ node, service: satService, hub: satelliteHub, crypto, config, bus, log: app.log, version: readProductVersion(), ...(config.mastersOptions ?? {}) });
        await app.register(mastersRoutes, { masters, license });
        app.addHook('onReady', async () => {
          await masters.start();
          const c = node.lastChange; // prise de relais : journal, notifications et incidents
          if (c?.previous && c.reason !== 'BOOT') bus.emit({ type: node.kind === 'primary' ? 'core.master.failback' : 'core.master.failover', severity: 'warning', payload: { node: node.name, kind: node.kind, reason: c.reason, term: c.term } });
        });
        app.addHook('onClose', async () => masters.stop());
      }
      if (moduleCatalog && !secondaryNode) { // un secondaire en relais n'impose jamais sa liste de modules aux autres
        modulesSync = createModulesSync({ hub: satelliteHub, service: satService, catalog: moduleCatalog, registry, bus, log: app.log, version: readProductVersion() });
        app.addHook('onClose', async () => modulesSync.stop());
      }
      satelliteDeployer = createSatelliteDeployer({
        service: satService, hub: satelliteHub, bus, connectors, version: readProductVersion(), log: app.log,
        sshFederation: createSshFederation({ registry, listInstances: service.list, getInstanceAny: (id) => service.getDecrypted(id) }),
        dockerFederation: createDockerFederation({ registry, listInstances: service.list, getInstanceAny: (id) => service.getDecrypted(id) }),
        emitProgress: (p) => gateway?.io?.to('system:updater').emit('system.satellite.deploy.progress', p),
        defaultMaster: () => (config.satellitePublicHost ? { masterUrl: `https://${config.satellitePublicHost}:${satelliteListener.port}`, fingerprint: satelliteListener.fingerprint } : null),
        refOverride: () => String(process.env.OLOGICOS_SATELLITE_DEPLOY_REF ?? '').trim(), // ex. `main` : maître plus récent que son dernier tag
        imageOverride: () => String(process.env.OLOGICOS_SATELLITE_DEPLOY_IMAGE ?? '').trim(), // registre privé : évite la construction sur l'hôte
      });
      const satelliteMasterUpdate = createSatelliteMasterUpdater({
        service: satService, hub: satelliteHub, bus, connectors, log: app.log,
        dockerFederation: createDockerFederation({ registry, listInstances: service.list, getInstanceAny: (id) => service.getDecrypted(id) }),
        refOverride: () => String(process.env.OLOGICOS_SATELLITE_DEPLOY_REF ?? '').trim(),
        imageOverride: () => String(process.env.OLOGICOS_SATELLITE_DEPLOY_IMAGE ?? '').trim(),
      });
      await app.register(satelliteRoutes, { masters, masterUpdate: satelliteMasterUpdate, deployer: satelliteDeployer, channel: () => ({ port: satelliteListener.port, fingerprint: satelliteListener.fingerprint, publicHost: config.satellitePublicHost }), service: satService, hub: satelliteHub, license, version: readProductVersion(), listInstances: () => service.list({}), detachInstances: (id) => service.detachSatellite(id) });
      app.addHook('onClose', async () => satelliteHub.close());
      // Cascade : après la mise à jour du maître, ses satellites en retard suivent (opt-in `updater.cascadeSatellites`).
      if (settings) {
        satelliteCascade = createSatelliteCascade({ service: satService, hub: satelliteHub, masterUpdate: satelliteMasterUpdate, settings, license, updater, bus, log: app.log, version: readProductVersion(), autoAllowed: () => license.hasFeature('auto-updater'), timers: config.updaterOptions?.timers !== false });
        satelliteCascade.start();
        app.addHook('onClose', async () => satelliteCascade.stop());
      }
    }

    // Récepteur de traps SNMP : uniquement si port ET communautés sont configurés.
    let traps = null;
    if (config.snmpTrapPort) {
      traps = createTrapReceiver({ port: config.snmpTrapPort, communities: config.snmpTrapCommunities, bus, log: app.log });
      await traps.start();
    }

    if (!secondaryNode) { await updater?.init(); await moduleCatalog?.init(); }
    await scheduler?.start();
    expiryWatcher?.start(); // après les modules : incident-center est abonné au bus
    app.addHook('onClose', async () => {
      scheduler?.stop();
      traps?.stop();
      await connectors.close();
      await gateway?.close().catch(() => {});
    });
    app.decorate('modules', { registry, service, bus, scheduler, connectors, toolRuntime, io: gateway?.io });
    app.decorate('crypto', crypto);
  }

  // Route publique de santé
  app.get('/api/health', async (_req, reply) => {
    try {
      if (withDb) await pingDb();
      return { status: 'ok', db: withDb ? 'up' : 'disabled' };
    } catch {
      return reply.code(503).send({ status: 'degraded', db: 'down' });
    }
  });

  app.get('/api/health/active', async () => ({ status: 'active' }));
  app.get('/api/node', async () => nodeView(node));

  await registerFrontend(app, config.frontendDir);

  return app;
}

/**
 * Serveur minimal « installation » : santé + application web + routes de l'assistant utilisables sans MongoDB
 * (statut, test/enregistrement de l'URI). Aucune route métier, aucune authentification.
 */
export async function buildSetupServer({ config = defaultConfig, setup } = {}) {
  const app = Fastify({ logger: { level: config.logLevel }, trustProxy: config.trustProxy ?? false });
  app.setErrorHandler(genericServerErrors);
  await registerSecurityHeaders(app, config);
  await app.register(rateLimit, { global: false });
  app.get('/api/health', async () => ({ status: 'setup', db: 'down' })); // 200 : un conteneur en attente de configuration n'est pas « malade »
  await app.register(setupRoutes, { ...setup, config, service: null, registry: null, modulesDir: config.modulesDir, mongoConnected: () => false });
  await registerFrontend(app, config.frontendDir);
  return app;
}

/** Serveur d'un maître en veille (interface + relais vers le maître actif). */
export const buildStandbyServer = (o) => buildStandby({ ...o, registerSecurityHeaders });

/**
 * Vrai si ce fichier est le script lancé par Node. Ne pas comparer à `file://${argv[1]}` : sous Windows
 * (`C:\\…`) ou avec un espace dans le chemin, l'égalité est toujours fausse et le serveur sort sans rien faire.
 */
export function isEntryPoint(moduleUrl, argv1) {
  if (!argv1) return false;
  try {
    return moduleUrl === pathToFileURL(realpathSync(argv1)).href;
  } catch {
    return false;
  }
}

if (isEntryPoint(import.meta.url, process.argv[1])) {
  // Satellite et maître secondaire gèrent eux-mêmes leurs signaux d'arrêt.
  const guard = installProcessGuard({ signals: !['secondary', 'satellite'].includes(process.env.OLOGICOS_ROLE) });
  try {
    if (process.env.OLOGICOS_ROLE === 'secondary') await (await import('./satellite/secondary.js')).launchSecondary({ launch, buildServer, buildSetupServer, buildStandbyServer, log: console });
    else if (process.env.OLOGICOS_ROLE === 'satellite') await (await import('./satellite/runtime.js')).launchSatellite({ log: console });
    else guard.attach(await launch({ buildServer, buildSetupServer, buildStandbyServer, createNode, log: console }));
  } catch (e) {
    console.error(`\nDémarrage impossible : ${e.message}\n`);
    process.exit(1);
  }
}
