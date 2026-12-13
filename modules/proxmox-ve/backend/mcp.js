// ctx.instance est résolu et autorisé par le cœur (secret déchiffré, jamais renvoyé).
// Les erreurs exposées sont des codes : aucun secret dans les messages.
import { createClient } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, audit, noteAction } from './state.js';
import * as A from './actions.js';
import { MCP_POWER_ACTIONS } from './validate.js';

const api = (ctx) => createClient(ctx.instance.config, ctx, { signal: ctx.signal });
const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { signal: ctx.signal, force: true });
  return (await loadLatest(ctx, ctx.instance.id)) ?? null;
}

export const getClusterSummary = (_args, ctx) => guard(async () => ({ instanceId: ctx.instance.id, name: ctx.instance.name, ...A.summarize(await fresh(ctx)) }));

export const listGuests = (args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  const limit = Math.min(Number(args.limit) || 100, 500);
  const guests = (s?.guests ?? []).filter((g) => !g.template && (!args.status || g.status === args.status) && (!args.node || g.node === args.node));
  return {
    instanceId: ctx.instance.id, total: guests.length,
    guests: guests.slice(0, limit).map(({ vmid, name, node, type, status, cpuPct, memPct, maxMemB, uptimeSec, tags }) => ({ vmid, name, node, type, status, cpuPct, memPct, maxMemB, uptimeSec, tags })),
  };
});

export const listTasks = (args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  const tasks = (s?.tasks ?? []).filter((t) => !args.errorsOnly || (!t.ok && !t.running)).slice(0, Math.min(Number(args.limit) || 20, 20));
  return { instanceId: ctx.instance.id, tasks };
});

export const guestPower = (args, ctx) => guard(async () => {
  if (!MCP_POWER_ACTIONS.includes(args.action)) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  noteAction(ctx.instance.id, args.vmid);
  const target = `${args.type}/${args.vmid}:${args.action}`;
  try {
    const r = await A.power(api(ctx), args.node, args.type, args.vmid, args.action);
    await audit(ctx, ctx.instance, 'mcp.power', target, 'ok');
    return { instanceId: ctx.instance.id, ...r };
  } catch (e) { await audit(ctx, ctx.instance, 'mcp.power', target, e.code ?? 'error'); throw e; }
});

export const createSnapshot = (args, ctx) => guard(async () => {
  const target = `${args.type}/${args.vmid}:${args.name}`;
  try {
    const r = await A.createSnapshot(api(ctx), args.node, args.type, args.vmid, args.name, args.description);
    await audit(ctx, ctx.instance, 'mcp.snapshot.create', target, 'ok');
    return { instanceId: ctx.instance.id, ...r };
  } catch (e) { await audit(ctx, ctx.instance, 'mcp.snapshot.create', target, e.code ?? 'error'); throw e; }
});

/** Faits de topologie (factsVersion 1) : nœuds (hyperviseurs) et invités. Les MAC/IP sont rattachés ensuite par ARP côté network-topology. */
export const getTopologyFacts = (_a, ctx) => guard(async () => {
  const s = await fresh(ctx);
  const host = String(ctx.instance.config?.host ?? '');
  const single = (s?.nodes ?? []).length === 1 && /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const st = (x) => (x === 'online' || x === 'running' ? 'up' : x === 'offline' ? 'down' : x === 'stopped' ? 'down' : 'unknown');
  return {
    factsVersion: 1, priority: 60, ts: Date.now(),
    devices: (s?.nodes ?? []).map((n) => ({ key: `node:${n.name}`, role: 'hypervisor', name: n.name, macs: [], ips: single ? [host] : [], status: st(n.status), meta: { cluster: ctx.instance.name } })),
    guests: (s?.guests ?? []).filter((g) => !g.template).slice(0, 1000).map((g) => ({ hostKey: `node:${g.node}`, vmid: g.vmid, type: g.type, name: g.name, macs: [], ips: [], status: st(g.status) })),
  };
});
