import { run, MongoErr, withTlsParams } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, audit } from './state.js';
import * as A from './admin.js';
import * as V from './validate.js';
import { prepare, execute } from './query.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };
const mk = (...keys) => ({ type: 'object', required: ['id', ...keys], properties: { id: str(64), ...Object.fromEntries(keys.map((k) => [k, str(130)])) } });
const COLL = '/instances/:id/databases/:db/collections/:coll';

function toHttp(e) {
  const code = e.code ?? 'error';
  const status = code === 'invalid_input' || code === 'invalid_target' ? 400 : code === 'read_only' || code === 'FORBIDDEN' ? 403 : code === 'NOT_FOUND' ? 404 : code === 'conflict' ? 409 : 502;
  return Object.assign(new Error(code), { statusCode: status });
}

/** Garde unique des mutations : tout sauf `readOnlyMode === false` est traité comme lecture seule. */
export function assertWritable(inst) {
  if (inst.config?.readOnlyMode !== false) throw new MongoErr('read_only');
}

/**
 * URI affichable : le mot de passe (et les paramètres de requête sensibles) sont remplacés par `********`.
 * Le nom d'utilisateur, les hôtes, la base et les options restent visibles.
 */
export function redactUri(uri) {
  if (typeof uri !== 'string') return '';
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([^]*)$/i.exec(uri.trim());
  if (!m) return '';
  const [, scheme, authority, rest] = m;
  const at = authority.lastIndexOf('@');
  let auth = authority;
  if (at >= 0) {
    const cred = authority.slice(0, at), colon = cred.indexOf(':');
    auth = `${colon >= 0 ? `${cred.slice(0, colon)}:${MASK}` : cred}@${authority.slice(at + 1)}`;
  }
  const out = rest.replace(/([?&])([^=&#]*)=([^&#]*)/g, (all, sep, k, v) => (/pass|secret|token|key|authMechanismProperties/i.test(k) ? `${sep}${k}=${MASK}` : all));
  return `${scheme}${auth}${out}`;
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  const roleOf = (req) => req.currentUser?.role;
  const guard = (fn) => async (req, reply) => {
    const inst = await getInstance(req.params.id); // 404 si l'instance n'appartient pas au module
    try { return await fn(inst, req, reply); } catch (e) { if (e instanceof MongoErr || e.code) throw toHttp(e); throw e; }
  };
  const readDb = (req, name) => { if (!V.canReadDb(V.checkDbName(name), roleOf(req))) throw new MongoErr('FORBIDDEN'); return name; };
  const mutate = (name, fn, target) => guard(async (inst, req) => {
    assertWritable(inst);
    try {
      const r = await fn(inst, req);
      await audit(ctx, inst, name, target(req), 'ok', userOf(req));
      return r;
    } catch (e) { await audit(ctx, inst, name, target(req), e.code ?? 'error', userOf(req)); throw e; }
  });

  // URI enregistrée, mot de passe masqué : pour que le formulaire de configuration l'affiche (jamais le secret en clair).
  router.get('/instances/:id/uri-preview', { schema: { params }, preHandler: router.requireRole('admin') }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { uri: redactUri(inst.config?.connectionUri) };
  });

  // ── Instantané & historique (aucun appel MongoDB) ───────────────────────────────────────────
  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, readOnlyMode: inst.config?.readOnlyMode !== false, snapshot: await loadLatest(ctx, inst.id) };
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

  // ── Explorateur (lecture de données : admin/operator) ───────────────────────────────────────
  router.get('/instances/:id/databases', { schema: { params }, ...act }, guard((inst, req) =>
    run(ctx, inst.config, async (db) => ({ databases: (await A.listDatabases(db)).filter((d) => V.canReadDb(d.name, roleOf(req))) }))));
  router.get('/instances/:id/databases/:db/collections', { schema: { params: mk('db') }, ...act }, guard((inst, req) =>
    run(ctx, inst.config, async (db) => ({ collections: await A.listCollections(db, readDb(req, req.params.db)) }))));
  router.get(`${COLL}/documents`, {
    schema: { params: mk('db', 'coll'), querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: V.MAX_UI_LIMIT, default: 20 }, skip: { type: 'integer', minimum: 0, maximum: 1_000_000, default: 0 }, sortField: str(120), sortDir: { type: 'integer', enum: [1, -1], default: 1 } } } }, ...act,
  }, guard((inst, req) => {
    readDb(req, req.params.db);
    const { limit, skip, sortField, sortDir } = req.query;
    const q = prepare({ database: req.params.db, collection: req.params.coll, mode: 'find', limit, skip, sort: sortField ? { [sortField]: sortDir } : undefined });
    return execute(ctx, inst.config, q);
  }));

  // ── Console JSON : find / aggregate / explain (lecture seule, autorisés même en readOnlyMode) ──
  const queryBody = {
    type: 'object', required: ['database', 'collection'], additionalProperties: false,
    properties: { database: str(120), collection: str(120), mode: { type: 'string', enum: ['find', 'aggregate'] }, filter: str(V.MAX_JSON_BYTES), projection: str(V.MAX_JSON_BYTES), sort: str(V.MAX_JSON_BYTES), pipeline: str(V.MAX_JSON_BYTES), skip: { type: 'integer', minimum: 0, maximum: 1_000_000 }, limit: { type: 'integer', minimum: 1, maximum: V.MAX_UI_LIMIT }, explain: { type: 'boolean' } },
  };
  router.post('/instances/:id/query', { schema: { params, body: queryBody }, ...act }, guard((inst, req) => {
    readDb(req, req.body.database);
    return execute(ctx, inst.config, prepare(req.body), { explain: req.body.explain === true });
  }));

  // ── Index ───────────────────────────────────────────────────────────────────────────────────
  router.get(`${COLL}/indexes`, { schema: { params: mk('db', 'coll') }, ...act }, guard((inst, req) => {
    readDb(req, req.params.db); V.checkCollName(req.params.coll);
    return run(ctx, inst.config, async (db) => ({ indexes: await A.listIndexes(db, req.params.db, req.params.coll) }));
  }));
  router.post(`${COLL}/indexes`, {
    schema: { params: mk('db', 'coll'), body: { type: 'object', required: ['keys'], additionalProperties: false, properties: { keys: str(2000), options: { type: 'object', additionalProperties: false, properties: { unique: { type: 'boolean' }, sparse: { type: 'boolean' }, expireAfterSeconds: { type: 'integer' }, name: str(127), partialFilterExpression: str(5000) } } } } }, ...act,
  }, mutate('index.create', (inst, req) => {
    readDb(req, req.params.db); V.checkCollName(req.params.coll);
    const spec = V.buildIndex(req.body);
    return run(ctx, inst.config, (db) => A.createIndex(db, req.params.db, req.params.coll, spec));
  }, (req) => `${req.params.db}.${req.params.coll}`));
  router.delete(`${COLL}/indexes/:name`, { schema: { params: mk('db', 'coll', 'name') }, ...act }, mutate('index.drop', (inst, req) => {
    readDb(req, req.params.db); V.checkCollName(req.params.coll);
    if (V.checkIndexName(req.params.name) === '_id_') throw new MongoErr('invalid_input');
    return run(ctx, inst.config, (db) => A.dropIndex(db, req.params.db, req.params.coll, req.params.name));
  }, (req) => `${req.params.db}.${req.params.coll}:${req.params.name}`));

  // ── currentOp / killOp ──────────────────────────────────────────────────────────────────────
  router.get('/instances/:id/ops', { schema: { params }, ...act }, guard((inst) =>
    run(ctx, inst.config, async (db) => ({ ops: await A.currentOps(db) }))));
  router.post('/instances/:id/ops/kill', {
    schema: { params, body: { type: 'object', required: ['opid', 'confirm'], additionalProperties: false, properties: { opid: { anyOf: [{ type: 'integer' }, str(80)] }, confirm: { anyOf: [{ type: 'integer' }, str(80)] } } } }, ...act,
  }, mutate('op.kill', (inst, req) => {
    const opid = V.checkOpid(req.body.opid);
    if (String(req.body.confirm) !== String(opid)) throw new MongoErr('invalid_input'); // confirmation explicite
    return run(ctx, inst.config, (db) => A.killOp(db, opid));
  }, (req) => String(req.body.opid)));

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────
  // admin uniquement : fait contacter un hôte arbitraire au serveur avec une URI saisie.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', additionalProperties: false, properties: { instanceId: str(64), connectionUri: str(2000), tlsEnabled: { type: 'boolean' }, allowInvalidCertificates: { type: 'boolean' } } } },
  }, async (req) => {
    const cfg = { ...req.body };
    if ((!cfg.connectionUri || cfg.connectionUri === MASK) && cfg.instanceId) {
      const stored = await getInstance(cfg.instanceId);
      cfg.connectionUri = stored.config.connectionUri;
    }
    try {
      withTlsParams(cfg.connectionUri, cfg);
      const t0 = Date.now();
      return await run(ctx, cfg, async (db) => {
        const admin = db.client.db('admin');
        await admin.command({ ping: 1 });
        const ms = Date.now() - t0;
        const [bi, hello, ss] = await Promise.all([
          admin.command({ buildInfo: 1 }), admin.command({ hello: 1 }).catch(() => null), admin.command({ serverStatus: 1, repl: 0, metrics: 0, locks: 0 }).catch(() => null),
        ]);
        const role = !hello ? null : hello.msg === 'isdbgrid' ? 'MONGOS' : hello.isWritablePrimary ? (hello.setName ? 'PRIMARY' : 'STANDALONE') : hello.secondary ? 'SECONDARY' : hello.arbiterOnly ? 'ARBITER' : 'OTHER';
        return { ok: true, ms, version: bi.version ?? null, storageEngine: ss?.storageEngine?.name ?? null, role, replicaSet: hello?.setName ?? null };
      }, { timeoutMs: 8000 });
    } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });
}
