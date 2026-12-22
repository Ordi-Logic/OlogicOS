// ctx.instance est résolu et autorisé par le cœur (clé déchiffrée, jamais renvoyée). Erreurs exposées : codes seulement.
import { createClient } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, audit } from './state.js';
import * as A from './actions.js';
import { SAFE_COMMANDS } from './validate.js';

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
const short = (v) => String(v).slice(0, 40);
const base = (ctx) => ({ instanceId: ctx.instance.id });

// ── Lecture ─────────────────────────────────────────────────────────────────────────────────
export const getStatus = (_args, ctx) => guard(async () => {
  const s = await fresh(ctx);
  return { ...base(ctx), name: ctx.instance.name, status: s?.status ?? 'unknown', error: s?.error ?? null, server: s?.server ?? null, storage: s?.storage ?? null, jobTotals: s?.jobTotals ?? null, unavailable: s?.unavailable ?? [] };
});
export const getStatistics = (_args, ctx) => guard(async () => ({ ...base(ctx), ...(await A.statistics(api(ctx))) }));
export const listJobs = (_args, ctx) => guard(async () => ({ ...base(ctx), jobs: await A.jobs(api(ctx)) }));
export const listAlbums = (_args, ctx) => guard(async () => ({ ...base(ctx), albums: await A.albums(api(ctx)) }));
export const getAlbum = (args, ctx) => guard(async () => ({ ...base(ctx), album: await A.album(api(ctx), args.albumId) }));
export const searchAssets = (args, ctx) => guard(async () => ({ ...base(ctx), assets: await A.search(api(ctx), args) }));
export const listUsers = (_args, ctx) => guard(async () => ({ ...base(ctx), users: await A.users(api(ctx)) }));
export const listLibraries = (_args, ctx) => guard(async () => ({ ...base(ctx), libraries: await A.libraries(api(ctx)) }));

// ── Actions non destructives ────────────────────────────────────────────────────────────────
export const runJob = (args, ctx) => guard(() => audited(ctx, 'job', `${short(args.name)}:${short(args.command)}`, async () => {
  await A.runJob(api(ctx), args.name, args.command, SAFE_COMMANDS);
  return { ok: true };
}));
export const createAlbum = (args, ctx) => guard(() => audited(ctx, 'album.create', 'album', async () => ({ ok: true, album: await A.createAlbum(api(ctx), args) })));
export const addAssetsToAlbum = (args, ctx) => guard(() => audited(ctx, 'album.add_assets', `album:${short(args.albumId)}`, () => A.addAssets(api(ctx), args.albumId, args.assetIds)));
export const shareAlbum = (args, ctx) => guard(() => audited(ctx, 'album.share', `album:${short(args.albumId)}`, () => A.shareAlbum(api(ctx), args.albumId, args.userIds, args.role)));
export const scanLibrary = (args, ctx) => guard(() => audited(ctx, 'library.scan', `library:${short(args.libraryId)}`, () => A.scanLibrary(api(ctx), args.libraryId)));
// Le mot de passe est saisi par l'humain sur la carte d'approbation (approvalSecrets) : jamais audité ni renvoyé.
export const createUser = (args, ctx) => guard(() => audited(ctx, 'user.create', 'user', async () => ({ ok: true, user: await A.createUser(api(ctx), args) })));
export const updateUser = (args, ctx) => guard(() => audited(ctx, 'user.update', `user:${short(args.userId)}`, async () => ({ ok: true, user: await A.updateUser(api(ctx), args.userId, args) })));

// ── Actions destructives ────────────────────────────────────────────────────────────────────
export const emptyJob = (args, ctx) => guard(() => audited(ctx, 'job.empty', `${short(args.name)}:${short(args.command ?? 'empty')}`, async () => {
  await A.runJob(api(ctx), args.name, args.command ?? 'empty', ['empty', 'clear-failed']);
  return { ok: true };
}));
export const deleteAlbum = (args, ctx) => guard(() => audited(ctx, 'album.delete', `album:${short(args.albumId)}`, () => A.deleteAlbum(api(ctx), args.albumId)));
export const deleteAssets = (args, ctx) => guard(() => audited(ctx, 'asset.delete', `assets:${args.assetIds?.length ?? 0}${args.force ? ':force' : ''}`, () => A.deleteAssets(api(ctx), args.assetIds, args.force)));
export const deleteUser = (args, ctx) => guard(() => audited(ctx, 'user.delete', `user:${short(args.userId)}`, () => A.deleteUser(api(ctx), args.userId, args.force)));
export const deleteLibrary = (args, ctx) => guard(() => audited(ctx, 'library.delete', `library:${short(args.libraryId)}`, () => A.deleteLibrary(api(ctx), args.libraryId)));
