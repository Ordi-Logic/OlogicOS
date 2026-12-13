// os-acme-client : certificats, comptes, automatisations, renouvellement.
import { OpnError } from './client.js';
import { checkUuid } from './actions.js';
import { rowsOf, flag, num, search } from './plugins.js';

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
  return rowsOf(await api.post('acmeclient/certificates/searchCertificate', search)).filter((r) => r.uuid).map((r) => normCertificate(r, now));
}
export const listAccounts = async (api) => rowsOf(await api.post('acmeclient/accounts/searchAccount', search))
  .map((r) => ({ uuid: r.uuid, enabled: flag(r.enabled), name: r.name ?? null, email: r.email ?? null, ca: caName(r.ca), status: status(r.statusCode) }));
export const listAutomations = async (api) => rowsOf(await api.post('acmeclient/actions/searchAction', search))
  .map((r) => ({ uuid: r.uuid, enabled: flag(r.enabled), name: r.name ?? null, type: r.type ?? null, lastUpdate: epochMs(r.lastUpdate) === null ? null : new Date(epochMs(r.lastUpdate)).toISOString() }));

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
