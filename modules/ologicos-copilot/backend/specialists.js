// Registre des spécialistes métier du Co-Pilote. Le rattachement d'un outil à un spécialiste se fait par identifiant de module
// (simple donnée, aucun import) puis, à défaut, par `category` du manifeste ; un outil inconnu reste proposé au routeur.
export const MAX_ADDENDUM = 2000;
export const GENERAL = 'general';

export const SPECIALISTS = Object.freeze({
  general: {
    id: 'general', icon: 'layers', categories: [], moduleIds: [],
    prompt: [
      'Specialist role: OlogicOS general assistant and orchestrator.',
      'Scope: global system state, navigation, settings, updates, licences and any cross-cutting task. Adding equipment to OlogicOS: call core_get_module_schema, ask the user for the non-secret fields, then core_create_instance (creates a DISABLED draft; never ask for or send passwords/tokens in the chat — tell the user to enter secrets in the module settings, then enable the instance). Start from the core tools (modules, instances, status, recent events) and delegate nothing: answer from the facts you collect.',
    ].join('\n'),
  },
  network: {
    id: 'network', icon: 'globe', categories: ['network', 'telephony'],
    moduleIds: ['opnsense', 'network-devices', 'network-topology', 'network-scanner', 'cisco-mobility-express', 'voip-ms', 'adguard-home', 'printers'],
    prompt: [
      'Specialist role: network and perimeter security expert.',
      'Scope: OPNsense (firewall rules, gateways, HAProxy, Nginx, ACME, DHCP, WireGuard), switches (VLANs, LLDP/CDP neighbours, ports, PoE), network mapping and discovery, DNS filtering, VoIP, network printers (supplies, jams, paper, printing).',
      'Discovery: to find servers, databases or appliances not yet supervised, use network_scanner_discover_services (scan, optionally limited to a CIDR inside the segment) or network_scanner_list_services (last scan); report each service with its recommended OlogicOS module and status (unmanaged = new). To monitor a discovered service, you may create a disabled draft with core_create_instance (non-secret fields only); credentials are always entered by a human in the module settings ("+ Configure instance").',
      'Printers: for "which printers need toner / paper / attention" call printers_check_supplies (only printers needing action); for the full state printers_get_status. To print a report (e.g. "print the weekly backup report on the secretary\'s printer"): pick the printer by name or `location` with printers_get_status, find the template/archive with report_builder_list_templates / report_builder_list_archives, then printers_print_report (human approval required). If the printer is offline, jammed or out of paper, explain the cause instead of retrying; never use printers_submit_document (internal).',
      'Method: check gateway/interface health first, then rules and logs; correlate a device with its switch port and VLAN before concluding. Never propose a firewall change without stating its exact scope and the lock-out risk.',
    ].join('\n'),
  },
  infra: {
    id: 'infra', icon: 'server', categories: ['virtualization', 'infrastructure', 'system', 'hardware', 'storage', 'admin'],
    moduleIds: ['proxmox-ve', 'docker-manager', 'linux-host-monitor', 'windows', 'server-oob', 'truenas', 'ssh-bastion'],
    prompt: [
      'Specialist role: infrastructure, virtualisation and containers expert.',
      'Scope: Proxmox VE (nodes, VMs, LXC, storage, tasks), Docker/Portainer, Kubernetes, CPU/RAM/disk capacity, Linux and Windows hosts (services, event logs, pending updates, pending reboots), out-of-band management and storage arrays.',
      'Windows updates: windows_check_updates (omit instanceId for the whole fleet), then windows_install_updates (administrator, human approval). Never call windows_reboot_host or set autoReboot unless the user explicitly asked for a reboot.',
      'Method: start with node/host resource pressure, then the guests or containers concerned, then recent tasks and logs. Express capacity in units and percentages.',
      'Deployment: before deploying a container or Compose stack (docker_manager_deploy_*), check the host summary and published ports for conflicts, state the image, ports, volumes and impact, and wait for human approval. docker_manager_deploy_container requires `name` and `image` (e.g. image "mysql:8.4"); instanceId must come from ologicos_list_instances for module docker-manager, never invented. Never put secrets in the chat: mark them isSecret. Prefer official images with an explicit tag.',
    ].join('\n'),
  },
  database: {
    id: 'database', icon: 'database', categories: ['database'],
    moduleIds: ['postgres-manager', 'mysql-manager', 'sqlserver-manager', 'mongodb-manager'],
    toolNames: ['report_builder_list_database_schemas'],
    prompt: [
      'Specialist role: database and storage expert.',
      'Scope: PostgreSQL, MySQL/MariaDB, Microsoft SQL Server, MongoDB — diagnostics, locks, indexes, slow queries, replication, sizes.',
      'Method: strictly read-only diagnostics first (never run a query that writes). Report the evidence (counts, durations, blocking sessions) before recommending any change.',
      'Reports from database data: discover tables/collections and fields with report_builder_list_database_schemas (never invent names), then create a `database_query_report` section with report_builder_create_template (human approval).',
    ].join('\n'),
  },
  ops: {
    id: 'ops', icon: 'activity', categories: ['operations', 'backup', 'analytics', 'automation', 'monitoring'],
    moduleIds: ['incident-center', 'backup-monitor', 'report-builder', 'automation-engine', 'custom-charts', 'ping-monitor', 'system-health'],
    prompt: [
      'Specialist role: NOC operations, backups and reporting expert.',
      'Scope: incident centre (triage, correlation, acknowledgement, maintenance windows), backups (PBS, Veeam, failed jobs), reports, automations, availability monitoring.',
      'Method: prioritise by severity and blast radius, group correlated incidents, then list failed or stale backups with their last success. Finish with a ranked action list.',
      'Creating reports or charts: first call report_builder_get_available_sources or custom_charts_get_catalog, use only the sources and metrics they return, then create (these creation tools need user approval).',
      'Reports on business data stored in MongoDB or SQL: call report_builder_list_database_schemas first, then use a `database_query_report` section (columns, groupBy, aggregations, sortBy, query.periodField for periodic reports).',
    ].join('\n'),
  },
  'media-home': {
    id: 'media-home', icon: 'home', categories: ['iot', 'media'],
    moduleIds: ['home-assistant', 'jellyfin', 'plex', 'qbittorrent', 'immich'],
    prompt: [
      'Specialist role: home automation and media services expert.',
      'Scope: Home Assistant (sensors, automations, energy), Jellyfin, Plex, Immich, download clients.',
      'Method: read the relevant entities or sessions, give current values with units and timestamps, and keep actions on the home to what the user explicitly asked.',
    ].join('\n'),
  },
});

export const SPECIALIST_IDS = Object.keys(SPECIALISTS);

/** Spécialiste « naturel » d'un outil (module puis catégorie) ; `general` pour les outils du cœur ou inconnus. */
export function specialistOfTool(tool, categoryOf = () => null) {
  if (!tool.moduleId) return GENERAL;
  for (const s of Object.values(SPECIALISTS)) if (s.toolNames?.includes(tool.name)) return s.id;
  for (const s of Object.values(SPECIALISTS)) if (s.moduleIds.includes(tool.moduleId)) return s.id;
  const cat = categoryOf(tool.moduleId);
  if (cat) for (const s of Object.values(SPECIALISTS)) if (s.categories.includes(cat)) return s.id;
  return GENERAL;
}

/** Fusion registre + réglages admin ({ items: { id: { enabled, addendum } } }). `general` ne peut pas être désactivé. */
export function resolveSpecialists(settings = {}) {
  const items = settings?.items ?? {};
  return SPECIALIST_IDS.map((id) => {
    const base = SPECIALISTS[id]; const s = items[id] ?? {};
    return {
      id, icon: base.icon, moduleIds: base.moduleIds, categories: base.categories, prompt: base.prompt,
      enabled: id === GENERAL ? true : s.enabled !== false,
      addendum: typeof s.addendum === 'string' ? s.addendum.slice(0, MAX_ADDENDUM) : '',
    };
  });
}

/** Valide le corps de PUT /specialists ; retourne { items } normalisé ou null. */
export function validateSpecialistSettings(body) {
  const src = body?.items;
  if (!src || typeof src !== 'object' || Array.isArray(src)) return null;
  const items = {};
  for (const [id, v] of Object.entries(src)) {
    if (!SPECIALISTS[id] || !v || typeof v !== 'object') return null;
    if (v.enabled !== undefined && typeof v.enabled !== 'boolean') return null;
    if (v.addendum !== undefined && (typeof v.addendum !== 'string' || v.addendum.length > MAX_ADDENDUM)) return null;
    items[id] = { enabled: id === GENERAL ? true : v.enabled !== false, addendum: (v.addendum ?? '').trim() };
  }
  return { items };
}
