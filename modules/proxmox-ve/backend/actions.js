// Lectures et actions Proxmox partagées entre les routes HTTP et les outils MCP.
// Toute entrée est validée (validate.js) avant le moindre appel réseau.
import { ProxError } from './client.js';
import * as C from './collectors.js';
import * as V from './validate.js';

const enc = encodeURIComponent;
const upidOf = (r) => (typeof r === 'string' && V.UPID.test(r) ? r : null);

export async function power(api, node, type, vmid, action) {
  V.checkAction(type, action);
  const upid = upidOf(await api.post(`${V.guestPath(node, type, vmid)}/status/${action}`));
  return { upid };
}

export async function listSnapshots(api, node, type, vmid) {
  return C.normSnapshots(await api.get(`${V.guestPath(node, type, vmid)}/snapshot`));
}

export async function createSnapshot(api, node, type, vmid, name, description) {
  const body = { snapname: V.checkSnapName(name) };
  const d = V.checkText(description);
  if (d) body.description = d;
  return { upid: upidOf(await api.post(`${V.guestPath(node, type, vmid)}/snapshot`, body)) };
}

export async function rollbackSnapshot(api, node, type, vmid, name) {
  return { upid: upidOf(await api.post(`${V.guestPath(node, type, vmid)}/snapshot/${enc(V.checkSnapName(name))}/rollback`)) };
}

export async function deleteSnapshot(api, node, type, vmid, name) {
  return { upid: upidOf(await api.del(`${V.guestPath(node, type, vmid)}/snapshot/${enc(V.checkSnapName(name))}`)) };
}

export async function getConfig(api, node, type, vmid) {
  return C.normConfig(V.checkType(type), await api.get(`${V.guestPath(node, type, vmid)}/config`));
}

export async function setConfig(api, node, type, vmid, input) {
  const body = V.buildConfig(V.checkType(type), input);
  await api.put(`${V.guestPath(node, type, vmid)}/config`, body);
  return { applied: Object.keys(body) };
}

export async function backupStorages(api, node) {
  return C.normBackupStorages(await api.get(`nodes/${enc(V.checkNode(node))}/storage`, { content: 'backup' }));
}

export async function backup(api, node, vmid, opts) {
  const body = V.buildVzdump({ ...opts, vmid });
  return { upid: upidOf(await api.post(`nodes/${enc(V.checkNode(node))}/vzdump`, body)) };
}

/** Statut + fin du journal d'une tâche (journal borné à 200 lignes). */
export async function taskInfo(api, node, upid) {
  V.checkNode(node); V.checkUpid(upid);
  const base = `nodes/${enc(node)}/tasks/${enc(upid)}`;
  const [status, log] = await Promise.all([api.get(`${base}/status`), api.get(`${base}/log`, { start: 0, limit: 200 })]);
  return {
    status: String(status?.status ?? 'unknown'), exitstatus: status?.exitstatus ? String(status.exitstatus).slice(0, 200) : null, type: String(status?.type ?? ''),
    log: (Array.isArray(log) ? log : []).slice(-200).map((l) => String(l?.t ?? '').slice(0, 500)),
  };
}

/** Résumé exposé au MCP : sans journaux ni secrets. */
export function summarize(s) {
  if (!s) return null;
  return {
    ts: s.ts, status: s.status, version: s.version, cluster: s.cluster, totals: s.totals, alerts: s.alerts,
    nodes: (s.nodes ?? []).map(({ name, status, cpuPct, memPct, uptimeSec, loadavg, updates }) => ({ name, status, cpuPct, memPct, uptimeSec, updates: updates ?? null, load1: loadavg?.[0] ?? null })),
    storages: (s.storages ?? []).map(({ id, type, status, pct, content, shared }) => ({ id, type, status, pct, content, shared })),
  };
}

export { ProxError };
