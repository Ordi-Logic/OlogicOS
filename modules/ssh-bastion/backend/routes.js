import { getManager } from './sessionManager.js';
import { listTargets } from './targets.js';
import { BastionError, checkEndpoint, ENVIRONMENTS, OS_TYPES, MASK } from './validate.js';
import * as store from './store.js';

const str = (max = 255) => ({ type: 'string', maxLength: max });
const BAD = ['invalid_host', 'invalid_port', 'invalid_username', 'invalid_auth', 'invalid_input', 'invalid_target', 'forbidden_target', 'host_key_required'];
/** Erreur → réponse HTTP : un code, jamais un message brut. */
export function toHttp(e) {
  if (!e?.code) throw e;
  const statusCode = BAD.includes(e.code) ? 400 : ['forbidden', 'session_not_found'].includes(e.code) ? (e.code === 'forbidden' ? 403 : 404) : e.code === 'target_not_found' ? 404 : e.code === 'too_many_sessions' ? 429 : 502;
  return Object.assign(new Error(e.code), { statusCode });
}

export async function createRoutes(ctx) {
  const { router } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const admin = { preHandler: router.requireRole('admin') };
  const me = (req) => ({ id: String(req.currentUser._id ?? req.currentUser.id), role: req.currentUser.role });
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw toHttp(e); } };

  router.get('/targets', act, async () => ({ targets: await listTargets(ctx) }));

  // Empreinte de clé d'hôte (à confirmer par l'utilisateur avant une session ad hoc : épinglage obligatoire).
  router.post('/hostkey', { ...act, schema: { body: { type: 'object', required: ['host'], additionalProperties: false, properties: { host: str(253), port: { type: 'integer', minimum: 1, maximum: 65535 }, instanceId: str(64) } } } }, async (req) => wrap(async () => {
    // `instanceId` (facultatif) : instance ssh-bastion dont le satellite lit l'empreinte (relayé par le cœur) ; sans lui, depuis la console maître.
    if (req.body.instanceId) await ctx.getInstance(req.body.instanceId);
    const ep = checkEndpoint({ host: req.body.host, port: req.body.port, username: 'probe' });
    try { return { host: ep.host, port: ep.port, ...(await ctx.connectors.ssh.hostKey({ host: ep.host, port: ep.port })) }; } catch (e) { throw new BastionError(e.code ?? 'CONNECT'); }
  }));

  // Test d'une configuration d'instance : ouvre puis ferme un PTY. Secrets stockés réutilisés seulement si host/port/user inchangés.
  router.post('/test-connection', { ...admin, schema: { body: { type: 'object', required: ['config'], properties: { instanceId: str(64), config: { type: 'object' } } } } }, async (req) => wrap(async () => {
    const c = req.body.config ?? {};
    const ep = checkEndpoint({ host: c.host, port: c.port, username: c.username });
    let password = c.password && c.password !== MASK ? c.password : undefined;
    let privateKey = c.privateKey && c.privateKey !== MASK ? c.privateKey : undefined;
    if (req.body.instanceId && (!password || !privateKey)) {
      const stored = await ctx.getInstance(req.body.instanceId);
      const same = stored.config.host === ep.host && Number(stored.config.port ?? 22) === ep.port && stored.config.username === ep.username;
      if (same) { password ??= stored.config.password; privateKey ??= stored.config.privateKey; }
    }
    if (c.authType === 'password') privateKey = undefined; else if (c.authType === 'privateKey') password = undefined;
    if (!password && !privateKey) throw new BastionError('invalid_auth');
    let hostKeySha256 = null;
    try { hostKeySha256 = (await ctx.connectors.ssh.hostKey({ host: ep.host, port: ep.port })).sha256; } catch { /* non bloquant */ }
    try {
      const p = await ctx.connectors.ssh.pty({ ...ep, password, privateKey, hostKeySha256: c.sshHostKeySha256 || undefined }, { cols: 80, rows: 24 });
      p.close();
    } catch (e) { return { ok: false, code: e.code ?? 'CONNECT', hostKeySha256 }; }
    return { ok: true, hostKeySha256, pinned: !!c.sshHostKeySha256 };
  }));

  // Sessions du maître + celles des satellites (ctx.satellites.fanout rejoue la route sur chaque site ; absent sur un satellite).
  router.get('/sessions', act, async (req) => {
    const u = me(req);
    const local = getManager()?.list(u.role === 'admin' ? {} : { userId: u.id }) ?? [];
    const remote = ctx.satellites ? await ctx.satellites.fanout({ user: req.currentUser, path: '/sessions' }) : [];
    return {
      sessions: [...local, ...remote.flatMap((r) => (r.body?.sessions ?? []).map((s) => ({ ...s, satelliteId: r.satelliteId })))],
      ...(remote.some((r) => !r.ok) ? { partial: true } : {}), // un site injoignable : la liste est incomplète, pas vide
    };
  });
  router.post('/sessions/:id/close', { ...act, schema: { params: { type: 'object', required: ['id'], properties: { id: str(64) } } } }, async (req) => {
    const u = me(req); const m = getManager();
    const s = m?.list({}).find((x) => x.sessionId === req.params.id);
    if (!s && ctx.satellites) {
      // Pas sur le maître : le satellite qui la porte la ferme (il réapplique propriétaire ou admin, avec l'identité transmise).
      const rs = await ctx.satellites.fanout({ user: req.currentUser, method: 'POST', path: `/sessions/${encodeURIComponent(req.params.id)}/close`, body: {} });
      if (rs.some((r) => r.ok)) return { ok: true };
    }
    if (!s || (s.userId !== u.id && u.role !== 'admin')) throw toHttp(new BastionError('session_not_found'));
    await m.closeById(s.sessionId, s.userId === u.id ? 'closed' : 'closed-by-admin');
    return { ok: true };
  });

  router.get('/audit', { ...act, schema: { querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 } } } } }, async (req) => {
    const u = me(req);
    return { entries: await store.auditList(ctx, { userId: u.role === 'admin' ? undefined : u.id, limit: req.query.limit }) };
  });
  router.get('/audit/:id', { ...act, schema: { params: { type: 'object', required: ['id'], properties: { id: str(64) } } } }, async (req) => {
    const u = me(req);
    const d = await store.auditGet(ctx, req.params.id);
    if (!d || (u.role !== 'admin' && d.userId !== u.id)) throw toHttp(new BastionError('session_not_found'));
    return d;
  });

  router.get('/snippets', act, async () => ({ snippets: await store.snippetsList(ctx) }));
  const snippetBody = { type: 'object', required: ['env', 'title', 'command'], additionalProperties: false, properties: { env: { enum: ['linux', 'cisco-ios', 'proxmox-zfs', 'docker-k3s'] }, title: str(120), command: { type: 'string', minLength: 1, maxLength: 2000, pattern: '^[^\\r\\n]+$' }, runDirect: { type: 'boolean' } } };
  router.post('/snippets', { ...admin, schema: { body: snippetBody } }, async (req) => store.snippetUpsert(ctx, req.body));
  router.put('/snippets/:id', { ...admin, schema: { params: { type: 'object', required: ['id'], properties: { id: str(64) } }, body: snippetBody } }, async (req) => store.snippetUpsert(ctx, { ...req.body, id: req.params.id }));
  router.delete('/snippets/:id', { ...admin, schema: { params: { type: 'object', required: ['id'], properties: { id: str(64) } } } }, async (req) => { await store.snippetDelete(ctx, req.params.id); return { ok: true }; });

  router.get('/prefs', act, async (req) => store.prefsGet(ctx, me(req).id));
  router.put('/prefs', { ...act, schema: { body: { type: 'object', additionalProperties: false, properties: { favorites: { type: 'array', maxItems: 50, items: str(128) } } } } }, async (req) => store.prefsSet(ctx, me(req).id, { favorites: req.body.favorites }));
  router.get('/meta', act, async () => ({ environments: ENVIRONMENTS, osTypes: OS_TYPES}));
}
