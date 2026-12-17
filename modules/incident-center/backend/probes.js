// Repli déclaratif quand l'émetteur ne fournit pas le bloc standard (cf. normalize.js) : déduit type d'entité, nom,
// métriques et erreur brute à partir des payloads existants des modules. Données pures — aucun appel, aucun import de module.
import { bound, redact } from './normalize.js';

/** Clé de payload → métrique. `below` : alerte quand la valeur passe SOUS le seuil. Les libellés sont des clés i18n (`metric.<label>`). */
const METRIC_KEYS = {
  pct: { label: 'usage', unit: '%' }, usedPct: { label: 'usage', unit: '%' }, cpuPct: { label: 'cpu', unit: '%' }, memPct: { label: 'memory', unit: '%' },
  cacheHitPct: { label: 'cacheHit', unit: '%', direction: 'below' }, lossPct: { label: 'packetLoss', unit: '%' }, rttMs: { label: 'latency', unit: 'ms' },
  daysLeft: { label: 'daysLeft', unit: 'd', direction: 'below' }, blocked: { label: 'blocked', unit: '' }, connections: { label: 'connections', unit: '' },
  ageHours: { label: 'backupAge', unit: 'h' }, updates: { label: 'updates', unit: '' },
};
const THRESHOLD_KEYS = ['threshold', 'thresholdPct', 'limit', 'maxPct'];
const RAW_KEYS = ['rawOutput', 'error', 'reason', 'message', 'code', 'status', 'lastError'];
const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]{3,39}$/i;

/** Règles par type d'événement (première correspondance). `name(p)` / `id(p)` : entité ; `type(p)` : type d'entité. */
const RULES = [
  { test: /^proxmox-ve\.vm-/, type: (p) => (p.type === 'lxc' ? 'container' : 'vm'), name: (p) => (p.vmid != null ? `${p.type === 'lxc' ? 'CT' : 'VM'}-${p.vmid}${p.name ? ` (${p.name})` : ''}` : p.name), id: (p) => p.vmid, parent: (p) => p.node },
  { test: /^proxmox-ve\.node-/, type: () => 'host', name: (p) => p.node, id: (p) => p.node },
  { test: /^proxmox-ve\.storage-/, type: () => 'service', name: (p) => p.storage, id: (p) => p.storage },
  { test: /^proxmox-ve\.task-/, type: (p) => (p.vmid != null ? 'vm' : 'host'), name: (p) => (p.vmid != null ? `VM-${p.vmid}` : p.node), id: (p) => p.vmid ?? p.node, parent: (p) => p.node },
  { test: /^opnsense\.acme\./, type: () => 'certificate', name: (p) => p.commonName, id: (p) => p.commonName },
  { test: /^opnsense\.(gateway|service)-/, type: () => 'service', name: (p) => p.name, id: (p) => p.name ?? p.id },
  { test: /^opnsense\./, type: () => 'host' },
  { test: /^backup-monitor\.(job|ingest)/, type: () => 'backup-job', name: (p) => p.jobId ?? p.assetId, id: (p) => p.jobId ?? p.assetId },
  { test: /^backup-monitor\.(sla|datastore)/, type: () => 'backup-job', name: (p) => p.assetId ?? p.datastore ?? p.id, id: (p) => p.assetId ?? p.datastore ?? p.id },
  { test: /^backup-monitor\./, type: () => 'service' },
  { test: /^postgres-manager\./, type: () => 'database', name: (p) => p.database ?? p.datastname ?? p.db ?? p.id },
  { test: /^(mysql|sqlserver|mongodb)-manager\./, type: () => 'database', name: (p) => p.database ?? p.db ?? p.id },
  { test: /^home-assistant\./, type: () => 'service', name: (p) => p.entityId ?? p.entity_id },
  { test: /^(network-devices|cisco-mobility-express)\./, type: () => 'switch', name: (p) => p.name ?? p.host },
  { test: /^linux-host-monitor\.service-/, type: () => 'service', name: (p) => p.unit, id: (p) => p.unit },
  { test: /^linux-host-monitor\.disk-/, type: () => 'host', name: (p) => p.mount, id: (p) => p.mount },
  { test: /^truenas\.pool-/, type: () => 'host', name: (p) => p.pool, id: (p) => p.pool },
  { test: /^server-oob\.psu-/, type: () => 'sensor', name: (p) => p.psu, id: (p) => p.psu },
  { test: /^voip-ms\.sip\./, type: () => 'service', name: (p) => p.account, id: (p) => p.account },
  { test: /^mongodb-manager\.member-/, type: () => 'database', name: (p) => p.member, id: (p) => p.member },
  { test: /^cisco-mobility-express\.ap-/, type: () => 'switch', name: (p) => p.ap, id: (p) => p.ap },
  { test: /^network-devices\.(poe|wan)-/, type: () => 'switch', name: (p) => p.port, id: (p) => p.port },
  { test: /^network-devices\.tunnel-/, type: () => 'switch', name: (p) => p.tunnel, id: (p) => p.tunnel },
  { test: /^(ping-monitor|linux-host-monitor|windows|truenas|server-oob)\./, type: () => 'host', name: (p) => p.host ?? p.name },
  { test: /^(docker-manager)\./, type: () => 'container', name: (p) => p.container ?? p.name },
];

const known = (v) => (typeof v === 'string' && v) || typeof v === 'number' ? v : null;

/** Cible déduite : { entityType, entityName, entityId, ip, parentName }. Les valeurs du bloc standard priment (appelant). */
export function inferTarget(type, payload, hints = []) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const rule = RULES.find((r) => r.test.test(type));
  const name = rule?.name?.(p);
  const ip = [p.ip, p.address, ...hints].find((h) => typeof h === 'string' && IP_RE.test(h)) ?? null;
  return {
    entityType: rule?.type?.(p) ?? 'service',
    entityName: known(name) != null ? bound(name, 160) : null,
    entityId: known(rule?.id?.(p)) != null ? bound(rule.id(p), 128) : null,
    ip: ip ? bound(ip, 64) : null,
    parentName: known(rule?.parent?.(p)) != null ? bound(rule.parent(p), 160) : null,
  };
}

/** Métriques déduites des clés connues du payload ; seuil lu dans le payload s'il en porte un, sinon null (jamais inventé). */
export function inferMetrics(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const threshold = THRESHOLD_KEYS.map((k) => p[k]).find((v) => typeof v === 'number' && Number.isFinite(v)) ?? null;
  const out = [];
  for (const [key, def] of Object.entries(METRIC_KEYS)) {
    if (typeof p[key] !== 'number' || !Number.isFinite(p[key])) continue;
    if (out.some((m) => m.label === def.label)) continue;
    out.push({ label: def.label, value: p[key], unit: def.unit, threshold: def.unit === '%' || def.label === 'daysLeft' ? threshold : null, direction: def.direction ?? 'above' });
  }
  return out.slice(0, 8);
}

/** Erreur technique brute : premier champ textuel/numérique connu (`status` de tâche, `code`…), expurgé. */
export function inferRaw(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const lines = RAW_KEYS.filter((k) => (typeof p[k] === 'string' && p[k]) || typeof p[k] === 'number').map((k) => `${k}: ${p[k]}`);
  return lines.length ? redact(lines.join('\n')) : null;
}
