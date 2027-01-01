// API du coffre-fort d'identifiants (/api/vault/*) : admin et operator ; les droits par entrée sont appliqués par le service.
import { auditRow, maskAuditRows, AUDIT_ACTIONS } from '../vault/audit.js';
import { generatePassword, generateSshKeyPair, CHARSETS } from '../vault/generators.js';
import { canAccessModule } from '../auth/access.js';

const params = { type: 'object', properties: { id: { type: 'string', maxLength: 64 } } };

export async function vaultRoutes(app, { vault, audit }) {
  // Kiosque verrouillé : `requireRole` le traite comme un viewer, qui a pourtant son coffre personnel. Refus explicite.
  const unlocked = async (req, reply) => { if (req.lockMode) return reply.code(403).send({ error: 'forbidden' }); };
  const guard = { preHandler: [unlocked, app.requireRole('admin', 'operator', 'viewer')] };
  const staff = { preHandler: app.requireRole('admin', 'operator') };
  const record = (req, action, extra) => audit.insert(auditRow(req, action, extra))
    .catch((e) => req.log.error({ err: e.message, action }, 'Audit du coffre non enregistré'));
  const fail = (reply, e) => {
    if (!e?.vault) throw e;
    return reply.code(e.statusCode).send({ error: e.code, message: e.code, ...e.vault });
  };

  app.get('/api/vault/credentials', guard, async (req) => vault.list(req.currentUser));

  app.get('/api/vault/credentials/:id/usage', { ...staff, schema: { params } }, async (req, reply) => {
    try {
      const entry = await vault.load(req.params.id, req.currentUser);
      return (await vault.getCredentialUsage(entry.id)).filter((u) => canAccessModule(req.currentUser, u.moduleId));
    } catch (e) { return fail(reply, e); }
  });

  app.post('/api/vault/credentials', { ...guard, schema: { body: { type: 'object' } } }, async (req, reply) => {
    try {
      const created = await vault.create(req.currentUser, req.body);
      await record(req, 'CREATE', { credential: created });
      return reply.code(201).send(created);
    } catch (e) {
      if (e?.statusCode === 403) await record(req, 'CREATE', { outcome: 'failure', reason: e.code });
      return fail(reply, e);
    }
  });

  app.put('/api/vault/credentials/:id', { ...guard, schema: { params, body: { type: 'object', minProperties: 1 } } }, async (req, reply) => {
    try {
      const updated = await vault.update(req.currentUser, req.params.id, req.body);
      await record(req, 'UPDATE', { credential: updated });
      if (req.body.visibility !== undefined) await record(req, 'VISIBILITY_CHANGE', { credential: updated });
      return updated;
    } catch (e) {
      if (e?.vault) await record(req, 'UPDATE', { credentialId: req.params.id, outcome: 'failure', reason: e.code });
      return fail(reply, e);
    }
  });

  app.delete('/api/vault/credentials/:id', { ...guard, schema: { params } }, async (req, reply) => {
    let credential = null;
    try {
      credential = await vault.load(req.params.id, req.currentUser);
      const out = await vault.remove(req.currentUser, req.params.id);
      await record(req, 'DELETE', { credential });
      return out;
    } catch (e) {
      if (e?.vault) await record(req, 'DELETE', { credential, credentialId: req.params.id, outcome: 'failure', reason: e.code });
      return fail(reply, e);
    }
  });

  app.post('/api/vault/credentials/:id/reveal', {
    ...guard,
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: { params, body: { type: ['object', 'null'], additionalProperties: false, properties: { totpCode: { type: 'string', maxLength: 16 } } } },
  }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const user = req.currentUser;
    let credential = null;
    const deny = async (status, code) => {
      await record(req, 'REVEAL', { credential, credentialId: req.params.id, outcome: 'failure', reason: code });
      return reply.code(status).send({ error: code, message: code });
    };
    try {
      credential = await vault.load(req.params.id, user);
      const revealed = await vault.reveal(user, req.params.id);
      if (app.systemSettings?.get().security?.requireTotpForVaultReveal === true && user.twoFactor?.enabled === true) {
        if (!req.body?.totpCode) return deny(403, 'VAULT_TOTP_REQUIRED');
        const verdict = await app.verifyTotpCode(user, req.body.totpCode);
        if (verdict === 'locked') return deny(429, 'VAULT_TOTP_LOCKED');
        if (verdict !== 'ok') return deny(403, 'VAULT_TOTP_INVALID');
      }
      // Pas de trace, pas de secret : l'audit est écrit AVANT la réponse, et son échec bloque la révélation.
      try { await audit.insert(auditRow(req, 'REVEAL', { credential })); } catch (e) {
        req.log.error({ err: e.message }, 'Audit du coffre non enregistré : révélation refusée');
        return reply.code(503).send({ error: 'VAULT_AUDIT_UNAVAILABLE', message: 'VAULT_AUDIT_UNAVAILABLE' });
      }
      return revealed;
    } catch (e) {
      if (e?.vault) return deny(e.statusCode, e.code);
      throw e;
    }
  });

  app.post('/api/vault/credentials/:id/totp', {
    ...guard,
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { params },
  }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    let credential = null;
    try {
      credential = await vault.load(req.params.id, req.currentUser);
      const out = await vault.totpCode(req.currentUser, req.params.id);
      // Comme pour la révélation : pas de trace, pas de code.
      try { await audit.insert(auditRow(req, 'TOTP_CODE', { credential })); } catch (e) {
        req.log.error({ err: e.message }, 'Audit du coffre non enregistré : code TOTP refusé');
        return reply.code(503).send({ error: 'VAULT_AUDIT_UNAVAILABLE', message: 'VAULT_AUDIT_UNAVAILABLE' });
      }
      return out;
    } catch (e) {
      if (e?.vault) await record(req, 'TOTP_CODE', { credential, credentialId: req.params.id, outcome: 'failure', reason: e.code });
      return fail(reply, e);
    }
  });

  app.post('/api/vault/generate', {
    ...guard,
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { body: {
      type: 'object', required: ['kind'], additionalProperties: false,
      properties: {
        kind: { enum: ['password', 'ssh_key'] },
        length: { type: 'integer', minimum: 16, maximum: 64 },
        charsets: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: CHARSETS } },
        algorithm: { enum: ['ed25519', 'rsa'] },
        comment: { type: 'string', maxLength: 100 },
      },
    } },
  }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const { kind, length, charsets, algorithm, comment } = req.body;
      if (req.currentUser.role === 'viewer' && kind !== 'password') return reply.code(403).send({ error: 'forbidden' });
      const out = kind === 'password'
        ? { password: generatePassword({ length, charsets }) }
        : await generateSshKeyPair({ algorithm, comment: comment || undefined });
      await record(req, 'GENERATE', {});
      return out;
    } catch (e) { return fail(reply, e); }
  });

  app.get('/api/vault/audit', {
    preHandler: app.requireRole('admin'),
    schema: { querystring: { type: 'object', properties: {
      action: { enum: AUDIT_ACTIONS }, credentialId: { type: 'string', maxLength: 64 }, username: { type: 'string', maxLength: 254 },
      from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' }, before: { type: 'string', format: 'date-time' },
      limit: { type: 'integer', minimum: 1, maximum: 200, default: 100 },
    } } },
  }, async (req) => maskAuditRows(await audit.list(req.query), req.currentUser, await vault.entries()));
}
