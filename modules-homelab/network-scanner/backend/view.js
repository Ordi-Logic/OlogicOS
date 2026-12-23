// Projections lecture seule des hôtes (pas d'_id Mongo, dates ISO) + matrice par service.
const iso = (d) => (d ? new Date(d).toISOString() : null);

export function viewPort(p) {
  return { port: p.port, protocol: p.protocol ?? 'tcp', serviceName: p.serviceName, category: p.category, detectedApp: p.detectedApp ?? null, banner: p.banner ?? null, webUrl: p.webUrl ?? null, riskLevel: p.riskLevel ?? 'info', firstSeenAt: iso(p.firstSeenAt) };
}
export function viewHost(h) {
  return {
    instanceId: h.instanceId, ip: h.ip, hostname: h.hostname ?? null, macAddress: h.macAddress ?? null, macReason: h.macAddress ? null : h.macReason ?? null, vendor: h.vendor ?? null,
    status: h.status, firstSeenAt: iso(h.firstSeenAt), lastSeenAt: iso(h.lastSeenAt), latencyMs: h.latencyMs ?? null,
    isTrusted: h.isTrusted === true, customLabel: h.customLabel ?? '', notes: h.notes ?? '',
    dhcp: h.dhcp ?? null,
    openPorts: (h.openPorts ?? []).map(viewPort),
  };
}
export const viewChange = (c) => ({ at: iso(c.at), type: c.type, ip: c.ip, port: c.port ?? null, detail: c.detail ?? null });

export const isRisky = (h) => (h.openPorts ?? []).some((p) => p.riskLevel === 'high');

/** Filtre commun routes/MCP. */
export function filterHosts(hosts, { status, untrustedOnly, riskyOnly, q } = {}) {
  const needle = q ? String(q).toLowerCase() : '';
  return hosts.filter((h) => {
    if (status && h.status !== status) return false;
    if (untrustedOnly && h.isTrusted === true) return false;
    if (riskyOnly && !isRisky(h)) return false;
    if (!needle) return true;
    return [h.ip, h.hostname, h.dhcp?.name, h.dhcp?.port, h.customLabel, h.macAddress, h.vendor, ...(h.openPorts ?? []).flatMap((p) => [p.serviceName, p.detectedApp, String(p.port)])].some((v) => v && String(v).toLowerCase().includes(needle));
  });
}

/** « Qui expose quoi » : une ligne par port, hôtes en ligne uniquement. */
export function buildMatrix(hosts) {
  const map = new Map();
  for (const h of hosts) {
    if (h.status !== 'online') continue;
    for (const p of h.openPorts ?? []) {
      const e = map.get(p.port) ?? { port: p.port, serviceName: p.serviceName, category: p.category, riskLevel: p.riskLevel ?? 'info', hosts: [] };
      e.hosts.push({ instanceId: h.instanceId, ip: h.ip, label: h.customLabel || h.dhcp?.name || h.hostname || null, detectedApp: p.detectedApp ?? null, webUrl: p.webUrl ?? null, isTrusted: h.isTrusted === true });
      map.set(p.port, e);
    }
  }
  return [...map.values()].sort((a, b) => b.hosts.length - a.hosts.length || a.port - b.port);
}

/** Recherche par numéro de port ou par nom de service/application (sous-chaîne, insensible à la casse). */
export function findByService(hosts, { port, service }) {
  const needle = service ? String(service).toLowerCase() : '';
  const out = [];
  for (const h of hosts) {
    if (h.status !== 'online') continue;
    const ports = (h.openPorts ?? []).filter((p) => (port ? p.port === port : true) && (!needle || [p.serviceName, p.detectedApp, p.banner].some((v) => v && String(v).toLowerCase().includes(needle))));
    if (ports.length) out.push({ ...viewHost(h), openPorts: ports.map(viewPort) });
  }
  return out;
}
