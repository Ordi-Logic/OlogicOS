import { readConfig } from './config.js';
import { runtime } from './state.js';
import { RANGE_KEYS } from './runtime.js';

// ctx.instance est résolu par le cœur ; on ne renvoie JAMAIS sa configuration brute (comptes et mots de passe).
const serverOf = async (ctx) => runtime.get(ctx.instance.id) ?? runtime.apply(ctx.instance);

export async function getStatus(_args, ctx) {
  const st = await serverOf(ctx);
  await runtime.health(st);
  return runtime.status(st);
}

export async function getStats(args, ctx) {
  const range = RANGE_KEYS.includes(args?.range) ? args.range : '24h';
  const s = await runtime.stats(ctx.instance.id, { range });
  return { instanceId: String(ctx.instance.id), range, totals: s.totals, series: s.series.slice(-96) };
}

export async function checkConfig(_args, ctx) {
  const { cfg, errors } = readConfig(ctx.instance.config);
  const st = await serverOf(ctx);
  return {
    instanceId: String(ctx.instance.id), valid: errors.length === 0, errors, port: cfg.port, authMode: cfg.authMode, allowedMethods: cfg.allowedMethods,
    hostKeySource: cfg.hostKeySource, hostKey: st.hostKey ?? null, accounts: cfg.accounts.length + cfg.accountKeys.filter((a) => !cfg.accounts.some((x) => x.name.toLowerCase() === a.name.toLowerCase())).length,
    mounts: cfg.mounts.map((m) => ({ path: `/${m.name}`, source: m.source, access: m.access, restricted: m.users.length > 0, userFolder: m.userFolder })),
    listening: st.listen?.tcp ?? null, bindError: st.bindError,
  };
}

/** Journal d'authentification : adresses IP masquées, jamais de preuve ni de mot de passe. */
export async function tailAuthLog(args, ctx) {
  const limit = Math.min(Math.max(Number(args?.limit) || 50, 1), 200);
  const rows = await runtime.logs(ctx.instance.id, { limit, ok: typeof args?.ok === 'boolean' ? args.ok : undefined });
  const mask = (ip) => String(ip ?? '').replace(/(\d+\.\d+)\.\d+\.\d+$/, '$1.x.x').replace(/(:[0-9a-f]*){4}$/i, ':x:x:x:x');
  return { instanceId: String(ctx.instance.id), entries: rows.map((r) => ({ ts: r.ts, ip: mask(r.ip), user: r.user, ok: r.ok, method: r.method ?? null, locked: r.locked, reason: r.reason ?? null })) };
}

export async function reloadServer(_args, ctx) {
  const st = await runtime.apply(ctx.instance);
  await runtime.health(st, { force: true });
  return runtime.status(st);
}
