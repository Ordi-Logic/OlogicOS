// Appels HTTP vers le cluster via ctx.connectors.rest (aucun secret : API maître/filer non authentifiées sur le LAN).
import { SwError } from './config.js';
import { parseTopology, parseVolumes, parseBuckets } from './parse.js';

const TIMEOUT = 8000;

export function makeClient(ctx) {
  const req = async (baseUrl, path, opts = {}) => {
    try {
      return await ctx.connectors.rest.request({ baseUrl, path, timeoutMs: TIMEOUT, maxBytes: 8 * 1024 * 1024, ...opts });
    } catch { throw new SwError('UNREACHABLE', 502); }
  };
  const need = async (baseUrl, path, opts) => {
    const r = await req(baseUrl, path, opts);
    if (!r.ok) throw new SwError('UNREACHABLE', 502);
    return r.body;
  };
  return {
    clusterStatus: (cfg) => need(cfg.masterUrl, '/cluster/status'),
    topology: async (cfg) => parseTopology(await need(cfg.masterUrl, '/dir/status')),
    volumes: async (cfg) => parseVolumes(await need(cfg.masterUrl, '/vol/status')),
    buckets: async (cfg) => {
      if (!cfg.filerUrl) throw new SwError('NO_FILER', 409);
      return parseBuckets(await need(cfg.filerUrl, '/buckets/', { headers: { accept: 'application/json' }, query: { limit: 1000 } }));
    },
    /** Une réponse HTTP quelconque (même 403) prouve que le service écoute. */
    ping: async (baseUrl, path = '/') => { try { const r = await ctx.connectors.rest.request({ baseUrl, path, timeoutMs: 5000 }); return r.status > 0 && r.status < 500; } catch { return false; } },
    grow: (cfg, { count, collection, replication }) => need(cfg.masterUrl, '/vol/grow', { method: 'POST', query: { count, ...(collection ? { collection } : {}), ...(replication ? { replication } : {}) } }),
    vacuum: (cfg, threshold) => need(cfg.masterUrl, '/vol/vacuum', { method: 'POST', query: { garbageThreshold: threshold }, timeoutMs: 120_000 }),
  };
}
