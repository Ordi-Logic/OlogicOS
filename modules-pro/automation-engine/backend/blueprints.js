// Modèles prêts à l'emploi. Clonés DÉSACTIVÉS : les identifiants d'instance et paramètres propres à
// l'installation (instanceId, dataset, vmid, URL…) sont à compléter ; l'activation est refusée tant qu'ils manquent.
const T = (lang, fr, en) => (lang === 'en' ? en : fr);
const PLACEHOLDER_URL = 'https://to-configure.invalid/webhook';

export const BLUEPRINTS = [
  {
    id: 'rack-temperature', category: 'thermal', icon: 'thermometer', needs: ['instanceId', 'url'], confirmOnEnable: false,
    build: (l) => ({
      name: T(l, 'Alerte température rack', 'Rack temperature alert'),
      description: T(l, 'Notification critique et webhook quand un BMC dépasse son seuil thermique.', 'Critical notification and webhook when a BMC exceeds its thermal threshold.'),
      category: 'thermal', cooldownSec: 300, maxExecutionsPerHour: 6, executionDepthLimit: 3,
      trigger: { type: 'module_event', eventType: 'server-oob.thermal-warning' },
      conditions: { operator: 'AND', items: [{ kind: 'payload', path: 'tempC', op: 'gt', value: 32 }] },
      actions: [
        { stepId: 'notify', name: T(l, 'Notifier', 'Notify'), type: 'notification', onError: 'continue', severity: 'critical', title: T(l, 'Température rack élevée', 'High rack temperature'), message: T(l, 'Température {{trigger.payload.tempC}} °C (seuil {{trigger.payload.thresholdC}} °C)', 'Temperature {{trigger.payload.tempC}} °C (threshold {{trigger.payload.thresholdC}} °C)') },
        { stepId: 'hook', name: 'Webhook', type: 'http_webhook', onError: 'continue', method: 'POST', url: PLACEHOLDER_URL, headers: {}, body: { text: T(l, 'Température rack : {{trigger.payload.tempC}} °C', 'Rack temperature: {{trigger.payload.tempC}} °C') } },
      ],
    }),
  },
  {
    id: 'unknown-device', category: 'network', icon: 'radar', needs: [], confirmOnEnable: false,
    build: (l) => ({
      name: T(l, 'Nouvel appareil inconnu sur le réseau', 'New unknown device on the network'),
      description: T(l, 'Si un hôte découvert n\'est pas de confiance : notification et relecture de sa fiche (ports ouverts).', 'If a discovered host is not trusted: notification and host record lookup (open ports).'),
      category: 'network', cooldownSec: 30, maxExecutionsPerHour: 30, executionDepthLimit: 3,
      trigger: { type: 'module_event', eventType: 'network-scanner.host-discovered' },
      conditions: { operator: 'AND', items: [{ kind: 'mcp', toolName: 'network_scanner_get_host_details', instanceId: '{{trigger.instanceId}}', arguments: { ip: '{{trigger.payload.ip}}' }, path: 'host.isTrusted', op: 'eq', value: false }] },
      actions: [
        { stepId: 'notify', name: T(l, 'Notifier', 'Notify'), type: 'notification', onError: 'continue', severity: 'warning', title: T(l, 'Appareil inconnu détecté', 'Unknown device detected'), message: T(l, 'Hôte {{trigger.payload.ip}} ({{trigger.payload.vendor}}) ports : {{trigger.payload.ports}}', 'Host {{trigger.payload.ip}} ({{trigger.payload.vendor}}) ports: {{trigger.payload.ports}}') },
        { stepId: 'details', name: T(l, 'Fiche de l\'hôte', 'Host details'), type: 'mcp_tool', onError: 'continue', toolName: 'network_scanner_get_host_details', instanceId: '{{trigger.instanceId}}', arguments: { ip: '{{trigger.payload.ip}}' } },
      ],
    }),
  },
  {
    id: 'nightly-maintenance', category: 'maintenance', icon: 'wrench', needs: ['instanceId'], confirmOnEnable: false,
    build: (l) => ({
      name: T(l, 'Maintenance nocturne hôtes Linux', 'Nightly Linux hosts maintenance'),
      description: T(l, 'Chaque dimanche à 3 h : relevé des mises à jour de sécurité d\'un hôte Linux (dupliquez l\'étape par hôte).', 'Every Sunday at 3 am: security updates check on a Linux host (duplicate the step per host).'),
      category: 'maintenance', cooldownSec: 0, maxExecutionsPerHour: 2, executionDepthLimit: 1,
      trigger: { type: 'schedule', cron: '0 3 * * 0' },
      conditions: { operator: 'AND', items: [] },
      actions: [
        { stepId: 'check', name: T(l, 'Mises à jour de sécurité', 'Security updates'), type: 'mcp_tool', onError: 'continue', toolName: 'linux_host_monitor_check_available_updates', instanceId: '', arguments: { securityOnly: true } },
        { stepId: 'done', name: T(l, 'Terminé', 'Done'), type: 'notification', onError: 'continue', severity: 'info', title: T(l, 'Maintenance nocturne', 'Nightly maintenance'), message: T(l, 'Relevé des mises à jour de sécurité terminé : voir l\'historique.', 'Security updates check finished: see history.') },
      ],
    }),
  },
  {
    id: 'safe-emergency-shutdown', category: 'energy', icon: 'power', needs: ['instanceId', 'dataset', 'node', 'vmid'], confirmOnEnable: true,
    build: (l) => ({
      name: T(l, 'Arrêt d\'urgence sécurisé', 'Safe emergency shutdown'),
      description: T(l, 'Macro manuelle : snapshot TrueNAS, pause, puis arrêt propre d\'une VM non critique (à dupliquer par VM).', 'Manual macro: TrueNAS snapshot, pause, then clean shutdown of a non-critical VM (duplicate per VM).'),
      category: 'energy', cooldownSec: 0, maxExecutionsPerHour: 3, executionDepthLimit: 1, pinned: true,
      trigger: { type: 'manual' },
      conditions: { operator: 'AND', items: [] },
      actions: [
        { stepId: 'snapshot', name: 'Snapshot ZFS', type: 'mcp_tool', onError: 'stop', toolName: 'truenas_create_zfs_snapshot', instanceId: '', arguments: { dataset: '', snapshotName: 'emergency-{{now}}' } },
        { stepId: 'wait', name: T(l, 'Pause', 'Pause'), type: 'delay', onError: 'stop', seconds: 15 },
        { stepId: 'vm', name: T(l, 'Arrêt de la VM', 'Shut down VM'), type: 'mcp_tool', onError: 'continue', toolName: 'proxmox_ve_guest_power', instanceId: '', arguments: { node: '', type: 'qemu', action: 'shutdown' } },
        { stepId: 'notify', name: T(l, 'Notifier', 'Notify'), type: 'notification', onError: 'continue', severity: 'warning', title: T(l, 'Arrêt d\'urgence exécuté', 'Emergency shutdown executed'), message: T(l, 'Snapshot créé puis arrêt demandé.', 'Snapshot created then shutdown requested.') },
      ],
    }),
  },
];

export const blueprintMeta = () => BLUEPRINTS.map(({ id, category, icon, needs, confirmOnEnable }) => ({ id, category, icon, needs, confirmOnEnable }));
export const placeholderUrl = (url) => /\.invalid(?:[:/]|$)/i.test(String(url));
