// Actions d'administration : cycle de vie, actions de stack, suppression, nettoyage, test de connexion.
// Tout passe par ctx.connectors.docker (liste blanche de méthodes). Erreurs = codes.
import { DmError, normConfig, containerRef, isImageRef, isStackName, envList, MASK } from './validate.js';
import { clientOf, collect } from './collect.js';
import { stateOf, loadLatest } from './state.js';

export { clientOf };

/** Snapshot récent (mémoire/Mongo) ; une collecte immédiate si plus vieux que 2 × pollingIntervalSec. */
export async function snapshotFor(ctx, inst, { fresh = false } = {}) {
  const cfg = normConfig(inst.config);
  const st = stateOf(inst.id);
  let snap = st.snapshot ?? await loadLatest(ctx, inst.id);
  const age = snap ? Date.now() - Date.parse(snap.ts) : Infinity;
  if (fresh || age > Math.max(cfg.pollMs * 2, 15_000)) { await collect(inst, ctx, { force: true }); snap = stateOf(inst.id).snapshot ?? snap; }
  return snap;
}

/** Après une action : collecte immédiate pour que l'UI voie le nouvel état (échec ignoré). */
export const refresh = (ctx, inst) => collect(inst, ctx, { force: true }).catch(() => {});

export async function control(ctx, inst, id, action) {
  containerRef(id);
  const r = await clientOf(ctx, inst.config)[action](id);
  await refresh(ctx, inst);
  return r;
}

/** Action groupée sur les conteneurs d'une stack Compose (séquentielle, résultat par conteneur). */
export async function controlStack(ctx, inst, project, action) {
  if (!isStackName(project)) throw new DmError('invalid_stack');
  const snap = await snapshotFor(ctx, inst, { fresh: true });
  const all = (snap?.containers ?? []).filter((c) => c.stack === project);
  if (!all.length) throw new DmError('NOT_FOUND');
  const targets = action === 'start' ? all.filter((c) => c.state !== 'running') : action === 'stop' ? all.filter((c) => c.state === 'running' || c.state === 'restarting' || c.state === 'paused') : all.filter((c) => c.state !== 'dead');
  const docker = clientOf(ctx, inst.config);
  const results = [];
  for (const c of targets) {
    try { const r = await docker[action](c.id); results.push({ name: c.name, id: c.shortId, ok: true, notModified: r.notModified }); } catch (e) { results.push({ name: c.name, id: c.shortId, ok: false, code: e.code ?? 'error' }); }
  }
  await refresh(ctx, inst);
  return { project, action, results, ok: results.every((r) => r.ok) };
}

/** Suppression : le nom exact du conteneur doit être retapé (`confirm`). */
export async function removeContainer(ctx, inst, id, { confirm, force = false, removeVolumes = false } = {}) {
  containerRef(id);
  const docker = clientOf(ctx, inst.config);
  const info = await docker.inspect(id);
  const name = String(info.Name ?? '').replace(/^\//, '');
  if (typeof confirm !== 'string' || confirm !== name) throw new DmError('confirmation_required');
  await docker.remove(id, { force: !!force, removeVolumes: !!removeVolumes });
  await refresh(ctx, inst);
  return { ok: true, name };
}

export async function removeImage(ctx, inst, id, { force = false, confirm } = {}) {
  if (!isImageRef(id)) throw new DmError('invalid_image');
  if (confirm !== true) throw new DmError('confirmation_required');
  await clientOf(ctx, inst.config).removeImage(id, { force: !!force });
  await refresh(ctx, inst);
  return { ok: true };
}

/** Suppression d'un volume nommé : son nom exact doit être retapé (`confirm`) ; les données sont détruites. */
export async function removeVolume(ctx, inst, name, { confirm } = {}) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name)) throw new DmError('invalid_volume_name');
  if (confirm !== name) throw new DmError('confirmation_required');
  await clientOf(ctx, inst.config).removeVolume(name);
  await refresh(ctx, inst);
  return { ok: true, name };
}

const sumSize = (l) => l.reduce((a, x) => a + (x.size ?? 0), 0);

/** Estimation de l'espace récupérable (aucune suppression). Les tailles d'images partageant des couches sont une borne haute. */
export async function pruneEstimate(ctx, inst, kind, { all = false } = {}) {
  const snap = await snapshotFor(ctx, inst);
  if (kind === 'images') {
    const l = (snap?.images ?? []).filter((i) => (all ? i.unused : i.dangling && i.unused));
    return { kind, count: l.length, reclaimableBytes: sumSize(l), approximate: true, items: l.slice(0, 50).map((i) => ({ id: i.shortId, tags: i.tags, size: i.size })) };
  }
  if (kind === 'volumes') {
    let sizes = new Map();
    try { for (const v of (await clientOf(ctx, inst.config).df()).Volumes ?? []) sizes.set(v.Name, v.UsageData?.Size >= 0 ? v.UsageData.Size : 0); } catch { sizes = new Map(); }
    const l = (snap?.volumes ?? []).filter((v) => v.unused);
    return { kind, count: l.length, reclaimableBytes: l.reduce((a, v) => a + (sizes.get(v.name) ?? 0), 0), approximate: false, items: l.slice(0, 50).map((v) => ({ id: v.name, size: sizes.get(v.name) ?? null })) };
  }
  const usedNets = new Set((snap?.containers ?? []).flatMap((c) => c.networks.map((n) => n.name)));
  const l = (snap?.networks ?? []).filter((n) => !n.builtin && !usedNets.has(n.name));
  return { kind, count: l.length, reclaimableBytes: 0, approximate: true, items: l.slice(0, 50).map((n) => ({ id: n.name })) };
}

export async function prune(ctx, inst, kind, { all = false, olderThanHours = 0 } = {}) {
  const docker = clientOf(ctx, inst.config);
  const r = kind === 'images' ? await docker.pruneImages({ all, ...(olderThanHours ? { olderThanHours } : {}) }) : kind === 'volumes' ? await docker.pruneVolumes() : await docker.pruneNetworks();
  const deleted = (r?.ImagesDeleted ?? r?.VolumesDeleted ?? r?.NetworksDeleted ?? []).length;
  await refresh(ctx, inst);
  return { kind, deleted, reclaimedBytes: r?.SpaceReclaimed ?? 0 };
}

/** Inspection : valeurs d'environnement sensibles masquées CÔTÉ SERVEUR sauf `reveal` (réservé admin, décidé par la route). */
export async function inspect(ctx, inst, id, { reveal = false } = {}) {
  containerRef(id);
  const i = await clientOf(ctx, inst.config).inspect(id);
  const env = envList(i.Config?.Env, reveal);
  const raw = structuredClone(i);
  if (raw.Config) raw.Config.Env = env.map((e) => `${e.key}=${e.value}`);
  return {
    id: i.Id, shortId: String(i.Id).slice(0, 12), name: String(i.Name ?? '').replace(/^\//, ''), image: i.Config?.Image ?? null, created: i.Created ?? null,
    state: i.State?.Status ?? null, startedAt: i.State?.StartedAt ?? null, exitCode: i.State?.ExitCode ?? null, restartCount: i.RestartCount ?? 0,
    restartPolicy: { name: i.HostConfig?.RestartPolicy?.Name || 'no', maximumRetryCount: i.HostConfig?.RestartPolicy?.MaximumRetryCount ?? 0 },
    health: i.State?.Health ? { status: i.State.Health.Status, failingStreak: i.State.Health.FailingStreak ?? 0, lastOutput: String(i.State.Health.Log?.at(-1)?.Output ?? '').slice(0, 500) } : null,
    healthcheck: i.Config?.Healthcheck ?? null,
    mounts: (i.Mounts ?? []).map((m) => ({ type: m.Type, name: m.Name ?? null, source: m.Source ?? null, destination: m.Destination, rw: m.RW !== false })),
    networks: Object.entries(i.NetworkSettings?.Networks ?? {}).map(([name, n]) => ({ name, ip: n.IPAddress || null, gateway: n.Gateway || null, aliases: n.Aliases ?? [] })),
    ports: Object.entries(i.NetworkSettings?.Ports ?? {}).map(([k, v]) => ({ container: k, bindings: (v ?? []).map((b) => `${b.HostIp || '0.0.0.0'}:${b.HostPort}`) })),
    labels: i.Config?.Labels ?? {}, env, cmd: i.Config?.Cmd ?? null, entrypoint: i.Config?.Entrypoint ?? null, workingDir: i.Config?.WorkingDir ?? null, user: i.Config?.User || null,
    revealed: !!reveal, raw,
  };
}

/** Logs (sans suivi) → lignes { stream, ts, text } ; l'horodatage Docker est extrait du début de ligne. */
export async function logs(ctx, inst, id, { tail = 200, timestamps = true, maxLine = 4000 } = {}) {
  containerRef(id);
  const r = await clientOf(ctx, inst.config).logs(id, { tail, timestamps });
  return { truncated: r.truncated, lines: r.lines.map((l) => parseLine(l, timestamps, maxLine)) };
}
const TS = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\s?/;
export function parseLine(l, timestamps = true, maxLine = 4000) {
  const m = timestamps ? TS.exec(l.text) : null;
  return { stream: l.stream, ts: m ? m[1] : null, text: (m ? l.text.slice(m[0].length) : l.text).slice(0, maxLine) };
}

/** Test de connexion à partir d'une configuration brouillon (secrets « ******** » ignorés). */
export async function probe(cfg, ctx) {
  const c = normConfig(cfg);
  const docker = clientOf(ctx, cfg);
  await docker.ping();
  const [info, version, list] = await Promise.all([docker.info(), docker.version().catch(() => ({})), docker.listContainers({ all: true })]);
  return {
    ok: true, connectionType: c.connectionType,
    engine: { version: version.Version ?? info.ServerVersion ?? null, apiVersion: version.ApiVersion ?? null, os: info.OperatingSystem ?? null, osType: info.OSType ?? null, arch: info.Architecture ?? null, kernel: info.KernelVersion ?? null, storageDriver: info.Driver ?? null, cpus: info.NCPU ?? null, memTotal: info.MemTotal ?? null },
    containers: { total: list.length, running: list.filter((x) => x.State === 'running').length },
  };
}
export { MASK };
