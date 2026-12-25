import { MongoClient } from 'mongodb';
import path from 'node:path';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { BackupError } from '../backup/cipher.js';
import { restoreArchive } from '../backup/restore.js';
import { findModuleDir } from '../config/module-roots.js';
import { LicenseError } from '../licensing/errors.js';
import { createDiscovery, detectOllama, listInterfaces, isPrivateV4 } from '../setup/discovery.js';
import { PROFILES } from '../setup/profiles.js';
import { isLocalRequest, tokenMatches } from '../setup/token.js';
import { isSetupCompleted, isSetupLockedOnDisk, markSetupCompleted } from '../setup/state.js';
import { publicDeploymentMode, ROOT_DIR } from '../bootstrap/paths.js';
import { writeRuntimeConfig, redactMongoUri } from '../bootstrap/runtimeConfig.js';

const MONGO_URI = /^mongodb(\+srv)?:\/\/[^\s]{1,2000}$/;
const DB_NAME = /^[A-Za-z0-9_-]{1,63}$/;
const MAX_ARCHIVE_BYTES = 20 * 1024 ** 3;
const appVersion = () => JSON.parse(readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version;

/** Classe une erreur de connexion Mongo en code générique (jamais de message brut : il peut contenir l'URI et ses identifiants). */
export function mongoErrorCode(e) {
  const msg = `${e?.name ?? ''} ${e?.codeName ?? ''} ${e?.message ?? ''}`;
  if (e?.code === 18 || /Authentication|AuthenticationFailed|auth/i.test(msg)) return 'AUTH';
  if (/ENOTFOUND|EAI_AGAIN|querySrv|DNS/i.test(msg)) return 'DNS';
  if (/ServerSelection|timed out|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH/i.test(msg)) return 'TIMEOUT';
  if (/Invalid|scheme|connection string/i.test(msg)) return 'INVALID';
  return 'UNKNOWN';
}

export async function testMongo(uri, dbName, { timeoutMs = 5000 } = {}) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: timeoutMs, connectTimeoutMS: timeoutMs });
  try { await client.connect(); await client.db(dbName).command({ ping: 1 }); return { ok: true }; }
  catch (e) { return { ok: false, code: mongoErrorCode(e) }; }
  finally { await client.close().catch(() => {}); }
}

/**
 * Routes `/api/system/setup/*` (publiques, verrouillées une fois l'installation terminée).
 * @param ctx { config, dataDir, setupToken, masterKey, db?, service|null, mongoConnected(), reload(), registry?, modulesDir, discovery?, moduleCatalog? }
 * `service` est null quand MongoDB est injoignable (serveur « setup-only ») : seules status / test-mongo restent utiles.
 */
export async function setupRoutes(app, ctx) {
  const { config, dataDir, setupToken } = ctx;
  const has = (id) => (ctx.registry ? ctx.registry.get(id)?.status === 'loaded' : findModuleDir(ctx.modulesDir, id) !== null);
  const discovery = ctx.discovery ?? createDiscovery({ has });
  app.addHook('onClose', async () => discovery.stopAll());
  // Le marqueur sur disque prime (base vidée ou remplacée) ; sans base, on ne conclut jamais « non installé » d'une panne.
  const initialized = async () => (ctx.service ? isSetupCompleted(dataDir) || ctx.service.isInitialized() : isSetupLockedOnDisk(dataDir));
  const limit = (max) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });

  let restoring = false; // une restauration remplace la base : aucune autre finalisation en parallèle

  // Garde commune : 403 dès que l'installation est terminée ; jeton d'installation exigé hors connexion locale.
  const guard = async (req, reply) => {
    if (await initialized()) return reply.code(403).send({ error: 'setup_locked' });
    if (!isLocalRequest(req) && !tokenMatches(setupToken, req.headers['x-setup-token'])) return reply.code(403).send({ error: 'setup_token_required' });
    if (restoring && req.method !== 'GET') return reply.code(409).send({ error: 'restore_busy' });
  };

  // Restauration d'une sauvegarde complète : l'archive arrive en flux (jamais en mémoire), la phrase de passe en en-tête.
  app.addContentTypeParser('application/octet-stream', (req, payload, done) => done(null, payload));
  app.post('/api/system/setup/restore', { onRequest: guard, ...limit(5) }, async (req, reply) => {
    if (!ctx.db) return reply.code(503).send({ error: 'mongo_unavailable' });
    if (ctx.moduleCatalog?.isBusy()) return reply.code(409).send({ error: 'modules_busy' });
    let passphrase = '';
    try { passphrase = decodeURIComponent(String(req.headers['x-backup-passphrase'] ?? '')); } catch { /* en-tête mal encodé */ }
    if (!passphrase || typeof req.body?.pipe !== 'function') return reply.code(400).send({ error: 'invalid_payload' });
    if (restoring) return reply.code(409).send({ error: 'restore_busy' });
    restoring = true;
    const file = path.join(dataDir, `restore-${process.pid}.tmp`);
    try {
      let size = 0;
      const bounded = new Transform({ transform(chunk, _e, cb) { size += chunk.length; cb(size > MAX_ARCHIVE_BYTES ? new BackupError('TOO_LARGE', 413) : null, chunk); } });
      await pipeline(req.body, bounded, createWriteStream(file, { mode: 0o600 }));
      const { masterKey, masterKeyId, oldKeys } = config;
      const { manifest, counts } = await restoreArchive({ file, passphrase, db: ctx.db, dataDir, currentKeys: { masterKey, masterKeyId, oldKeys }, currentVersion: appVersion() });
      markSetupCompleted(dataDir);
      app.audit?.(req, 'setup.restored', { meta: { version: manifest.appVersion, createdAt: manifest.createdAt } });
      // Le serveur est reconstruit (clé restaurée, modules, tâches) une fois la réponse partie.
      setTimeout(() => ctx.reload?.().catch((e) => app.log.error({ code: e.code }, 'Redémarrage après restauration impossible')), 500).unref?.();
      return { restored: true, version: manifest.appVersion, createdAt: manifest.createdAt, documents: Object.values(counts).reduce((n, c) => n + c, 0) };
    } catch (e) {
      if (e instanceof BackupError) return reply.code(e.statusCode).send({ error: e.code });
      app.log.error({ code: e.code }, 'Restauration impossible'); // jamais le message : il peut citer un document
      return reply.code(500).send({ error: 'restore_failed' });
    } finally {
      restoring = false;
      await rm(file, { force: true }).catch(() => {});
    }
  });

  app.get('/api/system/setup/status', limit(60), async (req) => {
    const local = isLocalRequest(req);
    const isInit = await initialized();
    return {
      isInitialized: isInit,
      deploymentMode: publicDeploymentMode(config.deploymentMode),
      mongoConnected: ctx.mongoConnected(),
      // Chemin complet réservé à une connexion locale : avant authentification, il ne doit pas fuiter sur le réseau.
      dataDir: local ? dataDir : `…/${path.basename(dataDir)}`,
      setupTokenRequired: !isInit && !local,
      mongoEnvLocked: ctx.mongoEnvLocked?.() ?? false,
      profiles: Object.keys(PROFILES),
    };
  });

  app.post('/api/system/setup/test-mongo', { onRequest: guard, ...limit(10), schema: { body: { type: 'object', required: ['uri'], additionalProperties: false, properties: {
    uri: { type: 'string', maxLength: 2048 }, db: { type: 'string', maxLength: 63 }, save: { type: 'boolean' },
  } } } }, async (req, reply) => {
    const { uri, save = false } = req.body;
    const db = req.body.db || config.mongoDb;
    if (!MONGO_URI.test(uri) || !DB_NAME.test(db)) return reply.code(400).send({ ok: false, code: 'INVALID' });
    const result = await testMongo(uri, db);
    const out = { ok: result.ok, ...(result.code ? { code: result.code } : {}), uri: redactMongoUri(uri) };
    if (!result.ok || !save) return out;
    if (ctx.mongoEnvLocked?.()) return reply.code(409).send({ ok: false, code: 'ENV_OVERRIDE' }); // MONGO_URI d'environnement prioritaire : l'enregistrement serait sans effet
    writeRuntimeConfig({ dataDir, masterKey: ctx.masterKey, masterKeyId: config.masterKeyId, oldKeys: config.oldKeys, mongoUri: uri, mongoDb: db });
    setTimeout(() => ctx.reload().catch((e) => app.log.error({ err: e.message }, 'Rechargement après enregistrement de l\'URI Mongo en échec')), 250);
    return { ...out, saved: true, restarting: true };
  });

  app.post('/api/system/setup/network-scan', { onRequest: guard, ...limit(10), schema: { body: { type: 'object', additionalProperties: false, properties: { cidr: { type: 'string', maxLength: 18 } } } } }, async (req, reply) => {
    if (!req.body?.cidr) return { interfaces: listInterfaces(), container: publicDeploymentMode(config.deploymentMode) === 'docker' };
    try { return { scanId: discovery.start(req.body.cidr) }; }
    catch (e) { return reply.code(e.code === 'scan_running' ? 409 : 400).send({ error: e.code ?? 'invalid_cidr' }); }
  });
  app.get('/api/system/setup/network-scan/:id', { onRequest: guard, ...limit(120) }, async (req, reply) => discovery.get(req.params.id) ?? reply.code(404).send({ error: 'not_found' }));

  app.post('/api/system/setup/detect-ollama', { onRequest: guard, ...limit(10), schema: { body: { type: 'object', additionalProperties: false, properties: { hosts: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 15 } } } } } }, async (req) => {
    const extra = (req.body?.hosts ?? []).filter((h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) && isPrivateV4(h)).map((h) => `http://${h}:11434`);
    const found = await detectOllama({ candidates: ['http://127.0.0.1:11434', 'http://host.docker.internal:11434', ...extra], fetchImpl: ctx.fetchImpl });
    return { found };
  });

  // Étape « Licence » : vérification hors ligne seulement ; l'enregistrement a lieu dans /complete.
  app.post('/api/system/setup/license', { onRequest: guard, ...limit(10), schema: { body: { type: 'object', required: ['key'], additionalProperties: false, properties: { key: { type: 'string', minLength: 1, maxLength: 4096 } } } } }, async (req, reply) => {
    if (!ctx.license) return reply.code(503).send({ error: 'license_unavailable' });
    try { return ctx.license.inspect(req.body.key); }
    catch (e) {
      if (e instanceof LicenseError) return reply.code(e.statusCode).send({ error: e.code });
      throw e;
    }
  });

  // Catalogue (formulaires dynamiques de l'étape 3) : manifestes des modules chargés, hors modules à instance unique.
  app.get('/api/system/setup/catalog', { onRequest: guard, ...limit(30) }, async (req, reply) => {
    if (!ctx.registry) return reply.code(503).send({ error: 'mongo_unavailable' });
    return { modules: [...ctx.registry.values()].filter((e) => e.status === 'loaded' && !e.manifest.singleton && e.manifest.instanceConfig).map((e) => ({
      id: e.moduleId, name: e.manifest.name, icon: e.manifest.icon, category: e.manifest.category,
      fields: (e.manifest.instanceConfig.schema ?? []).map(({ key, type, label, required, options, default: d, min, max }) => ({ key, type, label, required, options, default: d, min, max })),
    })) };
  });

  // Clé de récupération : la clé maître elle-même, servie uniquement pendant l'installation (puis 403) et jamais mise en cache.
  app.get('/api/system/setup/recovery-key', { onRequest: guard, ...limit(10) }, async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    // Jamais en mode « setup-only » : seule une base joignable peut confirmer qu'aucune installation n'existe.
    if (!ctx.service) return reply.code(503).send({ error: 'mongo_unavailable' });
    return { masterKeyId: config.masterKeyId, masterKey: ctx.masterKey, jwtSecretIncluded: false };
  });

  // Étape « Modules » (avant la création du compte : un module doit être chargé pour recevoir des instances). Même moteur que le Catalogue.
  const noCatalog = (reply) => reply.code(503).send({ error: 'catalog_unavailable' });
  const moduleIds = { type: 'array', maxItems: 200, items: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,31}$' } };

  app.get('/api/system/setup/modules', { onRequest: guard, ...limit(30) }, async (_req, reply) => {
    if (!ctx.moduleCatalog) return noCatalog(reply);
    const c = await ctx.moduleCatalog.list();
    return {
      blocked: c.blocked, running: c.running,
      presets: Object.fromEntries(Object.entries(PROFILES).map(([k, p]) => [k, p.modules])),
      errors: c.editions.filter((e) => e.error).map((e) => ({ edition: e.edition, code: e.error })),
      modules: c.modules.filter((m) => !m.required).map((m) => ({
        id: m.id, edition: m.edition, name: m.name, description: m.description, interactions: m.interactions,
        installed: !!m.installed, local: m.local, compatible: m.compatible, sha: m.available?.sha ?? null,
      })),
    };
  });

  app.post('/api/system/setup/modules', { onRequest: guard, ...limit(5), schema: { body: { type: 'object', additionalProperties: false, required: ['install', 'remove'], properties: {
    install: moduleIds, remove: moduleIds, expect: { type: 'object', maxProperties: 4, additionalProperties: { type: 'string', maxLength: 40 } },
  } } } }, async (req, reply) => {
    if (!ctx.moduleCatalog) return noCatalog(reply);
    const { install, remove, expect = null } = req.body;
    try {
      const r = await ctx.moduleCatalog.apply({ install, remove }, { actor: 'setup', expect });
      app.audit?.(req, 'setup.modules.apply', { meta: { install, remove } });
      return r;
    } catch (e) {
      if (e.statusCode && e.code) return reply.code(e.statusCode).send({ error: e.code, ...(e.moduleId ? { details: [e.moduleId] } : {}) });
      throw e;
    }
  });

  // Suivi avant authentification : états et codes génériques seulement, jamais les lignes de journal.
  app.get('/api/system/setup/modules/status', { onRequest: guard, ...limit(120) }, async (_req, reply) => {
    if (!ctx.moduleCatalog) return noCatalog(reply);
    const last = (await ctx.moduleCatalog.history({ limit: 10 })).find((h) => h.actor === 'setup');
    const { running } = ctx.moduleCatalog.status();
    return {
      running: running ? { step: running.step, percent: running.percent } : null,
      last: last ? { historyId: last.id, status: last.status, code: last.status === 'failed' ? /([A-Z_]{3,40})\s*$/.exec(last.logs.at(-1)?.line ?? '')?.[1] ?? null : null } : null,
    };
  });

  app.post('/api/system/setup/complete', { onRequest: guard, ...limit(5) }, async (req, reply) => {
    if (!ctx.service) return reply.code(503).send({ error: 'mongo_unavailable' });
    if (ctx.moduleCatalog?.isBusy()) return reply.code(409).send({ error: 'modules_busy' }); // le serveur va redémarrer
    try {
      const { user, summary, license } = await ctx.service.complete(req.body);
      try { markSetupCompleted(dataDir); } catch (e) { app.log.error({ code: e.code }, 'Marqueur de fin d\'installation non écrit'); }
      app.audit?.(req, 'setup.completed', { actor: user, meta: { profile: summary.deploymentProfile, instances: summary.instances.length } });
      if (license) app.audit?.(req, 'license.activate', { actor: user, target: { type: 'license', id: license.licenseId }, meta: { tier: license.tier, state: license.state } });
      return { ...(await app.issueSession(reply, user)), summary };
    } catch (e) {
      return reply.code(e.statusCode ?? 500).send({ error: typeof e.code === 'string' ? e.code : 'setup_failed', details: e.details });
    }
  });
}
