// Actions d'administration partagées entre les routes HTTP et les outils MCP. Toute entrée est validée avant l'appel réseau.
import { BkError } from './client.js';
import * as V from './validate.js';

const enc = encodeURIComponent;
const upidOf = (r) => (typeof r === 'string' && V.UPID.test(r) ? r : null);
const need = (cfg, ...types) => { if (!types.includes(cfg.providerType)) throw new BkError('unsupported_provider'); };

/** PBS : vérification d'un datastore entier, d'un groupe ou d'un snapshot précis. */
export async function pbsVerify(api, cfg, input) {
  need(cfg, 'pbs');
  const t = V.checkVerifyTarget(input);
  const body = {};
  if (t.backupType) { body['backup-type'] = t.backupType; body['backup-id'] = t.backupId; body['ignore-verified'] = false; }
  if (t.backupTime) body['backup-time'] = t.backupTime;
  return { upid: upidOf(await api.post(`admin/datastore/${enc(t.store)}/verify`, body)), store: t.store };
}

export async function pbsGc(api, cfg, store) {
  need(cfg, 'pbs');
  const s = V.checkStore(store);
  return { upid: upidOf(await api.post(`admin/datastore/${enc(s)}/gc`)), store: s };
}

const VZ_KEYS = ['storage', 'mode', 'compress', 'pool', 'exclude', 'all', 'vmid'];

/**
 * PVE n'a pas d'endpoint « exécuter maintenant » pour un job planifié : on relance vzdump avec les paramètres du job,
 * nœud par nœud (vzdump n'agit que sur les invités locaux).
 */
async function pveTrigger(api, jobId) {
  const jobs = await api.get('cluster/backup');
  const job = (Array.isArray(jobs) ? jobs : []).find((j) => j?.id === jobId);
  if (!job) throw new BkError('NOT_FOUND');
  const res = await api.get('cluster/resources');
  const list = Array.isArray(res) ? res : [];
  const online = list.filter((r) => r?.type === 'node' && r.status === 'online').map((r) => r.node);
  const base = {};
  for (const k of VZ_KEYS) if (job[k] !== undefined && job[k] !== '') base[k] = job[k];
  delete base.vmid;
  let plan; // [{ node, vmid? }]
  if (job.vmid) {
    const wanted = new Set(String(job.vmid).split(',').map((v) => v.trim()));
    const per = new Map();
    for (const r of list) if ((r?.type === 'qemu' || r?.type === 'lxc') && wanted.has(String(r.vmid)) && online.includes(r.node)) per.set(r.node, [...(per.get(r.node) ?? []), r.vmid]);
    plan = [...per].map(([node, ids]) => ({ node, vmid: ids.join(',') }));
  } else plan = (job.node ? [job.node] : online).filter((n) => online.includes(n)).map((node) => ({ node }));
  if (!plan.length) throw new BkError('NOT_FOUND');
  const upids = [];
  for (const p of plan.slice(0, 16)) {
    if (!/^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(p.node)) throw new BkError('invalid_input');
    const body = { ...base, ...(p.vmid ? { vmid: p.vmid } : {}) };
    const u = upidOf(await api.post(`nodes/${enc(p.node)}/vzdump`, body));
    if (u) upids.push(u);
  }
  return { upids };
}

/** Déclenche une sauvegarde immédiate : job PVE (`jobId`) ou tâche TrueNAS (`kind` + `taskId`). */
export async function trigger(api, cfg, input = {}) {
  need(cfg, 'pve-backup', 'truenas-sync');
  if (cfg.providerType === 'pve-backup') return pveTrigger(api, V.checkJobId(input.jobId));
  const kind = V.checkTnKind(input.kind); const id = V.checkTaskId(input.taskId);
  const job = kind === 'replication' ? await api.post(`replication/id/${id}/run`, undefined) : await api.post(`cloudsync/id/${id}/sync`, { dry_run: false });
  return { jobRef: typeof job === 'number' ? job : null };
}
