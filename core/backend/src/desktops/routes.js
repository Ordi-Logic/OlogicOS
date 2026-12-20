import { desktopSchemas, MAX_DESKTOPS } from './schema.js';
import { canSee } from '../auth/ownership.js';
import { canAccessModule } from '../auth/access.js';

const DEFAULT_NAME = { fr: 'Principal / NOC', en: 'Main / NOC' };

const view = (d) => ({
  id: String(d._id), name: d.name, icon: d.icon, order: d.order, widgets: d.widgets ?? [],
  accentThemeOverride: d.accentThemeOverride ?? null, rev: d.rev, visibility: d.visibility === 'shared' ? 'shared' : 'private',
});

/**
 * Bureaux virtuels de l'utilisateur connecté (`/api/desktops`, JWT exigé par le hook global).
 * Migration paresseuse : au premier accès, l'ancienne disposition `users.desktopLayout` devient le premier bureau
 * (la disposition d'origine n'est pas supprimée : retour arrière possible).
 */
export async function desktopsRoutes(app, { desktopsRepo, usersRepo, instancesRepo = null }) {
  const uid = (req) => String(req.currentUser._id);
  const conflict = (reply, code, message) => reply.code(409).send({ error: code, message });

  async function listOrSeed(req) {
    const userId = uid(req);
    let list = await desktopsRepo.list(userId);
    if (list.length) return list;
    const fresh = await usersRepo.findById(userId);
    const lang = fresh?.locale === 'en' ? 'en' : 'fr';
    try {
      await desktopsRepo.insert({
        userId, seed: true, name: DEFAULT_NAME[lang], icon: 'monitor', order: 0, accentThemeOverride: null, rev: 0,
        widgets: Array.isArray(fresh?.desktopLayout) ? fresh.desktopLayout : [], createdAt: new Date(),
      });
    } catch (e) {
      if (e?.code !== 11000) throw e; // création concurrente : l'autre requête a gagné, on relit
    }
    list = await desktopsRepo.list(userId);
    return list;
  }

  /**
   * Widgets d'un bureau partagé tels que `user` a le droit de les voir : un widget lié à une instance invisible (privée d'un autre,
   * module non autorisé) est retiré, et `includedInstanceIds` est réduit — aucun nom d'instance privée ne fuit par un bureau.
   */
  async function widgetsFor(user, widgets) {
    const all = instancesRepo ? await instancesRepo.list() : [];
    const seen = new Set(all.filter((i) => canAccessModule(user, i.moduleId) && canSee(user, i)).map((i) => String(i._id)));
    const known = new Set(all.map((i) => String(i._id)));
    const ok = (id) => !known.has(id) || seen.has(id); // id inconnu (instance supprimée) : sans fuite possible
    return (widgets ?? []).filter((w) => canAccessModule(user, w.moduleId) && [w.instanceId, w.targetInstanceId].every((id) => id === undefined || ok(String(id))))
      .map((w) => (Array.isArray(w.includedInstanceIds) ? { ...w, includedInstanceIds: w.includedInstanceIds.filter((id) => ok(String(id))) } : w));
  }

  app.get('/api/desktops', async (req) => (await listOrSeed(req)).map(view));

  // Bureaux partagés par les autres : lecture seule (aucune route de modification pour un non-propriétaire).
  app.get('/api/desktops/shared', async (req) => {
    const owners = new Map();
    const out = [];
    for (const d of await desktopsRepo.listShared(uid(req))) {
      if (!owners.has(d.userId)) owners.set(d.userId, (await usersRepo.findById(d.userId))?.email ?? null);
      out.push({ ...view(d), widgets: await widgetsFor(req.currentUser, d.widgets), ownerEmail: owners.get(d.userId) });
    }
    return out;
  });

  // Copie un bureau partagé vers les bureaux de l'appelant (privé, widgets filtrés à ses droits).
  app.post('/api/desktops/:id/duplicate', { schema: { params: desktopSchemas.idParam } }, async (req, reply) => {
    const src = await desktopsRepo.findShared(req.params.id);
    if (!src || src.userId === uid(req)) return reply.code(404).send({ error: 'not_found' });
    const list = await listOrSeed(req);
    if (list.length >= MAX_DESKTOPS) return conflict(reply, 'desktop_limit', `maximum ${MAX_DESKTOPS} bureaux`);
    const d = await desktopsRepo.insert({
      userId: uid(req), name: src.name, icon: src.icon, order: list.reduce((m, x) => Math.max(m, x.order), -1) + 1,
      accentThemeOverride: src.accentThemeOverride ?? null, rev: 0, visibility: 'private',
      widgets: await widgetsFor(req.currentUser, src.widgets), createdAt: new Date(),
    });
    return reply.code(201).send(view(d));
  });

  app.post('/api/desktops', { schema: { body: desktopSchemas.create } }, async (req, reply) => {
    const list = await listOrSeed(req);
    if (list.length >= MAX_DESKTOPS) return conflict(reply, 'desktop_limit', `maximum ${MAX_DESKTOPS} bureaux`);
    const order = list.reduce((m, d) => Math.max(m, d.order), -1) + 1;
    const d = await desktopsRepo.insert({
      userId: uid(req), name: req.body.name ?? `${order + 1}`, icon: req.body.icon ?? 'grid', order, visibility: req.body.visibility ?? 'private',
      accentThemeOverride: req.body.accentThemeOverride ?? null, rev: 0, widgets: [], createdAt: new Date(),
    });
    return reply.code(201).send(view(d));
  });

  // Enregistré avant `/:id` : « order » ne doit pas être lu comme un identifiant.
  app.put('/api/desktops/order', { schema: { body: desktopSchemas.order } }, async (req, reply) => {
    const list = await listOrSeed(req);
    const { ids } = req.body;
    const known = new Set(list.map((d) => String(d._id)));
    if (ids.length !== known.size || new Set(ids).size !== ids.length || !ids.every((i) => known.has(i))) {
      return reply.code(400).send({ error: 'bad_request', message: 'la liste doit contenir exactement vos bureaux' });
    }
    await desktopsRepo.setOrders(uid(req), ids);
    return (await desktopsRepo.list(uid(req))).map(view);
  });

  app.put('/api/desktops/:id', { schema: { params: desktopSchemas.idParam, body: desktopSchemas.update } }, async (req, reply) => {
    const { rev, ...patch } = req.body;
    const set = {};
    for (const k of ['name', 'icon', 'accentThemeOverride', 'widgets', 'visibility']) if (k in patch) set[k] = patch[k];
    const updated = await desktopsRepo.update(req.params.id, uid(req), rev, set);
    if (updated) return view(updated);
    return (await desktopsRepo.findOne(req.params.id, uid(req)))
      ? conflict(reply, 'desktop_conflict', 'bureau modifié ailleurs')
      : reply.code(404).send({ error: 'not_found' });
  });

  app.delete('/api/desktops/:id', { schema: { params: desktopSchemas.idParam } }, async (req, reply) => {
    const list = await listOrSeed(req);
    if (!list.some((d) => String(d._id) === req.params.id)) return reply.code(404).send({ error: 'not_found' });
    if (list.length <= 1) return conflict(reply, 'last_desktop', 'le dernier bureau ne peut pas être supprimé');
    await desktopsRepo.remove(req.params.id, uid(req));
    const rest = (await desktopsRepo.list(uid(req))).map((d) => String(d._id));
    await desktopsRepo.setOrders(uid(req), rest); // renumérote 0..n-1
    return { ok: true };
  });
}
