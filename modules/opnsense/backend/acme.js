// os-acme-client : certificats, comptes, automatisations, renouvellement.
import { OpnError } from './client.js';
import { checkUuid } from './actions.js';
import { flag, num } from './plugins.js';
import { f, makeEntity, optionsOf, DOMAIN_RX } from './crud.js';

export const WARN_DAYS = 14;
export const CRIT_DAYS = 3;
const VALIDITY_DAYS = { letsencrypt: 90, letsencrypt_test: 90, zerossl: 90, buypass: 180, buypass_test: 180 }; // durées nominales
const DAY = 86_400_000;

const caName = (v) => {
  const s = String(v ?? '').toLowerCase();
  return /zero/.test(s) ? 'ZeroSSL' : /buypass/.test(s) ? 'Buypass' : /google/.test(s) ? 'Google' : /letsencrypt|let's|lets/.test(s) ? "Let's Encrypt" : (v ? String(v) : null);
};
const challenge = (v) => (/dns/i.test(String(v ?? '')) ? 'DNS-01' : /tls/i.test(String(v ?? '')) ? 'TLS-ALPN-01' : /http|web/i.test(String(v ?? '')) ? 'HTTP-01' : (v ? String(v) : null));
const epochMs = (v) => { const n = num(v); return n === null || n <= 0 ? null : n < 1e11 ? n * 1000 : n; };
const status = (code) => { const n = num(code); return n === null || (n >= 100 && n < 200) ? 'pending' : n === 200 ? 'ok' : 'error'; };

/**
 * Normalise une ligne de searchCertificate. L'expiration réelle est lue si l'API l'expose
 * (validTo/notAfter/expires) ; sinon estimée = dernière émission + durée nominale de la CA (`estimated: true`).
 */
export function normCertificate(r, now = Date.now()) {
  const lastUpdate = epochMs(r.lastUpdate);
  const caKey = String(r.ca ?? r.caName ?? '').toLowerCase();
  const exact = epochMs(r.validTo ?? r.notAfter ?? r.expires ?? r.expiry);
  const validity = VALIDITY_DAYS[caKey] ?? (/buypass/.test(caKey) ? 180 : 90);
  const st = status(r.statusCode);
  const expiresAt = exact ?? (lastUpdate !== null && st !== 'pending' ? lastUpdate + validity * DAY : null);
  return {
    uuid: r.uuid, enabled: flag(r.enabled), commonName: r.commonName ?? r.name ?? null,
    altNames: String(r.altNames ?? '').split(/[,\s]+/).filter(Boolean),
    ca: caName(r.ca ?? r.caName), challenge: challenge(r.validationMethod ?? r.validation ?? r.challenge),
    status: st, statusCode: num(r.statusCode), lastUpdate: lastUpdate === null ? null : new Date(lastUpdate).toISOString(),
    expiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString(), estimated: exact === null && expiresAt !== null,
    daysLeft: expiresAt === null ? null : Math.floor((expiresAt - now) / DAY),
  };
}

/** Niveau d'alerte d'un certificat : 'critical' (< 3 j), 'warning' (< 14 j) ou null. Les certificats désactivés sont ignorés. */
export function expiryLevel(c) {
  if (!c.enabled || c.daysLeft === null) return null;
  return c.daysLeft < CRIT_DAYS ? 'critical' : c.daysLeft < WARN_DAYS ? 'warning' : null;
}

export async function listCertificates(api, now = Date.now()) {
  return (await ENT.certificates.rawRows(api)).map((r) => normCertificate(r, now));
}
export const listAccounts = async (api) => (await ENT.accounts.rawRows(api))
  .map((r) => ({ uuid: r.uuid, enabled: flag(r.enabled), name: r.name ?? null, email: r.email ?? null, ca: caName(r.ca), status: status(r.statusCode) }));
export const listAutomations = async (api) => (await ENT.actions.rawRows(api))
  .map((r) => ({ uuid: r.uuid, enabled: flag(r.enabled), name: r.name ?? null, type: r.type ?? null, lastUpdate: epochMs(r.lastUpdate) === null ? null : new Date(epochMs(r.lastUpdate)).toISOString() }));
export const listValidations = async (api) => (await ENT.validations.rawRows(api))
  .map((r) => ({ uuid: r.uuid, enabled: flag(r.enabled), name: r.name ?? null, method: challenge(r.method) ?? r.method ?? null, dnsService: r.dns_service ?? null }));

/** Résumé compact stocké dans le snapshot (pas de SANs ni de détails). */
export function summarize(certs) {
  const live = certs.filter((c) => c.enabled);
  const days = live.map((c) => c.daysLeft).filter((d) => d !== null);
  return {
    total: certs.length,
    ok: live.filter((c) => c.status === 'ok' && (c.daysLeft === null || c.daysLeft >= WARN_DAYS)).length,
    expiringSoon: live.filter((c) => expiryLevel(c) !== null).length,
    failed: live.filter((c) => c.status === 'error').length,
    minDaysLeft: days.length ? Math.min(...days) : null,
    certs: certs.map((c) => ({ uuid: c.uuid, commonName: c.commonName, ca: c.ca, enabled: c.enabled, status: c.status, daysLeft: c.daysLeft })),
  };
}

// Les noms d'actions diffèrent selon la version du plugin : on essaie la variante documentée puis la courte.
async function firstPath(api, paths) {
  let last;
  for (const p of paths) {
    try { return await api.post(p); } catch (e) { if (e.code !== 'NOT_FOUND') throw e; last = e; }
  }
  throw last ?? new OpnError('NOT_FOUND', 404);
}
const ok = (r) => { if (r?.result === 'failed' || r?.status === 'failed') throw new OpnError('ACME_FAILED', 502); return r; };

export async function renewCertificate(api, uuid) {
  checkUuid(uuid);
  ok(await firstPath(api, [`acmeclient/certificates/signCertificate/${uuid}`, `acmeclient/certificates/sign/${uuid}`]));
  return { uuid, started: true };
}
export async function renewAll(api) {
  ok(await firstPath(api, ['acmeclient/certificates/updateAll', 'acmeclient/certificates/updateCerts']));
  return { started: true };
}
export async function toggleCertificate(api, uuid, enabled) {
  checkUuid(uuid);
  const r = await firstPath(api, [`acmeclient/certificates/toggleCertificate/${uuid}/${enabled ? 1 : 0}`, `acmeclient/certificates/toggle/${uuid}/${enabled ? 1 : 0}`]);
  return { uuid, enabled: r?.result ? /enabled/i.test(r.result) : !!enabled };
}

/** Résout un certificat par uuid ou par nom commun exact (jamais interpolé dans une URL). */
export async function resolveCertificate(api, { certificateUuid, commonName }) {
  if ((certificateUuid ? 1 : 0) + (commonName ? 1 : 0) !== 1) throw new OpnError('invalid_input');
  if (certificateUuid) return checkUuid(certificateUuid);
  const matches = (await listCertificates(api)).filter((c) => c.commonName === commonName);
  if (matches.length !== 1) throw new OpnError(matches.length ? 'AMBIGUOUS' : 'NOT_FOUND', matches.length ? 409 : 404);
  return matches[0].uuid;
}

// ── CRUD (os-acme-client) ──────────────────────────────────────────────────────────────
// Les chemins varient selon la version du plugin (`search` / `searchAccount`…) : `makeEntity` essaie chaque variante.
// Les noms exacts de champs sont isolés dans ces `spec` (à confirmer sur une instance réelle via `get*`).
const CAS = ['letsencrypt', 'letsencrypt_test', 'zerossl', 'buypass', 'buypass_test'];
export const KEY_LENGTHS = { 2048: 'key_2048', 4096: 'key_4096', 'ec-256': 'key_ec256', 'ec-384': 'key_ec384' };
const ENUM_RX = /^[a-z0-9_]{1,64}$/;
/** Types d'actions d'automatisation proposés par l'UI (le plugin reste juge : la valeur est seulement validée par motif). */
export const ACTION_TYPES = ['configd_restart_gui', 'configd_restart_haproxy', 'configd_restart_nginx', 'upload_sftp', 'remote_ssh', 'configd_restart_squid'];

/** Fournisseurs DNS-01 et leurs champs (secret = jamais relu ni journalisé). Source unique : validation serveur + formulaire UI. */
export const DNS_PROVIDERS = [
  { id: 'dns_cf', label: 'Cloudflare', fields: [{ key: 'dns_cf_email' }, { key: 'dns_cf_key', secret: true }, { key: 'dns_cf_token', secret: true }, { key: 'dns_cf_account_id' }] },
  { id: 'dns_aws', label: 'AWS Route 53', fields: [{ key: 'dns_aws_id' }, { key: 'dns_aws_secret', secret: true }] },
  { id: 'dns_ovh', label: 'OVH', fields: [{ key: 'dns_ovh_endpoint' }, { key: 'dns_ovh_app_key' }, { key: 'dns_ovh_app_secret', secret: true }, { key: 'dns_ovh_consumer_key', secret: true }] },
  { id: 'dns_namecheap', label: 'Namecheap', fields: [{ key: 'dns_namecheap_user' }, { key: 'dns_namecheap_api', secret: true }] },
  { id: 'dns_dgon', label: 'DigitalOcean', fields: [{ key: 'dns_dgon_key', secret: true }] },
  { id: 'dns_acmedns', label: 'acme-dns', fields: [{ key: 'dns_acmedns_baseurl' }, { key: 'dns_acmedns_user' }, { key: 'dns_acmedns_password', secret: true }, { key: 'dns_acmedns_subdomain' }] },
  { id: 'dns_gd', label: 'GoDaddy', fields: [{ key: 'dns_gd_key' }, { key: 'dns_gd_secret', secret: true }] },
  { id: 'dns_gandi_livedns', label: 'Gandi LiveDNS', fields: [{ key: 'dns_gandi_livedns_key', secret: true }] },
  { id: 'dns_hetzner', label: 'Hetzner', fields: [{ key: 'dns_hetzner_token', secret: true }] },
  { id: 'dns_linode_v4', label: 'Linode', fields: [{ key: 'dns_linode_v4_key', secret: true }] },
  { id: 'dns_namecom', label: 'Name.com', fields: [{ key: 'dns_namecom_user' }, { key: 'dns_namecom_token', secret: true }] },
  { id: 'dns_duckdns', label: 'DuckDNS', fields: [{ key: 'dns_duckdns_token', secret: true }] },
  { id: 'dns_pdns', label: 'PowerDNS', fields: [{ key: 'dns_pdns_url' }, { key: 'dns_pdns_serverid' }, { key: 'dns_pdns_token', secret: true }] },
];
const DNS_IDS = DNS_PROVIDERS.map((p) => p.id);
const DNS_FIELDS = Object.fromEntries(DNS_PROVIDERS.flatMap((p) => p.fields.map((x) => [x.key, { ...x, provider: p.id }])));

const validationSpec = {
  enabled: f.bool({ def: true }),
  name: f.name({ req: true }),
  description: f.text(),
  method: f.enum(['http01', 'dns01', 'tlsalpn01'], { req: true }),
  http_service: f.rx(ENUM_RX, { blank: true }),
  http_opn_autodiscovery: f.bool(),
  http_opn_interface: f.rx(/^[a-z0-9_]{1,32}$/),
  http_haproxyInject: f.bool(),
  http_haproxyFrontends: f.uuids(),
  dns_service: f.enum(DNS_IDS, { blank: true }),
  dns_sleep: f.int(0, 3600),
  ...Object.fromEntries(Object.entries(DNS_FIELDS).map(([k, d]) => [k, d.secret ? f.secret() : f.text({ max: 512 })])),
};
// Un champ fournisseur n'est accepté que s'il appartient au fournisseur choisi dans la même requête.
const checkProvider = (_out, input) => {
  if (!input.dns_service) return;
  for (const k of Object.keys(input)) if (DNS_FIELDS[k] && DNS_FIELDS[k].provider !== input.dns_service) throw new OpnError('invalid_input', 400);
};

export const ENT = {
  accounts: makeEntity({
    base: 'acmeclient/accounts', key: 'account', noun: 'Account',
    names: { search: ['searchAccount', 'search'], get: ['getAccount', 'get'], add: ['addAccount', 'add'], set: ['setAccount', 'update'], del: ['delAccount', 'del'], toggle: ['toggleAccount', 'toggle'] },
    spec: {
      enabled: f.bool({ def: true }), name: f.name({ req: true }), description: f.text(),
      email: f.rx(/^[^\s@,;<>]{1,64}@[A-Za-z0-9.-]{1,190}$/, { req: true }), ca: f.enum(CAS, { def: 'letsencrypt' }),
      eab_kid: f.secret(), eab_hmac: f.secret(),
    },
    usedBy: () => [[ENT.certificates, 'account']],
  }),
  validations: makeEntity({
    base: 'acmeclient/validations', key: 'validation', noun: 'Validation',
    names: { search: ['searchValidation', 'search'], get: ['getValidation', 'get'], add: ['addValidation', 'add'], set: ['setValidation', 'update'], del: ['delValidation', 'del'], toggle: ['toggleValidation', 'toggle'] },
    spec: validationSpec, after: { build: checkProvider },
    usedBy: () => [[ENT.certificates, 'validationMethod']],
  }),
  actions: makeEntity({
    base: 'acmeclient/actions', key: 'action', noun: 'Action', plural: 'Action',
    names: { search: ['searchAction', 'search'], get: ['getAction', 'get'], add: ['addAction', 'add'], set: ['setAction', 'update'], del: ['delAction', 'del'], toggle: ['toggleAction', 'toggle'] },
    spec: {
      enabled: f.bool({ def: true }), name: f.name({ req: true }), description: f.text(),
      type: f.rx(ENUM_RX, { req: true }), command: f.text({ max: 255 }), parameters: f.text({ max: 255 }),
      sftp_host: f.host(), sftp_port: f.int(1, 65535), sftp_user: f.rx(/^[A-Za-z0-9._-]{1,64}$/), sftp_remote_path: f.text({ max: 255 }),
    },
    usedBy: () => [[ENT.certificates, 'restartActions']],
  }),
  certificates: makeEntity({
    base: 'acmeclient/certificates', key: 'certificate', noun: 'Certificate', label: 'name',
    names: { search: ['searchCertificate', 'search'], get: ['getCertificate', 'get'], add: ['addCertificate', 'add'], set: ['setCertificate', 'update'], del: ['delCertificate', 'del'], toggle: ['toggleCertificate', 'toggle'] },
    spec: {
      enabled: f.bool({ def: true }), commonName: f.rx(DOMAIN_RX, { req: true, api: 'name' }),
      altNames: f.list(DOMAIN_RX, { max: 100 }), description: f.text(),
      account: f.uuid({ req: true }), validationMethod: f.uuid({ req: true }),
      keyLength: f.enum(Object.keys(KEY_LENGTHS), { def: '4096', map: KEY_LENGTHS }),
      ocsp: f.bool(), restartActions: f.uuids({ max: 50 }), autoRenewal: f.bool({ def: true }), renewInterval: f.int(1, 365, { def: 60 }),
    },
  }),
};

/** Listes de référence pour les formulaires : comptes, méthodes de validation, actions, certificats déjà présents. */
export async function getLookups(api) {
  const named = (rows) => rows.map((r) => ({ uuid: r.uuid, name: String(r.name ?? r.uuid).slice(0, 120) }));
  const [accounts, validations, actions, certificates] = await Promise.all([
    ENT.accounts.rawRows(api), ENT.validations.rawRows(api), ENT.actions.rawRows(api), ENT.certificates.rawRows(api),
  ]);
  return {
    accounts: named(accounts), validations: named(validations), actions: named(actions), certificates: named(certificates),
    cas: CAS, keyLengths: Object.keys(KEY_LENGTHS), dnsProviders: DNS_PROVIDERS, actionTypes: ACTION_TYPES,
  };
}

/** Options `ssl_certificates` d'un frontend : certificats du magasin de confiance (dont ceux émis par ACME). */
export const trustCertificates = (template, field = 'ssl_certificates') => optionsOf(template, field);

/** Crée la demande de certificat puis lance l'émission ; un échec d'émission laisse la demande créée (relançable). */
export async function createCertificate(api, input, { sign = true } = {}) {
  const { uuid } = await ENT.certificates.create(api, input);
  if (!sign) return { uuid, started: false };
  try { await renewCertificate(api, uuid); return { uuid, started: true }; }
  catch (e) { return { uuid, started: false, code: e.code ?? 'error' }; }
}

export async function registerAccount(api, uuid) {
  checkUuid(uuid);
  ok(await firstPath(api, [`acmeclient/accounts/register/${uuid}`, `acmeclient/accounts/registerAccount/${uuid}`]));
  return { uuid, registered: true };
}

