// Restauration d'une archive sur une installation neuve. L'archive est entièrement vérifiée AVANT la première écriture.
import { createReadStream, existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { EJSON } from 'bson';
import semver from 'semver';
import { keysFile, writeSecretFile } from '../bootstrap/autoSecrets.js';
import { readRuntimeConfig, runtimeFile, writeRuntimeConfig } from '../bootstrap/runtimeConfig.js';
import { createCrypto } from '../crypto/index.js';
import { BackupError } from './cipher.js';
import { readArchive } from './archive.js';

const BATCH_DOCS = 500;
const BATCH_BYTES = 8 * 1024 * 1024;
/** Une installation qui a l'une de ces données n'est pas neuve : on n'écrase jamais. */
const MUST_BE_EMPTY = ['users', 'system_vault_credentials'];

async function assertEmpty(db) {
  for (const name of MUST_BE_EMPTY) if (await db.collection(name).countDocuments({}, { limit: 1 })) throw new BackupError('DATABASE_NOT_EMPTY', 409);
}

function assertCompatible({ manifest, keys }, { env, currentVersion }) {
  if (semver.valid(manifest.appVersion) && semver.valid(currentVersion) && semver.gt(manifest.appVersion, currentVersion)) throw new BackupError('NEWER_VERSION', 409);
  try { createCrypto(keys); } catch { throw new BackupError('CORRUPT'); }
  // Une clé imposée par l'environnement primerait sur celle de l'archive : tous les secrets restaurés seraient illisibles.
  const fromEnv = env.MASTER_ENCRYPTION_KEY;
  if (/^[0-9a-f]{64}$/i.test(fromEnv ?? '') && (fromEnv.toLowerCase() !== keys.masterKey.toLowerCase() || (env.MASTER_ENCRYPTION_KEY_ID ?? 'k1') !== keys.masterKeyId)) {
    throw new BackupError('MASTER_KEY_CONFLICT', 409);
  }
}

async function restoreDatabase(db, file, passphrase) {
  const touched = []; let current = null; let batch = []; let bytes = 0;
  const flush = async () => {
    if (batch.length) await db.collection(current.name).insertMany(batch, { bypassDocumentValidation: true });
    batch = []; bytes = 0;
  };
  const close = async () => {
    if (!current) return;
    await flush();
    for (const { key, ...options } of current.indexes) await db.collection(current.name).createIndex(key, options);
    current = null;
  };
  try {
    await readArchive(createReadStream(file), passphrase, {
      async meta(r) {
        if (r.t !== 'collection' && r.t !== 'end') return;
        await close();
        if (r.t === 'end') return;
        current = r;
        touched.push(r.name);
        await db.collection(r.name).drop().catch((e) => { if (e.code !== 26) throw e; }); // 26 : collection absente
        await db.createCollection(r.name, r.options);
      },
      async doc(text) {
        batch.push(EJSON.parse(text, { relaxed: false })); bytes += text.length;
        if (batch.length >= BATCH_DOCS || bytes >= BATCH_BYTES) await flush();
      },
    });
  } catch (e) {
    // La base était neuve : la remettre à vide permet de recommencer (le prochain démarrage recrée les collections du cœur).
    for (const name of touched) await db.collection(name).drop().catch(() => {});
    throw e;
  }
}

/** Clé de l'archive dans `keys.json` ; l'URI Mongo saisie dans l'assistant est rechiffrée avec elle. */
function installKeys(dataDir, keys, current) {
  const runtime = existsSync(runtimeFile(dataDir)) ? readRuntimeConfig({ dataDir, ...current }) : null;
  let previous = {};
  try { previous = JSON.parse(readFileSync(keysFile(dataDir), 'utf8')); } catch { /* clé fournie par l'environnement */ }
  const { masterKey, masterKeyId, oldKeys } = keys;
  writeSecretFile(keysFile(dataDir), `${JSON.stringify({ ...previous, masterKey, masterKeyId, oldKeys, createdAt: previous.createdAt ?? new Date().toISOString() }, null, 2)}\n`);
  if (runtime?.mongoUri) writeRuntimeConfig({ dataDir, masterKey, masterKeyId, oldKeys, mongoUri: runtime.mongoUri, mongoDb: runtime.mongoDb });
  else if (runtime) rmSync(runtimeFile(dataDir), { force: true });
}

/**
 * @param currentKeys clés de l'installation neuve ({ masterKey, masterKeyId, oldKeys })
 * Retourne { manifest, counts }. Le serveur doit être reconstruit ensuite pour prendre la clé restaurée.
 */
export async function restoreArchive({ file, passphrase, db, dataDir, currentKeys, currentVersion, env = process.env }) {
  await assertEmpty(db);
  const info = await readArchive(createReadStream(file), passphrase);
  assertCompatible(info, { env, currentVersion });
  await restoreDatabase(db, file, passphrase);
  for (const f of info.files) writeSecretFile(path.join(dataDir, f.name), Buffer.from(f.data, 'base64'));
  installKeys(dataDir, info.keys, currentKeys);
  return { manifest: info.manifest, counts: info.counts };
}
