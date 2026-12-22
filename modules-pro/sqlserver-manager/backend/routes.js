import { run, rowsOf } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, audit } from './state.js';
import * as M from './maintenance.js';
import * as V from './validate.js';
import { SqlErr } from './validate.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };
const dbParams = { type: 'object', required: ['id', 'db'], properties: { id: str(64), db: str(130) } };
const STATUS = { invalid_input: 400, invalid_target: 400, INVALID_TARGET: 400, read_only: 403, FORBIDDEN: 403, NOT_FOUND: 404, conflict: 409, DB_UNAVAILABLE: 409 };

function toHttp(e) {
  const code = e.code ?? 'error';
  return Object.assign(new Error(code), { statusCode: STATUS[code] ?? 502 });
}

/** Garde unique des écritures : tout sauf `readOnlyMode === false` est traité comme lecture seule. */
export function assertWritable(inst) {
  if (inst.config?.readOnlyMode !== false) throw new SqlErr('read_only');
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  const roleOf = (req) => req.currentUser?.role;
  const guard = (fn) => async (req, reply) => {
    const inst = await getInstance(req.params.id); // 404 si l'instance n'appartient pas au module
    try { return await fn(inst, req, reply); } catch (e) { if (e instanceof SqlErr || e.code) throw toHttp(e); throw e; }
  };
  const readDb = (req, name) => { if (!V.canReadDb(V.checkDbName(name), roleOf(req))) throw new SqlErr('FORBIDDEN'); return name; };
  const mutate = (name, fn, target) => guard(async (inst, req) => {
    assertWritable(inst);
    try {
      const r = await fn(inst, req);
      await audit(ctx, inst, name, target(req), 'ok', userOf(req));
      return r;
    } catch (e) { await audit(ctx, inst, name, target(req), e.code ?? 'error', userOf(req)); throw e; }
  });

  // ── Instantané & historique (aucun appel SQL Server) ────────────────────────────────────────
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
    const r = await collect(inst, ctx, { force: true, forceSlow: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });

  // ── Lectures à la demande (admin/operator) ──────────────────────────────────────────────────
  router.get('/instances/:id/databases/:db/fragmentation', {
    schema: { params: dbParams, querystring: { type: 'object', properties: { minPct: { type: 'number', minimum: 0, maximum: 100, default: 10 }, minPages: { type: 'integer', minimum: 0, maximum: 10_000_000, default: 100 }, limit: { type: 'integer', minimum: 1, maximum: 500, default: 200 } } } }, ...act,
  }, guard((inst, req) => M.listFragmentation(ctx, inst.config, readDb(req, req.params.db), req.query).then((indexes) => ({ indexes }))));
  router.get('/instances/:id/databases/:db/missing-indexes', { schema: { params: dbParams }, ...act },
    guard((inst, req) => M.listMissingIndexes(ctx, inst.config, readDb(req, req.params.db)).then((indexes) => ({ indexes }))));
  router.get('/instances/:id/sessions', { schema: { params }, ...act }, guard((inst) => M.listSessions(ctx, inst.config).then((sessions) => ({ sessions }))));
  router.get('/instances/:id/blocking', { schema: { params }, ...act }, guard((inst) => M.liveBlocking(ctx, inst.config, { redact: false })));
  router.get('/instances/:id/jobs', { schema: { params }, ...act }, guard((inst) => M.listJobs(ctx, inst.config).then((jobs) => ({ jobs }))));
  router.get('/instances/:id/jobs/:jobId/history', { schema: { params: { type: 'object', required: ['id', 'jobId'], properties: { id: str(64), jobId: str(40) } } }, ...act },
    guard((inst, req) => M.jobHistory(ctx, inst.config, req.params.jobId).then((history) => ({ history }))));

  // ── Écritures : readOnlyMode vérifié par assertWritable, audit systématique ─────────────────
  router.post('/instances/:id/databases/:db/indexes/maintenance', {
    schema: { params: dbParams, body: { type: 'object', required: ['schema', 'table', 'action'], additionalProperties: false, properties: { schema: str(128), table: str(128), index: { anyOf: [str(128), { type: 'null' }] }, action: { type: 'string', enum: ['reorganize', 'rebuild'] }, online: { type: 'boolean' } } } }, ...act,
  }, mutate('index.maintenance', (inst, req) => M.maintainIndex(ctx, inst.config, { database: req.params.db, ...req.body }),
    (req) => `${req.params.db}.${req.body.schema}.${req.body.table}:${req.body.index || 'ALL'}:${req.body.action}`));
  router.post('/instances/:id/sessions/kill', {
    schema: { params, body: { type: 'object', required: ['spid', 'confirm'], additionalProperties: false, properties: { spid: { type: 'integer' }, confirm: { anyOf: [{ type: 'integer' }, str(10)] } } } }, ...act,
  }, mutate('session.kill', (inst, req) => M.killSession(ctx, inst.config, req.body.spid, req.body.confirm), (req) => String(req.body.spid)));
  router.post('/instances/:id/jobs/start', {
    schema: { params, body: { type: 'object', required: ['jobId'], additionalProperties: false, properties: { jobId: str(40) } } }, ...act,
  }, mutate('job.start', (inst, req) => M.startJob(ctx, inst.config, req.body.jobId), (req) => String(req.body.jobId)));

  // ── Console T-SQL ───────────────────────────────────────────────────────────────────────────
  // Lecture seule (défaut) : SELECT/WITH uniquement, rollback, lignes plafonnées. Lecture-écriture : admin, audité (empreinte, jamais le texte).
  router.post('/instances/:id/query', {
    schema: { params, body: { type: 'object', required: ['sql'], additionalProperties: false, properties: { database: str(130), sql: str(V.MAX_SQL_BYTES) } } }, ...act,
  }, guard(async (inst, req) => {
    const readOnly = inst.config?.readOnlyMode !== false;
    if (req.body.database) readDb(req, req.body.database);
    if (!readOnly) {
      if (roleOf(req) !== 'admin') throw new SqlErr('FORBIDDEN');
      try {
        const r = await M.runQuery(ctx, inst.config, { database: req.body.database, sql: req.body.sql, readOnly: false, maxRows: V.MAX_UI_ROWS });
        await audit(ctx, inst, 'query.write', `${req.body.database ?? '-'}#${r.hash}`, 'ok', userOf(req));
        return r;
      } catch (e) { await audit(ctx, inst, 'query.write', req.body.database ?? '-', e.code ?? 'error', userOf(req)); throw e; }
    }
    return M.runQuery(ctx, inst.config, { database: req.body.database, sql: req.body.sql, readOnly: true, maxRows: V.MAX_UI_ROWS });
  }));

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────
  // admin uniquement : fait contacter un hôte arbitraire au serveur avec des identifiants saisis.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', additionalProperties: false, properties: { instanceId: str(64), host: str(253), port: { type: 'integer', minimum: 1, maximum: 65535 }, sqlInstance: str(64), username: str(128), password: str(512), encrypt: { type: 'boolean' }, trustServerCertificate: { type: 'boolean' } } } },
  }, async (req) => {
    const cfg = { ...req.body };
    if ((!cfg.password || cfg.password === MASK) && cfg.instanceId) {
      // Le mot de passe stocké n'est réutilisé que si la cible (hôte, port, instance SQL, compte) n'a pas changé.
      const stored = await getInstance(cfg.instanceId);
      const s = stored.config ?? {};
      const same = (cfg.host === undefined || cfg.host === s.host) && (cfg.port === undefined || Number(cfg.port) === Number(s.port ?? 1433))
        && (cfg.sqlInstance === undefined || cfg.sqlInstance === (s.sqlInstance ?? '')) && (!cfg.username || cfg.username === s.username);
      if (!same) return { ok: false, error: 'invalid_input' };
      cfg.host ??= s.host; cfg.port ??= s.port; cfg.sqlInstance ??= s.sqlInstance;
      cfg.password = s.password;
      cfg.username ||= s.username;
    }
    try {
      const t0 = Date.now();
      const r = await run(ctx, cfg, ({ query }) => query("SELECT @@VERSION AS version, CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) AS edition, CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(64)) AS productVersion"), { timeoutMs: 8000 });
      const row = rowsOf(r)[0] ?? {};
      return { ok: true, ms: Date.now() - t0, version: String(row.version ?? '').split('\n')[0].trim() || null, edition: row.edition ?? null, productVersion: row.productVersion ?? null };
    } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });
}
