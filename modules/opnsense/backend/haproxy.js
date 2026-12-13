// os-haproxy : état, frontends, backends, real servers, application sécurisée (configtest avant reconfigure).
import { OpnError } from './client.js';
import { checkUuid, need, ENUM, TXT } from './actions.js';
import { arr, rowsOf, flag, num, search } from './plugins.js';

const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => (typeof x === 'object' ? (x?.value ?? x?.name) : x)).map((x) => String(x ?? '').trim()).filter(Boolean);
const SERVER_MODES = ['active', 'backup', 'disabled'];

export const normFrontend = (r) => ({
  uuid: r.uuid, enabled: flag(r.enabled), name: r.name ?? null, bind: list(r.bind), mode: r.mode ?? null,
  certificates: list(r.ssl_certificates ?? r.ssl_default_certificate), acls: list(r.linkedActions ?? r.linkedAcls ?? r.acls), description: r.description ?? '',
});
export const normBackend = (r) => ({
  uuid: r.uuid, enabled: flag(r.enabled), name: r.name ?? null, algorithm: r.algorithm ?? null, mode: r.mode ?? null,
  healthCheck: r.healthCheck ?? r.healthcheck ?? null, servers: list(r.linkedServers), description: r.description ?? '',
});
export const normServer = (r) => ({
  uuid: r.uuid, enabled: flag(r.enabled), name: r.name ?? null, address: r.address ?? null, port: num(r.port), weight: num(r.weight),
  mode: SERVER_MODES.includes(r.mode) ? r.mode : 'active', health: r.health ?? r.status ?? null, description: r.description ?? '',
});

export const listFrontends = async (api) => rowsOf(await api.post('haproxy/settings/searchFrontends', search)).map(normFrontend);
export const listBackends = async (api) => rowsOf(await api.post('haproxy/settings/searchBackends', search)).map(normBackend);
export const listServers = async (api) => rowsOf(await api.post('haproxy/settings/searchServers', search)).map(normServer);

/** Statut du service : running | stopped | error (réponse illisible ou en échec). */
export async function getStatus(api) {
  const r = await api.get('haproxy/service/status');
  const s = String(r?.status ?? r?.response ?? '').toLowerCase();
  return /running|started/.test(s) ? 'running' : /stopped|not running|disabled/.test(s) ? 'stopped' : 'error';
}

/** Compteurs temps réel (meilleur effort ; absents si HAProxy est arrêté). */
export async function getCounters(api) {
  const r = await api.get('haproxy/statistics/counters');
  return { frontends: arr(r?.frontends ?? r?.rows).length, raw: r && typeof r === 'object' ? r : {} };
}

export async function toggle(api, kind, uuid, enabled) {
  const verb = ENUM(['Frontend', 'Backend', 'Server'], kind);
  checkUuid(uuid);
  const r = await api.post(`haproxy/settings/toggle${verb}/${uuid}/${enabled ? 1 : 0}`);
  return { uuid, enabled: r?.result ? /enabled/i.test(r.result) : !!enabled };
}

/** Édition rapide d'un real server : seuls adresse, port, poids, mode et état sont modifiables. */
export function buildServerPatch(i = {}) {
  const p = {};
  if (i.address !== undefined) p.address = need(/^(?!-)(?:[A-Za-z0-9.-]{1,253}|[0-9a-fA-F:]{2,45})$/, i.address);
  if (i.port !== undefined) { const n = Number(i.port); if (!Number.isInteger(n) || n < 1 || n > 65535) throw new OpnError('invalid_input'); p.port = String(n); }
  if (i.weight !== undefined) { const n = Number(i.weight); if (!Number.isInteger(n) || n < 0 || n > 256) throw new OpnError('invalid_input'); p.weight = String(n); }
  if (i.mode !== undefined) p.mode = ENUM(SERVER_MODES, i.mode);
  if (i.enabled !== undefined) p.enabled = i.enabled === false ? '0' : '1';
  if (i.description !== undefined) p.description = TXT(i.description);
  if (!Object.keys(p).length) throw new OpnError('invalid_input');
  return p;
}
export async function setServer(api, uuid, input) {
  checkUuid(uuid);
  const r = await api.post(`haproxy/settings/setServer/${uuid}`, { server: buildServerPatch(input) });
  if (r?.result === 'failed' || r?.validations) throw Object.assign(new OpnError('VALIDATION', 422), { fields: Object.keys(r.validations ?? {}) });
  return { uuid };
}

/** Résultat de configtest : valide sauf alerte/erreur explicite dans la sortie. */
export async function configtest(api) {
  const r = await api.get('haproxy/service/configtest');
  const text = String(r?.result ?? r?.response ?? r?.message ?? '');
  return { valid: !/alert|\berror\b|fatal|failed|invalid/i.test(text) && (text !== '' || r?.status === 'ok'), message: text.slice(0, 500) };
}

/** Seul chemin d'application : configtest d'abord, reconfigure uniquement si la syntaxe est valide. */
export async function applyHaproxy(api) {
  const t = await configtest(api);
  if (!t.valid) throw Object.assign(new OpnError('CONFIGTEST_FAILED', 422), { detail: t.message });
  await api.post('haproxy/service/reconfigure');
  return { applied: true, configtest: 'ok' };
}
