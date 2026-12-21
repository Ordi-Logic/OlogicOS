// Opérations partagées par les routes REST et les outils MCP : mises à jour, sauvegardes, système, automations.
// Validation et audit au même endroit ; erreurs = codes seulement.
import * as A from './actions.js';
import { audit, runService } from './state.js';
import { isEntityId } from './filter.js';
import { listUpdates, updateView } from './updates.js';

const fail = (code) => Object.assign(new Error(code), { code });

function needLive(s) { if (!s) throw fail('NOT_CONNECTED'); if (!s.live) throw fail('NOT_CONNECTED'); return s; }

/** Entité `update.*` suivie, sinon NOT_FOUND / invalid_input. */
function updateEntity(s, entityId) {
  if (!isEntityId(entityId) || !entityId.startsWith('update.')) throw fail('invalid_input');
  const e = s.cache.get(entityId);
  if (!e) throw fail('NOT_FOUND');
  return e;
}

export function getUpdates(s, { all = false } = {}) {
  if (!s) return { updates: [], count: 0 };
  const updates = listUpdates(s.cache, { onlyAvailable: !all });
  return { updates, count: updates.filter((u) => u.available).length };
}

/** `backup` : défaut true quand l'entité le supporte ; ignoré (false) sinon. */
export async function installUpdate(ctx, inst, s, { entityId, backup, version }, { userId, prefix = '' } = {}) {
  needLive(s);
  const u = updateView(updateEntity(s, entityId));
  if (!u.available) throw fail('NOT_FOUND');
  if (!u.canInstall) throw fail('UNSUPPORTED');
  if (u.inProgress) throw fail('BUSY');
  const useBackup = u.supportsBackup && backup !== false;
  const data = { ...(u.supportsBackup ? { backup: useBackup } : {}), ...(version ? { version } : {}) };
  const call = A.validateCall({ domain: 'update', service: 'install', entityId, data }, s.cache);
  await runService(ctx, inst, s, call, { userId, prefix, acceptTimeout: true });
  return { ok: true, started: true, entityId, backup: useBackup, installed: u.installed, target: u.latest };
}

export async function skipUpdate(ctx, inst, s, { entityId, clear = false }, { userId, prefix = '' } = {}) {
  needLive(s);
  updateEntity(s, entityId);
  const call = A.validateCall({ domain: 'update', service: clear ? 'clear_skipped' : 'skip', entityId }, s.cache);
  await runService(ctx, inst, s, call, { userId, prefix });
  return { ok: true, entityId, skipped: !clear };
}

const unsupported = (e) => (e.code === 'SERVICE_FAILED' ? fail('UNSUPPORTED') : e);

export async function listBackups(s) {
  needLive(s);
  let r;
  try { r = await s.command('backup/info'); } catch (e) { throw unsupported(e); }
  const rows = Array.isArray(r?.backups) ? r.backups : [];
  const backups = rows.slice(0, 100).map((b) => ({
    id: String(b.backup_id ?? b.slug ?? '').slice(0, 64),
    name: String(b.name ?? '').slice(0, 120),
    date: typeof b.date === 'string' ? b.date.slice(0, 40) : null,
    size: Number.isFinite(Number(b.size)) ? Number(b.size) : null,
    protected: b.protected === true,
  })).filter((b) => b.id);
  backups.sort((x, y) => String(y.date).localeCompare(String(x.date)));
  const last = typeof r?.last_completed_automatic_backup === 'string' ? r.last_completed_automatic_backup.slice(0, 40) : null;
  return { backups, lastAutomatic: last };
}

export async function createBackup(ctx, inst, s, { userId, prefix = '' } = {}) {
  needLive(s);
  try { await s.command('backup/generate'); } catch (e) {
    await audit(ctx, inst, `${prefix}backup.create`, 'backup', e.code ?? 'error', userId);
    throw unsupported(e);
  }
  await audit(ctx, inst, `${prefix}backup.create`, 'backup', 'ok', userId);
  return { ok: true, started: true };
}

/** validate_config : { core_config: { errors }, … } → { valid, errors:[{section,error}] }. */
export async function checkConfig(s) {
  needLive(s);
  let r;
  try { r = await s.command('validate_config'); } catch (e) { throw unsupported(e); }
  const errors = [];
  for (const [section, v] of Object.entries(r ?? {})) {
    const e = v?.errors;
    if (e) errors.push({ section: section.slice(0, 40), error: String(Array.isArray(e) ? e.join('; ') : e).slice(0, 300) });
  }
  return { valid: errors.length === 0, errors };
}

export async function restart(ctx, inst, s, { userId, prefix = '' } = {}) {
  needLive(s);
  // Si la configuration est invalide, HA ne redémarrerait pas correctement : on refuse.
  const cfg = await checkConfig(s).catch((e) => (e.code === 'UNSUPPORTED' ? { valid: true } : Promise.reject(e)));
  if (!cfg.valid) throw fail('CONFIG_INVALID');
  const call = A.validateSystemCall({ service: 'restart' });
  // Le redémarrage coupe la connexion : un délai dépassé ou une fermeture signifie « en cours ».
  await runService(ctx, inst, s, call, { userId, prefix, acceptTimeout: true }).catch((e) => { if (!['NOT_CONNECTED', 'CLOSED'].includes(e.code)) throw e; });
  return { ok: true, restarting: true };
}

export function listAutomations(s) {
  if (!s) return { automations: [], scripts: [] };
  const pick = (domain) => s.cache.list({ domain, limit: 200 }).items.map((e) => ({
    entityId: e.entityId, name: e.attributes.friendly_name ?? e.entityId, state: e.state,
    lastTriggered: typeof e.attributes.last_triggered === 'string' ? e.attributes.last_triggered : null,
    running: domain === 'script' && e.state === 'on',
  }));
  return { automations: pick('automation'), scripts: pick('script') };
}

/** action ∈ enable | disable | trigger (automation) ; run (script). */
export async function setAutomation(ctx, inst, s, { entityId, action }, { userId, prefix = '' } = {}) {
  needLive(s);
  const MAP = { enable: ['automation', 'turn_on'], disable: ['automation', 'turn_off'], trigger: ['automation', 'trigger'], run: ['script', 'turn_on'] };
  const m = MAP[action];
  if (!m) throw fail('invalid_input');
  const call = A.validateCall({ domain: m[0], service: m[1], entityId }, s.cache);
  await runService(ctx, inst, s, call, { userId, prefix });
  return { ok: true, entityId, action };
}
