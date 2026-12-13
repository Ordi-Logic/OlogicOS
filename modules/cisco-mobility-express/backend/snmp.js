// SNMP optionnel (lecture seule) : uptime + charge CPU/mémoire du contrôleur (AIRESPACE-SWITCHING-MIB).
// OID non validés sur matériel réel ; en cas d'échec la collecte CLI continue (section « snmp » indisponible).
const O = {
  sysUpTime: '1.3.6.1.2.1.1.3.0',
  cpu: '1.3.6.1.4.1.14179.1.1.5.1.0', // agentCurrentCPUUtilization (%)
  memTotal: '1.3.6.1.4.1.14179.1.1.5.2.0', // agentTotalMemory (Ko)
  memFree: '1.3.6.1.4.1.14179.1.1.5.3.0', // agentFreeMemory (Ko)
};
const num = (v) => { const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null; };

export function snmpTarget(cfg) {
  return cfg.snmpVersion === 'v3'
    ? { host: cfg.host, port: cfg.snmpPort, version: '3', v3: { user: cfg.snmpV3.user, level: cfg.snmpV3.level, authKey: cfg.snmpV3.authKey, privKey: cfg.snmpV3.privKey } }
    : { host: cfg.host, port: cfg.snmpPort, version: '2c', community: cfg.snmpCommunity };
}

export async function fetchSnmp(cfg, ctx) {
  const vbs = await ctx.connectors.snmp.get(snmpTarget(cfg), Object.values(O));
  const v = Object.fromEntries(vbs.map((x) => [x.oid, x.error ? null : x.value]));
  if (Object.values(v).every((x) => x === null)) throw Object.assign(new Error('SNMP_ERROR'), { code: 'SNMP_ERROR' });
  const total = num(v[O.memTotal]); const free = num(v[O.memFree]);
  const up = num(v[O.sysUpTime]);
  return {
    uptimeSec: up === null ? null : Math.floor(up / 100),
    cpuPct: num(v[O.cpu]) === null ? null : Math.min(100, num(v[O.cpu])),
    memPct: total && free !== null && free <= total ? Math.round(((total - free) / total) * 100) : null,
  };
}
