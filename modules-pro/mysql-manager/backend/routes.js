import { run, rowsOf, detectEngine } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, audit } from './state.js';
import * as M from './maintenance.js';
import * as V from './validate.js';
import { MyErr } from './validate.js';
import * as Q from './queries.js';
import { startDump } from './dump.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };
const dbParams = { type: 'object', required: ['id', 'db'], properties: { id: str(64), db: str(130) } };
const tableParams = { type: 'object', required: ['id', 'db', 'table'], properties: { id: str(64), db: str(130), table: str(130) } };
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
    try { return await fn(inst, req, reply); } catch (e) { if (e instanceof MyErr || e.code) throw toHttp(e); throw e; }
  };
  const mutate = (name, fn, target) => guard(async (inst, req) => {
    try {
      const r = await fn(inst, req);
      await audit(ctx, inst, name, target(req), 'ok', userOf(req));
      return r;
    } catch (e) { await audit(ctx, inst, name, target(req), e.code ?? 'error', userOf(req)); throw e; }
  });

  // ── Instantané & historique (aucun appel MySQL) ─────────────────────────────────────────────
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
  router.get('/instances/:id/databases/:db/objects', { schema: { params: dbParams }, ...act }, guard((inst, req) => M.listObjects(ctx, inst.config, req.params.db)));
  router.get('/instances/:id/databases/:db/tables/:table', { schema: { params: tableParams }, ...act }, guard((inst, req) => M.describeTable(ctx, inst.config, req.params.db, req.params.table)));
  router.get('/instances/:id/databases/:db/tables/:table/preview', {
    schema: { params: tableParams, querystring: { type: 'object', properties: { page: { type: 'integer', minimum: 0, maximum: 100_000, default: 0 } } } }, ...act,
  }, guard((inst, req) => M.previewTable(ctx, inst.config, req.params.db, req.params.table, req.query.page)));
  router.get('/instances/:id/maintenance', { schema: { params }, ...act }, guard((inst) => M.maintenanceOverview(ctx, inst.config)));

  // ── Actions d'administration : audit systématique, confirmation explicite (rejouer l'identifiant) ──
  const killBody = { type: 'object', required: ['processId', 'confirm'], additionalProperties: false, properties: { processId: { type: 'integer' }, confirm: { anyOf: [{ type: 'integer' }, str(18)] } } };
  router.post('/instances/:id/sessions/cancel', { schema: { params, body: killBody }, ...act },
    mutate('process.kill-query', (inst, req) => M.killProcess(ctx, inst.config, req.body.processId, req.body.confirm, 'query'), (req) => String(req.body.processId)));
  router.post('/instances/:id/sessions/terminate', { schema: { params, body: killBody }, ...act },
    mutate('process.kill-connection', (inst, req) => M.killProcess(ctx, inst.config, req.body.processId, req.body.confirm, 'connection'), (req) => String(req.body.processId)));
  const tableBody = { type: 'object', required: ['database', 'table'], additionalProperties: false, properties: { database: str(130), table: str(130) } };
  const tableTarget = (req) => `${req.body.database}.${req.body.table}`;
  router.post('/instances/:id/maintenance/analyze', { schema: { params, body: tableBody }, ...act },
    mutate('table.analyze', (inst, req) => M.tableMaintenance(ctx, inst.config, { ...req.body, action: 'analyze' }), tableTarget));
  // OPTIMIZE reconstruit la table (InnoDB : recréation + ANALYZE, verrou de métadonnées) : réservé aux administrateurs.
  router.post('/instances/:id/maintenance/optimize', { schema: { params, body: tableBody }, ...adminOnly },
    mutate('table.optimize', (inst, req) => M.tableMaintenance(ctx, inst.config, { ...req.body, action: 'optimize' }), tableTarget));

  // ── Console SQL ─────────────────────────────────────────────────────────────────────────────
  // allowWriteQueries=false (défaut) : lecture seule garantie par le moteur (START TRANSACTION READ ONLY). Écriture : admin, audité (empreinte, jamais le texte).
  router.post('/instances/:id/query', {
    schema: { params, body: { type: 'object', required: ['sql'], additionalProperties: false, properties: { database: str(130), sql: str(V.MAX_SQL_BYTES) } } }, ...act,
  }, guard(async (inst, req) => {
    const readOnly = isReadOnly(inst);
    if (!readOnly) {
      if (roleOf(req) !== 'admin') throw new MyErr('FORBIDDEN');
      try {
        const r = await M.runQuery(ctx, inst.config, { database: req.body.database, sql: req.body.sql, readOnly: false, maxRows: V.MAX_UI_ROWS });
        await audit(ctx, inst, 'query.write', `${req.body.database ?? '-'}#${r.hash}`, 'ok', userOf(req));
        return r;
      } catch (e) { await audit(ctx, inst, 'query.write', req.body.database ?? '-', e.code ?? 'error', userOf(req)); throw e; }
    }
    return M.runQuery(ctx, inst.config, { database: req.body.database, sql: req.body.sql, readOnly: true, maxRows: V.MAX_UI_ROWS });
  }));

  // ── Export logique (mariadb-dump / mysqldump) : admin, audité ; 501 si le binaire est absent du backend ──
  router.post('/instances/:id/databases/:db/dump', { schema: { params: dbParams }, ...adminOnly }, guard(async (inst, req, reply) => {
    try {
      const flavor = stateOf(inst.id).snapshot?.flavor ?? 'mysql';
      const d = await startDump(inst.config, { database: req.params.db, flavor });
      await audit(ctx, inst, 'dump', req.params.db, 'ok', userOf(req));
      reply.header('content-type', d.mime).header('content-disposition', `attachment; filename="${d.filename}"`).header('cache-control', 'no-store');
      return reply.send(d.stream);
    } catch (e) { await audit(ctx, inst, 'dump', req.params.db, e.code ?? 'error', userOf(req)); throw e; }
  }));

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────
  // admin uniquement : fait contacter un hôte arbitraire au serveur avec des identifiants saisis.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', additionalProperties: false, properties: {
      instanceId: str(64), host: str(253), port: { type: 'integer', minimum: 1, maximum: 65535 }, defaultDatabase: str(64), username: str(80), password: str(512),
      sslEnabled: { type: 'boolean' }, ignoreSslErrors: { type: 'boolean' },
    } } },
  }, async (req) => {
    const cfg = { ...req.body };
    if (!cfg.password || cfg.password === MASK) {
      // Le mot de passe stocké n'est réutilisé que si la cible (hôte, port, compte) n'a pas changé.
      if (!cfg.instanceId) return { ok: false, error: 'invalid_input' };
      const stored = await getInstance(cfg.instanceId);
      const s = stored.config ?? {};
      const same = (cfg.host === undefined || cfg.host === s.host) && (cfg.port === undefined || Number(cfg.port) === Number(s.port ?? 3306)) && (cfg.username === undefined || cfg.username === s.username);
      if (!same) return { ok: false, error: 'invalid_input' };
      cfg.host ??= s.host; cfg.port ??= s.port; cfg.username ??= s.username; cfg.defaultDatabase ??= s.defaultDatabase; cfg.sslEnabled ??= s.sslEnabled; cfg.ignoreSslErrors ??= s.ignoreSslErrors;
      cfg.password = s.password;
    }
    try {
      const t0 = Date.now();
      const info = await run(ctx, cfg, async ({ query }) => ({ server: await query(Q.TEST_CONNECTION), up: await query(Q.UPTIME), dbs: await query(Q.SCHEMA_NAMES) }), { timeoutMs: 8000 });
      const row = rowsOf(info.server)[0] ?? {};
      const engine = detectEngine(row);
      return {
        ok: true, ms: Date.now() - t0, flavor: engine.flavor, engine: engine.label, version: engine.versionNumber, versionLabel: engine.version, hostname: row.hostname ?? null,
        readOnly: Number(row.readOnly) === 1, uptimeSec: V.num(rowsOf(info.up)[0]?.Value), databases: rowsOf(info.dbs).map((d) => d.name),
      };
    } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });
}
