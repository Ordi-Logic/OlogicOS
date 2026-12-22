// Actions d'écriture partagées par les routes HTTP et les outils MCP : verrou, audit (sans secret), événement.
import * as D from './dns.js';
import * as Z from './zone.js';
import { runDdns } from './ddns.js';
import { audit, withLock } from './state.js';

const short = (r) => `${r.type}:${r.name}`.slice(0, 200);
const changed = (ctx, inst, op, zone, r) => ctx.events.emit('cloudflare.record-changed', { op, zone, type: r.type, name: r.name }, { instanceId: inst.id, severity: 'info', persist: true });

/** Exécute `fn` et journalise le résultat (code d'erreur seulement) ; `target` est calculé a posteriori si besoin. */
async function audited(ctx, inst, user, action, target, fn) {
  try {
    const r = await fn();
    await audit(ctx, inst, action, typeof target === 'function' ? target(r) : target, 'ok', user);
    return r;
  } catch (e) {
    await audit(ctx, inst, action, typeof target === 'function' ? '-' : target, e.code ?? 'error', user);
    throw e;
  }
}

export async function createRecord(api, ctx, inst, user, zoneRef, input) {
  const zone = await D.resolveZone(api, zoneRef);
  return audited(ctx, inst, user, 'record.create', (r) => `${zone.name}/${short(r)}`, () => withLock(inst.id, async () => {
    const r = await D.createRecord(api, zone, input);
    changed(ctx, inst, 'create', zone.name, r);
    return r;
  }));
}

export async function updateRecord(api, ctx, inst, user, zoneRef, recordId, patch) {
  const zone = await D.resolveZone(api, zoneRef);
  return audited(ctx, inst, user, 'record.update', (r) => `${zone.name}/${short(r.after)}`, () => withLock(inst.id, async () => {
    const r = await D.updateRecord(api, zone, recordId, patch);
    changed(ctx, inst, 'update', zone.name, r.after);
    return r;
  }));
}

export async function deleteRecord(api, ctx, inst, user, zoneRef, recordId) {
  const zone = await D.resolveZone(api, zoneRef);
  return audited(ctx, inst, user, 'record.delete', (r) => `${zone.name}/${short(r)}`, () => withLock(inst.id, async () => {
    const r = await D.deleteRecord(api, zone, recordId);
    changed(ctx, inst, 'delete', zone.name, r);
    return r;
  }));
}

export async function importRecords(api, ctx, inst, user, zoneRef, bind, opts = {}) {
  const zone = await D.resolveZone(api, zoneRef);
  if (!opts.apply) return D.importRecords(api, zone, bind, opts); // aperçu : aucune écriture
  return audited(ctx, inst, user, 'record.import', (r) => `${zone.name}/${r.count} records`, () => withLock(inst.id, () => D.importRecords(api, zone, bind, opts)));
}

export async function purgeCache(api, ctx, inst, user, zoneRef, opts) {
  const zone = await D.resolveZone(api, zoneRef);
  return audited(ctx, inst, user, 'cache.purge', (r) => `${zone.name}/${r.scope}`, () => Z.purgeCache(api, zone, opts));
}

export async function setSetting(api, ctx, inst, user, zoneRef, setting, value) {
  const zone = await D.resolveZone(api, zoneRef);
  return audited(ctx, inst, user, 'zone.setting', `${zone.name}/${setting}=${String(value).slice(0, 30)}`, () => Z.setSetting(api, zone, setting, value));
}

export async function runDdnsNow(api, ctx, inst, user) {
  return audited(ctx, inst, user, 'ddns.run', (r) => `${r.results.length} records`, () => runDdns(inst, ctx, api));
}
