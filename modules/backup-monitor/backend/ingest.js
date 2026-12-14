// Ingestion universelle (webhook-push) : un collecteur externe (OpenText/Carbonite, Restic, Veeam, cron…) pousse chaque résultat.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { classify } from './rpo.js';
import { stateOf, savePushAsset, saveJobs, loadPushAssets } from './state.js';
import { ASSET_ID, ASSET_TYPES } from './validate.js';

const MASK = '********';
const digest = (s) => createHash('sha256').update(String(s)).digest();
const RATE_MAX = 600; // événements / minute / instance

export const newToken = () => randomBytes(32).toString('base64url');

export const ingestSchema = {
  type: 'object', required: ['assetId', 'status'], additionalProperties: false,
  properties: {
    assetId: { type: 'string', maxLength: 128 }, assetName: { type: 'string', maxLength: 128 },
    assetType: { type: 'string', maxLength: 16 }, status: { type: 'string', enum: ['success', 'warning', 'failed'] },
    sizeBytes: { type: 'number', minimum: 0 }, durationSec: { type: 'number', minimum: 0 },
    errorMessage: { type: 'string', maxLength: 2000 }, timestamp: { type: 'string', maxLength: 40 },
  },
};

/** Vérifie le jeton Bearer en temps constant. Faux si le jeton est absent, masqué ou différent. */
export function tokenOk(cfg, header) {
  const secret = typeof cfg?.apiTokenSecret === 'string' ? cfg.apiTokenSecret : '';
  const m = /^Bearer (\S{1,512})$/.exec(typeof header === 'string' ? header : '');
  return !!(secret && secret !== MASK && m && timingSafeEqual(digest(secret), digest(m[1])));
}

function rateOk(st) {
  const now = Date.now();
  st.ingestAt = st.ingestAt.filter((t) => now - t < 60_000);
  if (st.ingestAt.length >= RATE_MAX) return false;
  st.ingestAt.push(now);
  return true;
}

/** Normalise un payload déjà validé par le schéma ; lève 'invalid_input' sinon. */
export function toRecord(body, now = Date.now()) {
  const assetId = body.assetId.trim();
  if (!ASSET_ID.test(assetId)) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  const t = body.timestamp ? Date.parse(body.timestamp) : now;
  if (!Number.isFinite(t) || t > now + 5 * 60_000 || t < now - 400 * 86_400_000) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  const type = ASSET_TYPES.includes(body.assetType) ? body.assetType : 'other';
  return { assetId, name: (body.assetName ?? assetId).trim().slice(0, 128) || assetId, assetType: type, status: body.status, at: new Date(t).toISOString(), sizeBytes: Number.isFinite(body.sizeBytes) ? body.sizeBytes : null, durationSec: Number.isFinite(body.durationSec) ? body.durationSec : null, error: body.status === 'success' ? null : String(body.errorMessage ?? '').slice(0, 2000) || null };
}

/** Applique un enregistrement : upsert de l'actif (jamais de recul du dernier succès) + job idempotent. */
export async function applyRecord(ctx, instance, rec) {
  const prev = (await loadPushAssets(ctx, instance.id)).find((a) => a.assetId === rec.assetId);
  const ok = rec.status !== 'failed';
  const newer = !prev?.lastRunAt || Date.parse(rec.at) >= Date.parse(prev.lastRunAt);
  const successAt = ok && (!prev?.lastSuccessAt || Date.parse(rec.at) > Date.parse(prev.lastSuccessAt)) ? rec.at : (prev?.lastSuccessAt ?? null);
  const asset = {
    assetId: rec.assetId, name: rec.name, assetType: rec.assetType, source: 'push', store: null,
    restorePoints: (prev?.restorePoints ?? 0) + (ok && rec.at !== prev?.lastSuccessAt ? 1 : 0), sizeBytes: rec.sizeBytes ?? prev?.sizeBytes ?? null,
    lastSuccessAt: successAt, lastRunAt: newer ? rec.at : prev.lastRunAt, lastRunStatus: newer ? (rec.status === 'success' ? 'ok' : rec.status) : prev.lastRunStatus,
    verifyState: 'na', lastVerifyAt: null,
  };
  await savePushAsset(ctx, instance.id, asset);
  const job = { jobId: `${rec.assetId}@${Date.parse(rec.at)}`, kind: 'ingest', status: rec.status === 'success' ? 'ok' : rec.status, source: 'push', store: null, assetId: rec.assetId, startedAt: rec.at, endedAt: rec.at, durationSec: rec.durationSec, sizeBytes: rec.sizeBytes, error: rec.error };
  await saveJobs(ctx, instance.id, [job]);
  const st = stateOf(instance.id);
  st.dirty = true; // le prochain tick réévalue sans attendre pollingIntervalSec
  if (rec.status === 'failed') ctx.events.emit('backup-monitor.job-failed', { jobId: job.jobId, kind: 'ingest', assetId: rec.assetId, entity: { type: 'backup-job', id: String(rec.assetId), name: rec.name ?? rec.assetId }, rawOutput: `kind: ingest\nstatus: failed` }, { instanceId: instance.id, severity: 'warning', persist: true });
  ctx.events.emit('backup-monitor.ingest', { assetId: rec.assetId, status: rec.status }, { instanceId: instance.id, severity: 'info' });
  return { classified: classify(asset, Date.now(), Number(instance.config?.maxBackupAgeHours) || 26).state };
}

export { rateOk };
