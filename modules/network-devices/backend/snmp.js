// Collecte SNMP (lecture seule) : système, IF-MIB, CPU/RAM/température/PoE selon le constructeur.
import { shortName } from './validate.js';

const O = {
  sysDescr: '1.3.6.1.2.1.1.1.0', sysUpTime: '1.3.6.1.2.1.1.3.0', sysName: '1.3.6.1.2.1.1.5.0',
  ifName: '1.3.6.1.2.1.31.1.1.1.1', ifAlias: '1.3.6.1.2.1.31.1.1.1.18', ifHighSpeed: '1.3.6.1.2.1.31.1.1.1.15',
  ifHCIn: '1.3.6.1.2.1.31.1.1.1.6', ifHCOut: '1.3.6.1.2.1.31.1.1.1.10', ifOper: '1.3.6.1.2.1.2.2.1.8', ifAdmin: '1.3.6.1.2.1.2.2.1.7',
  pvid: '1.3.6.1.2.1.17.7.1.4.5.1.1',
  cpuCisco: '1.3.6.1.4.1.9.9.109.1.1.1.1.6', cpuSbx: '1.3.6.1.4.1.9.6.1.101.1.9.0', cpuHr: '1.3.6.1.2.1.25.3.3.1.2',
  memUsed: '1.3.6.1.4.1.9.9.48.1.1.1.5', memFree: '1.3.6.1.4.1.9.9.48.1.1.1.6', temp: '1.3.6.1.4.1.9.9.13.1.3.1.3',
  poeBudget: '1.3.6.1.2.1.105.1.3.1.1.2', poeUsed: '1.3.6.1.2.1.105.1.3.1.1.4', poePort: '1.3.6.1.4.1.9.9.402.1.2.1.7',
};
const num = (v) => { const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null; };
const idx = (oid, base) => oid.slice(base.length + 1);
const byIndex = (vbs, base) => new Map((vbs ?? []).filter((v) => !v.error && v.oid.startsWith(`${base}.`)).map((v) => [idx(v.oid, base), v.value]));
const sum = (m) => [...m.values()].reduce((a, v) => a + (num(v) ?? 0), 0);

export function snmpTarget(cfg) {
  return cfg.snmpVersion === 'v3'
    ? { host: cfg.host, port: cfg.snmpPort, version: '3', v3: { user: cfg.snmpV3.user, level: cfg.snmpV3.level, authKey: cfg.snmpV3.authKey, privKey: cfg.snmpV3.privKey } }
    : { host: cfg.host, port: cfg.snmpPort, version: '2c', community: cfg.snmpCommunity };
}

/** `sysDescr` seul : test de connexion. */
export async function probeSnmp(cfg, ctx) {
  const [d] = await ctx.connectors.snmp.get(snmpTarget(cfg), [O.sysDescr]);
  if (!d || d.error) throw Object.assign(new Error('SNMP_ERROR'), { code: 'SNMP_ERROR' });
  return String(d.value).replace(/\s+/g, ' ').slice(0, 200);
}

export async function fetchSnmp(cfg, model, ctx) {
  const t = snmpTarget(cfg); const c = ctx.connectors.snmp; const ov = model.snmp?.oids ?? {};
  const o = { ...O, ...ov };
  const opt = (p) => p.catch(() => null);
  const w = (oid, max = 5000) => c.walk(t, oid, { maxResults: max });
  const sys = await c.get(t, [o.sysDescr, o.sysUpTime, o.sysName]);
  const sv = Object.fromEntries(sys.map((v) => [v.oid, v.error ? null : v.value]));
  const [names, alias, speed, hin, hout, oper, admin, pvid, cpuC, memU, memF, temp, poeB, poeU, poeP] = await Promise.all([
    w(o.ifName), opt(w(o.ifAlias)), opt(w(o.ifHighSpeed)), opt(w(o.ifHCIn)), opt(w(o.ifHCOut)), w(o.ifOper), opt(w(o.ifAdmin)), opt(w(o.pvid)),
    opt(w(o.cpuCisco, 8)), opt(w(o.memUsed, 8)), opt(w(o.memFree, 8)), opt(w(o.temp, 16)), opt(w(o.poeBudget, 8)), opt(w(o.poeUsed, 8)), opt(w(o.poePort)),
  ]);
  let cpu = null;
  const cc = byIndex(cpuC, o.cpuCisco);
  if (cc.size) cpu = Math.max(...[...cc.values()].map((v) => num(v) ?? 0));
  else {
    const sbx = await opt(c.get(t, [o.cpuSbx]));
    if (sbx?.[0] && !sbx[0].error && num(sbx[0].value) !== null) cpu = num(sbx[0].value);
    else { const hr = byIndex(await opt(w(o.cpuHr, 64)), o.cpuHr); if (hr.size) cpu = Math.round(sum(hr) / hr.size); }
  }
  const mu = sum(byIndex(memU, o.memUsed)); const mf = sum(byIndex(memF, o.memFree));
  const temps = [...byIndex(temp, o.temp).values()].map(num).filter((v) => v !== null && v > 0 && v < 150);
  const names_ = byIndex(names, o.ifName); const A = byIndex(alias, o.ifAlias); const S = byIndex(speed, o.ifHighSpeed);
  const IN = byIndex(hin, o.ifHCIn); const OUT = byIndex(hout, o.ifHCOut); const OP = byIndex(oper, o.ifOper); const AD = byIndex(admin, o.ifAdmin);
  const PV = byIndex(pvid, o.pvid); const PP = byIndex(poeP, o.poePort);
  const big = (v) => { try { return v === undefined || v === null ? null : Number(BigInt(v)); } catch { return null; } };
  const interfaces = [...names_.entries()].map(([ifIndex, name]) => ({
    ifIndex, name: String(name), short: shortName(name), alias: A.get(ifIndex) ? String(A.get(ifIndex)) : null,
    admin: num(AD.get(ifIndex)) === 2 ? 'down' : 'up', oper: num(OP.get(ifIndex)) === 1 ? 'up' : 'down',
    speedMbps: num(S.get(ifIndex)) || null, inOctets: big(IN.get(ifIndex)), outOctets: big(OUT.get(ifIndex)),
    vlan: num(PV.get(ifIndex)), poeWatts: PP.has(ifIndex) ? Math.round((num(PP.get(ifIndex)) ?? 0) / 100) / 10 : null,
  }));
  return {
    sysDescr: sv[o.sysDescr] ? String(sv[o.sysDescr]).replace(/\s+/g, ' ').slice(0, 200) : null, sysName: sv[o.sysName] ? String(sv[o.sysName]).slice(0, 64) : null,
    uptimeSec: num(sv[o.sysUpTime]) === null ? null : Math.floor(num(sv[o.sysUpTime]) / 100),
    cpuPct: cpu, memPct: mu + mf > 0 ? Math.round((mu / (mu + mf)) * 100) : null, tempC: temps.length ? Math.max(...temps) : null,
    poe: { budgetWatts: byIndex(poeB, o.poeBudget).size ? sum(byIndex(poeB, o.poeBudget)) : null, usedWatts: byIndex(poeU, o.poeUsed).size ? sum(byIndex(poeU, o.poeUsed)) : null },
    interfaces,
  };
}
