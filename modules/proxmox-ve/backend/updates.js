// Mises à jour disponibles par nœud, via l'API Proxmox (apt/update). Lire la liste comme la rafraîchir demande
// le privilège Sys.Modify sur le nœud ; l'installation, elle, n'existe pas dans l'API (voir upgrade.js).
import { ProxError } from './client.js';
import { stateOf, loadValue, saveValue } from './state.js';
import * as V from './validate.js';

const EV = 'proxmox-ve';
const EVERY_MS = 30 * 60_000;
const MAX_PACKAGES = 2000;
const KERNEL = /^(proxmox-kernel|pve-kernel|linux-image)/;
const enc = encodeURIComponent;
const str = (v, max = 255) => (v === undefined || v === null || v === '' ? null : String(v).slice(0, max));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const path = (node) => `nodes/${enc(V.checkNode(node))}/apt`;

/** /nodes/{n}/apt/update → paquets normalisés, triés par nom. */
export function normUpdates(rows) {
  return (Array.isArray(rows) ? rows : []).filter((p) => p?.Package).slice(0, MAX_PACKAGES).map((p) => ({
    name: String(p.Package), current: str(p.OldVersion), candidate: str(p.Version), origin: str(p.Origin), title: str(p.Title),
    kernel: KERNEL.test(String(p.Package)),
  })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Cache { [node]: { checkedAt, error, packages } } de l'instance (mémoire, puis Mongo après un redémarrage). */
export async function loadUpdates(ctx, id) {
  const st = stateOf(id);
  st.updates ??= (await loadValue(ctx, id, 'updates')) ?? {};
  return st.updates;
}

/** Relit la liste d'un nœud et émet les transitions 0 → N et N → 0. Un échec conserve l'ancienne liste. */
export async function readNode(api, ctx, instance, node) {
  const all = await loadUpdates(ctx, instance.id);
  const prev = all[node];
  let entry;
  try {
    entry = { checkedAt: new Date().toISOString(), error: null, packages: normUpdates(await api.get(`${path(node)}/update`)) };
  } catch (e) {
    entry = { checkedAt: prev?.checkedAt ?? null, error: e.code ?? 'error', packages: prev?.packages ?? [] };
  }
  all[node] = entry;
  await saveValue(ctx, instance.id, 'updates', all);
  if (!entry.error && prev?.checkedAt) {
    const before = prev.packages.length; const after = entry.packages.length;
    const emit = (type, severity) => ctx.events.emit(`${EV}.${type}`, { node, count: after, entity: { type: 'host', id: node, name: node } }, { instanceId: instance.id, severity, persist: true });
    if (before === 0 && after > 0) emit('updates-available', 'warning');
    else if (before > 0 && after === 0) emit('updates-cleared', 'info');
  }
  return entry;
}

/** Relecture périodique des nœuds en ligne + report du compteur dans le snapshot. */
export async function collectUpdates(api, ctx, instance, snapshot, now = Date.now()) {
  const st = stateOf(instance.id);
  const all = await loadUpdates(ctx, instance.id);
  const online = snapshot.nodes.filter((n) => n.status === 'online').map((n) => n.name);
  const due = now - st.updatesAt >= EVERY_MS;
  const todo = due ? online : online.filter((n) => !all[n]);
  if (due) st.updatesAt = now;
  await Promise.all(todo.map((n) => readNode(api, ctx, instance, n)));
  annotate(snapshot, all);
}

export function annotate(snapshot, all) {
  for (const n of snapshot?.nodes ?? []) n.updates = all[n.name]?.checkedAt ? all[n.name].packages.length : null;
}

/**
 * `apt-get update` sur le nœud (tâche Proxmox), attente bornée de sa fin, puis relecture de la liste.
 * `pending` : la tâche tourne encore à l'échéance, la liste renvoyée est l'ancienne.
 */
export async function refreshNode(api, ctx, instance, node, { waitMs = 60_000, pollMs = 1000 } = {}) {
  const upid = await api.post(`${path(node)}/update`);
  let task = null;
  if (typeof upid === 'string' && V.UPID.test(upid)) {
    const until = Date.now() + waitMs;
    for (;;) {
      task = await api.get(`nodes/${enc(node)}/tasks/${enc(upid)}/status`);
      if (task?.status === 'stopped' || Date.now() >= until) break;
      await sleep(pollMs);
    }
  }
  const pending = !!task && task.status !== 'stopped';
  const refreshFailed = !!task && !pending && !/^(OK|WARNINGS)/.test(String(task.exitstatus ?? ''));
  const entry = await readNode(api, ctx, instance, node);
  annotate(stateOf(instance.id).snapshot, stateOf(instance.id).updates);
  return { node, pending, refreshFailed, ...entry };
}

export async function changelog(api, node, name) {
  const text = await api.get(`${path(node)}/changelog`, { name: V.checkPackageName(name) });
  if (typeof text !== 'string') throw new ProxError('PROTOCOL');
  return { name, text: text.slice(0, 200_000) };
}
