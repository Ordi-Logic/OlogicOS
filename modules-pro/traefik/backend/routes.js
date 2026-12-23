// Routes montées sous /api/modules/traefik (JWT exigé par le cœur). Erreurs : un code, jamais un message brut.
const BAD = ['invalid_input'];
const CONFLICT = ['IN_USE', 'NOT_INSTALLED', 'PUBLISH_DISABLED', 'DIR_MISSING', 'DIR_NOT_WRITABLE', 'DIR_NOT_WATCHED', 'CONTAINER_NOT_FOUND', 'NO_LOGS'];
export function toHttp(e) {
  if (!e?.code || e.statusCode) throw e;
  const statusCode = BAD.includes(e.code) ? 400 : e.code === 'NOT_FOUND' ? 404 : CONFLICT.includes(e.code) ? 409 : 502;
  return Object.assign(new Error(e.field ? `${e.code}: ${e.field}` : e.code), { statusCode });
}

const str = { type: 'string', maxLength: 64 };
const params = { type: 'object', required: ['id'], properties: { id: str, kind: { enum: ['router', 'service', 'middleware'] }, name: str } };

export async function createRoutes(ctx, service) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator'), schema: { params } };
  const read = { schema: { params } };
  // Installer / désinstaller donne la main (root) sur l'hôte choisi : administrateur seulement.
  const admin = { preHandler: router.requireRole('admin'), schema: { params } };
  const h = (fn) => async (req) => {
    const inst = await getInstance(req.params.id); // 404 si étrangère ou invisible
    try { return await fn(inst, req); } catch (e) { throw toHttp(e); }
  };

  /** Hôtes disponibles pour le formulaire (noms seuls, aucun secret). */
  router.get('/hosts', { preHandler: router.requireRole('admin', 'operator') }, async () => ({
    docker: (await ctx.dockerHosts.list()).map((x) => ({ id: String(x.sourceInstanceId), name: x.name, host: x.host })),
    ssh: (await ctx.federation.list()).filter((x) => x.osType === 'linux').map((x) => ({ id: String(x.sourceInstanceId), name: x.name, host: x.host })),
  }));

  router.get('/instances/:id/status', read, h((i) => service.status(i)));
  router.get('/instances/:id/live', read, h((i) => service.live(i)));
  router.get('/instances/:id/objects', read, h(async (i) => ({ objects: await service.listObjects(i) })));
  router.get('/instances/:id/logs', act, h((i, req) => service.logs(i, { tail: req.query?.tail })));
  router.post('/instances/:id/apply', admin, h((i) => service.apply(i, { force: true })));
  router.post('/instances/:id/uninstall', admin, h((i) => service.uninstall(i)));
  router.post('/instances/:id/objects/:kind', act, h((i, req) => service.saveObject(i, req.params.kind, req.body)));
  router.delete('/instances/:id/objects/:kind/:name', act, h((i, req) => service.deleteObject(i, req.params.kind, req.params.name)));
}
