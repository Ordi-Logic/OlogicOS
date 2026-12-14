/**
 * Export de la configuration (sauvegarde/documentation) — administrateur uniquement.
 * Garanties : AUCUN secret (les champs secrets sont « ******** » et leur existence seule est indiquée),
 * aucun hash de clé MCP, aucun jeton, aucun mot de passe. Un export ne permet donc pas de reconstituer
 * les accès : les secrets se ressaisissent ou se restaurent depuis une sauvegarde de la base chiffrée + clé maître.
 */
export async function exportRoutes(app, { registry, service, repos, bus }) {
  app.get('/api/export', { preHandler: app.requireRole('admin') }, async (req, reply) => {
    const instances = await service.list();
    const nameOf = new Map(instances.map((i) => [i.id, i.name]));
    const jobs = repos.jobs ? await repos.jobs.list() : [];
    const keys = repos.apiKeys ? await repos.apiKeys.list() : [];
    const body = {
      format: 'ologicos-config/1',
      exportedAt: new Date().toISOString(),
      modules: [...registry.values()].map((e) => ({ id: e.moduleId, status: e.status, version: e.manifest?.version ?? null })),
      instances: instances.map((i) => ({ moduleId: i.moduleId, name: i.name, enabled: i.enabled, tags: i.tags ?? [], config: i.config, alertPolicies: i.alertPolicies ?? {} })),
      jobs: jobs.filter((j) => nameOf.has(String(j.instanceId))).map((j) => ({ moduleId: j.moduleId, instance: nameOf.get(String(j.instanceId)), jobId: j.jobId, intervalMs: j.intervalMs, enabled: j.enabled })),
      mcpKeys: keys.map((k) => ({ name: k.name, prefix: k.prefix, modules: k.modules, readOnly: k.readOnly, revoked: !!k.revokedAt })),
    };
    bus?.emit({ type: 'core.export', severity: 'info', persist: true, payload: { by: req.currentUser?.id ?? null, instances: body.instances.length } });
    const stamp = body.exportedAt.slice(0, 10);
    return reply.header('content-disposition', `attachment; filename="ologicos-config-${stamp}.json"`).header('cache-control', 'no-store').send(body);
  });
}
