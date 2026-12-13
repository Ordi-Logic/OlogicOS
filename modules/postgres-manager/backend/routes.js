import { run, rowsOf } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, audit } from './state.js';
import * as M from './maintenance.js';
import * as V from './validate.js';
import { PgErr } from './validate.js';
import * as Q from './queries.js';
import { startDump } from './dump.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };
const dbParams = { type: 'object', required: ['id', 'db'], properties: { id: str(64), db: str(130) } };
const schemaParams = { type: 'object', required: ['id', 'db', 'schema'], properties: { id: str(64), db: str(130), schema: str(130) } };
const tableParams = { type: 'object', required: ['id', 'db', 'schema', 'table'], properties: { id: str(64), db: str(130), schema: str(130), table: str(130) } };
const STATUS = {
  invalid_input: 400, invalid_target: 400, INVALID_TARGET: 400, SYNTAX: 400, INVALID_OBJECT: 400,
  FORBIDDEN: 403, read_only: 403, READ_ONLY: 403, NOT_FOUND: 404, conflict: 409, DB_UNAVAILABLE: 409, UNAVAILABLE: 501, TOO_LARGE: 413,
};

function toHttp(e) {
  const code = e.code ?? 'error';
  return Object.assign(new Error(code), { statusCode: STATUS[code] ?? 502 });
}

/** Garde unique de la console SQL : tout sauf `allowWriteQueries === true` est traité comme lecture seule. */
export const isReadOnly = (inst) => inst.config?.allowWriteQueries !== true;

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const adminOnly = { preHandler: router.requireRole('admin') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  const roleOf = (req) => req.currentUser?.role;
  const guard = (fn) => async (req, reply) => {
    const inst = await getInstance(req.params.id); // 404 si l'instance n'appartient pas au module
    try { return await fn(inst, req, reply); } catch (e) { if (e instanceof PgErr || e.code) throw toHttp(e); throw e; }
  };
  const readDb = (name) => { if (!V.canReadDb(V.checkDbName(name))) throw new PgErr('FORBIDDEN'); return name; };
  const mutate = (name, fn, target) => guard(async (inst, req) => {
    try {
      const r = await fn(inst, req);
      await audit(ctx, inst, name, target(req), 'ok', userOf(req));
      return r;
    } catch (e) { await audit(ctx, inst, name, target(req), e.code ?? 'error', userOf(req)); throw e; }
  });

  // ── Instantané & historique (aucun appel PostgreSQL) ────────────────────────────────────────
  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, allowWriteQueries: !isReadOnly(inst), snapshot: await loadLatest(ctx, inst.id) };
  });
  router.get('/instances/:id/history', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 120, default: 60 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, samples: await loadHistory(ctx, inst.id, req.query.limit) };
  });
  router.post('/instances/:id/refresh', { schema: { params }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true, forceSlow: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });

  // ── Lectures à la demande (admin/operator) ──────────────────────────────────────────────────
  router.get('/instances/:id/sessions', { schema: { params }, ...act }, guard((inst) => M.listSessions(ctx, inst.config).then((sessions) => ({ sessions }))));
  router.get('/instances/:id/blocking', { schema: { params }, ...act }, guard((inst) => M.liveBlocking(ctx, inst.config, { redact: false })));
  router.get('/instances/:id/databases', { schema: { params }, ...act }, guard((inst) => M.listDatabases(ctx, inst.config).then((databases) => ({ databases }))));
  router.get('/instances/:id/databases/:db/schemas', { schema: { params: dbParams }, ...act },
    guard((inst, req) => M.listSchemas(ctx, inst.config, readDb(req.params.db)).then((schemas) => ({ schemas }))));
  router.get('/instances/:id/databases/:db/schemas/:schema', { schema: { params: schemaParams }, ...act },
    guard((inst, req) => M.listSchemaObjects(ctx, inst.config, readDb(req.params.db), req.params.schema)));
  router.get('/instances/:id/databases/:db/schemas/:schema/tables/:table', { schema: { params: tableParams }, ...act },
    guard((inst, req) => M.describeTable(ctx, inst.config, readDb(req.params.db), req.params.schema, req.params.table)));
  router.get('/instances/:id/databases/:db/schemas/:schema/tables/:table/preview', {
    schema: { params: tableParams, querystring: { type: 'object', properties: { page: { type: 'integer', minimum: 0, maximum: 100_000, default: 0 } } } }, ...act,
  }, guard((inst, req) => M.previewTable(ctx, inst.config, readDb(req.params.db), req.params.schema, req.params.table, req.query.page)));
  router.get('/instances/:id/databases/:db/maintenance', { schema: { params: dbParams }, ...act },
    guard((inst, req) => M.maintenanceOverview(ctx, inst.config, readDb(req.params.db))));

  // ── Actions d'administration : audit systématique, confirmation explicite (rejouer le pid) ──
  const pidBody = { type: 'object', required: ['pid', 'confirm'], additionalProperties: false, properties: { pid: { type: 'integer' }, confirm: { anyOf: [{ type: 'integer' }, str(12)] } } };
  router.post('/instances/:id/sessions/cancel', { schema: { params, body: pidBody }, ...act },
    mutate('session.cancel', (inst, req) => M.cancelSession(ctx, inst.config, req.body.pid, req.body.confirm), (req) => String(req.body.pid)));
  router.post('/instances/:id/sessions/terminate', { schema: { params, body: pidBody }, ...act },
    mutate('session.terminate', (inst, req) => M.terminateSession(ctx, inst.config, req.body.pid, req.body.confirm), (req) => String(req.body.pid)));
  const tableBody = { type: 'object', required: ['database', 'schema', 'table'], additionalProperties: false, properties: { database: str(130), schema: str(130), table: str(130) } };
  const tableTarget = (req) => `${req.body.database}.${req.body.schema}.${req.body.table}`;
  router.post('/instances/:id/maintenance/vacuum', { schema: { params, body: tableBody }, ...act },
    mutate('vacuum', (inst, req) => { readDb(req.body.database); return M.vacuumAnalyze(ctx, inst.config, req.body); }, tableTarget));
  router.post('/instances/:id/maintenance/reindex', { schema: { params, body: tableBody }, ...adminOnly },
    mutate('reindex', (inst, req) => { readDb(req.body.database); return M.reindexTable(ctx, inst.config, req.body); }, tableTarget));

  // ── Console SQL ─────────────────────────────────────────────────────────────────────────────
  // allowWriteQueries=false (défaut) : lecture seule garantie par le moteur (BEGIN READ ONLY). Écriture : admin, audité (empreinte, jamais le texte).
  router.post('/instances/:id/query', {
    schema: { params, body: { type: 'object', required: ['sql'], additionalProperties: false, properties: { database: str(130), sql: str(V.MAX_SQL_BYTES) } } }, ...act,
  }, guard(async (inst, req) => {
    const readOnly = isReadOnly(inst);
    if (req.body.database) readDb(req.body.database);
    if (!readOnly) {
      if (roleOf(req) !== 'admin') throw new PgErr('FORBIDDEN');
      try {
        const r = await M.runQuery(ctx, inst.config, { database: req.body.database, sql: req.body.sql, readOnly: false, maxRows: V.MAX_UI_ROWS });
        await audit(ctx, inst, 'query.write', `${req.body.database ?? '-'}#${r.hash}`, 'ok', userOf(req));
        return r;
      } catch (e) { await audit(ctx, inst, 'query.write', req.body.database ?? '-', e.code ?? 'error', userOf(req)); throw e; }
    }
    return M.runQuery(ctx, inst.config, { database: req.body.database, sql: req.body.sql, readOnly: true, maxRows: V.MAX_UI_ROWS });
  }));

  // ── Export logique (pg_dump) : admin, audité ; 501 si le binaire est absent du backend ──
  router.post('/instances/:id/databases/:db/dump', {
    schema: { params: dbParams, body: { type: 'object', additionalProperties: false, properties: { format: { type: 'string', enum: ['plain', 'custom'] } } } }, ...adminOnly,
  }, guard(async (inst, req, reply) => {
    readDb(req.params.db);
    try {
      const d = await startDump(inst.config, { database: req.params.db, format: req.body?.format });
      await audit(ctx, inst, 'dump', `${req.params.db}:${req.body?.format ?? 'plain'}`, 'ok', userOf(req));
      reply.header('content-type', d.mime).header('content-disposition', `attachment; filename="${d.filename}"`).header('cache-control', 'no-store');
      return reply.send(d.stream);
    } catch (e) { await audit(ctx, inst, 'dump', req.params.db, e.code ?? 'error', userOf(req)); throw e; }
  }));

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────
  // admin uniquement : fait contacter un hôte arbitraire au serveur avec des identifiants saisis.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', additionalProperties: false, properties: { instanceId: str(64), host: str(253), port: { type: 'integer', minimum: 1, maximum: 65535 }, defaultDatabase: str(63), username: str(63), password: str(512), sslMode: { type: 'string', enum: ['disable', 'prefer', 'require', 'verify-ca'] } } } },
  }, async (req) => {
    const cfg = { ...req.body };
    if (!cfg.password || cfg.password === MASK) {
      // Le mot de passe stocké n'est réutilisé que si la cible (hôte, port, compte) n'a pas changé.
      if (!cfg.instanceId) return { ok: false, error: 'invalid_input' };
      const stored = await getInstance(cfg.instanceId);
      const s = stored.config ?? {};
      const same = (cfg.host === undefined || cfg.host === s.host) && (cfg.port === undefined || Number(cfg.port) === Number(s.port ?? 5432)) && (cfg.username === undefined || cfg.username === s.username);
      if (!same) return { ok: false, error: 'invalid_input' };
      cfg.host ??= s.host; cfg.port ??= s.port; cfg.username ??= s.username; cfg.defaultDatabase ??= s.defaultDatabase; cfg.sslMode ??= s.sslMode;
      cfg.password = s.password;
    }
    try {
      const t0 = Date.now();
      const info = await run(ctx, cfg, async ({ query }) => ({ server: await query(Q.TEST_CONNECTION), dbs: await query(Q.LIST_DATABASES) }), { timeoutMs: 8000 });
      const row = rowsOf(info.server)[0] ?? {};
      const versionNum = V.num(row.versionNum);
      return {
        ok: true, ms: Date.now() - t0, version: /^PostgreSQL\s+\S+/.exec(String(row.version ?? ''))?.[0] ?? null, versionNum, major: versionNum === null ? null : Math.floor(versionNum / 10000),
        role: row.inRecovery ? 'standby' : 'primary', uptimeSec: V.num(row.uptimeSec), database: row.database ?? null, databases: rowsOf(info.dbs).map((d) => d.name),
      };
    } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });
}
