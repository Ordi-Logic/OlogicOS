// Metric Catalog Engine : Module → Instance → Métrique, par introspection des collections déclarées (ctx.metrics).
import { flattenNumeric } from './paths.js';
import { allBoards } from './store.js';

const SAMPLE_DOCS = 20;
const TTL_MS = 60_000;
let cache = { at: 0, value: null };
export const invalidateCatalog = () => { cache = { at: 0, value: null }; };

/** Indication d'unité par suffixe de nom (générique, aucune connaissance d'un module précis). */
export function unitHint(path) {
  const leaf = path.split('.').pop().replace(/\[.*\]$/, '');
  if (/(pct|percent)$/i.test(leaf) || /^(cpu|mem|swap|disk|ram)$/i.test(leaf)) return '%';
  if (/mbps$/i.test(leaf)) return 'Mbps';
  if (/bps$/i.test(leaf)) return 'B/s';
  if (/(^|[a-z])ms$/i.test(leaf)) return 'ms';
  if (/(tempc|inlet|exhaust)$/i.test(leaf) || /temp/i.test(leaf)) return '°C';
  if (/^watts?$/i.test(leaf) || /watts?$/i.test(leaf)) return 'W';
  return '';
}

async function sampleMetrics(ctx, moduleId, c, instanceId) {
  const col = ctx.metrics.collection(moduleId, c.name);
  const docs = await col.find({ instanceId: String(instanceId) }, { sort: { [col.timeField]: -1 }, limit: SAMPLE_DOCS }).toArray();
  const last = new Map();
  for (const d of docs) { // du plus récent au plus ancien : la 1re occurrence est la dernière valeur
    for (const [path, v] of Object.entries(flattenNumeric(d, { skip: new Set(['_id', 'instanceId', col.timeField]) }))) {
      if (!last.has(path)) last.set(path, { path, collection: c.name, last: v, ts: d[col.timeField] ? new Date(d[col.timeField]).toISOString() : null, unitHint: unitHint(path) });
    }
  }
  return [...last.values()].sort((a, b) => a.path.localeCompare(b.path));
}

async function probeMetrics(ctx, boards, instanceId) {
  const b = boards.find((x) => x.instanceId === String(instanceId))?.board;
  const out = [];
  for (const p of b?.probes ?? []) {
    const d = await ctx.db.forInstance(instanceId).collection('series').findOne({ probeId: p.id }, { sort: { ts: -1 } });
    out.push({ path: `probe:${p.id}`, collection: 'series', label: p.label, last: d?.v ?? null, ts: d?.ts ? new Date(d.ts).toISOString() : null, unitHint: '' });
  }
  return out;
}

export async function buildCatalog(ctx, { force = false, now = Date.now() } = {}) {
  if (!force && cache.value && now - cache.at < TTL_MS) return cache.value;
  const sources = await ctx.metrics.listSources();
  const boards = await allBoards(ctx);
  const modules = [];
  for (const src of sources) {
    const instances = [];
    for (const inst of src.instances) {
      let metrics = [];
      try {
        if (src.moduleId === ctx.moduleId) metrics = await probeMetrics(ctx, boards, inst.id);
        else for (const c of src.collections) metrics.push(...await sampleMetrics(ctx, src.moduleId, c, inst.id));
      } catch (e) { ctx.logger?.warn?.({ code: e?.code ?? 'catalog' }, 'custom-charts: source de métriques ignorée'); }
      if (metrics.length) instances.push({ id: inst.id, name: inst.name, enabled: inst.enabled, metrics });
    }
    if (instances.length) modules.push({ moduleId: src.moduleId, instances });
  }
  cache = { at: now, value: { generatedAt: new Date(now).toISOString(), modules } };
  return cache.value;
}

/** Vérifie qu'une série existe dans le catalogue (sinon l'IA/UI référencerait une métrique inexistante). */
export function catalogHas(catalog, { moduleId, instanceId, metricPath }) {
  return !!catalog.modules.find((m) => m.moduleId === moduleId)?.instances.find((i) => i.id === String(instanceId))?.metrics.some((x) => x.path === metricPath);
}

/** Retire les modules que l'utilisateur n'a pas le droit de voir (allowedModules : '*' ou liste). */
export const filterCatalog = (catalog, canRead) => ({ ...catalog, modules: catalog.modules.filter((m) => canRead(m.moduleId)) });

export async function liveValue(ctx, { moduleId, instanceId, path, collection }) {
  if (moduleId === ctx.moduleId) {
    const d = await ctx.db.forInstance(instanceId).collection('series').findOne({ probeId: String(path).replace(/^probe:/, '') }, { sort: { ts: -1 } });
    return d ? { value: d.v, ts: new Date(d.ts).toISOString() } : null;
  }
  const catalog = await buildCatalog(ctx);
  const m = catalog.modules.find((x) => x.moduleId === moduleId)?.instances.find((i) => i.id === String(instanceId))?.metrics.find((x) => x.path === path && (!collection || x.collection === collection));
  return m ? { value: m.last, ts: m.ts } : null;
}
