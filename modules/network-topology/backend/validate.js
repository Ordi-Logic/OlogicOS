// Validation stricte du layout reçu du navigateur (bornes, types, clés) : rien n'est stocké tel quel.
const KEY = /^[\w:.#|-]{1,96}$/;
const ROLES = new Set(['gateway', 'switch', 'wifi-ap', 'hypervisor', 'storage', 'server', 'vm', 'lxc', 'endpoint', 'iot']);
const KINDS = new Set(['access', 'trunk', 'poe', 'wifi', 'tunnel', 'virtual']);
const MODES = new Set(['hierarchical', 'radial', 'custom']);
const num = (v, lo = -100000, hi = 100000) => Number.isFinite(v) && v >= lo && v <= hi;
const str = (v, n) => typeof v === 'string' && v.length <= n;

export function validateLayout(b) {
  const err = [];
  if (!b || typeof b !== 'object') return { errors: ['body'] };
  const positions = {};
  for (const [k, p] of Object.entries(b.positions ?? {}).slice(0, 2000)) {
    if (!KEY.test(k) || !p || !num(p.x) || !num(p.y)) { err.push(`positions.${k}`); continue; }
    positions[k] = { x: Math.round(p.x), y: Math.round(p.y), pinned: p.pinned === true };
  }
  const manualNodes = (b.manualNodes ?? []).slice(0, 200).filter((n) => { const ok = n && KEY.test(n.key ?? '') && String(n.key).startsWith('man:') && str(n.label, 80) && ROLES.has(n.role); if (!ok) err.push('manualNodes'); return ok; }).map((n) => ({ key: n.key, label: n.label, role: n.role }));
  const manualEdges = (b.manualEdges ?? []).slice(0, 500).filter((e) => { const ok = e && KEY.test(e.a ?? '') && KEY.test(e.b ?? '') && e.a !== e.b && (!e.kind || KINDS.has(e.kind)) && (e.aPort == null || str(e.aPort, 40)) && (e.bPort == null || str(e.bPort, 40)) && (e.label == null || str(e.label, 80)); if (!ok) err.push('manualEdges'); return ok; }).map((e) => ({ a: e.a, b: e.b, aPort: e.aPort ?? null, bPort: e.bPort ?? null, kind: e.kind ?? 'access', label: e.label ?? null }));
  const groups = (b.groups ?? []).slice(0, 100).filter((g) => { const ok = g && KEY.test(g.id ?? '') && str(g.label, 80) && num(g.x) && num(g.y) && num(g.w, 40, 20000) && num(g.h, 40, 20000) && Array.isArray(g.nodeKeys ?? []); if (!ok) err.push('groups'); return ok; }).map((g) => ({ id: g.id, label: g.label, x: Math.round(g.x), y: Math.round(g.y), w: Math.round(g.w), h: Math.round(g.h), nodeKeys: (g.nodeKeys ?? []).filter((k) => KEY.test(k)).slice(0, 500) }));
  const collapsed = (b.collapsed ?? []).filter((k) => KEY.test(k)).slice(0, 500);
  const layoutMode = MODES.has(b.layoutMode) ? b.layoutMode : 'hierarchical';
  return { errors: err, layout: { positions, manualNodes, manualEdges, groups, collapsed, layoutMode } };
}
