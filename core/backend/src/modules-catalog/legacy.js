// Modules optionnels livrés avec le cœur jusqu'en 0.22. LISTE FIGÉE : elle sert une seule fois, à rendre aux installations
// existantes ceux que la 0.23 ne contient plus (image Docker, conteneur recréé, `git pull`). Un nouveau module n'y figure jamais.
const BY_EDITION = {
  homelab: ['adguard-home', 'cloudflare', 'docker-manager', 'ftp-server', 'home-assistant', 'immich', 'it-tools', 'jellyfin', 'linux-host-monitor', 'network-scanner', 'opnsense', 'ping-monitor', 'plex', 'printers', 'proxmox-ve', 'qbittorrent', 'seaweedfs', 'truenas', 'voip-ms', 'web-server', 'wordpress'],
  pro: ['automation-engine', 'backup-monitor', 'cisco-mobility-express', 'custom-charts', 'mongodb-manager', 'mysql-manager', 'network-devices', 'network-topology', 'nfs-server', 'nodejs-pm2', 'postgres-manager', 'report-builder', 'server-oob', 'sftp-server', 'smb-server', 'sqlserver-manager', 'ssh-bastion', 'tftp-server', 'traefik', 'windows'],
  enterprise: ['ceph', 'oracle-manager'],
};
export const LEGACY_MODULES = Object.fromEntries(Object.entries(BY_EDITION).flatMap(([edition, ids]) => ids.map((id) => [id, edition])));
