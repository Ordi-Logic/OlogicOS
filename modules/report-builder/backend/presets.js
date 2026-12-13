// Modèles prédéfinis (données). Ils ne sont écrits en base que lorsque l'utilisateur les clone.
const L = (fr, en) => ({ fr, en });
const base = { favorite: false, schedule: { enabled: false, frequency: 'monthly', dayOfWeek: 1, dayOfMonth: 1, hour: 6, periodDays: 30 } };
const brand = (fr, en, sfr, sen, extra = {}) => ({ title: L(fr, en), subtitle: L(sfr, sen), logo: 'default', orientation: 'portrait', format: 'A4', toc: true, footerPagination: true, ...extra });
const sec = (id, type, config, title) => ({ id, type, config, ...(title ? { title } : {}) });

export const PRESETS = [
  {
    presetId: 'monthly-infrastructure-audit', ...base, category: 'infrastructure',
    name: L('Audit mensuel d\'infrastructure', 'Monthly infrastructure audit'),
    description: 'Parc de VMs/CTs, stockages, sauvegardes, certificats et alertes du mois.',
    branding: brand('Audit mensuel d\'infrastructure', 'Monthly infrastructure audit', 'Synthèse de santé du parc', 'Platform health summary'),
    sections: [
      sec('summary', 'executive-summary', { markdown: '', ai: true }, L('Synthèse', 'Executive summary')),
      sec('kpis', 'kpi-grid', { items: [{ sourceId: 'proxmox-guests', kpi: 'guestsRunning' }, { sourceId: 'proxmox-cluster', kpi: 'clusterCpu' }, { sourceId: 'proxmox-cluster', kpi: 'clusterMem' }, { sourceId: 'backup-noncompliant', kpi: 'compliancePct' }, { sourceId: 'opnsense-certs', kpi: 'certsValid' }] }, L('Indicateurs clés', 'Key indicators')),
      sec('guests', 'module-table', { sourceId: 'proxmox-guests', columns: ['name', 'node', 'type', 'status', 'cpuPct', 'memPct', 'uptimeSec'], limit: 200 }, L('Machines virtuelles et conteneurs', 'Virtual machines and containers')),
      sec('storages', 'module-table', { sourceId: 'proxmox-cluster', columns: ['id', 'type', 'status', 'pct'], limit: 50 }, L('Stockages', 'Storages')),
      sec('alerts', 'alerts-digest', { modules: [], minSeverity: 'warning' }, L('Alertes de la période', 'Alerts for the period')),
      sec('notes', 'text-notes', { markdown: '' }, L('Notes et recommandations', 'Notes and recommendations')),
    ],
    schedule: { ...base.schedule, enabled: false },
  },
  {
    presetId: 'backup-compliance-rpo', ...base, category: 'backup-compliance',
    name: L('Conformité des sauvegardes & RPO', 'Backup compliance & RPO'),
    description: 'Actifs non conformes, âge du dernier succès, échecs récents et occupation des datastores.',
    branding: brand('Conformité des sauvegardes & RPO', 'Backup compliance & RPO', 'Respect des objectifs de point de récupération', 'Recovery point objective adherence'),
    sections: [
      sec('summary', 'executive-summary', { markdown: '', ai: true }, L('Synthèse', 'Executive summary')),
      sec('kpis', 'kpi-grid', { items: [{ sourceId: 'backup-noncompliant', kpi: 'compliancePct' }, { sourceId: 'backup-noncompliant', kpi: 'assetsProtected' }, { sourceId: 'backup-noncompliant', kpi: 'nonCompliant' }, { sourceId: 'backup-failures', kpi: 'failures' }] }, L('Indicateurs clés', 'Key indicators')),
      sec('noncompliant', 'module-table', { sourceId: 'backup-noncompliant', columns: ['name', 'type', 'state', 'reason', 'lastSuccessAt', 'rpoAgeH'], limit: 200 }, L('Actifs non conformes', 'Non-compliant assets')),
      sec('failures', 'module-table', { sourceId: 'backup-failures', columns: ['assetId', 'kind', 'store', 'startedAt', 'error'], limit: 100 }, L('Échecs récents', 'Recent failures')),
      sec('stores', 'module-table', { sourceId: 'backup-datastores', columns: ['store', 'usedPct', 'dedupFactor', 'alert'], limit: 50 }, L('Datastores', 'Datastores')),
      sec('alerts', 'alerts-digest', { modules: ['backup-monitor'], minSeverity: 'warning' }, L('Alertes de sauvegarde', 'Backup alerts')),
    ],
    schedule: { ...base.schedule, frequency: 'weekly', periodDays: 7 },
  },
  {
    presetId: 'network-security-ssl', ...base, category: 'security-network',
    name: L('Bilan sécurité réseau & certificats SSL', 'Network security & SSL certificates review'),
    description: 'Certificats ACME, interfaces du pare-feu, anomalies de topologie et alertes.',
    branding: brand('Bilan sécurité réseau & certificats SSL', 'Network security & SSL certificates review', 'État du périmètre réseau', 'Network perimeter status'),
    sections: [
      sec('summary', 'executive-summary', { markdown: '', ai: true }, L('Synthèse', 'Executive summary')),
      sec('kpis', 'kpi-grid', { items: [{ sourceId: 'opnsense-certs', kpi: 'certsTotal' }, { sourceId: 'opnsense-certs', kpi: 'certsExpiring' }, { sourceId: 'network-summary', kpi: 'linksDown' }, { sourceId: 'network-summary', kpi: 'anomalies' }] }, L('Indicateurs clés', 'Key indicators')),
      sec('certs', 'module-table', { sourceId: 'opnsense-certs', columns: ['commonName', 'ca', 'status', 'daysLeft', 'expiresAt'], limit: 100 }, L('Certificats ACME', 'ACME certificates')),
      sec('ifaces', 'module-table', { sourceId: 'opnsense-interfaces', columns: ['descr', 'status', 'ipv4', 'rxBps', 'txBps', 'errIn', 'errOut'], limit: 50 }, L('Interfaces du pare-feu', 'Firewall interfaces')),
      sec('anomalies', 'module-table', { sourceId: 'network-summary', columns: ['type', 'severity', 'message'], limit: 50 }, L('Anomalies de topologie', 'Topology anomalies')),
      sec('alerts', 'alerts-digest', { modules: ['opnsense', 'network-topology'], minSeverity: 'warning' }, L('Alertes réseau', 'Network alerts')),
    ],
    schedule: { ...base.schedule, frequency: 'monthly', periodDays: 30 },
  },
  {
    presetId: 'energy-thermal', ...base, category: 'energy-ops',
    name: L('Rapport énergétique & thermique', 'Energy & thermal report'),
    description: 'Puissance, températures et consommation PoE sur la période.',
    branding: brand('Rapport énergétique & thermique', 'Energy & thermal report', 'Consommation et conditions thermiques', 'Consumption and thermal conditions', { orientation: 'landscape' }),
    sections: [
      sec('summary', 'executive-summary', { markdown: '', ai: true }, L('Synthèse', 'Executive summary')),
      sec('kpis', 'kpi-grid', { items: [{ sourceId: 'ha-energy', kpi: 'powerNow' }, { sourceId: 'ha-energy', kpi: 'maxTemp' }, { sourceId: 'ha-energy', kpi: 'haAlerts' }, { sourceId: 'network-summary', kpi: 'poeTotal' }] }, L('Indicateurs clés', 'Key indicators')),
      sec('temps', 'module-table', { sourceId: 'ha-energy', columns: ['name', 'state', 'unit', 'area'], limit: 50 }, L('Températures', 'Temperatures')),
      sec('alerts', 'alerts-digest', { modules: ['home-assistant'], minSeverity: 'warning' }, L('Alertes capteurs', 'Sensor alerts')),
      sec('notes', 'text-notes', { markdown: '' }, L('Notes', 'Notes')),
    ],
    schedule: { ...base.schedule, frequency: 'weekly', periodDays: 7 },
  },
];
export const findPreset = (id) => PRESETS.find((p) => p.presetId === id) ?? null;
