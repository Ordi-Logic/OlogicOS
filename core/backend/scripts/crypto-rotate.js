// Rotation de la clé maître : npm run crypto:rotate [-- --dry-run]
//
// Procédure :
//   1. Générer une nouvelle clé :  openssl rand -hex 32
//   2. .env : MASTER_ENCRYPTION_KEY=<nouvelle>  MASTER_ENCRYPTION_KEY_ID=k2
//             OLD_ENCRYPTION_KEYS=k1:<ancienne clé>
//   3. npm run crypto:rotate -- --dry-run   (simulation), puis npm run crypto:rotate
//   4. Quand le rapport est propre : retirer l'ancienne clé de OLD_ENCRYPTION_KEYS et redémarrer.
import { loadConfig } from '../src/config/env.js';
import { connectDb, closeDb } from '../src/config/db.js';
import { createCrypto } from '../src/crypto/index.js';
import { createInstancesRepo } from '../src/repos/instances.js';
import { rotateSecrets } from '../src/crypto/rotate.js';

const dryRun = process.argv.includes('--dry-run');
const config = loadConfig();
const crypto = createCrypto({ masterKey: config.masterKey, masterKeyId: config.masterKeyId, oldKeys: config.oldKeys });

const db = await connectDb(config);
let code = 0;
try {
  const r = await rotateSecrets({ instances: createInstancesRepo(db), crypto, dryRun });
  console.log(`${dryRun ? '[simulation] ' : ''}clé courante : ${crypto.currentKeyId} · base : ${config.mongoDb}`);
  console.log(`instances : ${r.instances} · secrets : ${r.secrets} · rechiffrés : ${r.rotated} · déjà à jour : ${r.upToDate} · conflits : ${r.conflicts} · échecs : ${r.failed.length}`);
  for (const f of r.failed) console.error(`  ÉCHEC instance ${f.instanceId} champ ${f.field} : ${f.reason}`);
  if (r.failed.length || r.conflicts) { code = 1; console.error('Relancez la commande après correction ; ne retirez pas l\'ancienne clé tant que le rapport n\'est pas propre.'); }
  else if (!dryRun) console.log('Terminé : vous pouvez retirer l\'ancienne clé de OLD_ENCRYPTION_KEYS.');
} finally {
  await closeDb();
}
process.exit(code);
