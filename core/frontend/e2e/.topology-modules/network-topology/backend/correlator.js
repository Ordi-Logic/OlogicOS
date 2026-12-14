// Corrélateur de topologie : fonctions PURES (aucune E/S). Entrée : documents « facts » (voir facts.js).
// Sortie : { nodes[], edges[], anomalies[], sources[] }. Les clés de nœud sont stables (MAC en priorité).

export const normMac = (m) => {
  const h = String(m ?? '').toLowerCase().replace(/[^0-9a-f]/g, '');
  return h.length === 12 ? h.match(/../g).join(':') : null;
};
const ipOk = (ip) => typeof ip === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip);
const uniq = (a) => [...new Set(a.filter(Boolean))];
const normPort = (p) => String(p ?? '').toLowerCase().replace(/\s+/g, '').replace(/^gigabitethernet/, 'gi').replace(/^tengigabitethernet/, 'te').replace(/^fastethernet/, 'fa').replace(/^ethernet/, 'eth');

const MAX_DISCOVERED_NODES = 300;
const ROLE_RANK = { gateway: 9, switch: 8, 'wifi-ap': 7, hypervisor: 6, storage: 6, server: 5, vm: 4, lxc: 4, iot: 2, endpoint: 1 };
const bandLabel = (mbps) => (!mbps ? null : mbps >= 10000 ? '10G' : mbps >= 1000 ? '1G' : '100M');
const STATUS_RANK = { down: 3, degraded: 2, up: 1, unknown: 0 };
const worst = (a, b) => ((STATUS_RANK[a] ?? 0) >= (STATUS_RANK[b] ?? 0) ? a : b);

class UF {
  constructor() { this.p = new Map(); }
  find(x) { if (!this.p.has(x)) this.p.set(x, x); let r = x; while (this.p.get(r) !== r) r = this.p.get(r); this.p.set(x, r); return r; }
  union(a, b) { const ra = this.find(a); const rb = this.find(b); if (ra !== rb) this.p.set(ra, rb); }
}

/** @param {object[]} factsList documents validés ; @param {{manualNodes?:object[],manualEdges?:object[]}} [manual] */
export function correlate(factsList, manual = {}) {
  const uf = new UF();
  const raw = []; // { fid, src, dev }
  const macIndex = new Map(); // mac -> premier id brut
  const ipIndex = new Map();
  // IP -> MAC (ARP de toutes les sources) : un équipement connu seulement par son IP récupère ainsi sa MAC
  const ipToMac = new Map();
  for (const f of factsList) for (const a of f.arp ?? []) { const m = normMac(a.mac); if (m && ipOk(a.ip)) ipToMac.set(a.ip, m); }
  const add = (src, dev, extra = {}) => {
    const id = `${src.moduleId}:${src.instanceId}:${dev.key}`;
    const ips = uniq((dev.ips ?? []).filter(ipOk));
    let macs = uniq((dev.macs ?? []).map(normMac));
    if (!macs.length) macs = uniq(ips.map((i) => ipToMac.get(i)));
    raw.push({ id, src, dev: { ...dev, macs, ips }, ...extra });
    uf.find(id);
    for (const m of macs) { if (macIndex.has(m)) uf.union(id, macIndex.get(m)); else macIndex.set(m, id); }
    // repli IP : seulement pour un équipement sans MAC (évite de fusionner deux NIC derrière un NAT)
    if (!macs.length) for (const ip of ips) { if (ipIndex.has(ip)) uf.union(id, ipIndex.get(ip)); }
    return id;
  };
  const devId = new Map(); // `${moduleId}:${instanceId}:${key}` -> id brut
  const sources = [];
  for (const f of factsList) {
    sources.push({ ...f.source, stale: !!f.stale, ts: f.ts ?? null });
    for (const d of f.devices ?? []) devId.set(`${f.source.moduleId}:${f.source.instanceId}:${d.key}`, add(f.source, d, { prio: f.priority ?? 50 }));
    for (const g of f.guests ?? []) {
      const hostRaw = devId.get(`${f.source.moduleId}:${f.source.instanceId}:${g.hostKey}`);
      add(f.source, { key: `guest:${g.hostKey}:${g.vmid}`, role: g.type === 'lxc' ? 'lxc' : 'vm', name: g.name, macs: g.macs, ips: g.ips, status: g.status ?? 'unknown', meta: { vmid: g.vmid, vlans: g.vlans } }, { prio: f.priority ?? 50, parentRaw: hostRaw ?? null, parentKey: g.hostKey });
    }
  }
  // IP→MAC via ARP : enrichit les ips des nœuds connus par MAC
  const arpByMac = new Map();
  for (const f of factsList) for (const a of f.arp ?? []) { const m = normMac(a.mac); if (m && ipOk(a.ip)) { if (!arpByMac.has(m)) arpByMac.set(m, new Set()); arpByMac.get(m).add(a.ip); } }

  // ── Fusion en nœuds ───────────────────────────────────────────────────────────────
  const groups = new Map();
  for (const r of raw) { const g = uf.find(r.id); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); }
  const nodes = []; const rawToNode = new Map(); const byKey = new Map();
  for (const members of groups.values()) {
    members.sort((a, b) => (b.prio ?? 50) - (a.prio ?? 50) || (ROLE_RANK[b.dev.role] ?? 0) - (ROLE_RANK[a.dev.role] ?? 0));
    const lead = members[0];
    const role = members.map((m) => m.dev.role).sort((a, b) => (ROLE_RANK[b] ?? 0) - (ROLE_RANK[a] ?? 0))[0] ?? 'endpoint';
    const macs = uniq(members.flatMap((m) => m.dev.macs));
    const ips = uniq([...members.flatMap((m) => m.dev.ips), ...macs.flatMap((m) => [...(arpByMac.get(m) ?? [])])]);
    const key = macs[0] ? `mac:${macs[0]}` : ips[0] ? `ip:${ips[0]}` : `dev:${lead.id}`;
    let status = 'unknown';
    for (const m of members) if (m.dev.status && m.src.moduleId) status = (m.prio ?? 50) >= 50 || status === 'unknown' ? (m.dev.status) : status;
    const node = {
      key, role, name: lead.dev.name || ips[0] || macs[0] || key, macs, ips, model: members.find((m) => m.dev.model)?.dev.model ?? null,
      status, level: null, vlans: uniq(members.flatMap((m) => m.dev.meta?.vlans ?? [])),
      sources: uniq(members.map((m) => `${m.src.moduleId}|${m.src.instanceId}|${m.src.label ?? ''}`)).map((s) => { const [moduleId, instanceId, label] = s.split('|'); return { moduleId, instanceId, label }; }),
      meta: Object.assign({}, ...members.slice().reverse().map((m) => m.dev.meta ?? {})), parent: null, children: 0, manual: false,
    };
    let k = key; let n = 2; while (byKey.has(k)) k = `${key}#${n++}`; node.key = k;
    byKey.set(k, node); nodes.push(node);
    for (const m of members) rawToNode.set(m.id, node);
  }
  // parents (VM -> hyperviseur)
  for (const r of raw) if (r.parentRaw) { const child = rawToNode.get(r.id); const par = rawToNode.get(r.parentRaw); if (child && par && child !== par) { child.parent = par.key; par.children++; } }
  for (const m of manual.manualNodes ?? []) if (!byKey.has(m.key)) { const nd = { key: m.key, role: m.role ?? 'server', name: m.label ?? m.key, macs: [], ips: [], model: null, status: 'unknown', level: null, vlans: [], sources: [], meta: {}, parent: null, children: 0, manual: true }; byKey.set(nd.key, nd); nodes.push(nd); }

  const byMac = new Map(); const byIp = new Map(); const byName = new Map();
  for (const n of nodes) { for (const m of n.macs) byMac.set(m, n); for (const i of n.ips) if (!byIp.has(i)) byIp.set(i, n); byName.set(n.name.toLowerCase(), n); }
  const nodeOfDev = (f, key) => rawToNode.get(devId.get(`${f.source.moduleId}:${f.source.instanceId}:${key}`));

  // ── Liens ────────────────────────────────────────────────────────────────────────
  const edges = new Map();
  const ek = (a, b) => (a < b ? `${a}||${b}` : `${b}||${a}`);
  const upsert = (a, b, patch) => {
    if (!a || !b || a === b) return null;
    const id = ek(a.key, b.key);
    let e = edges.get(id);
    const swap = a.key > b.key;
    if (!e) { e = { id, a: { node: swap ? b.key : a.key, port: null }, b: { node: swap ? a.key : b.key, port: null }, kind: 'access', status: 'up', speedMbps: null, vlans: [], poeW: null, rxBps: null, txBps: null, confidence: 'low', sources: [] }; edges.set(id, e); }
    const { aPort, bPort, ...rest } = patch;
    const ap = swap ? bPort : aPort; const bp = swap ? aPort : bPort;
    if (ap && !e.a.port) e.a.port = ap; if (bp && !e.b.port) e.b.port = bp;
    const conf = { low: 0, medium: 1, high: 2 };
    if ((conf[rest.confidence] ?? 0) >= (conf[e.confidence] ?? 0)) e.confidence = rest.confidence ?? e.confidence;
    if (rest.kind && (e.kind === 'access' || rest.kind === 'trunk' || rest.kind === 'poe')) e.kind = rest.kind;
    if (rest.status) e.status = worst(e.status, rest.status);
    for (const k of ['speedMbps', 'poeW', 'rxBps', 'txBps', 'band', 'rssi', 'label', 'manual']) if (rest[k] != null && (e[k] == null || k === 'manual')) e[k] = rest[k];
    e.vlans = uniq([...e.vlans, ...(rest.vlans ?? [])]);
    e.sources = uniq([...e.sources, ...(rest.sources ?? [])]);
    return e;
  };
  const portInfo = new Map(); // `${nodeKey}|${normPort}` -> port facts
  for (const f of factsList) for (const p of f.ports ?? []) { const n = nodeOfDev(f, p.deviceKey); if (n) portInfo.set(`${n.key}|${normPort(p.name)}`, p); }
  const pinfo = (n, port) => portInfo.get(`${n?.key}|${normPort(port)}`);
  const portPatch = (n, port) => {
    const p = pinfo(n, port) ?? {};
    return { speedMbps: p.speedMbps ?? null, poeW: p.poeW > 0 ? p.poeW : null, rxBps: p.rxBps ?? null, txBps: p.txBps ?? null, status: p.status === 'down' ? 'down' : p.status === 'degraded' ? 'degraded' : 'up',
      vlans: p.mode === 'trunk' ? (p.allowedVlans ?? []) : uniq([p.nativeVlan]), kind: p.mode === 'trunk' ? 'trunk' : p.poeW > 0 ? 'poe' : 'access' };
  };

  // (a) LLDP / CDP (priorité absolue : liens physiques vérifiés, ports aux deux extrémités). Un lien vu des deux côtés (A→B et B→A)
  // aboutit à la même arête (id stable par paire) : `upsert` complète les ports de chaque extrémité et cumule les protocoles.
  const NB_ROLE = { router: 'gateway', switch: 'switch', ap: 'wifi-ap', server: 'server', phone: 'iot', unknown: 'endpoint' };
  const MAX_NB_NODES = 100; let nbNodes = 0;
  const slugOf = (nb, mac) => mac ?? (ipOk(nb.remoteIp) ? nb.remoteIp : String(nb.remoteName ?? '').toLowerCase().split('.')[0].replace(/[^\w.-]/g, '-').slice(0, 48) || null);
  /** Voisin non supervisé : nœud « découvert » (importable en 1 clic) ; un nœud importé (`man:nb:<id>` du layout) est complété au lieu d'être recréé. */
  const discoverNeighbor = (f, nb, mac) => {
    const slug = slugOf(nb, mac); if (!slug) return null;
    const dkey = `nb:${slug}`; const mkey = `man:${dkey}`;
    const protos = (nb.protocols ?? [String(nb.proto ?? 'lldp').toUpperCase()]).slice(0, 2);
    const src = { moduleId: f.source.moduleId, instanceId: f.source.instanceId, label: f.source.label };
    let n = byKey.get(mkey) ?? byKey.get(dkey);
    if (!n) {
      if (nbNodes >= MAX_NB_NODES) return null;
      nbNodes++;
      n = { key: dkey, role: NB_ROLE[nb.deviceType] ?? 'endpoint', name: String(nb.remoteName ?? nb.remoteIp ?? mac ?? slug).slice(0, 80), macs: [], ips: [], model: null, status: 'up', level: null, vlans: [], sources: [src], meta: {}, parent: null, children: 0, manual: false };
      byKey.set(dkey, n); nodes.push(n); byName.set(n.name.toLowerCase(), n);
    }
    if (mac && !n.macs.includes(mac)) { n.macs.push(mac); byMac.set(mac, n); }
    if (ipOk(nb.remoteIp) && !n.ips.includes(nb.remoteIp)) { n.ips.push(nb.remoteIp); if (!byIp.has(nb.remoteIp)) byIp.set(nb.remoteIp, n); }
    if (nb.platform && !n.model) n.model = String(nb.platform).slice(0, 80);
    const imported = n.manual === true;
    Object.assign(n.meta, { discovered: true, discoveredBy: protos, deviceType: nb.deviceType ?? 'unknown', importable: !imported, imported });
    return n;
  };
  for (const f of factsList) for (const nb of f.neighbors ?? []) {
    const local = nodeOfDev(f, nb.deviceKey); if (!local) continue;
    const rmac = normMac(nb.remoteChassisId);
    let remote = (rmac && byMac.get(rmac)) ?? byName.get(String(nb.remoteName ?? '').toLowerCase().split('.')[0]) ?? byName.get(String(nb.remoteName ?? '').toLowerCase()) ?? (ipOk(nb.remoteIp) ? byIp.get(nb.remoteIp) : null);
    if (!remote || remote.key === `man:nb:${slugOf(nb, rmac)}`) remote = discoverNeighbor(f, nb, rmac) ?? remote; // nœud importé : complété (IP, MAC, modèle)
    if (!remote) continue;
    const protos = (Array.isArray(nb.protocols) && nb.protocols.length ? nb.protocols : [nb.proto ?? 'lldp']).map((p) => String(p).toLowerCase());
    const patch = portPatch(local, nb.localPort);
    const infra = nb.deviceType === 'switch' || nb.deviceType === 'router';
    upsert(local, remote, { aPort: nb.localPort, bPort: nb.remotePortId, ...patch, kind: infra ? 'trunk' : patch.kind, poeW: patch.poeW ?? (nb.poeW > 0 ? nb.poeW : null), vlans: uniq([...(patch.vlans ?? []), nb.nativeVlan]), confidence: 'high', sources: protos });
  }
  // (a2) hôtes résolus par les switches (table MAC des ports d'accès + ARP + DHCP) : lien exact port ↔ équipement, hostname DHCP, constructeur
  const hostLinked = new Set(); const discovered = []; let discoveredNodes = 0;
  for (const f of factsList) for (const h of f.hosts ?? []) {
    const sw = nodeOfDev(f, h.deviceKey); const mac = normMac(h.mac); if (!sw || !mac) continue;
    let n = byMac.get(mac) ?? (ipOk(h.ip) ? byIp.get(h.ip) : null);
    if (!n) {
      discovered.push({ mac, ip: ipOk(h.ip) ? h.ip : null, hostname: h.hostname ?? null, vendor: h.vendor ?? null, port: h.port ?? null, vlan: h.vlan ?? null, switch: sw.key });
      if (!h.port || discoveredNodes >= MAX_DISCOVERED_NODES) continue; // hôtes vus sur un port d'accès : nœuds `endpoint` (masqués par le calque « Hôtes découverts »)
      discoveredNodes++;
      n = { key: `mac:${mac}`, role: 'endpoint', name: h.hostname || h.ip || mac, macs: [mac], ips: ipOk(h.ip) ? [h.ip] : [], model: null, status: 'up', level: null, vlans: h.vlan ? [h.vlan] : [], sources: [{ moduleId: f.source.moduleId, instanceId: f.source.instanceId, label: f.source.label }], meta: { discovered: true }, parent: null, children: 0, manual: false };
      if (byKey.has(n.key)) continue;
      byKey.set(n.key, n); nodes.push(n); byMac.set(mac, n); if (n.ips[0] && !byIp.has(n.ips[0])) byIp.set(n.ips[0], n); byName.set(n.name.toLowerCase(), n);
    }
    if (n === sw || n.parent) continue;
    if (h.hostname) { n.meta.hostname = h.hostname; if (!n.name || n.name === n.ips[0] || n.name === n.macs[0]) n.name = h.hostname; }
    if (h.vendor) n.meta.vendor = h.vendor;
    if (h.dhcpType) n.meta.dhcpType = h.dhcpType;
    if (ipOk(h.ip) && !n.ips.includes(h.ip)) n.ips.push(h.ip);
    if (!h.port) continue;
    const e = upsert(sw, n, { aPort: h.port, ...portPatch(sw, h.port), vlans: h.vlan ? [h.vlan] : [], poeW: h.poeW > 0 ? h.poeW : undefined, speedMbps: h.speedMbps ?? undefined, kind: h.poeW > 0 ? 'poe' : undefined, confidence: 'high', sources: ['mac-table', ...(h.dhcpType ? ['dhcp'] : [])] });
    if (e) { e.attach = { switch: sw.key, port: h.port, vlan: h.vlan ?? null, hostname: h.hostname ?? null, ip: ipOk(h.ip) ? h.ip : null }; hostLinked.add(n.key); }
  }
  // (b) table MAC : un nœud est rattaché au port « feuille » (le moins de MAC apprises)
  const cands = new Map(); // nodeKey -> [{sw, port, count}]
  const portMacs = new Map();
  for (const f of factsList) for (const p of f.ports ?? []) {
    const sw = nodeOfDev(f, p.deviceKey); if (!sw) continue;
    const learned = uniq((p.learnedMacs ?? []).map(normMac));
    portMacs.set(`${sw.key}|${normPort(p.name)}`, learned);
    for (const m of learned) { const n = byMac.get(m); if (!n || n === sw) continue; if (!cands.has(n.key)) cands.set(n.key, []); cands.get(n.key).push({ sw, port: p.name, count: learned.length }); }
  }
  for (const [nk, list] of cands) {
    const n = byKey.get(nk);
    if (n.parent || hostLinked.has(nk)) continue; // un guest vit dans son hyperviseur ; un hôte déjà rattaché par port d'accès exact reste tel quel
    list.sort((x, y) => x.count - y.count);
    const best = list[0];
    // LLDP prime : si le nœud est déjà relié à ce switch par une arête haute confiance, on ne fait que compléter
    upsert(best.sw, n, { aPort: best.port, ...portPatch(best.sw, best.port), confidence: 'medium', sources: ['mac-table'] });
  }
  // (c) LAG : ports agrégés d'un même switch vers le même voisin -> vitesse cumulée
  const lag = new Map();
  for (const f of factsList) for (const p of f.ports ?? []) if (p.aggMember) { const sw = nodeOfDev(f, p.deviceKey); if (!sw) continue; const k = `${sw.key}|${p.aggMember}`; lag.set(k, (lag.get(k) ?? 0) + (p.speedMbps ?? 0)); }
  for (const e of edges.values()) for (const side of [e.a, e.b]) { const p = pinfo(byKey.get(side.node), side.port); if (p?.aggMember) { const t = lag.get(`${side.node}|${p.aggMember}`); if (t) { e.speedMbps = Math.max(e.speedMbps ?? 0, t); e.lag = p.aggMember; } } }
  // (e) Wi-Fi
  for (const f of factsList) for (const c of f.clients ?? []) {
    const mac = normMac(c.mac); const ap = byName.get(String(c.apName ?? '').toLowerCase()) ?? (c.apKey ? nodeOfDev(f, c.apKey) : null);
    let cn = mac ? byMac.get(mac) : null;
    if (!cn && mac) { cn = { key: `mac:${mac}`, role: 'endpoint', name: c.hostname || c.ip || mac, macs: [mac], ips: ipOk(c.ip) ? [c.ip] : [], model: null, status: 'up', level: null, vlans: c.vlan ? [c.vlan] : [], sources: [{ moduleId: f.source.moduleId, instanceId: f.source.instanceId, label: f.source.label }], meta: { wifi: true, ssid: c.ssid }, parent: null, children: 0, manual: false }; if (!byKey.has(cn.key)) { byKey.set(cn.key, cn); nodes.push(cn); byMac.set(mac, cn); } else cn = byKey.get(cn.key); }
    if (!cn || !ap) continue;
    cn.meta.wifi = true;
    upsert(ap, cn, { kind: 'wifi', band: c.band ?? null, rssi: c.rssi ?? null, confidence: 'high', status: 'up', vlans: c.vlan ? [c.vlan] : [], sources: ['wifi'] });
    const e = edges.get(ek(ap.key, cn.key)); if (e) { e.kind = 'wifi'; }
  }
  // (f) virtuel + (g) tunnels
  for (const n of nodes) if (n.parent) upsert(byKey.get(n.parent), n, { kind: 'virtual', confidence: 'high', sources: ['hypervisor'] });
  for (const f of factsList) for (const t of f.tunnels ?? []) {
    const a = nodeOfDev(f, t.deviceKey); const b = byIp.get(t.peerIp) ?? byName.get(String(t.peerName ?? '').toLowerCase());
    if (a && b) upsert(a, b, { kind: 'tunnel', status: t.status === 'down' ? 'down' : 'up', label: t.name ?? null, confidence: 'high', sources: ['tunnel'] });
  }
  // (h) manuels
  for (const m of manual.manualEdges ?? []) { const a = byKey.get(m.a); const b = byKey.get(m.b); if (a && b) upsert(a, b, { aPort: m.aPort, bPort: m.bPort, kind: m.kind ?? 'access', label: m.label ?? null, confidence: 'high', manual: true, sources: ['manual'] }); }

  const edgeList = [...edges.values()].map((e) => {
    const protocols = ['LLDP', 'CDP'].filter((p) => e.sources.includes(p.toLowerCase())); // découverte de voisinage (LLDP / CDP) : lien physique vérifié
    return { ...e, bandwidth: bandLabel(e.speedMbps), ...(protocols.length ? { protocols, discovery: protocols.join('+') } : {}) };
  });

  // ── Niveaux (BFS depuis les passerelles) ─────────────────────────────────────────────
  const adj = new Map(nodes.map((n) => [n.key, []]));
  for (const e of edgeList) { adj.get(e.a.node).push({ to: e.b.node, e }); adj.get(e.b.node).push({ to: e.a.node, e }); }
  const roots = nodes.filter((n) => n.role === 'gateway');
  const queue = roots.map((r) => { r.level = 0; return r; });
  while (queue.length) { const cur = queue.shift(); for (const { to, e } of adj.get(cur.key)) { const t = byKey.get(to); if (t.level == null) { t.level = cur.level + 1; queue.push(t); } } }

  // ── Anomalies ──────────────────────────────────────────────────────────────────
  const anomalies = [];
  for (const n of nodes) if (!adj.get(n.key).length && n.role !== 'gateway' && !n.manual) anomalies.push({ code: 'orphan', node: n.key, severity: 'info' });
  for (const n of nodes) if (n.role === 'switch' && roots.length && n.level == null) anomalies.push({ code: 'no-uplink', node: n.key, severity: 'warning' });
  for (const e of edgeList) {
    if (e.status === 'down') anomalies.push({ code: 'link-down', edge: e.id, severity: 'warning' });
    if (e.speedMbps && e.speedMbps <= 100 && ['poe', 'access', 'trunk'].includes(e.kind) && byKey.get(e.a.node).role !== 'endpoint' && byKey.get(e.b.node).role !== 'endpoint' && byKey.get(e.b.node).role !== 'iot') anomalies.push({ code: 'slow-link', edge: e.id, severity: 'warning' });
    if (e.speedMbps && (e.rxBps != null || e.txBps != null) && Math.max(e.rxBps ?? 0, e.txBps ?? 0) > e.speedMbps * 1e6 * 0.8) anomalies.push({ code: 'saturated', edge: e.id, severity: 'warning' });
  }
  for (const f of factsList) for (const c of f.dhcpConflicts ?? []) if (ipOk(c.ip) && !anomalies.some((a) => a.code === 'dhcp-conflict' && a.ip === c.ip)) anomalies.push({ code: 'dhcp-conflict', ip: c.ip, severity: 'warning' });
  const ipOwners = new Map();
  for (const n of nodes) for (const i of n.ips) { if (!ipOwners.has(i)) ipOwners.set(i, []); ipOwners.get(i).push(n.key); }
  for (const [ip, owners] of ipOwners) if (owners.length > 1) anomalies.push({ code: 'duplicate-ip', ip, nodes: owners, severity: 'warning' });
  const macPorts = new Map();
  for (const [pk, macs] of portMacs) for (const m of macs) { if (!macPorts.has(m)) macPorts.set(m, []); macPorts.get(m).push(pk); }
  // flapping : une MAC de nœud non-switch apprise comme « feuille » (<=2 MAC) sur plusieurs ports de switchs différents
  for (const [m, pks] of macPorts) { const leaf = pks.filter((pk) => (portMacs.get(pk) ?? []).length <= 2); const n = byMac.get(m); if (n && n.role !== 'switch' && leaf.length > 1) anomalies.push({ code: 'mac-flapping', node: n.key, ports: leaf, severity: 'warning' });
  }

  return { nodes, edges: edgeList, anomalies, sources, discovered: discovered.slice(0, 500) };
}
