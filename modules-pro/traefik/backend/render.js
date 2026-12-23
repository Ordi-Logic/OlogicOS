// Rendu de la configuration Traefik : objets JS → JSON (sous-ensemble strict de YAML, donc aucune injection possible).
import { AUTO_PREFIX, DNS_PROVIDERS, htpasswdSha, isHost } from './validate.js';

export const API_USER = 'ologicos';
const ENTRY = { http: 'web', https: 'websecure', api: 'ologicos' };

export function renderStatic(cfg, dir, ports = []) {
  const out = {
    entryPoints: {
      [ENTRY.http]: { address: `:${cfg.httpPort}` },
      [ENTRY.https]: { address: `:${cfg.httpsPort}` },
      [ENTRY.api]: { address: `:${cfg.apiPort}` },
    },
    providers: { file: { filename: `${dir}/dynamic.yml`, watch: true } },
    api: { dashboard: true },
    log: { level: 'INFO' },
  };
  for (const { proto, port } of ports) out.entryPoints[`${proto}-${port}`] = { address: proto === 'udp' ? `:${port}/udp` : `:${port}` };
  if (cfg.acme.challenge !== 'none') {
    const acme = { email: cfg.acme.email, storage: `${dir}/acme.json` };
    if (cfg.acme.challenge === 'http') acme.httpChallenge = { entryPoint: ENTRY.http };
    else if (cfg.acme.challenge === 'tls') acme.tlsChallenge = {};
    else acme.dnsChallenge = { provider: cfg.acme.provider };
    out.certificatesResolvers = { le: { acme } };
  }
  return out;
}

/** Variables d'environnement secrètes (jeton DNS-01). */
export const renderEnv = (cfg) => (cfg.acme.challenge === 'dns' ? { [DNS_PROVIDERS[cfg.acme.provider]]: cfg.acme.token } : {});

export const witnessName = (instanceId) => `${AUTO_PREFIX}${slug(instanceId)}-https`;
const slug = (s) => String(s).normalize('NFD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'service';
const hostRule = (hosts, pathPrefix) => {
  const h = hosts.map((x) => `Host(\`${x}\`)`).join(' || ');
  return pathPrefix ? `(${h}) && PathPrefix(\`${pathPrefix}\`)` : h;
};
const middlewareBody = ({ type, options }) => {
  if (type === 'basicAuth') return { basicAuth: { users: [options.hash] } };
  if (type === 'redirectHttps') return { redirectScheme: { scheme: 'https', permanent: true } };
  if (type === 'ipAllowList') return { ipAllowList: { sourceRange: options.sourceRange } };
  if (type === 'rateLimit') return { rateLimit: { average: options.average, burst: options.burst } };
  if (type === 'stripPrefix') return { stripPrefix: { prefixes: options.prefixes } };
  return { headers: { stsSeconds: 31536000, frameDeny: true, contentTypeNosniff: true, browserXssFilter: true } };
};

/**
 * renderDynamic(cfg, objets manuels, expositions) → { config, published, skipped, ports (TCP/UDP), tlsHosts }.
 * Les objets auto-gérés sont préfixés `ol-` (interdit aux objets manuels) ; le fichier est entièrement reconstruit à chaque fois.
 */
export function renderDynamic(cfg, objects = [], exposures = []) {
  const routers = {};
  const services = {};
  // Traefik existant : fichier ajouté à côté d'autres, d'où les noms préfixés et l'absence de routeur d'API.
  const external = cfg.mode === 'external';
  const own = (n) => (external ? `${AUTO_PREFIX}m-${n}` : n);
  // En mode existant, ce middleware sert aussi de témoin : sa présence dans l'API prouve que le dossier est lu.
  const redirect = external ? witnessName(cfg.instanceId) : 'ol-https';
  const entry = external ? { http: cfg.httpEntryPoint, https: cfg.httpsEntryPoint } : ENTRY;
  const middlewares = { [redirect]: { redirectScheme: { scheme: 'https', permanent: true } } };
  const serversTransports = {};
  if (!external) {
    middlewares['ol-api-auth'] = { basicAuth: { users: [htpasswdSha(API_USER, cfg.apiPassword)] } };
    routers['ol-api'] = { rule: 'PathPrefix(`/api`)', entryPoints: [ENTRY.api], service: 'api@internal', middlewares: ['ol-api-auth'] };
    // Tableau de bord : même authentification que l'API ; la racine redirige vers /dashboard/.
    middlewares['ol-dash-root'] = { redirectRegex: { regex: '^(https?://[^/]+)/?$', replacement: '${1}/dashboard/', permanent: false } };
    routers['ol-dashboard'] = { rule: 'PathPrefix(`/dashboard`)', entryPoints: [ENTRY.api], service: 'api@internal', middlewares: ['ol-api-auth'] };
    routers['ol-dashboard-root'] = { rule: 'Path(`/`)', entryPoints: [ENTRY.api], service: 'api@internal', middlewares: ['ol-api-auth', 'ol-dash-root'] };
  }

  const resolver = external ? cfg.certResolver : (cfg.acme.challenge === 'none' ? '' : 'le');
  const addRouter = (key, { rule, service, tls, mws }) => {
    const point = tls ? entry.https : entry.http;
    routers[key] = { rule, service, ...(point ? { entryPoints: [point] } : {}), ...(mws.length ? { middlewares: mws } : {}), ...(tls ? { tls: resolver ? { certResolver: resolver } : {} } : {}) };
    if (tls && entry.http) routers[`${key}-redirect`] = { rule, service, entryPoints: [entry.http], middlewares: [redirect] };
  };

  for (const o of objects.filter((x) => x.kind === 'middleware')) middlewares[own(o.name)] = middlewareBody(o.spec);
  for (const o of objects.filter((x) => x.kind === 'service')) services[own(o.name)] = { loadBalancer: { servers: o.spec.urls.map((url) => ({ url })), passHostHeader: o.spec.passHostHeader } };
  const skipped = [];
  const usedHosts = new Set();
  const tlsHosts = new Set();
  for (const o of objects.filter((x) => x.kind === 'router')) {
    if (!services[own(o.spec.service)]) { skipped.push({ name: o.name, reason: 'missing_service' }); continue; }
    // Un middleware disparu (ex. authentification) ne doit jamais ouvrir la route : le routeur est écarté.
    if (!o.spec.middlewares.every((m) => Object.hasOwn(middlewares, own(m)))) { skipped.push({ name: o.name, reason: 'missing_middleware' }); continue; }
    o.spec.hosts.forEach((h) => { usedHosts.add(h); if (o.spec.tls) tlsHosts.add(h); });
    addRouter(own(o.name), { rule: hostRule(o.spec.hosts, o.spec.pathPrefix), service: own(o.spec.service), tls: o.spec.tls, mws: o.spec.middlewares.map(own) });
  }

  const published = [];
  const stream = { tcp: { routers: {}, services: {} }, udp: { routers: {}, services: {} } };
  const ports = [];
  const taken = new Set([cfg.httpPort, cfg.httpsPort, cfg.apiPort].map((p) => `tcp-${p}`));
  if (cfg.autoExpose) {
    for (const x of [...exposures].sort((a, b) => `${a.moduleId}${a.instanceId}${a.exposeId}`.localeCompare(`${b.moduleId}${b.instanceId}${b.exposeId}`))) {
      const key = `${AUTO_PREFIX}${slug(x.moduleId)}-${slug(x.instanceId)}-${slug(x.exposeId)}`;
      const skip = (reason) => skipped.push({ name: `${x.instanceName} (${x.label && typeof x.label === 'string' ? x.label : x.exposeId})`, reason });
      if (!x.host) { skip('missing_host'); continue; }
      if (!isHost(x.host) || ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(x.host)) { skip('unreachable_host'); continue; }
      const address = x.host.includes(':') ? `[${x.host}]` : x.host;
      const source = { moduleId: x.moduleId, instanceId: x.instanceId, exposeId: x.exposeId, name: x.instanceName };
      if (x.protocol === 'tcp' || x.protocol === 'udp') {
        // Un port d'écoute dédié par service : pas de routage par nom sur un flux brut.
        if (external) { skip('stream_unsupported'); continue; }
        const port = x.publicPort ?? x.port;
        const entry = `${x.protocol}-${port}`;
        if (taken.has(entry)) { skip('port_conflict'); continue; }
        taken.add(entry);
        ports.push({ proto: x.protocol, port });
        stream[x.protocol].routers[key] = { entryPoints: [entry], service: key, ...(x.protocol === 'tcp' ? { rule: 'HostSNI(`*`)' } : {}) };
        stream[x.protocol].services[key] = { loadBalancer: { servers: [{ address: `${address}:${x.port}` }] } };
        published.push({ ...source, url: `${x.protocol}://:${port}` });
        continue;
      }
      // Domaine choisi à l'exposition ; à défaut, le domaine de base. Un domaine retiré des réglages écarte l'exposition (jamais de repli silencieux).
      const domain = x.domain || cfg.baseDomain;
      if (!domain) { skip('no_base_domain'); continue; }
      if (domain !== cfg.baseDomain && !(cfg.extraDomains ?? []).includes(domain)) { skip('unknown_domain'); continue; }
      const host = `${slug(x.subdomain ?? x.instanceName)}.${domain}`;
      if (usedHosts.has(host)) { skip('duplicate_host'); continue; }
      const mws = (x.middlewares ?? []).map(own);
      if (!mws.every((m) => Object.hasOwn(middlewares, m))) { skip('missing_middleware'); continue; }
      usedHosts.add(host);
      const lb = { servers: [{ url: `${x.protocol}://${address}:${x.port}` }] };
      if (x.protocol === 'https' && cfg.insecureUpstream) { serversTransports['ol-insecure'] = { insecureSkipVerify: true }; lb.serversTransport = 'ol-insecure'; }
      services[key] = { loadBalancer: lb };
      addRouter(key, { rule: hostRule([host]), service: key, tls: x.tls !== false, mws });
      if (x.tls !== false) tlsHosts.add(host);
      published.push({ ...source, url: `${x.tls !== false ? 'https' : 'http'}://${host}` });
    }
  }

  // Traefik refuse une section vide.
  const http = { middlewares };
  if (Object.keys(routers).length) http.routers = routers;
  if (Object.keys(services).length) http.services = services;
  if (Object.keys(serversTransports).length) http.serversTransports = serversTransports;
  const config = { http };
  for (const proto of ['tcp', 'udp']) if (Object.keys(stream[proto].routers).length) config[proto] = stream[proto];
  return { config, published, skipped, ports: ports.sort((a, b) => a.port - b.port || a.proto.localeCompare(b.proto)), tlsHosts: [...tlsHosts].sort() };
}

export const toYaml = (obj) => `${JSON.stringify(obj, null, 2)}\n`;
