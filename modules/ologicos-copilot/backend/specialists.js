// Registre des spécialistes métier du Co-Pilote : défauts intégrés (réinitialisables) + spécialistes personnalisés créés par l'admin
// (collection `settings`, `_id:'specialists'`). Le rattachement d'un outil à un spécialiste se fait par nom d'outil, puis identifiant de
// module (simple donnée, aucun import), puis `category` du manifeste ; un outil inconnu reste proposé au routeur.
export const GENERAL = 'general';
export const MAX_PROMPT = 4000;
export const MAX_SPECIALISTS = 20;
export const SPECIALIST_ID = /^[a-z0-9][a-z0-9-]{1,31}$/;
export const SPECIALIST_ICONS = Object.freeze(['layers', 'globe', 'server', 'database', 'activity', 'home', 'shield', 'cpu', 'cloud', 'wrench', 'bell', 'folder']);

const DEFAULTS = Object.freeze({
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
    id: 'infra', icon: 'server', recipeIds: ['provision-test-service'], categories: ['virtualization', 'infrastructure', 'system', 'hardware', 'storage', 'admin'],
    moduleIds: ['proxmox-ve', 'docker-manager', 'linux-host-monitor', 'windows', 'server-oob', 'truenas', 'ceph', 'ssh-bastion', 'nodejs-pm2'],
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
    moduleIds: ['postgres-manager', 'mysql-manager', 'sqlserver-manager', 'oracle-manager', 'mongodb-manager'],
    toolNames: ['report_builder_list_database_schemas'],
    prompt: [
      'Specialist role: database and storage expert.',
      'Scope: PostgreSQL, MySQL/MariaDB, Microsoft SQL Server, Oracle Database, MongoDB — diagnostics, locks, indexes, slow queries, replication, sizes.',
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


export const SPECIALISTS = DEFAULTS; // alias historique (défauts intégrés)
export const SPECIALIST_IDS = Object.keys(DEFAULTS);

const list = (v, max = 100) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x.length > 0 && x.length <= 80))].slice(0, max) : []);
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Modèle dédié d'un spécialiste : `null` = même modèle que l'assistant. La clé API est scellée par la couche de stockage. */
export function normalizeModel(m) {
  if (!m || typeof m !== 'object' || m.sameAsMain !== false) return null;
  const t = Number(m.temperature);
  return {
    sameAsMain: false,
    providerType: ['ollama', 'openai-compatible', 'anthropic'].includes(m.providerType) ? m.providerType : 'ollama',
    baseUrl: text(m.baseUrl, 300), modelName: text(m.modelName, 120),
    temperature: Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0.2,
    ...(typeof m.apiKey === 'string' && m.apiKey ? { apiKey: m.apiKey.slice(0, 500) } : {}),
  };
}

const withDefaults = (base, s = {}) => ({
  id: base.id, builtin: true, icon: s.icon ?? base.icon, name: s.name ?? null,
  prompt: typeof s.prompt === 'string' && s.prompt.trim() ? s.prompt : base.prompt,
  categories: s.categories ?? base.categories, moduleIds: s.moduleIds ?? base.moduleIds,
  toolNames: s.toolNames ?? base.toolNames ?? [], recipeIds: s.recipeIds ?? base.recipeIds ?? [],
  enabled: base.id === GENERAL ? true : s.enabled !== false, model: normalizeModel(s.model), customized: Object.keys(s).length > 0,
});

/** Ancien format `{ id: { enabled, addendum } }` → entrées du nouveau format (l'addendum est ajouté au prompt du défaut). */
export function legacyToList(items) {
  if (!items || typeof items !== 'object') return [];
  return Object.entries(items).filter(([id, v]) => DEFAULTS[id] && v && typeof v === 'object').map(([id, v]) => ({
    id, enabled: v.enabled !== false,
    ...(typeof v.addendum === 'string' && v.addendum.trim() ? { prompt: `${DEFAULTS[id].prompt}\n${v.addendum.trim()}`.slice(0, MAX_PROMPT) } : {}),
  }));
}

/**
 * Fusion défauts + document stocké. Ancien format `{ items: { id: { enabled, addendum } } }` converti à la lecture
 * (l'addendum est ajouté au prompt du défaut). `general` ne peut pas être désactivé.
 */
export function resolveSpecialists(doc = {}) {
  const stored = new Map();
  if (Array.isArray(doc?.list)) {
    for (const s of doc.list) if (s && typeof s.id === 'string') stored.set(s.id, s);
  } else for (const e of legacyToList(doc?.items)) stored.set(e.id, e);
  const out = SPECIALIST_IDS.map((id) => withDefaults(DEFAULTS[id], stored.get(id)));
  for (const s of stored.values()) {
    if (DEFAULTS[s.id]) continue;
    out.push({
      id: s.id, builtin: false, icon: s.icon ?? 'layers', name: s.name ?? null, prompt: text(s.prompt, MAX_PROMPT),
      categories: list(s.categories), moduleIds: list(s.moduleIds), toolNames: list(s.toolNames, 200), recipeIds: list(s.recipeIds, 50),
      enabled: s.enabled !== false, model: normalizeModel(s.model), customized: true,
    });
  }
  return out;
}

/** Spécialiste « naturel » d'un outil (nom, module, puis catégorie) parmi `all` (défauts si omis) ; `general` pour les outils du cœur ou inconnus. */
export function specialistOfTool(tool, categoryOf = () => null, all = Object.values(DEFAULTS)) {
  if (!tool.moduleId) return GENERAL;
  const act = all.filter((s) => s.enabled !== false);
  for (const s of act) if (s.toolNames?.includes(tool.name)) return s.id;
  for (const s of act) if (s.moduleIds.includes(tool.moduleId)) return s.id;
  const cat = categoryOf(tool.moduleId);
  if (cat) for (const s of act) if (s.categories.includes(cat)) return s.id;
  return GENERAL;
}

/** Valide un spécialiste (corps de PUT /specialists/:id) ; retourne { specialist } normalisé ou { error }. */
export function validateSpecialist(id, body, { builtin = false } = {}) {
  if (!SPECIALIST_ID.test(id)) return { error: 'invalid_specialist_id' };
  const b = body && typeof body === 'object' ? body : {};
  if (b.prompt !== undefined && (typeof b.prompt !== 'string' || b.prompt.length > MAX_PROMPT)) return { error: 'invalid_specialist' };
  if (!builtin && !(typeof b.prompt === 'string' && b.prompt.trim())) return { error: 'invalid_specialist' };
  if (b.enabled !== undefined && typeof b.enabled !== 'boolean') return { error: 'invalid_specialist' };
  let name = null;
  if (b.name != null) {
    if (typeof b.name !== 'object') return { error: 'invalid_specialist' };
    name = { fr: text(b.name.fr, 60).trim(), en: text(b.name.en, 60).trim() };
    if (!name.fr && !name.en) name = null;
    else { name.fr ||= name.en; name.en ||= name.fr; }
  }
  if (!builtin && !name) return { error: 'invalid_specialist' };
  const icon = SPECIALIST_ICONS.includes(b.icon) ? b.icon : undefined;
  const s = {
    id, ...(name ? { name } : {}), ...(icon ? { icon } : {}),
    ...(b.prompt !== undefined ? { prompt: b.prompt.trim() } : {}),
    categories: list(b.categories), moduleIds: list(b.moduleIds), toolNames: list(b.toolNames, 200), recipeIds: list(b.recipeIds, 50),
    enabled: id === GENERAL ? true : b.enabled !== false,
    ...(b.model !== undefined ? { model: normalizeModel(b.model) } : {}),
  };
  return { specialist: s };
}

/** Vue publique (sans secret) : prompt et modèle réservés aux admin/opérateurs par l'appelant. */
export const publicSpecialist = (s, { full = false } = {}) => ({
  id: s.id, builtin: s.builtin, icon: s.icon, name: s.name, enabled: s.enabled, moduleIds: s.moduleIds, categories: s.categories,
  ...(full ? {
    prompt: s.prompt, toolNames: s.toolNames, recipeIds: s.recipeIds, customized: s.customized,
    defaultPrompt: DEFAULTS[s.id]?.prompt ?? null,
    model: s.model ? { ...s.model, apiKey: s.model.apiKey ? '********' : undefined } : null,
  } : {}),
});
