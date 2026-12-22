// ctx.instance est résolu et autorisé par le cœur (secret déchiffré, jamais renvoyé).
// Les erreurs exposées sont des codes : aucun secret dans les messages.
import { collect, liveSel } from './collect.js';
import { stateOf, loadLatest, audit } from './state.js';
import { setAuto, setManual } from './fan.js';
import * as A from './actions.js';
import { normConfig, checkPower, MCP_POWER_ACTIONS } from './validate.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const SEV = { info: 0, warning: 1, critical: 2 };

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { signal: ctx.signal, force: true });
  return (await loadLatest(ctx, ctx.instance.id)) ?? null;
}

export const getTelemetry = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  if (!s) return { instanceId: ctx.instance.id, name: ctx.instance.name, status: 'unknown' };
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, status: s.status, ts: s.ts, identity: s.identity,
    powerState: s.powerState, health: s.health, totals: s.totals,
    temperatures: (s.temps ?? []).map(({ name, kind, celsius }) => ({ name, kind, celsius })),
    fans: (s.fans ?? []).map(({ name, rpm, pct }) => ({ name, rpm, percent: pct })),
    fanControl: s.fanControl, alerts: s.alerts,
  };
});

export const readSelLogs = (args, ctx) => guard(async () => {
  const limit = Math.min(Number(args.limit) || 30, 30);
  const min = SEV[args.minSeverity] ?? 0;
  const entries = (await liveSel(ctx.instance, ctx, { signal: ctx.signal })).filter((e) => SEV[e.severity] >= min).slice(0, limit);
  return { instanceId: ctx.instance.id, total: entries.length, entries };
});

export const setFanSpeed = (args, ctx) => guard(async () => {
  const cfg = normConfig(ctx.instance.config);
  const target = args.auto === true ? 'auto' : `manual:${args.percent}`;
  try {
    if (args.auto === true) await setAuto(cfg, ctx, ctx.instance, { reason: 'mcp', signal: ctx.signal });
    else await setManual(cfg, ctx, ctx.instance, args.percent, { signal: ctx.signal });
    await audit(ctx, ctx.instance, 'mcp.fans', target, 'ok');
    return { instanceId: ctx.instance.id, fanControl: stateOf(ctx.instance.id).fan };
  } catch (e) { await audit(ctx, ctx.instance, 'mcp.fans', target, e.code ?? 'error'); throw e; }
});

export const powerAction = (args, ctx) => guard(async () => {
  checkPower(args.action, MCP_POWER_ACTIONS);
  try {
    const r = await A.power(ctx.instance, ctx, args.action, { signal: ctx.signal });
    await audit(ctx, ctx.instance, 'mcp.power', args.action, 'ok');
    return { instanceId: ctx.instance.id, ...r };
  } catch (e) { await audit(ctx, ctx.instance, 'mcp.power', args.action, e.code ?? 'error'); throw e; }
});

/** Faits de topologie (factsVersion 1) : le contrôleur BMC (iDRAC/Supermicro) à son adresse de gestion. Lecture seule. */
export const getTopologyFacts = (_a, ctx) => guard(async () => {
  const s = (await loadLatest(ctx, ctx.instance.id)) ?? null;
  const ipv4 = (h) => (/^\d{1,3}(\.\d{1,3}){3}$/.test(String(h ?? '')) ? [String(h)] : []);
  return { factsVersion: 1, priority: 60, ts: Date.now(), devices: [{ key: 'bmc', role: 'server', name: ctx.instance.name, macs: [], ips: ipv4(ctx.instance.config?.host), status: s?.status === 'down' ? 'down' : s?.status === 'degraded' ? 'degraded' : s ? 'up' : 'unknown', meta: { bmc: true } }] };
});
