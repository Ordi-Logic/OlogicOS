// Routes /api/modules/nodejs-pm2 : lecture pour tous, mutations admin/operator (le cœur refuse déjà les écritures `viewer`).
import { PmError, MASK, MAX_ZIP_BYTES, normConfig, appName } from './validate.js';
import { exposures } from './expose.js';
import * as A from './apps.js';
import { detect } from './provision.js';
import { ensureHost, startInstall } from './setup.js';
import { startOperation, getOperation, listOperations } from './ops.js';
import { listEnv, maskText, unmaskText, applyEntries, envObject } from './envfile.js';
import { inspectZip } from './zip.js';
import { stateOf } from './status.js';

const str = (max = 255) => ({ type: 'string', maxLength: max });
const body = (required, properties) => ({ schema: { body: { type: 'object', additionalProperties: false, required, properties } } });

const NOT_FOUND = ['NOT_FOUND', 'HOST_NOT_FOUND'];
const CONFLICT = ['port_in_use', 'operation_in_progress', 'not_deployed', 'external_process', 'CONTAINER_MISSING'];
const BAD = ['invalid_input', 'invalid_target', 'invalid_auth', 'invalid_container', 'invalid_port', 'invalid_base_dir', 'invalid_app', 'invalid_process', 'invalid_script', 'invalid_release',
  'invalid_env_key', 'invalid_env_value', 'duplicate_env_key', 'masked_value_unknown', 'invalid_path', 'invalid_entry', 'invalid_persistent', 'invalid_settings', 'invalid_action',
  'secret_in_env', 'cluster_needs_script', 'invalid_zip', 'unsafe_zip', 'zip_too_big', 'no_package_json', 'confirmation_required', 'INVALID_TARGET'];
/** Un code, jamais la sortie distante ni un secret. */
export function toHttp(e) {
  if (!e?.code || typeof e.code !== 'string') throw e;
  const statusCode = NOT_FOUND.includes(e.code) ? 404 : CONFLICT.includes(e.code) ? 409 : BAD.includes(e.code) ? 400 : 502;
  return Object.assign(new Error(e.code), { statusCode });
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw toHttp(e); } };
  const inst = (req) => getInstance(req.params.instanceId); // 404 si l'instance n'appartient pas au module
  const uploading = new Set();

  // Archive transmise en flux puis tamponnée avec un plafond (l'entrée standard SSH exige le contenu complet).
  router.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));
  const readBody = async (req) => {
    if (typeof req.body?.pipe !== 'function') throw new PmError('invalid_zip');
    if (Number(req.headers['content-length']) > MAX_ZIP_BYTES) throw new PmError('zip_too_big');
    const chunks = []; let size = 0;
    for await (const c of req.body) {
      size += c.length;
      if (size > MAX_ZIP_BYTES) throw new PmError('zip_too_big');
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  };

  router.get('/:instanceId/overview', async (req) => wrap(async () => {
    const instance = await inst(req);
    const o = await A.overview(ctx, instance);
    const state = stateOf(instance.id);
    state.snapshot = o;
    return { ...o, runtime: normConfig(instance.config).runtime, history: state.history };
  }));
  // Identifiants d'exposition des projets (l'activation passe par l'API du cœur `/api/exposure`).
  router.get('/:instanceId/exposures', async (req) => wrap(async () => ({ projects: (await exposures(ctx, await inst(req))).map(({ id, app, port }) => ({ id, app, port })) })));

  router.get('/:instanceId/host', act, async (req) => wrap(async () => detect(ctx, await inst(req))));
  router.post('/:instanceId/host/install', act, async (req, reply) => wrap(async () => {
    const instance = await inst(req);
    const op = await startInstall(ctx, instance, userOf(req));
    return reply.code(202).send({ operationId: op.id });
  }));
  // Préparation automatique : appelée à l'ouverture de l'instance (et par le job).
  router.post('/:instanceId/host/ensure', { ...act, ...body([], { retry: { type: 'boolean' } }) }, async (req) => wrap(async () => {
    const instance = await inst(req);
    return ensureHost(ctx, instance, { by: userOf(req), retry: req.body?.retry === true });
  }));

  router.get('/:instanceId/operations', act, async (req) => wrap(async () => ({ operations: listOperations((await inst(req)).id) })));
  router.get('/:instanceId/operations/:opId', act, async (req) => wrap(async () => {
    const op = getOperation((await inst(req)).id, req.params.opId);
    if (!op) throw new PmError('NOT_FOUND');
    return op;
  }));

  router.post('/:instanceId/apps/:app/deploy', act, async (req, reply) => wrap(async () => {
    const instance = await inst(req);
    const app = appName(req.params.app);
    if (uploading.has(instance.id)) throw new PmError('operation_in_progress');
    uploading.add(instance.id);
    let op;
    try {
      const zip = await readBody(req);
      inspectZip(zip); // refus immédiat (400) avant de créer l'opération
      op = startOperation(ctx, instance, { kind: 'deploy', app, by: userOf(req) }, (io) => A.deploy(ctx, instance, app, zip, io));
    } catch (e) { req.body?.resume?.(); throw e; } finally { uploading.delete(instance.id); }
    return reply.code(202).send({ operationId: op.id });
  }));

  router.post('/:instanceId/apps/:app/rollback', { ...act, ...body(['release'], { release: str(40) }) }, async (req, reply) => wrap(async () => {
    const instance = await inst(req);
    const app = appName(req.params.app);
    const op = startOperation(ctx, instance, { kind: 'rollback', app, by: userOf(req) }, (io) => A.rollback(ctx, instance, app, req.body.release, io));
    return reply.code(202).send({ operationId: op.id });
  }));

  router.post('/:instanceId/apps/:app/script', { ...act, ...body(['script'], { script: str(80) }) }, async (req, reply) => wrap(async () => {
    const instance = await inst(req);
    const app = appName(req.params.app);
    const op = startOperation(ctx, instance, { kind: 'script', app, by: userOf(req) }, (io) => A.runScript(ctx, instance, app, req.body.script, io));
    return reply.code(202).send({ operationId: op.id });
  }));

  router.post('/:instanceId/processes/control', { ...act, ...body(['name', 'action'], { name: str(80), action: { enum: A.ACTIONS }, instances: {}, confirm: str(80) }) }, async (req) => wrap(async () => {
    const { name, action, instances, confirm } = req.body;
    if (action === 'delete' && confirm !== name) throw new PmError('confirmation_required');
    return A.control(ctx, await inst(req), name, action, { instances });
  }));

  router.put('/:instanceId/apps/:app/settings', { ...act, schema: { body: { type: 'object' } } }, async (req) => wrap(async () => ({ settings: await A.updateSettings(ctx, await inst(req), req.params.app, req.body) })));

  router.get('/:instanceId/logs', { ...act, schema: { querystring: { type: 'object', required: ['name'], properties: { name: str(80), lines: { type: 'integer', minimum: 1, maximum: 1000 } } } } },
    async (req) => wrap(async () => A.logs(ctx, await inst(req), req.query.name, req.query.lines)));

  // .env : valeurs masquées par défaut ; `viewer` voit les clés, la révélation est auditée.
  router.get('/:instanceId/apps/:app/env', async (req) => wrap(async () => {
    const text = await A.readEnv(ctx, await inst(req), req.params.app);
    return { entries: listEnv(text).map((e) => ({ key: e.key, value: e.value === '' ? '' : MASK })), ...(req.currentUser?.role === 'viewer' ? {} : { raw: maskText(text) }) };
  }));
  router.post('/:instanceId/apps/:app/env/reveal', { ...act, ...body([], { key: str(128) }) }, async (req) => wrap(async () => {
    const instance = await inst(req);
    const { key } = req.body ?? {};
    if (!key && req.currentUser?.role !== 'admin') throw Object.assign(new Error('FORBIDDEN'), { statusCode: 403 });
    const text = await A.readEnv(ctx, instance, req.params.app);
    ctx.events.emit('nodejs-pm2.action', { app: req.params.app, action: key ? `env-reveal:${String(key).slice(0, 128)}` : 'env-reveal-all', by: userOf(req) }, { instanceId: instance.id, severity: 'info', persist: true });
    if (!key) return { raw: text };
    const all = envObject(text);
    if (!Object.hasOwn(all, key)) throw new PmError('NOT_FOUND');
    return { value: all[key] };
  }));
  router.put('/:instanceId/apps/:app/env', {
    ...act, bodyLimit: 600 * 1024,
    ...body([], { raw: str(262144), entries: { type: 'array', maxItems: 500, items: { type: 'object', additionalProperties: false, required: ['key', 'value'], properties: { key: str(128), value: str(32768) } } } }),
  }, async (req) => wrap(async () => {
    const instance = await inst(req);
    const { raw, entries } = req.body;
    if ((raw === undefined) === (entries === undefined)) throw new PmError('invalid_input');
    const current = await A.readEnv(ctx, instance, req.params.app);
    await A.writeEnv(ctx, instance, req.params.app, raw === undefined ? applyEntries(current, entries) : unmaskText(raw, current));
    return { ok: true };
  }));
}
