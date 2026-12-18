// Zones et enregistrements DNS. Validation stricte AVANT tout appel (types, noms, contenus, TTL), liste blanche de champs en sortie.
import { CfError, isId } from './client.js';

export const TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS', 'PTR'];
const PROXIABLE = new Set(['A', 'AAAA', 'CNAME']);
const NAME = /^(?:@|(?:\*\.)?(?:[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?)(?:\.(?:[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?))*\.?)$/;
const HOST = /^(?:[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?)(?:\.(?:[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?))*\.?$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const IPV6 = /^[0-9a-fA-F:]{2,39}(?:%[A-Za-z0-9]+)?$/;
const bad = (code = 'invalid_input') => new CfError(code);
const noCtl = (s) => !/[\u0000-\u001F\u007F]/.test(s);

export const isIpv6 = (s) => IPV6.test(s) && s.includes(':') && s.split(':').length <= 8 && (s.match(/::/g) ?? []).length <= 1;

/** Nom complet (FQDN) d'un enregistrement : `@` = apex, nom relatif complété avec la zone. */
export function fqdn(name, zoneName) {
  const n = String(name ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (!n || n === '@') return zoneName;
  if (n === zoneName || n.endsWith(`.${zoneName}`)) return n;
  return `${n}.${zoneName}`;
}

/** Valide et normalise les champs d'un enregistrement ; retourne le corps de requête Cloudflare. */
export function buildBody(input, zoneName) {
  const type = String(input.type ?? '').toUpperCase();
  if (!TYPES.includes(type)) throw bad('invalid_type');
  const name = String(input.name ?? '').trim();
  if (!name || name.length > 255 || !NAME.test(name)) throw bad('invalid_name');
  const full = fqdn(name, zoneName);
  if (full.length > 253) throw bad('invalid_name');
  let content = typeof input.content === 'string' ? input.content.trim() : '';
  if (!content || content.length > 2048 || !noCtl(content)) throw bad('invalid_content');
  const body = { type, name: full };
  if (type === 'A' && !IPV4.test(content)) throw bad('invalid_content');
  if (type === 'AAAA' && !isIpv6(content)) throw bad('invalid_content');
  if (['CNAME', 'NS', 'PTR', 'MX'].includes(type)) {
    if (!HOST.test(content) || content.length > 253) throw bad('invalid_content');
  }
  if (type === 'TXT') content = content.length >= 2 && content.startsWith('"') && content.endsWith('"') ? content : `"${content.replace(/"/g, '\\"')}"`;
  if (type === 'MX') {
    const p = Number(input.priority);
    if (!Number.isInteger(p) || p < 0 || p > 65535) throw bad('invalid_priority');
    body.priority = p;
  }
  if (type === 'SRV') { // contenu « poids port cible » + priorité
    const m = /^(\d{1,5})\s+(\d{1,5})\s+(\S{1,253})$/.exec(content);
    const p = Number(input.priority);
    if (!m || !Number.isInteger(p) || p < 0 || p > 65535 || Number(m[1]) > 65535 || Number(m[2]) > 65535 || !HOST.test(m[3])) throw bad('invalid_content');
    body.data = { priority: p, weight: Number(m[1]), port: Number(m[2]), target: m[3] };
    return finish(body, input, type);
  }
  if (type === 'CAA') { // contenu `flags tag "valeur"`
    const m = /^(\d{1,3})\s+(issue|issuewild|iodef)\s+"?([^"\s]{1,253})"?$/.exec(content);
    if (!m || Number(m[1]) > 255) throw bad('invalid_content');
    body.data = { flags: Number(m[1]), tag: m[2], value: m[3] };
    return finish(body, input, type);
  }
  body.content = type === 'TXT' ? content : content.replace(/\.$/, '');
  return finish(body, input, type);
}

function finish(body, input, type) {
  const ttl = input.ttl === undefined || input.ttl === null || input.ttl === '' ? 1 : Number(input.ttl);
  if (!Number.isInteger(ttl) || (ttl !== 1 && (ttl < 60 || ttl > 86400))) throw bad('invalid_ttl');
  body.ttl = ttl;
  if (input.proxied !== undefined) {
    if (input.proxied && !PROXIABLE.has(type)) throw bad('not_proxiable');
    if (PROXIABLE.has(type)) { body.proxied = input.proxied === true; if (body.proxied) body.ttl = 1; }
  }
  if (input.comment !== undefined && input.comment !== null) {
    const c = String(input.comment);
    if (c.length > 100 || !noCtl(c)) throw bad('invalid_comment');
    body.comment = c;
  }
  return body;
}

const s = (v, max = 2048) => String(v ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, max);

/** Liste blanche de champs d'une zone. */
export const pickZone = (z) => ({
  id: s(z.id, 32), name: s(z.name, 253), status: s(z.status, 20), paused: z.paused === true, type: s(z.type, 20),
  plan: s(z.plan?.name, 60), nameServers: (Array.isArray(z.name_servers) ? z.name_servers : []).slice(0, 4).map((n) => s(n, 100)),
  originalRegistrar: s(z.original_registrar, 80) || null, modifiedOn: s(z.modified_on, 40) || null,
});

/** Liste blanche de champs d'un enregistrement. */
export function pickRecord(r) {
  const out = {
    id: s(r.id, 32), type: s(r.type, 10), name: s(r.name, 255), content: s(r.content ?? '', 2048), ttl: Number(r.ttl) || 1,
    proxied: r.proxied === true, proxiable: r.proxiable === true, comment: s(r.comment ?? '', 100) || null, modifiedOn: s(r.modified_on, 40) || null,
  };
  if (r.priority !== undefined) out.priority = Number(r.priority);
  if (r.data && r.type === 'SRV') { out.priority = Number(r.data.priority); out.content = `${r.data.weight} ${r.data.port} ${s(r.data.target, 253)}`; }
  if (r.data && r.type === 'CAA') out.content = `${r.data.flags} ${s(r.data.tag, 20)} "${s(r.data.value, 253)}"`;
  return out;
}

/** Résout une zone (nom ou id) → { id, name }. 404 si absente du compte. */
export async function resolveZone(api, ref) {
  const v = String(ref ?? '').trim().toLowerCase();
  if (isId(v)) {
    const { result } = await api.call('GET', `zones/${v}`);
    return { id: v, name: s(result?.name, 253).toLowerCase() };
  }
  if (!v || v.length > 253 || !HOST.test(v)) throw bad('invalid_zone');
  const { result } = await api.call('GET', 'zones', { query: { name: v, per_page: 5 } });
  const z = Array.isArray(result) ? result.find((x) => String(x.name).toLowerCase() === v) : null;
  if (!z) throw new CfError('NOT_FOUND', 404);
  return { id: s(z.id, 32), name: v };
}

export const listZones = async (api, search) => (await api.list('zones', search ? { name: `contains:${search}` } : {}, 200)).map(pickZone);

export async function listRecords(api, zone, f = {}, limit = 100) {
  const q = {};
  if (f.type) { if (!TYPES.includes(String(f.type).toUpperCase())) throw bad('invalid_type'); q.type = String(f.type).toUpperCase(); }
  if (f.name) q.name = s(f.name, 255).toLowerCase();
  if (f.content) q.content = s(f.content, 255);
  if (typeof f.proxied === 'boolean') q.proxied = f.proxied;
  return (await api.list(`zones/${zone.id}/dns_records`, q, Math.min(Math.max(Number(limit) || 100, 1), 5000))).map(pickRecord);
}

export async function createRecord(api, zone, input) {
  const body = buildBody(input, zone.name);
  const same = await api.list(`zones/${zone.id}/dns_records`, { type: body.type, name: body.name }, 100);
  const key = (r) => String(r.content ?? '').replace(/\.$/, '').toLowerCase();
  const wanted = body.content !== undefined ? String(body.content).replace(/\.$/, '').toLowerCase() : null;
  if (wanted !== null && same.some((r) => key(r) === wanted)) throw new CfError('duplicate_record');
  const { result } = await api.call('POST', `zones/${zone.id}/dns_records`, { json: body });
  return pickRecord(result);
}

/** Modification partielle : on fusionne avec l'enregistrement existant (le type n'est pas modifiable). */
export async function updateRecord(api, zone, recordId, patch) {
  if (!isId(recordId)) throw bad('invalid_record');
  const { result: cur } = await api.call('GET', `zones/${zone.id}/dns_records/${recordId}`);
  const c = pickRecord(cur);
  const merged = {
    type: c.type, name: patch.name ?? c.name, content: patch.content ?? c.content, ttl: patch.ttl ?? c.ttl, priority: patch.priority ?? c.priority,
    proxied: patch.proxied ?? (c.proxiable ? c.proxied : undefined), comment: patch.comment ?? c.comment ?? undefined,
  };
  if (c.type === 'TXT') merged.content = patch.content ?? c.content;
  const body = buildBody(merged, zone.name);
  const { result } = await api.call('PATCH', `zones/${zone.id}/dns_records/${recordId}`, { json: body });
  return { before: c, after: pickRecord(result) };
}

export async function deleteRecord(api, zone, recordId) {
  if (!isId(recordId)) throw bad('invalid_record');
  const { result: cur } = await api.call('GET', `zones/${zone.id}/dns_records/${recordId}`);
  await api.call('DELETE', `zones/${zone.id}/dns_records/${recordId}`);
  return pickRecord(cur);
}

export const exportRecords = (api, zone) => api.text(`zones/${zone.id}/dns_records/export`);

/** Aperçu local d'un fichier BIND (l'API Cloudflare n'a pas de dry-run) : lignes `nom [ttl] IN TYPE contenu`. */
export function previewBind(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/;.*$/, '').trim();
    const m = /^(\S+)\s+(?:(\d+)\s+)?IN\s+([A-Z]+)\s+(.+)$/.exec(line);
    if (m && TYPES.includes(m[3])) out.push({ name: s(m[1], 255), ttl: m[2] ? Number(m[2]) : 1, type: m[3], content: s(m[4], 512) });
  }
  return out;
}

export async function importRecords(api, zone, bind, { apply = false, proxied = false } = {}) {
  const text = String(bind ?? '');
  if (!text.trim() || text.length > 200_000 || text.includes('\u0000')) throw bad('invalid_input');
  const preview = previewBind(text);
  if (!apply) return { applied: false, count: preview.length, records: preview.slice(0, 200) };
  if (preview.length === 0) throw bad('invalid_input');
  const { result } = await api.upload(`zones/${zone.id}/dns_records/import`, { proxied: proxied ? 'true' : 'false' }, text);
  return { applied: true, count: preview.length, added: Number(result?.recs_added) || 0, parsed: Number(result?.total_records_parsed) || 0 };
}

export async function dnssecStatus(api, zone) {
  const { result } = await api.call('GET', `zones/${zone.id}/dnssec`);
  return { status: s(result?.status, 30) || 'unknown' };
}
