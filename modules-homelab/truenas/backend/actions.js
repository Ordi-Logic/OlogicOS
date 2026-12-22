// Actions et lectures « à la demande », partagées par les routes HTTP et les outils MCP.
// Corps de requête : formes v2.0 à valider sur un vrai serveur (/api/docs) ; toutes isolées ici.
import { enc, TnError } from './client.js';
import * as V from './validate.js';
import { normDatasets, normSnapshots, normPool, normServices } from './collectors.js';

const DATASETS_TTL_MS = 5 * 60_000;
const notFound = () => new TnError('NOT_FOUND', 404);

export async function listDatasets(api, st) {
  const list = normDatasets(await api.getArray('pool/dataset'));
  if (st) { st.datasets = list; st.datasetsAt = Date.now(); }
  return list;
}

/** Le dataset doit exister (cache ≤ 5 min, relu une fois s'il est absent) : jamais de nom inventé vers l'API. */
async function requireDataset(api, st, name) {
  const ds = V.dataset(name);
  const fresh = st.datasets && Date.now() - st.datasetsAt < DATASETS_TTL_MS;
  if (fresh && st.datasets.some((d) => d.id === ds)) return ds;
  if (!(await listDatasets(api, st)).some((d) => d.id === ds)) throw notFound();
  return ds;
}

/** Snapshots récents, du plus récent au plus ancien. `limit` ≤ 200 (zfs/snapshot peut renvoyer des milliers d'entrées). */
export async function listSnapshots(api, { dataset, limit = 100 } = {}) {
  const max = Math.min(Math.max(Number(limit) || 100, 1), 200);
  let raw;
  const query = dataset ? { dataset, limit: 1000 } : { limit: 1000 };
  try { raw = await api.getArray('zfs/snapshot', query); } catch (e) { if (e.code !== 'invalid_request') throw e; raw = await api.getArray('zfs/snapshot'); }
  let list = normSnapshots(raw);
  if (dataset) list = list.filter((s) => s.dataset === dataset);
  list.sort((a, b) => (b.created ?? '').localeCompare(a.created ?? ''));
  return { snapshots: list.slice(0, max), total: list.length, truncated: list.length > max };
}

export async function createSnapshot(api, st, { dataset, name, recursive }) {
  const ds = await requireDataset(api, st, dataset);
  const n = V.snapshotName(name);
  await api.post('zfs/snapshot', { dataset: ds, name: n, recursive: recursive === true });
  return { id: `${ds}@${n}`, dataset: ds, name: n, recursive: recursive === true };
}

export async function deleteSnapshot(api, { snapshotId, confirm }) {
  const s = V.snapshotId(snapshotId);
  if (confirm !== s.id) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  await api.get(`zfs/snapshot/id/${enc(s.id)}`); // doit exister (404 → NOT_FOUND)
  await api.del(`zfs/snapshot/id/${enc(s.id)}`);
  return { id: s.id };
}

export async function scrub(api, poolId, action) {
  const id = V.intId(poolId); const act = V.scrubAction(action);
  const pool = (await api.getArray('pool')).find((p) => p.id === id);
  if (!pool) throw notFound();
  await api.post(`pool/id/${id}/scrub`, act === 'start' ? 'START' : 'STOP');
  return { pool: normPool(pool).name, action: act };
}

const findService = async (api, name) => {
  const svc = normServices(await api.getArray('service')).find((s) => s.name === name);
  if (!svc) throw notFound();
  return svc;
};

export async function serviceAction(api, name, action) {
  const svc = V.service(name); const act = V.serviceAction(action);
  await findService(api, svc);
  await api.post(`service/${act}`, { service: svc });
  return { service: svc, action: act };
}

export async function setServiceEnabled(api, name, enable) {
  const svc = V.service(name);
  if (typeof enable !== 'boolean') throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  const s = await findService(api, svc);
  await api.put(`service/id/${enc(s.id ?? svc)}`, { enable });
  return { service: svc, enable };
}

/** `alert/dismiss` et `alert/restore` prennent l'UUID nu (chaîne JSON). */
export async function alertSet(api, id, dismissed) {
  const uuid = V.alertId(id);
  await api.post(dismissed ? 'alert/dismiss' : 'alert/restore', uuid);
  return { id: uuid, dismissed };
}

const TASKS = { replication: { list: 'replication', run: (id) => `replication/id/${id}/run` }, cloudsync: { list: 'cloudsync', run: (id) => `cloudsync/id/${id}/sync` } };
export async function runTask(api, kind, taskId) {
  const t = TASKS[kind]; const id = V.intId(taskId);
  if (!t) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  if (!(await api.getArray(t.list)).some((x) => x.id === id)) throw notFound();
  await api.post(t.run(id), {});
  return { kind, id };
}
