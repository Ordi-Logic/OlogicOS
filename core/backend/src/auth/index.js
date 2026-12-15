import { createHash, randomBytes } from 'node:crypto';
import fp from 'fastify-plugin';
import fastifyJwt from '@fastify/jwt';
import fastifyCookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { verifyPassword, dummyVerify, hashPassword } from './password.js';
import { checkPassword, DEFAULT_PASSWORD_POLICY } from './policy.js';
import { widgetSchema } from '../desktops/schema.js';

const REFRESH_COOKIE = 'ologicos_refresh';
const PUBLIC_ROUTES = new Set(['/api/health', '/api/auth/login', '/api/auth/refresh', '/api/auth/logout']);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export const publicUser = (u) => ({
  id: String(u._id), email: u.email, role: u.role, locale: u.locale, theme: u.theme,
  displayName: u.displayName ?? String(u.email).split('@')[0], allowedModules: u.allowedModules ?? '*', isActive: u.isActive !== false,
  customTheme: u.customTheme ?? null, desktopLayout: u.desktopLayout ?? [],
});

const HEX = '^#[0-9a-fA-F]{6}$';
const preferencesSchema = {
  type: 'object', additionalProperties: false, minProperties: 1,
  properties: {
    locale: { enum: ['fr', 'en'] },
    theme: { enum: ['ologicos-dark', 'ologicos-light', 'custom'] },
    customTheme: { type: 'object', required: ['base', 'accent'], additionalProperties: false, properties: { base: { enum: ['dark', 'light'] }, accent: { type: 'string', pattern: HEX } } },
    desktopLayout: { type: 'array', maxItems: 60, items: widgetSchema },
  },
};

const profileSchema = {
  type: 'object', additionalProperties: false, minProperties: 1,
  properties: {
    currentPassword: { type: 'string', maxLength: 512 },
    newPassword: { type: 'string', maxLength: 512 },
    displayName: { type: 'string', minLength: 1, maxLength: 80 },
    locale: { enum: ['fr', 'en'] },
    theme: { enum: ['ologicos-dark', 'ologicos-light', 'custom'] },
  },
};

/**
 * Plugin d'authentification. Toute route /api/* exige un JWT valide,
 * sauf PUBLIC_ROUTES. Dépend de repos { users, refreshTokens } (injectés).
 */
async function auth(app, { config, repos }) {
  if (!config.jwtSecret || config.jwtSecret.length < 32 || config.jwtSecret === 'change-me') {
    throw new Error('JWT_SECRET manquant ou trop faible (32 caractères minimum, openssl rand -hex 32)');
  }
  const { users, refreshTokens } = repos;
  // Réglages dynamiques (système) : durée de session (refresh) et politique de mot de passe, avec repli sur l'env/défauts.
  const refreshDays = () => app.systemSettings?.get().security?.sessionDurationHours / 24 || config.refreshTtlDays;
  const policy = () => app.systemSettings?.get().security?.passwordPolicy ?? DEFAULT_PASSWORD_POLICY;
  const audit = (req, action, extra = {}) => app.audit?.(req, action, extra);

  await app.register(fastifyCookie);
  await app.register(fastifyJwt, { secret: config.jwtSecret, sign: { expiresIn: config.accessTtl } });
  await app.register(rateLimit, { global: false });

  const signAccess = (u) => app.jwt.sign({ sub: String(u._id), role: u.role, tv: u.tokenVersion });

  async function issueRefresh(reply, userId) {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + refreshDays() * 86_400_000);
    await refreshTokens.insert({ tokenHash: sha256(token), userId, expiresAt });
    reply.setCookie(REFRESH_COOKIE, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: config.cookieSecure,
      path: '/api/auth',
      expires: expiresAt,
    });
  }

  /** Ouvre une session (cookie refresh + jeton d'accès) sans passer par /api/auth/login : utilisé par l'assistant de premier démarrage. */
  app.decorate('issueSession', async (reply, user) => {
    await issueRefresh(reply, user._id);
    return { accessToken: signAccess(user), user: publicUser(user) };
  });

  const clearRefresh = (reply) => reply.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });

  // Garde globale JWT + contrôle de tokenVersion (révocation).
  app.decorate('authenticate', async (req, reply) => {
    try {
      await req.jwtVerify();
    } catch {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const user = await users.findById(req.user.sub);
    if (!user || user.isActive === false || user.tokenVersion !== req.user.tv) return reply.code(401).send({ error: 'unauthorized' });
    req.currentUser = user;
  });

  // Routes publiques déclarées par les manifestes (`publicRoutes`), clé « METHOD /pattern/de/route ».
  const modulePublicRoutes = new Set();
  app.decorate('modulePublicRoutes', modulePublicRoutes);

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0];
    // L'assistant de premier démarrage (/api/system/setup/*) est public ; chaque route se verrouille elle-même (403) une fois l'installation terminée.
    if (!path.startsWith('/api/') || PUBLIC_ROUTES.has(path) || path.startsWith('/api/system/setup/')) return;
    if (modulePublicRoutes.has(`${req.method} ${req.routeOptions?.url}`)) return;
    return app.authenticate(req, reply);
  });

  // Décorateur d'autorisation par rôle, utilisable par les routes : { preHandler: app.requireRole('admin') }
  app.decorate('requireRole', (...roles) => async (req, reply) => {
    if (!roles.includes(req.currentUser?.role)) return reply.code(403).send({ error: 'forbidden' });
  });

  app.post(
    '/api/auth/login',
    {
      config: { rateLimit: { max: config.loginRateLimit ?? 10, timeWindow: '1 minute' } },
      schema: {
        body: {
          type: 'object',
          required: ['email', 'password'],
          additionalProperties: false,
          properties: { email: { type: 'string', maxLength: 254 }, password: { type: 'string', maxLength: 512 } },
        },
      },
    },
    async (req, reply) => {
      const { email, password } = req.body;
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
      await users.touchLogin(user._id);
      audit(req, 'auth.login.success', { actor: user });
      await issueRefresh(reply, user._id);
      return { accessToken: signAccess(user), user: publicUser(user) };
    },
  );

  app.post('/api/auth/refresh', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const token = req.cookies?.[REFRESH_COOKIE];
    if (!token) return reply.code(401).send({ error: 'unauthorized' });
    const consumed = await refreshTokens.consume(sha256(token));
    const row = consumed?.value ?? consumed; // compat. versions du driver
    if (!row) {
      clearRefresh(reply);
      return reply.code(401).send({ error: 'unauthorized' });
    }
    const user = await users.findById(row.userId);
    if (!user || user.isActive === false) return reply.code(401).send({ error: 'unauthorized' });
    await issueRefresh(reply, user._id); // rotation
    return { accessToken: signAccess(user), user: publicUser(user) };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies?.[REFRESH_COOKIE];
    if (token) await refreshTokens.deleteByHash(sha256(token));
    clearRefresh(reply);
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => publicUser(req.currentUser));

  // Préférences de l'utilisateur connecté : langue, thème, thème personnalisé, disposition des widgets.
  // Note : Fastify/Ajv RETIRE les champs inconnus (removeAdditional) au lieu de les rejeter ; un corps vide
  // après nettoyage est donc refusé ici, et `role` & co ne sont jamais appliqués.
  app.patch('/api/auth/me', { schema: { body: preferencesSchema } }, async (req, reply) => {
    if (!Object.keys(req.body ?? {}).length) return reply.code(400).send({ error: 'bad_request', message: 'aucune préférence valide' });
    const updated = await users.updatePreferences(req.currentUser._id, req.body);
    return publicUser(updated);
  });

  // Profil personnel : mot de passe (ancien requis), nom d'affichage, langue, thème. Tout rôle connecté.
  app.patch('/api/auth/profile', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: { body: profileSchema },
  }, async (req, reply) => {
    const { currentPassword, newPassword, ...prefs } = req.body ?? {};
    if (!Object.keys(req.body ?? {}).length) return reply.code(400).send({ error: 'bad_request', message: 'aucun champ valide' });
    if (newPassword !== undefined || currentPassword !== undefined) {
      if (!newPassword || !currentPassword) return reply.code(400).send({ error: 'bad_request', message: 'currentPassword et newPassword requis' });
      if (!(await verifyPassword(req.currentUser.passwordHash, currentPassword))) {
        audit(req, 'auth.password.change', { outcome: 'failure', meta: { reason: 'bad_current_password' } });
        return reply.code(403).send({ error: 'invalid_current_password' });
      }
      const bad = checkPassword(newPassword, policy());
      if (bad.length) return reply.code(400).send({ error: 'weak_password', message: 'mot de passe non conforme à la politique', details: bad });
      await users.update(req.currentUser._id, { ...prefs, passwordHash: await hashPassword(newPassword), passwordChangedAt: new Date() });
      // Révocation de toutes les autres sessions ; la session courante est ré-émise.
      await users.bumpTokenVersion(req.currentUser._id);
      await refreshTokens.deleteAllForUser(req.currentUser._id);
      const fresh = await users.findById(req.currentUser._id);
      await issueRefresh(reply, fresh._id);
      audit(req, 'auth.password.change', { meta: { fields: ['password', ...Object.keys(prefs)] } });
      return { user: publicUser(fresh), accessToken: signAccess(fresh) };
    }
    const updated = await users.updatePreferences(req.currentUser._id, prefs);
    audit(req, 'auth.profile.update', { meta: { fields: Object.keys(prefs) } });
    return { user: publicUser(updated) };
  });

  // Déconnexion globale : invalide tous les JWT et refresh tokens de l'utilisateur.
  app.post('/api/auth/logout-all', async (req, reply) => {
    await users.bumpTokenVersion(req.currentUser._id);
    await refreshTokens.deleteAllForUser(req.currentUser._id);
    clearRefresh(reply);
    audit(req, 'auth.logout_all');
    return { ok: true };
  });
}

// fastify-plugin : le hook JWT doit s'appliquer à TOUTES les routes (cœur et modules), pas seulement à ce plugin.
export const authPlugin = fp(auth, { name: 'ologicos-auth' });
