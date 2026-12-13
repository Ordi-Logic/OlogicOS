// Contrôle des ventilateurs (IPMI raw) et fail-safe thermique.
// Règle d'or : le mode manuel ne doit JAMAIS survivre à un risque thermique. Au moindre doute
// (seuil dépassé, télémétrie aveugle, contrôle désactivé) on rend la main à la régulation du BMC.
import { createIpmi } from './ipmi.js';
import { fanCommands, supportsFanControl } from './vendors.js';
import { OobError, checkPercent } from './validate.js';
import { stateOf, saveFan } from './state.js';

const REARM_MARGIN_C = 5;
const BLIND_TICKS = 2;

/** Température la plus critique pour la sécurité : Inlet et CPU (pas l'exhaust). */
export function maxSafetyTemp(snapshot) {
  let best = null;
  for (const t of snapshot?.temps ?? []) {
    if ((t.kind === 'inlet' || t.kind === 'cpu') && typeof t.celsius === 'number' && (!best || t.celsius > best.celsius)) best = { celsius: t.celsius, sensor: t.name };
  }
  return best;
}

const emit = (ctx, instance, type, payload, severity = 'info', persist = true) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist });

async function sendAll(ipmi, cmds) { for (const argv of cmds) await ipmi.raw(argv); }

/** Passe en automatique BMC (2 tentatives). Lève OobError si le BMC ne répond pas. */
export async function setAuto(cfg, ctx, instance, { reason = 'user', signal } = {}) {
  if (!cfg.useIpmi || !supportsFanControl(cfg.vendor)) throw new OobError('UNSUPPORTED');
  const st = stateOf(instance.id);
  const ipmi = createIpmi(cfg, ctx, { signal });
  let lastErr;
  for (let i = 0; i < 2; i += 1) {
    try { await sendAll(ipmi, fanCommands(cfg.vendor).auto()); lastErr = null; break; } catch (e) { lastErr = e; }
  }
  if (lastErr) throw lastErr;
  const was = st.fan.mode;
  st.fan = { ...st.fan, mode: 'auto', pct: null, pending: false, reason: null, since: new Date().toISOString() };
  await saveFan(ctx, instance.id);
  if (was !== 'auto') emit(ctx, instance, 'server-oob.fan-mode-changed', { mode: 'auto', reason });
  return st.fan;
}

/** Passe en manuel à `percent` % : refusé dès que la sécurité thermique n'est pas démontrée. */
export async function setManual(cfg, ctx, instance, percent, { signal } = {}) {
  const pct = checkPercent(percent);
  if (!cfg.useIpmi || !supportsFanControl(cfg.vendor)) throw new OobError('UNSUPPORTED', 409);
  if (!cfg.manualEnabled) throw new OobError('FAN_CONTROL_DISABLED', 403);
  const st = stateOf(instance.id);
  const hot = maxSafetyTemp(st.snapshot);
  if (!hot || st.snapshot?.status === 'down') throw new OobError('NO_TELEMETRY', 409); // sans mesure, pas de mode manuel
  const limit = cfg.maxTempC - (st.fan.latched ? REARM_MARGIN_C : 0);
  if (hot.celsius >= limit) throw new OobError(st.fan.latched ? 'FAILSAFE_LATCHED' : 'OVER_TEMPERATURE', 409);
  const ipmi = createIpmi(cfg, ctx, { signal });
  const cmds = fanCommands(cfg.vendor);
  if (st.fan.mode !== 'manual') await sendAll(ipmi, cmds.manual());
  await sendAll(ipmi, cmds.speed(pct));
  const was = st.fan.mode;
  st.fan = { mode: 'manual', pct, latched: false, pending: false, since: was === 'manual' ? st.fan.since : new Date().toISOString() };
  st.blind = 0;
  await saveFan(ctx, instance.id);
  emit(ctx, instance, 'server-oob.fan-mode-changed', { mode: 'manual', percent: pct, reason: 'user' });
  return st.fan;
}

/**
 * Appelé à chaque tick, AVANT toute autre logique. `snapshot` est null si le BMC est injoignable.
 * Retourne true si un retour en automatique a été déclenché.
 */
export async function enforceFailsafe(snapshot, cfg, ctx, instance, { signal } = {}) {
  const st = stateOf(instance.id);
  const f = st.fan;
  if (f.mode !== 'manual' && !f.pending) return false;

  const hot = maxSafetyTemp(snapshot);
  let reason = null;
  if (f.pending) reason = f.reason ?? 'retry';
  else if (!cfg.manualEnabled) reason = 'disabled';
  else if (hot && hot.celsius >= cfg.maxTempC) reason = 'overtemp';
  else if (!hot) { st.blind += 1; if (st.blind >= BLIND_TICKS) reason = 'blind'; } else st.blind = 0;
  if (!reason) return false;

  const critical = reason === 'overtemp' || reason === 'blind' || reason === 'retry';
  const firstAttempt = !f.pending;
  if (critical) st.fan = { ...st.fan, latched: true }; // verrou : réarmement explicite requis
  try {
    await setAuto(cfg, ctx, instance, { reason: `failsafe:${reason}`, signal });
    if (critical && firstAttempt) emit(ctx, instance, 'server-oob.failsafe-triggered', { reason, tempC: hot?.celsius ?? null, sensor: hot?.sensor ?? null, thresholdC: cfg.maxTempC, restored: true }, 'critical');
    else if (critical) emit(ctx, instance, 'server-oob.failsafe-triggered', { reason: 'retry-succeeded', tempC: hot?.celsius ?? null, thresholdC: cfg.maxTempC, restored: true }, 'critical');
    st.fan = { ...st.fan, latched: critical || st.fan.latched };
    await saveFan(ctx, instance.id);
  } catch (e) {
    // Échec de la commande : on garde « manuel + pending » et on réessaie à chaque tick.
    st.fan = { ...st.fan, pending: true, reason, latched: critical || st.fan.latched };
    await saveFan(ctx, instance.id);
    if (firstAttempt) emit(ctx, instance, 'server-oob.failsafe-triggered', { reason, tempC: hot?.celsius ?? null, sensor: hot?.sensor ?? null, thresholdC: cfg.maxTempC, restored: false, error: e.code ?? 'error' }, 'critical');
  }
  return true;
}
