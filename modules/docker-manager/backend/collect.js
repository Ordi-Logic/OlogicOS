// Collecte d'un hôte Docker via ctx.connectors.docker : info, conteneurs (+ inspect/stats bornés), images, volumes, réseaux.
import { targetOf, normConfig } from './validate.js';
import { containerBrief, applyInspect, applyStats, groupStacks, countStates, imageBrief, volumeBrief, networkBrief } from './stacks.js';
import { stateOf, persistSnapshot } from './state.js';
import { onFailure, onSuccess } from './alerts.js';
import { summarize, swarmBrief } from './swarm-state.js';

const MAX_DETAIL = 150; // conteneurs inspectés / mesurés par collecte (au-delà : inventaire seul)
const CONCURRENCY = 6;

export const clientOf = (ctx, cfg) => ctx.connectors.docker.client(targetOf(cfg));

async function pool(items, n, fn) {
  const q = [...items]; const workers = Array.from({ length: Math.min(n, q.length) }, async () => { while (q.length) { const x = q.shift(); await fn(x); } });
  await Promise.all(workers);
}

/** Construit un snapshot complet. Lève une ConnectorError si le démon est injoignable (ping/info). */
export async function buildSnapshot(docker, { signal } = {}) {
  await docker.ping();
  const [info, version] = await Promise.all([docker.info(), docker.version().catch(() => ({}))]);
  const [rawContainers, rawImages, rawVolumes, rawNetworks] = await Promise.all([
    docker.listContainers({ all: true }),
    docker.listImages().catch(() => []),
    docker.listVolumes().then((v) => v?.Volumes ?? []).catch(() => []),
    docker.listNetworks().catch(() => []),
  ]);
  const containers = rawContainers.map(containerBrief);
  const sw = summarize(info);
  let swarm = null;
  if (sw.active) { // vue détaillée seulement depuis un manager ; échec = résumé local seul
    const [nodes, services] = sw.isManager ? await Promise.all([docker.listNodes().catch(() => []), docker.listServices().catch(() => [])]) : [[], []];
    swarm = swarmBrief(sw, nodes, services);
  }

  const live = containers.filter((c) => c.state === 'running' || c.state === 'restarting' || c.state === 'paused').slice(0, MAX_DETAIL);
  await pool(live, CONCURRENCY, async (c) => {
    if (signal?.aborted) return;
    try { applyInspect(c, await docker.inspect(c.id)); } catch { /* inspect optionnel */ }
    if (c.state === 'running') { try { applyStats(c, await docker.stats(c.id, { signal })); } catch { /* métriques absentes : jamais bloquant */ } }
  });

  const usedImages = new Map(); const usedVolumes = new Set();
  for (const c of containers) { usedImages.set(c.imageId, (usedImages.get(c.imageId) ?? 0) + 1); for (const m of c.mounts) if (m.name) usedVolumes.add(m.name); }
  const sum = (k) => containers.reduce((a, c) => a + (c[k] ?? 0), 0);
  const counts = countStates(containers);
  const stacks = groupStacks(containers);
  const status = counts.unhealthy > 0 ? 'degraded' : 'ok';
  return {
    ts: new Date().toISOString(), status,
    engine: {
      version: version.Version ?? info.ServerVersion ?? null, apiVersion: version.ApiVersion ?? null, os: info.OperatingSystem ?? null, osType: info.OSType ?? null,
      arch: info.Architecture ?? null, kernel: info.KernelVersion ?? null, storageDriver: info.Driver ?? null, name: info.Name ?? null,
      cpus: info.NCPU ?? null, memTotal: info.MemTotal ?? null, rootless: !!info.SecurityOptions?.some((s) => /rootless/.test(s)),
    },
    swarm, counts, stackCount: stacks.filter((s) => s.name).length, stacks, containers,
    usage: { cpuPct: Math.round(sum('cpuPct') * 10) / 10, memUsed: sum('memUsed'), netRx: sum('netRx'), netTx: sum('netTx') },
    images: rawImages.map((i) => imageBrief(i, usedImages)), volumes: rawVolumes.map((v) => volumeBrief(v, usedVolumes)), networks: rawNetworks.map(networkBrief),
    partial: containers.filter((c) => c.state === 'running').length > MAX_DETAIL,
  };
}

/**
 * Collecte + alertes (transitions) + persistance. `force` ignore la cadence (pollingIntervalSec).
 * Une cible injoignable est un RÉSULTAT (`down`), pas une exception.
 */
export async function collect(instance, ctx, { force = false, signal } = {}) {
  const st = stateOf(instance.id);
  let cfg;
  try { cfg = normConfig(instance.config); } catch (e) { return { status: 'down', error: e.code ?? 'invalid_target' }; }
  if (st.running) return st.running;
  if (!force && st.lastAt && Date.now() - st.lastAt < cfg.pollMs - 250) return { status: 'unknown' };
  st.running = (async () => {
    st.lastAt = Date.now();
    try {
      const snap = await buildSnapshot(clientOf(ctx, instance.config), { signal });
      st.snapshot = snap;
      for (const ev of onSuccess(st, snap)) ctx.events.emit(ev.type, ev.payload, { instanceId: instance.id, severity: ev.severity });
      ctx.events.emit('docker-manager.metrics', { status: snap.status, running: snap.counts.running, total: snap.counts.total, unhealthy: snap.counts.unhealthy, cpuPct: snap.usage.cpuPct }, { instanceId: instance.id, severity: 'info' });
      await persistSnapshot(ctx, instance.id, snap);
      return { status: snap.status };
    } catch (e) {
      const code = e.code ?? 'error';
      for (const ev of onFailure(st, code)) ctx.events.emit(ev.type, ev.payload, { instanceId: instance.id, severity: ev.severity });
      st.snapshot = { ...(st.snapshot ?? { engine: null, counts: null, containers: [], stacks: [], images: [], volumes: [], networks: [], usage: null }), ts: new Date().toISOString(), status: 'down', error: code };
      ctx.events.emit('docker-manager.metrics', { status: 'down', error: code }, { instanceId: instance.id, severity: 'info' });
      return { status: 'down', error: code };
    } finally { st.running = null; }
  })();
  return st.running;
}
