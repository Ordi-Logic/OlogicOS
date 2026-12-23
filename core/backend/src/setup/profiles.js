// Profils d'utilisation proposés par l'assistant : réglages de départ + modules optionnels précochés à l'étape « Modules » (s'ils sont absents).
// Les modules à instance unique (singleton) sont déjà semés au démarrage par le cœur ; le profil ne fait que régler l'échelle.
const SMB = ['proxmox-ve', 'ping-monitor', 'network-scanner', 'network-devices', 'backup-monitor', 'windows', 'smb-server'];

export const PROFILES = {
  homelab: {
    settings: { scheduler: { maxConcurrentJobs: 8 }, general: { metricsRetentionDays: 7, eventsRetentionDays: 30 } },
    modules: ['proxmox-ve', 'ping-monitor', 'network-scanner', 'opnsense', 'adguard-home', 'home-assistant', 'web-server'],
  },
  smb: {
    settings: { scheduler: { maxConcurrentJobs: 12 }, general: { metricsRetentionDays: 14, eventsRetentionDays: 60 } },
    modules: SMB,
  },
  msp: {
    settings: { scheduler: { maxConcurrentJobs: 24 }, general: { metricsRetentionDays: 30, eventsRetentionDays: 90 } },
    modules: [...SMB, 'network-topology', 'report-builder', 'ssh-bastion', 'server-oob', 'automation-engine'],
  },
};
export const PROFILE_IDS = Object.keys(PROFILES);
