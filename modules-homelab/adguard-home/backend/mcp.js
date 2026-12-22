// ctx.instance est résolu et autorisé par le cœur (secret déchiffré, jamais renvoyé).
// Les erreurs exposées sont des codes : aucun secret dans les messages.
import { createClient } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, audit } from './state.js';
import * as A from './actions.js';
import * as V from './validate.js';

const api = (ctx) => createClient(ctx.instance.config, ctx, { signal: ctx.signal });
const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
const invalid = () => Object.assign(new Error('invalid_input'), { code: 'invalid_input' });

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { signal: ctx.signal, force: true });
  return (await loadLatest(ctx, ctx.instance.id)) ?? null;
}

/** Audit d'une action MCP : jamais de valeur sensible, seulement domaine/règle. */
async function audited(ctx, action, target, fn) {
  try {
    const r = await fn();
    await audit(ctx, ctx.instance, `mcp.${action}`, target, 'ok');
    return r;
  } catch (e) { await audit(ctx, ctx.instance, `mcp.${action}`, target, e.code ?? 'error'); throw e; }
}

export const getStats = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, status: s?.status ?? 'unknown', error: s?.error ?? null,
    version: s?.version ?? null, running: s?.running ?? null, protection: s?.protection ?? null,
    stats24h: s?.kpi ? { queries: s.kpi.queries, blocked: s.kpi.blocked, blockedPct: s.kpi.blockedPct, avgMs: s.kpi.avgMs, malware: s.kpi.malware, parental: s.kpi.parental } : null,
    topBlockedDomains: s?.top?.blocked ?? [], filters: s?.filters ? { enabled: s.filters.enabled, rulesTotal: s.filters.rulesTotal, outdated: s.filters.lists.filter((l) => l.stale).map((l) => l.name) } : null,
    alerts: s?.alerts ?? [],
  };
});

export const searchQueryLog = (args, ctx) => guard(async () => {
  const limit = Math.min(Number(args.limit) || 25, 50);
  const domain = args.domain ? V.domain(args.domain) : undefined;
  const r = await A.queryLog(api(ctx), { status: args.blockedOnly ? 'blocked' : 'all', search: domain, client: args.clientIp, limit });
  return {
    instanceId: ctx.instance.id, count: r.entries.length,
    entries: r.entries.map(({ time, domain: d, qtype, client, state, reason, rule, upstream, ms }) => ({ time, domain: d, qtype, client, state, reason, rule, upstream, ms })),
  };
});

export const setProtection = (args, ctx) => guard(() => {
  const target = args.enabled ? 'on' : `off:${args.durationSec}`;
  return audited(ctx, 'protection', target, async () => ({ instanceId: ctx.instance.id, ...(await A.setProtection(api(ctx), args, { mcp: true })) }));
});

export const listDnsRewrites = (_args, ctx) => guard(async () => ({ instanceId: ctx.instance.id, rewrites: await A.listRewrites(api(ctx)) }));

export const manageDnsRewrite = (args, ctx) => guard(async () => {
  const c = api(ctx);
  if (args.action !== 'add' && args.action !== 'delete') throw invalid();
  if (!args.domain || !args.answer) throw invalid();
  return audited(ctx, `rewrite.${args.action}`, `${String(args.domain).slice(0, 253)}→${String(args.answer).slice(0, 253)}`, async () => {
    const e = { domain: args.domain, answer: args.answer };
    const r = args.action === 'add' ? await A.ensureRewrite(c, e) : await A.removeRewrite(c, e);
    if (r.changed) ctx.events.emit('adguard-home.rewrite-changed', { op: args.action, domain: r.domain, answer: r.answer }, { instanceId: ctx.instance.id, severity: 'info' });
    return { instanceId: ctx.instance.id, ...r };
  });
});

export const toggleCustomRule = (args, ctx) => guard(() => {
  if (args.mode !== 'allow' && args.mode !== 'block') throw invalid();
  return audited(ctx, 'rule', `${args.mode}:${String(args.domain).slice(0, 253)}`, async () => {
    const r = await A.applyRule(api(ctx), ctx.instance.id, args.domain, args.mode, args.remove === true);
    if (r.changed) ctx.events.emit('adguard-home.rule-changed', { domain: r.domain, kind: r.kind, removed: r.removed }, { instanceId: ctx.instance.id, severity: 'info' });
    return { instanceId: ctx.instance.id, ...r };
  });
});
