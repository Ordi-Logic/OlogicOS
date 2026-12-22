// Analyse défensive des réponses HTTP SeaweedFS (formats variables selon les versions).
const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** /dir/status → { version, max, free, nodes[{url, dc, rack, volumes, max}] } */
export function parseTopology(d) {
  const topo = d?.Topology ?? {};
  const nodes = [];
  for (const dc of arr(topo.DataCenters)) for (const rack of arr(dc.Racks)) for (const n of arr(rack.DataNodes)) {
    nodes.push({ url: String(n.Url ?? n.PublicUrl ?? ''), dc: String(dc.Id ?? ''), rack: String(rack.Id ?? ''), volumes: num(n.Volumes), max: num(n.Max), free: num(n.Free) });
  }
  const max = num(topo.Max) || nodes.reduce((a, n) => a + n.max, 0);
  const free = topo.Free !== undefined ? num(topo.Free) : nodes.reduce((a, n) => a + n.free, 0);
  return { version: String(d?.Version ?? ''), max, free, nodes };
}

export const usedPct = (t) => (t.max > 0 ? Math.round(((t.max - t.free) / t.max) * 1000) / 10 : 0);

const replString = (r) => {
  if (typeof r === 'string') return r;
  if (r && typeof r === 'object') return `${num(r.DiffDataCenterCount)}${num(r.DiffRackCount)}${num(r.SameRackCount)}`;
  return '000';
};

/** /vol/status → liste de volumes. */
export function parseVolumes(d) {
  const out = [];
  const dcs = d?.Volumes?.DataCenters ?? {};
  for (const [dc, racks] of Object.entries(dcs)) for (const [rack, nodes] of Object.entries(racks ?? {})) for (const [node, vols] of Object.entries(nodes ?? {})) {
    for (const v of arr(vols)) out.push({ id: num(v.Id), node, dc, rack, collection: String(v.Collection ?? ''), size: num(v.Size), fileCount: num(v.FileCount), deleted: num(v.DeleteCount), deletedBytes: num(v.DeletedByteCount), replication: replString(v.ReplicaPlacement), readOnly: v.ReadOnly === true });
  }
  return out.sort((a, b) => a.id - b.id);
}

export function volumeSummary(vols) {
  const ids = new Set(vols.map((v) => v.id));
  return { distinct: ids.size, replicas: vols.length, readOnly: new Set(vols.filter((v) => v.readOnly).map((v) => v.id)).size, bytes: vols.reduce((a, v) => a + v.size, 0), files: vols.reduce((a, v) => a + v.fileCount, 0) };
}

/** Listing JSON du filer sur /buckets/ → noms. */
export function parseBuckets(d) {
  return arr(d?.Entries).map((e) => String(e.FullPath ?? '').split('/').filter(Boolean).pop()).filter((n) => n && !n.startsWith('.')).sort();
}

/** Extrait le premier objet JSON d'une sortie de `weed shell` (bruit autour). */
export function extractJson(text) {
  const s = String(text ?? '');
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

/** Identités S3 sans secret. */
export function publicIdentities(cfgJson) {
  return arr(cfgJson?.identities).map((i) => ({ name: String(i.name ?? ''), actions: arr(i.actions).map(String), keys: arr(i.credentials).length })).filter((i) => i.name);
}
