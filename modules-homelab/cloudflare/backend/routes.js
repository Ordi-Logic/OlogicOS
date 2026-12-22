import { createClient, CfError } from './client.js';
import * as D from './dns.js';
import * as Z from './zone.js';
import * as Sec from './security.js';
import * as A from './actions.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadActions } from './state.js';
import { runDdns } from './ddns.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };
const zoneParams = { type: 'object', required: ['id', 'zone'], properties: { id: str(64), zone: str(253) } };
const recParams = { type: 'object', required: ['id', 'zone', 'recordId'], properties: { id: str(64), zone: str(253), recordId: { type: 'string', pattern: '^[0-9a-fA-F]{32}$' } } };
const recFields = {
  type: { enum: D.TYPES }, name: str(255), content: str(2048), ttl: { type: 'integer', minimum: 1, maximum: 86400 },
  proxied: { type: 'boolean' }, priority: { type: 'integer', minimum: 0, maximum: 65535 }, comment: str(100),
};

// Traduit une erreur en réponse HTTP : code seulement, jamais le message brut ni de secret.
function toHttp(e) {
  const bad = ['invalid_input', 'invalid_type', 'invalid_name', 'invalid_content', 'invalid_ttl', 'invalid_priority', 'invalid_comment', 'invalid_zone', 'invalid_record', 'invalid_setting', 'invalid_value', 'not_proxiable', 'invalid_request', 'no_account'];
  const statusCode = bad.includes(e.code) || /^cf_/.test(e.code ?? '') ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : e.code === 'duplicate_record' ? 409 : e.code === 'RATE_LIMIT' ? 429 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode });
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  // getInstance d'abord : 404 si l'instance n'appartient pas au module.
  const run = (fn) => async (req) => {
    const inst = await getInstance(req.params.id);
    try { return await fn(createClient(inst.config, ctx, { key: inst.id }), req, inst); } catch (e) { if (e instanceof CfError) throw toHttp(e); throw e; }
  };
  const withZone = (fn) => run(async (api, req, inst) => fn(api, req, inst, await D.resolveZone(api, req.params.zone)));

  // ── Instantané (mémoire/Mongo, aucun appel Cloudflare) ──────────────────────────────────────
  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id) };
  });
  router.post('/instances/:id/refresh', { schema: { params }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });
  router.get('/instances/:id/actions', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { actions: await loadActions(ctx, inst.id, 50) };
  });

  // ── Zones & enregistrements ─────────────────────────────────────────────────────────────────
  router.get('/instances/:id/zones', { schema: { params } }, run((api) => D.listZones(api).then((zones) => ({ zones }))));
  router.get('/instances/:id/zones/:zone/records', { schema: { params: zoneParams, querystring: { type: 'object', properties: { type: { enum: D.TYPES }, name: str(255), content: str(255), proxied: { type: 'boolean' }, limit: { type: 'integer', minimum: 1, maximum: 5000 } } } } },
    withZone(async (api, req, inst, zone) => ({ zone: zone.name, records: await D.listRecords(api, zone, req.query, req.query.limit ?? 1000) })));
  router.post('/instances/:id/zones/:zone/records', { schema: { params: zoneParams, body: { type: 'object', required: ['type', 'name', 'content'], additionalProperties: false, properties: recFields } }, ...act },
    run((api, req, inst) => A.createRecord(api, ctx, inst, userOf(req), req.params.zone, req.body)));
  router.patch('/instances/:id/zones/:zone/records/:recordId', { schema: { params: recParams, body: { type: 'object', additionalProperties: false, properties: Object.fromEntries(Object.entries(recFields).filter(([k]) => k !== 'type')) } }, ...act },
    run((api, req, inst) => A.updateRecord(api, ctx, inst, userOf(req), req.params.zone, req.params.recordId, req.body)));
  router.delete('/instances/:id/zones/:zone/records/:recordId', { schema: { params: recParams }, ...act },
    run((api, req, inst) => A.deleteRecord(api, ctx, inst, userOf(req), req.params.zone, req.params.recordId)));
  router.get('/instances/:id/zones/:zone/export', { schema: { params: zoneParams } },
    withZone(async (api, req, inst, zone) => ({ zone: zone.name, bind: await D.exportRecords(api, zone) })));
  router.post('/instances/:id/zones/:zone/import', { schema: { params: zoneParams, body: { type: 'object', required: ['bind'], additionalProperties: false, properties: { bind: str(200_000), apply: { type: 'boolean' }, proxied: { type: 'boolean' } } } }, ...act },
    run((api, req, inst) => A.importRecords(api, ctx, inst, userOf(req), req.params.zone, req.body.bind, { apply: req.body.apply === true, proxied: req.body.proxied === true })));

  // ── Réglages, cache, analytics, sécurité ────────────────────────────────────────────────────
  router.get('/instances/:id/zones/:zone/settings', { schema: { params: zoneParams } }, withZone((api, req, inst, zone) => Z.getSettings(api, zone)));
  router.put('/instances/:id/zones/:zone/settings/:setting', { schema: { params: { type: 'object', required: ['id', 'zone', 'setting'], properties: { id: str(64), zone: str(253), setting: str(40) } }, body: { type: 'object', required: ['value'], additionalProperties: false, properties: { value: str(40) } } }, ...act },
    run((api, req, inst) => A.setSetting(api, ctx, inst, userOf(req), req.params.zone, req.params.setting, req.body.value)));
  router.post('/instances/:id/zones/:zone/purge', { schema: { params: zoneParams, body: { type: 'object', additionalProperties: false, properties: { everything: { type: 'boolean' }, urls: { type: 'array', maxItems: 30, items: str(2048) }, hosts: { type: 'array', maxItems: 30, items: str(253) }, tags: { type: 'array', maxItems: 30, items: str(128) } } } }, ...act },
    run((api, req, inst) => A.purgeCache(api, ctx, inst, userOf(req), req.params.zone, req.body)));
  router.get('/instances/:id/zones/:zone/analytics', { schema: { params: zoneParams, querystring: { type: 'object', properties: { hours: { type: 'integer', minimum: 1, maximum: 168 } } } } },
    withZone((api, req, inst, zone) => Z.dnsAnalytics(api, zone, req.query.hours)));
  router.get('/instances/:id/zones/:zone/firewall', { schema: { params: zoneParams } }, withZone((api, req, inst, zone) => Sec.listFirewall(api, zone)));
  router.get('/instances/:id/tunnels', { schema: { params } }, run((api, req, inst) => Sec.listTunnels(api, inst.config.accountId).then((tunnels) => ({ tunnels }))));
  router.get('/instances/:id/audit-log', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100 } } } } },
    run((api, req, inst) => Sec.auditLog(api, inst.config.accountId, { limit: req.query.limit }).then((entries) => ({ entries }))));

  // ── DDNS ────────────────────────────────────────────────────────────────────────────────────
  router.get('/instances/:id/ddns', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { enabled: inst.config.ddnsEnabled === true, last: stateOf(inst.id).ddnsLast ?? (await loadLatest(ctx, inst.id))?.ddns ?? null };
  });
  router.post('/instances/:id/ddns/run', { schema: { params, body: { type: 'object', additionalProperties: false, properties: { dryRun: { type: 'boolean' } } } }, ...act },
    run((api, req, inst) => (req.body?.dryRun ? runDdns(inst, ctx, api, { dryRun: true }) : A.runDdnsNow(api, ctx, inst, userOf(req)))));

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────
  // admin uniquement : fait contacter Cloudflare avec un jeton saisi. Le jeton stocké n'est réutilisé que s'il est omis/masqué.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', additionalProperties: false, properties: { instanceId: str(64), apiToken: str(512), accountId: str(32) } } },
  }, async (req) => {
    const cfg = { apiToken: req.body.apiToken };
    try {
      if (!cfg.apiToken || cfg.apiToken === MASK) {
        if (!req.body.instanceId) return { ok: false, error: 'AUTH' };
        cfg.apiToken = (await getInstance(req.body.instanceId)).config.apiToken;
      }
      const api = createClient(cfg, ctx, { key: `test:${req.body.instanceId ?? 'new'}`, timeoutMs: 10_000 });
      const zones = await api.list('zones', {}, 200);
      let tunnels = null;
      if (/^[0-9a-f]{32}$/i.test(req.body.accountId ?? '')) tunnels = (await Sec.listTunnels(api, req.body.accountId).catch(() => null))?.length ?? null;
      return { ok: true, zoneCount: zones.length, zones: zones.slice(0, 5).map((z) => String(z.name).slice(0, 253)), tunnels };
    } catch (e) { return { ok: false, error: e instanceof CfError ? e.code : 'error' }; }
  });
}
