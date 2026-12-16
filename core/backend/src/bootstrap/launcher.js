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
  const base = loadConfig({ ...env, JWT_SECRET: secrets.jwtSecret, MASTER_ENCRYPTION_KEY: secrets.masterKey });
  const runtime = readRuntimeConfig({ dataDir, masterKey: secrets.masterKey, masterKeyId: base.masterKeyId, oldKeys: base.oldKeys });
  const mongo = resolveMongo({ env, runtime });
  const config = loadConfig({ ...env, JWT_SECRET: secrets.jwtSecret, MASTER_ENCRYPTION_KEY: secrets.masterKey, MONGO_URI: mongo.mongoUri, MONGO_DB: mongo.mongoDb });
  return { config, dataDir, mongo, masterKey: secrets.masterKey };
}

/**
 * Démarre OlogicOS : serveur complet si MongoDB répond, sinon serveur « setup-only » (santé + assistant) qui
 * bascule seul vers le serveur complet dès que MongoDB devient joignable ou qu'une URI valide est enregistrée.
 */
export async function launch({ env = process.env, log = console, buildServer, buildSetupServer, retryMs = 10_000, mongoAttempts = 2 } = {}) {
  let current = null;
  let timer = null;
  let rt = await resolveRuntime({ env, log });

  const listen = async (app) => { await app.listen({ host: rt.config.host, port: rt.config.port }); return app; };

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
      current = await listen(await buildServer({ config, setup }));
      log.info?.(`OlogicOS démarré (${redactMongoUri(config.mongoUri)}, source : ${mongo.source}).`);
      return;
    }
    // MongoDB injoignable : pas de crash en boucle, l'assistant permet de corriger l'URI depuis le navigateur.
    current = await listen(await buildSetupServer({ config, setup }));
    log.warn?.(`MongoDB injoignable (${redactMongoUri(config.mongoUri)}) : mode installation actif sur http://localhost:${config.port} — l'assistant permet de définir l'URI.`);
    timer = setInterval(async () => {
      if ((await testMongo(config.mongoUri, config.mongoDb, { timeoutMs: 3000 })).ok) reload().catch((e) => log.error?.(`Rechargement impossible : ${e.message}`));
    }, retryMs);
    timer.unref?.();
  }

  async function reload() {
    clearInterval(timer); timer = null;
    const old = current; current = null;
    await old?.close();
    await boot();
  }

  await boot();
  return { get app() { return current; }, reload, async close() { clearInterval(timer); await current?.close(); } };
}
