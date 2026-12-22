// os-nginx : état, serveurs HTTP, locations, upstreams, application de la configuration.
import { OpnError } from './client.js';
import { checkUuid, need, ENUM } from './actions.js';
import { rowsOf, flag, num, search } from './plugins.js';
import { f, makeEntity, optionsOf, DOMAIN_RX, HOST_RX, REF_RX } from './crud.js';

const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x ?? '').trim()).filter(Boolean);

export const normHttpServer = (r) => ({
  uuid: r.uuid, enabled: flag(r.enabled ?? '1'), serverNames: list(r.servername), listenHttp: list(r.listen_http_address), listenHttps: list(r.listen_https_address),
  certificate: r.certificate ?? null, forceHttps: flag(r.https_only ?? r.redirect_http), description: r.description ?? '',
});
export const normLocation = (r) => ({
  uuid: r.uuid, enabled: flag(r.enabled ?? '1'), path: r.urlpattern ?? null, upstream: r.upstream ?? null, websocket: flag(r.websockets ?? r.websocket), accessRules: list(r.satisfy ?? r.ip_acl ?? r.accessRules),
  description: r.description ?? '',
});
export const normUpstream = (r) => ({ uuid: r.uuid, enabled: flag(r.enabled ?? '1'), name: r.description ?? r.name ?? null, servers: list(r.serverentries), description: r.description ?? '' });
export const normUpstreamServer = (r) => ({ uuid: r.uuid, enabled: flag(r.enabled ?? '1'), address: r.server ?? null, port: num(r.port), priority: num(r.priority), description: r.description ?? '' });

export const listHttpServers = async (api) => rowsOf(await api.post('nginx/settings/searchhttpserver', search)).map(normHttpServer);
export const listLocations = async (api) => rowsOf(await api.post('nginx/settings/searchlocation', search)).map(normLocation);
export const listUpstreams = async (api) => rowsOf(await api.post('nginx/settings/searchupstream', search)).map(normUpstream);
export const listUpstreamServers = async (api) => rowsOf(await api.post('nginx/settings/searchupstreamserver', search)).map(normUpstreamServer);

export async function getStatus(api) {
  const r = await api.get('nginx/service/status');
  const s = String(r?.status ?? r?.response ?? '').toLowerCase();
  return /stopped|not running|disabled/.test(s) ? 'stopped' : /running|started/.test(s) ? 'running' : 'error'; // « not running » contient « running » : tester l'arrêt d'abord
}

const TOGGLE = { httpserver: 'Httpserver', location: 'Location', upstream: 'Upstream', upstreamserver: 'Upstreamserver' };
export async function toggle(api, kind, uuid, enabled) {
  ENUM(Object.keys(TOGGLE), kind); checkUuid(uuid);
  const r = await api.post(`nginx/settings/toggle${TOGGLE[kind]}/${uuid}/${enabled ? 1 : 0}`);
  return { uuid, enabled: r?.result ? /enabled/i.test(r.result) : !!enabled };
}

export async function setUpstreamServer(api, uuid, i = {}) {
  checkUuid(uuid);
  const p = {};
  if (i.address !== undefined) p.server = need(/^(?!-)(?:[A-Za-z0-9.-]{1,253}|[0-9a-fA-F:]{2,45})$/, i.address);
  if (i.port !== undefined) { const n = Number(i.port); if (!Number.isInteger(n) || n < 1 || n > 65535) throw new OpnError('invalid_input'); p.port = String(n); }
  if (i.priority !== undefined) { const n = Number(i.priority); if (!Number.isInteger(n) || n < 0 || n > 1000) throw new OpnError('invalid_input'); p.priority = String(n); }
  if (!Object.keys(p).length) throw new OpnError('invalid_input');
  const r = await api.post(`nginx/settings/setUpstreamserver/${uuid}`, { upstream_server: p });
  if (r?.result === 'failed' || r?.validations) throw Object.assign(new OpnError('VALIDATION', 422), { fields: Object.keys(r.validations ?? {}) });
  return { uuid };
}

/** Test de syntaxe seul (sans recharger) ; `supported: false` si la version du plugin n'expose pas de configtest. */
export async function configtest(api) {
  try {
    const r = await api.get('nginx/service/configtest');
    const text = String(r?.result ?? r?.response ?? r?.message ?? '');
    return { valid: !/emerg|alert|\berror\b|failed|invalid/i.test(text), supported: true, message: text.slice(0, 500) };
  } catch (e) { if (e.code === 'NOT_FOUND') return { valid: true, supported: false, message: '' }; throw e; }
}

/**
 * Valide si le plugin expose un configtest (sinon 404 → on reconfigure, nginx refuse lui-même une config invalide),
 * recharge, puis CONFIRME que le démon tourne (`NGINX_NOT_RUNNING` sinon : la config enregistrée est alors à corriger).
 */
export async function applyNginx(api) {
  let validated = false;
  try {
    const r = await api.get('nginx/service/configtest');
    const text = String(r?.result ?? r?.response ?? r?.message ?? '');
    if (/emerg|alert|\berror\b|failed|invalid/i.test(text)) throw Object.assign(new OpnError('CONFIGTEST_FAILED', 422), { detail: text.slice(0, 500) });
    validated = true;
  } catch (e) { if (e.code !== 'NOT_FOUND') throw e; }
  await api.post('nginx/service/reconfigure');
  const status = await getStatus(api);
  if (status !== 'running') throw Object.assign(new OpnError('NGINX_NOT_RUNNING', 502), { detail: status });
  return { applied: true, validated, status };
}

// ── CRUD complet (os-nginx) ────────────────────────────────────────────────────────────
// Noms de champs isolés dans ces `spec` ; l'écriture relue (`verify`) signale ceux que la version installée n'expose pas.
const TIME_RX = /^\d{1,6}[smhd]?$/;
const SIZE_RX = /^\d{1,6}[kKmMgG]?$/;
const NAMES_RX = /^[A-Za-z0-9*._-]{1,253}$/;
const LISTEN_RX = /^(?:\[[0-9a-fA-F:.]{2,45}\]:|[0-9.*]{1,45}:)?\d{1,5}$/;
const URL_RX = /^[^\s{};"'`#\x00-\x1f]{1,255}$/;
export const MATCH_TYPES = { prefix: '', exact: '=', regex: '~', regex_ci: '~*', prefix_priority: '^~' };
export const LB_ALGORITHMS = { roundrobin: '', ip_hash: 'ip_hash', least_conn: 'least_conn' };

export const ENT = {
  upstreamServers: makeEntity({
    base: 'nginx/settings', key: 'upstream_server', noun: 'Upstreamserver', plural: 'upstreamserver',
    names: { search: ['searchupstreamserver'] },
    spec: {
      description: f.text(), address: f.host({ req: true, api: 'server' }), port: f.int(1, 65535, { req: true }), weight: f.int(0, 1000, { api: 'priority' }),
      max_fails: f.int(0, 1000), fail_timeout: f.int(1, 86400),
    },
    usedBy: () => [[ENT.upstreams, 'serverentries']],
  }),
  upstreams: makeEntity({
    base: 'nginx/settings', key: 'upstream', noun: 'Upstream', plural: 'upstream',
    names: { search: ['searchupstream'] },
    spec: {
      description: f.text({ req: true }), serverentries: f.uuids({ req: true }),
      load_balancing_algorithm: f.enum(Object.keys(LB_ALGORITHMS), { def: 'roundrobin', map: LB_ALGORITHMS }),
    },
    usedBy: () => [[ENT.locations, 'upstream']],
  }),
  locations: makeEntity({
    base: 'nginx/settings', key: 'location', noun: 'Location', plural: 'location',
    names: { search: ['searchlocation'] },
    spec: {
      description: f.text({ req: true }), urlpattern: f.rx(URL_RX, { req: true }), matchtype: f.enum(Object.keys(MATCH_TYPES), { def: 'prefix', map: MATCH_TYPES }),
      upstream: f.uuid({ blank: true }), websocket: f.bool(), client_max_body_size: f.rx(SIZE_RX, { blank: true }),
      proxy_read_timeout: f.rx(TIME_RX, { blank: true }), proxy_send_timeout: f.rx(TIME_RX, { blank: true }),
    },
    usedBy: () => [[ENT.httpServers, 'locations']],
  }),
  httpServers: makeEntity({
    base: 'nginx/settings', key: 'httpserver', noun: 'Httpserver', plural: 'httpserver', label: 'servername',
    names: { search: ['searchhttpserver'] },
    spec: {
      description: f.text(), servername: f.list(NAMES_RX, { req: true }), listen_http_address: f.list(LISTEN_RX, { def: ['80'] }),
      listen_https_address: f.list(LISTEN_RX), certificate: f.rx(REF_RX, { blank: true }), https_only: f.bool(), locations: f.uuids(),
    },
  }),
};

const named = (rows, ...keys) => rows.map((r) => ({ uuid: r.uuid, name: String(keys.map((k) => r[k]).find(Boolean) ?? r.uuid).slice(0, 120) }));
const soft = (p) => p.catch((e) => { if (e.code === 'AUTH') throw e; return []; });

export async function getLookups(api) {
  const [upstreamServers, upstreams, locations, certificates] = await Promise.all([
    soft(ENT.upstreamServers.rawRows(api)), soft(ENT.upstreams.rawRows(api)), soft(ENT.locations.rawRows(api)),
    soft(ENT.httpServers.template(api).then((t) => optionsOf(t, 'certificate'))),
  ]);
  return {
    upstreamServers: upstreamServers.map((r) => ({ uuid: r.uuid, name: `${r.server ?? '?'}:${r.port ?? '?'}` })),
    upstreams: named(upstreams, 'description', 'name'), locations: named(locations, 'description', 'urlpattern'), certificates,
    matchTypes: Object.keys(MATCH_TYPES), algorithms: Object.keys(LB_ALGORITHMS),
  };
}

const csvList = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);

/**
 * Crée OU met à jour (clé : description `ologicos-<domaine>`) Upstream Server + Upstream + Location + HTTP Server, puis applique.
 * En cas d'échec (écriture ou application), objets créés supprimés et objets modifiés rétablis.
 */
export async function upsertServer(api, input = {}) {
  const allowed = ['domain', 'upstreamIp', 'upstreamPort', 'certUuid', 'enableWebsocket'];
  if (!input || typeof input !== 'object') throw new OpnError('invalid_input', 400);
  for (const k of Object.keys(input)) if (!allowed.includes(k)) throw new OpnError('invalid_input', 400);
  if (typeof input.domain !== 'string' || input.domain.startsWith('*') || !DOMAIN_RX.test(input.domain) || input.domain.length > 120) throw new OpnError('invalid_input', 400);
  const domain = input.domain.toLowerCase();
  const address = need(HOST_RX, input.upstreamIp);
  const port = Number(input.upstreamPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new OpnError('invalid_input', 400);
  const cert = input.certUuid === undefined || input.certUuid === '' ? '' : need(REF_RX, input.certUuid);
  if (input.enableWebsocket !== undefined && typeof input.enableWebsocket !== 'boolean') throw new OpnError('invalid_input', 400);
  const tag = `ologicos-${domain}`;
  const find = async (ent) => (await ent.rawRows(api)).find((r) => r.description === tag)?.uuid ?? null;

  const created = []; const changed = []; // changed : [entité, uuid, fiche d'origine]
  const upsert = async (ent, values, merge) => {
    const uuid = await find(ent);
    if (!uuid) { const r = await ent.create(api, values); created.push([ent, r.uuid]); return r.uuid; }
    const before = await ent.raw(api, uuid);
    await ent.update(api, uuid, merge ? merge(before, values) : values);
    changed.push([ent, uuid, before]);
    return uuid;
  };
  try {
    const us = await upsert(ENT.upstreamServers, { description: tag, address, port });
    const up = await upsert(ENT.upstreams, { description: tag, serverentries: [us] });
    const loc = await upsert(ENT.locations, { description: tag, urlpattern: '/', matchtype: 'prefix', upstream: up, websocket: input.enableWebsocket === true });
    const srv = await upsert(ENT.httpServers, {
      description: tag, servername: [domain], listen_http_address: ['80'], ...(cert ? { listen_https_address: ['443'], certificate: cert, https_only: true } : {}), locations: [loc],
    }, (before, v) => ({ ...v, locations: [...new Set([...csvList(before.locations), loc])] }));
    const applied = await applyNginx(api);
    return { upstreamServer: us, upstream: up, location: loc, httpServer: srv, created: created.length, applied: applied.applied, status: applied.status };
  } catch (e) {
    let left = 0;
    for (const [ent, uuid, before] of changed.reverse()) { try { await ent.restore(api, uuid, before); } catch { left += 1; } }
    for (const [ent, uuid] of created.reverse()) { try { await ent.destroy(api, uuid); } catch { left += 1; } }
    if (e.code === 'NGINX_NOT_RUNNING') await api.post('nginx/service/reconfigure').catch(() => undefined); // relance avec la config rétablie
    if (left) e.detail = `rollback_incomplete:${left}`;
    throw e;
  }
}
