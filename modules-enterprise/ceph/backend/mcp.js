// ctx.instance est résolu et autorisé par le cœur (secret déchiffré, jamais renvoyé). Erreurs = codes seulement.
// Les outils mutants sont refusés tant que readOnlyMode n'est pas explicitement false.
import { collect } from './collect.js';
import { stateOf, audit } from './state.js';
import { assertWritable } from './routes.js';
import * as O from './ops.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };

export const getHealth = (_args, ctx) => guard(async () => {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { force: true });
  return { instanceId: ctx.instance.id, name: ctx.instance.name, readOnlyMode: ctx.instance.config?.readOnlyMode !== false, ...stateOf(ctx.instance.id).snapshot };
});

const lister = (resource, key) => (args, ctx) => guard(async () => {
  const items = await O.read(resource, ctx.instance, ctx);
  return { instanceId: ctx.instance.id, count: Array.isArray(items) ? items.length : undefined, [key]: items };
});
export const getOsds = lister('osds', 'osds');
export const getPools = lister('pools', 'pools');
export const getFlags = lister('flags', 'flags');
export const getMonitors = lister('monitors', 'monitors');
export const listHosts = lister('hosts', 'hosts');
export const listServices = lister('services', 'services');
export const listDaemons = lister('daemons', 'daemons');
export const listRbdImages = lister('rbdImages', 'images');
export const listCephfs = lister('cephfs', 'filesystems');
export const listRgwUsers = lister('rgwUsers', 'users');
export const listRgwBuckets = lister('rgwBuckets', 'buckets');
export const listAuthUsers = lister('authUsers', 'users');
export const listRbdSnapshots = (args, ctx) => guard(async () => ({ instanceId: ctx.instance.id, snapshots: await O.rbdSnapshots(ctx.instance, ctx, args.image) }));
export const listCephfsClients = (args, ctx) => guard(async () => ({ instanceId: ctx.instance.id, clients: await O.fsClients(ctx.instance, ctx, args.fsId) }));

const action = (name) => (args, ctx) => guard(async () => {
  assertWritable(ctx.instance);
  const target = O.targetOf(name, args);
  try {
    const r = await O.mutate(name, ctx.instance, ctx, args);
    audit(ctx, ctx.instance, name, target, 'ok', ctx.user?.id ?? null);
    return { instanceId: ctx.instance.id, ...r };
  } catch (e) { audit(ctx, ctx.instance, name, target, e.code ?? 'error', ctx.user?.id ?? null); throw e; }
});
export const osdMark = action('osd_mark');
export const osdReweight = action('osd_reweight');
export const osdScrub = action('osd_scrub');
export const setFlags = action('flags_set');
export const createPool = action('pool_create');
export const editPool = action('pool_edit');
export const deletePool = action('pool_delete');
export const createRbdSnapshot = action('rbd_snapshot_create');
export const deleteRbdSnapshot = action('rbd_snapshot_delete');
export const rollbackRbdSnapshot = action('rbd_snapshot_rollback');
export const deleteRbdImage = action('rbd_image_delete');
export const evictCephfsClient = action('cephfs_client_evict');
export const createRgwUser = action('rgw_user_create');
export const deleteRgwUser = action('rgw_user_delete');
export const deleteRgwBucket = action('rgw_bucket_delete');
export const deleteAuthUser = action('auth_user_delete');
export const daemonAction = action('daemon_action');
