// Mot de passe perdu : npm run user:reset-password -- <courriel> [--disable-2fa]
// Docker : docker compose exec <service> npm run user:reset-password -- <courriel>
//
// Affiche UNE fois un mot de passe temporaire (à changer ensuite dans « Mon profil ») et ferme toutes les sessions du compte.
// La 2FA reste exigée, sauf avec --disable-2fa (application d'authentification et codes de secours perdus).
import { loadConfig } from '../src/config/env.js';
import { resolveDataDir } from '../src/bootstrap/paths.js';
import { ensureSecrets } from '../src/bootstrap/autoSecrets.js';
import { readRuntimeConfig, resolveMongo } from '../src/bootstrap/runtimeConfig.js';
import { connectDb, closeDb } from '../src/config/db.js';
import { createUsersRepo } from '../src/repos/users.js';
import { createRefreshTokensRepo } from '../src/repos/refresh-tokens.js';
import { createTrustedDevicesRepo, createTwoFactorChallengesRepo } from '../src/repos/trusted-devices.js';
import { createPasswordResetsRepo } from '../src/repos/password-resets.js';
import { createSettingsRepo } from '../src/repos/settings.js';
import { createAuditRepo } from '../src/repos/audit.js';
import { resetFromServer } from '../src/auth/password-reset.js';

const args = process.argv.slice(2);
const email = args.find((a) => !a.startsWith('--'));
const disable2fa = args.includes('--disable-2fa');
if (!email || args.some((a) => a.startsWith('--') && a !== '--disable-2fa')) {
  console.error('Usage : npm run user:reset-password -- <courriel> [--disable-2fa]');
  process.exit(2);
}

const dataDir = resolveDataDir();
const secrets = ensureSecrets({ env: process.env, dataDir, dataExists: true });
const base = loadConfig({ ...process.env, JWT_SECRET: secrets.jwtSecret, MASTER_ENCRYPTION_KEY: secrets.masterKey });
const runtime = readRuntimeConfig({ dataDir, masterKey: base.masterKey, masterKeyId: base.masterKeyId, oldKeys: base.oldKeys });
const mongo = resolveMongo({ env: process.env, runtime });
const config = loadConfig({ ...process.env, JWT_SECRET: secrets.jwtSecret, MASTER_ENCRYPTION_KEY: secrets.masterKey, MONGO_URI: mongo.mongoUri, MONGO_DB: mongo.mongoDb });

const db = await connectDb(config);
let code = 0;
try {
  const settings = await createSettingsRepo(db).get();
  const r = await resetFromServer({
    users: createUsersRepo(db),
    refreshTokens: createRefreshTokensRepo(db),
    trustedDevices: createTrustedDevicesRepo(db),
    challenges: createTwoFactorChallengesRepo(db),
    passwordResets: createPasswordResetsRepo(db),
  }, email, { policy: settings?.values?.security?.passwordPolicy, disable2fa });
  // Écriture attendue (pas l'auditeur « sans attente » du serveur) : la base est fermée juste après.
  await createAuditRepo(db).insert({ ts: new Date(), action: 'auth.password.reset_cli', outcome: 'success', actorId: String(r.user._id), actorEmail: r.user.email, targetType: 'user', targetId: String(r.user._id), ip: null, meta: { fields: disable2fa ? ['password', 'twoFactor'] : ['password'] } })
    .catch((e) => console.error(`Audit non enregistré : ${e.message}`));
  console.log(`Compte : ${r.user.email} (base ${config.mongoDb})`);
  console.log(`Mot de passe temporaire : ${r.password}`);
  console.log('Sessions fermées. Changez ce mot de passe dès la connexion (Mon profil).');
  if (r.twoFactorKept) console.log('La 2FA reste active. Application et codes de secours perdus ? Relancez avec --disable-2fa.');
  if (r.user.isActive === false) console.log('Attention : ce compte est suspendu, un administrateur doit le réactiver.');
} catch (e) {
  code = 1;
  console.error(e.message);
} finally {
  await closeDb();
}
process.exit(code);
