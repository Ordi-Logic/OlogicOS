import { run, rowsOf } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, audit } from './state.js';
import * as O from './ops.js';
import * as V from './validate.js';
import { OraErr } from './validate.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };
const STATUS = { invalid_input: 400, invalid_target: 400, INVALID_TARGET: 400, read_only: 403, FORBIDDEN: 403, PERMISSION: 403, NOT_FOUND: 404, conflict: 409, INVALID_OBJECT: 409 };

function toHttp(e) {
  const code = e.code ?? 'error';
  return Object.assign(new Error(code), { statusCode: STATUS[code] ?? 502 });
}

/** Garde unique des écritures : tout sauf `readOnlyMode === false` est traité comme lecture seule. */
export function assertWritable(inst) {
  if (inst.config?.readOnlyMode !== false) throw new OraErr('read_only');
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  const roleOf = (req) => req.currentUser?.role;
  const guard = (fn) => async (req, reply) => {
    const inst = await getInstance(req.params.id); // 404 si l'instance n'appartient pas au module
    try { return await fn(inst, req, reply); } catch (e) { if (e instanceof OraErr || e.code) throw toHttp(e); throw e; }
  };
  const mutate = (name, fn, target) => guard(async (inst, req) => {
    assertWritable(inst);
    try {
      const r = await fn(inst, req);
      await audit(ctx, inst, name, target(req), 'ok', userOf(req));
      return r;
    } catch (e) { await audit(ctx, inst, name, target(req), e.code ?? 'error', userOf(req)); throw e; }
  });

  // ── Instantané & historique (aucun appel Oracle) ────────────────────────────────────────────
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

  // ── Lectures à la demande (admin/operator) ──────────────────────────────────────────────────
  router.get('/instances/:id/sessions', { schema: { params }, ...act }, guard((inst) => O.listSessions(ctx, inst.config).then((sessions) => ({ sessions }))));
  router.get('/instances/:id/blocking', { schema: { params }, ...act }, guard((inst) => O.liveBlocking(ctx, inst.config, { redact: false })));
  router.get('/instances/:id/top-sql', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 } } } }, ...act },
    guard((inst, req) => O.topSql(ctx, inst.config, { limit: req.query.limit }).then((statements) => ({ statements }))));

  // ── Écritures : readOnlyMode vérifié par assertWritable, audit systématique ─────────────────
  router.post('/instances/:id/sessions/kill', {
    schema: { params, body: { type: 'object', required: ['sid', 'confirm'], additionalProperties: false, properties: { sid: { type: 'integer' }, confirm: { anyOf: [{ type: 'integer' }, str(10)] } } } }, ...act,
  }, mutate('session.kill', (inst, req) => O.killSession(ctx, inst.config, req.body.sid, req.body.confirm), (req) => String(req.body.sid)));

  // ── Console SQL ─────────────────────────────────────────────────────────────────────────────
  // Lecture seule (défaut) : SELECT/WITH uniquement, transaction READ ONLY, lignes plafonnées. Lecture-écriture : admin, audité (empreinte, jamais le texte).
  router.post('/instances/:id/query', {
    schema: { params, body: { type: 'object', required: ['sql'], additionalProperties: false, properties: { sql: str(V.MAX_SQL_BYTES) } } }, ...act,
  }, guard(async (inst, req) => {
    const readOnly = inst.config?.readOnlyMode !== false;
    if (!readOnly) {
      if (roleOf(req) !== 'admin') throw new OraErr('FORBIDDEN');
      try {
        const r = await O.runQuery(ctx, inst.config, { sql: req.body.sql, readOnly: false, maxRows: V.MAX_UI_ROWS });
        await audit(ctx, inst, 'query.write', `#${r.hash}`, 'ok', userOf(req));
        return r;
      } catch (e) { await audit(ctx, inst, 'query.write', '-', e.code ?? 'error', userOf(req)); throw e; }
    }
    return O.runQuery(ctx, inst.config, { sql: req.body.sql, readOnly: true, maxRows: V.MAX_UI_ROWS });
  }));

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────
  // admin uniquement : fait contacter un hôte arbitraire au serveur avec des identifiants saisis.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', additionalProperties: false, properties: { instanceId: str(64), host: str(253), port: { type: 'integer', minimum: 1, maximum: 65535 }, serviceName: str(128), sid: str(128), username: str(128), password: str(512), tls: { type: 'boolean' } } } },
  }, async (req) => {
    const cfg = { ...req.body };
    if ((!cfg.password || cfg.password === MASK) && cfg.instanceId) {
      // Le mot de passe stocké n'est réutilisé que si la cible (hôte, port, service, compte) n'a pas changé.
      const stored = await getInstance(cfg.instanceId);
      const s = stored.config ?? {};
      const same = (cfg.host === undefined || cfg.host === s.host) && (cfg.port === undefined || Number(cfg.port) === Number(s.port ?? 1521))
        && (cfg.serviceName === undefined || cfg.serviceName === (s.serviceName ?? '')) && (cfg.sid === undefined || cfg.sid === (s.sid ?? '')) && (!cfg.username || cfg.username === s.username);
      if (!same) return { ok: false, error: 'invalid_input' };
      cfg.host ??= s.host; cfg.port ??= s.port; cfg.serviceName ??= s.serviceName; cfg.sid ??= s.sid; cfg.tls ??= s.tls;
      cfg.password = s.password;
      cfg.username ||= s.username;
    }
    try {
      const t0 = Date.now();
      const r = await run(ctx, cfg, ({ query }) => query("SELECT banner AS BANNER, (SELECT version FROM v$instance) AS VERSION FROM v$version WHERE ROWNUM = 1"), { timeoutMs: 8000 })
        .catch(() => run(ctx, cfg, ({ query }) => query('SELECT 1 AS OK FROM DUAL'), { timeoutMs: 8000 }));
      const row = rowsOf(r)[0] ?? {};
      return { ok: true, ms: Date.now() - t0, banner: row.BANNER ?? null, version: row.VERSION ?? null };
    } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });
}
