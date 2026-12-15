import { hashPassword } from './password.js';

const WEAK = new Set(['', 'change-me', 'admin', 'password']);

/** Crée le premier administrateur si aucun utilisateur n'existe. */
export async function seedAdmin(users, { adminEmail, adminPassword }, log = console) {
  if ((await users.count()) > 0) return false;
  if (!adminEmail || WEAK.has(adminPassword) || adminPassword.length < 8) {
    // Sans ADMIN_EMAIL, c'est le cas normal d'un premier démarrage : l'assistant (/api/system/setup) créera le compte.
    if (adminEmail) log.warn?.('ADMIN_EMAIL/ADMIN_PASSWORD trop faibles (8 caractères minimum, hors valeurs d\'exemple) : admin non créé');
    else log.info?.('Aucun utilisateur : le premier administrateur sera créé par l\'assistant de premier démarrage');
    return false;
  }
  await users.create({ email: adminEmail, passwordHash: await hashPassword(adminPassword), role: 'admin' });
  log.info?.({ email: adminEmail }, 'Administrateur initial créé');
  return true;
}
