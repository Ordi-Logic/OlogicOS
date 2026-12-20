const id = { type: 'string', pattern: '^[0-9a-fA-F]{24}$|^[A-Za-z0-9_-]{1,40}$' };

import { canAccessModule } from '../auth/access.js';
import { canSee, canManage } from '../auth/ownership.js';

/** Quota de licence atteint : corps explicite { error, message, limit, current, edition } (l'UI affiche un message clair). */
const licenseFail = (reply, e) => (e?.code === 'LICENSE_INSTANCE_LIMIT_REACHED' || e?.code === 'LICENSE_FEATURE_REQUIRED'
  ? reply.code(402).send({ error: e.code, message: e.code, ...e.license })
  : null);

/** Erreur du coffre-fort : code générique + détails non sensibles. */
const vaultFail = (reply, e) => (e?.vault
  ? reply.code(e.statusCode).send({ error: e.code, message: e.code, ...e.vault })
  : null);

/** API cœur générique : /api/modules (catalogue) et /api/instances (CRUD). JWT exigé par le hook global. */
export async function coreModuleRoutes(app, { registry, service, onVaultAttach = null }) {
  const writer = { preHandler: app.requireRole('admin', 'operator') };
  const withRights = (user, inst) => ({ ...inst, canManage: canManage(user, inst) });
  /** Instance visible pour l'appelant ; sinon 404 (indiscernable d'une instance inexistante). */
  const visibleOr404 = (req, reply, inst) => (canAccessModule(req.currentUser, inst.moduleId) && canSee(req.currentUser, inst) ? null : reply.code(404).send({ error: 'not_found' }));
  /** Modifier / supprimer / changer le partage : propriétaire ou administrateur. */
  const manageOr = (req, reply, inst) => visibleOr404(req, reply, inst) ?? (canManage(req.currentUser, inst) ? null : reply.code(403).send({ error: 'forbidden', message: 'propriétaire requis' }));

  // `hidden` : masquage d'affichage choisi par l'admin (réglage lu à chaud) ; ce n'est pas un contrôle d'accès.
  app.get('/api/modules', async (req) => {
    const hidden = new Set(app.systemSettings?.get().modules?.hidden ?? []);
    return [...registry.values()].filter((e) => canAccessModule(req.currentUser, e.moduleId)).map((e) => ({
      id: e.moduleId, status: e.status, error: e.error,
      version: e.manifest?.version ?? null, manifest: e.manifest, hidden: hidden.has(e.moduleId),
    }));
  });

  app.get('/api/instances', { schema: { querystring: { type: 'object', properties: { moduleId: { type: 'string' } } } } },
    async (req) => (await service.list({ moduleId: req.query.moduleId }))
      .filter((i) => canAccessModule(req.currentUser, i.moduleId) && canSee(req.currentUser, i)).map((i) => withRights(req.currentUser, i)));

  app.get('/api/instances/:id', { schema: { params: { type: 'object', properties: { id } } } },
    async (req, reply) => {
      const inst = await service.get(req.params.id);
      return visibleOr404(req, reply, inst) ?? withRights(req.currentUser, inst);
    });

  app.post('/api/instances', {
    ...writer,
    schema: { body: { type: 'object', required: ['moduleId', 'name'], properties: { moduleId: { type: 'string' } } } },
  }, async (req, reply) => {
    try {
      // Formulaires de module qui font leur propre POST : le site d'exécution choisi dans la modale voyage en en-tête.
      const runOn = req.headers['x-ologicos-run-on'];
      const body = req.body.satelliteId === undefined && typeof runOn === 'string' && runOn ? { ...req.body, satelliteId: runOn } : req.body;
      if (!canAccessModule(req.currentUser, req.body.moduleId)) return reply.code(403).send({ error: 'forbidden', message: 'module non autorisé' });
      const created = await service.create(req.body.moduleId, body, req.currentUser);
      return reply.code(201).send(withRights(req.currentUser, created));
    } catch (e) { return licenseFail(reply, e) ?? vaultFail(reply, e) ?? Promise.reject(e); }
  });

  app.patch('/api/instances/:id', { ...writer, schema: { params: { type: 'object', properties: { id } }, body: { type: 'object' } } },
    async (req, reply) => {
      try {
        const denied = manageOr(req, reply, await service.get(req.params.id));
        if (denied) return denied;
        return withRights(req.currentUser, await service.update(req.params.id, req.body, req.currentUser));
      } catch (e) { return licenseFail(reply, e) ?? vaultFail(reply, e) ?? Promise.reject(e); }
    });

  // Blind-Use : seule la référence au coffre change. Ni l'hôte, ni aucun autre champ n'est modifiable par cette route.
  app.put('/api/instances/:id/vault-bindings', {
    preHandler: app.requireRole('admin', 'operator'),
    schema: { params: { type: 'object', properties: { id } }, body: { type: 'object', required: ['vaultBindings'], properties: { vaultBindings: { type: 'object', minProperties: 1, maxProperties: 10 } } } },
  }, async (req, reply) => {
    const inst = await service.get(req.params.id);
    const hidden = visibleOr404(req, reply, inst);
    if (hidden) return hidden;
    const ids = Object.values(req.body.vaultBindings);
    const record = (outcome, reason) => Promise.all(ids.map((credentialId) => onVaultAttach?.(req, typeof credentialId === 'string' ? credentialId : null, outcome, reason)));
    try {
      const out = await service.setVaultBindings(req.params.id, req.body.vaultBindings, req.currentUser);
      await record('success', null);
      return out;
    } catch (e) {
      if (e?.vault) await record('failure', e.code);
      return vaultFail(reply, e) ?? Promise.reject(e);
    }
  });

  app.delete('/api/instances/:id', { ...writer, schema: { params: { type: 'object', properties: { id } } } }, async (req, reply) => {
    const denied = manageOr(req, reply, await service.get(req.params.id));
    if (denied) return denied;
    await service.remove(req.params.id); // le hook `removed` purge jobs et données
    return { ok: true };
  });
}
