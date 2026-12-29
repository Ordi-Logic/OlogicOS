import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { resolveModuleRoots } from './module-roots.js';

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(String(v).toLowerCase()));

// Lecture paresseuse : les tests peuvent modifier process.env avant d'appeler loadConfig().
/** TRUST_PROXY : vide/false = aucun ; `true` = proxys en loopback ou réseau privé ; sinon liste d'IP/CIDR des proxys (pas de nombre de sauts : Fastify ne peut pas vérifier le pair). */
function parseTrustProxy(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v || v === 'false' || v === '0' || v === 'no') return false;
  if (['true', 'yes', '1'].includes(v)) return 'loopback, uniquelocal';
  return v;
}

const PROTOCOL_DEFAULTS = { ssh: 4, snmp: 6, http: 8, db: 6 };
function parseProtocolLimits(raw) {
  const out = { ...PROTOCOL_DEFAULTS };
  for (const part of String(raw ?? '').split(',')) {
    const [k, v] = part.split(':').map((x) => x.trim());
    const n = Number(v);
    if (k in PROTOCOL_DEFAULTS && Number.isInteger(n) && n >= 1 && n <= 64) out[k] = n;
  }
  return out;
}

/** `OLOGICOS_SERVER_PORT_RANGE` = « min-max » (défaut 1-65535 : ports standard 80, 443, 445… inclus ; les ports du cœur et des bases restent interdits). Valeur invalide → défaut. */
export function portRange(v) {
  const m = /^\s*(\d{1,5})\s*-\s*(\d{1,5})\s*$/.exec(String(v ?? ''));
  const [a, b] = m ? [Number(m[1]), Number(m[2])] : [1, 65535];
  return a >= 1 && b <= 65535 && a <= b ? { min: a, max: b } : { min: 1, max: 65535 };
}

export function loadConfig(env = process.env) {
  return Object.freeze({
    appName: env.APP_NAME ?? 'OlogicOS',
    host: env.HOST ?? '0.0.0.0',
    port: num(env.PORT, 3000),
    // Canal satellite : port TLS dédié, distinct du port web (l'espace de noms /satellite n'est jamais servi sur `port`).
    satellitePort: num(env.OLOGICOS_SATELLITE_PORT, 3001),
    // HTTPS de l'interface (activé quand un certificat du coffre est choisi).
    httpsPort: num(env.OLOGICOS_HTTPS_PORT, 3443),
    satelliteHost: env.OLOGICOS_SATELLITE_HOST ?? env.HOST ?? '0.0.0.0',
    satellitePublicHost: (env.OLOGICOS_SATELLITE_PUBLIC_HOST ?? '').trim(),
    satelliteTlsCert: env.OLOGICOS_SATELLITE_TLS_CERT ?? '',
    satelliteTlsKey: env.OLOGICOS_SATELLITE_TLS_KEY ?? '',
    serverPortRange: portRange(env.OLOGICOS_SERVER_PORT_RANGE), // ports que les modules « serveur » (`net:listen`) ont le droit d'ouvrir
    logLevel: env.LOG_LEVEL ?? 'info',
    mongoUri: env.MONGO_URI ?? env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017',
    mongoDb: env.MONGO_DB ?? 'ologicos',
    jwtSecret: env.JWT_SECRET ?? '',
    accessTtl: env.ACCESS_TOKEN_TTL ?? '15m',
    refreshTtlDays: num(env.REFRESH_TOKEN_TTL_DAYS, 7),
    publicPort: num(env.OLOGICOS_PUBLIC_PORT, 0) || null, // port joignable de l'interface s'il diffère de PORT (Docker) : exposition reverse proxy
    advertiseHost: env.OLOGICOS_ADVERTISE_HOST ?? '', // adresse de ce nœud vue des autres équipements (vide = détectée hors conteneur)
    cookieSecure: bool(env.COOKIE_SECURE, false),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    masterKey: env.MASTER_ENCRYPTION_KEY ?? '',
    masterKeyId: env.MASTER_ENCRYPTION_KEY_ID ?? 'k1',
    // Anciennes clés pour la rotation : "k0:<hex>,k-1:<hex>"
    oldKeys: env.OLD_ENCRYPTION_KEYS ?? '',
    // Liste de racines de modules (par édition) : `MODULES_DIRS` > `MODULES_DIR` > modules, modules-homelab, modules-pro, modules-enterprise.
    modulesDir: resolveModuleRoots(env),
    // Application web compilée à servir (vide ou absente = API seule). Défaut : core/frontend/dist du dépôt.
    frontendDir: env.FRONTEND_DIR ?? fileURLToPath(new URL('../../../frontend/dist', import.meta.url)),
    corsOrigins: (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    eventsTtlDays: num(env.EVENTS_TTL_DAYS, 30),
    schedulerEnabled: bool(env.SCHEDULER_ENABLED, true),
    jobTimeoutMs: num(env.JOB_TIMEOUT_MS, 60000),
    maxConcurrentJobs: num(env.MAX_CONCURRENT_JOBS, 12),
    maxJobsPerHost: num(env.MAX_JOBS_PER_HOST, 1),
    // Plafonds de collectes simultanées par protocole : « ssh:4,snmp:6,http:8,db:6 ».
    protocolLimits: parseProtocolLimits(env.PROTOCOL_LIMITS),
    metricsBatchMs: num(env.METRICS_BATCH_MS, 500), // regroupement Socket.io des événements info (0 = désactivé)
    jitterMaxMs: num(env.JITTER_MAX_MS, 60000),
    breakerFailures: num(env.BREAKER_FAILURES, 3),
    breakerBackoffMs: (env.BREAKER_BACKOFF_MS ?? '60000,120000,300000').split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0),
    licensingEnabled: !['off', '0', 'false', 'no'].includes(String(env.OLOGICOS_LICENSING ?? '').trim().toLowerCase()), // annonce de l'instance au démarrage (docs/licences.md)
    restDefaultTimeoutMs: num(env.REST_DEFAULT_TIMEOUT_MS, 15000),
    sshIdleMs: num(env.SSH_IDLE_MS, 300000),
    metricsTtlDays: num(env.METRICS_TTL_DAYS, 7),
    snmpTrapPort: num(env.SNMP_TRAP_PORT, 0), // 0 = récepteur de traps désactivé
    snmpTrapCommunities: (env.SNMP_TRAP_COMMUNITIES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    loginRateLimit: num(env.LOGIN_RATE_LIMIT, 10), // tentatives de connexion / minute / IP (défaut prudent ; relevé par les suites E2E)
    mcpRateLimit: num(env.MCP_RATE_LIMIT, 120), // requêtes / minute / IP
    mcpToolTimeoutMs: num(env.MCP_TOOL_TIMEOUT_MS, 30000),
    mcpAllowedOrigins: (env.MCP_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    mcpApiKey: env.MCP_API_KEY ?? '',
    adminEmail: env.ADMIN_EMAIL ?? '',
    adminPassword: env.ADMIN_PASSWORD ?? '',
    // Mise à jour (GitHub Releases) : mode de déploiement docker | standalone | git (auto-détecté si absent).
    deploymentMode: ['docker', 'standalone', 'git'].includes(env.DEPLOYMENT_MODE) ? env.DEPLOYMENT_MODE : (existsSync('/.dockerenv') ? 'docker' : existsSync(fileURLToPath(new URL('../../../../.git', import.meta.url))) ? 'git' : 'standalone'),
    startupGraceMs: (/^\d{1,4}$/.test(env.OLOGICOS_STARTUP_GRACE_SEC ?? '') ? Number(env.OLOGICOS_STARTUP_GRACE_SEC) : 300) * 1000, // alertes différées après un démarrage (0 = désactivé)
    updaterRestart: ['exit', 'systemd', 'pm2'].includes(env.UPDATER_RESTART) ? env.UPDATER_RESTART : 'exit',
    updaterRestartTarget: env.UPDATER_RESTART_TARGET ?? '', // unité systemd (xxx.service) ou nom PM2
    updaterDockerWebhookUrl: env.UPDATER_DOCKER_WEBHOOK_URL ?? '',
    updaterDockerWebhookToken: env.UPDATER_DOCKER_WEBHOOK_TOKEN ?? '',
    updaterHealthTimeoutS: num(env.UPDATER_HEALTH_TIMEOUT_S, 30),
    updaterRootDir: env.UPDATER_ROOT_DIR ?? '',
    // Docker : posés par scripts/docker-supervisor.mjs (builds de modules à côté de l'image).
    supervised: env.OLOGICOS_SUPERVISED === '1',
    imageId: env.OLOGICOS_IMAGE_ID ?? '',
    buildsDir: env.OLOGICOS_BUILDS_DIR || '/srv/ologicos',
  });
}

export const config = loadConfig();

const HEX64 = /^[0-9a-fA-F]{64}$/;

/** Vérifie la configuration au démarrage et retourne TOUS les problèmes d'un coup (avec la commande pour les corriger). */
export function checkConfig(cfg) {
  const errors = []; const warnings = [];
  const weak = (v) => !v || /^change-?me/i.test(v);
  if (weak(cfg.jwtSecret) || cfg.jwtSecret.length < 32) errors.push('JWT_SECRET manquant, d\'exemple ou trop court (32 caractères minimum) → openssl rand -hex 32');
  if (weak(cfg.masterKey) || !HEX64.test(cfg.masterKey)) errors.push('MASTER_ENCRYPTION_KEY manquante ou invalide (64 caractères hexadécimaux) → openssl rand -hex 32 — à sauvegarder à part : sans elle, les secrets en base sont irrécupérables');
  if (!cfg.mongoUri) errors.push('MONGO_URI manquant');
  if (cfg.satellitePort && cfg.satellitePort === cfg.port) errors.push('OLOGICOS_SATELLITE_PORT doit différer de PORT : le canal satellite ne partage jamais le port web');
  if (Boolean(cfg.satelliteTlsCert) !== Boolean(cfg.satelliteTlsKey)) errors.push('OLOGICOS_SATELLITE_TLS_CERT et OLOGICOS_SATELLITE_TLS_KEY doivent être définis ensemble');
  if (cfg.mcpApiKey && (weak(cfg.mcpApiKey) || cfg.mcpApiKey.length < 24)) warnings.push('MCP_API_KEY d\'exemple ou < 24 caractères : la clé racine MCP est désactivée (utilisez des clés dédiées depuis l\'application, ou openssl rand -hex 24)');
  return { errors, warnings };
}
