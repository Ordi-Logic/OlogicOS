// État partagé du module : contexte d'enregistrement, client HTTP, opérations, installeur, drapeaux d'alerte.
import { makeClient } from './client.js';
import { makeOps } from './ops.js';
import { makeInstaller } from './installer.js';
import { readConfig, SwError } from './config.js';
import { usedPct, volumeSummary } from './parse.js';

export const runtime = {
  ctx: null, client: null, ops: null, installer: null, flags: new Map(), nodes: new Map(),
  init(ctx) {
    this.ctx = ctx; this.client = makeClient(ctx); this.ops = makeOps(ctx, this.client); this.installer = makeInstaller(ctx, this.client);
  },
  release(id, { forget = false } = {}) { this.flags.delete(String(id)); this.nodes.delete(String(id)); if (forget) this.ctx?.db?.forInstance?.(id)?.collection?.('samples')?.deleteMany?.({}).catch?.(() => {}); },
  cfgOf(instance) {
    const { cfg, errors } = readConfig(instance.config);
    if (errors.length) throw new SwError('INVALID_CONFIG', 400);
    return cfg;
  },
  /** Instantané de supervision. Ne lève pas : un maître injoignable donne `state: 'down'`. */
  async snapshot(cfg) {
    const c = this.client;
    const out = { state: 'ok', issues: [], master: null, topology: null, volumes: null, filer: null, s3: null, usedPct: null };
    try {
      const [cluster, topo, vols] = await Promise.all([c.clusterStatus(cfg), c.topology(cfg), c.volumes(cfg).catch(() => null)]);
      out.master = { leader: String(cluster?.Leader ?? ''), isLeader: cluster?.IsLeader === true, peers: Array.isArray(cluster?.Peers) ? cluster.Peers.map(String) : [] };
      out.topology = topo; out.usedPct = usedPct(topo);
      if (vols) { out.volumes = volumeSummary(vols); if (out.volumes.readOnly) out.issues.push('VOLUMES_READONLY'); }
      if (!topo.nodes.length) { out.state = 'degraded'; out.issues.push('NO_VOLUME_SERVER'); }
      if (out.usedPct >= cfg.warnPct) { out.state = 'degraded'; out.issues.push('CAPACITY_HIGH'); }
    } catch { return { ...out, state: 'down', issues: ['MASTER_UNREACHABLE'] }; }
    if (cfg.filerUrl) { out.filer = { up: await c.ping(cfg.filerUrl, '/') }; if (!out.filer.up) { out.state = 'degraded'; out.issues.push('FILER_DOWN'); } }
    if (cfg.s3Endpoint) { out.s3 = { up: await c.ping(cfg.s3Endpoint, '/') }; if (!out.s3.up) { out.state = 'degraded'; out.issues.push('S3_DOWN'); } }
    return out;
  },
};
