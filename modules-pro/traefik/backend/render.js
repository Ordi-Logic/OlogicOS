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
  const middlewares = {
    'ol-api-auth': { basicAuth: { users: [htpasswdSha(API_USER, cfg.apiPassword)] } },
    'ol-https': { redirectScheme: { scheme: 'https', permanent: true } },
  };
  const serversTransports = {};
  routers['ol-api'] = { rule: 'PathPrefix(`/api`)', entryPoints: [ENTRY.api], service: 'api@internal', middlewares: ['ol-api-auth'] };

  const tlsOptions = () => (cfg.acme.challenge === 'none' ? {} : { certResolver: 'le' });
  const addRouter = (key, { rule, service, tls, mws }) => {
    routers[key] = { rule, service, entryPoints: [tls ? ENTRY.https : ENTRY.http], ...(mws.length ? { middlewares: mws } : {}), ...(tls ? { tls: tlsOptions() } : {}) };
    if (tls) routers[`${key}-redirect`] = { rule, service, entryPoints: [ENTRY.http], middlewares: ['ol-https'] };
  };

  for (const o of objects.filter((x) => x.kind === 'middleware')) middlewares[o.name] = middlewareBody(o.spec);
  for (const o of objects.filter((x) => x.kind === 'service')) services[o.name] = { loadBalancer: { servers: o.spec.urls.map((url) => ({ url })), passHostHeader: o.spec.passHostHeader } };
  const skipped = [];
  const usedHosts = new Set();
  for (const o of objects.filter((x) => x.kind === 'router')) {
    if (!services[o.spec.service]) { skipped.push({ name: o.name, reason: 'missing_service' }); continue; }
    // Un middleware disparu (ex. authentification) ne doit jamais ouvrir la route : le routeur est écarté.
    if (!o.spec.middlewares.every((m) => Object.hasOwn(middlewares, m))) { skipped.push({ name: o.name, reason: 'missing_middleware' }); continue; }
    o.spec.hosts.forEach((h) => { usedHosts.add(h); if (o.spec.tls) tlsHosts.add(h); });
    addRouter(o.name, { rule: hostRule(o.spec.hosts, o.spec.pathPrefix), service: o.spec.service, tls: o.spec.tls, mws: o.spec.middlewares });
  }

  const published = [];
  const tlsHosts = new Set();
  const stream = { tcp: { routers: {}, services: {} }, udp: { routers: {}, services: {} } };
  const ports = [];
  const taken = new Set([cfg.httpPort, cfg.httpsPort, cfg.apiPort].map((p) => `tcp-${p}`));
  if (cfg.autoExpose) {
    for (const x of [...exposures].sort((a, b) => `${a.moduleId}${a.instanceId}${a.exposeId}`.localeCompare(`${b.moduleId}${b.instanceId}${b.exposeId}`))) {
      const key = `${AUTO_PREFIX}${slug(x.moduleId)}-${slug(x.instanceId)}-${slug(x.exposeId)}`;
      const skip = (reason) => skipped.push({ name: `${x.instanceName} (${x.label && typeof x.label === 'string' ? x.label : x.exposeId})`, reason });
      if (!isHost(x.host) || ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(x.host)) { skip('unreachable_host'); continue; }
      const address = x.host.includes(':') ? `[${x.host}]` : x.host;
      const source = { moduleId: x.moduleId, instanceId: x.instanceId, exposeId: x.exposeId, name: x.instanceName };
      if (x.protocol === 'tcp' || x.protocol === 'udp') {
        // Un port d'écoute dédié par service : pas de routage par nom sur un flux brut.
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
      if (!cfg.baseDomain) { skip('no_base_domain'); continue; }
      const host = `${slug(x.subdomain ?? x.instanceName)}.${cfg.baseDomain}`;
      if (usedHosts.has(host)) { skip('duplicate_host'); continue; }
      const mws = x.middlewares ?? [];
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

  const http = { routers, middlewares };
  if (Object.keys(services).length) http.services = services;
  if (Object.keys(serversTransports).length) http.serversTransports = serversTransports;
  const config = { http };
  for (const proto of ['tcp', 'udp']) if (Object.keys(stream[proto].routers).length) config[proto] = stream[proto];
  return { config, published, skipped, ports: ports.sort((a, b) => a.port - b.port || a.proto.localeCompare(b.proto)), tlsHosts: [...tlsHosts].sort() };
}

export const toYaml = (obj) => `${JSON.stringify(obj, null, 2)}\n`;
