import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { MongoClient } from 'mongodb';
import { loadConfig, checkConfig } from '../config/env.js';
import { ensureDataDir, resolveDataDir } from './paths.js';
import { ensureSecrets, keysFile } from './autoSecrets.js';
import { readRuntimeConfig, resolveMongo, runtimeFile, redactMongoUri } from './runtimeConfig.js';
import { ensureSetupToken } from '../setup/token.js';
import { isSetupCompleted, markSetupPending } from '../setup/state.js';
import { testMongo } from '../routes/setup.js';
import { scopingSupported } from '../module-loader/scope.js';

const HEX64 = /^[0-9a-fA-F]{64}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Y a-t-il déjà des données dans la base ciblée ? (garde-fou : ne jamais fabriquer une nouvelle clé maître par-dessus des secrets existants.) */
async function databaseHasData(uri, dbName) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 2500, connectTimeoutMS: 2500 });
  try {
    await client.connect();
    const db = client.db(dbName);
    return (await db.collection('users').estimatedDocumentCount()) > 0 || (await db.collection('module_instances').estimatedDocumentCount()) > 0;
  } catch { return false; } finally { await client.close().catch(() => {}); }
}

/**
 * Résout la configuration complète (secrets auto-générés, URI Mongo effective) sans jamais lever pour cause de
 * clé ou de base absente : un premier démarrage « à vide » doit toujours aboutir à un serveur joignable.
 */
export async function resolveRuntime({ env = process.env, log = console } = {}) {
  const dataDir = ensureDataDir(resolveDataDir({ env }));
  const haveMaster = HEX64.test(env.MASTER_ENCRYPTION_KEY ?? '') && !/^change-?me/i.test(env.MASTER_ENCRYPTION_KEY) || existsSync(keysFile(dataDir));
  let dataExists = false;
  if (!haveMaster) {
    // Aucune clé connue : si une configuration runtime chiffrée existe, ou si la base (URI d'env/défaut) contient déjà des données, on refuse d'en inventer une.
    const probe = resolveMongo({ env, runtime: { mongoUri: '', mongoDb: '' } });
    dataExists = existsSync(runtimeFile(dataDir)) || (await databaseHasData(probe.mongoUri, probe.mongoDb));
  }
  const secrets = ensureSecrets({ env, dataDir, dataExists });
  if (secrets.generated.includes('masterKey')) markSetupPending(dataDir);
  if (secrets.generated.length) log.info?.(`Clés générées automatiquement (${dataDir}${'/secrets/keys.json'}) — sauvegardez ce fichier : sans lui, les secrets chiffrés sont irrécupérables.`);
  const keyEnv = {
    ...env, JWT_SECRET: secrets.jwtSecret, MASTER_ENCRYPTION_KEY: secrets.masterKey,
    ...(secrets.masterKeyId && !env.MASTER_ENCRYPTION_KEY_ID ? { MASTER_ENCRYPTION_KEY_ID: secrets.masterKeyId } : {}),
    ...(secrets.oldKeys && !env.OLD_ENCRYPTION_KEYS ? { OLD_ENCRYPTION_KEYS: secrets.oldKeys } : {}),
  };
  const base = loadConfig(keyEnv);
  const runtime = readRuntimeConfig({ dataDir, masterKey: secrets.masterKey, masterKeyId: base.masterKeyId, oldKeys: base.oldKeys });
  const mongo = resolveMongo({ env, runtime });
  const config = loadConfig({ ...keyEnv, MONGO_URI: mongo.mongoUri, MONGO_DB: mongo.mongoDb });
  return { config, dataDir, mongo, masterKey: secrets.masterKey };
}

/** Ferme un serveur en coupant ses connexions ouvertes ; au-delà de `ms`, `stuck()` (le rôle de maître ne peut pas attendre une requête bloquée). */
async function closeWithin(app, ms, stuck) {
  if (!app) return;
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r('late'), ms); });
  const closing = Promise.resolve(app.close()).catch(() => {});
  app.server?.closeAllConnections?.();
  if ((await Promise.race([closing, late])) === 'late') stuck();
  clearTimeout(timer);
}

/**
 * Démarre OlogicOS : serveur complet si MongoDB répond, sinon serveur « setup-only » (santé + assistant) qui
 * bascule seul vers le serveur complet dès que MongoDB devient joignable ou qu'une URI valide est enregistrée.
 *
 * Rôle de maître (`cluster/master-node.js`) : le serveur complet n'est construit que si ce nœud détient le bail ; sinon `buildStandbyServer`
 * (interface + relais vers le maître actif). Un changement de rôle ferme un serveur et construit l'autre, dans le même processus.
 * `createNode({ config, dataDir })` → nœud (ou null : pas de bail, tests) ; `onRole({ state, app, config })` : prévenu après chaque changement.
 */
export async function launch({ env = process.env, log = console, buildServer, buildSetupServer, buildStandbyServer = null, createNode = null, onRole = () => {}, retryMs = 10_000, mongoAttempts = 2, closeMs = 5000, exit = (c) => process.exit(c) } = {}) {
  let current = null;
  let timer = null;
  let node = null; let nodeKey = ''; let builtFor = null; let closed = false; let switched = false;
  let queue = Promise.resolve(); // un seul changement de serveur à la fois
  let rt = await resolveRuntime({ env, log });
  const serial = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };
  const stuck = () => { log.error?.('Arrêt du serveur trop long : redémarrage du processus.'); exit(1); };

  const listen = async (app) => {
    // Le port peut être encore occupé un instant par le serveur que l'on vient de fermer.
    for (let i = 0; ; i++) {
      try { await app.listen({ host: rt.config.host, port: rt.config.port }); return app; } catch (e) {
        if (e.code !== 'EADDRINUSE' || i >= 10 || !switched) { await app.close().catch(() => {}); throw e; }
        await sleep(200);
      }
    }
  };

  /** Nœud maître de cette base (créé une fois ; recréé si l'URI Mongo change). */
  async function ensureNode(config, dataDir) {
    if (!createNode || !buildStandbyServer) return null;
    const key = `${config.mongoUri}|${config.mongoDb}|${config.masterKey}`; // clé changée par une restauration : nœud recréé
    if (node && nodeKey === key) return node;
    await node?.stop();
    const n = await createNode({ config, dataDir });
    n.onChange = (state, info) => {
      if (closed) return;
      if (state === 'leaving') serial(async () => { await swapOut(3 * closeMs); await n.release(info.to); await boot(); }).catch(failed); // bail tenu pendant l'arrêt : rien ne presse
      else if (info.reason !== 'BOOT' && info.reason !== 'TRANSFER' || state === 'active') serial(async () => { if (builtFor !== n.state) { await swapOut(); await boot(); } }).catch(failed);
    };
    try { await n.start(); } catch (e) { await n.stop(); throw e; }
    node = n; nodeKey = key;
    return n;
  }
  const swapOut = async (ms = closeMs) => { clearInterval(timer); timer = null; const old = current; const was = builtFor; current = null; builtFor = null; switched = true;
    await closeWithin(old, ms, stuck);
    if (was === 'active') node?.serverClosed();
  };
  /** Activation impossible (module, port…) : un autre maître peut prendre le relais ; nouvel essai plus tard. */
  async function failed(e) {
    log.error?.(`Changement de rôle impossible : ${e.message}`);
    if (closed) return;
    if (node?.state === 'active') { node.suspend(60_000); await node.release(null); }
    try { await serial(async () => { if (!current && !closed) await boot(); }); return; } catch (err) { log.error?.(`Mise en veille impossible : ${err.message}`); }
    retryBoot();
  }
  /** Plus aucun serveur à l'écoute : nouvel essai périodique jusqu'à en reconstruire un. */
  function retryBoot() {
    clearInterval(timer); timer = setInterval(() => { serial(async () => { if (!current && !closed) await boot(); }).then(() => { if (current) { clearInterval(timer); timer = null; } }, () => {}); }, retryMs); timer.unref?.();
  }

  async function boot() {
    rt = await resolveRuntime({ env, log });
    const { config, dataDir, mongo, masterKey } = rt;
    const { errors, warnings } = checkConfig(config);
    for (const w of warnings) log.warn?.(`Attention : ${w}`);
    if (errors.length) { const e = new Error(errors.join(' ; ')); e.code = 'CONFIG_INVALID'; throw e; }
    const setup = {
      dataDir, masterKey, reload,
      // Installation terminée : aucun jeton n'est recréé sur disque (les routes de l'assistant sont verrouillées).
      setupToken: isSetupCompleted(dataDir) ? randomBytes(32).toString('hex') : ensureSetupToken({ env, dataDir }),
      mongoEnvLocked: () => Boolean(env.MONGO_URI || env.MONGODB_URI),
    };

    let ok = false;
    for (let i = 0; i < mongoAttempts && !ok; i++) {
      ok = (await testMongo(config.mongoUri, config.mongoDb, { timeoutMs: 3000 })).ok;
      if (!ok && i < mongoAttempts - 1) await sleep(500);
    }
    if (ok) {
      const n = await ensureNode(config, dataDir);
      const state = n?.state ?? 'active';
      // Node trop ancien pour isoler l'état des modules d'une activation à l'autre : on repart d'un processus neuf.
      if (n && switched && state === 'active' && n.moduleScope && !scopingSupported()) { exit(1); return; }
      const app = state === 'active' ? await buildServer({ config, setup, ...(n ? { node: n } : {}) }) : await buildStandbyServer({ config, node: n });
      current = await listen(app); builtFor = state;
      // Annonce au service de licences au démarrage puis chaque jour, sans retarder celui-ci (un nœud en veille n'annonce rien).
      app.licensingCheckin?.start().catch(() => {});
      log.info?.(`OlogicOS démarré${state === 'active' ? '' : ' en veille (relais vers le maître actif)'} (${redactMongoUri(config.mongoUri)}, source : ${mongo.source}).`);
      await onRole({ state, app: current, config });
      if (n && n.state !== state) serial(async () => { if (builtFor !== n.state) { await swapOut(); await boot(); } }).catch(failed); // rôle changé pendant le démarrage
      return;
    }
    const retry = () => {
      timer = setInterval(async () => {
        if ((await testMongo(config.mongoUri, config.mongoDb, { timeoutMs: 3000 })).ok) reload().catch((e) => log.error?.(`Rechargement impossible : ${e.message}`));
      }, retryMs);
      timer.unref?.();
    };
    // Nœud d'un ensemble de maîtres dont la base ne répond plus : il reste en veille, jamais en mode installation.
    if (buildStandbyServer && (node?.enforced || env.OLOGICOS_ROLE === 'secondary')) {
      current = await listen(await buildStandbyServer({ config, node })); builtFor = 'standby';
      log.warn?.(`MongoDB injoignable (${redactMongoUri(config.mongoUri)}) : ce maître reste en veille.`);
      await onRole({ state: 'standby', app: current, config });
      return retry();
    }
    // MongoDB injoignable : pas de crash en boucle, l'assistant permet de corriger l'URI depuis le navigateur.
    current = await listen(await buildSetupServer({ config, setup }));
    log.warn?.(`MongoDB injoignable (${redactMongoUri(config.mongoUri)}) : mode installation actif sur http://localhost:${config.port} — l'assistant permet de définir l'URI.`);
    retry();
  }

  function reload() {
    return serial(async () => {
      await swapOut();
      try { await boot(); } catch (e) { if (!current && !closed) retryBoot(); throw e; }
    });
  }

  // Échec au démarrage : le bail est rendu, sinon un maître qui redémarre en boucle empêcherait tout relais.
  try { await serial(boot); } catch (e) { closed = true; if (node?.enforced && node.state === 'active') await node.release(null); await node?.stop(); throw e; }
  return { get app() { return current; }, get node() { return node; }, reload, async close() { closed = true; clearInterval(timer); await queue; await swapOut(); await node?.stop(); } };
}
