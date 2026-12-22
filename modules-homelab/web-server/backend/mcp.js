import { readConfig } from './config.js';
import { runtime } from './state.js';
import { RANGE_KEYS } from './runtime.js';

// ctx.instance est résolu par le cœur ; on ne renvoie JAMAIS sa configuration brute (clé privée TLS, mots de passe).
const siteOf = async (ctx) => runtime.get(ctx.instance.id) ?? runtime.apply(ctx.instance);

export async function getStatus(_args, ctx) {
  const st = await siteOf(ctx);
  await runtime.health(st);
  return runtime.status(st);
}

/** Statistiques agrégées, sans IP cliente (l'IA ne voit jamais d'adresse brute). */
export async function getStats(args, ctx) {
  const range = RANGE_KEYS.includes(args?.range) ? args.range : '24h';
  const s = await runtime.stats(ctx.instance.id, { range, admin: false });
  return { instanceId: String(ctx.instance.id), range, totals: s.totals, series: s.series.slice(-96), topPaths: s.topPaths.slice(0, 10), topFiles: s.topFiles.slice(0, 10) };
}

export async function checkConfig(_args, ctx) {
  const { cfg, errors } = readConfig(ctx.instance.config);
  const st = await siteOf(ctx);
  return {
    instanceId: String(ctx.instance.id), valid: errors.length === 0, errors, hosts: cfg.hosts, httpPort: cfg.httpPort, httpsPort: cfg.httpsPort,
    source: cfg.source, listening: { http: st.listen?.http ?? null, https: st.listen?.https ?? null }, bindError: st.bindError,
  };
}

export async function tailAccessLog(args, ctx) {
  const limit = Math.min(Math.max(Number(args?.limit) || 50, 1), 200);
  const rows = await runtime.logs(ctx.instance.id, { limit, status: Number.isInteger(args?.status) ? args.status : undefined, pathContains: typeof args?.path === 'string' ? args.path : undefined });
  // L'IP du client est tronquée (pas d'adresse brute côté IA) ; jamais d'en-tête ni de jeton dans le journal.
  const mask = (ip) => String(ip ?? '').replace(/(\d+\.\d+)\.\d+\.\d+$/, '$1.x.x').replace(/(:[0-9a-f]*){4}$/i, ':x:x:x:x');
  return { instanceId: String(ctx.instance.id), entries: rows.map((r) => ({ ts: r.ts, ip: mask(r.ip), method: r.method, path: r.path, status: r.status, bytes: r.bytes, ms: r.ms, user: r.user })) };
}

export async function reloadSite(_args, ctx) {
  const st = await runtime.apply(ctx.instance);
  await runtime.health(st, { force: true });
  return runtime.status(st);
}

export async function generateSelfSigned(_args, ctx) {
  const st = await runtime.regenerateCert(ctx.instance);
  return { ...runtime.status(st), regenerated: true };
}

export async function listApiTokens(_args, ctx) {
  const rows = await ctx.db.forInstance(ctx.instance.id).collection('tokens').find({}).sort({ createdAt: -1 }).limit(200).toArray();
  return { tokens: rows.map((t) => ({ name: t.name, prefix: t.prefix, expiresAt: t.expiresAt ?? null, createdAt: t.createdAt })) };
}

/** Configuration « données » du site : bases attachées (alias, moteur, tables/colonnes exposées) sans identifiant ni hôte. */
export async function listDataSources(_args, ctx) {
  const { cfg } = readConfig(ctx.instance.config);
  const view = (d) => ({ alias: d.alias || undefined, tables: d.tables.map((t) => ({ name: t.name, columns: t.columns })), maxRows: d.maxRows });
  return { instanceId: String(ctx.instance.id), templates: { enabled: cfg.tplEnabled, maxTags: cfg.tplMaxTags }, databases: cfg.dataDbs.map(view), api: cfg.apiEnabled && cfg.apiDb ? view(cfg.apiDb) : null };
}

/** Endpoints d'API déclarés (aucune donnée de la base, aucun secret). */
export async function listApiEndpoints(_args, ctx) {
  const { cfg } = readConfig(ctx.instance.config);
  return {
    instanceId: String(ctx.instance.id), enabled: cfg.apiEnabled, prefix: cfg.apiPrefix, docs: cfg.apiDocs,
    endpoints: cfg.apiEndpoints.map((e) => ({ id: e.id, method: e.method, path: `${cfg.apiPrefix}${e.path}`, op: e.op, table: e.table, summary: e.summary || undefined })),
  };
}
