// ctx.instance est résolu et autorisé par le cœur (secret déchiffré, jamais renvoyé).
// Les erreurs exposées sont des codes : aucun secret ni message d'erreur distant dans les réponses.
import { createClient } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadJobs, audit } from './state.js';
import * as A from './actions.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const cut = (s, n = 500) => (typeof s === 'string' ? s.slice(0, n) : null);

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { signal: ctx.signal, force: true });
  return (await loadLatest(ctx, ctx.instance.id)) ?? null;
}
const brief = (a) => ({ assetId: a.assetId, name: a.name, type: a.assetType, state: a.state, reason: a.reason, lastSuccessAt: a.lastSuccessAt, rpoAgeH: a.rpoAgeH, verifyState: a.verifyState });

export const getComplianceSummary = (args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  const limit = Math.min(Number(args.limit) || 50, 200);
  const bad = (s?.assets ?? []).filter((a) => a.state === 'failed' || a.state === 'stale');
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, status: s?.status ?? 'unknown', maxBackupAgeHours: s?.maxBackupAgeHours ?? null, summary: s?.summary ?? null,
    nonCompliant: bad.slice(0, limit).map(brief), truncated: bad.length > limit,
    datastores: (s?.datastores ?? []).map((d) => ({ store: d.store, usedPct: d.usedPct, availB: d.availB, totalB: d.totalB, dedupFactor: d.dedupFactor, alert: d.alert })),
  };
});

export const checkAssetStatus = (args, ctx) => guard(async () => {
  const q = String(args.assetQuery ?? '').trim().toLowerCase();
  if (!q || q.length > 100) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  const assets = (await fresh(ctx))?.assets ?? [];
  const exact = assets.filter((a) => a.assetId.toLowerCase() === q || a.assetId.toLowerCase().endsWith(`/${q}`) || a.name.toLowerCase() === q);
  const hits = exact.length ? exact : assets.filter((a) => a.name.toLowerCase().includes(q) || a.assetId.toLowerCase().includes(q));
  return {
    instanceId: ctx.instance.id, query: args.assetQuery, matches: hits.length,
    assets: hits.slice(0, 10).map((a) => ({ ...brief(a), lastRunAt: a.lastRunAt, lastRunStatus: a.lastRunStatus, restorePoints: a.restorePoints, sizeBytes: a.sizeBytes, store: a.store ?? null, lastVerifyAt: a.lastVerifyAt })),
  };
});

export const listRecentFailures = (args, ctx) => guard(async () => {
  const days = Math.min(Math.max(Number(args.days) || 7, 1), 30);
  const limit = Math.min(Number(args.limit) || 30, 100);
  const since = Date.now() - days * 86_400_000;
  let rows = await loadJobs(ctx, ctx.instance.id, { status: 'failed', sinceMs: since, limit });
  if (!rows) rows = ((await fresh(ctx))?.jobs ?? []).filter((j) => j.status === 'failed' && Date.parse(j.startedAt ?? 0) >= since).slice(0, limit);
  return { instanceId: ctx.instance.id, days, failures: rows.map((j) => ({ jobId: j.jobId, kind: j.kind, assetId: j.assetId ?? null, store: j.store ?? null, startedAt: j.startedAt, durationSec: j.durationSec ?? null, error: cut(j.error) })) };
});

export const triggerVerification = (args, ctx) => guard(async () => {
  const target = `${args.store}${args.backupType ? `:${args.backupType}/${args.backupId}` : ''}`;
  try {
    const r = await A.pbsVerify(createClient(ctx.instance.config, ctx, { signal: ctx.signal }), ctx.instance.config, args);
    await audit(ctx, ctx.instance, 'mcp.verify', target, 'ok');
    return { instanceId: ctx.instance.id, ...r };
  } catch (e) { await audit(ctx, ctx.instance, 'mcp.verify', target, e.code ?? 'error'); throw e; }
});
