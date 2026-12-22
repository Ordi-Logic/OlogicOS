// ctx.instance est résolu et autorisé par le cœur (identifiants déchiffrés, jamais renvoyés). Erreurs exposées : codes seulement.
import { createClient } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, audit } from './state.js';
import * as A from './actions.js';
import * as P from './parse.js';
import * as V from './validate.js';

const api = (ctx) => createClient(ctx.instance.config, ctx, { signal: ctx.signal });
const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 30_000) await collect(ctx.instance, ctx, { signal: ctx.signal, force: true });
  return (await loadLatest(ctx, ctx.instance.id)) ?? null;
}

async function audited(ctx, action, target, fn) {
  try { const r = await fn(); await audit(ctx, ctx.instance, `mcp.${action}`, target, 'ok'); return r; }
  catch (e) { await audit(ctx, ctx.instance, `mcp.${action}`, target, e.code ?? 'error'); throw e; }
}

export const getTransferStats = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, status: s?.status ?? 'unknown', error: s?.error ?? null,
    downloadSpeedBps: s?.server?.dlSpeed ?? null, uploadSpeedBps: s?.server?.upSpeed ?? null,
    sessionDownloadedBytes: s?.server?.dlData ?? null, sessionUploadedBytes: s?.server?.upData ?? null,
    downloadLimitBps: s?.server?.dlLimit ?? null, uploadLimitBps: s?.server?.upLimit ?? null,
    altSpeedEnabled: s?.server?.altSpeed ?? null, connectionStatus: s?.server?.connectionStatus ?? null, dhtNodes: s?.server?.dhtNodes ?? null,
    freeSpaceBytes: s?.server?.freeSpace ?? null, counts: s?.counts ?? null,
  };
});

export const listTorrents = (args, ctx) => guard(async () => {
  const filter = V.filter(args.filter);
  const search = V.query(args.search).toLowerCase();
  const limit = V.int(args.limit, 25, 1, 100);
  const s = await fresh(ctx);
  const all = (s?.torrents ?? []).filter((t) => P.matches(t, filter) && (!search || t.name.toLowerCase().includes(search)));
  all.sort((a, b) => (b.addedOn ?? 0) - (a.addedOn ?? 0));
  return {
    instanceId: ctx.instance.id, status: s?.status ?? 'unknown', total: all.length, truncated: all.length > limit,
    torrents: all.slice(0, limit).map((t) => ({
      hash: t.hash, name: t.name, sizeBytes: t.size, progressPct: Math.round(t.progress * 1000) / 10, state: t.state, downloadSpeedBps: t.dlspeed, uploadSpeedBps: t.upspeed,
      etaSeconds: t.eta, ratio: t.ratio, category: t.category, tags: t.tags, seeds: t.numSeeds, peers: t.numLeechs,
    })),
  };
});

export const addMagnet = (args, ctx) => guard(() => audited(ctx, 'add', `n:${Array.isArray(args.urls) ? args.urls.length : 0}`, async () => {
  const r = await A.addTorrents(api(ctx), { urls: args.urls, category: args.category });
  await collect(ctx.instance, ctx, { force: true }).catch(() => {});
  return { ok: true, added: r.added };
}));

export const controlTorrents = (args, ctx) => guard(() => audited(ctx, args.action, `${Array.isArray(args.hashes) ? args.hashes.length : 0}:${String(args.hashes?.[0] ?? '').slice(0, 8)}${args.deleteFiles === true ? ':files' : ''}`, async () => {
  const r = await A.control(api(ctx), args.action, args.hashes, { deleteFiles: args.action === 'delete' ? args.deleteFiles === true : undefined, confirm: args.confirm });
  await collect(ctx.instance, ctx, { force: true }).catch(() => {});
  return r;
}));

export const toggleAltSpeed = (args, ctx) => guard(() => audited(ctx, 'alt-speed', typeof args.enabled === 'boolean' ? String(args.enabled) : 'toggle', async () => {
  const r = await A.setAltSpeed(api(ctx), args.enabled);
  await collect(ctx.instance, ctx, { force: true }).catch(() => {});
  return { ok: true, altSpeedEnabled: r.altSpeed };
}));
