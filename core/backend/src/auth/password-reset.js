import { createHash, randomBytes } from 'node:crypto';
import { hashPassword } from './password.js';
import { checkPassword } from './policy.js';

const TTL_MS = { email: 30 * 60_000, admin: 24 * 3600_000 };
const EMAIL_COOLDOWN_MS = 2 * 60_000;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** Seuls les comptes locaux, actifs et ouvrant des sessions peuvent réinitialiser leur mot de passe. */
export const isResettable = (u) => !!u && (!u.authSource || u.authSource === 'local') && u.isActive !== false && u.serviceOnly !== true;

/** Chemin de la page de réinitialisation : le jeton est dans le fragment, jamais envoyé au serveur ni journalisé. */
export const resetPath = (token) => `/reset-password#token=${token}`;

/** Émet un jeton à usage unique, lié au `tokenVersion` et au courriel courants. */
export async function issueResetToken(repo, user, origin) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + TTL_MS[origin]);
  await repo.replaceForUser({ userId: user._id, origin, tokenHash: sha256(token), tokenVersion: user.tokenVersion, email: user.email, expiresAt });
  return { token, expiresAt };
}

const MAIL = {
  fr: { subject: 'Réinitialisation de votre mot de passe', intro: 'Une réinitialisation du mot de passe de votre compte a été demandée.', action: 'Choisir un nouveau mot de passe', note: 'Ce lien expire dans 30 minutes et ne sert qu\'une fois. Si vous n\'êtes pas à l\'origine de la demande, ignorez ce message.' },
  en: { subject: 'Reset your password', intro: 'A password reset was requested for your account.', action: 'Choose a new password', note: 'This link expires in 30 minutes and can be used only once. If you did not request it, ignore this message.' },
};

const tokenBody = { type: 'string', minLength: 20, maxLength: 128 };

/**
 * Routes publiques de récupération de mot de passe. La 2FA n'est pas touchée : elle reste exigée à la connexion suivante.
 * L'envoi exige `general.publicUrl` (jamais l'en-tête `Host`, falsifiable) et une intégration courriel par défaut active.
 */
export function registerPasswordResetRoutes(app, { users, passwordResets, refreshTokens, trustedDevices, challenges, policy, audit }) {
  const inFlight = new Set();
  const publicUrl = () => (app.systemSettings?.get().general?.publicUrl ?? '').replace(/\/+$/, '');

  async function mailAvailable() {
    if (!publicUrl() || !app.integrations) return false;
    return (await app.integrations.list({ category: 'email' })).some((i) => i.isDefault && i.enabled !== false);
  }

  async function sendLink(req, email) {
    const user = await users.findByEmail(email);
    if (!isResettable(user) || !(await mailAvailable())) return;
    const id = String(user._id);
    if (inFlight.has(id)) return;
    inFlight.add(id);
    try {
      const last = await passwordResets.lastIssuedAt(id, 'email');
      if (last && Date.now() - last.getTime() < EMAIL_COOLDOWN_MS) return;
      const lang = user.locale === 'en' ? 'en' : 'fr';
      const L = MAIL[lang];
      const { token } = await issueResetToken(passwordResets, user, 'email');
      const url = `${publicUrl()}${resetPath(token)}`;
      const href = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
      const r = await app.integrations.facadeFor('core').email.send({
        to: user.email,
        subject: L.subject,
        html: `<p><a href="${href}">${L.action}</a></p><p>${L.note}</p>`,
        text: `${L.intro}\n\n${url}\n\n${L.note}`,
        hud: { title: L.subject, message: L.intro, lang, instanceName: app.systemSettings?.get().general?.instanceName },
      });
      if (!r.ok) app.log.warn({ code: r.code }, 'Courriel de réinitialisation non envoyé');
      audit(req, 'auth.password.reset_request', { actor: user, outcome: r.ok ? 'success' : 'failure', meta: r.ok ? {} : { reason: r.code } });
    } finally {
      inFlight.delete(id);
    }
  }

  /** Jeton encore utilisable : non expiré, compte toujours éligible et inchangé depuis l'émission. */
  async function resolve(token) {
    const row = await passwordResets.findByHash(sha256(token));
    const user = row && await users.findById(row.userId);
    return isResettable(user) && user.tokenVersion === row.tokenVersion && user.email === row.email ? user : null;
  }

  const limit = (max) => ({ rateLimit: { max, timeWindow: '1 minute' } });
  const invalid = (req, reply) => {
    audit(req, 'auth.password.reset_failure', { outcome: 'failure', meta: { reason: 'invalid_token' } });
    return reply.code(400).send({ error: 'invalid_token' });
  };

  app.get('/api/auth/password/options', { config: limit(60) }, async () => ({ email: await mailAvailable() }));

  app.post('/api/auth/password/forgot', {
    config: limit(5),
    schema: { body: { type: 'object', required: ['email'], additionalProperties: false, properties: { email: { type: 'string', maxLength: 254 } } } },
  }, async (req) => {
    // Envoi non attendu : ni la réponse ni sa durée ne révèlent l'existence du compte.
    void sendLink(req, req.body.email).catch((e) => app.log.warn({ code: e?.code ?? 'FAILED' }, 'Réinitialisation de mot de passe : échec'));
    return { ok: true };
  });

  app.post('/api/auth/password/reset/check', {
    config: limit(20),
    schema: { body: { type: 'object', required: ['token'], additionalProperties: false, properties: { token: tokenBody } } },
  }, async (req, reply) => {
    const user = await resolve(req.body.token);
    return user ? { ok: true, policy: policy() } : invalid(req, reply);
  });

  app.post('/api/auth/password/reset', {
    config: limit(10),
    schema: { body: { type: 'object', required: ['token', 'newPassword'], additionalProperties: false, properties: { token: tokenBody, newPassword: { type: 'string', maxLength: 512 } } } },
  }, async (req, reply) => {
    const { token, newPassword } = req.body;
    const user = await resolve(token);
    if (!user) return invalid(req, reply);
    // La politique est vérifiée avant de consommer le jeton : une saisie refusée ne brûle pas le lien.
    const bad = checkPassword(newPassword, policy());
    if (bad.length) return reply.code(400).send({ error: 'weak_password', details: bad });
    const passwordHash = await hashPassword(newPassword);
    if (!(await passwordResets.consume(sha256(token)))) return invalid(req, reply);
    await users.update(user._id, { passwordHash, passwordChangedAt: new Date() });
    await users.unset(user._id, ['appPasswords']);
    await users.bumpTokenVersion(user._id);
    await refreshTokens.deleteAllForUser(user._id);
    await trustedDevices.deleteAllForUser(user._id);
    await challenges.deleteAllForUser?.(user._id);
    await passwordResets.deleteAllForUser(user._id);
    audit(req, 'auth.password.reset_success', { actor: user });
    return { ok: true };
  });
}

/** Mot de passe temporaire aléatoire satisfaisant toutes les politiques possibles (casse mixte, chiffre, symbole, longueur). */
export function temporaryPassword(policy) {
  return `${randomBytes(96).toString('base64url').slice(0, Math.max(20, policy?.minLength ?? 0) - 4)}aZ7!`;
}

/** Réinitialisation depuis le serveur (`npm run user:reset-password`) : dernier recours quand personne ne peut se connecter. */
export async function resetFromServer({ users, refreshTokens, trustedDevices, challenges, passwordResets }, email, { policy, disable2fa = false } = {}) {
  const user = await users.findByEmail(email);
  if (!user) throw new Error('Compte introuvable.');
  if (user.authSource && user.authSource !== 'local') throw new Error('Compte externe (LDAP/OIDC) : réinitialisez le mot de passe chez le fournisseur.');
  if (user.serviceOnly === true) throw new Error('Compte de service : modifiez-le depuis l\'application Utilisateurs.');
  const password = temporaryPassword(policy);
  await users.update(user._id, {
    passwordHash: await hashPassword(password),
    passwordChangedAt: new Date(),
    ...(disable2fa ? { twoFactor: { enabled: false, secretEncrypted: null, enabledAt: null, backupCodes: [], lastStep: -1 } } : {}),
  });
  await users.unset(user._id, ['appPasswords']);
  await users.bumpTokenVersion(user._id);
  await refreshTokens.deleteAllForUser(user._id);
  await trustedDevices.deleteAllForUser(user._id);
  await challenges.deleteAllForUser(user._id);
  await passwordResets.deleteAllForUser(user._id);
  return { user, password, twoFactorKept: !disable2fa && user.twoFactor?.enabled === true };
}
