import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createCrypto } from '../crypto/index.js';
import { writeSecretFile } from './autoSecrets.js';

export const runtimeFile = (dataDir) => path.join(dataDir, 'config', 'runtime.json');
export const DEFAULT_MONGO_URI = 'mongodb://127.0.0.1:27017';
export const DEFAULT_MONGO_DB = 'ologicos';
const AAD = 'system:runtime:mongoUri';

/** Lit `runtime.json` ; l'URI (qui peut contenir un mot de passe) y est chiffrée AES-256-GCM avec la clé maître. */
export function readRuntimeConfig({ dataDir, masterKey, masterKeyId = 'k1', oldKeys = '' }) {
  try {
    const raw = JSON.parse(readFileSync(runtimeFile(dataDir), 'utf8'));
    const crypto = createCrypto({ masterKey, masterKeyId, oldKeys });
    return { mongoUri: raw.mongoUri ? crypto.decrypt(raw.mongoUri, AAD) : '', mongoDb: typeof raw.mongoDb === 'string' ? raw.mongoDb : '' };
  } catch {
    return { mongoUri: '', mongoDb: '' };
  }
}

export function writeRuntimeConfig({ dataDir, masterKey, masterKeyId = 'k1', oldKeys = '', mongoUri, mongoDb }) {
  const crypto = createCrypto({ masterKey, masterKeyId, oldKeys });
  writeSecretFile(runtimeFile(dataDir), `${JSON.stringify({ mongoUri: crypto.encrypt(mongoUri, AAD), mongoDb: mongoDb || DEFAULT_MONGO_DB, updatedAt: new Date().toISOString() }, null, 2)}\n`);
}

/** URI Mongo effective : env (MONGO_URI | MONGODB_URI) > runtime.json > défaut ; même règle pour le nom de base. */
export function resolveMongo({ env = process.env, runtime }) {
  const envUri = env.MONGO_URI || env.MONGODB_URI || '';
  return {
    mongoUri: envUri || runtime.mongoUri || DEFAULT_MONGO_URI,
    mongoDb: env.MONGO_DB || runtime.mongoDb || DEFAULT_MONGO_DB,
    source: envUri ? 'env' : runtime.mongoUri ? 'runtime' : 'default',
  };
}

/** Masque identifiants et paramètres d'une URI pour l'affichage/les logs. */
export function redactMongoUri(uri) {
  try { const u = new URL(uri); return `${u.protocol}//${u.username ? '***@' : ''}${u.host}${u.pathname === '/' ? '' : u.pathname}`; } catch { return '(invalide)'; }
}
