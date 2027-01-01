import { parsePublicKey } from '../ssh-server/index.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import fp from 'fastify-plugin';
import fastifyJwt from '@fastify/jwt';
import fastifyCookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { guardPath } from './route-path.js';
import { createSessionLocks, isAllowedWhileLocked, LOCK_MODES, MAX_UNLOCK_FAILURES } from './session-lock.js';
import { createMemorySessionLocksRepo } from '../repos/session-locks.js';
import { verifyPassword, dummyVerify, hashPassword } from './password.js';
import { checkPassword, DEFAULT_PASSWORD_POLICY } from './policy.js';
import { ntHash } from './nthash.js';
import { widgetSchema } from '../desktops/schema.js';
import { generateSecret, verifyTotp, otpauthUri, generateBackupCodes, hashBackupCode, isBackupCodeShape } from './totp.js';
import { createGroupResolver } from './groups.js';
import { createIdentityService } from './external/service.js';
import { registerExternalRoutes, errorResponse } from './external/routes.js';
import { createDuoClient } from './duo.js';
import { registerPasswordResetRoutes } from './password-reset.js';
import { registerAppPasswordRoutes } from './app-passwords.js';
import { createMemoryPasswordResetsRepo } from '../repos/password-resets.js';
import { createMemoryTrustedDevicesRepo, createMemoryTwoFactorChallengesRepo } from '../repos/trusted-devices.js';

const REFRESH_COOKIE = 'ologicos_refresh';
const TRUST_COOKIE = 'ologicos_trusted_device';
const CHALLENGE_TTL_S = 300;
const MAX_2FA_ATTEMPTS = 5;
// Plafonds d'échecs par compte : les défis étant renouvelables avec le mot de passe, le plafond par défi ne suffit pas.
const ACCOUNT_2FA_LIMITS = [{ max: 10, windowMs: 15 * 60_000 }, { max: 50, windowMs: 24 * 3600_000 }];
const PUBLIC_ROUTES = new Set(['/api/health', '/api/health/active', '/api/node', '/api/auth/login', '/api/auth/providers', '/api/auth/login/2fa', '/api/auth/login/2fa/duo', '/api/auth/login/2fa/duo/status', '/api/auth/refresh', '/api/auth/logout', '/api/auth/password/options', '/api/auth/password/forgot', '/api/auth/password/reset', '/api/auth/password/reset/check', '/api/sso/service-login']);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export const publicUser = (u) => ({
  id: String(u._id), email: u.email, role: u.role, locale: u.locale, theme: u.theme,
  displayName: u.displayName ?? String(u.email).split('@')[0], allowedModules: u.allowedModules ?? '*', isActive: u.isActive !== false, serviceOnly: u.serviceOnly === true, authSource: u.authSource ?? 'local', groupIds: u.groupIds ?? [],
  autoLock: { delayMin: 0, action: 'lock', ...(u.autoLock ?? {}) },
  customTheme: u.customTheme ?? null, desktopLayout: u.desktopLayout ?? [], launcherFavorites: u.launcherFavorites ?? [], twoFactorEnabled: u.twoFactor?.enabled === true, totpEnabled: !!u.twoFactor?.secretEncrypted, duoEnabled: u.twoFactor?.duo?.enabled === true,
  // Profil personnel (jamais `ntHash` : seulement l'indicateur « défini »).
  sshPublicKeys: Array.isArray(u.sshPublicKeys) ? u.sshPublicKeys : [], username: u.username ?? null, firstName: u.firstName ?? '', lastName: u.lastName ?? '', mobile: u.mobile ?? '', phone: u.phone ?? '',
  jobTitle: u.jobTitle ?? '', organization: u.organization ?? '', avatar: u.avatar ?? '',
  timezone: u.timezone ?? '', dateFormat: u.dateFormat ?? 'auto', timeFormat: u.timeFormat ?? 'auto',
  notifications: { inApp: true, email: false, minSeverity: 'warning', sound: false, ...(u.notifications ?? {}) },
  smbPasswordSet: !!u.ntHash,
});

/** Libellé lisible d'un poste, déduit du User-Agent (ex. « Chrome sur Windows 11 »). */
export function deviceLabelFromUA(ua = '') {
  const s = String(ua).slice(0, 400);
  const os = /iPad/.test(s) ? 'iPad' : /iPhone/.test(s) ? 'iPhone' : /Android/.test(s) ? 'Android' : /Windows NT 1[01]/.test(s) ? 'Windows 10/11' : /Windows/.test(s) ? 'Windows' : /Mac OS X|Macintosh/.test(s) ? 'macOS' : /CrOS/.test(s) ? 'ChromeOS' : /Linux/.test(s) ? 'Linux' : null;
  const br = /Edg\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\/|CriOS/.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : null;
  return br && os ? `${br} sur ${os}` : br ?? os ?? 'Navigateur inconnu';
}

const HEX = '^#[0-9a-fA-F]{6}$';
const preferencesSchema = {
  type: 'object', additionalProperties: false, minProperties: 1,
  properties: {
    locale: { enum: ['fr', 'en'] },
    theme: { enum: ['ologicos-dark', 'ologicos-light', 'custom'] },
    customTheme: { type: 'object', required: ['base', 'accent'], additionalProperties: false, properties: { base: { enum: ['dark', 'light'] }, accent: { type: 'string', pattern: HEX } } },
    desktopLayout: { type: 'array', maxItems: 60, items: widgetSchema },
    // Verrouillage automatique après inactivité (0 = désactivé) : verrouiller l'écran ou passer en Kiosque.
    autoLock: { type: 'object', required: ['delayMin', 'action'], additionalProperties: false, properties: { delayMin: { type: 'integer', minimum: 0, maximum: 240 }, action: { enum: ['lock', 'kiosk'] } } },
    // Favoris du menu « Applications » : `module:<id>` ou `core:<id>`.
    launcherFavorites: { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', maxLength: 80, pattern: '^(module|core):[a-z0-9][a-z0-9_-]*$' } },
  },
};

const PHONE = '^[0-9+()\\-. x]{0,30}$';
const profileSchema = {
  type: 'object', additionalProperties: false, minProperties: 1,
  properties: {
    currentPassword: { type: 'string', maxLength: 512 },
    newPassword: { type: 'string', maxLength: 512 },
    email: { type: 'string', format: 'email', maxLength: 254 },
    username: { type: 'string', pattern: '^[a-zA-Z0-9._-]{2,40}$' },
    displayName: { type: 'string', minLength: 1, maxLength: 80 },
    firstName: { type: 'string', maxLength: 60 },
    lastName: { type: 'string', maxLength: 60 },
    mobile: { type: 'string', pattern: PHONE },
    phone: { type: 'string', pattern: PHONE },
    jobTitle: { type: 'string', maxLength: 80 },
    organization: { type: 'string', maxLength: 80 },
    // Avatar : data-URL d'image redimensionnée côté client (≈ 64 Ko max) ; chaîne vide = retrait.
    avatar: { type: 'string', pattern: '^(data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]{1,87000})?$' },
    timezone: { type: 'string', maxLength: 64 },
    dateFormat: { enum: ['auto', 'dmy', 'mdy', 'ymd'] },
    timeFormat: { enum: ['auto', '24h', '12h'] },
    notifications: {
      type: 'object', additionalProperties: false, minProperties: 1,
      properties: { inApp: { type: 'boolean' }, email: { type: 'boolean' }, sound: { type: 'boolean' }, minSeverity: { enum: ['info', 'warning', 'error', 'critical'] } },
    },
    locale: { enum: ['fr', 'en'] },
    theme: { enum: ['ologicos-dark', 'ologicos-light', 'custom'] },
    // Clés publiques SSH (une ligne `authorized_keys` chacune) : authentification des serveurs SFTP du portail ; validées et normalisées côté serveur.
    sshPublicKeys: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 8192 } },
  },
};
const smbPasswordSchema = {
  type: 'object', required: ['currentPassword', 'password'], additionalProperties: false,
  properties: { currentPassword: { type: 'string', maxLength: 512 }, password: { type: 'string', minLength: 8, maxLength: 512 } },
};
const TIMEZONES = new Set(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone').concat('UTC') : ['UTC']);
const isDup = (e) => e?.code === 11000;

/**
 * Plugin d'authentification. Toute route /api/* exige un JWT valide,
 * sauf PUBLIC_ROUTES. Dépend de repos { users, refreshTokens } (injectés).
 */
async function auth(app, { config, repos, crypto }) {
  if (!config.jwtSecret || config.jwtSecret.length < 32 || config.jwtSecret === 'change-me') {
    throw new Error('JWT_SECRET manquant ou trop faible (32 caractères minimum, openssl rand -hex 32)');
  }
  const { users, refreshTokens } = repos;
  const groupResolver = createGroupResolver(repos.groups);
  app.decorate('groupResolver', groupResolver);
  const trustedDevices = repos.trustedDevices ?? createMemoryTrustedDevicesRepo();
  const challenges = repos.twoFactorChallenges ?? createMemoryTwoFactorChallengesRepo();
  const trustedDays = () => app.systemSettings?.get().security?.trustedDeviceDays ?? 30;
  const require2fa = () => app.systemSettings?.get().security?.require2faForAdmins === true;
  // Les comptes externes (LDAP/OIDC) relèvent de la MFA du fournisseur : pas de TOTP local imposé.
  const isExternal = (u) => !!u.authSource && u.authSource !== 'local';
  const needsSetup = (u) => require2fa() && u.role === 'admin' && u.twoFactor?.enabled !== true && !isExternal(u);
  const autoLockMaxMin = () => app.systemSettings?.get().security?.maxIdleMinutes ?? 0;
  const view = (u) => ({ ...publicUser(u), mustSetup2fa: needsSetup(u), duoAvailable: duoActive() && !isExternal(u), autoLockMaxMin: autoLockMaxMin() });
  const locks = createSessionLocks(repos.sessionLocks ?? createMemorySessionLocksRepo());
  app.decorate('sessionLocks', locks);
  // Duo Security (Auth API) : configuration globale (réglages système), `app.duoFetch` surchargeable en test.
  const duo = createDuoClient({ getConfig: () => app.systemSettings?.getDuoConfig?.() ?? null, fetchImpl: (...a) => (app.duoFetch ?? fetch)(...a) });
  const duoActive = () => app.systemSettings?.get().duo?.enabled === true && !!app.systemSettings?.getDuoConfig?.();
  const duoUserOn = (u) => u.twoFactor?.duo?.enabled === true;
  const duoName = (u) => String(u._id); // identifiant Duo stable et opaque ; l'e-mail n'est qu'un alias d'affichage
  const aadOf = (u) => `user:${u._id}:totp`;
  const sealSecret = (u, secret) => crypto.encrypt(secret, aadOf(u));
  const openSecret = (u, payload) => crypto.decrypt(payload, aadOf(u));
  const sha256hex = (s) => createHash('sha256').update(s).digest('hex');
  // Réglages dynamiques (système) : durée de session (refresh) et politique de mot de passe, avec repli sur l'env/défauts.
  const refreshDays = () => app.systemSettings?.get().security?.sessionDurationHours / 24 || config.refreshTtlDays;
  const policy = () => app.systemSettings?.get().security?.passwordPolicy ?? DEFAULT_PASSWORD_POLICY;
  const audit = (req, action, extra = {}) => app.audit?.(req, action, extra);

  await app.register(fastifyCookie);
  await app.register(fastifyJwt, { secret: config.jwtSecret, sign: { expiresIn: config.accessTtl } });
  await app.register(rateLimit, { global: false });

  // Connexion TLS directe (HTTPS de l'interface) : cookies `Secure` sous un nom distinct. Sous le même nom, ils empêcheraient
  // l'accès HTTP de secours de poser les siens (un navigateur ne laisse pas HTTP écraser un cookie `Secure`).
  const ownTls = (req) => !config.cookieSecure && req.raw.socket?.encrypted === true;
  const cookieName = (req, name) => (ownTls(req) ? `${name}_tls` : name);
  const cookieSecure = (req) => config.cookieSecure || ownTls(req);

  const signAccess = (u, sid) => app.jwt.sign({ sub: String(u._id), role: u.role, tv: u.tokenVersion, sid });
  const refreshExpiry = () => new Date(Date.now() + refreshDays() * 86_400_000);

  /** Émet le cookie de refresh et retourne le `sid`, identifiant de session conservé à chaque rotation. */
  async function issueRefresh(reply, userId, sid = randomUUID()) {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = refreshExpiry();
    await refreshTokens.insert({ tokenHash: sha256(token), userId, sid, expiresAt });
    reply.setCookie(cookieName(reply.request, REFRESH_COOKIE), token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: cookieSecure(reply.request),
      path: '/api/auth',
      expires: expiresAt,
    });
    return sid;
  }

  /** Ouvre une session (cookie refresh + jeton d'accès) sans passer par /api/auth/login : utilisé par l'assistant de premier démarrage. */
  app.decorate('issueSession', async (reply, user) => {
    const sid = await issueRefresh(reply, user._id);
    return { accessToken: signAccess(user, sid), user: view(user) };
  });

  const clearRefresh = (reply) => reply.clearCookie(cookieName(reply.request, REFRESH_COOKIE), { path: '/api/auth' });

  // Garde globale JWT + contrôle de tokenVersion (révocation).
  app.decorate('authenticate', async (req, reply) => {
    try {
      await req.jwtVerify();
    } catch {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const user = await users.findById(req.user.sub);
    if (req.user.scope || !user || user.isActive === false || user.serviceOnly === true || user.tokenVersion !== req.user.tv) return reply.code(401).send({ error: 'unauthorized' });
    req.currentUser = await groupResolver.apply(user);
    req.lockMode = await locks.modeOf(req.user.sid);
    if (req.lockMode && !isAllowedWhileLocked(req.lockMode, req.method, guardPath(req))) return reply.code(423).send({ error: 'locked', mode: req.lockMode });
    // 2FA imposé aux administrateurs : tant qu'il n'est pas activé, seules les routes /api/auth/* restent accessibles.
    if (needsSetup(user) && !guardPath(req).startsWith('/api/auth/')) return reply.code(403).send({ error: '2fa_setup_required' });
  });

  // Routes publiques déclarées par les manifestes (`publicRoutes`), clé « METHOD /pattern/de/route ».
  const modulePublicRoutes = new Set();
  app.decorate('modulePublicRoutes', modulePublicRoutes);

  app.addHook('onRequest', async (req, reply) => {
    const path = guardPath(req);
    // L'assistant de premier démarrage (/api/system/setup/*) est public ; chaque route se verrouille elle-même (403) une fois l'installation terminée.
    if (!path.startsWith('/api/') || PUBLIC_ROUTES.has(path) || path.startsWith('/api/system/setup/') || /^\/api\/auth\/oidc\/[^/]+\/(start|callback)$/.test(path) || path === '/api/idp/forward/verify/:clientId') return;
    if (modulePublicRoutes.has(`${req.method} ${req.routeOptions?.url}`)) return;
    // Extension navigateur : jeton d'appareil, vérifié par chaque route (routes/extension.js). Jugé sur le motif routé.
    if (req.routeOptions?.url?.startsWith('/api/extension/v1/')) return;
    return app.authenticate(req, reply);
  });

  // Décorateur d'autorisation par rôle, utilisable par les routes : { preHandler: app.requireRole('admin') }
  app.decorate('requireRole', (...roles) => async (req, reply) => {
    // Kiosque verrouillé : mêmes refus qu'un viewer (la visibilité des instances, elle, garde le rôle réel).
    if (!roles.includes(req.lockMode ? 'viewer' : req.currentUser?.role)) return reply.code(403).send({ error: 'forbidden' });
  });

  // ───── Fournisseurs d'identité externes (LDAP/AD, OIDC) ─────
  const identity = repos.identityProviders
    ? createIdentityService({
      repo: repos.identityProviders, users, groups: repos.groups, crypto,
      license: { hasFeature: (f) => (app.license ? app.license.hasFeature(f) : true) },
      revoke: async (id) => { await users.bumpTokenVersion(id); await refreshTokens.deleteAllForUser(id); app.realtime?.gateway?.disconnectUser(id); },
      audit: (action, extra) => audit(null, action, extra), log: app.log,
    })
    : null;
  app.decorate('identityProviders', identity);

  /** Connexion LDAP/AD (`providerId` dans le corps de /api/auth/login) : mêmes réponses génériques et même session que le compte local. */
  async function externalLogin(req, reply) {
    const { email: username, password, providerId } = req.body;
    if (!identity) return reply.code(401).send({ error: 'invalid_credentials' });
    try {
      const { idp, user } = await identity.ldapLogin(providerId, username, password);
      await users.touchLogin(user._id);
      const sid = await issueRefresh(reply, user._id);
      audit(req, 'auth.login.success', { actor: user, meta: { provider: idp.name } });
      return { accessToken: signAccess(user, sid), user: view(user) };
    } catch (e) {
      const r = errorResponse(e); if (!r) throw e;
      audit(req, 'auth.login.failure', { actorEmail: username, outcome: 'failure', meta: { reason: e.code, provider: String(providerId).slice(0, 64) } });
      return reply.code(r.status).send(r.body);
    }
  }
  /** Le navigateur porte-t-il une session verrouillée ? (un aller-retour OIDC silencieux ne doit pas la contourner) */
  const hasLockedSession = async (req) => {
    const token = req.cookies?.[cookieName(req, REFRESH_COOKIE)];
    const row = token && refreshTokens.findByHash ? await refreshTokens.findByHash(sha256(token)) : null;
    return !!(row?.sid && await locks.modeOf(row.sid));
  };
  if (identity) registerExternalRoutes(app, { identity, users, config, issueRefresh, audit, hasLockedSession });

  registerAppPasswordRoutes(app, { users, audit });

  registerPasswordResetRoutes(app, { users, passwordResets: repos.passwordResets ?? createMemoryPasswordResetsRepo(), refreshTokens, trustedDevices, challenges, policy, audit });

  app.post(
    '/api/auth/login',
    {
      config: { rateLimit: { max: config.loginRateLimit ?? 10, timeWindow: '1 minute' } },
      schema: {
        body: {
          type: 'object',
          required: ['email', 'password'],
          additionalProperties: false,
          properties: { email: { type: 'string', maxLength: 254 }, password: { type: 'string', maxLength: 512 }, providerId: { type: 'string', maxLength: 64 } },
        },
      },
    },
    async (req, reply) => {
      const { email, password } = req.body;
      if (req.body.providerId) return externalLogin(req, reply);
      const user = await users.findByEmail(email);
      if (!user) {
        await dummyVerify(password);
        audit(req, 'auth.login.failure', { actorEmail: email, outcome: 'failure', meta: { reason: 'unknown_user' } });
        return reply.code(401).send({ error: 'invalid_credentials' });
      }
      if (!(await verifyPassword(user.passwordHash, password))) {
        audit(req, 'auth.login.failure', { actor: user, outcome: 'failure', meta: { reason: 'bad_password' } });
        return reply.code(401).send({ error: 'invalid_credentials' });
      }
      if (user.isActive === false) {
        // Même réponse générique que des identifiants invalides : ne révèle pas l'existence du compte.
        audit(req, 'auth.login.failure', { actor: user, outcome: 'failure', meta: { reason: 'suspended' } });
        return reply.code(401).send({ error: 'invalid_credentials' });
      }
      if (user.serviceOnly === true) {
        // Compte de service : aucun accès à la console ; réponse générique, identique à des identifiants invalides.
        audit(req, 'auth.login.failure', { actor: user, outcome: 'failure', meta: { reason: 'service_only' } });
        return reply.code(401).send({ error: 'invalid_credentials' });
      }
      if (user.twoFactor?.enabled === true) {
        const cookie = req.cookies?.[cookieName(req, TRUST_COOKIE)];
        const device = cookie && trustedDays() > 0 ? await trustedDevices.findValid(user._id, sha256hex(cookie)) : null;
        if (device) {
          await trustedDevices.touch(device.id, req.ip);
          audit(req, 'auth.login.success', { actor: user, meta: { trustedDevice: true } });
        } else {
          const jti = randomUUID();
          await challenges.create({ jti, userId: user._id, expiresAt: new Date(Date.now() + CHALLENGE_TTL_S * 1000) });
          const challengeToken = app.jwt.sign({ sub: String(user._id), scope: '2fa_pending', jti }, { expiresIn: CHALLENGE_TTL_S });
          return { requires2FA: true, challengeToken, trustedDeviceDays: trustedDays(), methods: { totp: !!user.twoFactor.secretEncrypted, duo: duoUserOn(user) && duoActive() } };
        }
      } else {
        audit(req, 'auth.login.success', { actor: user });
      }
      await users.touchLogin(user._id);
      const sid = await issueRefresh(reply, user._id);
      return { accessToken: signAccess(user, sid), user: view(user) };
    },
  );

  /** Vérifie un code TOTP ou de secours pour `user`. Retourne 'totp' | 'backup' | null ; consomme le pas / le code. */
  async function checkSecondFactor(user, code) {
    const tf = user.twoFactor;
    if (!tf?.enabled || typeof code !== 'string') return null;
    const c = code.trim();
    if (/^\d{6}$/.test(c)) {
      if (!tf.secretEncrypted) return null;
      const step = verifyTotp(openSecret(user, tf.secretEncrypted), c, { lastStep: tf.lastStep ?? -1 });
      if (step === null) return null;
      if (users.advanceTotpStep) return (await users.advanceTotpStep(user._id, step)) ? 'totp' : null;
      await users.update(user._id, { twoFactor: { ...tf, lastStep: step } });
      return 'totp';
    }
    if (!isBackupCodeShape(c)) return null;
    const h = hashBackupCode(c);
    if (users.consumeBackupCode) return (await users.consumeBackupCode(user._id, h)) ? 'backup' : null;
    const entry = tf.backupCodes?.find((b) => b.codeHash === h && !b.used);
    if (!entry) return null;
    await users.update(user._id, { twoFactor: { ...tf, backupCodes: tf.backupCodes.map((b) => (b === entry ? { ...b, used: true, usedAt: new Date() } : b)) } });
    return 'backup';
  }

  /** Code TOTP d'une action sensible (ex. révélation du coffre) : même anti-rejeu et même plafond d'échecs par compte que la connexion. */
  app.decorate('verifyTotpCode', async (user, code) => {
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return 'invalid';
    if (!(await challenges.reserveFailure(user._id, ACCOUNT_2FA_LIMITS))) return 'locked';
    if ((await checkSecondFactor(user, code)) !== 'totp') return 'invalid';
    await challenges.clearFailures(user._id);
    return 'ok';
  });

  app.post('/api/auth/login/2fa', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', required: ['challengeToken', 'code'], additionalProperties: false, properties: {
      challengeToken: { type: 'string', maxLength: 2048 }, code: { type: 'string', maxLength: 32 }, trustDevice: { type: 'boolean' },
    } } },
  }, async (req, reply) => {
    const { challengeToken, code, trustDevice } = req.body;
    let claims;
    try { claims = app.jwt.verify(challengeToken); } catch { return reply.code(401).send({ error: 'invalid_challenge' }); }
    if (claims.scope !== '2fa_pending' || !claims.jti) return reply.code(401).send({ error: 'invalid_challenge' });
    const attempts = await challenges.attempt(claims.jti);
    if (attempts === null) return reply.code(401).send({ error: 'invalid_challenge' });
    const user = await users.findById(claims.sub);
    if (!user || user.isActive === false || user.serviceOnly === true || user.twoFactor?.enabled !== true) { await challenges.delete(claims.jti); return reply.code(401).send({ error: 'invalid_challenge' }); }
    if (attempts > MAX_2FA_ATTEMPTS) {
      await challenges.delete(claims.jti);
      audit(req, 'auth.2fa.login.failure', { actor: user, outcome: 'failure', meta: { reason: 'too_many_attempts' } });
      return reply.code(429).send({ error: 'too_many_attempts' });
    }
    if (!(await challenges.reserveFailure(user._id, ACCOUNT_2FA_LIMITS))) {
      audit(req, 'auth.2fa.login.failure', { actor: user, outcome: 'failure', meta: { reason: 'account_locked' } });
      return reply.code(429).send({ error: 'too_many_attempts' });
    }
    const kind = await checkSecondFactor(user, code);
    if (!kind) {
      audit(req, 'auth.2fa.login.failure', { actor: user, outcome: 'failure', meta: { reason: 'bad_code', attempt: attempts } });
      return reply.code(401).send({ error: 'invalid_code', attemptsLeft: Math.max(0, MAX_2FA_ATTEMPTS - attempts) });
    }
    await challenges.delete(claims.jti);
    await challenges.clearFailures(user._id);
    return finishSecondFactor(req, reply, user, kind, trustDevice);
  });

  /** Fin commune du 2e facteur (code ou push Duo) : poste de confiance, session, audit. */
  async function finishSecondFactor(req, reply, user, kind, trustDevice) {
    if (kind === 'backup') audit(req, 'auth.2fa.backup_used', { actor: user });
    if (trustDevice === true && trustedDays() > 0) {
      const token = randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + trustedDays() * 86_400_000);
      await trustedDevices.create({ userId: user._id, tokenHash: sha256hex(token), deviceLabel: deviceLabelFromUA(req.headers['user-agent']), ipAddress: req.ip, expiresAt });
      reply.setCookie(cookieName(reply.request, TRUST_COOKIE), token, { httpOnly: true, sameSite: 'strict', secure: cookieSecure(reply.request), path: '/api/auth', expires: expiresAt });
      audit(req, 'auth.trusted_device.created', { actor: user });
    }
    await users.touchLogin(user._id);
    audit(req, 'auth.login.success', { actor: user, meta: { twoFactor: kind } });
    const sid = await issueRefresh(reply, user._id);
    return { accessToken: signAccess(user, sid), user: view(user) };
  }

  /** Valide un défi 2FA pour les routes Duo (sans consommer le défi). Retourne `{ claims, user }` ou répond et retourne null. */
  async function duoChallenge(req, reply, token) {
    let claims;
    try { claims = app.jwt.verify(token); } catch { reply.code(401).send({ error: 'invalid_challenge' }); return null; }
    if (claims.scope !== '2fa_pending' || !claims.jti) { reply.code(401).send({ error: 'invalid_challenge' }); return null; }
    const user = await users.findById(claims.sub);
    if (!user || user.isActive === false || user.serviceOnly === true || !duoUserOn(user)) { await challenges.delete(claims.jti); reply.code(401).send({ error: 'invalid_challenge' }); return null; }
    if (!duoActive()) { reply.code(503).send({ error: 'duo_unavailable' }); return null; }
    return { claims, user };
  }
  const duoFail = (reply, e) => reply.code(502).send({ error: 'duo_unavailable', reason: e?.code ?? 'DUO_ERROR' });

  // Étape 2 par Duo Push : lance la notification (5 envois max par défi), puis le client interroge /status.
  app.post('/api/auth/login/2fa/duo', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', required: ['challengeToken'], additionalProperties: false, properties: { challengeToken: { type: 'string', maxLength: 2048 } } } },
  }, async (req, reply) => {
    const c = await duoChallenge(req, reply, req.body.challengeToken);
    if (!c) return;
    const attempts = await challenges.attempt(c.claims.jti);
    if (attempts === null) return reply.code(401).send({ error: 'invalid_challenge' });
    if (attempts > MAX_2FA_ATTEMPTS) { await challenges.delete(c.claims.jti); return reply.code(429).send({ error: 'too_many_attempts' }); }
    try {
      const pre = await duo.preauth(duoName(c.user));
      if (pre.result !== 'auth') { audit(req, 'auth.2fa.login.failure', { actor: c.user, outcome: 'failure', meta: { reason: 'duo_' + pre.result, method: 'duo' } }); return reply.code(403).send({ error: 'duo_not_available' }); }
      await challenges.setTxid(c.claims.jti, await duo.push(duoName(c.user), { ip: req.ip }));
    } catch (e) { return duoFail(reply, e); }
    return { status: 'pending' };
  });

  app.get('/api/auth/login/2fa/duo/status', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    schema: { querystring: { type: 'object', required: ['challengeToken'], properties: { challengeToken: { type: 'string', maxLength: 2048 }, trust: { type: 'string', enum: ['0', '1'] } } } },
  }, async (req, reply) => {
    const c = await duoChallenge(req, reply, req.query.challengeToken);
    if (!c) return;
    const txid = await challenges.getTxid(c.claims.jti);
    if (!txid) return reply.code(401).send({ error: 'invalid_challenge' }); // défi consommé/expiré, ou aucun push envoyé
    let status;
    try { status = await duo.authStatus(txid); } catch (e) { return duoFail(reply, e); }
    if (status === 'pending') return { status };
    if (status === 'deny') {
      await challenges.delete(c.claims.jti);
      await challenges.reserveFailure(c.user._id, ACCOUNT_2FA_LIMITS);
      audit(req, 'auth.2fa.login.failure', { actor: c.user, outcome: 'failure', meta: { reason: 'duo_denied', method: 'duo' } });
      return { status: 'deny' };
    }
    if (!(await challenges.claim(c.claims.jti))) return reply.code(401).send({ error: 'invalid_challenge' }); // un autre appel a déjà consommé le défi
    await challenges.clearFailures(c.user._id);
    return { status: 'allow', ...(await finishSecondFactor(req, reply, c.user, 'duo', req.query.trust === '1')) };
  });

  app.post('/api/auth/refresh', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const token = req.cookies?.[cookieName(req, REFRESH_COOKIE)];
    if (!token) return reply.code(401).send({ error: 'unauthorized' });
    const consumed = await refreshTokens.consume(sha256(token));
    const row = consumed?.value ?? consumed; // compat. versions du driver
    if (!row) {
      clearRefresh(reply);
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const user = await users.findById(row.userId);
    if (!user || user.isActive === false || user.serviceOnly === true) return reply.code(401).send({ error: 'unauthorized' });
    const sid = await issueRefresh(reply, user._id, row.sid); // rotation
    const lock = await locks.modeOf(sid);
    if (lock) await locks.touch(sid, refreshExpiry());
    return { accessToken: signAccess(user, sid), user: view(user), lock };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies?.[cookieName(req, REFRESH_COOKIE)];
    if (token) await refreshTokens.deleteByHash(sha256(token));
    clearRefresh(reply);
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => ({ ...view(req.currentUser), lock: req.lockMode }));

  // ───── Verrouillage de la session (kiosque / écran) ─────
  app.post('/api/auth/lock', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', required: ['mode'], additionalProperties: false, properties: { mode: { enum: LOCK_MODES } } } },
  }, async (req, reply) => {
    const { sid } = req.user;
    if (!sid) return reply.code(409).send({ error: 'session_outdated' });
    const { mode } = req.body;
    // Durcir est libre ; assouplir exige le mot de passe.
    if (req.lockMode === 'screen' && mode === 'kiosk') return reply.code(423).send({ error: 'locked', mode: 'screen' });
    await locks.lock(sid, req.currentUser._id, mode, refreshExpiry());
    audit(req, 'auth.session.lock', { meta: { mode } });
    return { lock: mode };
  });

  app.post('/api/auth/unlock', {
    config: { rateLimit: { max: config.loginRateLimit ?? 10, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', required: ['password'], additionalProperties: false, properties: { password: { type: 'string', minLength: 1, maxLength: 512 }, username: { type: 'string', maxLength: 254 } } } },
  }, async (req, reply) => {
    const { sid } = req.user;
    const me = req.currentUser;
    // Aucun verrou connu (demande de verrouillage perdue en route) : le mot de passe est vérifié quand même,
    // sinon l'écran masqué côté navigateur s'ouvrirait avec n'importe quelle saisie.
    if (!sid) return reply.code(409).send({ error: 'session_outdated' });
    if (!req.lockMode) await locks.lock(sid, me._id, 'screen', refreshExpiry());
    const revoke = async () => {
      // Le verrou reste en place : les jetons d'accès déjà émis pour cette session ne redeviennent pas utilisables.
      await refreshTokens.deleteBySid(sid);
      clearRefresh(reply);
      audit(req, 'auth.session.unlock', { outcome: 'failure', meta: { reason: 'too_many_attempts' } });
      return reply.code(401).send({ error: 'session_revoked' });
    };
    // Compté avant la vérification : des essais simultanés ne peuvent pas dépasser le plafond.
    const attempts = await locks.addFailure(sid, 1);
    if (attempts > MAX_UNLOCK_FAILURES) return revoke();
    const { password, username } = req.body;
    let ok = false;
    if (isExternal(me)) {
      // LDAP : le fournisseur vérifie ; l'identité retournée doit être celle de la session. OIDC : pas de mot de passe ici.
      try { ok = !!identity && String((await identity.ldapLogin(me.authSource, username || me.email, password)).user._id) === String(me._id); } catch (e) {
        const r = errorResponse(e); if (!r) throw e;
        if (r.status !== 401) { await locks.addFailure(sid, -1); return reply.code(r.status).send(r.body); }
      }
    } else ok = await verifyPassword(me.passwordHash, password);
    if (!ok) {
      if (attempts >= MAX_UNLOCK_FAILURES) return revoke();
      audit(req, 'auth.session.unlock', { outcome: 'failure', meta: { reason: 'bad_password' } });
      return reply.code(403).send({ error: 'invalid_password', attemptsLeft: MAX_UNLOCK_FAILURES - attempts });
    }
    await locks.unlock(sid);
    audit(req, 'auth.session.unlock');
    return { lock: null };
  });

  // Préférences de l'utilisateur connecté : langue, thème, thème personnalisé, disposition des widgets.
  // Note : Fastify/Ajv RETIRE les champs inconnus (removeAdditional) au lieu de les rejeter ; un corps vide
  // après nettoyage est donc refusé ici, et `role` & co ne sont jamais appliqués.
  app.patch('/api/auth/me', { schema: { body: preferencesSchema } }, async (req, reply) => {
    if (!Object.keys(req.body ?? {}).length) return reply.code(400).send({ error: 'bad_request', message: 'aucune préférence valide' });
    const updated = await users.updatePreferences(req.currentUser._id, req.body);
    return view(updated);
  });

  // Profil personnel : identité, contacts, préférences, notifications ; seul le changement de courriel exige le mot de passe actuel. Tout rôle connecté.
  app.patch('/api/auth/profile', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: { body: profileSchema },
  }, async (req, reply) => {
    if (!Object.keys(req.body ?? {}).length) return reply.code(400).send({ error: 'bad_request', message: 'aucun champ valide' });
    const me = req.currentUser;
    const { currentPassword, newPassword, email, username, notifications, ...rest } = req.body;
    if (isExternal(me) && (newPassword !== undefined || (email !== undefined && email.trim().toLowerCase() !== me.email))) return reply.code(409).send({ error: 'external_account' });
    const prefs = { ...rest };
    if (prefs.timezone !== undefined && prefs.timezone !== '' && !TIMEZONES.has(prefs.timezone)) return reply.code(400).send({ error: 'bad_request', message: 'fuseau horaire inconnu' });
    if (username !== undefined) prefs.username = username.trim().toLowerCase();
    if (prefs.sshPublicKeys !== undefined) {
      const parsed = prefs.sshPublicKeys.map((l) => parsePublicKey(l));
      if (parsed.some((k) => !k)) return reply.code(400).send({ error: 'bad_request', message: 'clé publique SSH invalide' });
      const uniq = [...new Map(parsed.map((k) => [k.fingerprint, k])).values()];
      prefs.sshPublicKeys = uniq.map((k) => `${k.line}${k.comment ? ` ${k.comment}` : ''}`);
    }
    if (notifications) prefs.notifications = { ...(me.notifications ?? {}), ...notifications };
    // Nom d'affichage dérivé « prénom nom » quand l'utilisateur ne le fournit pas explicitement.
    if (prefs.displayName === undefined && (prefs.firstName !== undefined || prefs.lastName !== undefined)) {
      const full = `${prefs.firstName ?? me.firstName ?? ''} ${prefs.lastName ?? me.lastName ?? ''}`.trim();
      if (full) prefs.displayName = full.slice(0, 80);
    }
    const newEmail = email !== undefined ? email.trim().toLowerCase() : undefined;
    const emailChange = newEmail !== undefined && newEmail !== me.email;
    if (emailChange) prefs.email = newEmail;
    const sensitive = newPassword !== undefined || emailChange;

    if (!sensitive && currentPassword !== undefined) return reply.code(400).send({ error: 'bad_request', message: 'currentPassword requis avec newPassword ou email' });
    if (sensitive) {
      if (newPassword !== undefined && !newPassword) return reply.code(400).send({ error: 'bad_request', message: 'newPassword vide' });
      // Le changement de mot de passe ne redemande pas l'ancien (session déjà authentifiée) ; le courriel (récupération de compte) l'exige.
      if (emailChange) {
        if (!currentPassword) return reply.code(400).send({ error: 'bad_request', message: 'currentPassword requis' });
        if (!(await verifyPassword(me.passwordHash, currentPassword))) {
          audit(req, 'auth.profile.update', { outcome: 'failure', meta: { reason: 'bad_current_password' } });
          return reply.code(403).send({ error: 'invalid_current_password' });
        }
      }
      if (newPassword !== undefined) {
        const bad = checkPassword(newPassword, policy());
        if (bad.length) return reply.code(400).send({ error: 'weak_password', message: 'mot de passe non conforme à la politique', details: bad });
        prefs.passwordHash = await hashPassword(newPassword);
        prefs.passwordChangedAt = new Date();
      }
      if (emailChange && await users.findByEmail(newEmail)) return reply.code(409).send({ error: 'email_taken' });
    }
    if (!Object.keys(prefs).length) return reply.code(400).send({ error: 'bad_request', message: 'aucun champ valide' });

    let updated;
    try { updated = await users.update(me._id, prefs); } catch (e) {
      if (isDup(e)) return reply.code(409).send({ error: prefs.username !== undefined && e.message?.includes('username') ? 'username_taken' : 'email_taken' });
      throw e;
    }
    const fields = Object.keys(prefs).filter((f) => f !== 'passwordHash' && f !== 'passwordChangedAt' && f !== 'avatar').concat(newPassword !== undefined ? ['password'] : [], prefs.avatar !== undefined ? ['avatar'] : []);
    app.userAlerts?.invalidate(); // préférences de notification relues à chaud
    if (sensitive) {
      // Révocation de toutes les autres sessions ; la session courante est ré-émise.
      await users.bumpTokenVersion(me._id);
      await refreshTokens.deleteAllForUser(me._id);
      await trustedDevices.deleteAllForUser(me._id);
      const fresh = await users.findById(me._id);
      const sid = await issueRefresh(reply, fresh._id);
      audit(req, newPassword !== undefined ? 'auth.password.change' : 'auth.profile.update', { meta: { fields } });
      return { user: view(fresh), accessToken: signAccess(fresh, sid) };
    }
    audit(req, 'auth.profile.update', { meta: { fields } });
    return { user: view(updated ?? await users.findById(me._id)) };
  });

  // Déconnexion globale : invalide tous les JWT et refresh tokens de l'utilisateur.
  app.post('/api/auth/logout-all', async (req, reply) => {
    await users.bumpTokenVersion(req.currentUser._id);
    await refreshTokens.deleteAllForUser(req.currentUser._id);
    await trustedDevices.deleteAllForUser(req.currentUser._id);
    clearRefresh(reply);
    audit(req, 'auth.logout_all');
    return { ok: true };
  });

  // ───── 2FA : enrôlement, désactivation, postes de confiance (utilisateur courant) ─────
  const noCrypto = (reply) => reply.code(503).send({ error: 'crypto_unavailable' });
  const strict = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  const clearTrust = (reply) => reply.clearCookie(cookieName(reply.request, TRUST_COOKIE), { path: '/api/auth' });

  // Mot de passe SMB / NTLM : hash NT chiffré sur la fiche (`user:<id>:smb`), lu par les modules via `ctx.users.getNtHash`. Jamais relu par une API.
  const smbAad = (u) => `user:${u._id}:smb`;
  app.put('/api/auth/smb-password', { ...strict, schema: { body: smbPasswordSchema } }, async (req, reply) => {
    if (!crypto) return noCrypto(reply);
    const me = req.currentUser;
    if (!(await verifyPassword(me.passwordHash, req.body.currentPassword))) {
      audit(req, 'auth.smb_password.set', { outcome: 'failure', meta: { reason: 'bad_current_password' } });
      return reply.code(403).send({ error: 'invalid_current_password' });
    }
    const updated = await users.update(me._id, { ntHash: crypto.encrypt(ntHash(req.body.password).toString('hex'), smbAad(me)), ntHashAt: new Date() });
    audit(req, 'auth.smb_password.set');
    return { user: view(updated ?? await users.findById(me._id)) };
  });
  app.delete('/api/auth/smb-password', async (req) => {
    await users.unset(req.currentUser._id, ['ntHash', 'ntHashAt']);
    audit(req, 'auth.smb_password.clear');
    return { user: view(await users.findById(req.currentUser._id)) };
  });

  app.post('/api/auth/2fa/setup', strict, async (req, reply) => {
    if (!crypto) return noCrypto(reply);
    const user = req.currentUser;
    if (isExternal(user)) return reply.code(409).send({ error: 'external_account' });
    if (user.twoFactor?.secretEncrypted) return reply.code(409).send({ error: '2fa_already_enabled' });
    const secret = generateSecret();
    await users.update(user._id, { twoFactor: { ...(user.twoFactor ?? {}), enabled: user.twoFactor?.enabled === true, pendingSecretEncrypted: sealSecret(user, secret) } });
    const otpauth = otpauthUri(user.email, secret);
    return { qrCodeDataUrl: await QRCode.toDataURL(otpauth, { margin: 1, width: 240 }), manualSecret: secret, otpauthUri: otpauth };
  });

  app.post('/api/auth/2fa/verify-setup', { ...strict, schema: { body: { type: 'object', required: ['code'], additionalProperties: false, properties: { code: { type: 'string', pattern: '^\\d{6}$' } } } } }, async (req, reply) => {
    if (!crypto) return noCrypto(reply);
    const user = req.currentUser; const tf = user.twoFactor ?? {};
    if (tf.secretEncrypted) return reply.code(409).send({ error: '2fa_already_enabled' });
    if (!tf.pendingSecretEncrypted) return reply.code(400).send({ error: 'no_pending_setup' });
    const step = verifyTotp(openSecret(user, tf.pendingSecretEncrypted), req.body.code);
    if (step === null) { audit(req, 'auth.2fa.enable', { outcome: 'failure', meta: { reason: 'bad_code' } }); return reply.code(401).send({ error: 'invalid_code' }); }
    const backupCodes = generateBackupCodes(8);
    await users.update(user._id, { twoFactor: {
      ...(tf.duo ? { duo: tf.duo } : {}),
      enabled: true, secretEncrypted: tf.pendingSecretEncrypted, enabledAt: new Date(), lastStep: step,
      backupCodes: backupCodes.map((c) => ({ codeHash: hashBackupCode(c), used: false })),
    } });
    // Les autres sessions sont révoquées ; la session courante est ré-émise.
    await users.bumpTokenVersion(user._id);
    await refreshTokens.deleteAllForUser(user._id);
    const fresh = await users.findById(user._id);
    const sid = await issueRefresh(reply, fresh._id);
    audit(req, 'auth.2fa.enabled');
    return { backupCodes, accessToken: signAccess(fresh, sid), user: view(fresh) };
  });

  app.post('/api/auth/2fa/disable', { ...strict, schema: { body: { type: 'object', required: ['password', 'code'], additionalProperties: false, properties: { password: { type: 'string', maxLength: 512 }, code: { type: 'string', maxLength: 32 } } } } }, async (req, reply) => {
    if (!crypto) return noCrypto(reply);
    const user = req.currentUser;
    if (!user.twoFactor?.secretEncrypted) return reply.code(409).send({ error: '2fa_not_enabled' });
    if (!(await verifyPassword(user.passwordHash, req.body.password))) { audit(req, 'auth.2fa.disable', { outcome: 'failure', meta: { reason: 'bad_password' } }); return reply.code(403).send({ error: 'invalid_current_password' }); }
    if (!(await checkSecondFactor(user, req.body.code))) { audit(req, 'auth.2fa.disable', { outcome: 'failure', meta: { reason: 'bad_code' } }); return reply.code(401).send({ error: 'invalid_code' }); }
    // Duo reste actif : seul le TOTP est retiré (les codes de secours restent valides).
    const keepDuo = duoUserOn(user);
    await users.update(user._id, { twoFactor: keepDuo
      ? { ...user.twoFactor, secretEncrypted: null, pendingSecretEncrypted: null, lastStep: -1 }
      : { enabled: false, secretEncrypted: null, enabledAt: null, backupCodes: [], lastStep: -1 } });
    await trustedDevices.deleteAllForUser(user._id);
    clearTrust(reply);
    audit(req, 'auth.2fa.disabled');
    return { ok: true, user: view(await users.findById(user._id)) };
  });

  // ───── Duo Mobile : enrôlement (QR) ou liaison par push si l'utilisateur Duo existe déjà ; désactivation ─────
  const PENDING_TTL_MS = 10 * 60_000;
  const duoPendingOf = (u) => { const p = u.twoFactor?.duoPending; return p && new Date(p.expiresAt) > new Date() ? p : null; };
  const setTf = (u, patch) => users.update(u._id, { twoFactor: { ...(u.twoFactor ?? {}), ...patch } });

  app.post('/api/auth/2fa/duo/setup', strict, async (req, reply) => {
    if (!crypto) return noCrypto(reply);
    const user = req.currentUser;
    if (isExternal(user)) return reply.code(409).send({ error: 'external_account' });
    if (!duoActive()) return reply.code(409).send({ error: 'duo_disabled' });
    if (duoUserOn(user)) return reply.code(409).send({ error: '2fa_already_enabled' });
    try {
      const pre = await duo.preauth(duoName(user));
      const expiresAt = new Date(Date.now() + PENDING_TTL_MS);
      if (pre.result === 'enroll') {
        const e = await duo.enroll(duoName(user), user.email);
        await setTf(user, { duoPending: { mode: 'enroll', activationEncrypted: sealSecret(user, e.activationCode), expiresAt } });
        return { mode: 'enroll', activationUrl: e.activationUrl, qrCodeDataUrl: await QRCode.toDataURL(e.activationUrl, { margin: 1, width: 240 }) };
      }
      if (pre.result === 'auth') { // appareil déjà lié à cet identifiant Duo : preuve de possession par push
        const txid = await duo.push(duoName(user), { ip: req.ip });
        await setTf(user, { duoPending: { mode: 'push', txid, expiresAt } });
        return { mode: 'push' };
      }
      return reply.code(403).send({ error: 'duo_not_available' });
    } catch (e) { return duoFail(reply, e); }
  });

  app.get('/api/auth/2fa/duo/status', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!crypto) return noCrypto(reply);
    const user = req.currentUser;
    const p = duoPendingOf(user);
    if (!p) return reply.code(400).send({ error: 'no_pending_setup' });
    let ok = false;
    try {
      if (p.mode === 'enroll') {
        const st = await duo.enrollStatus(duoName(user), openSecret(user, p.activationEncrypted));
        if (st === 'invalid') { await setTf(user, { duoPending: null }); return reply.code(410).send({ error: 'activation_expired' }); }
        ok = st === 'success';
      } else {
        const st = await duo.authStatus(p.txid);
        if (st === 'deny') { await setTf(user, { duoPending: null }); audit(req, 'auth.2fa.enable', { outcome: 'failure', meta: { reason: 'duo_denied', method: 'duo' } }); return { status: 'deny' }; }
        ok = st === 'allow';
      }
    } catch (e) { return duoFail(reply, e); }
    if (!ok) return { status: 'pending' };
    // Si Duo est le premier facteur : 8 codes de secours (affichés une seule fois). Sinon les codes existants restent valables.
    const tf = user.twoFactor ?? {};
    const firstFactor = tf.enabled !== true;
    const backupCodes = firstFactor ? generateBackupCodes(8) : null;
    await users.update(user._id, { twoFactor: {
      ...tf, duoPending: null, duo: { enabled: true, username: duoName(user), enrolledAt: new Date() }, enabled: true, enabledAt: tf.enabledAt ?? new Date(),
      ...(firstFactor ? { backupCodes: backupCodes.map((c) => ({ codeHash: hashBackupCode(c), used: false })), lastStep: -1 } : {}),
    } });
    await users.bumpTokenVersion(user._id);
    await refreshTokens.deleteAllForUser(user._id);
    const fresh = await users.findById(user._id);
    const sid = await issueRefresh(reply, fresh._id);
    audit(req, 'auth.2fa.enabled', { meta: { method: 'duo' } });
    return { status: 'success', backupCodes, accessToken: signAccess(fresh, sid), user: view(fresh) };
  });

  app.post('/api/auth/2fa/duo/disable', { ...strict, schema: { body: { type: 'object', required: ['password', 'code'], additionalProperties: false, properties: { password: { type: 'string', maxLength: 512 }, code: { type: 'string', maxLength: 32 } } } } }, async (req, reply) => {
    const user = req.currentUser;
    if (!duoUserOn(user)) return reply.code(409).send({ error: '2fa_not_enabled' });
    if (!(await verifyPassword(user.passwordHash, req.body.password))) { audit(req, 'auth.2fa.disable', { outcome: 'failure', meta: { reason: 'bad_password', method: 'duo' } }); return reply.code(403).send({ error: 'invalid_current_password' }); }
    if (!(await checkSecondFactor(user, req.body.code))) { audit(req, 'auth.2fa.disable', { outcome: 'failure', meta: { reason: 'bad_code', method: 'duo' } }); return reply.code(401).send({ error: 'invalid_code' }); }
    const { duo: _d, duoPending: _p, ...rest } = user.twoFactor;
    await users.update(user._id, { twoFactor: rest.secretEncrypted ? rest : { enabled: false, secretEncrypted: null, enabledAt: null, backupCodes: [], lastStep: -1 } });
    await trustedDevices.deleteAllForUser(user._id);
    clearTrust(reply);
    audit(req, 'auth.2fa.disabled', { meta: { method: 'duo' } });
    return { ok: true, user: view(await users.findById(user._id)) };
  });

  app.get('/api/auth/2fa/trusted-devices', async (req) => {
    const current = req.cookies?.[cookieName(req, TRUST_COOKIE)];
    const currentHash = current ? sha256hex(current) : null;
    const rows = await trustedDevices.list(req.currentUser._id);
    return rows.map(({ id, deviceLabel, ipAddress, createdAt, lastUsedAt, expiresAt, tokenHash }) => ({ id, deviceLabel, ipAddress, createdAt, lastUsedAt, expiresAt, current: !!currentHash && tokenHash === currentHash }));
  });

  app.delete('/api/auth/2fa/trusted-devices/:deviceId', { schema: { params: { type: 'object', required: ['deviceId'], properties: { deviceId: { type: 'string', maxLength: 64 } } } } }, async (req, reply) => {
    if (!(await trustedDevices.delete(req.currentUser._id, req.params.deviceId))) return reply.code(404).send({ error: 'not_found' });
    audit(req, 'auth.trusted_device.revoked');
    return { ok: true };
  });

  app.delete('/api/auth/2fa/trusted-devices', async (req, reply) => {
    await trustedDevices.deleteAllForUser(req.currentUser._id);
    clearTrust(reply);
    audit(req, 'auth.trusted_device.revoked', { meta: { all: true } });
    return { ok: true };
  });
}

// fastify-plugin : le hook JWT doit s'appliquer à TOUTES les routes (cœur et modules), pas seulement à ce plugin.
export const authPlugin = fp(auth, { name: 'ologicos-auth' });
