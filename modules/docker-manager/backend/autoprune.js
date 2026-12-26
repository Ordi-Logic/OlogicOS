// Épuration automatique des images : réglage par instance (collection `autoprune`, sans TTL), désactivé par défaut,
// déclenché au fil du job de collecte. Seules les IMAGES sont concernées, jamais les volumes ni les réseaux.
import * as A from './actions.js';
import { isDeploying } from './deployer.js';
import { DmError } from './validate.js';
import { audit, stateOf } from './state.js';

export const MODES = ['off', 'dangling', 'unused'];
const DEFAULTS = { mode: 'off', intervalHours: 24, minAgeDays: 7 };
const H = 3_600_000;
const running = new Set();

const col = (ctx, id) => { try { return ctx.db?.forInstance(id).collection('autoprune') ?? null; } catch { return null; } };
/** Empreinte de l'hôte : un réglage ne suit pas l'instance vers une autre machine. */
const targetOf = (c = {}) => `${c.connectionType ?? 'ssh'}|${c.host ?? ''}|${c.port ?? ''}|${c.socketPath ?? ''}`;

const viewOf = (inst, doc) => ({
  mode: doc?.mode ?? DEFAULTS.mode, intervalHours: doc?.intervalHours ?? DEFAULTS.intervalHours, minAgeDays: doc?.minAgeDays ?? DEFAULTS.minAgeDays,
  lastRunAt: doc?.lastRunAt ?? null, lastResult: doc?.lastResult ?? null,
  targetChanged: !!doc && doc.mode !== 'off' && doc.target !== targetOf(inst.config),
});

export async function getPolicy(ctx, inst) {
  return viewOf(inst, await col(ctx, inst.id)?.findOne({ key: 'config' }));
}

export async function savePolicy(ctx, inst, { mode, intervalHours, minAgeDays }, now = Date.now()) {
  const c = col(ctx, inst.id);
  if (!c) throw new DmError('UNAVAILABLE');
  // `since` : la première exécution a lieu une période APRÈS l'enregistrement, jamais immédiatement.
  await c.updateOne({ key: 'config' }, { $set: { mode, intervalHours, minAgeDays, target: targetOf(inst.config), since: new Date(now).toISOString() } }, { upsert: true });
  return getPolicy(ctx, inst);
}

/** Exécute l'épuration si elle est due. Retourne true si une tentative a eu lieu. */
export async function runDueAutoPrune(ctx, inst, { now = Date.now() } = {}) {
  if (running.has(inst.id)) return false;
  running.add(inst.id);
  try {
    const c = col(ctx, inst.id);
    const doc = await c?.findOne({ key: 'config' });
    if (!doc || !['dangling', 'unused'].includes(doc.mode) || doc.target !== targetOf(inst.config)) return false;
    const from = Math.max(Date.parse(doc.since) || 0, Date.parse(doc.lastRunAt) || 0);
    if (now - from < doc.intervalHours * H) return false;
    // Reportée (sans consommer la période) : hôte injoignable, ou déploiement en cours (image tirée, conteneur pas encore créé).
    const status = stateOf(inst.id).snapshot?.status;
    if (!status || status === 'down' || isDeploying(inst.id)) return false;

    const lastRunAt = new Date(now).toISOString();
    await c.updateOne({ key: 'config' }, { $set: { lastRunAt, lastResult: null } }); // avant l'appel : un échec attend la période suivante
    const all = doc.mode === 'unused';
    const target = all ? 'all' : 'dangling';
    let lastResult;
    try {
      const r = await A.prune(ctx, inst, 'images', { all, olderThanHours: doc.minAgeDays * 24 });
      lastResult = { ok: true, deleted: r.deleted, reclaimedBytes: r.reclaimedBytes };
      ctx.events.emit('docker-manager.prune-done', { kind: 'images', deleted: r.deleted, reclaimedBytes: r.reclaimedBytes, auto: true }, { instanceId: inst.id, severity: 'info', persist: true });
    } catch (e) {
      lastResult = { ok: false, code: e.code ?? 'error' };
      ctx.events.emit('docker-manager.prune-failed', { kind: 'images', reason: lastResult.code }, { instanceId: inst.id, severity: 'warning', persist: true });
    }
    await c.updateOne({ key: 'config' }, { $set: { lastResult } });
    await audit(ctx, inst, 'prune.images', target, lastResult.ok ? 'ok' : lastResult.code, 'auto');
    return true;
  } finally { running.delete(inst.id); }
}
