import { createDuoClient } from '../auth/duo.js';

const adminOnly = (app) => ({ preHandler: app.requireRole('admin') });
const PRINCIPAL = Object.freeze({ type: 'core', name: 'core-ui', modules: ['*'], role: 'admin' });

/**
 * Paramètres système, statistiques de base, journal d'audit et outils MCP. TOUTES ces routes exigent le rôle admin
 * côté serveur. Les secrets ne sortent jamais (masqués `********`).
 */
export async function settingsRoutes(app, { settings, auditRepo, notifier, db, runtime, registry, applyRetention }) {
  const admin = adminOnly(app);
  const audit = (req, action, extra) => app.audit?.(req, action, extra);
  const fail = (reply, e) => {
    if (e.statusCode) return reply.code(e.statusCode).send({ error: e.code ?? 'bad_request', message: e.message, details: e.details ?? [] });
    throw e;
  };

  app.get('/api/system/settings', admin, async () => settings.view());

  app.patch('/api/system/settings', { ...admin, schema: { body: { type: 'object', minProperties: 1 } } }, async (req, reply) => {
    const wantsAuto = String(req.body?.updater?.updateMode ?? '').startsWith('auto');
    if (wantsAuto && app.license && !app.license.hasFeature('auto-updater')) {
      return reply.code(402).send({ error: 'LICENSE_FEATURE_REQUIRED', message: 'LICENSE_FEATURE_REQUIRED', feature: 'auto-updater', edition: app.license.getStatus().edition });
    }
    try {
      const { changed, view } = await settings.patch(req.body);
      audit(req, 'settings.update', { meta: { section: changed.join(',') } });
      app.modules?.bus?.emit({ type: 'core.settings.changed', severity: 'info', persist: true, payload: { sections: changed } });
      return view;
    } catch (e) { return fail(reply, e); }
  });

  app.post('/api/system/notify-test', { ...admin, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!notifier) return reply.code(503).send({ error: 'unavailable' });
    const r = await notifier.send({ title: settings.get().general.instanceName, text: 'Test de notification / Test notification' });
    audit(req, 'settings.notify_test', { outcome: r.ok ? 'success' : 'failure', meta: { reason: r.code } });
    return r.ok ? { ok: true } : reply.code(502).send({ error: 'notify_failed', code: r.code });
  });

  // Test de connexion Duo (ping puis appel signé /check) avec la config enregistrée ; aucun détail brut n'est renvoyé.
  app.post('/api/system/duo/test', { ...admin, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const duo = createDuoClient({ getConfig: () => settings.getDuoConfig?.() ?? null, fetchImpl: (...a) => (app.duoFetch ?? fetch)(...a) });
    try { await duo.ping(); await duo.check(); } catch (e) {
      audit(req, 'settings.duo_test', { outcome: 'failure', meta: { reason: e.code } });
      return reply.code(502).send({ error: 'duo_test_failed', code: e.code ?? 'DUO_ERROR' });
    }
    audit(req, 'settings.duo_test', { outcome: 'success' });
    return { ok: true };
  });

  app.get('/api/system/db-stats', admin, async () => {
    if (!db) return { available: false };
    const st = await db.stats();
    const cols = await db.listCollections({}, { nameOnly: true }).toArray();
    const rows = (await Promise.all(cols.map(async (c) => {
      try { const s = await db.command({ collStats: c.name }); return { name: c.name, count: s.count, sizeBytes: s.size, storageBytes: s.storageSize }; } catch { return null; }
    }))).filter(Boolean).sort((a, b) => b.storageBytes - a.storageBytes);
    return { available: true, dataBytes: st.dataSize, storageBytes: st.storageSize, indexBytes: st.indexSize, collections: rows };
  });

  app.get('/api/system/audit', {
    ...admin,
    schema: { querystring: { type: 'object', properties: { before: { type: 'string', maxLength: 40 }, action: { type: 'string', maxLength: 60 }, actor: { type: 'string', maxLength: 254 }, limit: { type: 'integer', minimum: 1, maximum: 200 } } } },
  }, async (req) => {
    const rows = await auditRepo.list(req.query);
    return rows.map((r) => ({ id: String(r._id), ts: r.ts, action: r.action, outcome: r.outcome, actorEmail: r.actorEmail, targetType: r.targetType, targetId: r.targetId, ip: r.ip, meta: r.meta ?? {} }));
  });

  // Outils MCP actifs par module (métadonnées de classification : lecture seule / destructif).
  app.get('/api/system/mcp-tools', admin, async () => {
    const tools = runtime?.describeTools({ ...PRINCIPAL }) ?? [];
    const byModule = {};
    for (const t of tools) (byModule[t.moduleId ?? 'core'] ??= []).push({ name: t.name, description: t.description, readOnly: t.readOnly, destructive: t.destructive });
    return Object.entries(byModule).map(([moduleId, list]) => ({ moduleId, status: registry?.get(moduleId)?.status ?? 'loaded', tools: list }));
  });
}
