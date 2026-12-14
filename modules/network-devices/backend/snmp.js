// Collecte SNMP (lecture seule) : système, IF-MIB, CPU/RAM/température/PoE selon le constructeur.
import { shortName, IFACE } from './validate.js';
import { capTokens } from './neighbors.js';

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

// ── Tables ARP / MAC (repli SNMP, lecture seule) ───────────────────────────────────────────────
const T = {
  arpMedia: '1.3.6.1.2.1.4.22.1.2', // ipNetToMediaPhysAddress.<ifIndex>.<ip>
  arpPhysical: '1.3.6.1.2.1.4.35.1.4', // ipNetToPhysicalPhysAddress.<ifIndex>.<type>.<len>.<ip…>
  fdbQ: '1.3.6.1.2.1.17.7.1.2.2.1.2', // dot1qTpFdbPort.<vlan>.<mac×6>
  fdbD: '1.3.6.1.2.1.17.4.3.1.2', // dot1dTpFdbPort.<mac×6>
  basePortIf: '1.3.6.1.2.1.17.1.4.1.2', // dot1dBasePortIfIndex.<bridgePort>
};
/** Valeur SNMP d'adresse physique : « 0x aabbccddeeff » ; une adresse imprimable arrive en texte brut de 6 caractères. */
export function snmpMac(v) {
  const s = String(v ?? '');
  const h = /^0x[0-9a-f]+$/i.test(s) ? (s.length === 14 ? s.slice(2) : null) : s.length === 6 ? Buffer.from(s, 'latin1').toString('hex') : null;
  return h ? h.toLowerCase().match(/../g).join(':') : null;
}
const decMac = (parts) => (parts.length === 6 && parts.every((p) => /^\d+$/.test(p) && Number(p) < 256) ? parts.map((p) => Number(p).toString(16).padStart(2, '0')).join(':') : null);

/** ARP + table MAC par port via SNMP. Chaque table est optionnelle : une table absente donne un tableau vide, jamais une exception. */
export async function fetchSnmpTables(cfg, ctx, interfaces = [], { arp = true, mac = true } = {}) {
  const t = snmpTarget(cfg); const c = ctx.connectors.snmp;
  const opt = (p) => p.catch(() => null);
  const w = (oid, max = 4000) => c.walk(t, oid, { maxResults: max });
  const nameOf = new Map(interfaces.map((i) => [String(i.ifIndex), i.short]));
  const out = { arp: [], mac: [] };
  if (arp) {
    const rows = (await opt(w(T.arpMedia))) ?? [];
    for (const v of rows) {
      if (v.error || !v.oid.startsWith(`${T.arpMedia}.`)) continue;
      const [ifIdx, ...ip] = v.oid.slice(T.arpMedia.length + 1).split('.');
      const m = snmpMac(v.value);
      if (m && ip.length === 4) out.arp.push({ ip: ip.join('.'), mac: m, interface: nameOf.get(ifIdx) ?? null, type: 'dynamic', self: false });
    }
    if (!out.arp.length) { // IPv4 uniquement : type 1, longueur 4
      for (const v of (await opt(w(T.arpPhysical))) ?? []) {
        if (v.error || !v.oid.startsWith(`${T.arpPhysical}.`)) continue;
        const [ifIdx, type, len, ...ip] = v.oid.slice(T.arpPhysical.length + 1).split('.');
        const m = snmpMac(v.value);
        if (m && type === '1' && len === '4' && ip.length === 4) out.arp.push({ ip: ip.join('.'), mac: m, interface: nameOf.get(ifIdx) ?? null, type: 'dynamic', self: false });
      }
    }
  }
  if (mac) {
    const [q, d, bp] = await Promise.all([opt(w(T.fdbQ, 8000)), opt(w(T.fdbD, 8000)), opt(w(T.basePortIf, 512))]);
    const portIf = new Map((bp ?? []).filter((v) => !v.error).map((v) => [v.oid.slice(T.basePortIf.length + 1), String(num(v.value))]));
    const push = (bridgePort, vlan, m) => { const name = nameOf.get(portIf.get(String(num(bridgePort)))); if (name && m) out.mac.push({ mac: m, vlan, port: name, type: 'dynamic' }); };
    for (const v of q ?? []) if (!v.error && v.oid.startsWith(`${T.fdbQ}.`)) { const p = v.oid.slice(T.fdbQ.length + 1).split('.'); push(v.value, Number(p[0]), decMac(p.slice(1))); }
    if (!out.mac.length) for (const v of d ?? []) if (!v.error && v.oid.startsWith(`${T.fdbD}.`)) push(v.value, null, decMac(v.oid.slice(T.fdbD.length + 1).split('.')));
  }
  return out;
}

// ── Voisins LLDP-MIB / CISCO-CDP-MIB (repli universel) ─────────────────────────────────────────────
const NB = {
  lldpLocPortId: '1.0.8802.1.1.2.1.3.7.1.3', lldpLocPortDesc: '1.0.8802.1.1.2.1.3.7.1.4',
  lldpChassis: '1.0.8802.1.1.2.1.4.1.1.5', lldpPortId: '1.0.8802.1.1.2.1.4.1.1.7', lldpPortDesc: '1.0.8802.1.1.2.1.4.1.1.8',
  lldpSysName: '1.0.8802.1.1.2.1.4.1.1.9', lldpSysDesc: '1.0.8802.1.1.2.1.4.1.1.10', lldpCap: '1.0.8802.1.1.2.1.4.1.1.12',
  lldpMan: '1.0.8802.1.1.2.1.4.2.1.3',
  cdpAddr: '1.3.6.1.4.1.9.9.23.1.2.1.1.4', cdpVersion: '1.3.6.1.4.1.9.9.23.1.2.1.1.5', cdpDeviceId: '1.3.6.1.4.1.9.9.23.1.2.1.1.6',
  cdpDevicePort: '1.3.6.1.4.1.9.9.23.1.2.1.1.7', cdpPlatform: '1.3.6.1.4.1.9.9.23.1.2.1.1.8', cdpCaps: '1.3.6.1.4.1.9.9.23.1.2.1.1.9',
  cdpNativeVlan: '1.3.6.1.4.1.9.9.23.1.2.1.1.11', cdpPower: '1.3.6.1.4.1.9.9.23.1.2.1.1.15',
};
/** Octets d'une valeur SNMP : chaîne hexadécimale « 0x… » ou chaîne binaire (latin1). */
const octets = (v) => (/^0x[0-9a-f]*$/i.test(String(v ?? '')) ? Buffer.from(String(v).slice(2).padStart(Math.ceil((String(v).length - 2) / 2) * 2, '0'), 'hex') : Buffer.from(String(v ?? ''), 'latin1'));
const text = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) || null;
const ipOf = (v) => { const b = octets(v); return b.length === 4 ? [...b].join('.') : null; };
const colMap = (rows, base) => new Map((rows ?? []).filter((r) => r && !r.error && String(r.oid).startsWith(`${base}.`)).map((r) => [String(r.oid).slice(base.length + 1), r.value]));
/** Bits LLDP-MIB lldpSystemCapabilities (octet 0) : other(0x80) repeater bridge wlan router phone docsis station(0x01). */
const lldpCaps = (v) => { const b = octets(v)[0] ?? 0; return capTokens([b & 0x80 && 'O', b & 0x40 && 'P', b & 0x20 && 'B', b & 0x10 && 'W', b & 0x08 && 'R', b & 0x04 && 'T', b & 0x02 && 'C', b & 0x01 && 'S'].filter(Boolean).join(',')); };
/** Bits CISCO-CDP-MIB cdpCacheCapabilities (octet 3, poids faible) : router 0x01, trans-bridge 0x02, source-route 0x04, switch 0x08, host 0x10, repeater 0x40. */
const cdpCaps = (v) => { const b = octets(v); const x = b[b.length - 1] ?? 0; return capTokens([x & 0x01 && 'Router', x & (0x02 | 0x04 | 0x08) && 'Bridge', x & 0x10 && 'Host', x & 0x40 && 'Repeater'].filter(Boolean).join(' ')); };

/**
 * Construit les voisins bruts depuis des colonnes déjà lues (pure, testable) :
 * `cols` = { lldpLocPortId, lldpLocPortDesc, lldpChassis, lldpPortId, lldpPortDesc, lldpSysName, lldpSysDesc, lldpCap, lldpMan, cdp… } (varbinds `{oid,value}`).
 * `nameOf` : ifIndex → nom court. Retourne { lldp, cdp, lldpSupported, cdpSupported }.
 */
export function buildSnmpNeighbors(cols, nameOf = new Map()) {
  const locId = colMap(cols.lldpLocPortId, NB.lldpLocPortId); const locDesc = colMap(cols.lldpLocPortDesc, NB.lldpLocPortDesc);
  const localName = (num) => {
    for (const cand of [locId.get(num), locDesc.get(num)]) { const n = shortName(text(cand, 40) ?? ''); if (n && IFACE.test(n) && [...nameOf.values()].includes(n)) return n; }
    return nameOf.get(String(num)) ?? null;
  };
  const chassis = colMap(cols.lldpChassis, NB.lldpChassis); const portId = colMap(cols.lldpPortId, NB.lldpPortId); const portDesc = colMap(cols.lldpPortDesc, NB.lldpPortDesc);
  const sysName = colMap(cols.lldpSysName, NB.lldpSysName); const sysDesc = colMap(cols.lldpSysDesc, NB.lldpSysDesc); const cap = colMap(cols.lldpCap, NB.lldpCap);
  const mgmt = new Map(); // `${port}.${remIdx}` → première IPv4 de gestion (index : timeMark.port.remIdx.subtype.len.addr…)
  for (const k of colMap(cols.lldpMan, NB.lldpMan).keys()) {
    const [, port, rem, subtype, len, ...addr] = k.split('.');
    if (subtype === '1' && len === '4' && addr.length === 4 && !mgmt.has(`${port}.${rem}`)) mgmt.set(`${port}.${rem}`, addr.join('.'));
  }
  const lldp = [];
  for (const [k, c] of chassis) {
    const [, port, rem] = k.split('.'); const local = localName(port); if (!local) continue;
    const cb = octets(c); const chassisId = cb.length === 6 ? [...cb].map((x) => x.toString(16).padStart(2, '0')).join(':') : text(c, 64);
    const pb = octets(portId.get(k)); const rport = pb.length === 6 && !/^[ -~]{6}$/.test(pb.toString('latin1')) ? [...pb].map((x) => x.toString(16).padStart(2, '0')).join(':') : text(portId.get(k), 64) ?? text(portDesc.get(k), 64);
    lldp.push({ proto: 'lldp', localPort: local, remoteChassisId: chassisId, remotePortId: rport, remoteName: text(sysName.get(k), 80), remoteIp: mgmt.get(`${port}.${rem}`) ?? null, systemDescription: text(sysDesc.get(k)), capabilities: lldpCaps(cap.get(k)) });
    if (lldp.length >= 200) break;
  }
  const dev = colMap(cols.cdpDeviceId, NB.cdpDeviceId); const cdpPort = colMap(cols.cdpDevicePort, NB.cdpDevicePort); const addr = colMap(cols.cdpAddr, NB.cdpAddr);
  const plat = colMap(cols.cdpPlatform, NB.cdpPlatform); const ccap = colMap(cols.cdpCaps, NB.cdpCaps); const ver = colMap(cols.cdpVersion, NB.cdpVersion);
  const nvlan = colMap(cols.cdpNativeVlan, NB.cdpNativeVlan); const power = colMap(cols.cdpPower, NB.cdpPower);
  const cdp = [];
  for (const [k, d] of dev) {
    const local = nameOf.get(k.split('.')[0]); if (!local) continue;
    const mw = num(power.get(k));
    cdp.push({ proto: 'cdp', localPort: local, remoteChassisId: null, remotePortId: text(cdpPort.get(k), 64), remoteName: text(d, 80), remoteIp: ipOf(addr.get(k)), platform: text(plat.get(k), 80), systemDescription: text(ver.get(k)), capabilities: cdpCaps(ccap.get(k)), nativeVlan: num(nvlan.get(k)), powerDrawnWatts: mw ? mw / 1000 : null });
    if (cdp.length >= 200) break;
  }
  return { lldp, cdp, lldpSupported: locId.size > 0 || locDesc.size > 0 || chassis.size > 0, cdpSupported: dev.size > 0 };
}

/** Voisins LLDP + CDP par SNMP : chaque table est optionnelle (absente ⇒ vide), jamais d'exception. */
export async function fetchSnmpNeighbors(cfg, ctx, interfaces = [], { lldp = true, cdp = true } = {}) {
  const t = snmpTarget(cfg); const c = ctx.connectors.snmp;
  const walk = async (oid) => { try { return (await c.walk(t, oid, { maxResults: 2000 })) ?? []; } catch { return []; } };
  const keys = Object.keys(NB).filter((k) => (k.startsWith('lldp') ? lldp : cdp));
  const rows = await Promise.all(keys.map((k) => walk(NB[k])));
  const cols = Object.fromEntries(keys.map((k, i) => [k, rows[i]]));
  return buildSnmpNeighbors(cols, new Map(interfaces.map((i) => [String(i.ifIndex), i.short])));
}
