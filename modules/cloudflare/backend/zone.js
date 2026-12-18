// Réglages de zone, purge de cache et analytics DNS.
import { CfError } from './client.js';
import { dnssecStatus } from './dns.js';

const bad = (code = 'invalid_input') => new CfError(code);
/** Réglages modifiables : liste blanche (id API → valeurs autorisées). */
export const SETTINGS = {
  ssl: ['off', 'flexible', 'full', 'strict'],
  always_use_https: ['on', 'off'],
  development_mode: ['on', 'off'],
  security_level: ['essentially_off', 'low', 'medium', 'high', 'under_attack'],
  min_tls_version: ['1.0', '1.1', '1.2', '1.3'],
};
const URLRE = /^https?:\/\/[^\s]{1,2040}$/;
const HOSTRE = /^[A-Za-z0-9.-]{1,253}$/;
const TAGRE = /^[\w.:-]{1,128}$/;

export async function getSettings(api, zone) {
  const out = {};
  const results = await Promise.allSettled(Object.keys(SETTINGS).map((k) => api.call('GET', `zones/${zone.id}/settings/${k}`).then((r) => [k, r.result?.value])));
  for (const r of results) if (r.status === 'fulfilled' && r.value[1] !== undefined) out[r.value[0]] = String(r.value[1]);
  const dnssec = await dnssecStatus(api, zone).catch(() => ({ status: 'unknown' }));
  return { zone: zone.name, settings: out, dnssec: dnssec.status, allowed: SETTINGS };
}

export async function setSetting(api, zone, setting, value) {
  const allowed = SETTINGS[setting];
  if (!allowed) throw bad('invalid_setting');
  if (!allowed.includes(String(value))) throw bad('invalid_value');
  const { result } = await api.call('PATCH', `zones/${zone.id}/settings/${setting}`, { json: { value: String(value) } });
  return { setting, value: String(result?.value ?? value) };
}

/** Purge : `everything` OU une liste (urls | hosts | tags), jamais les deux. */
export async function purgeCache(api, zone, { everything, urls, hosts, tags } = {}) {
  const list = (a, re, max) => {
    if (a === undefined) return undefined;
    if (!Array.isArray(a) || a.length === 0 || a.length > max || !a.every((x) => typeof x === 'string' && re.test(x))) throw bad('invalid_input');
    return a;
  };
  const files = list(urls, URLRE, 30); const h = list(hosts, HOSTRE, 30); const t = list(tags, TAGRE, 30);
  const given = [files, h, t].filter(Boolean).length;
  if (everything === true) { if (given) throw bad('invalid_input'); await api.call('POST', `zones/${zone.id}/purge_cache`, { json: { purge_everything: true } }); return { scope: 'everything' }; }
  if (given !== 1) throw bad('invalid_input');
  await api.call('POST', `zones/${zone.id}/purge_cache`, { json: files ? { files } : h ? { hosts: h } : { tags: t } });
  return { scope: files ? 'urls' : h ? 'hosts' : 'tags', count: (files ?? h ?? t).length };
}

/** Analytics DNS : total, par type d'enregistrement et par code de réponse sur `hours` heures.
 *  L'offre gratuite limite la période à 6 h (code 1034) : on retente avec 6 h et on le signale (`limited`). */
export async function dnsAnalytics(api, zone, hours = 24) {
  const asked = Math.min(Math.max(Number(hours) || 24, 1), 168);
  const fetchFor = async (h) => {
    const since = new Date(Date.now() - h * 3_600_000).toISOString();
    const until = new Date().toISOString();
    const rep = (dimensions) => api.call('GET', `zones/${zone.id}/dns_analytics/report`, { query: { metrics: 'queryCount', ...(dimensions ? { dimensions, limit: 20, sort: '-queryCount' } : {}), since, until } });
    // Une dimension non incluse dans l'offre (plan_limit) est signalée (null) sans bloquer le reste.
    const optional = async (dimensions) => { try { return rows(await rep(dimensions)); } catch (e) { if (e.code === 'plan_limit') return null; throw e; } };
    const rows = (r) => (Array.isArray(r.result?.data) ? r.result.data : []).map((d) => ({ key: String(d.dimensions?.[0] ?? ''), count: Number(d.metrics?.[0]) || 0 }));
    const sum = await rep(undefined);
    const total = Number(sum.result?.totals?.queryCount ?? sum.result?.totals?.[0] ?? sum.result?.data?.[0]?.metrics?.[0]) || 0;
    return { zone: zone.name, hours: h, total, byType: await optional('queryType'), byResponseCode: await optional('responseCode') };
  };
  try { return { ...(await fetchFor(asked)), limited: false }; } catch (e) {
    if (e.code !== 'period_limit' || asked <= 6) throw e;
    return { ...(await fetchFor(6)), limited: true, requestedHours: asked };
  }
}
