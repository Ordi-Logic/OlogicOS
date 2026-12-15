// Profils d'utilisation proposés par l'assistant : réglages de départ + modules recommandés (informatif pour l'UI).
// Les modules à instance unique (singleton) sont déjà semés au démarrage par le cœur ; le profil ne fait que régler l'échelle.
export const PROFILES = {
  homelab: {
    settings: { scheduler: { maxConcurrentJobs: 8 }, general: { metricsRetentionDays: 7, eventsRetentionDays: 30 } },
    recommended: ['ping-monitor', 'proxmox-ve', 'home-assistant', 'linux-host-monitor', 'docker-manager', 'adguard-home'],
  },
  smb: {
    settings: { scheduler: { maxConcurrentJobs: 12 }, general: { metricsRetentionDays: 14, eventsRetentionDays: 60 } },
    recommended: ['ping-monitor', 'proxmox-ve', 'opnsense', 'linux-host-monitor', 'backup-monitor', 'network-devices', 'incident-center'],
  },
  msp: {
    settings: { scheduler: { maxConcurrentJobs: 24 }, general: { metricsRetentionDays: 30, eventsRetentionDays: 90 } },
    recommended: ['ping-monitor', 'opnsense', 'proxmox-ve', 'network-devices', 'backup-monitor', 'incident-center', 'report-builder', 'automation-engine'],
  },
};
export const PROFILE_IDS = Object.keys(PROFILES);
