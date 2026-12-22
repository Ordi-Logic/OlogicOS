// État du module : une session WebSocket par instance (registre), épingles (mémoire + Mongo best-effort) et audit.
import { createSession, fingerprintOf } from './session.js';
import { createClient } from './client.js';
import { isSensitive } from './actions.js';

const sessions = new Map(); // instanceId → session
const pinsByInstance = new Map(); // instanceId → [{ entityId, label, category, order }]
const MAX_PINS = 50;

const col = (ctx, id, name) => { try { return ctx.db?.forInstance(id).collection(name) ?? null; } catch { return null; } };
const clean = ({ _id, instanceId, ...p }) => p;

export const sessionOf = (id) => sessions.get(id) ?? null;
export const sessionIds = () => [...sessions.keys()];

export async function loadPins(ctx, id) {
  let pins = pinsByInstance.get(id);
  if (pins) return pins;
  pins = [];
  try {
    const rows = await col(ctx, id, 'pinned')?.find({}, { sort: { order: 1 } }).toArray();
    pins = (rows ?? []).map(clean);
  } catch { /* base indisponible : épingles en mémoire seulement */ }
  pinsByInstance.set(id, pins);
  return pins;
}

async function persistPins(ctx, id, pins) {
  try {
    const c = col(ctx, id, 'pinned');
    if (!c) return;
    await c.deleteMany({});
    if (pins.length) await c.insertMany(pins.map((p) => ({ ...p })));
  } catch (e) { ctx.logger?.warn?.({ code: e?.code ?? 'db' }, 'home-assistant: persistance des épingles ignorée'); }
}

async function writePins(ctx, id, pins) {
  pinsByInstance.set(id, pins);
  sessions.get(id)?.setPinned(pins.map((p) => p.entityId));
  await persistPins(ctx, id, pins);
  return pins;
}

export async function upsertPin(ctx, id, pin) {
  const pins = [...(await loadPins(ctx, id))];
  const i = pins.findIndex((p) => p.entityId === pin.entityId);
  if (i >= 0) pins[i] = { ...pins[i], ...pin };
  else {
    if (pins.length >= MAX_PINS) throw Object.assign(new Error('too_many_pins'), { code: 'too_many_pins' });
    pins.push({ ...pin, order: pins.length });
  }
  return writePins(ctx, id, pins);
}

export async function removePin(ctx, id, entityId) {
  const pins = (await loadPins(ctx, id)).filter((p) => p.entityId !== entityId).map((p, order) => ({ ...p, order }));
  return writePins(ctx, id, pins);
}

/** `ids` doit être une permutation exacte des épingles existantes. */
export async function reorderPins(ctx, id, ids) {
  const pins = await loadPins(ctx, id);
  const byId = new Map(pins.map((p) => [p.entityId, p]));
  if (ids.length !== pins.length || new Set(ids).size !== ids.length || ids.some((x) => !byId.has(x))) {
    throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  }
  return writePins(ctx, id, ids.map((x, order) => ({ ...byId.get(x), order })));
}

export function forgetInstance(id) { sessions.get(id)?.close(); sessions.delete(id); pinsByInstance.delete(id); }

/**
 * Retourne la session de l'instance (créée et démarrée si besoin). Si hôte/jeton/filtres ont changé, l'ancienne session
 * est fermée et remplacée. Instance désactivée → aucune session (null).
 */
export async function ensureSession(ctx, inst) {
  const id = inst.id;
  if (!inst.enabled) { forgetSession(id); return null; }
  const cfg = inst.config;
  const fp = fingerprintOf(cfg);
  const cur = sessions.get(id);
  if (cur && cur.fingerprint === fp) return cur;
  cur?.close();
  const s = createSession({
    instanceId: id, config: cfg, connector: ctx.connectors.websocket, logger: ctx.logger,
    emit: (type, payload, opts) => ctx.events.emit(type, payload, opts),
  });
  s.setPinned((await loadPins(ctx, id)).map((p) => p.entityId));
  sessions.set(id, s);
  s.start();
  return s;
}

/** Ferme la session sans oublier les épingles (instance désactivée). */
export function forgetSession(id) { sessions.get(id)?.close(); sessions.delete(id); }

/** Audit : collection durable + événement persisté. `target` ne contient jamais de secret ni de donnée libre. */
export async function audit(ctx, instance, action, target, result, userId) {
  try { await col(ctx, instance.id, 'actions')?.insertOne({ ts: new Date(), user: userId ?? null, action, target, result }); } catch { /* best-effort */ }
  ctx.events.emit('home-assistant.action', { action, target, result, by: userId ?? null }, { instanceId: instance.id, severity: 'info', persist: true });
}

/**
 * Exécute un appel de service DÉJÀ validé (actions.validateCall) : WebSocket si la session est live, sinon repli REST.
 * Audit dans tous les cas ; la cible ne contient jamais de données libres.
 */
export async function runService(ctx, inst, session, call, { userId, prefix = '', acceptTimeout = false } = {}) {
  const action = `${prefix}${isSensitive(call.domain) ? 'service.sensitive' : 'service'}`;
  const target = `${call.domain}.${call.service}${call.entityId ? `:${call.entityId}` : ''}`;
  try {
    const r = session?.live ? await session.callService(call, acceptTimeout ? { timeoutMs: 10_000 } : {}) : await createClient(inst.config, ctx, { timeoutMs: 8000 }).callService(call);
    await audit(ctx, inst, action, target, 'ok', userId);
    return r;
  } catch (e) {
    // Installation longue : HA répond à la fin ; un délai dépassé signifie « démarrée », le suivi passe par l'état de l'entité.
    if (acceptTimeout && e.code === 'TIMEOUT') { await audit(ctx, inst, action, target, 'accepted', userId); return { ok: true, started: true }; }
    await audit(ctx, inst, action, target, e.code ?? 'error', userId);
    throw e;
  }
}

/** Arrêt propre de toutes les sessions (tests, arrêt du serveur). */
export function closeAll() { for (const s of sessions.values()) s.close(); sessions.clear(); pinsByInstance.clear(); }
