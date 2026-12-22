// ctx.instance est résolu et autorisé par le cœur (secret déchiffré, jamais renvoyé).
// Les erreurs exposées sont des codes : aucun secret dans les messages. Seul outil mutant : kill_operation (destructive, refusé tant que readOnlyMode n'est pas explicitement false).
import { run, MongoErr } from './client.js';
import { assertWritable } from './routes.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, audit } from './state.js';
import * as A from './admin.js';
import * as V from './validate.js';
import { prepare, execute } from './query.js';
import { runBackup } from './backup.js';
import { backupJobs, summary } from './backupJobs.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const denied = (name) => { if (V.SYSTEM_DBS.has(name)) throw Object.assign(new Error('FORBIDDEN'), { code: 'FORBIDDEN' }); return name; };

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { force: true });
  return loadLatest(ctx, ctx.instance.id);
}

export const getServerHealth = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  if (!s) return { instanceId: ctx.instance.id, status: 'unknown' };
  const { databases, slowOps, ...rest } = s;
  return { instanceId: ctx.instance.id, name: ctx.instance.name, readOnlyMode: ctx.instance.config?.readOnlyMode !== false, ...rest, databaseCount: databases?.length ?? 0, slowOpCount: slowOps?.length ?? 0 };
});

export const listDatabasesAndCollections = (args, ctx) => guard(() => {
  const limit = Math.min(Number(args.limit) || 100, 200);
  return run(ctx, ctx.instance.config, async (db) => {
    const names = args.database ? [V.checkDbName(args.database)] : (await A.listDatabases(db)).map((d) => d.name);
    const databases = [];
    for (const name of names.filter((n) => !V.SYSTEM_DBS.has(n)).slice(0, 50)) {
      const cols = (await A.listCollections(db, name)).slice(0, limit);
      databases.push({ name, collections: cols.map(({ name: n, type, count, sizeB, indexes }) => ({ name: n, type, documents: count, sizeB, indexes })) });
    }
    return { instanceId: ctx.instance.id, databases };
  });
});

export const analyzeSlowQueries = (args, ctx) => guard(async () => {
  const cfg = ctx.instance.config;
  const thresholdMs = Math.min(Number(args.thresholdMs) || (Number(cfg.slowOpSec) || 2) * 1000, 600_000);
  const database = args.database ? denied(V.checkDbName(args.database)) : null;
  return run(ctx, cfg, async (db) => {
    const ops = (await A.currentOps(db, { minSecs: 0 })).filter((o) => !database || o.ns.startsWith(`${database}.`));
    const flagged = ops.filter((o) => o.secs * 1000 >= thresholdMs || o.waiting || /COLLSCAN/.test(o.planSummary ?? ''))
      .map((o) => ({ ...o, issues: [o.secs * 1000 >= thresholdMs && 'long', o.waiting && 'waiting-for-lock', /COLLSCAN/.test(o.planSummary ?? '') && 'collscan'].filter(Boolean) }));
    const profile = database ? await A.slowProfile(db, database, thresholdMs) : [];
    return { instanceId: ctx.instance.id, thresholdMs, activeOps: ops.length, flagged, profile: profile.map((p) => ({ ...p, issues: /COLLSCAN/.test(p.planSummary ?? '') ? ['collscan'] : [] })) };
  });
});

export const runReadonlyQuery = (args, ctx) => guard(async () => {
  denied(V.checkDbName(args.database));
  const q = prepare({ database: args.database, collection: args.collection, mode: 'find', filter: args.filter, projection: args.projection, sort: args.sort, limit: args.limit }, { maxLimit: V.MAX_MCP_LIMIT, defaultLimit: V.MAX_MCP_LIMIT });
  const r = await execute(ctx, ctx.instance.config, q, { explain: args.explain === true });
  return { instanceId: ctx.instance.id, database: q.database, collection: q.collection, ...r };
});

const OPS = ['insert_one', 'insert_many', 'update_one', 'update_many', 'delete_one', 'delete_many'];
const MAX_DOCS = 100;
const badInput = () => Object.assign(new Error('invalid_input'), { code: 'invalid_input' });

/** Écriture (insert/update/delete) : exige readOnlyMode=false ET confirm=true ; filtre non vide pour update/delete ; audité (sans contenu). */
export const runWriteOperation = (args, ctx) => guard(async () => {
  assertWritable(ctx.instance);
  if (args.confirm !== true) throw Object.assign(new Error('CONFIRM_REQUIRED'), { code: 'CONFIRM_REQUIRED' });
  const op = args.operation;
  if (!OPS.includes(op)) throw badInput();
  const database = denied(V.checkDbName(args.database));
  const collection = V.checkCollName(args.collection);
  const target = `${database}.${collection}:${op}`;
  try {
    let r;
    if (op === 'insert_one' || op === 'insert_many') {
      const docs = op === 'insert_one' ? [V.parseJson(args.document)] : V.parseJson(args.documents, { allow: 'array' });
      if (!docs.length || docs.length > MAX_DOCS || docs.some((d) => d === null || typeof d !== 'object' || Array.isArray(d))) throw badInput();
      r = await run(ctx, ctx.instance.config, async (db) => {
        const res = await db.collection(collection).insertMany(docs);
        return { insertedCount: res.insertedCount };
      }, { db: database });
    } else {
      const filter = V.optObject(args.filter);
      if (!Object.keys(filter).length) throw badInput(); // jamais de mise à jour/suppression sans filtre
      if (op.startsWith('update')) {
        const update = V.parseJson(args.update);
        const keys = Object.keys(update);
        if (!keys.length || keys.some((k) => !k.startsWith('$'))) throw badInput(); // opérateurs de mise à jour uniquement, pas de remplacement
        r = await run(ctx, ctx.instance.config, async (db) => {
          const c = db.collection(collection);
          const res = op === 'update_one' ? await c.updateOne(filter, update) : await c.updateMany(filter, update);
          return { matchedCount: res.matchedCount, modifiedCount: res.modifiedCount };
        }, { db: database });
      } else {
        r = await run(ctx, ctx.instance.config, async (db) => {
          const c = db.collection(collection);
          const res = op === 'delete_one' ? await c.deleteOne(filter) : await c.deleteMany(filter);
          return { deletedCount: res.deletedCount };
        }, { db: database });
      }
    }
    await audit(ctx, ctx.instance, 'write', target, 'ok', 'mcp');
    return { instanceId: ctx.instance.id, database, collection, operation: op, ...r };
  } catch (e) { await audit(ctx, ctx.instance, 'write', target, e.code ?? 'error', 'mcp'); throw e; }
});

/** L'opération doit être en cours, visible dans currentOp, et viser une base utilisateur (jamais admin/local/config ni un thread interne). */
export const killOperation = (args, ctx) => guard(async () => {
  const target = String(args.opid);
  try {
    assertWritable(ctx.instance);
    const opid = V.checkOpid(args.opid);
    const r = await run(ctx, ctx.instance.config, async (db) => {
      const op = (await A.currentOps(db)).find((o) => String(o.opid) === String(opid));
      if (!op) throw new MongoErr('NOT_FOUND');
      const database = op.ns.split('.')[0];
      if (!database || V.SYSTEM_DBS.has(database)) throw new MongoErr('FORBIDDEN');
      return { ...(await A.killOp(db, op.opid)), ns: op.ns, op: op.op, secs: op.secs };
    });
    await audit(ctx, ctx.instance, 'mcp.op.kill', target, 'ok');
    return { instanceId: ctx.instance.id, ...r };
  } catch (e) { await audit(ctx, ctx.instance, 'mcp.op.kill', target, e.code ?? 'error'); throw e; }
});

// Sauvegarde asynchrone : renvoie le résultat si elle se termine en moins de WAIT_MS, sinon un `backupId` à suivre via get_backup_status.
export const backupDatabase = (args, ctx) => guard(async () => {
  const database = denied(V.checkDbName(args.database));
  const instance = ctx.instance;
  if (!(args.storage ?? instance.config?.backupStorage)) throw new MongoErr('NO_STORAGE');
  const caller = { role: ctx.principal?.role ?? null, ai: true }; // droits effectifs du dépôt appliqués par ctx.storage
  const { view, done } = backupJobs.start(ctx, {
    instanceId: instance.id, database,
    run: (jctx) => runBackup(jctx, instance, { ...args, database }, caller),
    onDone: (v) => audit(ctx, instance, 'backup', `${database}:${v.storage ?? '-'}`, v.status === 'done' ? 'ok' : v.error, 'mcp'),
  });
  return { instanceId: instance.id, ...summary(await backupJobs.waitFor(view.id, done)) };
});

export const getBackupStatus = (args, ctx) => guard(async () => {
  const instanceId = ctx.instance.id;
  if (args.backupId) {
    const v = await backupJobs.get(ctx, instanceId, String(args.backupId));
    if (!v) throw new MongoErr('NOT_FOUND');
    return { instanceId, ...summary(v) };
  }
  return { instanceId, backups: (await backupJobs.list(ctx, instanceId)).map(summary) };
});

// Services internes de report-builder (déclarés `internal` : jamais exposés à /mcp ni au Co-Pilote).
export { reportExtract, reportIntrospect } from './report.js';
