// os-nginx : état, serveurs HTTP, locations, upstreams, application de la configuration.
import { OpnError } from './client.js';
import { checkUuid, need, ENUM } from './actions.js';
import { rowsOf, flag, num, search } from './plugins.js';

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
  return /running|started/.test(s) ? 'running' : /stopped|not running|disabled/.test(s) ? 'stopped' : 'error';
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

/** Valide si le plugin expose un configtest (sinon 404 → on reconfigure, nginx refuse lui-même une config invalide). */
export async function applyNginx(api) {
  let validated = false;
  try {
    const r = await api.get('nginx/service/configtest');
    const text = String(r?.result ?? r?.response ?? r?.message ?? '');
    if (/emerg|alert|\berror\b|failed|invalid/i.test(text)) throw Object.assign(new OpnError('CONFIGTEST_FAILED', 422), { detail: text.slice(0, 500) });
    validated = true;
  } catch (e) { if (e.code !== 'NOT_FOUND') throw e; }
  await api.post('nginx/service/reconfigure');
  return { applied: true, validated };
}
