import * as S from './state.js';
import * as V from './validate.js';
import { startScan, scanAdhoc, planFromConfig } from './scanner.js';
import { nmapAvailable } from './nmap.js';
import { viewHost, viewChange, filterHosts, buildMatrix } from './view.js';
import { loadServices, viewService, STATUSES } from './services.js';
import { ignoreKey } from './dedup.js';
import { loadPersisted, ouiInfo, updateFromIeee } from './oui.js';

// Modules autorisés de l'utilisateur (miroir de la règle du cœur : admin / `allowedModules` absent ou '*' = tout).
const allowedSet = (u) => (!u || u.role === 'admin' || !Array.isArray(u.allowedModules) ? null : new Set(u.allowedModules));

const params = { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 64 } } };
const hostParams = { type: 'object', required: ['id', 'ip'], properties: { id: { type: 'string', maxLength: 64 }, ip: { type: 'string', maxLength: 15 } } };
const CODE_STATUS = { invalid_input: 400, invalid_config: 400, too_many_ports: 400, out_of_scope: 403, scan_in_progress: 409 };
const toHttp = (code) => Object.assign(new Error(code), { statusCode: CODE_STATUS[code] ?? 502 });

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const admin = { preHandler: router.requireRole('admin') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  const withInst = (fn) => async (req) => fn(await getInstance(req.params.id), req);
  let adhocBusy = false; let adhocLast = 0;

  // Base des fabricants (OUI) : état et mise à jour depuis le registre IEEE (opérateur/admin ; une seule mise à jour à la fois).
  let ouiBusy = false;
  router.get('/oui', async () => { await loadPersisted(ctx); return ouiInfo(); });
  router.post('/oui/update', act, async () => {
    if (ouiBusy) throw toHttp('scan_in_progress');
    ouiBusy = true;
    try { await loadPersisted(ctx); return await updateFromIeee(ctx); }
    catch (e) { throw Object.assign(new Error(e?.code ?? 'UNREACHABLE'), { statusCode: 502 }); }
    finally { ouiBusy = false; }
  });

  router.get('/instances/:id/hosts', { schema: { params, querystring: { type: 'object', properties: { status: { enum: ['online', 'offline'] }, untrusted: { type: 'boolean' }, risky: { type: 'boolean' }, q: { type: 'string', maxLength: 80 } } } } }, withInst(async (inst, req) => {
    const { status, untrusted, risky, q } = req.query;
    const hosts = filterHosts(await S.loadHosts(ctx, inst.id), { status, untrustedOnly: untrusted, riskyOnly: risky, q });
    return { instanceId: inst.id, hosts: hosts.map(viewHost) };
  }));

  router.get('/instances/:id/hosts/:ip', { schema: { params: hostParams } }, withInst(async (inst, req) => {
    try { V.ip(req.params.ip); } catch (e) { throw toHttp(e.code); }
    const h = await S.loadHost(ctx, inst.id, req.params.ip);
    if (!h) throw Object.assign(new Error('not_found'), { statusCode: 404 });
    return { host: viewHost(h), changes: (await S.loadChanges(ctx, inst.id, { ip: h.ip, limit: 50 })).map(viewChange) };
  }));

  router.patch('/instances/:id/hosts/:ip', {
    schema: { params: hostParams, body: { type: 'object', additionalProperties: false, properties: { isTrusted: { type: 'boolean' }, customLabel: { type: 'string', maxLength: 80 }, notes: { type: 'string', maxLength: 1000 } } } }, ...act,
  }, withInst(async (inst, req) => {
    try { V.ip(req.params.ip); } catch (e) { throw toHttp(e.code); }
    const b = req.body ?? {};
    if (b.isTrusted === undefined && b.customLabel === undefined && b.notes === undefined) throw toHttp('invalid_input');
    const updated = await S.patchHost(ctx, inst.id, req.params.ip, { isTrusted: b.isTrusted, customLabel: b.customLabel === undefined ? undefined : V.label(b.customLabel), notes: b.notes === undefined ? undefined : V.notes(b.notes) });
    if (!updated) throw Object.assign(new Error('not_found'), { statusCode: 404 });
    await S.audit(ctx, inst, 'host.update', req.params.ip, 'ok', userOf(req));
    return { host: viewHost(updated) };
  }));

  router.get('/instances/:id/changes', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 }, type: { type: 'string', maxLength: 32 } } } } }, withInst(async (inst, req) => ({
    instanceId: inst.id, changes: (await S.loadChanges(ctx, inst.id, { limit: req.query.limit, type: req.query.type })).map(viewChange),
  })));

  // Services OlogicOS détectés + statut (unmanaged | managed | ignored) ; filtré aux modules autorisés de l'utilisateur.
  router.get('/instances/:id/services', { schema: { params, querystring: { type: 'object', properties: { status: { enum: STATUSES }, module: { type: 'string', maxLength: 64 } } } } }, withInst(async (inst, req) => {
    const modules = allowedSet(req.currentUser);
    const list = await loadServices(ctx, inst.id, { status: req.query.status, module: req.query.module, modules });
    const names = ctx.instancesIndex ? Object.fromEntries(ctx.instancesIndex.installedModules().map((m) => [m.moduleId, m.name])) : {};
    return { instanceId: inst.id, services: list.map(viewService), modules: names, canIndex: !!ctx.instancesIndex };
  }));

  const ignoreBody = { type: 'object', required: ['ip', 'port', 'targetModuleId'], additionalProperties: false, properties: { ip: { type: 'string', maxLength: 15 }, port: { type: 'integer', minimum: 1, maximum: 65535 }, targetModuleId: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,63}$' } } };
  for (const [method, ignored] of [['post', true], ['delete', false]]) {
    router[method]('/instances/:id/services/ignore', { schema: { params, body: ignoreBody }, ...act }, withInst(async (inst, req) => {
      try { V.ip(req.body.ip); } catch (e) { throw toHttp(e.code); }
      const key = ignoreKey(req.body);
      await S.setIgnored(ctx, inst.id, key, ignored, userOf(req));
      await S.audit(ctx, inst, ignored ? 'service.ignore' : 'service.unignore', key, 'ok', userOf(req));
      return { ok: true };
    }));
  }

  router.get('/instances/:id/matrix', { schema: { params } }, withInst(async (inst) => ({ instanceId: inst.id, matrix: buildMatrix(await S.loadHosts(ctx, inst.id)) })));

  router.get('/instances/:id/scan', { schema: { params } }, withInst(async (inst) => {
    const r = S.getRunning(inst.id);
    return { instanceId: inst.id, running: r, scans: (await S.loadScans(ctx, inst.id, 5)).map(({ _id, instanceId, ...s }) => ({ ...s, startedAt: new Date(s.startedAt).toISOString(), endedAt: new Date(s.endedAt).toISOString() })) };
  }));

  router.post('/instances/:id/scan', { schema: { params, body: { type: ['object', 'null'], additionalProperties: false, properties: { profile: { enum: ['ologicos', 'full'] } } } }, ...act }, withInst(async (inst, req) => {
    if (!inst.enabled) throw Object.assign(new Error('instance_disabled'), { statusCode: 409 });
    const r = await startScan(inst, ctx, { trigger: 'manual', servicesProfile: req.body?.profile === 'ologicos' ? 'ologicos' : 'full' });
    if (!r.ok) throw toHttp(r.error);
    await S.audit(ctx, inst, 'scan.start', `${r.targets} targets`, 'ok', userOf(req));
    return { ok: true, scanId: r.scanId, targets: r.targets };
  }));

  // Scan ciblé sans instance de plage : une seule cible, ports bornés, non persisté, audité. Les garde-fous de plage
  // (privé uniquement, loopback/link-local interdits) sont ceux du connecteur `net`.
  router.post('/adhoc', { schema: { body: { type: 'object', required: ['host', 'ports'], additionalProperties: false, properties: { host: { type: 'string', maxLength: 253 }, ports: { type: 'string', maxLength: 2000 }, timeoutMs: { type: 'integer', minimum: 100, maximum: 5000 }, instanceId: { type: 'string', maxLength: 64 } } } }, ...act }, async (req) => {
    // `instanceId` (facultatif) : instance du module dont le satellite exécute le scan (relayé par le cœur) ; sans lui, depuis la console maître.
    if (req.body.instanceId) await ctx.getInstance(req.body.instanceId); // 404 si l'instance n'appartient pas au module
    if (adhocBusy || Date.now() - adhocLast < 2000) throw Object.assign(new Error('rate_limited'), { statusCode: 429 });
    adhocBusy = true;
    try {
      const host = V.host(req.body.host); const ports = V.adhocPorts(req.body.ports);
      const result = await scanAdhoc(ctx, { host, ports, timeoutMs: req.body.timeoutMs ?? 800, signal: AbortSignal.timeout(60_000) });
      ctx.events.emit('network-scanner.action', { action: 'adhoc', target: result.ip ?? host, result: 'ok', by: userOf(req) }, { severity: 'info', persist: true });
      return result;
    } catch (e) {
      if (e.code === 'INVALID_TARGET' || e.code === 'invalid_input' || e.code === 'too_many_ports' || e.code === 'bad_port') throw toHttp(e.code === 'INVALID_TARGET' ? 'out_of_scope' : e.code === 'bad_port' ? 'invalid_input' : e.code);
      throw toHttp(e.code === 'CONNECT' ? 'invalid_input' : 'error');
    } finally { adhocBusy = false; adhocLast = Date.now(); }
  });

  // Valide la configuration (formulaire non encore enregistré) : codes seulement, jamais de scan.
  router.post('/test-connection', { schema: { body: { type: 'object', additionalProperties: true } }, ...admin }, async (req) => {
    const cfg = req.body?.config ?? req.body ?? {};
    const plan = planFromConfig(cfg, ctx);
    const out = { ok: plan.ok, targets: plan.targets.count, excluded: plan.targets.excluded, ports: plan.ports.length, errors: plan.errors, engine: plan.engine };
    if (plan.engine === 'nmap-cli') {
      const n = await nmapAvailable();
      out.nmap = n;
      if (!n.available) { out.ok = false; out.errors = [...out.errors, { token: 'scanEngine', code: 'nmap_unavailable' }]; }
    }
    return out;
  });
}
