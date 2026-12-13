import * as A from './actions.js';
import { DmError, MASK, CONTAINER_ACTIONS, STACK_ACTIONS, PRUNE_KINDS, normConfig, clampTail } from './validate.js';
import { audit, listActions } from './state.js';

const str = (max = 255) => ({ type: 'string', maxLength: max });
const P = { instanceId: str(64) };
const params = (extra = {}) => ({ type: 'object', required: ['instanceId', ...Object.keys(extra)], properties: { ...P, ...extra } });

const BAD = ['invalid_input', 'invalid_target', 'invalid_auth', 'invalid_container', 'invalid_stack', 'invalid_image', 'confirmation_required', 'INVALID_TARGET'];
const CONFLICT = ['CONFLICT'];
/** Traduit une erreur en réponse HTTP : un code, jamais le message brut ni un secret. */
export function toHttp(e) {
  if (!e?.code) throw e;
  const statusCode = BAD.includes(e.code) ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : CONFLICT.includes(e.code) ? 409 : 502;
  return Object.assign(new Error(e.code), { statusCode });
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  const roleOf = (req) => req.currentUser?.role;
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw toHttp(e); } };
  const inst = (req) => getInstance(req.params.instanceId); // 404 si l'instance n'appartient pas au module

  // Action auditée : instance → exécution → journal (résultat = code).
  const doAction = (name, target, fn) => async (req) => {
    const i = await inst(req);
    const tgt = target(req);
    try { const r = await wrap(() => fn(i, req)); await audit(ctx, i, name, tgt, 'ok', userOf(req)); return r; }
    catch (e) { await audit(ctx, i, name, tgt, e.message ?? 'error', userOf(req)); throw e; }
  };

  // ── Lecture (snapshot en mémoire / Mongo) ──────────────────────────────────────────────
  router.get('/:instanceId/summary', { schema: { params: params() } }, async (req) => wrap(async () => {
    const i = await inst(req); const s = await A.snapshotFor(ctx, i);
    if (!s) return { status: 'unknown', engine: null, counts: null, usage: null, stackCount: 0 };
    return { ts: s.ts, status: s.status, error: s.error ?? null, engine: s.engine, counts: s.counts, usage: s.usage, stackCount: s.stackCount ?? 0, partial: !!s.partial };
  }));
  router.get('/:instanceId/snapshot', { schema: { params: params() } }, async (req) => wrap(async () => {
    const i = await inst(req); const s = await A.snapshotFor(ctx, i);
    return s ?? { status: 'unknown', containers: [], stacks: [], images: [], volumes: [], networks: [] };
  }));
  for (const k of ['containers', 'images', 'volumes', 'networks']) {
    router.get(`/:instanceId/${k}`, { schema: { params: params() } }, async (req) => wrap(async () => ({ [k]: (await A.snapshotFor(ctx, await inst(req)))?.[k] ?? [] })));
  }
  router.get('/:instanceId/actions', { ...act, schema: { params: params() } }, async (req) => ({ actions: await listActions(ctx, (await inst(req)).id) }));

  // ── Lecture sensible (admin / operator) : inspection et logs ───────────────────────────
  router.get('/:instanceId/containers/:containerId/inspect', {
    ...act, schema: { params: params({ containerId: str(128) }), querystring: { type: 'object', properties: { reveal: { type: 'boolean' } }, additionalProperties: false } },
  }, async (req) => wrap(async () => {
    const i = await inst(req); const reveal = req.query.reveal === true;
    if (reveal && roleOf(req) !== 'admin') throw new DmError('FORBIDDEN'); // le masquage est appliqué côté serveur ; seul un admin peut le lever
    const r = await A.inspect(ctx, i, req.params.containerId, { reveal });
    if (reveal) await audit(ctx, i, 'reveal-env', req.params.containerId.slice(0, 64), 'ok', userOf(req));
    return r;
  }));

  router.get('/:instanceId/containers/:containerId/logs', {
    ...act, schema: { params: params({ containerId: str(128) }), querystring: { type: 'object', additionalProperties: false, properties: { tail: { type: 'integer', minimum: 1, maximum: 5000 }, timestamps: { type: 'boolean' }, download: { type: 'boolean' } } } },
  }, async (req, reply) => wrap(async () => {
    const i = await inst(req);
    const r = await A.logs(ctx, i, req.params.containerId, { tail: clampTail(req.query.tail, 200, 5000), timestamps: req.query.timestamps !== false });
    if (req.query.download) {
      const name = req.params.containerId.replace(/[^A-Za-z0-9_.-]/g, '_');
      reply.header('content-type', 'text/plain; charset=utf-8').header('content-disposition', `attachment; filename="${name}.log"`).header('x-content-type-options', 'nosniff');
      return r.lines.map((l) => `${l.ts ? `${l.ts} ` : ''}${l.stream === 'stderr' ? '[stderr] ' : ''}${l.text}`).join('\n');
    }
    return r;
  }));

  // ── Cycle de vie ───────────────────────────────────────────────────────────────────────
  for (const action of CONTAINER_ACTIONS) {
    router.post(`/:instanceId/containers/:containerId/${action}`, { ...act, schema: { params: params({ containerId: str(128) }) } },
      doAction(`container.${action}`, (r) => r.params.containerId.slice(0, 64), (i, r) => A.control(ctx, i, r.params.containerId, action)));
  }
  router.post('/:instanceId/containers/:containerId/remove', {
    ...act, schema: { params: params({ containerId: str(128) }), body: { type: 'object', required: ['confirm'], additionalProperties: false, properties: { confirm: str(128), force: { type: 'boolean' }, removeVolumes: { type: 'boolean' } } } },
  }, doAction('container.remove', (r) => r.params.containerId.slice(0, 64), (i, r) => A.removeContainer(ctx, i, r.params.containerId, r.body)));

  for (const action of STACK_ACTIONS) {
    router.post(`/:instanceId/stacks/:project/${action}`, { ...act, schema: { params: params({ project: str(128) }) } },
      doAction(`stack.${action}`, (r) => r.params.project.slice(0, 64), (i, r) => A.controlStack(ctx, i, r.params.project, action)));
  }

  // ── Maintenance ────────────────────────────────────────────────────────────────────────
  router.post('/:instanceId/prune/:kind', {
    ...act, schema: { params: params({ kind: { enum: PRUNE_KINDS } }), body: { type: 'object', additionalProperties: false, properties: { dryRun: { type: 'boolean' }, all: { type: 'boolean' }, confirm: { type: 'boolean' } } } },
  }, async (req) => {
    const { kind } = req.params; const b = req.body ?? {};
    if (b.dryRun !== false) return wrap(async () => A.pruneEstimate(ctx, await inst(req), kind, { all: b.all === true })); // par défaut : estimation seule
    if (b.confirm !== true) throw toHttp(new DmError('confirmation_required'));
    return doAction(`prune.${kind}`, () => (b.all ? 'all' : 'dangling'), async (i) => {
      const r = await A.prune(ctx, i, kind, { all: b.all === true });
      ctx.events.emit('docker-manager.prune-done', { kind, deleted: r.deleted, reclaimedBytes: r.reclaimedBytes }, { instanceId: i.id, severity: 'info', persist: true });
      return r;
    })(req);
  });
  router.post('/:instanceId/images/remove', {
    ...act, schema: { params: params(), body: { type: 'object', required: ['id', 'confirm'], additionalProperties: false, properties: { id: str(256), force: { type: 'boolean' }, confirm: { type: 'boolean' } } } },
  }, doAction('image.remove', (r) => r.body.id.slice(0, 80), (i, r) => A.removeImage(ctx, i, r.body.id, r.body)));

  // Empreinte de la clé d'hôte SSH (pour l'épingler) : aucune authentification.
  router.post('/host-key', { ...act, schema: { body: { type: 'object', required: ['host'], additionalProperties: false, properties: { host: str(253), port: { type: 'integer', minimum: 1, maximum: 65535 } } } } },
    async (req) => { try { return { ok: true, ...(await ctx.connectors.docker.hostKey({ host: req.body.host, port: req.body.port ?? 22 })) }; } catch (e) { return { ok: false, error: e.code ?? 'error' }; } });

  // ── Test de connexion (brouillon de configuration ; secrets masqués réutilisés seulement si la cible est inchangée) ──
  const SECRETS = ['password', 'privateKey', 'passphrase', 'tlsKey'];
  router.post('/test-connection', {
    ...act, schema: { body: { type: 'object', additionalProperties: false, properties: {
      instanceId: str(64), connectionType: { enum: ['ssh', 'local-socket', 'tcp-proxy'] }, socketPath: str(255), host: str(253), port: { type: 'integer', minimum: 1, maximum: 65535 },
      username: str(64), authType: { enum: ['privateKey', 'password'] }, password: str(512), privateKey: str(16384), passphrase: str(512), sshHostKeySha256: str(128),
      tlsEnabled: { type: 'boolean' }, tlsCa: str(20000), tlsCert: str(20000), tlsKey: str(20000),
    } } },
  }, async (req) => {
    const cfg = { ...req.body };
    if (cfg.instanceId) { // secrets vides/masqués : on réutilise ceux de l'instance, seulement si la cible est inchangée
      const stored = await getInstance(cfg.instanceId);
      const sc = stored.config ?? {};
      const same = (cfg.connectionType ?? sc.connectionType) === sc.connectionType && String(cfg.host ?? '') === String(sc.host ?? '') && String(cfg.port ?? sc.port ?? '') === String(sc.port ?? '') && String(cfg.username ?? '') === String(sc.username ?? '') && String(cfg.socketPath ?? sc.socketPath ?? '') === String(sc.socketPath ?? '');
      if (same) { for (const k of SECRETS) if (!cfg[k] || cfg[k] === MASK) cfg[k] = sc[k]; cfg.authType ??= sc.authType; }
    }
    delete cfg.instanceId;
    try { normConfig(cfg); return await A.probe(cfg, ctx); } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });
}
