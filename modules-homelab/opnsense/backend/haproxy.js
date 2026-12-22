// os-haproxy : état, frontends, backends, real servers, application sécurisée (configtest avant reconfigure).
import { OpnError } from './client.js';
import { need, ENUM, TXT } from './actions.js';
import { arr, rowsOf, flag, num, search } from './plugins.js';
import { f, makeEntity, buildFrom, optionsOf, HOST_RX, DOMAIN_RX, REF_RX } from './crud.js';
import { checkUuid } from './actions.js';
import * as Acme from './acme.js';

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
  return /stopped|not running|disabled/.test(s) ? 'stopped' : /running|started/.test(s) ? 'running' : 'error'; // « not running » contient « running » : tester l'arrêt d'abord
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

// ── CRUD complet (os-haproxy) ──────────────────────────────────────────────────────────
// Les noms de champs suivent le modèle du plugin ; ils sont isolés dans ces `spec` (un champ inconnu de la version
// installée est ignoré par OPNsense) et à confirmer sur une instance réelle via `get*`.
const ENUM_RX = /^[a-z0-9_.-]{1,64}$/;
const TIME_RX = /^\d{1,6}(?:ms|s|m|h|d)?$/;
const BIND_RX = /^(?:\[[0-9a-fA-F:.]{2,45}\]|[A-Za-z0-9._*-]{1,253}):\d{1,5}$/;
export const ALGORITHMS = ['roundrobin', 'leastconn', 'source', 'uri', 'static-rr', 'random'];
/** Expressions d'ACL courantes ; la valeur est stockée par OPNsense dans le champ du même nom que l'expression. */
export const ACL_EXPRESSIONS = ['hdr', 'hdr_beg', 'hdr_end', 'hdr_sub', 'hdr_reg', 'path', 'path_beg', 'path_end', 'path_sub', 'path_reg', 'path_dir', 'src'];

const aclBuild = (out, input) => {
  if (input.value === undefined && input.expression === undefined) return;
  const expr = ENUM(ACL_EXPRESSIONS, input.expression); // liste blanche : le nom du champ cible vient de cette valeur
  if (input.value === undefined) throw new OpnError('invalid_input', 400); // expression et valeur vont ensemble
  out[expr] = TXT(typeof input.value === 'string' ? input.value : '', 255);
  if (!out[expr]) throw new OpnError('invalid_input', 400);
};
const aclRead = (values, flat) => { values.value = flat[values.expression] ?? ''; };

export const ENT = {
  servers: makeEntity({
    base: 'haproxy/settings', key: 'server', noun: 'Server',
    spec: {
      enabled: f.bool({ def: true }), name: f.name({ req: true }), description: f.text(),
      address: f.host({ req: true }), port: f.int(1, 65535, { req: true }), mode: f.enum(SERVER_MODES, { def: 'active' }),
      weight: f.int(0, 256), ssl: f.bool(), sslVerify: f.bool(), sslSNI: f.rx(HOST_RX, { blank: true }),
    },
    usedBy: () => [[ENT.backends, 'linkedServers']],
  }),
  healthchecks: makeEntity({
    base: 'haproxy/settings', key: 'healthcheck', noun: 'Healthcheck',
    spec: {
      name: f.name({ req: true }), description: f.text(), type: f.rx(ENUM_RX, { req: true }),
      interval: f.rx(TIME_RX, { blank: true }), force_ssl: f.bool(), checkport: f.int(1, 65535),
      http_method: f.rx(ENUM_RX, { blank: true }), http_uri: f.text({ max: 255 }), http_version: f.rx(/^[A-Za-z0-9./ -]{1,16}$/, { blank: true }),
      http_host: f.rx(HOST_RX, { blank: true }), http_expect: f.rx(/^[0-9A-Za-z_ !|=.-]{1,64}$/, { blank: true }),
    },
    norm: (r) => ({ uuid: r.uuid, name: r.name ?? null, description: r.description ?? '', type: r.type ?? null, interval: r.interval ?? null }),
    usedBy: () => [[ENT.backends, 'healthCheck']],
  }),
  backends: makeEntity({
    base: 'haproxy/settings', key: 'backend', noun: 'Backend',
    spec: {
      enabled: f.bool({ def: true }), name: f.name({ req: true }), description: f.text(), mode: f.enum(['http', 'tcp'], { def: 'http' }),
      algorithm: f.enum(ALGORITHMS, { def: 'roundrobin' }), linkedServers: f.uuids(),
      healthCheckEnabled: f.bool(), healthCheck: f.uuid({ blank: true }),
      persistence: f.rx(ENUM_RX, { blank: true }), persistence_cookiemode: f.rx(ENUM_RX, { blank: true }), persistence_cookiename: f.name({ blank: true }),
      forwardFor: f.bool(), http2Enabled: f.bool(),
    },
    usedBy: () => [[ENT.actions, 'useBackend'], [ENT.frontends, 'defaultBackend']],
  }),
  acls: makeEntity({
    base: 'haproxy/settings', key: 'acl', noun: 'Acl', plural: 'Acls',
    spec: {
      name: f.name({ req: true }), description: f.text(), expression: f.enum(ACL_EXPRESSIONS, { req: true }), negate: f.bool(), caseSensitive: f.bool(),
      value: { t: 'virtual' },
    },
    norm: (r) => ({ uuid: r.uuid, name: r.name ?? null, description: r.description ?? '', expression: r.expression ?? null, negate: flag(r.negate) }),
    after: { build: aclBuild, read: aclRead },
    usedBy: () => [[ENT.actions, 'linkedAcls']],
  }),
  actions: makeEntity({
    base: 'haproxy/settings', key: 'action', noun: 'Action', plural: 'Actions',
    spec: {
      name: f.name({ req: true }), description: f.text(), testType: f.enum(['if', 'unless'], { def: 'if' }), linkedAcls: f.uuids(),
      operator: f.enum(['and', 'or'], { def: 'and' }), type: f.rx(ENUM_RX, { req: true }), useBackend: f.uuid({ blank: true }),
      http_request_redirect: f.text({ max: 255 }),
    },
    norm: (r) => ({ uuid: r.uuid, name: r.name ?? null, description: r.description ?? '', type: r.type ?? null, testType: r.testType ?? null }),
    usedBy: () => [[ENT.frontends, 'linkedActions']],
  }),
  frontends: makeEntity({
    base: 'haproxy/settings', key: 'frontend', noun: 'Frontend',
    spec: {
      enabled: f.bool({ def: true }), name: f.name({ req: true }), description: f.text(), bind: f.list(BIND_RX, { req: true }),
      mode: f.enum(['http', 'tcp', 'ssl'], { def: 'http' }), defaultBackend: f.uuid({ blank: true }),
      ssl_enabled: f.bool(), ssl_certificates: f.refs(), ssl_default_certificate: f.rx(REF_RX, { blank: true }),
      ssl_hstsEnabled: f.bool(), ssl_hstsMaxAge: f.int(0, 63072000), http2Enabled: f.bool(), linkedActions: f.uuids(),
    },
  }),
};

const named = (rows) => rows.map((r) => ({ uuid: r.uuid, name: String(r.name ?? r.uuid).slice(0, 120) }));
const soft = (p) => p.catch((e) => { if (e.code === 'AUTH') throw e; return []; });

/** Listes de référence des formulaires : `{ uuid, name }` (certificats : identifiant d'option du plugin, souvent un refid). */
export async function getLookups(api) {
  const [servers, healthchecks, backends, acls, actions, certificates] = await Promise.all([
    soft(ENT.servers.rawRows(api)), soft(ENT.healthchecks.rawRows(api)), soft(ENT.backends.rawRows(api)), soft(ENT.acls.rawRows(api)), soft(ENT.actions.rawRows(api)),
    soft(ENT.frontends.template(api).then((t) => optionsOf(t, 'ssl_certificates'))),
  ]);
  return {
    servers: named(servers), healthchecks: named(healthchecks), backends: named(backends), acls: named(acls), actions: named(actions), certificates,
    algorithms: ALGORITHMS, aclExpressions: ACL_EXPRESSIONS,
  };
}

const NOT_WILDCARD = (d) => typeof d === 'string' && !d.startsWith('*') && DOMAIN_RX.test(d) && d.length <= 60;

/**
 * Publication en une opération : Real Server + Backend + ACL Host + règle `use_backend` liée à un frontend existant,
 * puis configtest ET reconfigure. OPNsense n'a pas de transaction : en cas d'échec à n'importe quelle étape, les objets
 * déjà créés sont supprimés (ordre inverse) et le frontend retrouve ses règles d'origine ; rien n'est appliqué.
 */
export async function publishService(api, input = {}) {
  const allowed = ['domain', 'backendIp', 'backendPort', 'frontendUuid', 'sslEnabled', 'sslVerify', 'healthCheckUuid', 'acme'];
  if (!input || typeof input !== 'object') throw new OpnError('invalid_input', 400);
  for (const k of Object.keys(input)) if (!allowed.includes(k)) throw new OpnError('invalid_input', 400);
  if (!NOT_WILDCARD(input.domain)) throw new OpnError('invalid_input', 400);
  const domain = input.domain.toLowerCase();
  const address = need(HOST_RX, input.backendIp);
  const port = Number(input.backendPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new OpnError('invalid_input', 400);
  const frontendUuid = checkUuid(input.frontendUuid);
  const backendTls = input.sslEnabled === true;
  const sslVerify = input.sslVerify === true;
  const hc = input.healthCheckUuid === undefined ? '' : checkUuid(input.healthCheckUuid);
  const acme = input.acme === undefined ? null : input.acme;
  if (acme !== null && (typeof acme !== 'object' || Array.isArray(acme))) throw new OpnError('invalid_input', 400);
  const certInput = acme ? { ...acme, commonName: domain } : null;
  if (certInput) buildFrom(ACME_CERT_SPEC(), certInput, { create: true }); // valide avant toute écriture

  const tag = `ologicos-${domain}`;
  const frontend = await ENT.frontends.raw(api, frontendUuid); // 404 si absent
  const prevActions = csvList(frontend.linkedActions);
  for (const [ent, label] of [[ENT.servers, 'server'], [ENT.backends, 'backend'], [ENT.acls, 'acl'], [ENT.actions, 'action']]) {
    if ((await ent.rawRows(api)).some((r) => r.name === tag)) throw Object.assign(new OpnError('EXISTS', 409), { detail: label });
  }

  const created = []; // [entité, uuid] dans l'ordre de création
  let frontendChanged = false;
  let certUuid = null;
  const rollback = async () => {
    let left = 0;
    if (frontendChanged) { try { await ENT.frontends.update(api, frontendUuid, { linkedActions: prevActions }); } catch { left += 1; } }
    if (certUuid) { try { await Acme.ENT.certificates.destroy(api, certUuid); } catch { left += 1; } }
    for (const [ent, uuid] of created.reverse()) { try { await ent.destroy(api, uuid); } catch { left += 1; } }
    return left;
  };
  try {
    const server = await ENT.servers.create(api, { name: tag, description: 'OlogicOS publish', address, port, ssl: backendTls, sslVerify });
    created.push([ENT.servers, server.uuid]);
    const backend = await ENT.backends.create(api, { name: tag, description: 'OlogicOS publish', linkedServers: [server.uuid], ...(hc ? { healthCheckEnabled: true, healthCheck: hc } : {}) });
    created.push([ENT.backends, backend.uuid]);
    const acl = await ENT.acls.create(api, { name: tag, description: 'OlogicOS publish', expression: 'hdr', value: domain });
    created.push([ENT.acls, acl.uuid]);
    const action = await ENT.actions.create(api, { name: tag, description: 'OlogicOS publish', linkedAcls: [acl.uuid], type: 'use_backend', useBackend: backend.uuid });
    created.push([ENT.actions, action.uuid]);
    await ENT.frontends.update(api, frontendUuid, { linkedActions: [...prevActions, action.uuid] });
    frontendChanged = true;
    let certificate;
    if (certInput) {
      const c = await Acme.createCertificate(api, certInput, { sign: false });
      certUuid = c.uuid; certificate = { uuid: c.uuid };
    }
    await applyHaproxy(api); // configtest bloquant, puis reconfigure
    let issuance;
    if (certUuid) issuance = await Acme.renewCertificate(api, certUuid).then(() => 'started', (e) => e.code ?? 'error'); // émission après application
    return {
      created: { server: server.uuid, backend: backend.uuid, acl: acl.uuid, action: action.uuid }, applied: true,
      ...(certificate ? { certificate: { ...certificate, issuance } } : {}),
    };
  } catch (e) {
    const left = await rollback();
    if (left) e.detail = `rollback_incomplete:${left}`;
    throw e;
  }
}
const csvList = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const ACME_CERT_SPEC = () => Acme.ENT.certificates.spec;
