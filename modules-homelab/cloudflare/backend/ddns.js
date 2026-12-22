// DNS dynamique : met à jour les enregistrements A/AAAA suivis avec l'IP publique du site (maître ou satellite).
// Ne crée jamais d'enregistrement : un nom introuvable est signalé (`not_found`), pas inventé.
import { CfError, lookupPublicIp } from './client.js';
import { listZones } from './dns.js';
import { stateOf, withLock } from './state.js';

const FQDN = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)+$/;

/** `ddnsRecords` : noms complets séparés par virgule, espace ou retour ligne (20 max). */
export function parseNames(raw) {
  const out = [];
  for (const n of String(raw ?? '').toLowerCase().split(/[\s,;]+/)) {
    const v = n.replace(/\.$/, '');
    if (v && FQDN.test(v) && !out.includes(v)) out.push(v);
  }
  return out.slice(0, 20);
}

const zoneFor = (zones, name) => zones.filter((z) => name === z.name || name.endsWith(`.${z.name}`)).sort((a, b) => b.name.length - a.name.length)[0] ?? null;

/** Synchronise. `dryRun` : compare sans écrire. Retourne { ip, results[] }. */
export async function syncDdns(instance, ctx, api, { dryRun = false } = {}) {
  const cfg = instance.config ?? {};
  const names = parseNames(cfg.ddnsRecords);
  const ip = await lookupPublicIp(ctx, { ipv6: cfg.ddnsIpv6 === true });
  if (!ip.ipv4 && !ip.ipv6) return { ip, results: [], error: 'ip_unavailable' };
  if (names.length === 0) return { ip, results: [], error: 'no_records' };
  const zones = await listZones(api);
  const wanted = [['A', ip.ipv4]];
  if (cfg.ddnsIpv6 === true) wanted.push(['AAAA', ip.ipv6]);
  const results = [];
  for (const name of names) {
    const zone = zoneFor(zones, name);
    if (!zone) { results.push({ name, type: '*', status: 'not_found' }); continue; }
    for (const [type, value] of wanted) {
      if (!value) { if (type === 'AAAA') results.push({ name, type, status: 'ip_unavailable' }); continue; }
      try {
        const recs = await api.list(`zones/${zone.id}/dns_records`, { type, name }, 10);
        if (recs.length === 0) { results.push({ name, type, status: 'not_found' }); continue; }
        for (const r of recs) {
          if (r.content === value) { results.push({ name, type, status: 'unchanged', ip: value }); continue; }
          if (dryRun) { results.push({ name, type, status: 'would_update', from: r.content, ip: value }); continue; }
          await withLock(instance.id, () => api.call('PATCH', `zones/${zone.id}/dns_records/${r.id}`, { json: { content: value } }));
          results.push({ name, type, status: 'updated', from: r.content, ip: value });
        }
      } catch (e) { results.push({ name, type, status: 'failed', code: e.code ?? 'error' }); }
    }
  }
  return { ip, results };
}

/** Exécute + émet les événements aux transitions (échec une fois, puis retour à la normale). */
export async function runDdns(instance, ctx, api, opts = {}) {
  const st = stateOf(instance.id);
  if (st.ddnsRun) return st.ddnsRun;
  st.ddnsRun = (async () => {
    const r = await syncDdns(instance, ctx, api, opts);
    const emit = (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: true });
    if (!opts.dryRun) {
      for (const x of r.results) {
        const k = `${x.name}/${x.type}`;
        const recovered = () => { if (st.ddnsFailed.delete(k)) emit('cloudflare.ddns.recovered', { name: x.name, type: x.type }, 'info'); };
        if (x.status === 'updated') { recovered(); emit('cloudflare.ddns.updated', { name: x.name, type: x.type, from: x.from, ip: x.ip }, 'info'); }
        else if (x.status === 'failed' || x.status === 'not_found') { if (!st.ddnsFailed.has(k)) { st.ddnsFailed.add(k); emit('cloudflare.ddns.failed', { name: x.name, type: x.type, code: x.code ?? x.status }, 'warning'); } }
        else recovered();
      }
    }
    st.ddnsLast = { ts: new Date().toISOString(), ip: r.ip, results: r.results, error: r.error ?? null };
    return r;
  })().finally(() => { st.ddnsRun = null; });
  return st.ddnsRun;
}

export { CfError };
