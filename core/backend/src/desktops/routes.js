import { desktopSchemas, MAX_DESKTOPS } from './schema.js';

const DEFAULT_NAME = { fr: 'Principal / NOC', en: 'Main / NOC' };

const view = (d) => ({
  id: String(d._id), name: d.name, icon: d.icon, order: d.order, widgets: d.widgets ?? [],
  accentThemeOverride: d.accentThemeOverride ?? null, rev: d.rev,
});

/**
 * Bureaux virtuels de l'utilisateur connecté (`/api/desktops`, JWT exigé par le hook global).
 * Migration paresseuse : au premier accès, l'ancienne disposition `users.desktopLayout` devient le premier bureau
 * (la disposition d'origine n'est pas supprimée : retour arrière possible).
 */
export async function desktopsRoutes(app, { desktopsRepo, usersRepo }) {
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

  app.get('/api/desktops', async (req) => (await listOrSeed(req)).map(view));

  app.post('/api/desktops', { schema: { body: desktopSchemas.create } }, async (req, reply) => {
    const list = await listOrSeed(req);
    if (list.length >= MAX_DESKTOPS) return conflict(reply, 'desktop_limit', `maximum ${MAX_DESKTOPS} bureaux`);
    const order = list.reduce((m, d) => Math.max(m, d.order), -1) + 1;
    const d = await desktopsRepo.insert({
      userId: uid(req), name: req.body.name ?? `${order + 1}`, icon: req.body.icon ?? 'grid', order,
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
    for (const k of ['name', 'icon', 'accentThemeOverride', 'widgets']) if (k in patch) set[k] = patch[k];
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
