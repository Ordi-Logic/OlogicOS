// Rotation de la clé maître : npm run crypto:rotate [-- --dry-run]
//
// Procédure :
//   1. Générer une nouvelle clé :  openssl rand -hex 32
//   2. .env : MASTER_ENCRYPTION_KEY=<nouvelle>  MASTER_ENCRYPTION_KEY_ID=k2
//             OLD_ENCRYPTION_KEYS=k1:<ancienne clé>
//   3. npm run crypto:rotate -- --dry-run   (simulation), puis npm run crypto:rotate
//   4. Quand le rapport est propre : retirer l'ancienne clé de OLD_ENCRYPTION_KEYS et redémarrer.
import { loadConfig } from '../src/config/env.js';
import { resolveDataDir } from '../src/bootstrap/paths.js';
import { ensureSecrets } from '../src/bootstrap/autoSecrets.js';
import { readRuntimeConfig, writeRuntimeConfig, resolveMongo, runtimeFile } from '../src/bootstrap/runtimeConfig.js';
import { existsSync } from 'node:fs';
import { connectDb, closeDb } from '../src/config/db.js';
import { createCrypto } from '../src/crypto/index.js';
import { createInstancesRepo } from '../src/repos/instances.js';
import { rotateSecrets } from '../src/crypto/rotate.js';
import { createIntegrationsRepo } from '../src/integrations/repo.js';
import { rotateIntegrationSecrets } from '../src/integrations/rotate.js';
import { createSettingsRepo } from '../src/repos/settings.js';
import { rotateSettingsSecrets } from '../src/system/rotate.js';
import { createUsersRepo } from '../src/repos/users.js';
import { rotateTwoFactorSecrets } from '../src/auth/rotate.js';
import { createIdentityProvidersRepo } from '../src/repos/identity-providers.js';
import { rotateIdentitySecrets } from '../src/auth/external/rotate.js';
import { createIdpRepo } from '../src/repos/idp.js';
import { rotateIdpKey } from '../src/auth/provider/rotate.js';
import { createVaultRepo } from '../src/vault/repo.js';
import { rotateVaultKeys } from '../src/vault/rotate.js';

import { createPushRepo } from '../src/push/repo.js';
import { rotatePushKey } from '../src/push/rotate.js';
import { createSatellitesRepo } from '../src/repos/satellites.js';
import { rotateMasterRoleSecrets } from '../src/satellites/masters.js';

const dryRun = process.argv.includes('--dry-run');
// Clés : variables d'environnement, sinon `${DATA_DIR}/secrets/keys.json` (génération automatique). Jamais de nouvelle clé ici.
const dataDir = resolveDataDir();
const secrets = ensureSecrets({ env: process.env, dataDir, dataExists: true });
const base = loadConfig({ ...process.env, JWT_SECRET: secrets.jwtSecret, MASTER_ENCRYPTION_KEY: secrets.masterKey });
const runtime = readRuntimeConfig({ dataDir, masterKey: base.masterKey, masterKeyId: base.masterKeyId, oldKeys: base.oldKeys });
const mongo = resolveMongo({ env: process.env, runtime });
const config = loadConfig({ ...process.env, JWT_SECRET: secrets.jwtSecret, MASTER_ENCRYPTION_KEY: secrets.masterKey, MONGO_URI: mongo.mongoUri, MONGO_DB: mongo.mongoDb });
const crypto = createCrypto({ masterKey: config.masterKey, masterKeyId: config.masterKeyId, oldKeys: config.oldKeys });

const db = await connectDb(config);
let code = 0;
try {
  const r = await rotateSecrets({ instances: createInstancesRepo(db), crypto, dryRun });
  console.log(`${dryRun ? '[simulation] ' : ''}clé courante : ${crypto.currentKeyId} · base : ${config.mongoDb}`);
  console.log(`instances : ${r.instances} · secrets : ${r.secrets} · rechiffrés : ${r.rotated} · déjà à jour : ${r.upToDate} · conflits : ${r.conflicts} · échecs : ${r.failed.length}`);
  for (const f of r.failed) console.error(`  ÉCHEC instance ${f.instanceId} champ ${f.field} : ${f.reason}`);
  const ri = await rotateIntegrationSecrets({ repo: createIntegrationsRepo(db), crypto, dryRun });
  console.log(`connecteurs : ${ri.integrations} · secrets : ${ri.secrets} · rechiffrés : ${ri.rotated} · déjà à jour : ${ri.upToDate} · conflits : ${ri.conflicts} · échecs : ${ri.failed.length}`);
  for (const f of ri.failed) console.error(`  ÉCHEC connecteur ${f.id} champ ${f.field} : ${f.reason}`);
  const rs = await rotateSettingsSecrets({ repo: createSettingsRepo(db), crypto, dryRun });
  console.log(`réglages système : ${rs.secrets} secret(s) · rechiffrés : ${rs.rotated} · déjà à jour : ${rs.upToDate} · conflits : ${rs.conflicts} · échecs : ${rs.failed.length}`);
  for (const f of rs.failed) console.error(`  ÉCHEC réglages champ ${f.field} : ${f.reason}`);
  const rt = await rotateTwoFactorSecrets({ users: createUsersRepo(db), crypto, dryRun });
  console.log(`secrets 2FA : ${rt.secrets} · rechiffrés : ${rt.rotated} · déjà à jour : ${rt.upToDate} · échecs : ${rt.failed.length}`);
  for (const f of rt.failed) console.error(`  ÉCHEC 2FA utilisateur ${f.id} champ ${f.field} : ${f.reason}`);
  const rv = await rotateVaultKeys({ repo: createVaultRepo(db), crypto, dryRun });
  console.log(`coffre-fort : ${rv.credentials} entrée(s) · clés d'enveloppe rechiffrées : ${rv.rotated} · déjà à jour : ${rv.upToDate} · conflits : ${rv.conflicts} · échecs : ${rv.failed.length}`);
  for (const f of rv.failed) console.error(`  ÉCHEC coffre-fort entrée ${f.id} : ${f.reason}`);
  const rp = await rotateIdentitySecrets({ repo: createIdentityProvidersRepo(db), crypto, dryRun });
  console.log(`fournisseurs d'identité : ${rp.providers} · secrets : ${rp.secrets} · rechiffrés : ${rp.rotated} · déjà à jour : ${rp.upToDate} · conflits : ${rp.conflicts} · échecs : ${rp.failed.length}`);
  for (const f of rp.failed) console.error(`  ÉCHEC fournisseur ${f.id} champ ${f.field} : ${f.reason}`);
  const rk = await rotateIdpKey({ repo: createIdpRepo(db), crypto, dryRun });
  console.log(`clé de signature SSO : ${rk.secrets} · rechiffrée : ${rk.rotated} · déjà à jour : ${rk.upToDate} · échecs : ${rk.failed.length}`);
  for (const f of rk.failed) console.error(`  ÉCHEC clé SSO : ${f.reason}`);
  r.failed.push(...rk.failed); r.conflicts += rk.conflicts;
  const rw = await rotatePushKey({ repo: createPushRepo(db), crypto, dryRun });
  console.log(`clé VAPID (push) : ${rw.secrets} · rechiffrée : ${rw.rotated} · déjà à jour : ${rw.upToDate} · échecs : ${rw.failed.length}`);
  for (const f of rw.failed) console.error(`  ÉCHEC clé VAPID : ${f.reason}`);
  r.failed.push(...rw.failed);
  const rm = await rotateMasterRoleSecrets({ repo: createSatellitesRepo(db), crypto, dryRun });
  console.log(`maîtres secondaires (URI MongoDB) : ${rm.secrets} · rechiffrées : ${rm.rotated} · déjà à jour : ${rm.upToDate} · échecs : ${rm.failed.length}`);
  for (const f of rm.failed) console.error(`  ÉCHEC maître secondaire ${f.id} : ${f.reason}`);
  r.failed.push(...rm.failed);
  r.failed.push(...ri.failed, ...rs.failed, ...rt.failed, ...rv.failed, ...rp.failed); r.conflicts += ri.conflicts + rs.conflicts + rv.conflicts + rp.conflicts;
  if (r.failed.length || r.conflicts) { code = 1; console.error('Relancez la commande après correction ; ne retirez pas l\'ancienne clé tant que le rapport n\'est pas propre.'); }
  else if (!dryRun && existsSync(runtimeFile(dataDir)) && runtime.mongoUri) {
    writeRuntimeConfig({ dataDir, masterKey: config.masterKey, masterKeyId: config.masterKeyId, oldKeys: config.oldKeys, mongoUri: runtime.mongoUri, mongoDb: runtime.mongoDb });
    console.log('configuration runtime (runtime.json) : rechiffrée avec la clé courante');
  }
  if (!r.failed.length && !r.conflicts && !dryRun) console.log('Terminé : vous pouvez retirer l\'ancienne clé de OLD_ENCRYPTION_KEYS.');
} finally {
  await closeDb();
}
process.exit(code);
