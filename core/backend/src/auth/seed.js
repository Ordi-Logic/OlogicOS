import { hashPassword } from './password.js';

const WEAK = new Set(['', 'change-me', 'admin', 'password']);

/** Crée le premier administrateur si aucun utilisateur n'existe. */
export async function seedAdmin(users, { adminEmail, adminPassword }, log = console) {
  if ((await users.count()) > 0) return false;
  if (!adminEmail || WEAK.has(adminPassword) || adminPassword.length < 8) {
    log.warn?.('Aucun utilisateur et ADMIN_EMAIL/ADMIN_PASSWORD absents ou trop faibles : admin non créé');
    return false;
  }
  await users.create({ email: adminEmail, passwordHash: await hashPassword(adminPassword), role: 'admin' });
  log.info?.({ email: adminEmail }, 'Administrateur initial créé');
  return true;
}
