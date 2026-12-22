// Registre unique des opérations Ceph (lectures + mutations), partagé par les routes HTTP et les outils MCP.
// Chaque mutation valide ses entrées (validate.js) puis appelle l'API REST du Manager.
import { createClient, seg } from './client.js';
import * as V from './validate.js';

const cut = (v, n = 500) => (Array.isArray(v) ? v.slice(0, n) : v);

// ── Lectures ───────────────────────────────────────────────────────────────────────────────────
export const READS = {
  osds: (c) => c.get('api/osd').then(cut),
  pools: (c) => c.get('api/pool', { stats: 'true' }).then(cut),
  flags: (c) => c.get('api/osd/flags'),
  monitors: (c) => c.get('api/monitor'),
  hosts: (c) => c.get('api/host').then(cut),
  services: (c) => c.get('api/service').then(cut),
  daemons: (c) => c.get('api/daemon').then(cut),
  rbdImages: (c) => c.get('api/block/image').then(cut),
  cephfs: (c) => c.get('api/cephfs').then(cut),
  rgwUsers: (c) => c.get('api/rgw/user').then(cut),
  rgwBuckets: (c) => c.get('api/rgw/bucket').then(cut),
  authUsers: (c) => c.get('api/cluster/user').then((r) => cut(r).map(stripKey)),
  healthFull: (c) => c.get('api/health/full'),
};

/** Les clés Ceph (cephx) ne quittent jamais le backend. */
function stripKey(u) {
  if (!u || typeof u !== 'object') return u;
  const { key, ...rest } = u; // eslint-disable-line no-unused-vars
  return rest;
}

export async function read(name, instance, ctx) {
  const fn = READS[name];
  if (!fn) throw new V.CephError('NOT_FOUND', 404);
  return fn(createClient(instance, ctx));
}

export async function fsClients(instance, ctx, fsId) {
  return createClient(instance, ctx).get(`api/cephfs/${seg(V.osdId(fsId))}/clients`);
}
export async function subvolumes(instance, ctx, volName) {
  return createClient(instance, ctx).get(`api/cephfs/subvolume/${seg(V.name(volName))}`);
}
export async function rbdSnapshots(instance, ctx, spec) {
  return createClient(instance, ctx).get(`api/block/image/${seg(V.imageSpec(spec))}`).then((i) => cut(i?.snapshots ?? []));
}

// ── Mutations : { destructive, target(args), run(client, args) } ───────────────────────────────
const POOL_TYPES = ['replicated', 'erasure'];
const APPS = ['rbd', 'cephfs', 'rgw'];

export const MUTATIONS = {
  osd_mark: {
    destructive: true, target: (a) => `osd.${a.id}:${a.action}`,
    run: (c, a) => c.put(`api/osd/${V.osdId(a.id)}/mark`, { action: V.osdMark(a.action) }),
  },
  osd_reweight: {
    destructive: true, target: (a) => `osd.${a.id}`,
    run: (c, a) => c.post(`api/osd/${V.osdId(a.id)}/reweight`, { weight: V.weight(a.weight) }),
  },
  osd_scrub: {
    destructive: false, target: (a) => `osd.${a.id}`,
    run: (c, a) => c.post(`api/osd/${V.osdId(a.id)}/scrub`, {}, { deep: a.deep === true ? 'true' : 'false' }),
  },
  flags_set: {
    destructive: true, target: (a) => (a.flags ?? []).join(','),
    run: (c, a) => c.put('api/osd/flags', { flags: V.flags(a.flags) }),
  },
  pool_create: {
    destructive: true, target: (a) => a.name,
    run: (c, a) => c.post('api/pool', {
      pool: V.name(a.name), pool_type: V.enumOf(a.poolType ?? 'replicated', POOL_TYPES), pg_num: V.pgNum(a.pgNum ?? 32),
      size: V.clampInt(a.size, 1, 10, 3), application_metadata: a.application ? [V.enumOf(a.application, APPS)] : [],
    }),
  },
  pool_edit: {
    destructive: true, target: (a) => a.name,
    run: (c, a) => c.put(`api/pool/${seg(V.name(a.name))}`, {
      ...(a.size !== undefined ? { size: V.clampInt(a.size, 1, 10, 3) } : {}),
      ...(a.pgNum !== undefined ? { pg_num: V.pgNum(a.pgNum) } : {}),
    }),
  },
  pool_delete: {
    destructive: true, target: (a) => a.name,
    run: (c, a) => c.del(`api/pool/${seg(V.confirmName(V.name(a.name), a.confirm))}`),
  },
  rbd_snapshot_create: {
    destructive: false, target: (a) => `${a.image}@${a.snapshot}`,
    run: (c, a) => c.post(`api/block/image/${seg(V.imageSpec(a.image))}/snap`, { snapshot_name: V.name(a.snapshot) }),
  },
  rbd_snapshot_delete: {
    destructive: true, target: (a) => `${a.image}@${a.snapshot}`,
    run: (c, a) => c.del(`api/block/image/${seg(V.imageSpec(a.image))}/snap/${seg(V.name(a.snapshot))}`),
  },
  rbd_snapshot_rollback: {
    destructive: true, target: (a) => `${a.image}@${a.snapshot}`,
    run: (c, a) => c.post(`api/block/image/${seg(V.imageSpec(a.image))}/snap/${seg(V.name(a.snapshot))}/rollback`, {}),
  },
  rbd_image_delete: {
    destructive: true, target: (a) => a.image,
    run: (c, a) => c.del(`api/block/image/${seg(V.confirmName(V.imageSpec(a.image), a.confirm))}`),
  },
  cephfs_client_evict: {
    destructive: true, target: (a) => `fs${a.fsId}:client.${a.clientId}`,
    run: (c, a) => c.del(`api/cephfs/${seg(V.osdId(a.fsId))}/client/${seg(V.osdId(a.clientId))}`),
  },
  rgw_user_create: {
    destructive: true, target: (a) => a.uid,
    run: (c, a) => c.post('api/rgw/user', { uid: V.name(a.uid), display_name: V.name(String(a.displayName ?? a.uid).replace(/\s+/g, '_')) }),
  },
  rgw_user_delete: {
    destructive: true, target: (a) => a.uid,
    run: (c, a) => c.del(`api/rgw/user/${seg(V.confirmName(V.name(a.uid), a.confirm))}`),
  },
  rgw_bucket_delete: {
    destructive: true, target: (a) => a.bucket,
    run: (c, a) => c.del(`api/rgw/bucket/${seg(V.confirmName(V.name(a.bucket), a.confirm))}`, { purge_objects: 'false' }),
  },
  auth_user_delete: {
    destructive: true, target: (a) => a.entity,
    run: (c, a) => c.del(`api/cluster/user/${seg(V.confirmName(V.entity(a.entity), a.confirm))}`),
  },
  daemon_action: {
    destructive: true, target: (a) => `${a.daemon}:${a.action}`,
    run: (c, a) => c.put(`api/daemon/${seg(V.name(a.daemon))}`, { action: V.daemonAction(a.action) }),
  },
};

export async function mutate(name, instance, ctx, args) {
  const m = MUTATIONS[name];
  if (!m) throw new V.CephError('NOT_FOUND', 404);
  await m.run(createClient(instance, ctx), args ?? {});
  return { ok: true };
}
export const targetOf = (name, args) => String(MUTATIONS[name]?.target(args ?? {}) ?? '').slice(0, 200);
