// Extension navigateur : appairage (session normale, /api/auth/extension/*) et API de l'appareil (/api/extension/v1/*,
// jeton d'appareil seulement). Les droits sur les entrées sont ceux du coffre : aucune règle propre à l'extension.
import {
  DEVICE_IDLE_MS, IDLE_MINUTES, MAX_DEVICES, PIN_MIN, checkPin, consumePairingCode, createDevice, findDevice, isUnlocked,
  issuePairingCode, lockDevice, publicDevice, unlockDevice,
} from '../auth/extension-devices.js';
import { TARGETS } from '../../../../extension/package.js';
import { readProductVersion } from '../satellite/version.js';
import { extensionArchive } from '../system/extension-archive.js';
import { auditRow } from '../vault/audit.js';
import { generatePassword } from '../vault/generators.js';
import { urlMatches } from '../vault/urls.js';

const FILLABLE = ['username_password', 'totp'];
const id = { type: 'string', maxLength: 64 };
const origin = { type: 'string', minLength: 1, maxLength: 300 };
const password = { type: 'string', minLength: 1, maxLength: 4096 };
const username = { type: 'string', minLength: 1, maxLength: 256 };
const body = (properties, required = []) => ({ body: { type: 'object', additionalProperties: false, properties, required } });
const pin = { type: 'string', minLength: PIN_MIN, maxLength: 64 };
const limit = (max) => ({ rateLimit: { max, timeWindow: '1 minute' } });

/** Origine exacte d'une page Web (`https://hote[:port]`), sinon null. */
const pageOrigin = (value) => {
  try { const u = new URL(value); return ['http:', 'https:'].includes(u.protocol) && u.origin === value ? u : null; } catch { return null; }
};

export async function extensionRoutes(app, { vault, audit, devices, users }) {
  const security = () => app.systemSettings?.get().security ?? {};
  const enabled = () => security().allowBrowserExtension === true;
  const record = (req, action, extra) => audit.insert(auditRow(req, action, extra))
    .catch((e) => req.log.error({ err: e.message, action }, 'Audit du coffre non enregistré'));
  const refuse = (reply, status, code) => reply.code(status).send({ error: code, message: code });
  const fail = (reply, e) => {
    if (!e?.vault) throw e;
    return reply.code(e.statusCode).send({ error: e.code, message: e.code });
  };
  /** Compte encore autorisé à se servir d'un appareil. */
  const usable = (u) => !!u && u.isActive !== false && u.serviceOnly !== true
    && !(security().require2faForAdmins === true && u.role === 'admin' && u.twoFactor?.enabled !== true && (u.authSource ?? 'local') === 'local');

  // ── Gestion depuis la session normale ────────────────────────────────────────────────────────────────
  const session = { preHandler: async (req, reply) => { if (req.lockMode) return refuse(reply, 403, 'forbidden'); } };

  app.get('/api/auth/extension', session, async (req) => ({
    enabled: enabled(), devices: (await devices.listForUser(req.currentUser._id)).filter((d) => d.tokenVersion === req.currentUser.tokenVersion).map(publicDevice),
  }));

  app.post('/api/auth/extension/pairing-code', { ...session, config: limit(10) }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (!enabled()) return refuse(reply, 403, 'EXTENSION_DISABLED');
    if (!usable(req.currentUser)) return refuse(reply, 403, 'forbidden');
    return issuePairingCode(devices, req.currentUser);
  });

  app.get('/api/auth/extension/download/:target', {
    ...session, config: limit(10), schema: { params: { type: 'object', properties: { target: { type: 'string', enum: TARGETS } } } },
  }, async (req, reply) => {
    if (!enabled()) return refuse(reply, 403, 'EXTENSION_DISABLED');
    if (!usable(req.currentUser)) return refuse(reply, 403, 'forbidden');
    const version = readProductVersion();
    const archive = await extensionArchive(req.params.target, version);
    return reply.header('cache-control', 'no-store').type('application/zip')
      .header('content-disposition', `attachment; filename="ologicos-extension-${req.params.target}-${version}.zip"`).send(archive);
  });

  const revoke = async (req, reply, userId) => {
    if (!(await devices.delete(req.params.deviceId, userId))) return refuse(reply, 404, 'not_found');
    await record(req, 'EXTENSION_REVOKE', {});
    return { ok: true };
  };
  app.delete('/api/auth/extension/devices/:deviceId', { ...session, schema: { params: { type: 'object', properties: { deviceId: id } } } },
    (req, reply) => revoke(req, reply, req.currentUser._id));

  // L'administrateur voit et coupe les appareils d'un compte ; cela ne lui ouvre rien du coffre.
  const admin = { preHandler: app.requireRole('admin'), schema: { params: { type: 'object', properties: { id, deviceId: id } } } };
  app.get('/api/system/users/:id/extension-devices', admin, async (req) => (await devices.listForUser(req.params.id)).map(publicDevice));
  app.delete('/api/system/users/:id/extension-devices/:deviceId', admin, (req, reply) => revoke(req, reply, req.params.id));

  // ── API de l'appareil (aucun cookie, aucun jeton de session) ──────────────────────────────────────────
  app.post('/api/extension/v1/pair', { config: limit(10), schema: body({ code: { type: 'string', maxLength: 32 }, label: { type: 'string', minLength: 1, maxLength: 60 }, pin }, ['code', 'pin']) }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (!enabled()) return refuse(reply, 403, 'EXTENSION_DISABLED');
    const pairing = await consumePairingCode(devices, req.body.code);
    const user = pairing && await users.findById(pairing.userId);
    if (!usable(user) || user.tokenVersion !== pairing.tokenVersion) return refuse(reply, 401, 'PAIRING_INVALID');
    if ((await devices.listForUser(user._id)).filter((d) => d.pinHash && d.tokenVersion === user.tokenVersion && new Date(d.expiresAt) > new Date()).length >= MAX_DEVICES) return refuse(reply, 409, 'TOO_MANY_DEVICES');
    const { token } = await createDevice(devices, user, req.body.label?.trim() || 'Extension', req.body.pin);
    req.currentUser = user;
    await record(req, 'EXTENSION_PAIR', {});
    return reply.code(201).send({ token, user: { email: user.email } });
  });

  const authenticate = async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const token = /^Bearer (olx_[\w-]{20,100})$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return refuse(reply, 401, 'unauthorized');
    if (!enabled()) return refuse(reply, 403, 'EXTENSION_DISABLED');
    const device = await findDevice(devices, token);
    const user = device && await users.findById(device.userId);
    // Sans PIN : appairé avant le verrouillage, à appairer de nouveau.
    if (!usable(user) || !device.pinHash || user.tokenVersion !== device.tokenVersion) return refuse(reply, 401, 'unauthorized');
    req.currentUser = await app.groupResolver.apply(user);
    req.extensionDevice = device;
    await devices.update(device.id, { lastUsedAt: new Date(), expiresAt: new Date(Date.now() + DEVICE_IDLE_MS) });
  };
  /** Même réglage que la révélation : avec lui, le déverrouillage exige aussi un code 2FA. */
  const needsTotp = (user) => security().requireTotpForVaultReveal === true && user.twoFactor?.enabled === true;
  const unlocked = (req) => isUnlocked(req.extensionDevice, req.headers['x-ologicos-unlock'])
    && (!needsTotp(req.currentUser) || req.extensionDevice.unlockedWithTotp === true);
  /** Chaque appel accepté repousse le reverrouillage. */
  const requireUnlocked = async (req, reply) => {
    if (!unlocked(req)) return refuse(reply, 423, 'EXTENSION_LOCKED');
    await devices.update(req.extensionDevice.id, { unlockedUntil: new Date(Date.now() + req.extensionDevice.idleMinutes * 60_000) });
  };

  // `onRequest` : sans jeton valide (401) ni appareil déverrouillé (423), refus avant toute validation du contenu.
  const config = (max, schema) => ({ config: limit(max), ...(schema ? { schema } : {}) });
  const paired = (max = 60, schema) => ({ onRequest: authenticate, ...config(max, schema) });
  const device = (max = 60, schema) => ({ onRequest: [authenticate, requireUnlocked], ...config(max, schema) });

  const summary = (e) => ({ id: e.id, type: e.type, label: e.label, username: e.usernamePreview, urls: e.urls, hasTotp: e.hasTotp, canEdit: e.canEdit && e.usageCount === 0 });
  const usableEntries = async (user) => (await vault.list(user)).filter((e) => FILLABLE.includes(e.type) && e.canReveal);

  app.get('/api/extension/v1/status', paired(), async (req) => ({
    user: { email: req.currentUser.email }, locked: !unlocked(req), needsTotp: needsTotp(req.currentUser), version: readProductVersion(),
  }));

  app.post('/api/extension/v1/unlock', paired(10, body({ pin: { type: 'string', minLength: 1, maxLength: 64 }, totpCode: { type: 'string', maxLength: 16 }, idleMinutes: { type: 'integer', enum: IDLE_MINUTES } }, ['pin'])), async (req, reply) => {
    const verdict = await checkPin(devices, req.extensionDevice, req.body.pin);
    if (verdict === 'revoke') {
      await devices.delete(req.extensionDevice.id, req.extensionDevice.userId);
      await record(req, 'EXTENSION_REVOKE', { reason: 'PIN_ATTEMPTS' });
      return refuse(reply, 401, 'PIN_REVOKED');
    }
    if (verdict !== 'ok') return refuse(reply, 403, 'PIN_INVALID');
    const totp = needsTotp(req.currentUser);
    if (totp) {
      const code = await app.verifyTotpCode(req.currentUser, req.body.totpCode ?? '');
      if (code === 'locked') return refuse(reply, 429, 'VAULT_TOTP_LOCKED');
      if (code !== 'ok') return refuse(reply, 403, 'VAULT_TOTP_INVALID');
    }
    return { unlockKey: await unlockDevice(devices, req.extensionDevice, { idleMinutes: req.body.idleMinutes, totp }) };
  });

  app.post('/api/extension/v1/lock', paired(30), async (req) => {
    await lockDevice(devices, req.extensionDevice.id);
    return { ok: true };
  });

  app.get('/api/extension/v1/matches', device(120, { querystring: { type: 'object', required: ['origin'], properties: { origin } } }), async (req, reply) => {
    if (!pageOrigin(req.query.origin)) return refuse(reply, 400, 'ORIGIN_INVALID');
    return (await usableEntries(req.currentUser)).filter((e) => e.urls.some((u) => urlMatches(u, req.query.origin))).map(summary);
  });

  app.get('/api/extension/v1/search', device(120, { querystring: { type: 'object', required: ['q'], properties: { q: { type: 'string', minLength: 1, maxLength: 100 } } } }), async (req) => {
    const q = req.query.q.toLowerCase();
    return (await usableEntries(req.currentUser))
      .filter((e) => [e.label, e.usernamePreview, ...e.urls].some((v) => String(v ?? '').toLowerCase().includes(q)))
      .slice(0, 30).map(summary);
  });

  /** Secret d'une entrée (jamais la clé TOTP : le code du moment). La ligne d'audit précède la réponse, sinon rien. */
  const handOut = async (req, reply, action, check) => {
    let credential = null;
    try {
      credential = await vault.load(req.body.id, req.currentUser);
      if (!FILLABLE.includes(credential.type) || !check(credential)) {
        await record(req, action, { credential, outcome: 'failure', reason: 'ORIGIN_MISMATCH', origin: req.body.origin });
        return refuse(reply, 403, 'ORIGIN_MISMATCH');
      }
      const { secretPayload: p } = await vault.reveal(req.currentUser, credential.id);
      const otp = p.totpSecret ? await vault.totpCode(req.currentUser, credential.id) : null;
      try { await audit.insert(auditRow(req, action, { credential, origin: req.body.origin })); } catch (e) {
        req.log.error({ err: e.message }, 'Audit du coffre non enregistré : secret refusé');
        return refuse(reply, 503, 'VAULT_AUDIT_UNAVAILABLE');
      }
      return { username: p.username ?? null, password: p.password ?? null, totp: otp?.code ?? null };
    } catch (e) {
      if (e?.vault) await record(req, action, { credential, credentialId: req.body.id, outcome: 'failure', reason: e.code });
      return fail(reply, e);
    }
  };

  app.post('/api/extension/v1/fill', device(60, body({ id, origin }, ['id', 'origin'])), async (req, reply) => {
    if (!pageOrigin(req.body.origin)) return refuse(reply, 400, 'ORIGIN_INVALID');
    return handOut(req, reply, 'AUTOFILL', (e) => (e.urls ?? []).some((u) => urlMatches(u, req.body.origin)));
  });

  // Copie depuis la recherche : c'est une révélation, auditée comme telle.
  app.post('/api/extension/v1/reveal', device(20, body({ id }, ['id'])), (req, reply) => handOut(req, reply, 'REVEAL', () => true));

  app.post('/api/extension/v1/credentials', device(20, body({ origin, username, password, label: { type: 'string', minLength: 1, maxLength: 120 } }, ['origin', 'username', 'password'])), async (req, reply) => {
    const page = pageOrigin(req.body.origin);
    if (!page) return refuse(reply, 400, 'ORIGIN_INVALID');
    try {
      const created = await vault.create(req.currentUser, {
        type: 'username_password', label: req.body.label?.trim() || page.hostname, urls: [page.origin], visibility: 'private',
        secretPayload: { username: req.body.username, password: req.body.password },
      });
      await record(req, 'CREATE', { credential: created, origin: page.origin });
      return reply.code(201).send(summary(created));
    } catch (e) { return fail(reply, e); }
  });

  // Nouveau mot de passe pour le site (l'adresse doit correspondre), ou association d'une adresse à l'entrée (`addUrl`).
  app.put('/api/extension/v1/credentials/:id', { ...device(20, { params: { type: 'object', properties: { id } }, ...body({ origin, username, password, addUrl: { type: 'boolean' } }, ['origin']) }) }, async (req, reply) => {
    const page = pageOrigin(req.body.origin);
    if (!page) return refuse(reply, 400, 'ORIGIN_INVALID');
    try {
      const entry = await vault.load(req.params.id, req.currentUser);
      // Liée à une instance : la modification se propagerait à l'équipement, elle se fait dans le coffre.
      if ((await vault.getCredentialUsage(entry.id)).length) return refuse(reply, 409, 'CREDENTIAL_IN_USE');
      if (entry.type !== 'username_password') return refuse(reply, 400, 'VAULT_INVALID');
      const known = (entry.urls ?? []).some((u) => urlMatches(u, page.origin));
      const change = {};
      if (req.body.addUrl && !known) change.urls = [...(entry.urls ?? []), page.origin];
      if (req.body.password) {
        if (!known && !change.urls) return refuse(reply, 403, 'ORIGIN_MISMATCH');
        change.secretPayload = { username: req.body.username ?? entry.usernamePreview, password: req.body.password };
      }
      if (!Object.keys(change).length) return refuse(reply, 400, 'VAULT_INVALID');
      const updated = await vault.update(req.currentUser, entry.id, change);
      await record(req, 'UPDATE', { credential: updated, origin: page.origin });
      return summary(updated);
    } catch (e) {
      if (e?.vault) await record(req, 'UPDATE', { credentialId: req.params.id, outcome: 'failure', reason: e.code });
      return fail(reply, e);
    }
  });

  app.post('/api/extension/v1/generate', device(30, body({ length: { type: 'integer', minimum: 16, maximum: 64 } })), async (req) => ({
    password: generatePassword({ length: req.body?.length ?? 20 }),
  }));
}
