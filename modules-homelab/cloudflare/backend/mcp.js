// ctx.instance est résolu et autorisé par le cœur (secrets déchiffrés, jamais renvoyés). Erreurs exposées : codes seulement.
import { createClient } from './client.js';
import * as D from './dns.js';
import * as Z from './zone.js';
import * as Sec from './security.js';
import * as A from './actions.js';
import { collect } from './collect.js';
import { stateOf, loadLatest } from './state.js';
import { runDdns } from './ddns.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const api = (ctx) => createClient(ctx.instance.config, ctx, { key: ctx.instance.id, signal: ctx.signal });
const user = (ctx) => (ctx.principal?.id ? String(ctx.principal.id) : 'mcp');
const zoneOf = (ctx, ref) => D.resolveZone(api(ctx), ref);

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { signal: ctx.signal, force: true });
  return loadLatest(ctx, ctx.instance.id);
}

export const getStatus = (_a, ctx) => guard(async () => {
  const s = await fresh(ctx);
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, status: s?.status ?? 'unknown', error: s?.error ?? null, token: s?.token ?? null, counts: s?.counts ?? null,
    zones: (s?.zones ?? []).map((z) => ({ name: z.name, status: z.status, records: z.records, plan: z.plan })),
    tunnels: (s?.tunnels ?? []).map((t) => ({ name: t.name, status: t.status, connections: t.connections.length })), ddns: s?.ddns ?? null,
  };
});

export const listZones = (a, ctx) => guard(async () => ({ instanceId: ctx.instance.id, zones: await D.listZones(api(ctx), a.search) }));

export const listDnsRecords = (a, ctx) => guard(async () => {
  const c = api(ctx); const zone = await D.resolveZone(c, a.zone);
  const records = await D.listRecords(c, zone, a, a.limit ?? 100);
  return { instanceId: ctx.instance.id, zone: zone.name, count: records.length, records };
});

export const createDnsRecord = (a, ctx) => guard(async () => {
  const { zone, ...input } = a;
  return { ok: true, record: await A.createRecord(api(ctx), ctx, ctx.instance, user(ctx), zone, input) };
});

export const updateDnsRecord = (a, ctx) => guard(async () => {
  const { zone, recordId, ...patch } = a;
  const r = await A.updateRecord(api(ctx), ctx, ctx.instance, user(ctx), zone, recordId, patch);
  return { ok: true, before: r.before, after: r.after };
});

export const deleteDnsRecord = (a, ctx) => guard(async () => ({ ok: true, deleted: await A.deleteRecord(api(ctx), ctx, ctx.instance, user(ctx), a.zone, a.recordId) }));

export const importDnsRecords = (a, ctx) => guard(async () => ({ ok: true, ...(await A.importRecords(api(ctx), ctx, ctx.instance, user(ctx), a.zone, a.bind, { apply: a.apply === true })) }));

export const exportDnsRecords = (a, ctx) => guard(async () => {
  const c = api(ctx); const zone = await D.resolveZone(c, a.zone);
  return { zone: zone.name, bind: (await D.exportRecords(c, zone)).slice(0, 200_000) };
});

export const getDnsAnalytics = (a, ctx) => guard(async () => Z.dnsAnalytics(api(ctx), await zoneOf(ctx, a.zone), a.hours));
export const getZoneSettings = (a, ctx) => guard(async () => Z.getSettings(api(ctx), await zoneOf(ctx, a.zone)));
export const setZoneSetting = (a, ctx) => guard(async () => ({ ok: true, ...(await A.setSetting(api(ctx), ctx, ctx.instance, user(ctx), a.zone, a.setting, a.value)) }));
export const purgeCache = (a, ctx) => guard(async () => { const { zone, ...o } = a; return { ok: true, ...(await A.purgeCache(api(ctx), ctx, ctx.instance, user(ctx), zone, o)) }; });
export const listTunnels = (_a, ctx) => guard(async () => ({ instanceId: ctx.instance.id, tunnels: await Sec.listTunnels(api(ctx), ctx.instance.config.accountId) }));
export const listFirewallRules = (a, ctx) => guard(async () => Sec.listFirewall(api(ctx), await zoneOf(ctx, a.zone)));
export const getAuditLog = (a, ctx) => guard(async () => ({ entries: await Sec.auditLog(api(ctx), ctx.instance.config.accountId, a) }));

export const getDdnsStatus = (_a, ctx) => guard(async () => {
  const r = await runDdns(ctx.instance, ctx, api(ctx), { dryRun: true });
  return { enabled: ctx.instance.config.ddnsEnabled === true, ip: r.ip, error: r.error ?? null, records: r.results };
});
export const runDdnsNow = (_a, ctx) => guard(async () => ({ ok: true, ...(await A.runDdnsNow(api(ctx), ctx, ctx.instance, user(ctx))) }));
