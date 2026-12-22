import { readConfig } from './config.js';
import { runtime } from './state.js';
import { RANGE_KEYS } from './runtime.js';
import { catalog } from './templates/index.js';

// ctx.instance est résolu par le cœur ; aucun secret dans la configuration TFTP, mais on ne renvoie que des vues construites.
const serverOf = async (ctx) => runtime.get(ctx.instance.id) ?? runtime.apply(ctx.instance);
const mask = (ip) => String(ip ?? '').replace(/(\d+\.\d+)\.\d+\.\d+$/, '$1.x.x').replace(/(:[0-9a-f]*){4}$/i, ':x:x:x:x');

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
    instanceId: String(ctx.instance.id), valid: errors.length === 0, errors, port: cfg.port, source: cfg.source, rootPath: cfg.rootPath, readOnly: cfg.readOnly,
    limits: { maxBlksize: cfg.maxBlksize, maxWindowsize: cfg.maxWindowsize, maxSessions: cfg.maxSessions, maxPerIp: cfg.maxPerIp },
    restricted: cfg.ipAllow.length > 0, listening: st.listen?.udp ?? null, bindError: st.bindError,
  };
}

export async function getDhcpConfig(args, ctx) {
  const st = await serverOf(ctx);
  return { instanceId: String(ctx.instance.id), ...runtime.dhcp(st, { templateId: args?.template, serverIp: args?.serverIp }) };
}

export async function listTemplates() {
  return { templates: catalog() };
}

export async function deployTemplate(args, ctx) {
  const st = await serverOf(ctx);
  try {
    const r = await runtime.deploy(st, args.template, { overwrite: args.overwrite === true, serverIpOverride: args.serverIp });
    return { instanceId: String(ctx.instance.id), ...r };
  } catch (e) { return { instanceId: String(ctx.instance.id), error: typeof e?.code === 'string' ? e.code : 'UNREACHABLE' }; }
}

/** Journal des transferts : adresses IP masquées. */
export async function tailLog(args, ctx) {
  const limit = Math.min(Math.max(Number(args?.limit) || 50, 1), 200);
  const rows = await runtime.logs(ctx.instance.id, { limit, ok: typeof args?.ok === 'boolean' ? args.ok : undefined });
  return { instanceId: String(ctx.instance.id), entries: rows.map((r) => ({ ts: r.ts, ip: mask(r.ip), op: r.op, file: r.file, ok: r.ok, code: r.code ?? null, bytes: r.bytes ?? 0 })) };
}

export async function reloadServer(_args, ctx) {
  const st = await runtime.apply(ctx.instance);
  await runtime.health(st, { force: true });
  return runtime.status(st);
}
