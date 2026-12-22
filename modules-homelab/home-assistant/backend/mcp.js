// ctx.instance est résolu et autorisé par le cœur (jeton déchiffré, jamais renvoyé). Erreurs exposées : codes seulement.
import { createClient } from './client.js';
import { ensureSession, loadPins, runService } from './state.js';
import * as A from './actions.js';
import * as O from './ops.js';
import { isEntityId } from './filter.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const bad = (code = 'invalid_input') => Object.assign(new Error(code), { code });
const session = async (ctx) => (await ensureSession(ctx, ctx.instance)) ?? (() => { throw bad('NOT_CONNECTED'); })();

const brief = (e) => e && ({
  entityId: e.entityId, name: e.attributes.friendly_name ?? e.entityId, domain: e.domain, state: e.state, area: e.area,
  unit: e.attributes.unit_of_measurement ?? null, deviceClass: e.attributes.device_class ?? null, lastChanged: e.lastChanged, attributes: e.attributes,
});

const WATTS = { W: 1, kW: 1000, mW: 0.001 };
const ALERT_CLASSES = new Set(['door', 'window', 'garage_door', 'opening', 'lock', 'moisture', 'smoke', 'gas', 'carbon_monoxide', 'safety', 'tamper', 'vibration']);

/** Puissance instantanée totale (W) des entités épinglées de classe `power` (ou catégorie rack-power / energy en W). */
function totalPower(pins, cache) {
  let total = 0; let n = 0;
  for (const p of pins) {
    const e = cache.get(p.entityId);
    if (!e || e.domain !== 'sensor') continue;
    const factor = WATTS[e.attributes.unit_of_measurement];
    const v = Number(e.state);
    if (!factor || !Number.isFinite(v)) continue;
    if (e.attributes.device_class === 'power' || p.category === 'rack-power' || p.category === 'energy') { total += v * factor; n++; }
  }
  return n ? { watts: Math.round(total * 10) / 10, sensors: n } : null;
}

export const getSummary = (_args, ctx) => guard(async () => {
  const s = await session(ctx);
  const pins = await loadPins(ctx, ctx.instance.id);
  const cache = s.cache;
  const temps = [];
  for (const e of cache.list({ domain: 'sensor', limit: 200 }).items) {
    if (e.attributes.device_class === 'temperature' && (cache.isPinned(e.entityId) || pins.some((p) => p.entityId === e.entityId))) temps.push(brief(e));
  }
  const alerts = cache.list({ domain: 'binary_sensor', limit: 200 }).items
    .filter((e) => e.state === 'on' && ALERT_CLASSES.has(e.attributes.device_class))
    .map((e) => ({ entityId: e.entityId, name: e.attributes.friendly_name ?? e.entityId, deviceClass: e.attributes.device_class, area: e.area, since: e.lastChanged }));
  const c = s.status();
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, connection: c.state, haVersion: c.haVersion, entities: c.entities,
    pinned: pins.map((p) => ({ label: p.label || null, category: p.category, ...(brief(cache.get(p.entityId)) ?? { entityId: p.entityId, state: 'unknown' }) })),
    power: totalPower(pins, cache), temperatures: temps, alerts,
  };
});

export const searchEntities = (args, ctx) => guard(async () => {
  const s = await session(ctx);
  const r = s.cache.list({ q: args.query, domain: args.domain, area: args.area, limit: Math.min(args.limit ?? 20, 50) });
  return { instanceId: ctx.instance.id, connection: s.status().state, total: r.total, entities: r.items.map(brief) };
});

export const getEntityHistory = (args, ctx) => guard(async () => {
  if (!isEntityId(args.entityId)) throw bad();
  const hours = A.validateHours(args.hours);
  const s = await session(ctx);
  if (!s.cache.get(args.entityId)) throw bad('NOT_FOUND');
  const h = await createClient(ctx.instance.config, ctx, { signal: ctx.signal }).history(args.entityId, hours);
  const vals = h.numeric ? h.points.map((p) => p.v) : [];
  const stats = vals.length ? { min: Math.min(...vals), max: Math.max(...vals), avg: Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100, first: vals[0], last: vals.at(-1) } : null;
  // Au plus 48 points pour rester lisible par un modèle.
  const step = Math.max(1, Math.ceil(h.points.length / 48));
  const points = h.points.filter((_, i) => i % step === 0).map((p) => ({ at: new Date(p.t).toISOString(), ...(h.numeric ? { value: Math.round(p.v * 100) / 100 } : { state: p.s }) }));
  return { entityId: args.entityId, hours, numeric: h.numeric, stats, points };
});

/** Même validation et mêmes garde-fous que la route REST ; l'appel est audité deux fois (cœur + module). */
export const callService = (args, ctx) => guard(async () => {
  const s = await session(ctx);
  const call = A.validateCall({ domain: args.domain, service: args.service, entityId: args.entityId, data: args.serviceData }, s.cache);
  await runService(ctx, ctx.instance, s, call, { prefix: 'mcp.' });
  return { ok: true, domain: call.domain, service: call.service, entityId: call.entityId, sensitive: A.isSensitive(call.domain) };
});

// ── Mises à jour, sauvegardes, système, automations ─────────────────────────────────────────────
const mcpOpts = { prefix: 'mcp.' };

export const listUpdates = (args, ctx) => guard(async () => ({ instanceId: ctx.instance.id, ...O.getUpdates(await session(ctx), { all: args.includeUpToDate === true }) }));
export const installUpdate = (args, ctx) => guard(async () => O.installUpdate(ctx, ctx.instance, await session(ctx), { entityId: args.entityId, backup: args.backup, version: args.version }, mcpOpts));
export const skipUpdate = (args, ctx) => guard(async () => O.skipUpdate(ctx, ctx.instance, await session(ctx), { entityId: args.entityId, clear: args.clear === true }, mcpOpts));
export const listBackups = (_args, ctx) => guard(async () => O.listBackups(await session(ctx)));
export const createBackup = (_args, ctx) => guard(async () => O.createBackup(ctx, ctx.instance, await session(ctx), mcpOpts));
export const checkConfig = (_args, ctx) => guard(async () => O.checkConfig(await session(ctx)));
export const restart = (_args, ctx) => guard(async () => O.restart(ctx, ctx.instance, await session(ctx), mcpOpts));
export const listAutomations = (_args, ctx) => guard(async () => ({ instanceId: ctx.instance.id, ...O.listAutomations(await session(ctx)) }));
export const setAutomation = (args, ctx) => guard(async () => O.setAutomation(ctx, ctx.instance, await session(ctx), { entityId: args.entityId, action: args.action }, mcpOpts));
