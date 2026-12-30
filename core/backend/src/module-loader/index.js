import { scopedUrl } from './scope.js';
import { createInstancesIndex } from './instances-index.js';
import { exposureFacade } from '../exposure/index.js';
import { createDockerFederation } from '../satellites/docker-federation.js';
import { readdir, readFile, access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { normalizeRoots } from '../config/module-roots.js';
import { Readable } from 'node:stream';
import Ajv from 'ajv';
import semver from 'semver';
import { readProductVersion } from '../satellite/version.js';
import { createUsersFacade } from './users-facade.js';
import { createScopedDb } from './scoped-db.js';
import { createWriteBuffer } from './write-buffer.js';
import { ensureCollectionIndexes } from './indexes.js';
import { runWithOrigin } from '../events/causality.js';
import { createMetrics } from './metrics.js';
import { slotErrors } from '../vault/slots.js';
import { createFanout } from './fanout.js';
import { sanitizeRelayAudits } from '../satellites/relay-audit.js';
import { createSshFederation } from './ssh-federation.js';
import { createDbFederation } from './db-federation.js';
import { createGitFederation, unavailableRepositories, mountRepositoryRoutes } from './git-federation.js';

export const SUPPORTED_API_VERSION = 1;
/** Types d'événements émis par le cœur (catalogue `ctx.catalog`). */
export const CORE_EVENT_TYPES = ['core.vault.credential_expiring', 'core.vault.credential_expired', 'core.vault.credential_restored', 'core.job.failed', 'core.job.recovered', 'core.snmp.trap', 'core.mcp.audit', 'core.mcp.denied', 'core.export', 'core.integration.failed', 'core.integration.recovered', 'core.instance.removed', 'core.exposure.changed'];
const RESERVED_IDS = new Set(['ologicos', 'core', 'system', 'api', 'mcp', 'vault']);
const SCHEMA_URL = new URL('../../../shared/schemas/module.schema.json', import.meta.url);

const exists = (p) => access(p).then(() => true, () => false);

/** Contrôles que JSON Schema ne peut pas exprimer. Retourne la liste d'erreurs. */
export function semanticErrors(manifest, dirName) {
  const errs = [];
  if (RESERVED_IDS.has(manifest.id)) errs.push(`id "${manifest.id}" réservé au cœur`);
  if (manifest.id !== dirName) errs.push(`id "${manifest.id}" différent du nom de dossier "${dirName}"`);
  if (manifest.apiVersion > SUPPORTED_API_VERSION) errs.push(`apiVersion ${manifest.apiVersion} non supportée (max ${SUPPORTED_API_VERSION})`);
  const dup = (arr, what) => arr.length !== new Set(arr).size && errs.push(`${what} en double`);
  if (manifest.satellite?.placement?.modes?.length) {
    if (manifest.singleton) errs.push('satellite.placement : incompatible avec un module singleton');
    if (manifest.satellite.supported === false) errs.push('satellite.placement : incompatible avec satellite.supported = false');
  }
  dup(manifest.instanceConfig.schema.map((f) => f.key), 'clés de configuration');
  dup((manifest.interactions ?? []).map((i) => i.module), 'modules d\'interactions');
  if (manifest.interactions?.some((i) => i.module === manifest.id)) errs.push('interactions : un module ne peut pas interagir avec lui-même');
  dup((manifest.jobs ?? []).map((j) => j.id), 'ids de jobs');
  dup((manifest.mcp?.tools ?? []).map((t) => t.name), 'noms d\'outils MCP');
  for (const t of manifest.mcp?.tools ?? []) {
    if (!t.name.startsWith(`${manifest.id.replaceAll('-', '_')}_`)) {
      errs.push(`outil MCP "${t.name}" doit commencer par "${manifest.id.replaceAll('-', '_')}_"`);
    }
  }
  for (const t of manifest.mcp?.tools ?? []) {
    // Un outil qui écrit doit dire s'il exige une approbation humaine : pas de « non destructif » par oubli.
    if (!t.noInstance && t.readOnly !== true && typeof t.destructive !== 'boolean') errs.push(`outil MCP "${t.name}" : déclarer readOnly: true, destructive: true ou destructive: false (écriture bénigne)`);
    if (t.noInstance && t.readOnly !== true && t.destructive !== true) errs.push(`outil MCP "${t.name}" : noInstance exige readOnly: true ou destructive: true`);
    for (const v of t.verify ?? []) {
      const target = (manifest.mcp?.tools ?? []).find((x) => x.name === v.tool);
      if (target?.readOnly !== true) errs.push(`outil MCP "${t.name}" : verify doit désigner un outil readOnly du même module`);
    }
    if (t.approvalSecrets) {
      const props = Object.keys(t.inputSchema?.properties ?? {});
      if (t.destructive !== true || t.readOnly === true) errs.push(`outil MCP "${t.name}" : approvalSecrets exige destructive: true`);
      if ([...t.approvalSecrets.fields, ...t.approvalSecrets.bind].some((k) => !props.includes(k))) errs.push(`outil MCP "${t.name}" : approvalSecrets référence un argument absent de inputSchema`);
      if (t.approvalSecrets.fields.some((k) => (t.inputSchema?.required ?? []).includes(k))) errs.push(`outil MCP "${t.name}" : un champ approvalSecrets ne peut pas être requis dans inputSchema`);
    }
  }
  for (const t of manifest.mcp?.tools ?? []) {
    const r = t.satelliteRoute; if (!r) continue;
    const props = Object.keys(t.inputSchema?.properties ?? {});
    if (!t.noInstance) errs.push(`outil MCP "${t.name}" : satelliteRoute exige noInstance`);
    if (!!r.refArg === !!r.instanceArg) errs.push(`outil MCP "${t.name}" : satelliteRoute exige exactement un de refArg / instanceArg`);
    for (const k of [r.refArg, r.instanceArg]) if (k && !props.includes(k)) errs.push(`outil MCP "${t.name}" : satelliteRoute référence un argument absent de inputSchema`);
    if (r.instanceArg && (t.inputSchema?.required ?? []).includes(r.instanceArg)) errs.push(`outil MCP "${t.name}" : l'argument satelliteRoute.instanceArg doit être facultatif`);
  }
  for (const r of manifest.mcp?.resources ?? []) {
    if (!r.uriTemplate.startsWith(`${manifest.id}://`)) errs.push(`ressource MCP "${r.uriTemplate}" doit commencer par "${manifest.id}://"`);
    if (!r.uriTemplate.includes('{instanceId}')) errs.push(`ressource MCP "${r.uriTemplate}" doit contenir {instanceId}`);
    if (/\{(?!\w+\})/.test(r.uriTemplate)) errs.push(`ressource MCP "${r.uriTemplate}" : variable mal formée`);
  }
  const pocket = manifest.ui?.pocket;
  if (pocket) {
    const tools = new Set((manifest.mcp?.tools ?? []).map((t) => t.name));
    dup((pocket.quickActions ?? []).map((a) => a.id), 'ids d\'actions rapides Pocket');
    for (const a of pocket.quickActions ?? []) if (!tools.has(a.tool)) errs.push(`action rapide "${a.id}" : outil MCP "${a.tool}" non déclaré`);
    if (pocket.incidents && (pocket.incidents.list.includes('..') || pocket.incidents.ack.includes('..'))) errs.push('ui.pocket.incidents : chemin invalide');
  }
  for (const e of manifest.events ?? []) if (!e.startsWith(`${manifest.id}.`)) errs.push(`événement "${e}" doit commencer par "${manifest.id}."`);
  const declared = new Set(manifest.events ?? []);
  dup((manifest.alertDefinitions ?? []).map((d) => d.eventKey), 'eventKey d\'alertDefinitions');
  for (const d of manifest.alertDefinitions ?? []) {
    if (!d.eventKey.startsWith(`${manifest.id}.`)) errs.push(`alerte "${d.eventKey}" doit commencer par "${manifest.id}."`);
    else if (!declared.has(d.eventKey)) errs.push(`alerte "${d.eventKey}" absente de events`);
    const t = d.defaultThreshold;
    if (t && ((t.min !== undefined && t.value < t.min) || (t.max !== undefined && t.value > t.max))) errs.push(`alerte "${d.eventKey}" : seuil par défaut hors bornes`);
  }
  const prov = manifest.copilot?.provisioning;
  if (prov) {
    const fields = new Map(manifest.instanceConfig.schema.map((f) => [f.key, f]));
    const tool = (manifest.mcp?.tools ?? []).find((t) => t.name === prov.healthTool);
    if (prov.healthTool && (!tool || tool.readOnly !== true)) errs.push(`copilot.provisioning.healthTool "${prov.healthTool}" doit être un outil MCP readOnly du module`);
    for (const [k, v] of Object.entries(prov.instanceConfig)) {
      const f = fields.get(k);
      if (!f) errs.push(`copilot.provisioning.instanceConfig : champ "${k}" absent du schéma`);
      else if ((f.type === 'secret' || f.encrypted === true) && v !== '{secret}') errs.push(`copilot.provisioning.instanceConfig : le secret "${k}" doit valoir "{secret}"`);
      else if (typeof v === 'string' && /\{(?!host\}|port\}|secret\}|name\})[^}]*\}/.test(v)) errs.push(`copilot.provisioning.instanceConfig : placeholder inconnu dans "${k}"`);
    }
    for (const f of manifest.instanceConfig.schema) {
      if (f.required && f.default === undefined && !(f.key in prov.instanceConfig)) errs.push(`copilot.provisioning.instanceConfig : champ requis "${f.key}" non renseigné`);
    }
  }
  const recipes = manifest.copilot?.recipes ?? [];
  dup(recipes.map((r) => r.id), 'ids de recettes copilot');
  const ownTools = new Set((manifest.mcp?.tools ?? []).map((t) => t.name));
  for (const r of recipes) {
    // Outils d'autres modules ou du cœur autorisés (chaînes inter-modules) : le catalogue autorisé les intersecte à l'exécution.
    if (!r.tools.some((t) => ownTools.has(t))) errs.push(`copilot.recipes "${r.id}" : doit utiliser au moins un outil du module`);
  }
  // Seul un module sans instance à configurer (`singleton`) peut se déployer sans décrire l'instance à créer.
  if (manifest.deploy && !manifest.deploy.instanceMap && !manifest.singleton) errs.push('deploy.instanceMap requis');
  const files = manifest.federation?.files;
  if (files) {
    const keys = new Set(manifest.instanceConfig.schema.map((f) => f.key));
    for (const k of Object.values(files)) if (!keys.has(k)) errs.push(`federation.files : champ "${k}" absent du schéma`);
  }
  for (const g of manifest.instanceConfig.featureGates ?? []) if (!manifest.instanceConfig.schema.some((f) => f.key === g.field)) errs.push(`featureGates : champ "${g.field}" absent du schéma`);
  errs.push(...slotErrors(manifest));
  for (const f of manifest.instanceConfig.schema) {
    if (f.type === 'select' && !f.options?.length) errs.push(`champ ${f.key}: select sans options`);
  }
  return errs;
}

/**
 * Auto-découverte de <racine>/* pour chaque racine de `modulesDir` (string ou liste : modules, modules-homelab, modules-pro…).
 * Un id présent dans deux racines : la première gagne, la seconde est ignorée (erreur journalisée). Un module invalide est consigné en erreur,
 * jamais fatal pour le cœur. Retourne le registre (Map moduleId → entrée).
 */
/** Principal d'un appel `ctx.mcp` : borné par `modules` / `role` quand le module agit pour un utilisateur ou une clé. */
export function principalFor(moduleId, o = {}) {
  return {
    type: 'internal', moduleId, name: `${moduleId}:${o.actor ?? 'system'}`,
    // Une liste explicite s'applique telle quelle : vide = aucun module, jamais « tous ».
    modules: Array.isArray(o.modules) ? o.modules : ['*'], readOnly: o.readOnly === true,
    ...(o.role ? { role: String(o.role) } : {}),
    // Utilisateur pour qui on agit : borne les instances privées des autres (absent = service interne, non filtré).
    ...(o.userId ? { userId: String(o.userId) } : {}),
    ...(o.internal === true ? { internal: true } : {}),
  };
}

export async function loadModules({ app, modulesDir, registry = new Map(), bus, crypto, db, getInstance, getScheduler = () => null, connectors = null, definitionsRepo, toolRuntime = null, getIo = () => null, listInstances = null, getInstanceAny = null, clientMessages = null, metricsTtlDays = 7, getSystemPolicy = () => ({ confirmDestructiveTools: true }), integrations = null, alerts = null, license = null, instancesService = null, users = null, storage = null, listeners = null, sshServer = null, include = null, getRemote = () => null, bridges = null, realtimeRouter = null, sso = null, groups = null, groupResolver = null, exposure = null, moduleCatalog = null, deployments = null, alertFanout = null, userNotifier = null, vault = null, scope = null, coreVersion = readProductVersion() }) {
  // Tampon d'écriture partagé : insertions groupées des collections de métriques déclarées (flush 2 s / 50 docs, final à l'arrêt).
  const writeBuffer = db ? createWriteBuffer({ log: app.log }) : null;
  if (writeBuffer) app.addHook('onClose', async () => { await writeBuffer.stop(); });
  const validate = new Ajv({ allErrors: true, strict: false }).compile(JSON.parse(await readFile(SCHEMA_URL, 'utf8')));
  const log = app.log;
  const usersFacade = users ? createUsersFacade({ users, crypto, groups, groupResolver }) : null;
  // Partagé entre modules : les fournisseurs s'y enregistrent, les consommateurs le lisent (l'ordre de chargement est indifférent).
  const gitFederation = !bridges && listInstances ? createGitFederation({ registry, listInstances }) : null;

  const found = new Map(); // id → { dir, root }
  const perRoot = {};
  for (const root of normalizeRoots(modulesDir)) {
    const names = (await readdir(root, { withFileTypes: true }).catch(() => []))
      .filter((d) => d.isDirectory() && !d.name.startsWith('_') && !d.name.startsWith('.') && (!include || include.includes(d.name)))
      .map((d) => d.name);
    for (const name of names) {
      if (!(await exists(path.join(root, name, 'module.json')))) continue; // pas un module (ex. dossier d'un module déplacé)
      if (found.has(name)) { log.error({ moduleId: name, ignored: path.join(root, name), kept: found.get(name).dir }, 'module en double entre racines : ignoré'); continue; }
      found.set(name, { dir: path.join(root, name), root: path.basename(root) });
      perRoot[path.basename(root)] = (perRoot[path.basename(root)] ?? 0) + 1;
    }
  }
  if (!include) log.info({ perRoot }, 'modules découverts par racine');
  const dirs = [...found.keys()].sort();

  for (const dirName of dirs) {
    const { dir, root: rootName } = found.get(dirName);
    const entry = { moduleId: dirName, dir, root: rootName, manifest: null, status: 'error', error: null, handlers: { jobs: {}, mcp: {} } };
    registry.set(dirName, entry);
    try {
      const manifestPath = path.join(dir, 'module.json');
      if (!(await exists(manifestPath))) { registry.delete(dirName); continue; } // pas un module
      let manifest;
      try { manifest = JSON.parse(await readFile(manifestPath, 'utf8')); } catch (e) { throw new Error(`module.json illisible : ${e.message}`); }

      if (!validate(manifest)) {
        throw new Error('manifeste invalide : ' + validate.errors.map((e) => `${e.instancePath || '/'} ${e.message}`).join('; '));
      }
      const sem = semanticErrors(manifest, dirName);
      if (sem.length) throw new Error('manifeste invalide : ' + sem.join('; '));
      entry.manifest = manifest;
      // Avant tout import du backend : un module écrit pour un cœur plus récent n'est pas exécuté.
      if (manifest.minCoreVersion && semver.valid(coreVersion) && semver.lt(coreVersion, manifest.minCoreVersion)) {
        throw new Error(`OlogicOS ${manifest.minCoreVersion} requis (version installée : ${coreVersion})`);
      }

      const backendIndex = path.join(dir, 'backend', 'index.js');
      if (await exists(backendIndex)) {
        const mod = await import(scopedUrl(pathToFileURL(backendIndex).href, scope));
        if (typeof mod.register !== 'function') throw new Error('backend/index.js doit exporter register(ctx)');
        const declaredEvents = new Set(manifest.events ?? []);
        // Routes publiques (sans JWT) : uniquement celles déclarées au manifeste, jamais un chemin libre.
        for (const r of manifest.publicRoutes ?? []) app.modulePublicRoutes?.add(`${r.method} /api/modules/${manifest.id}${r.path}`);

        let returned;
        let registerError = null;
        await app.register(async (scope) => {
          // Un module en erreur (ex. register() partiel) ne sert plus aucune route.
          scope.addHook('onRequest', async (_req, reply) => {
            if (entry.status !== 'loaded') return reply.code(503).send({ error: 'module_unavailable' });
          });
          // Routes d'une instance déléguée à un satellite : relayées là-bas, APRÈS les contrôles de rôle propres à chaque route
          // (le crochet est ajouté en dernier `preHandler`). JWT, RBAC cœur et validation du corps ont déjà été appliqués ici.
          scope.addHook('onRoute', (opts) => {
            const full = String(opts.url ?? ''); const pre = `/api/modules/${manifest.id}`;
            const url = full.startsWith(pre) ? full.slice(pre.length) : full; // `opts.url` inclut le préfixe du module
            // Routes d'instance : `/instances/:id/…` ou `/:instanceId/…` (convention de windows, printers…).
            const paramName = /^\/(?:instances\/)?:(id|instanceId)(?:\/|$)/.exec(url)?.[1] ?? null;
            const byParam = paramName !== null;
            // POST dont l'instance est dans le corps (`instanceId`) : `/test-connection` et les routes déclarées `satellite.bodyInstanceRoutes`.
            const bodyRoute = opts.method === 'POST' && (url === '/test-connection' || (manifest.satellite?.bodyInstanceRoutes ?? []).includes(url));
            if (!byParam && !bodyRoute) return;
            const relay = async (req, reply) => {
              const hub = getRemote();
              if (!hub || !instancesService) return;
              const iid = byParam ? req.params?.[paramName] : (typeof req.body?.instanceId === 'string' ? req.body.instanceId : null);
              // Test d'une configuration pas encore enregistrée : le site est choisi par l'en-tête `x-ologicos-run-on` (hors corps, que les
              // schémas des modules refusent). Mêmes contrôles qu'à la création (licence, module délégable, satellite non révoqué).
              let draftSat = null;
              if (!iid && bodyRoute && url === '/test-connection' && typeof req.headers['x-ologicos-run-on'] === 'string' && req.headers['x-ologicos-run-on']) {
                try { draftSat = await instancesService.checkSatellite(manifest, req.headers['x-ologicos-run-on']); }
                catch (e) { return reply.code(e.statusCode ?? 400).send({ error: e.code ?? 'SATELLITE_INVALID', message: e.code ?? 'SATELLITE_INVALID' }); }
              }
              if (!iid && !draftSat) return;
              let pub = { moduleId: manifest.id, satelliteId: draftSat };
              if (iid) { try { pub = await instancesService.get(iid); } catch { return; } } // introuvable : la route répond elle-même 404
              if (pub.moduleId !== manifest.id || !pub.satelliteId) return;
              if (!hub.isOnline(pub.satelliteId)) return reply.code(503).send({ error: 'SATELLITE_OFFLINE', message: 'SATELLITE_OFFLINE' });
              const ct = String(req.headers['content-type'] ?? '');
              if (req.body !== undefined && req.body !== null && !/^application\/json/i.test(ct)) return reply.code(415).send({ error: 'SATELLITE_UNSUPPORTED', message: 'SATELLITE_UNSUPPORTED' });
              const u = req.currentUser ?? {};
              try {
                if (u.id || u._id) hub.noteUser?.(pub.satelliteId, String(u._id ?? u.id)); // avant le relais : le module peut émettre en cours de requête
                const r = await hub.httpRelay(pub.satelliteId, {
                  moduleId: manifest.id, method: req.method, url: req.raw.url,
                  body: req.body === undefined || req.body === null ? undefined : JSON.stringify(req.body),
                  user: { _id: String(u._id ?? u.id ?? ''), id: String(u._id ?? u.id ?? ''), role: u.role ?? null, email: u.email ?? null, allowedModules: u.allowedModules ?? '*' },
                  instance: iid ? await getInstance(iid, manifest.id) : null,
                });
                for (const a of sanitizeRelayAudits(manifest.id, r.audits, { satelliteId: pub.satelliteId, instanceId: iid })) app.audit?.(req, a.action, { target: a.target, outcome: a.outcome, meta: a.meta });
                if (r.stream) return reply.code(r.status).headers(r.headers).send(Readable.from(r.stream)); // grosse réponse : tirée par morceaux
                return reply.code(r.status).headers(r.headers).send(Buffer.from(r.body, 'base64'));
              } catch (e) {
                const timeout = e.message === 'SATELLITE_TIMEOUT';
                return reply.code(timeout ? 504 : 502).send({ error: timeout ? 'SATELLITE_TIMEOUT' : 'SATELLITE_ERROR', message: timeout ? 'SATELLITE_TIMEOUT' : 'SATELLITE_ERROR' });
              }
            };
            opts.preHandler = [].concat(opts.preHandler ?? [], relay);
          });
          const ctx = {
            moduleId: manifest.id,
            router: scope,
            // Seuls les connecteurs déclarés dans module.json sont accessibles (moindre privilège).
            // `exec` dans un conteneur : réservé aux modules qui ont déjà l'accès fédéré aux hôtes Docker.
            connectors: connectors ? connectors.forModule(manifest.connectors ?? [], { dockerExec: manifest.permissions?.includes('docker:federate') === true }) : {},
            db: createScopedDb(db, manifest.id, { buffer: writeBuffer, buffered: new Set((manifest.collections ?? []).map((c) => c.name)) }),
            events: {
              /** emit(type, payload, { instanceId, severity, persist }) — ne jamais mettre de secret dans payload. */
              emit(type, payload = {}, opts = {}) {
                if (!declaredEvents.has(type)) throw new Error(`Événement non déclaré dans module.json : ${type}`);
                return bus.emit({
                  type, payload, moduleId: manifest.id,
                  instanceId: opts.instanceId ?? payload.instanceId ?? null,
                  severity: opts.severity, persist: opts.persist,
                });
              },
              on: (type, fn) => bus.on(type, fn),
            },
            scheduler: {
              runNow: (jobId, instanceId) => {
                const s = getScheduler();
                if (!s) throw new Error('Planificateur indisponible');
                return s.runNow(manifest.id, jobId, instanceId);
              },
            },
            crypto: {
              encrypt: (v, aad = '') => crypto.encrypt(v, `${manifest.id}:${aad}`),
              decrypt: (p, aad = '') => crypto.decrypt(p, `${manifest.id}:${aad}`),
            },
            logger: log.child({ module: manifest.id }),
            getInstance: (id) => getInstance(id, manifest.id),
            /** Seuil d'alerte de l'instance : `thresholdOverride ?? defaultThreshold.value ?? null` (alerte déclarée par CE module). */
            getInstanceAlertThreshold: (instanceId, eventKey) => (alerts ? alerts.threshold(manifest.id, String(instanceId), eventKey) : Promise.resolve(null)),
          };
          // Permissions explicites du manifeste (`permissions`) : le cœur n'ouvre ces services qu'à la demande.
          const perms = new Set(manifest.permissions ?? []);
          if (perms.has('mcp:invoke') && toolRuntime) {
            const principalOf = (o) => principalFor(manifest.id, o);
            ctx.mcp = {
              /** Outils MCP visibles : [{ name, moduleId|null, description, inputSchema, readOnly, destructive }]. */
              listTools: (o = {}) => toolRuntime.describeTools(principalOf(o)),
              /** `role` / `modules` : droits de l'utilisateur pour qui le module agit (outils cœur d'administration réservés au rôle admin). */
              /** callTool(name, args, { actor, modules, role, readOnly, internal, signal }) → { found, isError, value|message, durationMs }. `internal: true` ouvre les outils déclarés `internal`. */
              callTool: (name, args, o = {}) => toolRuntime.callTool(principalOf(o), name, args ?? {}, { signal: o.signal }),
              /** Test à blanc avant approbation : { ok } | { ok:false, message } (droits, schéma, jetons, validations de création). */
              precheck: (name, args, o = {}) => toolRuntime.precheck(principalOf(o), name, args ?? {}),
            };
          }
          if (perms.has('mcp:guard') && toolRuntime) {
            /** guard({ tools, check({ tool, instanceId }) → null | { message } }) : refuse ces outils aux autres appelants. */
            ctx.mcp = { ...ctx.mcp, guard: (spec) => toolRuntime.addGuard(manifest.id, spec) };
          }
          if (perms.has('integrations:use') && integrations) {
            /** Hub d'intégrations du cœur : notify / email.send / storage.* / list. Jamais de configuration ni de secret côté module. */
            ctx.integrations = integrations.facadeFor(manifest.id);
          }
          if (perms.has('notifications:deliver') && alertFanout) {
            /** onAlert({ users, deliver }) : alertes destinées aux comptes rendus par `users()`, mêmes règles que le Web Push. */
            ctx.notifications = {
              onAlert: (spec) => {
                const off = alertFanout(spec);
                // `deliverAction(userId, notice)` facultatif : actions à traiter (voir `notifications:user`).
                const offAction = spec.deliverAction && userNotifier?.addTransport((user, notice) => spec.deliverAction(String(user._id), notice));
                const stop = () => { off(); offAction?.(); };
                app.addHook('onClose', async () => stop());
                return stop;
              },
            };
          }
          if (perms.has('notifications:user') && userNotifier) {
            /** notifyUser(userId, { ref, expiresAt, title, body, actions, token }) : action à traiter par ce compte. */
            ctx.notifications = { ...ctx.notifications, notifyUser: (userId, notice) => userNotifier.notify(manifest.id, userId, notice) };
          }
          if (perms.has('alerts:read') && alerts) {
            /** Politique d'alerte effective d'une instance (lecture seule, sans secret) : null si l'alerte n'est pas déclarée. */
            ctx.alerts = { resolve: (moduleId, instanceId, eventType) => alerts.resolve(moduleId, instanceId, eventType) };
          }
          if (vault && perms.has('certificates:publish')) {
            /** Écrit dans le coffre des certificats marqués `managedBy` = ce module ; il ne peut toucher à aucune autre entrée. */
            ctx.certificates = {
              publish: (input) => vault.publishManaged(manifest.id, input),
              remove: (id) => vault.removeManaged(manifest.id, id),
            };
          }
          if (vault && perms.has('certificates:consume')) {
            /** Certificats gérés et partagés du coffre. `resolve` rend la clé privée : usage backend seul. */
            ctx.certificates = { ...ctx.certificates, list: () => vault.listManaged(), resolve: (id) => vault.resolveManaged(id), onChange: (fn) => vault.onManagedChange(fn) };
          }
          if (listeners && perms.has('acme:http01')) {
            /** Réponses aux défis ACME HTTP-01 sur le port 80, partagé avec les sites existants. */
            ctx.acmeChallenge = { set: (token, keyAuthorization) => listeners.setChallenge(token, keyAuthorization), clear: (token) => listeners.clearChallenge(token) };
          }
          if (perms.has('instances:read') && (listInstances || bridges?.instancesIndex)) {
            /** Index lecture seule des cibles (hôte + ports) des instances de tous les modules chargés : sans config ni secret. Sur un satellite : pont vers le maître. */
            ctx.instancesIndex = bridges?.instancesIndex ? bridges.instancesIndex(manifest.id) : createInstancesIndex({ registry, listInstances, getInstanceAny });
          }
          if (perms.has('exposure:read') && (exposure || bridges?.exposure)) {
            /** Expositions ACTIVES déclarées par les modules (`exposes[]`, opt-in par instance) : hôte, port, protocole, sous-domaine ; sans config ni secret. Sur un satellite : expositions des instances qu'il exécute. */
            ctx.exposure = bridges?.exposure ? bridges.exposure(manifest.id) : exposureFacade(exposure, bus);
          }
          if (usersFacade || bridges?.users) {
            /** Comptes (lecture seule / identification) : maître = repo local ; satellite = pont vers le maître (`satellites/service-gateway.js`), qui borne aux comptes autorisés des instances du satellite. */
            const facade = bridges?.users ? bridges.users(manifest.id) : usersFacade;
            const pick = (names) => Object.fromEntries(names.map((n) => [n, facade[n] ?? (async () => { throw Object.assign(new Error('Indisponible sur un satellite'), { code: 'UNAVAILABLE_ON_SATELLITE' }); })]));
            // `users:resolve` : droits courants d'un compte (ni hash ni secret 2FA) ; `users:verify` : mot de passe du portail (`{ ok }`, jamais de hash) ;
            // `users:credential` : hash NT (NTLM), chiffré dans la fiche, jamais exposé par une API.
            const names = [...(perms.has('users:resolve') ? ['resolve', 'resolveGroup'] : []), ...(perms.has('users:verify') ? ['verifyPassword', 'verifyAppPassword'] : []), ...(perms.has('users:credential') ? ['setNtHash', 'getNtHash', 'clearNtHash'] : [])];
            if (names.length) ctx.users = pick(names);
          }
          if (perms.has('license:read') && license) {
            /** Édition & quotas (lecture seule) : getStatus(), hasFeature(key), canAddInstance(). Aucune clé, aucune écriture. */
            ctx.license = license.forModule();
          }
          if (perms.has('instances:manage') && !instancesService && bridges?.instances) {
            /** Satellite : seule la mise à jour de configuration d'une instance hébergée par CE satellite est relayée au maître (création et suppression : console seulement). */
            ctx.instances = bridges.instances(manifest.id);
          }
          if (perms.has('instances:manage') && instancesService) {
            /** Cycle de vie des instances DU PRÉSENT module uniquement (moduleId imposé) : quota de licence, validation du manifeste, hooks du scheduler. */
            ctx.instances = {
              /** `ownerId` : instance PRIVÉE à ce compte (propriétaire + admin) ; sans lui, instance système partagée. */
              create: async ({ name, config, tags, ownerId } = {}) => (ownerId
                ? instancesService.create(manifest.id, { name, config, tags, visibility: 'private' }, { _id: String(ownerId) })
                : instancesService.create(manifest.id, { name, config, tags }, null)),
              /** Met à jour la configuration d'une instance du présent module (champs listés seulement ; `null` efface un secret). Jamais le nom, le placement ni la visibilité. */
              update: async (id, { config } = {}) => {
                const inst = await instancesService.get(String(id));
                if (inst.moduleId !== manifest.id) throw Object.assign(new Error('Instance introuvable'), { statusCode: 404 });
                return instancesService.update(String(id), { config }, null);
              },
              remove: async (id) => {
                const inst = await instancesService.get(String(id));
                if (inst.moduleId !== manifest.id) throw Object.assign(new Error('Instance introuvable'), { statusCode: 404 });
                return instancesService.remove(String(id));
              },
            };
          }
          if (perms.has('storage:provision') && instancesService) {
            /** Crée UNIQUEMENT une source S3 du gestionnaire de fichiers (module `file-manager`, transport `s3`) : liste blanche des champs, accès opérateur/IA/partage forcés à `none` (à ouvrir par un administrateur), secret chiffré et quota de licence par le service d'instances. */
            ctx.storageProvision = {
              createS3Source: async ({ name, endpoint, region = 'us-east-1', bucket, accessKeyId, secretAccessKey, forcePathStyle = true, basePrefix } = {}, { user = null } = {}) => {
                const str = (v, max) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
                const cfg = { transport: 's3', endpoint: str(endpoint, 300), region: str(region, 60), bucket: str(bucket, 80), accessKeyId: str(accessKeyId, 200), forcePathStyle: forcePathStyle !== false, operatorAccess: 'none', aiAccess: 'none', serveAccess: 'none', shareAccess: 'none' };
                if (basePrefix) cfg.basePrefix = str(basePrefix, 200);
                if (!str(name, 80) || !cfg.endpoint || !cfg.bucket || !cfg.accessKeyId || !str(secretAccessKey, 300)) throw Object.assign(new Error('Paramètres invalides'), { statusCode: 400 });
                if (!/^https?:\/\//.test(cfg.endpoint)) throw Object.assign(new Error('Paramètres invalides'), { statusCode: 400 });
                const creator = user && (user._id ?? user.id) ? { _id: user._id ?? user.id } : null;
                return instancesService.create('file-manager', { name, config: { ...cfg, secretAccessKey }, visibility: 'private' }, creator);
              },
            };
          }
          if (perms.has('databases:resolve') && bridges?.databases) {
            ctx.databases = bridges.databases(manifest.id); // satellite : relayé par le maître (bases référencées par les instances de ce satellite)
          } else if (perms.has('databases:resolve') && listInstances && getInstanceAny) {
            /** Bases PostgreSQL/MongoDB déclarées par `federation.database` : `list()` sans secret, `resolve(id)` avec identifiants déchiffrés (backend uniquement, jamais renvoyés ni journalisés). Non délégable aux satellites. */
            ctx.databases = createDbFederation({ registry, listInstances, getInstanceAny });
          }
          if (perms.has('system:policy')) {
            /** Politique globale (Paramètres système), lue à chaud : `{ confirmDestructiveTools }`. Lecture seule, sans secret. */
            ctx.policy = { get: () => ({ confirmDestructiveTools: getSystemPolicy().confirmDestructiveTools !== false }) };
          }
          if (perms.has('events:subscribe')) {
            /** Écoute TOUS les événements du bus (enveloppe complète + `origin` non énumérable). Retourne la fonction de désabonnement. */
            ctx.events.onAny = (fn) => bus.onAny(fn);
            /** Exécute fn dans un contexte de causalité { runId, depth } : les événements émis en héritent. */
            ctx.causality = { run: (origin, fn) => runWithOrigin(origin, fn), current: (ev) => ev?.origin ?? null };
          }
          if (perms.has('catalog:read')) {
            ctx.catalog = {
              /** Événements déclarés par les modules chargés + ceux du cœur : [{ moduleId|null, type, label? }] (`label` {fr,en} des `alertDefinitions`). */
              listEvents: () => [
                ...CORE_EVENT_TYPES.map((type) => ({ moduleId: null, type })),
                ...[...registry.values()].filter((e) => e.status === 'loaded').flatMap((e) => (e.manifest.events ?? []).map((type) => {
                  const label = e.manifest.alertDefinitions?.find((a) => a.eventKey === type)?.label;
                  return { moduleId: e.moduleId, type, ...(label ? { label } : {}) };
                })),
              ],
            };
          }
          if (perms.has('modules:manage')) {
            /** Catalogue de modules : `list`, `refresh`, `plan`, `apply`, `status`, `history`. Installer un module revient à exécuter du code : réservé aux modules livrés avec le cœur (`modules/`), sur le maître. */
            if (rootName === 'modules' && moduleCatalog) {
              ctx.moduleCatalog = Object.fromEntries(['list', 'refresh', 'plan', 'apply', 'status', 'history'].map((k) => [k, (...a) => moduleCatalog[k](...a)]));
            } else log.error({ module: manifest.id }, 'Permission « modules:manage » refusée : réservée aux modules du cœur, sur la console maître');
          }
          if (perms.has('deployments:manage')) {
            /**
             * Moteur de déploiement d'applications (`instances/deploy.js`) : `targets`, `start`, `get`, `list`, `cleanup`, `lxcOptions`, `validateRecipe`, `onFinished`, `modules`.
             * Exécuter une recette revient à agir en root sur les machines déclarées : réservé aux modules livrés avec le cœur (`modules/`), sur le maître.
             * Le module vérifie les rôles et transmet toujours l'utilisateur appelant (`user`), qui borne les cibles visibles.
             */
            if (rootName === 'modules' && deployments) ctx.deployments = deployments;
            else log.error({ module: manifest.id }, 'Permission « deployments:manage » refusée : réservée aux modules du cœur, sur la console maître');
          }
          if (perms.has('metrics:read')) {
            /** Lecture seule des collections de métriques déclarées par les modules chargés : listSources(), collection(moduleId, name). */
            ctx.metrics = createMetrics({ db, registry, listInstances });
          }
          if (perms.has('realtime:user')) {
            ctx.realtime = {
              /** Émet vers les sockets d'UN utilisateur (jamais le bus : rien n'est persisté ni diffusé au module). */
              emitToUser(userId, type, payload = {}) {
                if (!declaredEvents.has(type)) throw new Error(`Événement non déclaré dans module.json : ${type}`);
                if (bridges?.realtime) return bridges.realtime.emit(manifest.id, String(userId), type, payload); // satellite : relayé par le maître
                getIo()?.to(`user:${userId}`).emit('user-event', { type, moduleId: manifest.id, ts: Date.now(), payload });
              },
            };
          }
          if (perms.has('satellites:fanout') && instancesService) {
            /** Vues globales : rejoue une route du module sur les satellites qui l'hébergent. Absent sur un satellite (la requête arrive déjà « locale »). */
            ctx.satellites = createFanout({ moduleId: manifest.id, registry, instancesService, getInstance: (id) => getInstance(id, manifest.id), getRemote });
          }
          if (perms.has('ssh:federate') && (bridges?.federation || (listInstances && getInstanceAny))) {
            ctx.federation = bridges?.federation ? bridges.federation(manifest.id) : createSshFederation({ registry, listInstances, getInstanceAny });
          }
          if (perms.has('docker:federate') && (bridges?.dockerHosts || (listInstances && getInstanceAny))) {
            /** Hôtes Docker déclarés (`federation.docker`) : `list()` sans secret, `resolve(id)` = cible déchiffrée du connecteur `docker` (backend seul). Équivaut à root sur ces hôtes. Sur un satellite : pont, hôtes assignés à ce satellite seulement. */
            ctx.dockerHosts = bridges?.dockerHosts ? bridges.dockerHosts(manifest.id) : createDockerFederation({ registry, listInstances, getInstanceAny });
          }
          if (perms.has('git:provide') && (gitFederation || bridges)) {
            /** Fournit ses dépôts aux autres modules : `register({ repos, branches, resolve, readFile, archive })`, `moduleId` imposé. Sans effet sur un satellite. */
            ctx.gitProvider = { register: (provider) => gitFederation?.register(manifest.id, provider) };
          }
          if (perms.has('git:consume') && (gitFederation || bridges)) {
            /** Lecture des dépôts des modules fournisseurs, droits de l'appelant appliqués ; routes `/git/*` montées pour l'interface. Jamais de jeton. */
            ctx.repositories = gitFederation ? gitFederation.facade : unavailableRepositories();
            mountRepositoryRoutes(scope, ctx.repositories);
          }
          if (perms.has('storage:access') && (storage || bridges?.storage)) {
            /** Interface de fichiers standard : list / open / test / transfer + politiques. Droits appliqués par le cœur selon l'appelant ({ role } ou { role, ai: true }). */
            const bridged = bridges?.storage; // satellite : `test()` + publication locale (`serve`) ; les autres sources sont servies par le maître
            const base = typeof bridged === 'function' ? bridged(manifest.id) : bridged ?? storage;
            // Identité du module appelant posée par le cœur pour le partage (`share`) : un module ne peut pas se faire passer pour un autre.
            const by = (c) => (c?.share === true ? { ...c, by: manifest.id } : c);
            ctx.storage = { ...base, list: (c, ...r) => base.list(by(c), ...r), open: (c, ...r) => base.open(by(c), ...r), ...(base.levelOf ? { levelOf: (c, ...r) => base.levelOf(by(c), ...r) } : {}) };
          }
          if (perms.has('storage:mount') && !bridges?.storage && storage?.registerMounts) {
            /** Dossiers propres au module montés dans le gestionnaire de fichiers : `register({ list(instanceId), open(instanceId, id) })`. `moduleId` imposé ; absent sur un satellite. */
            ctx.storageMounts = { register: (provider) => storage.registerMounts(manifest.id, provider) };
          }
          if (perms.has('sso:portal') && sso) {
            /** Identification par compte du portail (redirection + ticket à usage unique) : `register({ callback })`, `redeem({ code, instanceId, state })`, `resolve(userId)`. Absent sur un satellite. */
            ctx.sso = sso.forModule(manifest.id);
          }
          if (perms.has('net:listen') && listeners) {
            /** Sites HTTP(S) : le cœur possède les sockets (ports bornés, SNI/Host partagés), le module fournit hôtes, certificat et handler. */
            ctx.listeners = listeners.forModule(manifest.id);
          }
          if (perms.has('ssh:serve') && sshServer) {
            /** Serveur SSH/SFTP : le cœur porte le protocole (ssh2), le module fournit authentification et vue de fichiers ; les sockets viennent de `ctx.listeners` (`net:listen`). Maître ou satellite (façade locale, sans état global). */
            ctx.sshServer = sshServer.forModule(manifest.id);
          }
          if (perms.has('realtime:session') && clientMessages) {
            ctx.realtime ??= {};
            /** Messages Socket.io client→serveur `module-message` { moduleId, type, payload } ; `type` déclaré dans events. handler({ user, socketId }, payload) → réponse d'ack. */
            ctx.realtime.onClientMessage = (type, handler) => {
              if (!declaredEvents.has(type)) throw new Error(`Événement non déclaré dans module.json : ${type}`);
              clientMessages.handlers.set(`${manifest.id}\u0000${type}`, realtimeRouter ? realtimeRouter.wrap(manifest.id, type, handler) : handler);
            };
            /** Appelé quand un socket se déconnecte (pour fermer ses ressources). */
            ctx.realtime.onSocketDisconnect = (fn) => clientMessages.disconnect.add({ moduleId: manifest.id, fn });
          }
          // Capturé ici : une exception dans un plugin Fastify ferait échouer tout le démarrage.
          entry.ctx = ctx;
          try { returned = await mod.register(ctx); } catch (e) { registerError = e; }
        }, { prefix: `/api/modules/${manifest.id}` });
        if (registerError) throw new Error(`register() a échoué : ${registerError.message}`);

        // onInstanceDisabled / onInstanceRemoved (facultatifs) : libération des ressources en mémoire d'une instance.
        // instanceHostname (facultatif) : hostname connu de la machine supervisée, alias de l'instance pour les outils MCP.
        const handlers = { jobs: returned?.jobs ?? {}, mcp: returned?.mcp ?? {}, onInstanceDisabled: returned?.onInstanceDisabled ?? null, onInstanceRemoved: returned?.onInstanceRemoved ?? null, instanceHostname: returned?.instanceHostname ?? null, exposures: returned?.exposures ?? null, hostProvisioner: returned?.hostProvisioner ?? null, composeDeployer: returned?.composeDeployer ?? null, windowsExecutor: returned?.windowsExecutor ?? null };
        if (manifest.federation?.hostProvision && ['options', 'create', 'destroy'].some((f) => typeof handlers.hostProvisioner?.[f] !== 'function')) throw new Error('federation.hostProvision déclaré mais hostProvisioner incomplet');
        if (manifest.federation?.composeDeploy && ['validate', 'render', 'deploy', 'remove'].some((f) => typeof handlers.composeDeployer?.[f] !== 'function')) throw new Error('federation.composeDeploy déclaré mais composeDeployer incomplet');
        if (manifest.federation?.windowsExec && typeof handlers.windowsExecutor?.run !== 'function') throw new Error('federation.windowsExec déclaré mais windowsExecutor.run absent');
        for (const j of manifest.jobs ?? []) if (typeof handlers.jobs[j.handler] !== 'function') throw new Error(`handler de job introuvable : ${j.handler}`);
        for (const t of manifest.mcp?.tools ?? []) if (typeof handlers.mcp[t.handler] !== 'function') throw new Error(`handler MCP introuvable : ${t.handler}`);
        for (const r of manifest.mcp?.resources ?? []) if (typeof handlers.mcp[r.handler] !== 'function') throw new Error(`handler de ressource MCP introuvable : ${r.handler}`);
        // onShutdown (facultatif) : ferme les connexions longues avant l'arrêt de l'écoute, qui sinon les attendrait.
        if (typeof returned?.onShutdown === 'function') {
          app.addHook('preClose', async () => {
            try { await returned.onShutdown(); } catch (e) { log.warn({ module: dirName, err: e.message }, 'Hook onShutdown en erreur'); }
          });
        }
        entry.handlers = handlers;
      } else if ((manifest.jobs?.length ?? 0) + (manifest.mcp?.tools?.length ?? 0) + (manifest.mcp?.resources?.length ?? 0) > 0) {
        throw new Error('jobs/outils MCP déclarés mais backend/index.js absent');
      }
      entry.status = 'loaded';
      await ensureCollectionIndexes(db, manifest, { defaultTtlDays: metricsTtlDays, log });
      log.info({ module: dirName, version: manifest.version }, 'Module chargé');
    } catch (err) {
      entry.status = 'error';
      entry.error = err.message;
      entry.handlers = { jobs: {}, mcp: {} };
      log.error({ module: dirName, err: err.message }, 'Module ignoré');
    }
  }

  await definitionsRepo?.replaceAll([...registry.values()].map((e) => ({
    moduleId: e.moduleId, version: e.manifest?.version ?? null, manifest: e.manifest,
    status: e.status, error: e.error, loadedAt: new Date(),
  })));
  return registry;
}
