import { createClient, baseUrlOf, AdgError } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, audit, recordSync } from './state.js';
import * as A from './actions.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };
const entry = { type: 'object', required: ['domain', 'answer'], additionalProperties: false, properties: { domain: str(253), answer: str(253) } };

// Traduit une erreur en réponse HTTP : code seulement, jamais le message brut ni de secret.
function toHttp(e) {
  const bad = ['invalid_input', 'invalid_target', 'invalid_request'];
  const statusCode = bad.includes(e.code) ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode });
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  // getInstance d'abord : 404 si l'instance n'appartient pas au module.
  const run = (fn) => async (req) => {
    const inst = await getInstance(req.params.id);
    try { return await fn(createClient(inst.config, ctx), req, inst); } catch (e) { if (e instanceof AdgError) throw toHttp(e); throw e; }
  };
  const doAction = (name, fn, target = () => '') => run(async (api, req, inst) => {
    try {
      const r = await fn(api, req, inst);
      await audit(ctx, inst, name, target(req), 'ok', userOf(req));
      return r;
    } catch (e) {
      await audit(ctx, inst, name, target(req), e.code ?? 'error', userOf(req));
      throw e;
    }
  });
  const changed = (inst, type, payload) => ctx.events.emit(type, payload, { instanceId: inst.id, severity: 'info' });

  // ── Instantané & historique (mémoire/Mongo, aucun appel AdGuard) ────────────────────────────
  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id) };
  });
  router.get('/instances/:id/history', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 120, default: 60 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, samples: await loadHistory(ctx, inst.id, req.query.limit) };
  });
  router.post('/instances/:id/refresh', { schema: { params }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });

  // ── Protection ──────────────────────────────────────────────────────────────────────────────
  router.post('/instances/:id/protection', { schema: { params, body: { type: 'object', required: ['enabled'], additionalProperties: false, properties: { enabled: { type: 'boolean' }, durationSec: { type: 'integer' } } } }, ...act },
    doAction('protection', async (api, req, inst) => {
      const r = await A.setProtection(api, req.body);
      await collect(inst, ctx, { force: true }).catch(() => {}); // recale le compte à rebours
      return { ...r, snapshot: stateOf(inst.id).snapshot };
    }, (req) => (req.body.enabled ? 'on' : `off:${req.body.durationSec ?? 'indefinite'}`)));

  // ── Journal & règles ────────────────────────────────────────────────────────────────────────
  router.get('/instances/:id/querylog', { schema: { params, querystring: { type: 'object', properties: { status: str(20), search: str(253), client: str(253), limit: { type: 'integer', minimum: 1, maximum: 200 }, olderThan: str(40) } } } },
    run((api, req) => A.queryLog(api, req.query)));
  router.post('/instances/:id/rules', { schema: { params, body: { type: 'object', required: ['domain', 'kind'], additionalProperties: false, properties: { domain: str(253), kind: { enum: ['allow', 'block'] }, remove: { type: 'boolean' } } } }, ...act },
    doAction('rule', async (api, req, inst) => {
      const r = await A.applyRule(api, inst.id, req.body.domain, req.body.kind, req.body.remove === true);
      if (r.changed) changed(inst, 'adguard-home.rule-changed', { domain: r.domain, kind: r.kind, removed: r.removed });
      return r;
    }, (req) => `${req.body.kind}:${String(req.body.domain).slice(0, 253)}`));
  router.get('/instances/:id/user-rules', { schema: { params } }, run((api) => A.filteringStatus(api).then((f) => ({ rules: f.userRules }))));
  router.put('/instances/:id/user-rules', { schema: { params, body: { type: 'object', required: ['rules'], additionalProperties: false, properties: { rules: { type: 'array', maxItems: 1000, items: str(1000) } } } }, ...act },
    doAction('user-rules', async (api, req, inst) => { await A.setUserRules(api, inst.id, req.body.rules); changed(inst, 'adguard-home.rule-changed', { count: req.body.rules.length }); return { ok: true }; }, (req) => `count:${req.body.rules.length}`));

  // ── Réécritures DNS ─────────────────────────────────────────────────────────────────────────
  router.get('/instances/:id/rewrites', { schema: { params } }, run((api) => A.listRewrites(api).then((rewrites) => ({ rewrites }))));
  router.post('/instances/:id/rewrites', { schema: { params, body: entry }, ...act },
    doAction('rewrite.add', async (api, req, inst) => { const r = await A.ensureRewrite(api, req.body); if (r.changed) changed(inst, 'adguard-home.rewrite-changed', { op: 'add', domain: r.domain, answer: r.answer }); return r; }, (req) => `${req.body.domain}→${req.body.answer}`));
  router.put('/instances/:id/rewrites', { schema: { params, body: { type: 'object', required: ['target', 'update'], additionalProperties: false, properties: { target: entry, update: entry } } }, ...act },
    doAction('rewrite.update', async (api, req, inst) => { const r = await A.updateRewrite(api, req.body.target, req.body.update); changed(inst, 'adguard-home.rewrite-changed', { op: 'update', domain: r.domain, answer: r.answer }); return r; }, (req) => `${req.body.target.domain}→${req.body.update.domain}`));
  router.delete('/instances/:id/rewrites', { schema: { params, querystring: { type: 'object', required: ['domain', 'answer'], properties: { domain: str(253), answer: str(253) } } }, ...act },
    doAction('rewrite.delete', async (api, req, inst) => { const r = await A.removeRewrite(api, req.query); if (r.changed) changed(inst, 'adguard-home.rewrite-changed', { op: 'delete', domain: r.domain, answer: r.answer }); return r; }, (req) => `${req.query.domain}→${req.query.answer}`));

  // Synchronisation vers d'autres instances : l'UI fournit les ids, chacun est résolu par getInstance (404 hors module).
  // Pas atomique : rapport par instance ; l'opération est idempotente, on peut la rejouer.
  router.post('/rewrites/sync', { schema: { body: { type: 'object', required: ['domain', 'answer', 'targetIds'], additionalProperties: false, properties: { ...entry.properties, targetIds: { type: 'array', minItems: 1, maxItems: 20, items: str(64) }, mode: { enum: ['upsert', 'delete'] } } } }, ...act }, async (req) => {
    const mode = req.body.mode ?? 'upsert';
    const e = { domain: req.body.domain, answer: req.body.answer };
    const results = await Promise.all([...new Set(req.body.targetIds)].map(async (id) => {
      let inst;
      try { inst = await getInstance(id); } catch { return { instanceId: id, ok: false, code: 'NOT_FOUND' }; }
      if (!inst.enabled) return { instanceId: id, name: inst.name, ok: false, code: 'disabled' };
      let res;
      try {
        const api = createClient(inst.config, ctx, { timeoutMs: 8000 });
        const r = mode === 'delete' ? await A.removeRewrite(api, e) : await A.ensureRewrite(api, e);
        res = { instanceId: inst.id, name: inst.name, ok: true, changed: r.changed };
        if (r.changed) changed(inst, 'adguard-home.rewrite-changed', { op: mode === 'delete' ? 'delete' : 'add', domain: r.domain, answer: r.answer });
      } catch (err) { res = { instanceId: inst.id, name: inst.name, ok: false, code: err.code ?? 'error' }; }
      await audit(ctx, inst, `rewrite.sync.${mode}`, `${e.domain}→${e.answer}`, res.ok ? 'ok' : res.code, userOf(req));
      await recordSync(ctx, inst, { user: userOf(req), mode, domain: e.domain, answer: e.answer, ok: res.ok, code: res.code ?? null });
      return res;
    }));
    return { mode, results, ok: results.every((r) => r.ok) };
  });

  // ── Listes de filtrage ──────────────────────────────────────────────────────────────────────
  router.get('/instances/:id/filters', { schema: { params } }, run((api) => A.filteringStatus(api).then((f) => ({ enabled: f.enabled, lists: f.lists, rulesTotal: f.rulesTotal }))));
  router.post('/instances/:id/filters', { schema: { params, body: { type: 'object', required: ['name', 'url'], additionalProperties: false, properties: { name: str(100), url: str(2048), whitelist: { type: 'boolean' } } } }, ...act },
    doAction('filter.add', async (api, req) => { await A.addFilter(api, req.body); return { ok: true }; }, (req) => String(req.body.url).slice(0, 200)));
  router.put('/instances/:id/filters', { schema: { params, body: { type: 'object', required: ['url', 'enabled'], additionalProperties: false, properties: { url: str(2048), enabled: { type: 'boolean' }, whitelist: { type: 'boolean' } } } }, ...act },
    doAction('filter.set', async (api, req) => { await A.setFilter(api, req.body); return { ok: true }; }, (req) => `${req.body.enabled ? 'on' : 'off'}:${String(req.body.url).slice(0, 200)}`));
  router.post('/instances/:id/filters/remove', { schema: { params, body: { type: 'object', required: ['url'], additionalProperties: false, properties: { url: str(2048), whitelist: { type: 'boolean' } } } }, ...act },
    doAction('filter.remove', async (api, req) => { await A.removeFilter(api, req.body); return { ok: true }; }, (req) => String(req.body.url).slice(0, 200)));
  router.post('/instances/:id/filters/refresh', { schema: { params }, ...act },
    doAction('filter.refresh', (api) => A.refreshFilters(api)));

  // ── Services bloqués & clients ──────────────────────────────────────────────────────────────
  router.get('/instances/:id/blocked-services', { schema: { params } }, run((api) => A.getServices(api).then(({ services }) => ({ services }))));
  router.put('/instances/:id/blocked-services', { schema: { params, body: { type: 'object', required: ['ids'], additionalProperties: false, properties: { ids: { type: 'array', maxItems: 300, items: str(64) } } } }, ...act },
    doAction('services.set', (api, req) => A.setServices(api, req.body.ids), (req) => `count:${req.body.ids.length}`));
  router.get('/instances/:id/clients', { schema: { params } }, run((api) => A.listClients(api)));

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────
  // admin uniquement : fait contacter un hôte arbitraire au serveur avec des identifiants saisis.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', required: ['baseUrl'], additionalProperties: false, properties: { instanceId: str(64), baseUrl: str(2048), username: str(128), password: str(256), ignoreSslErrors: { type: 'boolean' } } } },
  }, async (req) => {
    const cfg = { ...req.body };
    const blank = (v) => !v || v === MASK;
    try {
      if ((blank(cfg.username) || blank(cfg.password)) && cfg.instanceId) { // champs vides/masqués : on réutilise ceux de l'instance stockée
        const stored = await getInstance(cfg.instanceId);
        // Le mot de passe stocké ne part jamais vers une autre cible que celle enregistrée.
        if (baseUrlOf(stored.config) !== baseUrlOf(cfg)) return { ok: false, error: 'password_required' };
        if (blank(cfg.username)) cfg.username = stored.config.username;
        if (blank(cfg.password)) cfg.password = stored.config.password;
      }
      const api = createClient(cfg, ctx, { timeoutMs: 8000 });
      const s = await api.getObject('status');
      return {
        ok: true, version: typeof s.version === 'string' ? s.version.slice(0, 40) : null, protectionEnabled: s.protection_enabled !== false, running: s.running !== false,
        dnsPort: Number.isInteger(s.dns_port) ? s.dns_port : null, httpPort: Number.isInteger(s.http_port) ? s.http_port : null,
      };
    } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });
}
