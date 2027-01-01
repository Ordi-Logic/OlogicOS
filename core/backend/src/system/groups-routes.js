const MODULE_ID = /^[a-z][a-z0-9-]{1,31}$/;
const allowedModulesSchema = { anyOf: [{ const: '*' }, { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', pattern: MODULE_ID.source } }] };
const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 64 } } };
const NAME = { type: 'string', minLength: 1, maxLength: 60 };
const createSchema = { type: 'object', required: ['name'], additionalProperties: false, properties: { name: NAME, description: { type: 'string', maxLength: 300 }, allowedModules: allowedModulesSchema } };
const patchSchema = { type: 'object', additionalProperties: false, minProperties: 1, properties: { name: NAME, description: { type: 'string', maxLength: 300 }, allowedModules: allowedModulesSchema } };
const membersSchema = {
  type: 'object', additionalProperties: false, minProperties: 1,
  properties: { add: { type: 'array', maxItems: 500, items: { type: 'string', maxLength: 64 } }, remove: { type: 'array', maxItems: 500, items: { type: 'string', maxLength: 64 } } },
};

/**
 * Groupes d'utilisateurs. TOUTES les routes exigent le rôle admin. Un groupe ne confère jamais le rôle admin : il ne porte que
 * des `allowedModules` (fusionnés avec ceux du compte) et sert à désigner des ensembles de comptes dans les modules serveur.
 */
export async function groupsRoutes(app, { users, groups, refreshTokens, instances = null, registry }) {
  const admin = { preHandler: app.requireRole('admin') };
  const audit = (req, action, extra) => app.audit?.(req, action, extra);
  const dup = (e) => e?.code === 11000;
  const unknownModules = (list) => (Array.isArray(list) ? list.filter((m) => registry && !registry.has(m)) : []);
  const members = async (gid) => (await users.list()).filter((u) => (u.groupIds ?? []).includes(gid));
  const refresh = () => app.groupResolver?.invalidate();
  // Droits des membres modifiés : leurs sessions sont révoquées (les droits sont recalculés à chaque requête, mais les sockets restent ouverts).
  const revokeMembers = async (list) => { for (const u of list) { await users.bumpTokenVersion(u._id); await refreshTokens.deleteAllForUser(u._id); app.realtime?.gateway?.disconnectUser(u._id); } };
  /** Instances de modules qui utilisent le groupe (`ologicosGroups`, `ssoGroups`). */
  const usedBy = async (gid) => {
    if (!instances?.list) return [];
    const re = new RegExp(`(^|[,\\s])${gid}([,\\s]|$)`);
    return (await instances.list({})).filter((i) => ['ologicosGroups', 'ssoGroups'].some((k) => re.test(String(i.config?.[k] ?? '')))).map((i) => ({ id: String(i._id ?? i.id), name: i.name, moduleId: i.moduleId }));
  };
  const out = async (g) => ({ ...g, nameKey: undefined, memberIds: (await members(g.id)).map((u) => String(u._id)) });

  app.get('/api/system/groups', admin, async () => Promise.all((await groups.list()).map(out)));

  app.post('/api/system/groups', { ...admin, schema: { body: createSchema } }, async (req, reply) => {
    const unknown = unknownModules(req.body.allowedModules);
    if (unknown.length) return reply.code(400).send({ error: 'bad_request', message: `modules inconnus : ${unknown.join(', ')}` });
    try {
      const g = await groups.create({ name: req.body.name, description: req.body.description ?? '', allowedModules: req.body.allowedModules ?? [] });
      refresh();
      audit(req, 'groups.create', { target: { type: 'group', id: g.id }, meta: { name: g.name } });
      return reply.code(201).send(await out(g));
    } catch (e) { if (dup(e)) return reply.code(409).send({ error: 'name_taken' }); throw e; }
  });

  app.patch('/api/system/groups/:id', { ...admin, schema: { params: idParams, body: patchSchema } }, async (req, reply) => {
    const g = await groups.findById(req.params.id);
    if (!g) return reply.code(404).send({ error: 'not_found' });
    const unknown = unknownModules(req.body.allowedModules);
    if (unknown.length) return reply.code(400).send({ error: 'bad_request', message: `modules inconnus : ${unknown.join(', ')}` });
    let updated;
    try { updated = await groups.update(g.id, req.body); } catch (e) { if (dup(e)) return reply.code(409).send({ error: 'name_taken' }); throw e; }
    refresh();
    if (req.body.allowedModules !== undefined) await revokeMembers(await members(g.id));
    audit(req, 'groups.update', { target: { type: 'group', id: g.id }, meta: { fields: Object.keys(req.body), name: updated.name } });
    return out(updated);
  });

  app.put('/api/system/groups/:id/members', { ...admin, schema: { params: idParams, body: membersSchema } }, async (req, reply) => {
    const g = await groups.findById(req.params.id);
    if (!g) return reply.code(404).send({ error: 'not_found' });
    const add = req.body.add ?? []; const remove = req.body.remove ?? [];
    const changed = [];
    for (const id of new Set([...add, ...remove])) {
      const u = await users.findById(id);
      if (!u) { if (add.includes(id)) return reply.code(400).send({ error: 'bad_request', message: 'utilisateur inconnu' }); continue; }
      const cur = u.groupIds ?? [];
      const next = remove.includes(id) && !add.includes(id) ? cur.filter((x) => x !== g.id) : (cur.includes(g.id) ? cur : [...cur, g.id]);
      if (next.length === cur.length && next.every((x) => cur.includes(x))) continue;
      await users.update(u._id, { groupIds: next });
      changed.push(u);
    }
    refresh();
    await revokeMembers(changed);
    audit(req, 'groups.members', { target: { type: 'group', id: g.id }, meta: { name: g.name, added: add.length, removed: remove.length } });
    return out(g);
  });

  app.delete('/api/system/groups/:id', { ...admin, schema: { params: idParams, querystring: { type: 'object', properties: { force: { type: 'boolean' } } } } }, async (req, reply) => {
    const g = await groups.findById(req.params.id);
    if (!g) return reply.code(404).send({ error: 'not_found' });
    const used = await usedBy(g.id);
    if (used.length && req.query.force !== true) return reply.code(409).send({ error: 'group_in_use', instances: used });
    const list = await members(g.id);
    await users.removeGroup(g.id);
    await groups.remove(g.id);
    refresh();
    await revokeMembers(list);
    audit(req, 'groups.delete', { target: { type: 'group', id: g.id }, meta: { name: g.name, members: list.length, instances: used.length } });
    return { ok: true };
  });
}
