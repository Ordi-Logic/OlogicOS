// Base de connaissance : données pures (aucune E/S, aucun texte localisé).
// Les descriptions humaines vivent dans locales/{fr,en}.json sous `ports.<port>` ; ici seuls
// les noms propres de services, la catégorie et le niveau de risque.
// Risque : info | low | medium | high. `high` = protocole en clair ou service sensible rarement à exposer.
// `udp: true` = informatif seulement (le moteur natif ne scanne pas l'UDP).
export const CATEGORIES = ['web', 'remote-access', 'database', 'virtualization', 'network-mgmt', 'storage', 'media', 'iot', 'other'];
export const RISKS = ['info', 'low', 'medium', 'high'];

const p = (name, category, risk = 'info', extra = {}) => ({ name, category, risk, ...extra });

export const PORTS = {
  7: p('Echo', 'other', 'low'), 21: p('FTP', 'storage', 'high', { cleartext: true }), 22: p('SSH', 'remote-access', 'low'),
  23: p('Telnet', 'remote-access', 'high', { cleartext: true }), 25: p('SMTP', 'other', 'low'), 53: p('DNS', 'network-mgmt', 'info'),
  67: p('DHCP', 'network-mgmt', 'info', { udp: true }), 69: p('TFTP', 'network-mgmt', 'high', { udp: true, cleartext: true }),
  80: p('HTTP', 'web', 'low', { web: 'http' }), 88: p('Kerberos', 'network-mgmt', 'info'), 110: p('POP3', 'other', 'medium', { cleartext: true }),
  111: p('RPCbind', 'storage', 'medium'), 123: p('NTP', 'network-mgmt', 'info', { udp: true }), 135: p('MS-RPC', 'network-mgmt', 'medium'),
  137: p('NetBIOS-NS', 'network-mgmt', 'medium', { udp: true }), 139: p('NetBIOS-SSN', 'storage', 'medium'), 143: p('IMAP', 'other', 'medium', { cleartext: true }),
  161: p('SNMP', 'network-mgmt', 'medium', { udp: true }), 162: p('SNMP-Trap', 'network-mgmt', 'info', { udp: true }),
  179: p('BGP', 'network-mgmt', 'low'), 389: p('LDAP', 'network-mgmt', 'medium', { cleartext: true }), 443: p('HTTPS', 'web', 'info', { web: 'https' }),
  445: p('SMB', 'storage', 'medium'), 465: p('SMTPS', 'other', 'info'), 514: p('Syslog', 'network-mgmt', 'low', { udp: true }),
  515: p('LPD', 'iot', 'medium'), 548: p('AFP', 'storage', 'medium'), 554: p('RTSP', 'media', 'medium'), 587: p('SMTP-Submission', 'other', 'info'),
  623: p('IPMI', 'network-mgmt', 'high', { udp: true }), 631: p('IPP/CUPS', 'iot', 'low', { web: 'http' }), 636: p('LDAPS', 'network-mgmt', 'info'),
  873: p('rsync', 'storage', 'medium'), 993: p('IMAPS', 'other', 'info'), 995: p('POP3S', 'other', 'info'),
  1433: p('SQL Server', 'database', 'high'), 1521: p('Oracle DB', 'database', 'high'), 1723: p('PPTP', 'remote-access', 'high'),
  1883: p('MQTT', 'iot', 'medium', { cleartext: true }), 1900: p('UPnP/SSDP', 'iot', 'medium', { udp: true }), 2049: p('NFS', 'storage', 'medium'),
  2375: p('Docker API', 'virtualization', 'high', { cleartext: true }), 2376: p('Docker API (TLS)', 'virtualization', 'medium'),
  3000: p('HTTP alt (3000)', 'web', 'low', { web: 'http' }), 3128: p('Squid proxy', 'network-mgmt', 'medium'), 3306: p('MySQL/MariaDB', 'database', 'high'),
  3389: p('RDP', 'remote-access', 'high'), 3478: p('STUN/TURN', 'network-mgmt', 'info', { udp: true }), 5000: p('HTTP alt (5000)', 'web', 'low', { web: 'http' }),
  5001: p('Synology DSM (HTTPS)', 'storage', 'info', { web: 'https' }), 5060: p('SIP', 'iot', 'medium'), 5353: p('mDNS', 'network-mgmt', 'info', { udp: true }),
  5432: p('PostgreSQL', 'database', 'high'), 5601: p('Kibana', 'web', 'medium', { web: 'http' }), 5672: p('AMQP', 'other', 'medium'),
  5900: p('VNC', 'remote-access', 'high', { cleartext: true }), 5985: p('WinRM', 'remote-access', 'medium', { web: 'http' }), 5986: p('WinRM (TLS)', 'remote-access', 'low', { web: 'https' }),
  6379: p('Redis', 'database', 'high', { cleartext: true }), 6443: p('Kubernetes API', 'virtualization', 'medium', { web: 'https' }),
  7080: p('HTTP alt (7080)', 'web', 'low', { web: 'http' }), 8000: p('HTTP alt (8000)', 'web', 'low', { web: 'http' }), 8006: p('Proxmox VE', 'virtualization', 'low', { web: 'https' }),
  8007: p('Proxmox Backup Server', 'storage', 'low', { web: 'https' }), 8080: p('HTTP alt (8080)', 'web', 'low', { web: 'http' }), 8081: p('HTTP alt (8081)', 'web', 'low', { web: 'http' }),
  8086: p('InfluxDB', 'database', 'medium', { web: 'http' }), 8096: p('Jellyfin', 'media', 'info', { web: 'http' }), 8123: p('Home Assistant', 'iot', 'info', { web: 'http' }),
  8200: p('Plex DLNA / Vault', 'media', 'info', { web: 'http' }), 8443: p('HTTPS alt (8443)', 'web', 'info', { web: 'https' }), 8883: p('MQTT (TLS)', 'iot', 'info'),
  8888: p('HTTP alt (8888)', 'web', 'low', { web: 'http' }), 9000: p('Portainer / HTTP alt', 'virtualization', 'low', { web: 'http' }),
  9090: p('Prometheus / Cockpit', 'network-mgmt', 'low', { web: 'http' }), 9100: p('Node exporter / JetDirect', 'network-mgmt', 'low', { web: 'http' }),
  9200: p('Elasticsearch', 'database', 'high', { web: 'http' }), 9443: p('Portainer (HTTPS)', 'virtualization', 'low', { web: 'https' }),
  10000: p('Webmin', 'network-mgmt', 'medium', { web: 'https' }), 11211: p('Memcached', 'database', 'high'), 19999: p('Netdata', 'network-mgmt', 'low', { web: 'http' }),
  27017: p('MongoDB', 'database', 'high'), 32400: p('Plex', 'media', 'info', { web: 'http' }), 51820: p('WireGuard', 'remote-access', 'info', { udp: true }),
};

export const TLS_PORTS = new Set(Object.entries(PORTS).filter(([, v]) => v.web === 'https').map(([k]) => Number(k)));

export function describePort(port) {
  const e = PORTS[port];
  return e ? { serviceName: e.name, category: e.category, riskLevel: e.risk, cleartext: e.cleartext === true } : { serviceName: 'unknown', category: 'other', riskLevel: 'info', cleartext: false };
}

/**
 * Règles d'identification applicative. Première règle qui correspond gagne.
 * `match` : toutes les clés présentes doivent correspondre (RegExp, insensible à la casse).
 *   title | server | cert (sujet+SAN+émetteur) | banner | body | header:<nom> ; `ports` limite aux ports listés.
 * `confidence` : high (titre/certificat/en-tête propre) | low (port seul, produit serveur générique).
 */
export const APP_RULES = [
  { app: 'Proxmox Backup Server', category: 'storage', match: { title: /proxmox backup server/ } },
  { app: 'Proxmox VE', category: 'virtualization', match: { title: /proxmox (virtual environment|ve)/ } },
  { app: 'OPNsense', category: 'network-mgmt', match: { title: /opnsense/ } },
  { app: 'OPNsense', category: 'network-mgmt', match: { cert: /opnsense/ } },
  { app: 'pfSense', category: 'network-mgmt', match: { title: /pfsense/ } },
  { app: 'TrueNAS', category: 'storage', match: { title: /truenas|freenas/ } },
  { app: 'iDRAC', category: 'network-mgmt', match: { title: /idrac|integrated dell remote/ } },
  { app: 'iDRAC', category: 'network-mgmt', match: { cert: /idrac|dell/, server: /idrac|dell/ } },
  { app: 'Supermicro IPMI', category: 'network-mgmt', match: { title: /supermicro|ipmi/ } },
  { app: 'AdGuard Home', category: 'network-mgmt', match: { title: /adguard home/ } },
  { app: 'Pi-hole', category: 'network-mgmt', match: { title: /pi-hole/ } },
  { app: 'Traefik', category: 'web', match: { title: /traefik/ } },
  { app: 'Traefik', category: 'web', match: { cert: /traefik default cert/ } },
  { app: 'Cisco Mobility Express', category: 'network-mgmt', match: { title: /cisco (mobility|wireless|aironet|express)|wireless lan controller/ } },
  { app: 'Cisco', category: 'network-mgmt', match: { title: /cisco/, server: /cisco/ } },
  { app: 'Cisco', category: 'network-mgmt', match: { cert: /cisco/ } },
  { app: 'UniFi', category: 'network-mgmt', match: { title: /unifi/ } },
  { app: 'Omada Controller', category: 'network-mgmt', match: { title: /omada|tp-link/ } },
  { app: 'Home Assistant', category: 'iot', match: { title: /home assistant/ } },
  { app: 'Portainer', category: 'virtualization', match: { title: /portainer/ } },
  { app: 'Jellyfin', category: 'media', match: { title: /jellyfin/ } },
  { app: 'Plex', category: 'media', match: { title: /plex/ } },
  { app: 'Grafana', category: 'network-mgmt', match: { title: /grafana/ } },
  { app: 'Synology DSM', category: 'storage', match: { title: /synology|diskstation/ } },
  { app: 'Kubernetes API', category: 'virtualization', match: { cert: /kube(rnetes)?/, ports: [6443] } },
  { app: 'Kubernetes API', category: 'virtualization', match: { body: /"kind":\s*"status"/, ports: [6443] }, confidence: 'low' },
  { app: 'Cockpit', category: 'network-mgmt', match: { title: /cockpit|se connecter/, ports: [9090] }, confidence: 'low' },
  { app: 'OpenSSH', category: 'remote-access', match: { banner: /^ssh-2\.0-openssh/ } },
  { app: 'Dropbear', category: 'remote-access', match: { banner: /^ssh-2\.0-dropbear/ } },
  { app: 'Cisco SSH', category: 'remote-access', match: { banner: /^ssh-2\.0-cisco/ } },
  { app: 'nginx', category: 'web', match: { server: /^nginx/ }, confidence: 'low' },
  { app: 'Apache', category: 'web', match: { server: /^apache/ }, confidence: 'low' },
  { app: 'Caddy', category: 'web', match: { server: /^caddy/ }, confidence: 'low' },
  { app: 'lighttpd', category: 'web', match: { server: /^lighttpd/ }, confidence: 'low' },
  { app: 'Microsoft IIS', category: 'web', match: { server: /microsoft-iis/ }, confidence: 'low' },
];

const MATCH_KEYS = ['title', 'server', 'cert', 'banner', 'body'];
export function matchRule(rule, facts) {
  if (rule.match.ports && !rule.match.ports.includes(facts.port)) return false;
  const keys = MATCH_KEYS.filter((k) => rule.match[k]);
  if (!keys.length) return false;
  // Règles multi-clés (ex. cert + server) : une seule clé suffit (OU) ; les ports restent un ET.
  return keys.some((k) => facts[k] && rule.match[k].test(String(facts[k]).toLowerCase()));
}
