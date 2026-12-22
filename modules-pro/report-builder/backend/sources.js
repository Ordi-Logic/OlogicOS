// Catalogue DÉCLARATIF des sources de données : outils MCP en lecture seule d'autres modules, appelés via ctx.mcp.
// Aucune logique propre à un module : uniquement des données (outil, chemin des lignes, colonnes, KPI).
// Un module absent ou injoignable rend la source « indisponible » (jamais d'échec du rapport).
// Libellés bilingues {fr,en} : nécessaires aux exports hors navigateur (PDF/HTML/MD).
const L = (fr, en) => ({ fr, en });
const col = (key, fr, en, type = 'text') => ({ key, label: L(fr, en), type });

/**
 * args : la valeur "$periodDays" est remplacée par la durée du rapport (bornée par `max`).
 * rows : chemin du tableau de lignes, ou `ROOT_ROW` (la réponse entière = une ligne par instance).
 * each : chaque ligne porte un sous-tableau à aplatir ({ path, carry: champs du parent recopiés }).
 * once : un seul appel sans `instanceId` (outil `noInstance` qui répond pour tout le parc).
 */
export const ROOT_ROW = '$root';
export const SOURCES = [
  {
    id: 'proxmox-guests', moduleId: 'proxmox-ve', tool: 'proxmox_ve_list_guests', args: { limit: 500 }, rows: 'guests',
    label: L('VMs / CTs Proxmox', 'Proxmox VMs / CTs'),
    columns: [col('name', 'Nom', 'Name'), col('vmid', 'ID', 'ID'), col('node', 'Nœud', 'Node'), col('type', 'Type', 'Type'), col('status', 'État', 'Status', 'status'),
      col('cpuPct', 'CPU %', 'CPU %', 'pct'), col('memPct', 'RAM %', 'RAM %', 'pct'), col('uptimeSec', 'Disponibilité', 'Uptime', 'duration')],
    kpis: {
      guestsTotal: { label: L('VMs/CTs', 'VMs/CTs'), kind: 'count' },
      guestsRunning: { label: L('VMs/CTs actifs', 'Running guests'), kind: 'count', where: { path: 'status', equals: 'running' } },
      avgCpu: { label: L('CPU moyen (actifs)', 'Avg CPU (running)'), kind: 'avgRows', path: 'cpuPct', unit: '%', where: { path: 'status', equals: 'running' } },
      avgMem: { label: L('RAM moyenne (actifs)', 'Avg RAM (running)'), kind: 'avgRows', path: 'memPct', unit: '%', where: { path: 'status', equals: 'running' } },
    },
  },
  {
    id: 'proxmox-cluster', moduleId: 'proxmox-ve', tool: 'proxmox_ve_get_cluster_summary', args: {}, rows: 'storages',
    label: L('Stockages Proxmox', 'Proxmox storages'),
    columns: [col('id', 'Stockage', 'Storage'), col('type', 'Type', 'Type'), col('status', 'État', 'Status', 'status'), col('pct', 'Utilisation %', 'Usage %', 'pct')],
    kpis: {
      nodesOnline: { label: L('Nœuds en ligne', 'Nodes online'), kind: 'path', path: 'totals.nodesOnline', agg: 'sum' },
      clusterCpu: { label: L('CPU cluster', 'Cluster CPU'), kind: 'path', path: 'totals.cpuPct', agg: 'avg', unit: '%' },
      clusterMem: { label: L('RAM cluster', 'Cluster RAM'), kind: 'path', path: 'totals.memPct', agg: 'avg', unit: '%' },
    },
  },
  {
    id: 'backup-noncompliant', moduleId: 'backup-monitor', tool: 'backup_monitor_get_compliance_summary', args: { limit: 200 }, rows: 'nonCompliant',
    label: L('Actifs de sauvegarde non conformes', 'Non-compliant backup assets'),
    columns: [col('name', 'Actif', 'Asset'), col('type', 'Type', 'Type'), col('state', 'État', 'State', 'status'), col('reason', 'Cause', 'Reason'),
      col('lastSuccessAt', 'Dernier succès', 'Last success', 'date'), col('rpoAgeH', 'Âge RPO (h)', 'RPO age (h)', 'number'), col('verifyState', 'Vérification', 'Verification')],
    kpis: {
      assetsTotal: { label: L('Actifs protégeables', 'Backup assets'), kind: 'path', path: 'summary.total', agg: 'sum' },
      assetsProtected: { label: L('Actifs protégés', 'Protected assets'), kind: 'path', path: 'summary.protected', agg: 'sum' },
      compliancePct: { label: L('Conformité sauvegardes', 'Backup compliance'), kind: 'ratio', num: 'summary.protected', den: 'summary.total', unit: '%' },
      nonCompliant: { label: L('Non conformes', 'Non-compliant'), kind: 'count' },
    },
  },
  {
    id: 'backup-failures', moduleId: 'backup-monitor', tool: 'backup_monitor_list_recent_failures', args: { days: '$periodDays', limit: 100 }, argMax: { days: 30 }, rows: 'failures',
    label: L('Échecs de sauvegarde récents', 'Recent backup failures'),
    columns: [col('assetId', 'Actif', 'Asset'), col('kind', 'Type', 'Kind'), col('store', 'Datastore', 'Datastore'), col('startedAt', 'Début', 'Started', 'date'), col('durationSec', 'Durée', 'Duration', 'duration'), col('error', 'Erreur', 'Error')],
    kpis: { failures: { label: L('Échecs de sauvegarde', 'Backup failures'), kind: 'count' } },
  },
  {
    id: 'backup-datastores', moduleId: 'backup-monitor', tool: 'backup_monitor_get_compliance_summary', args: { limit: 1 }, rows: 'datastores',
    label: L('Datastores de sauvegarde', 'Backup datastores'),
    columns: [col('store', 'Datastore', 'Datastore'), col('usedPct', 'Utilisation %', 'Usage %', 'pct'), col('dedupFactor', 'Déduplication', 'Dedup', 'number'), col('alert', 'Alerte', 'Alert')],
    kpis: { maxStoreUsage: { label: L('Datastore le plus rempli', 'Fullest datastore'), kind: 'maxRows', path: 'usedPct', unit: '%' } },
  },
  {
    id: 'opnsense-certs', moduleId: 'opnsense', tool: 'opnsense_get_proxy_and_ssl_status', args: {}, rows: 'acme.certificates',
    label: L('Certificats ACME (OPNsense)', 'ACME certificates (OPNsense)'),
    columns: [col('commonName', 'Domaine', 'Domain'), col('ca', 'AC', 'CA'), col('status', 'État', 'Status', 'status'), col('daysLeft', 'Jours restants', 'Days left', 'number'), col('expiresAt', 'Expiration', 'Expires', 'date')],
    kpis: {
      certsTotal: { label: L('Certificats', 'Certificates'), kind: 'count' },
      certsValid: { label: L('Certificats valides', 'Valid certificates'), kind: 'count', where: { path: 'daysLeft', gt: 14 } },
      certsExpiring: { label: L('Expirent < 30 j', 'Expiring < 30 d'), kind: 'count', where: { path: 'daysLeft', lte: 30 } },
    },
  },
  {
    id: 'opnsense-interfaces', moduleId: 'opnsense', tool: 'opnsense_get_system_status', args: {}, rows: 'interfaces',
    label: L('Interfaces pare-feu', 'Firewall interfaces'),
    columns: [col('descr', 'Interface', 'Interface'), col('status', 'État', 'Status', 'status'), col('ipv4', 'IPv4', 'IPv4'), col('rxBps', 'Réception (B/s)', 'RX (B/s)', 'number'), col('txBps', 'Émission (B/s)', 'TX (B/s)', 'number'), col('errIn', 'Erreurs in', 'Errors in', 'number'), col('errOut', 'Erreurs out', 'Errors out', 'number')],
    kpis: { ifacesUp: { label: L('Interfaces actives', 'Interfaces up'), kind: 'count', where: { path: 'status', equals: 'up' } } },
  },
  {
    id: 'network-summary', moduleId: 'network-topology', tool: 'network_topology_get_summary', args: {}, rows: 'anomalies',
    label: L('Anomalies réseau (topologie)', 'Network anomalies (topology)'),
    columns: [col('type', 'Type', 'Type'), col('severity', 'Sévérité', 'Severity', 'status'), col('message', 'Détail', 'Detail')],
    kpis: {
      netNodes: { label: L('Équipements réseau', 'Network nodes'), kind: 'path', path: 'nodes', agg: 'sum' },
      linksDown: { label: L('Liens hors service', 'Links down'), kind: 'path', path: 'links.down', agg: 'sum' },
      anomalies: { label: L('Anomalies', 'Anomalies'), kind: 'path', path: 'anomalyCount', agg: 'sum' },
      poeTotal: { label: L('PoE total', 'Total PoE'), kind: 'path', path: 'poeTotalW', agg: 'sum', unit: 'W' },
    },
  },
  {
    id: 'ha-energy', moduleId: 'home-assistant', tool: 'home_assistant_get_summary', args: {}, rows: 'temperatures',
    label: L('Températures (Home Assistant)', 'Temperatures (Home Assistant)'),
    columns: [col('name', 'Capteur', 'Sensor'), col('state', 'Valeur', 'Value', 'number'), col('unit', 'Unité', 'Unit'), col('area', 'Zone', 'Area')],
    kpis: {
      powerNow: { label: L('Puissance actuelle', 'Current power'), kind: 'path', path: 'power', agg: 'sum', unit: 'W' },
      haAlerts: { label: L('Alertes capteurs', 'Sensor alerts'), kind: 'pathLen', path: 'alerts' },
      maxTemp: { label: L('Température max', 'Max temperature'), kind: 'maxRows', path: 'state', unit: '°C' },
    },
  },
  {
    id: 'linux-updates', moduleId: 'linux-host-monitor', tool: 'linux_host_monitor_check_available_updates', args: { limit: 1 }, rows: ROOT_ROW,
    label: L('Mises à jour Linux par hôte', 'Linux updates per host'),
    columns: [col('instance', 'Hôte', 'Host'), col('manager', 'Gestionnaire', 'Manager'), col('total', 'En attente', 'Pending', 'number'), col('security', 'Sécurité', 'Security', 'number'),
      col('kernel', 'Noyau', 'Kernel', 'number'), col('checkedAt', 'Vérifié le', 'Checked', 'date'), col('stale', 'Données périmées', 'Stale data', 'bool')],
    kpis: {
      linuxPending: { label: L('Paquets Linux en attente', 'Pending Linux packages'), kind: 'path', path: 'total', agg: 'sum' },
      linuxSecurity: { label: L('Mises à jour de sécurité Linux', 'Linux security updates'), kind: 'path', path: 'security', agg: 'sum' },
    },
  },
  {
    id: 'linux-security-packages', moduleId: 'linux-host-monitor', tool: 'linux_host_monitor_check_available_updates', args: { securityOnly: true, limit: 500 }, rows: 'security',
    label: L('Paquets de sécurité Linux à installer', 'Pending Linux security packages'),
    columns: [col('instance', 'Hôte', 'Host'), col('name', 'Paquet', 'Package'), col('current', 'Version installée', 'Installed version'), col('candidate', 'Version disponible', 'Available version'), col('kernel', 'Noyau', 'Kernel', 'bool')],
    kpis: { linuxSecurityPackages: { label: L('Paquets de sécurité Linux', 'Linux security packages'), kind: 'count' } },
  },
  {
    id: 'proxmox-updates', moduleId: 'proxmox-ve', tool: 'proxmox_ve_list_updates', args: {}, rows: 'nodes',
    label: L('Mises à jour Proxmox par nœud', 'Proxmox updates per node'),
    columns: [col('instance', 'Instance', 'Instance'), col('node', 'Nœud', 'Node'), col('count', 'En attente', 'Pending', 'number'), col('checkedAt', 'Vérifié le', 'Checked', 'date'), col('error', 'Erreur', 'Error')],
    kpis: { proxmoxNodesToUpdate: { label: L('Nœuds Proxmox à mettre à jour', 'Proxmox nodes to update'), kind: 'count', where: { path: 'count', gt: 0 } } },
  },
  {
    id: 'proxmox-update-packages', moduleId: 'proxmox-ve', tool: 'proxmox_ve_list_updates', args: {}, rows: 'nodes', each: { path: 'packages', carry: ['node'] },
    label: L('Paquets Proxmox à mettre à jour', 'Pending Proxmox packages'),
    columns: [col('instance', 'Instance', 'Instance'), col('node', 'Nœud', 'Node'), col('name', 'Paquet', 'Package'), col('current', 'Version installée', 'Installed version'), col('candidate', 'Version disponible', 'Available version'), col('kernel', 'Noyau', 'Kernel', 'bool')],
    kpis: { proxmoxPackages: { label: L('Paquets Proxmox en attente', 'Pending Proxmox packages'), kind: 'count' } },
  },
  {
    // `once` : avec un instanceId, cet outil lance une recherche sur l'hôte si le cache est périmé.
    id: 'windows-updates', moduleId: 'windows', tool: 'windows_check_updates', args: {}, once: true, rows: 'hosts',
    label: L('Mises à jour Windows par hôte', 'Windows updates per host'),
    columns: [col('name', 'Hôte', 'Host'), col('pending', 'En attente', 'Pending', 'number'), col('critical', 'Critiques', 'Critical', 'number'), col('important', 'Importantes', 'Important', 'number'),
      col('checkedAt', 'Vérifié le', 'Checked', 'date'), col('stale', 'Données périmées', 'Stale data', 'bool'), col('error', 'Erreur', 'Error')],
    kpis: { windowsHostsToUpdate: { label: L('Hôtes Windows à mettre à jour', 'Windows hosts to update'), kind: 'count', where: { path: 'pending', gt: 0 } } },
  },
  {
    id: 'windows-update-details', moduleId: 'windows', tool: 'windows_check_updates', args: { details: true }, once: true, rows: 'hosts', each: { path: 'updates', carry: ['name'] },
    label: L('Détail des mises à jour Windows', 'Windows update details'),
    columns: [col('name', 'Hôte', 'Host'), col('title', 'Mise à jour', 'Update'), col('kb', 'KB', 'KB'), col('severity', 'Sévérité', 'Severity', 'status'), col('sizeMb', 'Taille (Mo)', 'Size (MB)', 'number'),
      col('downloaded', 'Téléchargée', 'Downloaded', 'bool'), col('rebootRequired', 'Redémarrage requis', 'Reboot required', 'bool')],
    kpis: { windowsUpdates: { label: L('Mises à jour Windows en attente', 'Pending Windows updates'), kind: 'count' } },
  },
  {
    id: 'opnsense-update-packages', moduleId: 'opnsense', tool: 'opnsense_get_update_status', args: {}, rows: 'packages',
    label: L('Paquets OPNsense à mettre à jour', 'Pending OPNsense packages'),
    columns: [col('instance', 'Pare-feu', 'Firewall'), col('name', 'Paquet', 'Package'), col('current', 'Version installée', 'Installed version'), col('next', 'Version disponible', 'Available version'), col('reason', 'Action', 'Action')],
    kpis: { opnsensePackages: { label: L('Paquets OPNsense à traiter', 'OPNsense packages to process'), kind: 'count' } },
  },
  {
    id: 'opnsense-updates', moduleId: 'opnsense', tool: 'opnsense_get_update_status', args: {}, rows: ROOT_ROW,
    label: L('Mises à jour OPNsense', 'OPNsense updates'),
    columns: [col('instance', 'Pare-feu', 'Firewall'), col('version', 'Version', 'Version'), col('state', 'État', 'State', 'status'), col('updates', 'Paquets en attente', 'Pending packages', 'number'),
      col('needsReboot', 'Redémarrage requis', 'Reboot required', 'bool'), col('majorVersion', 'Version majeure', 'Major version'), col('lastCheck', 'Dernière vérification', 'Last check')],
    kpis: { opnsensePending: { label: L('Paquets OPNsense en attente', 'Pending OPNsense packages'), kind: 'path', path: 'updates', agg: 'sum' } },
  },
  {
    id: 'cloudflare-zones', moduleId: 'cloudflare', tool: 'cloudflare_get_status', args: {}, rows: 'zones',
    label: L('Zones Cloudflare', 'Cloudflare zones'),
    columns: [col('name', 'Zone', 'Zone'), col('status', 'État', 'Status', 'status'), col('plan', 'Offre', 'Plan'), col('records', 'Enregistrements DNS', 'DNS records', 'number')],
    kpis: {
      cfZones: { label: L('Zones Cloudflare', 'Cloudflare zones'), kind: 'count' },
      cfZonesActive: { label: L('Zones actives', 'Active zones'), kind: 'count', where: { path: 'status', equals: 'active' } },
      cfRecords: { label: L('Enregistrements DNS', 'DNS records'), kind: 'path', path: 'counts.records', agg: 'sum' },
    },
  },
  {
    id: 'cloudflare-tunnels', moduleId: 'cloudflare', tool: 'cloudflare_list_tunnels', args: {}, rows: 'tunnels',
    label: L('Tunnels Cloudflare', 'Cloudflare tunnels'),
    columns: [col('name', 'Tunnel', 'Tunnel'), col('status', 'État', 'Status', 'status'), col('createdAt', 'Créé le', 'Created', 'date')],
    kpis: {
      cfTunnels: { label: L('Tunnels', 'Tunnels'), kind: 'count' },
      cfTunnelsDown: { label: L('Tunnels hors service', 'Tunnels down'), kind: 'count', where: { path: 'status', equals: 'down' } },
    },
  },
  {
    id: 'cloudflare-audit', moduleId: 'cloudflare', tool: 'cloudflare_get_audit_log', args: { limit: 50 }, rows: 'entries',
    label: L('Journal d\'audit Cloudflare', 'Cloudflare audit log'),
    columns: [col('when', 'Date', 'Date', 'date'), col('action', 'Action', 'Action'), col('result', 'Résultat', 'Result', 'status'), col('actor', 'Acteur', 'Actor'), col('resource', 'Ressource', 'Resource'), col('zone', 'Zone', 'Zone')],
    kpis: {
      cfAuditEntries: { label: L('Actions auditées', 'Audited actions'), kind: 'count' },
      cfAuditFailures: { label: L('Actions en échec', 'Failed actions'), kind: 'count', where: { path: 'result', equals: 'failure' } },
    },
  },
  {
    id: 'cloudflare-ddns', moduleId: 'cloudflare', tool: 'cloudflare_get_ddns_status', args: {}, rows: 'records',
    label: L('DNS dynamique Cloudflare', 'Cloudflare dynamic DNS'),
    columns: [col('name', 'Enregistrement', 'Record'), col('type', 'Type', 'Type'), col('status', 'État', 'Status', 'status'), col('ip', 'Adresse IP', 'IP address')],
    kpis: { cfDdnsRecords: { label: L('Enregistrements DDNS', 'DDNS records'), kind: 'count' } },
  },
  {
    id: 'web-server-status', moduleId: 'web-server', tool: 'web_server_get_status', args: {}, rows: ROOT_ROW,
    label: L('Sites web hébergés', 'Hosted web sites'),
    columns: [col('instance', 'Site', 'Site'), col('state', 'État', 'Status', 'status'), col('hosts', 'Noms d\'hôte', 'Hostnames'), col('tlsDays', 'Jours TLS restants', 'TLS days left', 'number'),
      col('certNotAfter', 'Expiration du certificat', 'Certificate expiry', 'date'), col('connections', 'Connexions', 'Connections', 'number')],
    kpis: {
      webSites: { label: L('Sites web', 'Web sites'), kind: 'count' },
      webSitesDown: { label: L('Sites hors service', 'Sites down'), kind: 'count', where: { path: 'state', equals: 'down' } },
    },
  },
  {
    id: 'web-server-top-paths', moduleId: 'web-server', tool: 'web_server_get_stats', args: { range: '24h' }, rows: 'topPaths',
    label: L('Pages les plus demandées (24 h)', 'Most requested paths (24 h)'),
    columns: [col('key', 'Chemin', 'Path'), col('n', 'Requêtes', 'Requests', 'number'), col('bytes', 'Octets', 'Bytes', 'number')],
    kpis: {
      webRequests: { label: L('Requêtes (24 h)', 'Requests (24 h)'), kind: 'path', path: 'totals.req', agg: 'sum' },
      webP95: { label: L('Latence p95 (ms)', 'p95 latency (ms)'), kind: 'path', path: 'totals.p95', agg: 'avg', unit: 'ms' },
      webAuthFail: { label: L('Échecs d\'authentification', 'Auth failures'), kind: 'path', path: 'totals.authFail', agg: 'sum' },
      webDenied: { label: L('Requêtes refusées', 'Denied requests'), kind: 'path', path: 'totals.denied', agg: 'sum' },
    },
  },
  {
    id: 'web-server-top-files', moduleId: 'web-server', tool: 'web_server_get_stats', args: { range: '24h' }, rows: 'topFiles',
    label: L('Fichiers les plus servis (24 h)', 'Most served files (24 h)'),
    columns: [col('key', 'Fichier', 'File'), col('n', 'Requêtes', 'Requests', 'number'), col('bytes', 'Octets', 'Bytes', 'number')],
    kpis: { webFiles: { label: L('Fichiers listés', 'Listed files'), kind: 'count' } },
  },
  {
    id: 'web-server-tokens', moduleId: 'web-server', tool: 'web_server_list_api_tokens', args: {}, rows: 'tokens',
    label: L('Jetons d\'API du serveur web', 'Web server API tokens'),
    columns: [col('name', 'Nom', 'Name'), col('prefix', 'Préfixe', 'Prefix'), col('createdAt', 'Créé le', 'Created', 'date'), col('expiresAt', 'Expire le', 'Expires', 'date')],
    kpis: { webTokens: { label: L('Jetons d\'API', 'API tokens'), kind: 'count' } },
  },
];

export const findSource = (id) => SOURCES.find((s) => s.id === id) ?? null;

/** Lecture d'un chemin `a.b.c` (sans interpolation, clés interdites refusées). */
export function getPath(obj, path) {
  let cur = obj;
  for (const k of String(path).split('.')) {
    if (cur === null || typeof cur !== 'object' || k === '__proto__' || k === 'constructor' || k === 'prototype') return undefined;
    cur = cur[k];
  }
  return cur;
}

const num = (v) => { const n = typeof v === 'string' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null; };
const matches = (row, w) => {
  if (!w) return true;
  const v = getPath(row, w.path);
  if ('equals' in w) return v === w.equals;
  const n = num(v);
  if (n === null) return false;
  return ('gt' in w ? n > w.gt : true) && ('gte' in w ? n >= w.gte : true) && ('lt' in w ? n < w.lt : true) && ('lte' in w ? n <= w.lte : true);
};
const round = (n) => Math.round(n * 10) / 10;

/** Calcule un KPI depuis les résultats bruts de toutes les instances : roots[] (réponses) et rows[] (lignes extraites). */
export function evalKpi(kpi, roots, rows) {
  let value = null;
  switch (kpi.kind) {
    case 'count': value = rows.filter((r) => matches(r, kpi.where)).length; break;
    case 'avgRows': { const v = rows.filter((r) => matches(r, kpi.where)).map((r) => num(getPath(r, kpi.path))).filter((x) => x !== null); value = v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; break; }
    case 'maxRows': { const v = rows.map((r) => num(getPath(r, kpi.path))).filter((x) => x !== null); value = v.length ? Math.max(...v) : null; break; }
    case 'path': { const v = roots.map((r) => num(getPath(r, kpi.path))).filter((x) => x !== null); value = v.length ? (kpi.agg === 'avg' ? v.reduce((a, b) => a + b, 0) / v.length : v.reduce((a, b) => a + b, 0)) : null; break; }
    case 'pathLen': value = roots.reduce((a, r) => a + (Array.isArray(getPath(r, kpi.path)) ? getPath(r, kpi.path).length : 0), 0); break;
    case 'ratio': {
      const n = roots.reduce((a, r) => a + (num(getPath(r, kpi.num)) ?? 0), 0); const d = roots.reduce((a, r) => a + (num(getPath(r, kpi.den)) ?? 0), 0);
      value = d > 0 ? (n / d) * 100 : null; break;
    }
  }
  return value === null ? null : round(value);
}

/** Extrait les lignes (limitées) d'une réponse d'outil ; ajoute `instance` (nom). */
export function extractRows(source, root, instanceName, limit = 500) {
  let r = source.rows === ROOT_ROW ? (root && typeof root === 'object' ? [root] : null) : getPath(root, source.rows);
  if (!Array.isArray(r)) return [];
  if (source.each) {
    const { path, carry } = source.each;
    r = r.flatMap((parent) => {
      const sub = getPath(parent, path);
      const kept = Object.fromEntries(carry.map((k) => [k, getPath(parent, k)]));
      return Array.isArray(sub) ? sub.map((x) => ({ ...x, ...kept })) : [];
    });
  }
  return r.slice(0, limit).map((x) => (x && typeof x === 'object' ? { ...x, instance: instanceName } : { value: x, instance: instanceName }));
}

/** Catalogue exposé à l'UI (sans outil ni chemins internes). */
export const publicCatalog = () => SOURCES.map((s) => ({
  id: s.id, moduleId: s.moduleId, label: s.label,
  columns: s.columns, kpis: Object.entries(s.kpis).map(([key, k]) => ({ key, label: k.label, unit: k.unit ?? '' })),
}));
