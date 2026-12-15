// Catalogue de modèles de déploiement rapide. Ajouter un modèle = ajouter un objet ici (YAML + variables documentées).
// Variables `isSecret` sans valeur : générées aléatoirement par l'UI. `requiresDockerSocket` : exige `allowDockerSocketMount` sur l'instance.
const v = (key, fr, en, def = '', extra = {}) => ({ key, label: { fr, en }, default: def, isSecret: false, required: false, ...extra });

export const TEMPLATES = [
  {
    id: 'uptime-kuma', icon: 'activity', name: { fr: 'Uptime Kuma', en: 'Uptime Kuma' },
    description: { fr: 'Surveillance de disponibilité et pages de statut.', en: 'Uptime monitoring and status pages.' },
    variables: [v('PORT', 'Port web', 'Web port', '3001')],
    composeYaml: `services:
  uptime-kuma:
    image: louislam/uptime-kuma:1
    restart: unless-stopped
    ports:
      - "\${PORT:-3001}:3001"
    volumes:
      - data:/app/data
volumes:
  data:
`,
  },
  {
    id: 'redis', icon: 'database', name: { fr: 'Redis', en: 'Redis' },
    description: { fr: 'Base clé-valeur en mémoire, protégée par mot de passe.', en: 'In-memory key-value store, password protected.' },
    variables: [v('PORT', 'Port', 'Port', '6379'), v('REDIS_PASSWORD', 'Mot de passe', 'Password', '', { isSecret: true, required: true })],
    composeYaml: `services:
  redis:
    image: redis:7-alpine
    restart: unless-stopped
    command: ["redis-server", "--requirepass", "\${REDIS_PASSWORD}", "--appendonly", "yes"]
    ports:
      - "\${PORT:-6379}:6379"
    volumes:
      - data:/data
volumes:
  data:
`,
  },
  {
    id: 'postgres', icon: 'database', name: { fr: 'PostgreSQL', en: 'PostgreSQL' },
    description: { fr: 'Base relationnelle PostgreSQL avec volume persistant.', en: 'PostgreSQL relational database with a persistent volume.' },
    variables: [v('PORT', 'Port', 'Port', '5432'), v('POSTGRES_USER', 'Utilisateur', 'User', 'app'), v('POSTGRES_DB', 'Base', 'Database', 'app'), v('POSTGRES_PASSWORD', 'Mot de passe', 'Password', '', { isSecret: true, required: true })],
    composeYaml: `services:
  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: \${POSTGRES_USER:-app}
      POSTGRES_DB: \${POSTGRES_DB:-app}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
    ports:
      - "\${PORT:-5432}:5432"
    volumes:
      - data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U \${POSTGRES_USER:-app}"]
      interval: 10s
      timeout: 5s
      retries: 5
volumes:
  data:
`,
  },
  {
    id: 'adminer', icon: 'table', name: { fr: 'Adminer', en: 'Adminer' },
    description: { fr: 'Interface web légère d\'administration de bases de données.', en: 'Lightweight web UI for database administration.' },
    variables: [v('PORT', 'Port web', 'Web port', '8081')],
    composeYaml: `services:
  adminer:
    image: adminer:4
    restart: unless-stopped
    ports:
      - "\${PORT:-8081}:8080"
`,
  },
  {
    id: 'grafana', icon: 'bar-chart', name: { fr: 'Grafana', en: 'Grafana' },
    description: { fr: 'Tableaux de bord et visualisation de métriques.', en: 'Dashboards and metrics visualisation.' },
    variables: [v('PORT', 'Port web', 'Web port', '3000'), v('GF_SECURITY_ADMIN_PASSWORD', 'Mot de passe admin', 'Admin password', '', { isSecret: true, required: true })],
    composeYaml: `services:
  grafana:
    image: grafana/grafana-oss:latest
    restart: unless-stopped
    environment:
      GF_SECURITY_ADMIN_PASSWORD: \${GF_SECURITY_ADMIN_PASSWORD}
    ports:
      - "\${PORT:-3000}:3000"
    volumes:
      - data:/var/lib/grafana
volumes:
  data:
`,
  },
  {
    id: 'nginx-proxy-manager', icon: 'globe', name: { fr: 'Nginx Proxy Manager', en: 'Nginx Proxy Manager' },
    description: { fr: 'Reverse proxy avec interface web et certificats Let\'s Encrypt.', en: 'Reverse proxy with web UI and Let\'s Encrypt certificates.' },
    variables: [v('ADMIN_PORT', 'Port d\'administration', 'Admin port', '81')],
    composeYaml: `services:
  npm:
    image: jc21/nginx-proxy-manager:latest
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
      - "\${ADMIN_PORT:-81}:81"
    volumes:
      - data:/data
      - letsencrypt:/etc/letsencrypt
volumes:
  data:
  letsencrypt:
`,
  },
  {
    id: 'dozzle', icon: 'file-text', name: { fr: 'Dozzle', en: 'Dozzle' },
    description: { fr: 'Visualisation des logs de conteneurs en temps réel.', en: 'Real-time container log viewer.' },
    requiresDockerSocket: true,
    variables: [v('PORT', 'Port web', 'Web port', '8888')],
    composeYaml: `services:
  dozzle:
    image: amir20/dozzle:latest
    restart: unless-stopped
    ports:
      - "\${PORT:-8888}:8080"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
`,
  },
  {
    id: 'watchtower', icon: 'refresh-cw', name: { fr: 'Watchtower', en: 'Watchtower' },
    description: { fr: 'Mise à jour automatique des images de conteneurs.', en: 'Automatic container image updates.' },
    requiresDockerSocket: true,
    variables: [v('WATCHTOWER_SCHEDULE', 'Planification (cron)', 'Schedule (cron)', '0 0 4 * * *')],
    composeYaml: `services:
  watchtower:
    image: containrrr/watchtower:latest
    restart: unless-stopped
    environment:
      WATCHTOWER_SCHEDULE: "\${WATCHTOWER_SCHEDULE:-0 0 4 * * *}"
      WATCHTOWER_CLEANUP: "true"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
`,
  },
  {
    id: 'portainer-agent', icon: 'box', name: { fr: 'Portainer Agent', en: 'Portainer Agent' },
    description: { fr: 'Agent permettant à un Portainer distant de gérer cet hôte.', en: 'Agent letting a remote Portainer manage this host.' },
    requiresDockerSocket: true,
    variables: [v('AGENT_PORT', 'Port de l\'agent', 'Agent port', '9001')],
    composeYaml: `services:
  agent:
    image: portainer/agent:latest
    restart: unless-stopped
    ports:
      - "\${AGENT_PORT:-9001}:9001"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /var/lib/docker/volumes:/var/lib/docker/volumes
`,
  },
];
