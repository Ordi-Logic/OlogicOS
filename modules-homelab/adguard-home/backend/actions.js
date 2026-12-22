// Actions et lectures live sur AdGuard Home. Les écarts de version (0.107.x) sont isolés ici avec repli.
import { AdgError } from './client.js';
import { normQueryLog, normFiltering } from './collectors.js';
import { withLock } from './state.js';
import * as V from './validate.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const notFound = (e) => e instanceof AdgError && e.code === 'NOT_FOUND';

// ── Protection ──────────────────────────────────────────────────────────────────────────────────
export async function setProtection(api, input, opts) {
  const { enabled, durationMs } = V.protection(input, opts);
  await api.post('protection', { enabled, ...(durationMs ? { duration: durationMs } : {}) });
  return { enabled, durationSec: durationMs ? durationMs / 1000 : null };
}

// ── Journal ─────────────────────────────────────────────────────────────────────────────────────
/** Journal paginé. `client`/`search` sont aussi refiltrés ici : la sémantique de `search` varie selon la version. */
export async function queryLog(api, rawQuery) {
  const q = V.queryLogQuery(rawQuery);
  const body = await api.getObject('querylog', {
    limit: q.limit, response_status: q.status, ...(q.search || q.client ? { search: q.search ?? q.client } : {}), ...(q.olderThan ? { older_than: q.olderThan } : {}),
  });
  const r = normQueryLog(body);
  const s = q.search?.toLowerCase(); const c = q.client?.toLowerCase();
  r.entries = r.entries.filter((e) => (!s || e.domain.toLowerCase().includes(s) || e.client.toLowerCase().includes(s) || (e.clientName ?? '').toLowerCase().includes(s))
    && (!c || e.client.toLowerCase() === c || (e.clientName ?? '').toLowerCase() === c));
  return r;
}

// ── Réécritures DNS ─────────────────────────────────────────────────────────────────────────────
export async function listRewrites(api) {
  const rows = await api.get('rewrite/list');
  return arr(rows).filter((r) => r && typeof r.domain === 'string' && typeof r.answer === 'string').map((r) => ({ domain: r.domain, answer: r.answer, enabled: r.enabled !== false }));
}
const same = (a, b) => a.domain.toLowerCase() === b.domain.toLowerCase() && a.answer.toLowerCase() === b.answer.toLowerCase();

/** Idempotent : ajoute l'entrée si elle n'existe pas (le retry d'une synchro partielle est sans effet). */
export async function ensureRewrite(api, entry) {
  const e = V.rewriteEntry(entry);
  if ((await listRewrites(api)).some((r) => same(r, e))) return { changed: false, ...e };
  await api.post('rewrite/add', e);
  return { changed: true, ...e };
}
export async function removeRewrite(api, entry) {
  const e = V.rewriteEntry(entry);
  if (!(await listRewrites(api)).some((r) => same(r, e))) return { changed: false, ...e };
  await api.post('rewrite/delete', e);
  return { changed: true, ...e };
}
/** `PUT rewrite/update` (0.107.41+) ; sinon suppression + ajout, avec restauration de l'ancienne entrée si l'ajout échoue. */
export async function updateRewrite(api, target, update) {
  const t = V.rewriteEntry(target); const u = V.rewriteEntry(update);
  try { await api.put('rewrite/update', { target: t, update: u }); return u; } catch (e) { if (!notFound(e)) throw e; }
  await api.post('rewrite/delete', t);
  try { await api.post('rewrite/add', u); } catch (e) { await api.post('rewrite/add', t).catch(() => {}); throw e; }
  return u;
}

// ── Règles personnalisées & listes ──────────────────────────────────────────────────────────────
export async function filteringStatus(api) {
  const f = normFiltering(await api.getObject('filtering/status'));
  if (!f) throw new AdgError('PROTOCOL');
  return f;
}

/** Ajoute/retire une règle de blocage ou d'exception. Lecture-modification-écriture sérialisée (set_rules remplace tout). */
export function applyRule(api, instanceId, domainIn, kind, remove = false) {
  const { domain, rule, opposite } = V.ruleFor(domainIn, kind);
  return withLock(instanceId, async () => {
    const rules = (await filteringStatus(api)).userRules;
    let next = rules.filter((r) => r.trim() !== opposite);
    if (remove) next = next.filter((r) => r.trim() !== rule);
    else if (!next.some((r) => r.trim() === rule)) next.push(rule);
    const changed = next.length !== rules.length || next.some((r, i) => r !== rules[i]);
    if (changed) await api.post('filtering/set_rules', { rules: V.userRules(next) });
    return { changed, domain, rule, kind, removed: remove };
  });
}
export const setUserRules = (api, instanceId, rules) => withLock(instanceId, () => api.post('filtering/set_rules', { rules: V.userRules(rules) }));

export async function addFilter(api, { name, url, whitelist = false }) {
  await api.post('filtering/add_url', { name: V.filterName(name), url: V.filterUrl(url), whitelist: whitelist === true });
}
export async function removeFilter(api, { url, whitelist = false }) {
  await api.post('filtering/remove_url', { url: V.filterUrl(url), whitelist: whitelist === true });
}
export async function setFilter(api, { url, enabled, whitelist = false }) {
  const u = V.filterUrl(url);
  if (typeof enabled !== 'boolean') throw new AdgError('invalid_input');
  const cur = (await filteringStatus(api)).lists.find((l) => l.url === u && l.kind === (whitelist ? 'allow' : 'block'));
  if (!cur) throw new AdgError('NOT_FOUND');
  await api.post('filtering/set_url', { url: u, whitelist: whitelist === true, data: { name: cur.name, url: u, enabled } });
}
/** Force le rafraîchissement des listes de blocage et d'exceptions ; retourne le nombre de listes mises à jour. */
export async function refreshFilters(api) {
  let updated = 0;
  for (const whitelist of [false, true]) {
    const r = await api.post('filtering/refresh', { whitelist });
    if (typeof r?.updated === 'number') updated += r.updated;
  }
  return { updated };
}

// ── Services bloqués & clients ──────────────────────────────────────────────────────────────────
/** 0.107.37+ : `blocked_services/all` + `get` ; avant : `services` + `list`. Les icônes SVG ne sont jamais relayées. */
export async function getServices(api) {
  let all; let blocked; let schedule = null;
  try {
    const a = await api.getObject('blocked_services/all');
    all = arr(a.blocked_services).map((s) => ({ id: String(s.id), name: String(s.name ?? s.id).slice(0, 100) }));
    const g = await api.getObject('blocked_services/get');
    blocked = arr(g.ids).map(String); schedule = g.schedule ?? null;
  } catch (e) {
    if (!notFound(e)) throw e;
    all = arr(await api.get('blocked_services/services')).map((id) => ({ id: String(id), name: String(id) }));
    blocked = arr(await api.get('blocked_services/list')).map(String);
  }
  const set = new Set(blocked);
  return { services: all.map((s) => ({ ...s, blocked: set.has(s.id) })), schedule };
}
export async function setServices(api, ids) {
  const want = V.serviceIds(ids);
  const { services, schedule } = await getServices(api);
  const known = new Set(services.map((s) => s.id));
  if (!want.every((i) => known.has(i))) throw new AdgError('invalid_input');
  try { await api.put('blocked_services/update', { ids: want, ...(schedule ? { schedule } : {}) }); } catch (e) { if (!notFound(e)) throw e; await api.post('blocked_services/set', want); }
  return { ids: want };
}

export async function listClients(api) {
  const c = await api.getObject('clients');
  return {
    clients: arr(c.clients).map((x) => ({ name: String(x.name ?? '').slice(0, 100), ids: arr(x.ids).map(String).slice(0, 10), blockedServices: arr(x.blocked_services).length, filtering: x.filtering_enabled !== false })),
    auto: arr(c.auto_clients).slice(0, 200).map((x) => ({ name: String(x.name ?? '').slice(0, 100), ip: String(x.ip ?? '').slice(0, 64), source: String(x.source ?? '').slice(0, 30) })),
  };
}
