// Classification pure des événements du bus : alerte / rétablissement / ignoré, ruleKey, sévérité, entité.
// Les modules émettent `<module>.<stem>-<état>` (ex. `proxmox-ve.node-offline`, `ping-monitor.down`, `sqlserver-manager.blocking-cleared`).

const ALERT = new Set(['down', 'offline', 'failed', 'high', 'expiring', 'expired', 'stale', 'blocking', 'low', 'unhealthy', 'lost', 'unreachable', 'degraded']);
const RECOVERY = new Set(['recovered', 'restored', 'online', 'healthy', 'cleared', 'resolved']);
/** États « génériques » : sans préfixe, le stem est `status` (instance entière). */
const GENERIC_STATE = new Set(['down', 'offline', 'unhealthy', 'lost', 'unreachable', 'degraded', 'failed']);
const CRITICAL_STATE = new Set(['down', 'offline', 'lost', 'unreachable']);
/** Types jamais ingérés : audit, bruit informatif, événements du module lui-même. */
const IGNORED_MODULES = new Set(['incident-center', 'automation-engine', 'ologicos-copilot', 'ssh-bastion', 'custom-charts']);
const IGNORED_NAMES = /(^|[-_.])(metrics|sample|log-line|pty-data|stream-chunk|progress|discovered)([-_.]|$)/;
// `system.modules.*` : réémis par le module Catalogue (`module-catalog.batch_*`) avec leur rétablissement ; un seul incident par lot.
const IGNORED_TYPES = new Set(['network-topology.rebuilt', 'network-topology.layout-saved', 'system.modules.failed', 'system.modules.rolled_back', 'system.modules.repair_needed']);
const CORE_ALLOWED = /^core\.(job|integration|vault)\./;
// L'ordre compte : il fixe l'empreinte des alertes. Une nouvelle clé s'ajoute en fin de liste.
const ENTITY_KEYS = ['entity', 'id', 'name', 'host', 'node', 'container', 'mount', 'disk', 'vmid', 'edge', 'service', 'database', 'job', 'target',
  'unit', 'pool', 'ap', 'port', 'tunnel', 'psu', 'drive', 'account', 'commonName', 'member'];
/** Indices pour la résolution topologique (nom / IP de l'équipement concerné). */
const HINT_KEYS = ['host', 'ip', 'address', 'name', 'node', 'hostname', 'target'];

/**
 * Types d'alerte dont l'état n'est pas un mot-clé générique. « stopped » ne peut pas rejoindre ALERT
 * (`jellyfin.session.stopped` est une activité normale) ; `stem` doit égaler celui de l'événement de rétablissement.
 */
const ALERT_TYPES = {
  'windows.service.stopped': { stem: 'service', state: 'stopped', severity: 'critical' },
  'windows.updates.available': { stem: 'updates', state: 'available', severity: 'warning' },
  'windows.vm.stopped': { stem: 'vm', state: 'stopped', severity: 'critical' },
};

/** Rétablissements dont le nom ne porte pas le `stem` de l'alerte qu'ils referment. */
const RECOVERY_TYPES = { 'system-health.recovered': 'threshold' };

export const SEVERITY_RANK = { info: 0, warning: 1, critical: 2 };

const clean = (v, max = 128) => String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

/** `name` → { kind, stem, state } | null. */
export function parseName(name) {
  const tokens = String(name).toLowerCase().split(/[-_.]/).filter(Boolean);
  const r = tokens.findIndex((t) => RECOVERY.has(t));
  if (r >= 0) return { kind: 'recovery', stem: tokens.slice(0, r).join('-') || 'status', state: tokens[r] };
  const a = tokens.findIndex((t) => ALERT.has(t));
  if (a >= 0) {
    const head = tokens.slice(0, a).join('-');
    return { kind: 'alert', stem: head || (GENERIC_STATE.has(tokens[a]) ? 'status' : tokens[a]), state: tokens[a] };
  }
  return null;
}

export function entityOf(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const std = p.entity && typeof p.entity === 'object' ? p.entity : null; // contrat standard : entity.id prioritaire
  if (std && ((typeof std.id === 'string' && std.id) || typeof std.id === 'number')) return clean(std.id);
  for (const k of ENTITY_KEYS) if ((typeof p[k] === 'string' && p[k]) || typeof p[k] === 'number') return clean(p[k]);
  return '-';
}

export function hintsOf(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  return [...new Set(HINT_KEYS.filter((k) => typeof p[k] === 'string' && p[k]).map((k) => clean(p[k])))].slice(0, 6);
}

/**
 * ev = enveloppe du bus. Retourne { kind: 'alert'|'recovery'|'ignore', ruleKey, severity, entityId, noRecoveryHint }.
 * `info` n'ouvre jamais d'incident sauf mot-clé d'alerte explicite (alors `warning`).
 */
export function classify(ev) {
  const type = String(ev?.type ?? '');
  const dot = type.indexOf('.');
  if (dot < 1) return { kind: 'ignore' };
  const mod = type.slice(0, dot); const name = type.slice(dot + 1);
  if (IGNORED_MODULES.has(mod) || IGNORED_TYPES.has(type) || IGNORED_NAMES.test(name) || name === 'action' || name.endsWith('.action')) return { kind: 'ignore' };
  if (mod === 'core' && !CORE_ALLOWED.test(type)) return { kind: 'ignore' };
  const entityId = entityOf(ev.payload);
  if (Object.hasOwn(ALERT_TYPES, type)) {
    const { stem, state, severity } = ALERT_TYPES[type];
    return { kind: 'alert', ruleKey: stem, severity, entityId, state };
  }
  if (Object.hasOwn(RECOVERY_TYPES, type)) return { kind: 'recovery', ruleKey: RECOVERY_TYPES[type], entityId, severity: 'info' };
  const parsed = parseName(mod === 'core' ? name.replace(/^(job|integration)\./, '$1-') : name);
  const bus = String(ev.severity ?? 'info');
  if (parsed?.kind === 'recovery') return { kind: 'recovery', ruleKey: parsed.stem, entityId, severity: 'info' };
  if (parsed?.kind === 'alert') {
    const severity = bus === 'error' || bus === 'critical' || CRITICAL_STATE.has(parsed.state) ? 'critical' : 'warning';
    return { kind: 'alert', ruleKey: parsed.stem, severity, entityId, state: parsed.state };
  }
  // Événement non reconnu : ingéré seulement s'il est lui-même un avertissement ou plus ; pas de rétablissement connu.
  if (bus === 'warning' || bus === 'error' || bus === 'critical') {
    return { kind: 'alert', ruleKey: clean(name, 64).toLowerCase(), severity: bus === 'warning' ? 'warning' : 'critical', entityId, state: 'generic' };
  }
  return { kind: 'ignore' };
}

export const fingerprintOf = (moduleId, instanceId, ruleKey, entityId) => `${moduleId ?? 'core'}:${instanceId ?? '-'}:${ruleKey}:${entityId ?? '-'}`;

/** Titre bilingue lisible (notifications / repli UI). */
export function titleOf(type, entityId, instanceName, custom = null, label = null, entityName = null) {
  if (custom) return { fr: custom, en: custom }; // titre fourni par l'émetteur (payload standard)
  if (label?.fr && label?.en) { // libellé déclaré par le module (`alertDefinitions`) : « Service en échec : nginx.service — srv1 »
    const entity = entityName || (entityId && entityId !== '-' ? entityId : null);
    const suffix = instanceName ? ` — ${instanceName}` : '';
    return { fr: `${label.fr}${entity ? ` : ${entity}` : ''}${suffix}`, en: `${label.en}${entity ? `: ${entity}` : ''}${suffix}` };
  }
  const where = [instanceName, entityId && entityId !== '-' ? entityId : null].filter(Boolean).join(' · ');
  const suffix = where ? ` — ${where}` : '';
  return { fr: `Alerte ${type}${suffix}`, en: `Alert ${type}${suffix}` };
}
