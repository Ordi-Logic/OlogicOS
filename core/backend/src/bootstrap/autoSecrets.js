import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const HEX64 = /^[0-9a-fA-F]{64}$/;
const weak = (v) => !v || /^change-?me/i.test(v);
const validJwt = (v) => !weak(v) && v.length >= 32;
const validMaster = (v) => !weak(v) && HEX64.test(v);

export const keysFile = (dataDir) => path.join(dataDir, 'secrets', 'keys.json');

/** Écriture atomique en 0600 (le chmod est sans effet sous Windows : les ACL du profil utilisateur s'appliquent). */
export function writeSecretFile(file, content) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch { /* Windows */ }
  renameSync(tmp, file);
}

function readKeys(file) {
  try {
    const k = JSON.parse(readFileSync(file, 'utf8'));
    return {
      jwtSecret: validJwt(k.jwtSecret) ? k.jwtSecret : '', masterKey: validMaster(k.masterKey) ? k.masterKey : '',
      // Écrits par la restauration d'une sauvegarde issue d'une installation dont la clé a été renouvelée.
      masterKeyId: typeof k.masterKeyId === 'string' ? k.masterKeyId : '', oldKeys: typeof k.oldKeys === 'string' ? k.oldKeys : '',
    };
  } catch {
    return { jwtSecret: '', masterKey: '' };
  }
}

/**
 * Garantit un JWT_SECRET et une MASTER_ENCRYPTION_KEY exploitables.
 * Priorité : variables d'environnement valides → `${dataDir}/secrets/keys.json` → génération (randomBytes(32)) puis persistance.
 *
 * `dataExists` : la base contient déjà des données (utilisateurs / secrets chiffrés). Si la clé maître est alors absente
 * (ni env, ni keys.json), on REFUSE d'en générer une nouvelle : les secrets existants deviendraient irrécupérables.
 * Les valeurs ne sont jamais journalisées. Retourne { jwtSecret, masterKey, generated: string[], source }.
 */
export function ensureSecrets({ env = process.env, dataDir, dataExists = false } = {}) {
  const file = keysFile(dataDir);
  const stored = readKeys(file);
  const out = { jwtSecret: '', masterKey: '', generated: [], source: {} };

  for (const [field, envName, ok] of [['jwtSecret', 'JWT_SECRET', validJwt], ['masterKey', 'MASTER_ENCRYPTION_KEY', validMaster]]) {
    if (ok(env[envName])) { out[field] = env[envName]; out.source[field] = 'env'; }
    else if (stored[field]) { out[field] = stored[field]; out.source[field] = 'file'; }
  }

  // Une valeur d'env mal formée (hors valeur d'exemple) est une erreur de l'opérateur, pas une absence : on ne la masque pas.
  if (env.MASTER_ENCRYPTION_KEY && !weak(env.MASTER_ENCRYPTION_KEY) && !validMaster(env.MASTER_ENCRYPTION_KEY)) {
    const e = new Error('MASTER_ENCRYPTION_KEY invalide (64 caractères hexadécimaux attendus)'); e.code = 'MASTER_KEY_INVALID'; throw e;
  }
  if (!out.masterKey && dataExists) {
    const e = new Error(`Clé maître introuvable alors que la base contient déjà des données chiffrées : restaurez ${file} ou définissez MASTER_ENCRYPTION_KEY`);
    e.code = 'MASTER_KEY_MISSING'; throw e;
  }

  if (!out.jwtSecret) { out.jwtSecret = randomBytes(32).toString('hex'); out.generated.push('jwtSecret'); out.source.jwtSecret = 'generated'; }
  if (!out.masterKey) { out.masterKey = randomBytes(32).toString('hex'); out.generated.push('masterKey'); out.source.masterKey = 'generated'; }

  if (out.source.masterKey === 'file') { out.masterKeyId = stored.masterKeyId; out.oldKeys = stored.oldKeys; }

  if (out.generated.length) {
    // On persiste TOUT ce qui est utilisé depuis le fichier ou généré, sans écraser une clé d'env (qui reste source de vérité).
    const next = { jwtSecret: stored.jwtSecret || (out.source.jwtSecret === 'env' ? '' : out.jwtSecret), masterKey: stored.masterKey || (out.source.masterKey === 'env' ? '' : out.masterKey), createdAt: new Date().toISOString(), ...(stored.masterKeyId ? { masterKeyId: stored.masterKeyId } : {}), ...(stored.oldKeys ? { oldKeys: stored.oldKeys } : {}) };
    if (existsSync(file)) { try { next.createdAt = JSON.parse(readFileSync(file, 'utf8')).createdAt ?? next.createdAt; } catch { /* fichier illisible : réécrit */ } }
    writeSecretFile(file, `${JSON.stringify(next, null, 2)}\n`);
  }
  return out;
}
